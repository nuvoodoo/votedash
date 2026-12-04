'use strict';
// New Mexico: Secretary of State, Bureau of Elections. Official results from the SoS election-results site
// (electionresults.sos.nm.gov, "Official Results" for each general election): the "Media/Results Exports" CSVs give each
// candidate's total with its absentee / election-day / early split. Checks: (1) the split sums to the stated candidate total;
// (2) the results pages' own contest blocks (candidate votes and "total votes") for every contest they render server-side
// (statewide offices; legislative districts 1-25). Automatic recounts (2020 HD 53; 2022 HD 32 and HD 68) were published as
// separate official results and replace the canvass figures for those districts.
// 2024 is left out: the 2024 exports omit all partisan contests and the results page renders only districts 1-25.
const fs = require('fs');
const { get, csv, text, builder, write, num } = require('../lib');
const st = 'NM';
const E = 'https://electionresults.sos.nm.gov/';
const CSV = (type, eid) => `${E}resultsCSV.aspx?text=All&type=${type}&map=CTY&eid=${eid}`;
const PAGE = (type, eid) => `${E}resultsSW.aspx?type=${type}&map=CTY&eid=${eid}`;
const YEARS = {
  2016: { name: '2016 General', csv: [['STATE', 84, '2016-state.csv']], pages: [] },
  2018: { name: '2018 General', csv: [['LGX', 2698, '2018-lgx.csv'], ['SW', 2698, '2018-sw.csv']], pages: [['LGX', 2698, '2018-lgx.html'], ['SW', 2698, '2018-sw.html']] },
  2020: { name: '2020 General', csv: [['LGX', 2782, '2020-lgx.csv']], pages: [['LGX', 2782, '2020-lgx.html']], recount: ['LGX', 2784, '2020-recount-lgx.html', '2020 General Election Official Recount Results'] },
  2022: { name: '2022 General', csv: [['LGX', 2838, '2022-lgx.csv'], ['SW', 2838, '2022-sw.csv']], pages: [['LGX', 2838, '2022-lgx.html'], ['SW', 2838, '2022-sw.html']], recount: ['LGX', 2839, '2022-recount-lgx.html', '2022 General Election: Automatic Recount - Official Results'] },
  2026: { name: '2026 General', csv: [['LGX', 2917, '2026-lgx.csv'], ['SW', 2917, '2026-sw.csv']], pages: [['LGX', 2917, '2026-lgx.html'], ['SW', 2917, '2026-sw.html']] },
};
const EXEC = ['GOVERNOR AND LIEUTENANT GOVERNOR', 'SECRETARY OF STATE', 'ATTORNEY GENERAL', 'STATE AUDITOR', 'STATE TREASURER', 'COMMISSIONER OF PUBLIC LANDS'];
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const up = s => sp(s).toUpperCase();
function classify(race, area, y) {
  const r = up(race), a = up(area);
  let m = (r + ' ' + a).match(/^STATE (SENATOR|REPRESENTATIVE)\s+DISTRICT (\d+)\s*$/);
  if (m) return { o: m[1] === 'SENATOR' ? 'u' : 'l', office: 'STATE ' + m[1], d: String(+m[2]) };
  if (/^STATE (SENATOR|REPRESENTATIVE)/.test(r)) throw new Error('unrecognised legislative race ' + race + ' ' + area);
  if (EXEC.includes(r)) return { o: 'x', office: r === 'GOVERNOR AND LIEUTENANT GOVERNOR' ? 'GOVERNOR' : r, d: null, sp: y === 2016 && r === 'SECRETARY OF STATE' };
  return null;
}
const nk = s => up(s).normalize('NFD').replace(/[^A-Z]/g, ''); // names compared by letters only (the page encodes apostrophes differently)
const key = k => [k.office, k.d || ''].join(' ').trim();
// results page -> Map(contest key -> { cand: Map(name -> votes), total })
function page(f) {
  const s = fs.readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
  const out = new Map();
  const re = /(State Senator|State Representative|Governor and Lieutenant Governor|Secretary of State|Attorney General|State Auditor|State Treasurer|Commissioner of Public Lands)( DISTRICT \d+)? Follow This Contest .*?Partially: \d+ \/ \d+ (.*?) total votes ([\d,]+)/g;
  for (const m of s.matchAll(re)) {
    const k = classify(m[1], m[2] || '', 0);
    const cand = new Map();
    for (const c of m[3].matchAll(/(.+?) (Democrat|Republican|Libertarian|Green|Independent|Constitution|Decline to State|Write[- ]?In|[A-Z][a-z]+(?: [A-Z][a-z]+)*) ([\d,]+)(?: |$)/g)) cand.set(nk(c[1]), num(c[3]));
    out.set(key(k), { cand, total: num(m[4]) });
  }
  return out;
}

