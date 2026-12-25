'use strict';
// Ohio: Ohio Secretary of State, Campaign Finance bulk downloads (www.ohiosos.gov/campaign-finance, "FTP / file downloads"),
// downloaded in a browser from campaignfinance.ohiosos.gov/public/cf/downloads into RAW/OH.
// Files read: Committee_Contribution_{year}.csv and Committee_Expenditure_{year}.csv, 1990-2026 (candidate, PAC, party and
// legislative campaign fund committees); registries Active_Candidates.csv, Active_PACs.csv, Active_Parties.csv.
// One filer record per committee (Filing Entity ID) per file year: every contribution row (Transaction Type "Contribution"
// is raised; other receipt types go to `loans`), every expenditure row (spent). A transaction id repeated in a file (an
// amended report restates it) counts once, the last row winning. The files state no totals, so no check can be made.
// The years are processed one at a time and written in gzip parts: data/OH.json.gz (sources), data/OH.N.json.gz (filers).
const fs = require('fs'), path = require('path'), readline = require('readline');
const L = require('../lib');
const ST = 'OH';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const BASE = 'https://campaignfinance.ohiosos.gov/public/cf/downloads';

// Line-based reader. A record is parsed leniently: a quote opens a quoted field only at the start of a field and closes it only
// before a comma or the end of the record; any other quote is literal text (O"CONOR, 6" poles). A record with too few fields
// takes the next physical line (a quoted field with line breaks, or a stray line break inside an unquoted field) until the
// field count matches. A record that never matches is kept, padded or with its raw text, and reported in `recovered`.
const lenient = (s, fb, alt) => { const o = []; let i = 0; for (;;) { let c = ''; if (s[i] === '"' && !(alt === 2 && /^"[^",]+"[ \t]*[^",\s]/.test(s.slice(i, i + 300)))) { const i0 = i; i++; for (;;) { if (i >= s.length) { if (fb) { const j = s.indexOf(',', i0 + 1); if (j >= 0) { o.push(s.slice(i0, j)); i = j + 1; c = null; break; } } o.push(c); return o; } if (s[i] === '"') { if (alt) { const m = /^("?)"[ \t]*(?=,|$)/.exec(s.slice(i, i + 12)); if (m) { c += m[1]; i += m[0].length; break; } } if (s[i + 1] === '"') { c += '"'; i += 2; continue; } if (i + 1 >= s.length || s[i + 1] === ',') { i++; break; } } c += s[i++]; } if (c === null) continue; if (i >= s.length) { o.push(c); return o; } i++; o.push(c); continue; }
  const j = s.indexOf(',', i); if (j < 0) { o.push(s.slice(i)); return o; } o.push(s.slice(i, j)); i = j + 1; } };
