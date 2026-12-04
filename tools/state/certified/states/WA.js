'use strict';
// Washington: Secretary of State results exports (results.vote.wa.gov, 2016-2024; results.votewa.gov All Results, 2026).
// Contests are built by summing the county rows (AllCounties.csv / 'Precinct Results' sheet, which is per county) and checked
// candidate by candidate against the statewide/district totals the same authority publishes (Legislative.csv +
// StateExecutive.csv / 'Summary Results' sheet).
const { get, text: rawText, csv, xlsx, num, builder, write } = require('../lib');
const dec = s => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
const parse = f => csv(rawText(f)).map(r => r.map(dec));
const ST = 'WA';
const b = builder(ST), checks = [], sources = {};
const EXEC = /^(GOVERNOR|LT\. GOVERNOR|SECRETARY OF STATE|STATE TREASURER|STATE AUDITOR|ATTORNEY GENERAL|COMMISSIONER OF PUBLIC LANDS|SUPERINTENDENT OF PUBLIC INSTRUCTION|INSURANCE COMMISSIONER)$/;
const OFFICE = { 'LT. GOVERNOR': 'LIEUTENANT GOVERNOR' };
const partyOf = p => String(p || '').replace(/^\(Prefers\s+/i, '').replace(/\s*Party\)?$/i, '').replace(/\)$/, '').trim();
const isWrite = n => /^write-?in$/i.test(String(n).trim());

// race name -> { o, office, d } or null. Handles "LEGISLATIVE DISTRICT 9 - State Senator", "Legislative District 9 State Senator",
// "Washington State Governor", "Lt. Governor".
function race(r) {
  const s = String(r).toUpperCase().replace(/\s+/g, ' ').trim();
  let m = s.match(/^LEGISLATIVE DISTRICT (\d+)\s*-?\s*STATE (SENATOR|REPRESENTATIVE POS\. ?(\d))(.*)$/);
  if (m) {
    if (m[4].trim()) throw new Error('unexpected race suffix ' + r);
    return m[2] === 'SENATOR' ? { o: 'u', office: 'STATE SENATOR', d: m[1] } : { o: 'l', office: 'STATE REPRESENTATIVE POS. ' + m[3], d: m[1] };
  }
  const e = s.replace(/^(WASHINGTON STATE( - )?|STATEWIDE - )\s*/, '');
  if (EXEC.test(e)) return { o: 'x', office: OFFICE[e] || e, d: null };
  return null;
}
// 2022 Secretary of State was a special election for the unexpired term (the only statewide executive race that year)
const special = (y, r) => +y === 2022 && r.office === 'SECRETARY OF STATE';
const key = r => [r.o, r.office, r.d].join('|');
// 2022 LD 10 State Representative Pos. 1 went to a mandatory machine recount; the SoS "Amended Canvass of the Returns"
// (Dec 16, 2022) supersedes the canvass totals in these exports, but it exists only as a scanned image (no text layer), so the
// contest is left out rather than published with superseded numbers.
const SUPERSEDED = new Set(['2022|l|STATE REPRESENTATIVE POS. 1|10']);
const superseded = (y, r) => SUPERSEDED.has([y, r.o, r.office, r.d].join('|'));

