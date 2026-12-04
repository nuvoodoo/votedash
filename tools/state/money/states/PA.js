'use strict';
// Pennsylvania: Department of State, Bureau of Campaign Finance & Lobbying Disclosure, full campaign finance exports
// (filer / contrib / expense / receipt files per election year). Each report row in the filer file states the
// committee's BEGINNING balance and its unitemized MONETARY contributions; every itemized contribution, expenditure and
// other receipt is in the detail files. Check per report: stated beginning + monetary contributions (itemized +
// unitemized) + other receipts − expenditures = the next report's stated beginning balance.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const L = require('../lib');

const ST = 'PA';
const BASE = 'https://www.pa.gov/content/dam/copapwp-pagov/en/dos/resources/voting-and-elections/campaign-finance/campaign-finance-data/';
const PAGE = 'https://www.pa.gov/agencies/dos/resources/voting-and-elections-resources/campaign-finance-data';
const CAL = 'https://www.pa.gov/agencies/dos/programs/voting-and-elections/campaign-finance/reporting-dates';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';

// "complete as of" dates from the Department's 2024/2025/2026 reporting-date calendars (cycles 1-7)
const END = {
  2024: { 6: '2024-11-25', 7: '2024-12-31' },
  2025: { 1: '2025-03-31', 2: '2025-05-05', 3: '2025-06-09', 4: '2025-09-15', 5: '2025-10-20', 6: '2025-11-24', 7: '2025-12-31' },
  2026: { 1: '2026-03-30', 2: '2026-05-04', 3: '2026-06-08', 4: '2026-09-14', 5: '2026-10-19', 6: '2026-11-23', 7: '2026-12-31' },
};
const OFFICE = { lower: 'STH', upper: 'STS', Governor: 'GOV', 'Lieutenant Governor': 'LTG', 'Attorney General': 'ATT', 'State Treasurer': 'TRE', 'Auditor General': 'AUD' };

// The export files are comma separated with quoted text, but quotes inside names are not doubled (O"Malley) and
// some text fields hold line breaks. A quote closes a field only when a comma or the end of the record follows it.
function fields(s) {
  const out = []; let cur = '', q = false, i = 0;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"' && (i + 1 === s.length || s[i + 1] === ',')) q = false; else cur += ch; }
    else if (ch === '"' && cur === '') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return { f: out, open: q };
}
async function each(file, want, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'latin1' }), crlfDelay: Infinity });
  let buf = null, first = true, bad = 0;
  for await (const line of rl) {
    if (first) { first = false; continue; }
    const s = buf == null ? line : buf + '\n' + line;
    const p = fields(s);
    if (p.open || p.f.length < want) { if (s.length < 20000) { buf = s; continue; } bad++; buf = null; continue; }
    buf = null;
    if (p.f.length !== want) { bad++; continue; }
    fn(p.f);
  }
  return bad;
}
const r2 = n => Math.round(n * 100) / 100;
// some names in the export carry HTML entities (&amp; &#39;)
const ent = s => String(s).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (hay, w) => (' ' + hay + ' ').includes(' ' + w + ' ');
const nextDay = d => new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);

