'use strict';
// District of Columbia Board of Elections: certified general-election results, precinct-level CSV (one row per
// precinct x contest x candidate). Checks: every candidate's citywide sum and every contest total against the certified
// XML report of the same election (same authority, citywide totals per candidate).
const { get, text, csv, num, builder, write } = require('../lib');
const st = 'DC';
const BASE = 'https://electionresults.dcboe.org/Downloads/Reports/';
const YEARS = { 2016: 'November_8_2016', 2018: 'November_6_2018', 2020: 'November_3_2020', 2022: 'November_8_2022', 2024: 'November_5_2024', 2026: 'November_3_2026' };
const WARDS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8 };
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// contest name -> { o, office, d } or null (not a contest we keep)
function classify(name) {
  const n = clean(name).toUpperCase();
  if (/^MAYOR OF THE DISTRICT/.test(n)) return { o: 'x', office: 'MAYOR', d: null };
  if (/^ATTORNEY GENERAL FOR THE DISTRICT/.test(n)) return { o: 'x', office: 'ATTORNEY GENERAL', d: null };
  if (/^CHAIRMAN OF THE COUNCIL/.test(n)) return { o: 'j', office: 'COUNCIL', d: 'Chairman' };
  if (/^AT ?- ?LARGE MEMBER OF THE COUNCIL/.test(n)) return { o: 'j', office: 'COUNCIL', d: 'At-Large' };
  const w = n.match(/^WARD (\w+) MEMBER OF THE COUNCIL/); if (w && WARDS[w[1]]) return { o: 'j', office: 'COUNCIL', d: 'Ward ' + WARDS[w[1]] };
  return null;
}
const keyOf = c => c.o + '|' + c.office + '|' + c.d;
const isWrite = n => /^WRITE-?IN$/i.test(n);
const isStat = n => /^(OVER VOTES|UNDER VOTES)$/i.test(n) || /^(REGISTERED VOTERS|BALLOTS CAST)/i.test(n);
// 2020+ files prefix the candidate with the party code ("IND Christina D. Henderson")
const candName = (n, p) => { n = clean(n); p = clean(p); return p && n.toUpperCase().startsWith(p.toUpperCase() + ' ') ? n.slice(p.length + 1).trim() : n; };

// certified XML: { key: { cands: Map(name -> votes), w, over, under } }, plus citywide ballots cast
function readXml(f) {
  const s = text(f), out = {}; let ballots = null;
  const contests = s.includes('<CONTEST ')
    ? [...s.matchAll(/<CONTEST [^>]*CONTEST_NAME="([^"]*)">([\s\S]*?)<\/CONTEST>/g)].map(m => [m[1], [...m[2].matchAll(/<CANDIDATE PARTY="([^"]*)" CANDIDATE="([^"]*)" VOTES="(\d+)"/g)].map(r => ({ p: r[1], n: r[2], v: +r[3] }))])
    : [...s.matchAll(/<ContestDataExportViewModel>\s*<ContestName>([^<]*)<\/ContestName>([\s\S]*?)<\/ContestDataExportViewModel>/g)].map(m => [m[1], [...m[2].matchAll(/<ElectionDataExportViewModel>([\s\S]*?)<\/ElectionDataExportViewModel>/g)].map(r => ({ n: (r[1].match(/<Candidate>([^<]*)</) || [])[1] || '', p: (r[1].match(/<Party>([^<]*)</) || [])[1] || '', v: +(r[1].match(/<Votes>(\d+)</) || [])[1] }))]);
  for (const [name, rows] of contests) {
    if (/^BALLOTS CAST - TOTAL/i.test(clean(name))) ballots = rows[0].v;
    const c = classify(name); if (!c) continue;
    const e = out[keyOf(c)] = { cands: new Map(), w: 0, over: 0, under: 0 };
    for (const r of rows) {
      const n = candName(r.n.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'), r.p);
      if (isWrite(n)) e.w += r.v; else if (/^OVER VOTES$/i.test(n)) e.over += r.v; else if (/^UNDER VOTES$/i.test(n)) e.under += r.v;
      else e.cands.set(n.toUpperCase(), (e.cands.get(n.toUpperCase()) || 0) + r.v);
    }
  }
  return { out, ballots };
}

const b = builder(st), checks = [], sources = {};
for (const [y, stem] of Object.entries(YEARS)) {
  const url = BASE + stem + '_General_Election_Certified_Results.csv', xurl = BASE + stem + '_General_Election_Certified_Results.xml';
  const src = { url, label: `DCBOE ${y} General Election Certified Results (precinct CSV)` };
  sources[y] = [{ label: src.label, url }, { label: `DCBOE ${y} General Election Certified Results (XML)`, url: xurl }];
  const rows = csv(text(get(st, url)));
  const h = rows[0].map(x => clean(x).toUpperCase());
  const ci = k => h.indexOf(k);
  const C = { contest: ci('CONTEST_NAME') >= 0 ? ci('CONTEST_NAME') : ci('CONTESTNAME'), cand: ci('CANDIDATE'), party: ci('PARTY'), votes: ci('VOTES') };
  // our citywide sums per contest (for checks and magnitude)
  const ours = {}; let ballots = 0;
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    if (/^BALLOTS CAST - TOTAL/i.test(clean(r[C.contest]))) ballots += num(r[C.votes]);
    const c = classify(r[C.contest]); if (!c) continue;
    const n = candName(r[C.cand], r[C.party]), v = num(r[C.votes]);
    const e = ours[keyOf(c)] ||= { c, cands: new Map(), w: 0, over: 0, under: 0 };
    if (isWrite(n)) e.w += v; else if (/^OVER VOTES$/i.test(n)) e.over += v; else if (/^UNDER VOTES$/i.test(n)) e.under += v;
    else if (!isStat(n)) e.cands.set(n.toUpperCase(), (e.cands.get(n.toUpperCase()) || 0) + v);
  }
  const { out: off } = readXml(get(st, xurl));
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const c = classify(r[C.contest]); if (!c) continue;
    const n = candName(r[C.cand], r[C.party]); if (isStat(n)) continue;
    // at-large: seats = (candidate votes + write-ins + over + under) / citywide ballots cast (sum of the file's BALLOTS CAST rows), rounded
    const e = ours[keyOf(c)];
    const mag = c.d === 'At-Large' ? Math.round(([...e.cands.values()].reduce((a, v) => a + v, 0) + e.w + e.over + e.under) / ballots) : 1;
    b.add({ y: +y, o: c.o, office: c.office, d: c.d, mag, name: n, party: clean(r[C.party]) === 'STG' ? 'DC STATEHOOD GREEN' : clean(r[C.party]), votes: num(r[C.votes]), writein: isWrite(n), src });
  }
  for (const [k, e] of Object.entries(ours)) {
    const o = off[k];
    if (!o) { checks.push({ what: `${y} ${k} present in certified XML`, ours: 1, official: 0 }); continue; }
    for (const [n, v] of e.cands) checks.push({ what: `${y} ${k} ${n}`, ours: v, official: o.cands.has(n) ? o.cands.get(n) : null });
    for (const n of o.cands.keys()) if (!e.cands.has(n)) checks.push({ what: `${y} ${k} ${n} (in XML only)`, ours: null, official: o.cands.get(n) });
    checks.push({ what: `${y} ${k} write-in`, ours: e.w, official: o.w });
    const sum = x => [...x.cands.values()].reduce((a, v) => a + v, 0) + x.w;
    checks.push({ what: `${y} ${k} contest total`, ours: sum(e), official: sum(o) });
  }
}
write(st, { authority: 'District of Columbia Board of Elections', sources, contests: b.contests(), checks });
