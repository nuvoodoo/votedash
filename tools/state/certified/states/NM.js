'use strict';
// New Mexico: Secretary of State, Bureau of Elections. Two official SoS sources:
// (1) the SoS election-results site (electionresults.sos.nm.gov, "ENR"): per-election "Media/Results Exports" CSVs (each
//     candidate's total with its absentee / election-day / early split) and the results pages' contest blocks. The ENR site
//     carries every election the SoS ran, including runoffs, Municipal Officers Elections and automatic recounts, each as
//     its own election id (eid); each page header names the election and labels it "Official Results" or "Unofficial Results".
// (2) the SoS Elections Database (electionstats.sos.nm.gov, "ElectionStats"), the SoS's certified archive of every contest
//     of every statewide election: primaries, generals, Regular Local Elections and specials, all contest types (federal,
//     state, judicial incl. retention, county, municipal, school and special districts, ballot questions), each with its
//     "Total Votes Cast". Read through the site's own GraphQL endpoint (the one its pages call) and kept in RAW/NM/es/.
// What comes from where:
// - generals 2016, 2018, 2020, 2022, 2026: legislature and the statewide executive offices from the ENR exports (as before),
//   with the ENR automatic-recount results replacing the districts they cover; Lt. Governor from the joint ticket.
// - every other contest of 2016-2025 primaries, generals, Regular Local Elections and the 2021 special: ElectionStats.
//   The 2024 general (whose ENR exports omit all partisan contests) comes wholly from ElectionStats, checked against the ENR
//   2024 results page (legislative districts 1-25) and the ENR 2024 exports (retention and ballot questions).
// - the 2026 primary: ElectionStats. The 2026 general's other contests (federal, judicial, PEC, county, municipal, ballot
//   questions): the ENR "All Results" export.
// - elections only on ENR: runoffs (Albuquerque 2019/2021/2023/2025, Rio Rancho 2024/2026, 2022 Municipal Officers runoff),
//   Municipal Officers Elections (2022, 2022 Grants, 2024, 2026), the 2016 Ruidoso special school bond election.
// - ENR automatic recounts (primaries, Regular Local Elections, generals, 2022 Municipal Officers) replace the figures of the
//   contests they cover; where the recounted figure differs from the canvass figure a note quotes both.
// Checks: ENR vote-method split vs candidate total; ENR results-page totals; ElectionStats sum of candidates vs its stated
// "Total Votes Cast"; ElectionStats vs ENR for contests both publish.
// sp: only from the sources' own special-election flags (ElectionStats isSpecial). Neither source marks unexpired terms.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, csv, text, builder, write, num } = require('../lib');
const st = 'NM';
const E = 'https://electionresults.sos.nm.gov/';
const CSV = (type, eid) => `${E}resultsCSV.aspx?text=All&type=${type}&map=CTY&eid=${eid}`;
const PAGE = (type, eid) => `${E}resultsSW.aspx?type=${type}&map=CTY&eid=${eid}`;
const ESU = 'https://electionstats.sos.nm.gov/';
const YEARS = {
  2016: { name: '2016 General', csv: [['STATE', 84, '2016-state.csv']], pages: [], recount: [['LGX', 88, 'enr/88-lgx.html', '2016 General Recount - Official Results']] },
  2018: { name: '2018 General', csv: [['LGX', 2698, '2018-lgx.csv'], ['SW', 2698, '2018-sw.csv']], pages: [['LGX', 2698, '2018-lgx.html'], ['SW', 2698, '2018-sw.html']], recount: [['LGX', 2708, 'enr/2708-lgx.html', '2018 General Recount - Official Results']] },
  2020: { name: '2020 General', csv: [['LGX', 2782, '2020-lgx.csv']], pages: [['LGX', 2782, '2020-lgx.html']], recount: [['LGX', 2784, '2020-recount-lgx.html', '2020 General Election Official Recount Results']] },
  2022: { name: '2022 General', csv: [['LGX', 2838, '2022-lgx.csv'], ['SW', 2838, '2022-sw.csv']], pages: [['LGX', 2838, '2022-lgx.html'], ['SW', 2838, '2022-sw.html']], recount: [['LGX', 2839, '2022-recount-lgx.html', '2022 General Election: Automatic Recount - Official Results']] },
  2026: { name: '2026 General', csv: [['LGX', 2917, '2026-lgx.csv'], ['SW', 2917, '2026-sw.csv']], pages: [['LGX', 2917, '2026-lgx.html'], ['SW', 2917, '2026-sw.html']], recount: [] },
};
const EXEC = ['GOVERNOR AND LIEUTENANT GOVERNOR', 'SECRETARY OF STATE', 'ATTORNEY GENERAL', 'STATE AUDITOR', 'STATE TREASURER', 'COMMISSIONER OF PUBLIC LANDS'];
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const up = s => sp(s).toUpperCase();
const nk = s => up(s).normalize('NFD').replace(/[^A-Z]/g, ''); // names compared by letters only (sources spell punctuation/accents differently)
const nd = s => up(s).normalize('NFD').replace(/[^A-Z0-9]/g, ''); // ballot-question titles: letters and digits
const key = k => [k.office, k.d || ''].join(' ').trim();
const lab = c => [c.el, c.office, c.jur, c.d, c.primary && `(${c.primary})`, c.runoff && 'runoff'].filter(Boolean).join(' ');
function classify(race, area) {
  const r = up(race), a = up(area);
  let m = (r + ' ' + a).match(/^STATE (SENATOR|REPRESENTATIVE)\s+DISTRICT (\d+)\s*$/);
  if (m) return { o: m[1] === 'SENATOR' ? 'u' : 'l', office: 'STATE ' + m[1], d: String(+m[2]) };
  if (/^STATE (SENATOR|REPRESENTATIVE)/.test(r)) throw new Error('unrecognised legislative race ' + race + ' ' + area);
  if (EXEC.includes(r)) return { o: 'x', office: r === 'GOVERNOR AND LIEUTENANT GOVERNOR' ? 'GOVERNOR' : r, d: null };
  return null;
}
const strip = s => s.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (x, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ');
// results page -> Map(contest key -> { cand: Map(name -> votes), total }) for legislative and statewide executive blocks
function page(f) {
  const s = strip(fs.readFileSync(f, 'utf8'));
  const out = new Map();
  const re = /(State Senator|State Representative|Governor and Lieutenant Governor|Secretary of State|Attorney General|State Auditor|State Treasurer|Commissioner of Public Lands)( DISTRICT \d+)? Follow This Contest .*?Partially: \d+ \/ \d+ (.*?) total votes ([\d,]+)/gi;
  for (const m of s.matchAll(re)) {
    const k = classify(m[1], m[2] || '');
    const cand = new Map();
    for (const c of m[3].matchAll(/(.+?) (Democrat|Republican|Libertarian|Green|Independent|Constitution|Decline to State|Write[- ]?In|[A-Z][a-z]+(?: [A-Z][a-z]+)*) ([\d,]+)(?: |$)/g)) cand.set(nk(c[1]), num(c[3]));
    out.set(key(k), { cand, total: num(m[4]) });
  }
  return out;
}
// any results page -> [{ cands: [{ k: letters of "NAME [Party]", v }], total }] (every contest block it renders)
function blocks(f) {
  const s = strip(fs.readFileSync(f, 'utf8')), out = [];
  for (const m of s.matchAll(/Follow This Contest .*?Partially: \d+ \/ \d+ (.*?) total votes ([\d,]+)/g)) {
    const cands = [...m[1].matchAll(/(.+?) ([\d,]+)(?= |$)/g)].map(c => ({ k: nk(c[1]), v: num(c[2]) }));
    out.push({ cands, total: num(m[2]) });
  }
  return out;
}
const SUF = /\b(JR|SR|II|III|IV)\b\.?/g;
const words = s => up(s).normalize('NFD').replace(/[^A-Z ]/g, ' ').replace(SUF, ' ').split(/\s+/).filter(Boolean);
const same = (a, b) => { if (nk(a) === nk(b)) return true; const x = words(a), y = words(b); return x.length > 0 && y.length > 0 && x[0] === y[0] && x[x.length - 1] === y[y.length - 1]; };

const b = builder(st), checks = [], sources = {}, notes = [], all = [];
const src = (y, s) => { (sources[y] = sources[y] || []); if (!sources[y].some(x => x.url === s.url)) sources[y].push(s); };
const ship = c => { all.push(c); return c; };

// ---------- ENR helpers ----------
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
function enrHead(eid) {
  const f = get(st, `${E}Default.aspx?eid=${eid}`, `enr/${eid}-default.html`), raw = fs.readFileSync(f, 'utf8'), s = strip(raw);
  const m = new RegExp(`(Unofficial Results|Official Results) (.+?) ((?:${MONTHS}) \\d+, (\\d{4}))`).exec(s);
  if (!m) throw new Error('no ENR header for eid ' + eid);
  const types = [...new Set([...raw.matchAll(/resultsSW\.aspx\?type=(\w+)&(?:amp;)?map=CTY&(?:amp;)?eid=(\d+)/g)].filter(x => +x[2] === eid).map(x => x[1]))];
  let name = sp(m[2]); if (/^GENERAL \d{4}$/.test(name)) name = `${m[4]} General`; if (!/^\d{4}\b/.test(name)) name = `${m[4]} ${name}`;
  return { eid, status: /^Unofficial/.test(m[1]) ? 'unofficial' : 'official', name, date: m[3], y: +m[4], types, primary: /primary/i.test(name), runoff: /runoff/i.test(name), url: `${E}Default.aspx?eid=${eid}` };
}
const enrBlocks = H => H.types.flatMap(t => blocks(get(st, PAGE(t, H.eid), `enr/${H.eid}-${t.toLowerCase()}.html`)));
// the "All Results" export of one ENR election, grouped into contests (a contest = RaceID, split by party in primaries);
// a candidate listed twice with different figures is settled by the results page's block for that contest when it renders it
function enrGroups(H) {
  const url = CSV('STATE', H.eid), rows = csv(text(get(st, url, `enr/${H.eid}-state.csv`)));
  const Hd = rows[0].map(sp), ix = h => { const i = Hd.indexOf(h); if (i < 0) throw new Error(`eid ${H.eid}: no column ${h}`); return i; };
  const C = { race: ix('RaceName'), party: ix('PartyCode'), area: ix('AreaNum'), id: ix('CandidateID'), rid: ix('RaceID'), name: ix('CandidateName'), vf: ix('VoteFor'), v: ix('CandidateVotes'), a: ix('CandidateAbsenteeVotes'), ed: ix('CandidateElectionDayVotes'), ev: ix('CandidateEarlyVotes') };
  const G = new Map();
  for (const r of rows.slice(1)) {
    if (r.length < 8 || !sp(r[C.race])) continue;
    const gk = r[C.rid] + (H.primary ? '|' + sp(r[C.party]) : '');
    const g = G.get(gk) || G.set(gk, { race: sp(r[C.race]), area: sp(r[C.area]), party: sp(r[C.party]), vf: num(r[C.vf]) || 1, cand: new Map() }).get(gk);
    const id = r[C.id], v = num(r[C.v]), parts = [r[C.a], r[C.ed], r[C.ev]];
    const e = g.cand.get(id) || g.cand.set(id, { name: up(r[C.name]).replace(/\s*\(WRITE[ -]?IN\)\s*/, ' ').trim(), party: sp(r[C.party]), list: [] }).get(id);
    e.list.push({ v, parts: parts.every(p => sp(p) !== '') ? parts.map(num) : null });
  }
  let B = null;
  for (const g of G.values()) {
    const cs = [...g.cand.values()];
    g.conflict = cs.filter(e => new Set(e.list.map(x => x.v)).size > 1);
    for (const e of cs) e.votes = e.list[0].v;
    B = B || enrBlocks(H);
    const blk = B.find(bl => bl.cands.length === cs.length && bl.cands.every(x => cs.some(e => x.k.startsWith(nk(e.name)))));
    if (blk) {
      for (const e of cs) e.votes = blk.cands.find(x => x.k.startsWith(nk(e.name))).v;
      g.page = blk.total;
    }
    for (const e of cs) { const l = e.list.find(x => x.v === e.votes) || e.list[0]; e.parts = l.parts; }
  }
  return { url, groups: [...G.values()] };
}
// counties as ElectionStats names them (its County divisions), for reading ENR race names ("County Sheriff - Luna")
let COUNTIES = null;
const countyOf = name => { const m = / - ([^-]+?) - \1$/.exec(name) || / - ([^-]+)$/.exec(name); return m && COUNTIES.has(nk(m[1])) ? { county: sp(m[1]), rest: sp(name.slice(0, m.index)) } : { county: null, rest: name }; };
const YESNO = /^(YES|NO|FOR|AGAINST)\b/;
// an ENR race -> contest coding
function enrClassify(g) {
  const { county, rest } = countyOf(g.race), area = g.area, cj = county ? `${county} County` : null;
  const names = [...g.cand.values()].map(e => e.name);
  if (!g.party && names.every(n => YESNO.test(n))) {
    if (/^JUDICIAL RETENTION/i.test(rest)) return { o: 'c', office: 'JUDICIAL RETENTION', d: sp(rest.replace(/^JUDICIAL RETENTION:\s*/i, '')), jur: cj };
    const i = rest.indexOf(':'), title = sp(i > 0 && i < 200 ? rest.slice(0, i) : rest.slice(0, 200));
    return { o: 'b', office: 'BALLOT QUESTION', d: title, jur: cj || area || null };
  }
  const R = up(rest);
  if (/^(UNITED STATES|PRESIDENT)/.test(R)) return { o: 'f', office: R, d: (/DISTRICT (\d+)/.exec(up(area)) || [])[1] || null, jur: null };
  if (/^PUBLIC (EDUCATION|REGULATION) COMMISSIONER/.test(R)) return { o: 'x', office: R, d: (/(\d+)/.exec(area) || [])[1] || null, jur: null };
  if (/JUDGE|JUSTICE|COURT/.test(R)) return { o: 'c', office: R, d: area || null, jur: cj || (/MUNICIPAL/.test(up(area)) ? area : null) };
  if (/^DISTRICT ATTORNEY/.test(R)) return { o: 'k', office: R, d: null, jur: area || cj };
  const placeArea = /^(CITY|TOWN|VILLAGE)\b|MUNICIPAL|CITY COUNCIL|SCHOOL|COLLEGE|CONSERVATION|AUTHORITY|HOSPITAL|RIO RANCHO|ALBUQUERQUE|GRANTS/i.test(area);
  return { o: 'k', office: R, d: placeArea ? null : (area || null), jur: placeArea ? area : (cj || area || null) };
}
// ENR groups -> contests (one election); skip(g) leaves out what another part of this importer ships
function enrContests(H, skip) {
  const { url, groups } = enrGroups(H), out = [];
  const s = { url, label: `${H.name} - ${H.status === 'unofficial' ? 'Unofficial' : 'Official'} Results export (SoS election results site)` };
  src(H.y, s); src(H.y, { url: H.url, label: `${H.name} - results pages (SoS election results site)` });
  for (const g of groups) {
    if (skip && skip(g)) continue;
    const k = enrClassify(g), c = { y: H.y, el: H.name, status: H.status, ...k, sp: false, runoff: H.runoff, primary: H.primary ? (g.party || 'nonpartisan') : null, mag: g.vf, src: s, cands: [] };
    for (const e of g.cand.values()) {
      c.cands.push({ name: e.name, party: e.party, votes: e.votes });
      if (e.parts) checks.push({ what: `${lab(c)} ${e.name}: absentee + election day + early vs stated candidate total`, ours: e.parts.reduce((a, x) => a + x, 0), official: e.list.find(x => x.parts === e.parts).v });
    }
    if (g.page != null) checks.push({ what: `${lab(c)}: sum of candidates vs results page total votes`, ours: c.cands.reduce((a, x) => a + x.votes, 0), official: g.page });
    for (const e of g.conflict) if (g.page == null) notes.push({ y: H.y, text: `${lab(c)}: ${e.name} is listed ${e.list.length} times in the ${H.name} results export, with ${e.list.map(x => x.v).join(' and ')} votes; the first listing (${e.votes}) is shown; no results page covers this contest` });
    out.push(ship(c));
  }
  return out;
}

// ---------- ElectionStats ----------
const ESQ = `query($f: SearchFilters!, $p: Pagination!) { search(filters: $f, pagination: $p) { results { id name nSeats isSpecial isVoterStat isOfficial isRecount status publicNote runoffType isRunoff officeModifier verifiedAt eventTypeDisplayName nCandidates primaryParty { name } ballotQuestion { questionNumber questionText questionNickname questionDetails type { name } candidate { displayName } } office { id name level { name } } division { id name displayName divisionType { name } } event { id startDate isSpecial type { name } } candidates { displayName nVotes isWinner isWriteIn party { name } candidate { pseudocandidate } } } } }`;
function esEvent(id) {
  const f = path.join(RAW, st, 'es', `es-${id}.json`);
  if (!fs.existsSync(f)) {
    const out = [], qf = path.join(os.tmpdir(), `nm-es-${id}.json`);
    for (let page = 1; ; page++) {
      fs.writeFileSync(qf, JSON.stringify({ query: ESQ, variables: { f: { global: { events: [id] }, ballotQuestions: { text: '', types: [], number: '', divisions: [] }, contests: { candidates: [], divisions: [], offices: [] }, specialElectionsOnly: false, voterStats: false, stages: [] }, p: { page, size: 100 } } }));
      const r = JSON.parse(execFileSync('curl.exe', ['-s', '-f', '-m', '300', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'X-Elstats-Tenant: nm', '--data-binary', '@' + qf, `${ESU}api/graphql_pr`], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }));
      if (r.errors) throw new Error(JSON.stringify(r.errors));
      out.push(...r.data.search.results); if (r.data.search.results.length < 100) break;
    }
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out));
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
// ElectionStats events 2016-2026 (its own event list: "2016 Jun 07 - Primary" ... "2026 Jun 02 - Primary")
const ES_EVENTS = [
  [19, 2016, '2016 Primary'], [20, 2016, '2016 General'], [23, 2018, '2018 Primary'], [22, 2018, '2018 General'],
  [24, 2019, '2019 Regular Local Election'], [25, 2020, '2020 Primary'], [17, 2020, '2020 General'], [26, 2021, '2021 June 1 Special'],
  [27, 2021, '2021 Regular Local Election'], [16, 2022, '2022 Primary'], [28, 2022, '2022 General'], [29, 2023, '2023 Regular Local Election'],
  [30, 2024, '2024 Primary'], [31, 2024, '2024 General'], [33, 2025, '2025 Regular Local Election'], [35, 2026, '2026 Primary'],
];
const ENR_COVERED = { 20: 2016, 22: 2018, 17: 2020, 28: 2022 }; // generals whose legislature + statewide executive ship from ENR
const X_OFF = ['Governor', 'Lieutenant Governor', 'Secretary of State', 'Attorney General', 'State Auditor', 'State Treasurer', 'Commissioner of Public Lands', 'Public Regulation Commissioner', 'Public Education Commissioner'];
const C_OFF = ['Justice of The Supreme Court', 'Judge of the Court of Appeals', 'District Judge', 'Magistrate Judge', 'Metropolitan Court Judge', 'Probate Judge', 'Municipal Judge'];
const MUNI = { 'City': 'City', 'City Council District': 'City', 'City Commissioner District': 'City', 'Town': 'Town', 'Town Council District': 'Town', 'Town Commissioner District': 'Town', 'Village': 'Village', 'Village Council District': 'Village' };
function esPlace(div) {
  const T = div.divisionType?.name, dn = sp(div.name), disp = sp(div.displayName);
  if (T === 'State') return { jur: null, d: null };
  if (/^(Congressional|State Senate|State Representative|Public Regulation Commission|Public Education Commission) District$/.test(T)) return { jur: null, d: dn };
  if (T === 'Judicial District') return { jur: disp, d: disp, judicial: true };
  if (T === 'County') return { jur: disp, d: null };
  const m = /^(.*?) - (.+)$/.exec(dn), base = m ? m[1] : dn;
  let sfx = m ? m[2].replace(/^\{dt\}\s*/, '') : null;
  if (sfx && /^\d+$/.test(sfx) && +sfx >= 100) sfx = null; // municipal code numbers ("Angel Fire - 600 Village") are not districts
  if (/^(County Commissioner|Magistrate Judge|Metropolitan Court Judge) District$/.test(T)) return { jur: `${base} County`, d: sfx };
  if (MUNI[T]) return { jur: `${base} ${MUNI[T]}`, d: sfx };
  if (T === 'Municipal Judge District' || T === 'Mayor District') return { jur: base, d: sfx };
  return { jur: m ? sp(disp.replace(` - ${m[2]}`, '')) : disp, d: sfx };
}
function esContest(c, y, el) {
  const off = c.office?.name, bq = c.ballotQuestion, P = esPlace(c.division), mod = sp(c.officeModifier) || null;
  const dd = (...a) => a.filter(Boolean).join(', ') || null;
  let o, office, d, jur = null;
  if (bq && !off) { o = 'b'; office = 'BALLOT QUESTION'; d = sp(bq.questionText) || sp(bq.questionNickname) || sp(bq.questionDetails).slice(0, 200); if (bq.questionNumber && !d.includes(bq.questionNumber)) d = `${bq.questionNumber}: ${d}`; jur = P.jur; }
  else if (bq) { o = 'c'; office = 'JUDICIAL RETENTION'; d = `${dd(off, c.division.divisionType?.name === 'State' ? null : sp(c.division.displayName), mod)}: ${sp(bq.candidate?.displayName) || sp(bq.questionDetails)}`; jur = P.judicial ? null : P.jur; }
  else if (c.office.level?.name === 'Federal') { o = 'f'; office = up(off); d = P.d; }
  else if (off === 'State Senate' || off === 'State Representative') { o = off === 'State Senate' ? 'u' : 'l'; office = off === 'State Senate' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE'; d = P.d; }
  else if (X_OFF.includes(off)) { o = 'x'; office = up(off); d = dd(P.d, mod); }
  else if (C_OFF.includes(off)) { o = 'c'; office = up(off); d = dd(P.d, mod); jur = P.judicial ? null : P.jur; }
  else { o = 'k'; office = up(off); d = dd(P.judicial ? null : P.d, mod); jur = P.jur; }
  const cands = c.candidates.filter(x => !x.candidate.pseudocandidate || /^BQ_/.test(x.candidate.pseudocandidate)).map(x => ({ name: up(x.displayName), party: x.party?.name || '', votes: x.nVotes }));
  const tv = c.candidates.find(x => x.candidate.pseudocandidate === 'TOTAL_VOTES');
  const pr = c.primaryParty?.name || null;
  return { y, el, status: c.isOfficial === false ? 'unofficial' : 'official', o, office, d, jur, sp: !!c.isSpecial, runoff: !!c.isRunoff, primary: pr, mag: c.nSeats || 1, src: { url: `${ESU}contest/${c.id}`, label: `${el} - SoS Elections Database contest ${c.id}` }, cands, total: tv ? tv.nVotes : null, esid: c.id, note: c.publicNote };
}

// ---------- 1. ENR generals: legislature + statewide executive ----------
const enrGen = {}; // y -> Map(key -> contest)
for (const [y0, Y] of Object.entries(YEARS)) {
  const y = +y0;
  for (const [t, e] of Y.csv) src(y, { url: CSV(t, e), label: `${Y.name} - Official Results export (${t})` });
  for (const [t, e] of Y.pages) src(y, { url: PAGE(t, e), label: `${Y.name} - Official Results page (${t})` });
  const con = new Map(), conflict = new Map(), settled = new Set(), recounted = new Map();
  for (const [t, e, n] of Y.csv) {
    const url = CSV(t, e), rows = csv(text(get(st, url, n)));
    const H = rows[0].map(sp), ix = h => { const i = H.indexOf(h); if (i < 0) throw new Error(`${y} ${n}: no column ${h}`); return i; };
    const C = { race: ix('RaceName'), party: ix('PartyCode'), area: ix('AreaNum'), id: ix('CandidateID'), rid: ix('RaceID'), name: ix('CandidateName'), vf: ix('VoteFor'), v: ix('CandidateVotes'), a: ix('CandidateAbsenteeVotes'), ed: ix('CandidateElectionDayVotes'), ev: ix('CandidateEarlyVotes') };
    const seen = new Map();
    for (const r of rows.slice(1)) {
      if (r.length < 8 || !sp(r[C.race])) continue;
      const k = classify(r[C.race], r[C.area]); if (!k) continue;
      const id = r[C.rid] + '|' + r[C.id], v = num(r[C.v]);
      const parts = [r[C.a], r[C.ed], r[C.ev]];
      if (parts.every(p => sp(p) !== '')) checks.push({ what: `${y} ${key(k)} ${up(r[C.name])}: absentee + election day + early vs stated candidate total`, ours: parts.reduce((s, p) => s + num(p), 0), official: v });
      // a candidate listed twice: identical rows (2016) or the recounted figure followed by the canvass figure (2018 HD 20/22/63,
      // 2020 HD 53, 2022 HD 68). The first listing is kept; where the results page or recount page renders the district it decides.
      if (seen.has(id)) { if (seen.get(id) !== v) conflict.set(key(k), { name: up(r[C.name]), t: `${up(r[C.name])} is listed twice in the ${Y.name} Official Results export (${t}), with ${seen.get(id)} votes and with ${v} votes; the first listing (${seen.get(id)}) is shown` }); continue; }
      seen.set(id, v);
      const ck = key(k), c = con.get(ck) || con.set(ck, { k, mag: num(r[C.vf]) || 1, src: { url, label: `${Y.name} - Official Results export (${t})` }, cand: new Map() }).get(ck);
      c.cand.set(up(r[C.name]), { party: sp(r[C.party]), votes: v, full: up(r[C.name]) });
    }
  }
  // automatic recount results replace the districts they cover
  for (const [t, e, n, label] of Y.recount) {
    const url = PAGE(t, e);
    src(y, { url, label });
    for (const [ck, p] of page(get(st, url, n))) {
      const c = con.get(ck); if (!c) throw new Error(`${y} recount ${ck} not among the contests`);
      const sum = [...p.cand.values()].reduce((s, v) => s + v, 0);
      checks.push({ what: `${y} ${ck} recount: sum of candidates vs stated total votes`, ours: sum, official: p.total });
      for (const [nm, v] of p.cand) {
        const e2 = [...c.cand.values()].find(x => nk(x.full) === nm); if (!e2) throw new Error(`${y} recount ${ck}: ${nm} not a candidate`);
        if (e2.votes !== v && !(conflict.get(ck) || {}).name) notes.push({ y, text: `${ck}: ${e2.full} has ${e2.votes} votes in the ${Y.name} Official Results export and ${v} in the ${label}; the recount figure is shown` });
        if (nk((conflict.get(ck) || {}).name) === nm) recounted.set(ck, v);
        e2.votes = v;
      }
      c.src = { url, label }; c.recount = label;
    }
  }
  // the results pages' contest blocks
  let np = 0;
  for (const [t, e, n] of Y.pages) {
    for (const [ck, p] of page(get(st, PAGE(t, e), n))) {
      const c = con.get(ck);
      if (!c) { checks.push({ what: `${y} ${ck}: on the results page, not in the export`, ours: null, official: p.total }); continue; }
      if (c.recount) { settled.add(ck); continue; }
      const ours = [...c.cand.values()].reduce((s, x) => s + x.votes, 0);
      checks.push({ what: `${y} ${ck}: sum of candidates (export) vs results page total votes`, ours, official: p.total }); np++; settled.add(ck);
      for (const [nm, x] of c.cand) checks.push({ what: `${y} ${ck} ${nm}: export vs results page`, ours: x.votes, official: p.cand.has(nk(x.full)) ? p.cand.get(nk(x.full)) : null });
    }
  }
  // a candidate listed twice with different figures, in a district no results page covers: a note quotes both figures (and the
  // recount page's figure where an automatic recount covered the district, which is the figure shown)
  for (const [ck, cf] of conflict) if (!settled.has(ck) || recounted.has(ck)) notes.push({ y, text: `${ck}: ${cf.t}${recounted.has(ck) ? `; the ${con.get(ck).recount} gives ${recounted.get(ck)}, which is shown` : '; no results or recount page covers this district'}` });
  const m = enrGen[y] = new Map();
  for (const [ck, c] of con) {
    const x = ship({ y, el: Y.name, status: 'official', o: c.k.o, office: c.k.office, d: c.k.d, jur: null, sp: false, runoff: false, primary: null, mag: c.mag, src: c.src, cands: [...c.cand].map(([nm, v]) => ({ name: c.k.office === 'GOVERNOR' ? nm.split(' AND ')[0] : nm, party: v.party, votes: v.votes, writein: /WRITE.?IN/i.test(nm) })) });
    m.set(ck, x);
    // the joint Governor / Lt. Governor ticket: the Lt. Governor contest carries the ticket's figures with the running mate's name
    if (c.k.office === 'GOVERNOR') m.set('LIEUTENANT GOVERNOR', ship({ ...x, office: 'LIEUTENANT GOVERNOR', cands: [...c.cand].map(([nm, v]) => ({ name: nm.includes(' AND ') ? nm.split(' AND ').slice(1).join(' AND ') : nm, party: v.party, votes: v.votes, writein: /WRITE.?IN/i.test(nm) })) }));
  }
  console.error(`  ${y} ENR general: ${con.size} contests, ${np} with a results-page total`);
}

// ---------- 2. ElectionStats: every contest of 2016-2026 primaries, generals, Regular Local Elections, special ----------
const esBy = {}; // event id -> contests
for (const [id, y, el] of ES_EVENTS) {
  const list = esEvent(id);
  if (!COUNTIES) COUNTIES = new Set();
  for (const c of list) if (c.division.divisionType?.name === 'County') COUNTIES.add(nk(c.division.name));
  src(y, { url: ESU, label: `${el} - New Mexico Secretary of State Elections Database (electionstats.sos.nm.gov), every contest` });
  const out = [], keys = new Map();
  let skipped = 0;
  for (const raw of list) {
    const c = esContest(raw, y, el);
    if (ENR_COVERED[id] && (c.o === 'u' || c.o === 'l' || (c.o === 'x' && EXEC.concat('GOVERNOR').includes(c.office)))) {
      // shipped from the ENR export; compared here
      const x = enrGen[y].get(key(c));
      const s = c.cands.reduce((a, z) => a + z.votes, 0);
      checks.push({ what: `${y} ${key(c)}: SoS Elections Database sum of candidates vs results export (as shipped)`, ours: s, official: x ? x.cands.reduce((a, z) => a + z.votes, 0) : null });
      skipped++; continue;
    }
    const k = [c.o, c.office, c.d, c.jur, c.primary, c.sp].join('|');
    if (keys.has(k)) {
      const p = keys.get(k);
      if (JSON.stringify(p.cands) === JSON.stringify(c.cands)) { notes.push({ y, text: `${lab(c)}: the SoS Elections Database lists this contest twice (contests ${p.esid} and ${c.esid}) with identical figures; shown once` }); continue; }
      c.d = `${c.d ? c.d + ', ' : ''}contest ${c.esid}`; // two contests the database does not tell apart (same office, district and party)
    }
    keys.set(k, c);
    if (c.total != null) checks.push({ what: `${lab(c)}: sum of candidates vs SoS Elections Database Total Votes Cast`, ours: c.cands.reduce((a, z) => a + z.votes, 0), official: c.total });
    if (c.note) notes.push({ y, text: `${lab(c)}: the SoS Elections Database notes: "${strip(String(c.note)).trim()}"` });
    out.push(ship(c));
  }
  esBy[id] = out;
  console.error(`  ${el}: ${out.length} contests from the SoS Elections Database${skipped ? `, ${skipped} compared with the ENR export` : ''}`);
}

// 2024 general: the ENR 2024 results page (legislative districts 1-25) and the ENR 2024 exports (retention, ballot questions)
{
  const y = 2024, es = esBy[31];
  src(y, { url: PAGE('LGX', 2882), label: '2024 General - Official Results page (LGX)' });
  for (const [ck, p] of page(get(st, PAGE('LGX', 2882), '2024-lgx.html'))) {
    const c = es.find(z => (z.o === 'u' || z.o === 'l') && key(z) === ck);
    if (!c) { checks.push({ what: `${y} ${ck}: on the ENR results page, not in the SoS Elections Database`, ours: null, official: p.total }); continue; }
    checks.push({ what: `${y} ${ck}: SoS Elections Database sum of candidates vs ENR results page total votes`, ours: c.cands.reduce((a, z) => a + z.votes, 0), official: p.total });
    for (const z of c.cands) { const v = [...p.cand].find(([n]) => same(n, z.name) || n.startsWith(nk(z.name))); checks.push({ what: `${y} ${ck} ${z.name}: SoS Elections Database vs ENR results page`, ours: z.votes, official: v ? v[1] : null }); }
  }
  const H = enrHead(2882), { url, groups } = enrGroups(H);
  src(y, { url, label: '2024 General - Official Results export (retention and ballot questions)' });
  for (const g of groups) {
    const k = enrClassify(g); if (k.o !== 'b' && k.o !== 'c') continue;
    const R = nk(g.race);
    const hit = es.filter(z => (z.o === 'b' || z.office === 'JUDICIAL RETENTION') && (z.office === 'JUDICIAL RETENTION' ? R.includes(nk(z.d.split(': ').pop())) : (nd(z.d).length >= 8 && nd(g.race).startsWith(nd(z.d)) && (!z.jur || !k.jur || nk(k.jur).startsWith(nk(z.jur).slice(0, 5))))));
    if (hit.length !== 1) continue;
    for (const e of g.cand.values()) { const z = hit[0].cands.find(q => nk(q.name) === nk(e.name)); checks.push({ what: `${lab(hit[0])} ${e.name}: SoS Elections Database vs ENR export`, ours: z ? z.votes : null, official: e.votes }); }
  }
}

// ---------- 3. elections only on ENR, and the 2026 general's other contests ----------
const enrBy = {};
for (const eid of [82, 2748, 2797, 2799, 2804, 2834, 2859, 2863, 2877, 2898, 2901, 2912]) {
  const H = enrHead(eid); enrBy[eid] = enrContests(H);
  console.error(`  ${H.name} (${H.status}): ${enrBy[eid].length} contests from ENR`);
}
{
  const H = enrHead(2917);
  enrBy[2917] = enrContests(H, g => !!classify(g.race, g.area));
  console.error(`  ${H.name}: ${enrBy[2917].length} other contests from the ENR All Results export`);
}

// ---------- 4. automatic recounts on ENR replace the contests they cover ----------
const RECOUNT = [[87, () => esBy[19]], [2696, () => esBy[23]], [2702, () => esBy[23]], [2749, () => esBy[24]], [2798, () => esBy[27]], [2828, () => enrBy[2799]],
  [2837, () => esBy[16]], [2860, () => esBy[29]], [2883, () => esBy[30]], [2886, () => esBy[31]], [2899, () => esBy[33]], [2916, () => esBy[35]]];
for (const [eid, target] of RECOUNT) {
  const H = enrHead(eid), T = target();
  let groups;
  const rows = csv(text(get(st, CSV('STATE', eid), `enr/${eid}-state.csv`)));
  if (rows.length > 1 && rows.slice(1).some(r => r.length > 8)) groups = enrGroups(H).groups.map(g => ({ race: g.race, total: g.page, cands: [...g.cand.values()].map(e => ({ k: nk(e.name), name: e.name, v: e.votes })) }));
  else groups = enrBlocks(H).map(bl => ({ race: '', total: bl.total, cands: bl.cands.map(x => ({ k: x.k, name: null, v: x.v })) }));
  src(H.y, { url: H.url, label: `${H.name} - Official Results (automatic recount)` });
  let n = 0;
  for (const g of groups) {
    const fit = z => g.cands.every(r => z.cands.some(q => r.name ? same(r.name, q.name) : r.k.startsWith(nk(q.name))));
    const hit = T.filter(z => z.cands.length >= g.cands.length && fit(z));
    if (hit.length !== 1) { checks.push({ what: `${H.y} ${H.name} ${g.race || g.cands.map(r => r.name || r.k).join('/')}: recounted contest found among the contests`, ours: hit.length, official: 1 }); continue; }
    const c = hit[0]; n++;
    if (g.total != null) checks.push({ what: `${lab(c)} recount: sum of candidates vs ${H.name} total votes`, ours: g.cands.reduce((a, r) => a + r.v, 0), official: g.total });
    const diff = [];
    for (const r of g.cands) { const q = c.cands.find(q => r.name ? same(r.name, q.name) : r.k.startsWith(nk(q.name))); if (q.votes !== r.v) diff.push(`${q.name} ${q.votes} (${c.src.label}) vs ${r.v} (${H.name})`); q.votes = r.v; }
    if (diff.length) notes.push({ y: H.y, text: `${lab(c)}: ${diff.join('; ')}; the recount figures are shown` });
    c.src = { url: H.url, label: `${H.name} - Official Results` }; c.total = null;
  }
  console.error(`  ${H.name}: ${n} of ${groups.length} recounted contests applied`);
}

for (const c of all) for (const z of c.cands) b.add({ y: c.y, el: c.el, status: c.status, o: c.o, office: c.office, d: c.d, jur: c.jur, sp: c.sp, runoff: c.runoff, primary: c.primary, mag: c.mag, name: z.name, party: z.party, votes: z.votes, writein: !!z.writein, src: c.src });
write(st, { authority: 'New Mexico Secretary of State, Bureau of Elections', sources, contests: b.contests(), checks, notes });
