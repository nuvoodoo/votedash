'use strict';
// Reads tables straight out of Open States' public monthly Postgres dump (pg_dump custom format,
// data.openstates.org/postgres/monthly/YYYY-MM-public.pgdump, ~11 GB) with HTTP range requests:
// the table of contents gives each table's byte offset, so only the tables we use are downloaded.
const zlib = require('zlib');

const URL_FOR = ym => `https://data.openstates.org/postgres/monthly/${ym}-public.pgdump`;
const UA = { 'User-Agent': 'VoteDash/1.0' };

async function range(url, from, to) {
  const r = await fetch(url, { headers: { ...UA, Range: `bytes=${from}-${to == null ? '' : to}` } });
  if (r.status !== 206) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}

// the most recent monthly dump that exists (it appears early on the 1st of each month)
async function latest(now = new Date()) {
  for (let back = 0; back < 3; back++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    const ym = d.toISOString().slice(0, 7), url = URL_FOR(ym);
    const r = await fetch(url, { method: 'HEAD', headers: UA });
    if (r.ok) return { ym, url, size: Number(r.headers.get('content-length')), etag: r.headers.get('etag') };
  }
  throw new Error('no Open States dump found');
}

// table of contents: { name: { off, size, cols } } for every TABLE DATA entry
async function toc(url, size) {
  const buf = Buffer.from(await (await range(url, 0, 1048575)).arrayBuffer());
  let p = 0, intSize, offSize;
  const byte = () => buf[p++];
  const int = () => { const sign = byte(); let v = 0, s = 1; for (let i = 0; i < intSize; i++) { v += buf[p++] * s; s *= 256; } return sign ? -v : v; };
  const str = () => { const n = int(); if (n < 0) return null; const s = buf.toString('utf8', p, p + n); p += n; return s; };
  if (buf.toString('latin1', 0, 5) !== 'PGDMP') throw new Error('not a pg_dump archive');
  p = 5; byte(); const vmin = byte(); byte();
  intSize = byte(); offSize = byte(); if (byte() !== 1) throw new Error('not custom format');
  if (vmin >= 15) { if (byte() !== 1) throw new Error('unsupported compression'); } else if (![-1, 1, 2, 3, 4, 5, 6, 7, 8, 9].includes(int())) throw new Error('unsupported compression');
  for (let i = 0; i < 7; i++) int();
  str(); str(); str();
  const n = int(), list = [];
  for (let i = 0; i < n; i++) {
    int(); int(); str(); str(); const tag = str(), desc = str(); int(); str(); str(); const copy = str(); str(); str();
    if (vmin >= 14) str();
    if (vmin >= 16) int();
    str(); str();
    while (str() !== null);
    const flag = byte(); let off = 0, s = 1; for (let k = 0; k < offSize; k++) { off += buf[p++] * s; s *= 256; }
    if (desc === 'TABLE DATA') {
      if (flag !== 2) throw new Error(`no offset for ${tag}`);
      const cols = (copy.match(/\(([^)]*)\)/) || [, ''])[1].split(',').map(c => c.trim().replace(/"/g, ''));
      list.push({ name: tag, off, cols });
    }
  }
  list.sort((a, b) => a.off - b.off);
  const out = {};
  list.forEach((t, i) => { t.size = (list[i + 1] ? list[i + 1].off : size) - t.off; out[t.name] = t; });
  return out;
}

const ESC = { t: '\t', n: '\n', r: '\r', b: '\b', f: '\f', v: '\v', '\\': '\\' };
const unescape = s => s === '\\N' ? null : s.indexOf('\\') < 0 ? s : s.replace(/\\([0-7]{1,3}|.)/g, (m, c) => ESC[c] != null ? ESC[c] : /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8)) : c);

// stream a table's rows: onRow(obj) for each, only the named columns are unescaped
async function rows(url, t, want, onRow) {
  const idx = want.map(c => { const i = t.cols.indexOf(c); if (i < 0) throw new Error(`${t.name}: no column ${c}`); return i; });
  const r = await range(url, t.off, t.off + t.size - 1);
  const inflate = zlib.createInflate();
  // fields are decoded straight from the bytes, so no kept value pins a whole decompressed chunk in memory
  let rest = null, n = 0;
  const pos = new Int32Array(t.cols.length + 1);
  const done = new Promise((res, rej) => {
    inflate.on('data', d => {
      const b = rest ? Buffer.concat([rest, d]) : d;
      let start = 0;
      for (;;) {
        const end = b.indexOf(10, start); if (end < 0) break;
        if (!(end - start === 2 && b[start] === 92 && b[start + 1] === 46) && end > start) {
          let f = 0; pos[0] = start;
          for (let i = start; i < end; i++) if (b[i] === 9) pos[++f] = i + 1;
          if (f + 1 !== t.cols.length) throw new Error(`${t.name}: row has ${f + 1} fields, expected ${t.cols.length}: ${b.toString('utf8', start, Math.min(end, start + 200))}`);
          pos[f + 1] = end + 1;
          const o = {};
          for (let k = 0; k < want.length; k++) { const c = idx[k]; o[want[k]] = unescape(b.toString('utf8', pos[c], pos[c + 1] - 1)); }
          n++; onRow(o);
        }
        start = end + 1;
      }
      rest = start < b.length ? Buffer.from(b.subarray(start)) : null;
    });
    inflate.on('end', res); inflate.on('error', rej);
  });
  // block: type byte (1 = data), dump id, then length-prefixed chunks of one zlib stream, ending at length 0
  let head = null, need = 0, buf = Buffer.alloc(0), stage = 'head', finished = false;
  const reader = r.body.getReader();
  const readInt = (b, at) => { let v = 0, s = 1; for (let i = 0; i < 4; i++) { v += b[at + 1 + i] * s; s *= 256; } return b[at] ? -v : v; };
  while (!finished) {
    const { value, done: eof } = await reader.read();
    if (eof) break;
    buf = buf.length ? Buffer.concat([buf, value]) : Buffer.from(value);
    for (;;) {
      if (stage === 'head') { if (buf.length < 6) break; if (buf[0] !== 1) throw new Error(`${t.name}: unexpected block type ${buf[0]}`); buf = buf.subarray(6); stage = 'len'; }
      if (stage === 'len') { if (buf.length < 5) break; need = readInt(buf, 0); buf = buf.subarray(5); if (need === 0) { finished = true; break; } stage = 'chunk'; }
      if (stage === 'chunk') {
        const take = Math.min(need, buf.length); if (!take) break;
        if (!inflate.write(buf.subarray(0, take))) await new Promise(res => inflate.once('drain', res));
        buf = buf.subarray(take); need -= take; if (need === 0) stage = 'len'; else break;
      }
    }
  }
  reader.cancel().catch(() => {});
  inflate.end();
  await done;
  return n;
}

module.exports = { latest, toc, rows };
