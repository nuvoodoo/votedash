'use strict';
// Georgia: Secretary of State, Elections Division (results.sos.ga.gov). One "Total Votes" workbook per election: rows per
// county/precinct ("Precinct Results" / "County Results" sheet) are summed to candidate totals and checked against the
// workbook's own "Total Votes" sheet (stated total per candidate and per contest).
const { get, xlsx, num, builder, write } = require('../lib');
const ST = 'GA';
const CDN = 'https://results.sos.ga.gov/cdn/results/09378a07-e6cf-4f66-be7c-ca4aa534f99a/Total%20Votes%20Results_';
const SITE = 'https://results.sos.ga.gov/results/public/Georgia/elections/';
const FILES = [
  { y: 2016, id: '399b6a55-3715-41fb-9821-091a0e3542bf', el: '2016NovGen', label: 'November 8, 2016 General Election' },
  { y: 2018, id: '26fd1c6e-808c-41b2-a6bb-cdac954d92de', el: '2018NovGen', label: 'November 6, 2018 General Election' },
  { y: 2018, id: '5241e19d-14b4-4f90-be99-4a344f72f31b', el: '2018DecGenRun', label: 'December 4, 2018 General Election Runoff', runoff: true, name: 'GA2018run' },
  { y: 2020, id: '96d898ad-4389-48a1-be92-abcabc52d940', el: '2020NovGen', label: 'November 3, 2020 General Election' },
  { y: 2022, id: '7ceee513-d4c4-4b68-9397-68a73d22dc4f', el: '2022NovGen', label: 'November 8, 2022 General Election' },
  { y: 2024, id: '3675bf50-5eeb-4407-b538-c04b909ccd08', el: '2024NovGen', label: 'November 5, 2024 General Election' },
  { y: 2026, id: 'b4156d6b-fdd0-46b8-885a-2cb1b8c0349b', el: '11032026GeneralAndSpecialElection', label: 'November 3, 2026 General and Special Election' },
];
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|Commissioner of (Agriculture|Insurance|Labor)|State School Superintendent|Public Service Commission,? District \d+.*|PSC - District \d+)$/i;

function classify(office) {
  if (/primary/i.test(office)) return null; // special party primaries held with the general are not general-election contests
  const sp = /special/i.test(office);
  let m;
  if ((m = office.match(/^State Senat(?:e|or)\b\D*(\d+)/i))) return { o: 'u', office: 'STATE SENATE', d: m[1], sp };
  if ((m = office.match(/^State (?:House of )?Representative(?:s)?\b\D*(\d+)/i) || office.match(/^State House\b\D*(\d+)/i))) return { o: 'l', office: 'STATE HOUSE OF REPRESENTATIVES', d: m[1], sp };
  if (EXEC.test(office.trim())) {
    let o = office.trim().toUpperCase();
    if ((m = o.match(/^(?:PUBLIC SERVICE COMMISSION,?|PSC -) DISTRICT (\d+)/))) o = 'PUBLIC SERVICE COMMISSION DISTRICT ' + m[1];
    return { o: 'x', office: o, d: null, sp };
  }
  return null;
}
// "BEN WATSON (I) (REP)" -> "BEN WATSON"
const cname = s => String(s).replace(/""/g, '"').replace(/\((I|INC)\)/gi, ' ').replace(/\((REP|DEM|LIB|IND|GRN|NP|[A-Z]{1,4})\)\s*$/i, ' ').replace(/\s+/g, ' ').trim();

const b = builder(ST), checks = [], sources = {};
for (const F of FILES) {
  const url = CDN + F.id + '.xlsx';
  const src = { url, label: `Georgia Secretary of State, ${F.label}, official results (Total Votes workbook)` };
  const wb = xlsx(get(ST, url, (F.name || 'GA' + F.y) + '.xlsx'));
  const unitSheet = Object.keys(wb).find(n => /^(Precinct|County) Results$/.test(n));
  if (!unitSheet) throw new Error('no unit sheet in ' + url);
  // official totals: Total Votes sheet
  const off = new Map(); // contestId -> { office, cand: Map(choiceId -> {name, v}), total }
  for (const r of wb['Total Votes'].slice(1)) {
    const [office, cid, ballot, choice, , total] = r; if (!cid) continue;
    let c = off.get(cid); if (!c) off.set(cid, c = { office, cand: new Map(), total: null });
    if (ballot === 'Total Votes') c.total = num(total); else c.cand.set(String(choice), { name: ballot, v: num(total) });
  }
  // our sums from the unit sheet
  const ours = new Map(); const unitTot = new Map();
  for (const r of wb[unitSheet].slice(1)) {
    const [unit, office, cid, ballot, choice, party, total] = r; if (!cid) continue;
    const k = classify(String(office)); if (!k) continue;
    if (ballot !== 'Total Votes' && !String(choice).trim()) continue; // Ballots Cast and other non-candidate rows
    if (ballot === 'Total Votes') { const u = unitTot.get(cid) || new Map(); u.set(unit, (u.get(unit) || 0) + num(total)); unitTot.set(cid, u); continue; }
    b.add({ y: F.y, ...k, runoff: !!F.runoff, name: cname(ballot), party, votes: total, src });
    const m = ours.get(cid) || new Map(); m.set(String(choice), (m.get(String(choice)) || 0) + num(total)); ours.set(cid, m);
  }
  for (const [cid, c] of off) {
    const k = classify(String(c.office)); if (!k) continue;
    const m = ours.get(cid) || new Map();
    const what = `${F.y} ${F.el} ${c.office}`;
    for (const [ch, e] of c.cand) checks.push({ what: `${what} ${e.name}`, ours: m.get(ch) || 0, official: e.v });
    checks.push({ what: `${what} total`, ours: [...m.values()].reduce((a, v) => a + v, 0), official: c.total });
    // each county/precinct: candidate votes add up to that unit's stated Total Votes row
    let unitsOk = 0, units = 0; const u = unitTot.get(cid) || new Map();
    const perUnit = new Map();
    for (const r of wb[unitSheet].slice(1)) if (r[2] === cid && r[3] !== 'Total Votes' && String(r[4]).trim()) perUnit.set(r[0], (perUnit.get(r[0]) || 0) + num(r[6]));
    for (const [unit, t] of u) { units++; if (perUnit.get(unit) === t) unitsOk++; }
    checks.push({ what: `${what} ${unitSheet.split(' ')[0].toLowerCase()} rows adding up to their stated totals`, ours: unitsOk, official: units });
  }
  for (const cid of ours.keys()) if (!off.has(cid)) checks.push({ what: `${F.y} ${F.el} contest ${cid} in Total Votes sheet`, ours: 1, official: 0 });
  (sources[F.y] ||= []).push({ label: src.label, url }, { label: `Georgia Secretary of State results site, ${F.label}`, url: SITE + F.el });
}

write(ST, { authority: 'Georgia Secretary of State, Elections Division', sources, contests: b.contests(), checks });
