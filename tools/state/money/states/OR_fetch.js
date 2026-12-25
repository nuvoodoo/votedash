'use strict';
// Oregon: download every transaction in ORESTAR (secure.sos.state.or.us/orestar, public "Campaign Finance Transactions"
// search and its "Export To Excel Format") into votedash-money-raw/OR. The export returns at most 5000 rows, so a date
// range holding more is split by date, then (one day) by amount, until each piece fits. Resumable: finished pieces are
// recorded in manifest.jsonl and skipped. Then OR.js builds data/OR.json.gz.
const fs = require('fs'), path = require('path');
const RAW = path.join(process.env.MONEY_RAW || path.join(__dirname, '../../../../../votedash-money-raw'), 'OR');
const HOST = 'https://secure.sos.state.or.us', PAGE = HOST + '/orestar/gotoPublicTransactionSearch.do';
const UA = 'VoteDash/1.0';
const CAP = 5000, WORKERS = 1, GAP = 3000, BUDGET = Number(process.env.OR_MINUTES || 9) * 60e3, T0 = Date.now();
fs.mkdirSync(RAW, { recursive: true });
const MAN = path.join(RAW, 'manifest.jsonl'), QUEUE = path.join(RAW, 'queue.json');

let last = 0;
const progress = { got: 0 };
async function session() {
  const jar = new Map();
  const req = async (url, o = {}) => {
    // one request at a time, at least GAP ms apart: faster runs were answered with HTTP 403
    await new Promise(r => setTimeout(r, Math.max(0, last + GAP - Date.now()))); last = Date.now();
    const r = await fetch(url, { ...o, signal: AbortSignal.timeout(300000), headers: { 'User-Agent': UA, Referer: PAGE, ...(jar.size ? { Cookie: [...jar].map(([k, v]) => k + '=' + v).join('; ') } : {}), ...o.headers } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    // a refusal ends the run (not retried); the next run resumes from queue.json
    if (r.status === 403 || r.status === 429) { console.log('REFUSED HTTP', r.status, 'at', url.split(';')[0], '- exports this run', progress.got); process.exit(2); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const b = Buffer.from(await r.arrayBuffer());
    // a refusal page from the site's security service ends the run: it is not retried
    if (b.length < 4000 && b.includes('Please Contact Us')) { console.log('BLOCKED by the site security service at', url.split(';')[0]); process.exit(2); }
    return b;
  };
  const page = String(await req(PAGE));
  const [n, v] = String(await req(HOST + '/orestar/JavaScriptServlet', { method: 'POST', headers: { 'FETCH-CSRF-TOKEN': '1' } })).split(':');
  const act = /name="cneSearchForm" method="post" action="([^"]+)"/.exec(page)[1];
  return {
    async count(f) {
      const h = String(await req(HOST + act, { method: 'POST', body: new URLSearchParams({ cneSearchButtonName: 'search', cneSearchPageIdx: '0', [n]: v, ...f }) }));
      if (h.includes('csrfInvalid')) throw new Error('session expired');
      const m = /([\d,]+)\s+records?\s+found/.exec(h);
      if (m) return Number(m[1].replace(/,/g, ''));
      if (/no (records|results)|0 records/i.test(h)) return 0;
      fs.writeFileSync(path.join(RAW, 'unexpected.html'), h); throw new Error('unexpected page');
    },
    export: () => req(HOST + '/orestar/XcelCNESearch'),
  };
}

const day = s => Date.parse(s + 'T00:00:00Z') / 864e5, iso = d => new Date(d * 864e5).toISOString().slice(0, 10);
const us = s => s.slice(5, 7) + '/' + s.slice(8) + '/' + s.slice(0, 4);
const fields = j => ({ ...(j.a ? { cneSearchTranStartDate: us(j.a) } : {}), ...(j.b ? { cneSearchTranEndDate: us(j.b) } : {}), ...(j.lo != null ? { cneSearchTranAmountFrom: (j.lo / 100).toFixed(2) } : {}), ...(j.hi != null ? { cneSearchTranAmountTo: (j.hi / 100).toFixed(2) } : {}), ...(j.x || {}) });
const label = j => [j.a || 'start', j.b || 'end', j.lo != null || j.hi != null ? `amt${j.lo ?? 'min'}-${j.hi ?? 'max'}` : null, j.x ? Object.values(j.x).join('-') : null].filter(Boolean).join('_').replace(/[^\w.-]/g, '');

function split(j, n) {
  const k = Math.min(Math.ceil(n / (CAP * 0.8)), 40);
  if (j.a && j.b && j.a !== j.b) {
    const a = day(j.a), len = day(j.b) - a + 1, m = Math.min(Math.max(k, 2), len);
    return Array.from({ length: m }, (_, i) => ({ a: iso(a + Math.floor(i * len / m)), b: iso(a + Math.floor((i + 1) * len / m) - 1), of: label(j) }));
  }
  // one day over the cap: split by amount in cents
  const lo = j.lo ?? 0, hi = j.hi;
  if (hi != null && hi === lo) return null;
  const cuts = hi == null ? [Math.max(lo * 2, lo + 1000)] : [Math.floor((lo + hi) / 2)];
  // the lowest piece keeps no lower bound, so negative amounts stay in it
  return [{ ...j, hi: cuts[0], of: label(j) }, { ...j, lo: cuts[0] + 1, hi: hi ?? null, of: label(j) }];
}

(async () => {
  const done = new Set(fs.existsSync(MAN) ? fs.readFileSync(MAN, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).key) : []);
  let queue;
  if (fs.existsSync(QUEUE)) queue = JSON.parse(fs.readFileSync(QUEUE, 'utf8'));
  else {
    queue = [{ b: '2006-12-31' }];
    for (let y = 2026; y >= 2007; y--) for (let m = 12; m >= 1; m--) queue.push({ a: iso(Date.UTC(y, m - 1, 1) / 864e5), b: iso(Date.UTC(y, m, 0) / 864e5) });
    queue.push({ a: '2027-01-01' });
  }
  // newest first, so the latest election cycles are complete before older years
  queue.sort((x, y) => (y.a || y.b || '').localeCompare(x.a || x.b || ''));
  const busy = new Set(); let rows = 0, errs = 0;
  const save = () => fs.writeFileSync(QUEUE, JSON.stringify([...busy, ...queue]));
  const log = o => fs.appendFileSync(MAN, JSON.stringify(o) + '\n');
  const worker = async () => {
    let s = null;
    while (Date.now() - T0 < BUDGET) {
      const j = queue.shift();
      if (!j) { if (!busy.size) return; await new Promise(r => setTimeout(r, 500)); continue; }
      busy.add(j);
      try {
        const key = label(j);
        if (!done.has(key)) {
          s ||= await session();
          const n = await s.count(fields(j));
          const parts = n > CAP ? split(j, n) : null;
          if (parts) queue.unshift(...parts);
          else if (n) {
            const buf = await s.export();
            if (buf.subarray(0, 2).toString() !== 'PK') throw new Error('export is not xlsx');
            fs.writeFileSync(path.join(RAW, 'tx_' + key + '.xlsx'), buf);
            progress.got++; rows += Math.min(n, CAP);
          }
          log({ key, q: fields(j), n, of: j.of, split: !!parts, capped: n > CAP && !parts });
          done.add(key);
        }
      } catch (e) {
        errs++; s = null; j.tries = (j.tries || 0) + 1;
        if (j.tries < 6) queue.push(j); else log({ key: label(j), q: fields(j), error: e.message });
        console.log('retry', label(j), e.message);
        await new Promise(r => setTimeout(r, 5000));
      }
      busy.delete(j); save();
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  save();
  console.log('exports', progress.got, 'rows', rows, 'errors', errs, 'pieces left', queue.length, 'seconds', Math.round((Date.now() - T0) / 1000));
})();