(async () => {
  const dir = {};
  for (const y of ['2024', '2025', '2026']) {
    const zip = L.get(ST, BASE + y + '.zip');
    const files = L.unzip(zip);
    dir[y] = k => files.find(f => path.basename(f).toLowerCase() === `${k}_${y}.txt`);
  }
  L.get(ST, BASE + 'readme-cf-data.txt');

  // ---- filer rows (one per report filed)
  const rows = [];
  for (const y of ['2024', '2025', '2026']) {
    await each(dir[y]('filer'), 22, f => rows.push({
      cfid: f[0], id: f[1].trim(), y: +f[2], sub: f[3], cyc: +f[4], amend: f[5], type: f[7], name: ent(f[8]).trim().replace(/\s+/g, ' '),
      office: f[9].trim(), dist: f[10].trim(), begin: L.num(f[19]), monetary: L.num(f[20]),
    }));
  }
  const byId = new Map();
  for (const r of rows) { const a = byId.get(r.id) || []; a.push(r); byId.set(r.id, a); }

  // ---- roster -> committee: a political committee (filer type 2) with reports in 2025/26 whose name carries the
  // officeholder's last name and either their first name or (on any report) their own office and district.
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const matched = [], unmatched = [];
  for (const p of roster) {
    const oc = OFFICE[p.office]; if (!oc) { unmatched.push([p, 'office not mapped']); continue; }
    const leg = oc === 'STH' || oc === 'STS';
    const toks = norm(p.name).split(' ').filter(t => !/^(JR|SR|II|III|IV)$/.test(t));
    const last = toks[toks.length - 1], firsts = new Set([toks[0]]);
    const key = r => r.office + '|' + (r.office === 'STH' || r.office === 'STS' ? String(Number(r.dist)) : '');
    // seats: the roster seat plus any seat the officeholder filed for as a candidate (filer type 1) under their own
    // first and last name (e.g. a treasurer running for governor); those filings also give the legal first name
    const seats = new Set([oc + '|' + (leg ? String(p.district) : '')]);
    for (const r of rows) if (r.type === '1' && r.office && has(norm(r.name), last) && (seats.has(key(r)) || has(norm(r.name), toks[0]))) seats.add(key(r));
    const seat = r => seats.has(key(r));
    for (const r of rows) if (r.type === '1' && seat(r) && has(norm(r.name), last)) for (const t of norm(r.name).split(' ')) if (t !== last && t.length > 1) firsts.add(t);
    const cands = [];
    for (const [id, rs] of byId) {
      if (!rs.some(r => r.type === '2')) continue;
      if (!rs.some(r => r.y >= 2025)) continue;
      const nm = norm(rs[rs.length - 1].name);
      if (!has(nm, last)) continue;
      const bySeat = rs.some(seat);
      const byFirst = [...firsts].some(t => has(nm, t));
      const otherSeat = rs.some(r => r.office && !seat(r) && !(leg && (r.office === 'STH' || r.office === 'STS')));
      if ((bySeat || byFirst) && !otherSeat) cands.push({ id, nm, bySeat, byFirst });
    }
    let pick = cands;
    if (pick.length > 1) pick = cands.filter(c => c.bySeat && c.byFirst);
    if (pick.length > 1) pick = pick.filter(c => has(c.nm, toks[0]));
    if (!pick.length && cands.filter(c => c.bySeat).length === 1) pick = cands.filter(c => c.bySeat);
    if (pick.length === 1) matched.push({ p, id: pick[0].id });
    else unmatched.push([p, cands.length ? 'ambiguous: ' + cands.map(c => c.id + ' ' + c.nm).join(' / ') : 'no committee found']);
  }
  const need = new Set(matched.map(m => m.id));

  // ---- reports per committee, 2025-26, latest filing (amendment) per election year + cycle
  const reps = new Map();
  for (const r of rows) {
    if (!need.has(r.id) || r.y < 2024) continue;
    const k = r.id + '|' + r.y + '|' + r.cyc;
    const o = reps.get(k);
    if (!o || r.sub > o.sub || (r.sub === o.sub && +r.cfid > +o.cfid)) reps.set(k, r);
  }
  const use = new Set([...reps.values()].map(r => r.cfid));

  // ---- detail files: itemized contributions, other receipts, expenditures per report
  const agg = new Map(); const A = id => { let a = agg.get(id); if (!a) agg.set(id, a = { contrib: 0, inkind: 0, receipts: 0, spent: 0, items: [] }); return a; };
  const bad = {};
  for (const y of ['2025', '2026']) {
    bad['contrib' + y] = await each(dir[y]('contrib'), 26, f => {
      if (!use.has(f[0])) return;
      const amt = L.num(f[20] || 0) + L.num(f[22] || 0) + L.num(f[24] || 0);
      const a = A(f[0]);
      if (/^II/.test(f[5])) { a.inkind += amt; return; }        // Schedule II: in-kind contributions (no cash)
      a.contrib += amt; a.items.push([ent(f[6]).trim().replace(/\s+/g, ' '), amt]);
    });
    bad['receipt' + y] = await each(dir[y]('receipt'), 14, f => { if (use.has(f[0])) A(f[0]).receipts += L.num(f[13]); });
    bad['expense' + y] = await each(dir[y]('expense'), 14, f => { if (use.has(f[0])) A(f[0]).spent += L.num(f[12]); });
  }

  const filers = [], checks = [], notes = [];
  for (const { p, id } of matched) {
    // the regular reports (cycles 1-7) in calendar order. Special-election reports (cycles 8/9) overlap them (the next
    // regular report starts from the same beginning balance) and are not chained. A filing that states no balance and
    // has no entries at all (beginning 0, nothing itemized) carries no figures and is skipped.
    const all = [...reps.values()].filter(r => r.id === id);
    const empty = r => { const a = agg.get(r.cfid); return r.begin === 0 && r.monetary === 0 && (!a || (!a.items.length && !a.inkind && !a.receipts && !a.spent)); };
    const chain = all.filter(r => r.cyc <= 7 && END[r.y] && END[r.y][r.cyc]).sort((a, b) => END[a.y][a.cyc] < END[b.y][b.cyc] ? -1 : 1);
    const prior = chain.filter(r => r.y === 2024).pop();
    const cur = chain.filter(r => r.y >= 2025 && !empty(r));
    if (!cur.length) { notes.push(`${p.name}: no 2025-26 report`); continue; }
    const first = cur[0];
    const from = first.y === 2025 && prior && prior.cyc === 7 ? '2025-01-01' : prior ? nextDay(END[prior.y][prior.cyc]) : /^2025/.test(id) ? '2025-01-01' : null;
    if (!from) { notes.push(`${p.name}: no 2024 report, so the start of the first 2025 report is not known; left out`); continue; }
    // reports whose closing balance is stated (as the next report's beginning) are the period we can verify
    const done = [];
    for (let i = 0; i + 1 < cur.length; i++) {
      const r = cur[i], n = cur[i + 1], a = agg.get(r.cfid) || A(r.cfid);
      const ours = r2(r.begin + r.monetary + a.contrib + a.receipts - a.spent);
      checks.push({ who: p.id, what: `${r.y} cycle ${r.cyc} report: beginning ${r.begin} + contributions + receipts − expenditures = beginning of ${n.y} cycle ${n.cyc} report`, ours, official: r2(n.begin) });
      done.push(r);
    }
    if (!done.length) { notes.push(`${p.name}: only one 2025-26 report, its closing balance is not stated yet`); continue; }
    const last = done[done.length - 1], after = cur[done.length];
    let raised = 0, spent = 0; const tot = new Map();
    for (const r of done) {
      const a = agg.get(r.cfid);
      raised += r.monetary + a.contrib + a.receipts; spent += a.spent;
      for (const [n, v] of a.items) { const k = norm(n); const e = tot.get(k) || [n, 0]; e[1] += v; tot.set(k, e); }
    }
    const nm = all[all.length - 1].name;
    filers.push({
      name: p.name, office: p.office, district: p.district, party: p.party, committee: nm, id: p.id,
      from, to: END[last.y][last.cyc],
      raised: r2(raised), spent: r2(spent), cash: r2(after.begin),
      top: [...tot.values()].map(([n, v]) => [n, r2(v)]).sort((a, b) => b[1] - a[1]).slice(0, 10),
      src: { url: 'https://www.campaignfinanceonline.pa.gov/Pages/CFReportSearch.aspx', label: `PA Department of State campaign finance reports, filer ID ${id}` },
    });
  }
  for (const [p, why] of unmatched) notes.push(`${p.name} (${p.office} ${p.district || ''}): ${why}`);
  console.log('unparsed lines', JSON.stringify(bad));
  console.log(notes.join('\n'));
  L.write(ST, {
    authority: 'Pennsylvania Department of State, Bureau of Campaign Finance and Lobbying Disclosure',
    cycle: '2025–26',
    sources: [
      { label: 'PA Department of State: Full Campaign Finance Report Export (2024, 2025, 2026)', url: PAGE },
      { label: 'PA Department of State: campaign finance reporting dates', url: CAL },
    ],
    filers, checks,
  });
})();