const b = builder(st), checks = [], sources = {}, notes = [];
for (const [y0, Y] of Object.entries(YEARS)) {
  const y = +y0;
  sources[y] = [...Y.csv.map(([t, e]) => ({ url: CSV(t, e), label: `${Y.name} - Official Results export (${t})` })), ...Y.pages.map(([t, e]) => ({ url: PAGE(t, e), label: `${Y.name} - Official Results page (${t})` }))];
  const con = new Map(), conflict = new Map(), settled = new Set();
  for (const [t, e, n] of Y.csv) {
    const url = CSV(t, e), rows = csv(text(get(st, url, n)));
    const H = rows[0].map(sp), ix = h => { const i = H.indexOf(h); if (i < 0) throw new Error(`${y} ${n}: no column ${h}`); return i; };
    const C = { race: ix('RaceName'), party: ix('PartyCode'), area: ix('AreaNum'), id: ix('CandidateID'), rid: ix('RaceID'), name: ix('CandidateName'), vf: ix('VoteFor'), v: ix('CandidateVotes'), a: ix('CandidateAbsenteeVotes'), ed: ix('CandidateElectionDayVotes'), ev: ix('CandidateEarlyVotes') };
    const seen = new Map();
    for (const r of rows.slice(1)) {
      if (r.length < 8 || !sp(r[C.race])) continue;
      const k = classify(r[C.race], r[C.area], y); if (!k) continue;
      const id = r[C.rid] + '|' + r[C.id], v = num(r[C.v]);
      const parts = [r[C.a], r[C.ed], r[C.ev]];
      if (parts.every(p => sp(p) !== '')) checks.push({ what: `${y} ${key(k)} ${up(r[C.name])}: absentee + election day + early vs stated candidate total`, ours: parts.reduce((s, p) => s + num(p), 0), official: v });
      // a candidate listed twice: identical rows (2016) or the recounted figure followed by the canvass figure (2018 HD 20/22/63,
      // 2020 HD 53, 2022 HD 68). The first listing is kept; where the results page or recount page renders the district it decides
      // (checked below).
      if (seen.has(id)) { if (seen.get(id) !== v) { conflict.set(key(k), `${up(r[C.name])} is listed twice in the ${Y.name} Official Results export (${t}), with ${seen.get(id)} votes and with ${v} votes; the first listing (${seen.get(id)}) is shown`); console.error(`  ${y} ${key(k)} ${up(r[C.name])}: listed twice, ${seen.get(id)} (kept) and ${v}`); } continue; }
      seen.set(id, v);
      const ck = key(k), c = con.get(ck) || con.set(ck, { k, mag: num(r[C.vf]) || 1, src: { url, label: `${Y.name} - Official Results export (${t})` }, cand: new Map() }).get(ck);
      let name = up(r[C.name]); if (k.o === 'x' && k.office === 'GOVERNOR') name = name.split(' AND ')[0];
      c.cand.set(name, { party: sp(r[C.party]), votes: v, full: up(r[C.name]) });
    }
  }
  // automatic recount results replace the districts they cover
  if (Y.recount) {
    const [t, e, n, label] = Y.recount, url = PAGE(t, e);
    sources[y].push({ url, label });
    for (const [ck, p] of page(get(st, url, n))) {
      const c = con.get(ck); if (!c) throw new Error(`${y} recount ${ck} not among the contests`);
      const sum = [...p.cand.values()].reduce((s, v) => s + v, 0);
      checks.push({ what: `${y} ${ck} recount: sum of candidates vs stated total votes`, ours: sum, official: p.total });
      for (const [nm, v] of p.cand) { const e2 = [...c.cand.values()].find(x => nk(x.full) === nm); if (!e2) throw new Error(`${y} recount ${ck}: ${nm} not a candidate`); e2.votes = v; }
      c.src = { url, label }; c.recount = true; settled.add(ck);
    }
  }
  // the results pages' contest blocks
  let np = 0;
  for (const [t, e, n] of Y.pages) {
    for (const [ck, p] of page(get(st, PAGE(t, e), n))) {
      const c = con.get(ck);
      if (!c) { checks.push({ what: `${y} ${ck}: on the results page, not in the export`, ours: null, official: p.total }); continue; }
      if (c.recount) continue;
      const ours = [...c.cand.values()].reduce((s, x) => s + x.votes, 0);
      checks.push({ what: `${y} ${ck}: sum of candidates (export) vs results page total votes`, ours, official: p.total }); np++; settled.add(ck);
      for (const [nm, x] of c.cand) checks.push({ what: `${y} ${ck} ${nm}: export vs results page`, ours: x.votes, official: p.cand.has(nk(x.full)) ? p.cand.get(nk(x.full)) : null });
    }
  }
  // a candidate listed twice with different figures, in a district no results or recount page covers: the contest ships with
  // the first listing and a note quoting both figures
  for (const [ck, t] of conflict) if (!settled.has(ck)) notes.push({ y, text: `${ck}: ${t}; no results or recount page covers this district` });
  for (const c of con.values()) for (const [nm, x] of c.cand) b.add({ y, ...c.k, mag: c.mag, name: nm, party: x.party, votes: x.votes, writein: /WRITE.?IN/i.test(nm), src: c.src });
  console.error(`  ${y}: ${con.size} contests, ${np} with a results-page total`);
}

write(st, { authority: 'New Mexico Secretary of State, Bureau of Elections', sources, contests: b.contests(), checks, notes });