const recovered = [];
const rows = async function* (f) {
  // UTF-8 text
  const r = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity }); let h = null, buf = [], ln = 0, start = 0;
  const mk = (a, how, raw) => { const o = {}; h.forEach((k, i) => o[k.toLowerCase()] = (a[i] ?? '').replace(/\s+/g, ' ').trim()); if (how && how.startsWith('field count')) { const m = /,(\d\d\/\d\d\/\d{4}),("-?\True-?[\d,.]+"|-?\True-?[\d.]+),/.exec(raw); if (m) { o['transaction date'] = m[1]; o['transaction amount'] = m[2].replace(/"/g, ''); } } if (how) { o.__how = how; o.__raw = raw; recovered.push({ file: f.split(/[\\/]/).pop(), line: start, id: (a[0] || '').trim(), how, raw }); } return o; };
  const emit = function* (flush) {
    while (buf.length) {
      const joined = buf.join('\n'); let a = lenient(joined); if (a.length !== h.length) { const b = lenient(joined, false, true); if (b.length === h.length) a = b; else { const c = lenient(joined, false, 2); if (c.length === h.length) a = c; } }
      if (a.length === h.length) { yield mk(a, buf.length > 1 ? `joined ${buf.length} physical lines` : (((joined.match(/"/g) || []).length % 2) ? 'stray quote kept as text' : null), joined); buf = []; return; }
      if (a.length > h.length || (flush ? true : buf.length >= 12)) { // cannot be matched: keep the first physical line as its own row
        const first = buf[0]; let fa = lenient(first, true, 2); if (fa.length !== h.length) fa = lenient(first, true); if (buf.length > 1 && fa.length < h.length) { /* retry as single line */ }
        yield mk(fa, `field count ${fa.length} of ${h.length}; kept as filed`, first); buf = buf.slice(1); start++; continue; }
      return; } };
  for await (const l of r) { ln++; if (!h) { h = lenient(l).map(x => x.trim()); continue; } if (!buf.length) start = ln; buf.push(l); yield* emit(false); }
  yield* emit(true);
};const amt = s => { s = String(s || '').trim(); if (!s) return 0; const neg = /^\(.*\)$|-/.test(s); const n = Number(s.replace(/[^0-9.]/g, '')) || 0; return Math.round((neg ? -n : n) * 100) / 100; };
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const money = n => Math.round(n * 100) / 100;
const cap = s => s.replace(/\S+/g, w => w[0] + w.slice(1).toLowerCase()).replace(/\b(Mc|Mac)(\w)/g, (_, a, b) => a + b.toUpperCase());
const person = (last, first, mid) => [first, mid, last].filter(Boolean).join(' ');
const place = r => [r['contributor address city'] || r['payee address city'], r['contributor address state'] || r['payee address state']].filter(x => x && x !== 'NA').join(', ');

const YEARS = []; for (let y = 1990; y <= 2026; y++) YEARS.push(String(y));
const TYPE = t => /^Candidate/i.test(t) ? 'candidate' : /Party|Legislative/i.test(t) ? 'party' : 'pac';
const zlib = require('zlib');
const DATA = path.join(__dirname, '..', 'data');
const PART = 100e6;

(async () => {
  // registries
  const reg = new Map(); // entity id -> candidate registrations
  for await (const r of rows(L.local(ST, 'Active_Candidates.csv'))) { (reg.get(r['filing entity id']) || reg.set(r['filing entity id'], []).get(r['filing entity id'])).push(r); }
  const cyOf = r => Number((/^(\d{4})/.exec(r['election cycle']) || [])[1]) || 0;
  const pick = (id, yr) => { const a = reg.get(id); if (!a) return null; return [...a].sort((x, y) => Math.abs(cyOf(x) - Number(yr)) - Math.abs(cyOf(y) - Number(yr)) || cyOf(y) - cyOf(x))[0]; };
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const norm = s => String(s || '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\b(JR|SR|II|III|IV)\b/g, '').replace(/\s+/g, ' ').trim();
  const link = (c, ch, dist) => { if (!c || !ch) return null; const last = norm(c['candidate last name']), first = norm(c['candidate first name']);
    const hits = roster.filter(p => p.office === ch && String(p.district) === String(Number(dist)) && (() => { const w = norm(p.name).split(' '); return norm(p.name).includes(last) && w[0] && (w[0] === first.split(' ')[0] || w[0][0] === first[0] && first.length < 3); })());
    return hits.length === 1 ? hits[0].id : null; };

  fs.mkdirSync(DATA, { recursive: true });
  for (const f of fs.readdirSync(DATA)) if (/^OH\.\d+\.json\.gz$/.test(f)) fs.rmSync(path.join(DATA, f));
  let buf = [], size = 0, part = 0, total = 0;
  const flush = () => { if (!buf.length) return; part++; fs.writeFileSync(path.join(DATA, `${ST}.${part}.json.gz`), zlib.gzipSync('{"filers":[' + buf.join(',') + ']}', { level: 9 })); buf = []; size = 0; };
  const add = f => { const s = JSON.stringify(f); buf.push(s); size += s.length; total++; if (size > PART) flush(); };
  const seen = new Set(), linked = new Set();

  for (const yr of YEARS) {
    const fc = new Map();
    const acc = r => { const id = r['filing entity id']; let e = fc.get(id); if (!e) fc.set(id, e = { id, name: r['filing entity name'], committee: r['campaign committee name'], type: TYPE(r['registration type']), raised: 0, spent: 0, donors: new Map(), payees: new Map(), loans: [], kinds: {}, lo: null, hi: null, tx: new Map(), etx: new Map() }); return e; };
    const span = (e, d) => { const x = iso(d); if (!x) return; const y = Number(x.slice(0, 4)); if (y < Number(yr) - 1 || y > Number(yr) + 1) return; if (!e.lo || x < e.lo) e.lo = x; if (!e.hi || x > e.hi) e.hi = x; };
    let n = 0, dup = 0, dupOther = 0, blank = 0;
    for await (const r of rows(L.local(ST, `Committee_Contribution_${yr}.csv`))) {
      const nm = (r['contributor entity name'] || person(r['contributor last name'], r['contributor first name'], r['contributor middle name'])) || '(not stated)';
      const kind = r['contributor type'] === 'Individual' ? 'individual' : r['contributor pac number'] ? 'committee' : 'other';
      const e = acc(r); n++;
      const t = [r['transaction type'], amt(r['transaction amount']), nm, place(r), kind, /In-Kind/i.test(r['transaction sub type']), r['transaction date']];
      let k = r['transaction id'] || '#' + (++blank), old = e.tx.get(k);
      if (old && old[2] !== nm) { dupOther++; k += '|' + nm; } else if (old) dup++;
      e.tx.set(k, t); }
    for await (const r of rows(L.local(ST, `Committee_Expenditure_${yr}.csv`))) {
      const nm = (r['payee entity name'] || person(r['payee last name'], r['payee first name'], r['payee middle name'])) || '(not stated)';
      const e = acc(r); n++;
      let k = r['transaction id'] || '#' + (++blank), old = e.etx.get(k);
      if (old && old[1] !== nm) { dupOther++; k += '|' + nm; } else if (old) dup++;
      e.etx.set(k, [amt(r['transaction amount']), nm, r.purpose, r['transaction date']]); }

    for (const e of fc.values()) {
      const hasExp = e.etx.size > 0, hasCon = e.tx.size > 0;
      for (const [type, a, nm, pl, kind, inkind, date] of e.tx.values()) {
        span(e, date);
        if (type !== 'Contribution') { e.loans.push([nm, a, type, iso(date)]); continue; }
        e.raised += a; e.kinds[kind] = (e.kinds[kind] || 0) + a;
        if (inkind) e.kinds.inkind = (e.kinds.inkind || 0) + a;
        const k = nm.toUpperCase() + '|' + pl; let d = e.donors.get(k); if (!d) e.donors.set(k, d = { name: nm, place: pl, c: 0, n: 0 }); d.c += a; d.n++; }
      for (const [a, nm, purpose, date] of e.etx.values()) {
        span(e, date); e.spent += a;
        const k = nm.toUpperCase(); let p = e.payees.get(k); if (!p) e.payees.set(k, p = { name: nm, c: 0, n: 0, pur: new Map() }); p.c += a; p.n++; if (purpose) p.pur.set(purpose, (p.pur.get(purpose) || 0) + 1); }
      const c = e.type === 'candidate' ? pick(e.id, yr) : null;
      const ch = c ? (/^House$/i.test(c['office sought']) ? 'lower' : /^Senate$/i.test(c['office sought']) ? 'upper' : null) : null;
      const fl = (e.name || '').split(',').map(x => x.trim());
      const nm = e.type !== 'candidate' ? e.name : c ? person(cap(c['candidate last name']), cap(c['candidate first name']), c['candidate middle name'] && cap(c['candidate middle name'])) : (fl.length > 1 ? cap(fl.slice(1).join(' ') + ' ' + fl[0]) : cap(e.name || ''));
      const contributors = [...e.donors.values()].sort((a, b) => b.c - a.c).map(d => [d.name, money(d.c), d.n, d.place, '']);
      const payees = [...e.payees.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, [...x.pur.entries()].sort((a, b) => b[1] - a[1]).map(y => y[0])[0] || '']);
      const id = link(c, ch, c && c.district); if (id) linked.add(id);
      seen.add(e.id);
      add({ name: nm, office: c ? c['office sought'] : null, district: c && c.district && c.district !== '0' ? c.district : null, party: c ? c.party : null, committee: e.committee || e.name, id,
        cycle: yr + ' reports', type: e.type, from: e.lo, to: e.hi, raised: hasCon ? money(e.raised) : null, spent: hasExp ? money(e.spent) : null, cash: null,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: payees.length ? payees : null, loans: e.loans.length ? e.loans : null,
        kinds: Object.fromEntries(Object.entries(e.kinds).map(([k, v]) => [k, money(v)])), src: { url: BASE, label: `Ohio Secretary of State campaign finance files for ${yr}` } });
      e.tx = e.etx = e.donors = e.payees = null;
    }
    console.log(yr, 'rows', n, 'committees', fc.size, 'restated ids', dup, 'same id other name (both kept)', dupOther, 'blank ids', blank);
  }
  // registered committees and candidates with no transactions in the files
  for (const [f, type] of [['Active_PACs.csv', 'pac'], ['Active_Parties.csv', 'party']]) for await (const r of rows(L.local(ST, f))) {
    if (seen.has(r['filing entity id'] || r['committee id'] || Object.values(r)[0])) continue;
    add({ name: r['committee name'], office: null, district: null, party: null, committee: r['committee name'], id: null, cycle: null, type, from: null, to: null, raised: null, spent: null, cash: null, top: null, src: { url: BASE, label: 'Ohio Secretary of State registry ' + f } }); }
  for (const [id, a] of reg) if (!seen.has(id)) for (const c of a) add({ name: person(cap(c['candidate last name']), cap(c['candidate first name'])), office: c['office sought'], district: c.district && c.district !== '0' ? c.district : null, party: c.party, committee: c['campaign committee name'], id: null, cycle: c['election cycle'], type: 'candidate', from: null, to: null, raised: null, spent: null, cash: null, top: null, src: { url: BASE, label: 'Ohio Secretary of State registry Active_Candidates.csv' } });
  flush();
  L.write(ST, { authority: 'Ohio Secretary of State, Campaign Finance', cycle: '1990-2026 reports', sources: { all: [{ url: BASE, label: 'Ohio Secretary of State campaign finance bulk downloads' }] }, filers: [], checks: [], notes: [] });
  console.log('TOTAL filer records', total, 'parts', part, 'linked officeholders', linked.size, '/', roster.length, 'recovered rows', recovered.length);
})().catch(e => { console.error(e); process.exit(1); });