const YEARS = { 2016: '20161108', 2018: '20181106', 2020: '20201103', 2022: '20221108', 2024: '20241105' };
for (const [y, d] of Object.entries(YEARS)) {
  const base = `https://results.vote.wa.gov/results/${d}/export/${d}_`;
  const fCounty = get(ST, base + 'AllCounties.csv'), fLeg = get(ST, base + 'Legislative.csv'), fEx = get(ST, base + 'StateExecutive.csv');
  const srcC = { url: base + 'AllCounties.csv', label: `Washington SoS, ${y} General Election results by county (AllCounties.csv)` };
  sources[y] = [srcC, { label: `Washington SoS, ${y} General Election legislative results`, url: base + 'Legislative.csv' }, { label: `Washington SoS, ${y} General Election state executive results`, url: base + 'StateExecutive.csv' }];
  // official district/statewide totals: party per candidate + check targets
  const off = new Map();
  for (const f of [fLeg, fEx]) {
    const rows = parse(f); const h = rows[0];
    for (const row of rows.slice(1)) {
      if (row.length < 4) continue;
      const o = Object.fromEntries(h.map((k, i) => [k, row[i]]));
      const r = race(o.Race); if (!r || superseded(y, r)) continue;
      const k = key(r); if (!off.has(k)) off.set(k, { r, cand: new Map(), w: 0 });
      const c = off.get(k);
      if (isWrite(o.Candidate)) c.w += num(o.Votes); else c.cand.set(o.Candidate.trim(), { v: num(o.Votes), p: partyOf(o.Party) });
    }
  }
  // county rows summed
  const ours = new Map();
  const rows = parse(fCounty); const h = rows[0];
  for (const row of rows.slice(1)) {
    if (row.length < 5) continue;
    const o = Object.fromEntries(h.map((k, i) => [k, row[i]]));
    const r = race(o.Race); if (!r || superseded(y, r)) continue;
    const k = key(r); const offc = off.get(k);
    if (!offc) throw new Error(`${y} county race not in statewide export: ${o.Race}`);
    const wi = isWrite(o.Candidate), name = o.Candidate.trim();
    const p = wi ? '' : (offc.cand.get(name) || {}).p ?? partyOf(o.Party);
    b.add({ y: +y, o: r.o, office: r.office, d: r.d, sp: special(y, r), name, party: p, votes: o.Votes, writein: wi, src: srcC });
    if (!ours.has(k)) ours.set(k, { cand: new Map(), w: 0 });
    const t = ours.get(k); if (wi) t.w += num(o.Votes); else t.cand.set(name, (t.cand.get(name) || 0) + num(o.Votes));
  }
  for (const [k, c] of off) {
    const t = ours.get(k) || { cand: new Map(), w: 0 };
    const lab = `${y} ${c.r.office}${c.r.d ? ' LD ' + c.r.d : ''}`;
    for (const [n, e] of c.cand) checks.push({ what: `${lab}: ${n}`, ours: t.cand.get(n) ?? null, official: e.v });
    for (const n of t.cand.keys()) if (!c.cand.has(n)) checks.push({ what: `${lab}: ${n} (county rows only)`, ours: t.cand.get(n), official: null });
    checks.push({ what: `${lab}: write-in`, ours: t.w, official: c.w });
  }
}

// 2026: new results platform; one workbook with 'Summary Results' (statewide/district totals) and 'Precinct Results' (per county)
{
  const url = 'https://results.votewa.gov/cdn/results/01000000-f977-1a83-1ed4-08ddd69e9e69/All%20Results_7647cf6b-a4f8-40fd-bceb-a655f114076b.xlsx';
  const src = { url, label: 'Washington SoS, 2026 General Election All Results (official)' };
  sources[2026] = [src];
  const wb = xlsx(get(ST, url, '2026_All_Results.xlsx'));
  const NONCAND = /^(Ballots Cast|Over Votes|Under Votes|Total|Registered Voters)$/i;
  const off = new Map();
  for (const r of wb['Summary Results'].slice(1)) {
    const rc = race(r[0]); if (!rc) continue;
    const k = key(rc); if (!off.has(k)) off.set(k, { r: rc, cand: new Map(), w: 0 });
    const c = off.get(k); const n = String(r[2]).trim();
    if (NONCAND.test(n)) continue;
    if (isWrite(n)) c.w += num(r[5]); else c.cand.set(n, { v: num(r[5]), p: partyOf(r[4]) });
  }
  const ours = new Map();
  for (const r of wb['Precinct Results'].slice(1)) {
    const rc = race(r[1]); if (!rc) continue;
    const k = key(rc), n = String(r[3]).trim(); if (NONCAND.test(n)) continue;
    const offc = off.get(k); if (!offc) throw new Error('2026 race not in summary ' + r[1]);
    const wi = isWrite(n);
    b.add({ y: 2026, o: rc.o, office: rc.office, d: rc.d, name: n, party: wi ? '' : (offc.cand.get(n) || {}).p ?? partyOf(r[5]), votes: r[6], writein: wi, src });
    if (!ours.has(k)) ours.set(k, { cand: new Map(), w: 0 });
    const t = ours.get(k); if (wi) t.w += num(r[6]); else t.cand.set(n, (t.cand.get(n) || 0) + num(r[6]));
  }
  for (const [k, c] of off) {
    const t = ours.get(k) || { cand: new Map(), w: 0 };
    const lab = `2026 ${c.r.office}${c.r.d ? ' LD ' + c.r.d : ''}`;
    for (const [n, e] of c.cand) checks.push({ what: `${lab}: ${n}`, ours: t.cand.get(n) ?? null, official: e.v });
    for (const n of t.cand.keys()) if (!c.cand.has(n)) checks.push({ what: `${lab}: ${n} (county rows only)`, ours: t.cand.get(n), official: null });
    checks.push({ what: `${lab}: write-in`, ours: t.w, official: c.w });
  }
}

write(ST, { authority: 'Washington Secretary of State, Elections Division', sources, contests: b.contests(), checks });
