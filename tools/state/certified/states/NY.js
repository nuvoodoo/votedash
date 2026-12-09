'use strict';
// New York: New York State Board of Elections, Elections Database (results.elections.ny.gov, bot-walled; files collected
// in a browser into RAW/NY/).
// 1. "Search Results CSV" for each whole calendar year: every election held that year (general, primaries, presidential
//    primary, specials) and every contest in the database except statewide ones. One row per candidate x party line x
//    county, plus per county and contest the rows Blank, Void, Scattering and "Total Votes".
// 2. Statewide contests (Governor and Lt. Governor, Attorney General, Comptroller, 2018 and 2022) from each contest's
//    table CSV: header rows (candidate, party line), a "State" row and one row per county; columns Scattering, Blank,
//    Void, Total Votes. The Governor column prints the joint ticket "Kathy Hochul and Antonio Delgado" over one vote count:
//    the Lt. Governor contest gets the ticket's figures under the running mate's name.
// Fusion: a candidate's party-line rows are summed; party = the line with the most votes. Blank, Void, "Blank
// Enrollment" and "Total Votes" are not candidates; Scattering and unattributed write-ins are write-ins.
// Checks: per contest, every row except "Total Votes" summed = the "Total Votes" rows summed (search CSV); statewide
// files: county rows summed = the State row per column, and the State row's columns summed = its Total Votes.
// sp: the database's election type "Special". mag: number_seats.
const { local, text, csv, num, builder, write } = require('../lib');
const st = 'NY';
const SEARCH = y => `https://results.elections.ny.gov/api/download_search.csv?search=%7B%22global%22%3A%7B%22years%22%3A%7B%22from%22%3A${y}%2C%22to%22%3A${y}%7D%7D%2C%22ballotQuestions%22%3A%7B%22text%22%3A%22%22%2C%22types%22%3A%5B%5D%2C%22number%22%3A%22%22%2C%22divisions%22%3A%5B%5D%7D%2C%22contests%22%3A%7B%22candidates%22%3A%5B%5D%2C%22divisions%22%3A%5B%5D%2C%22offices%22%3A%5B%5D%7D%2C%22specialElectionsOnly%22%3Afalse%2C%22voterStats%22%3Afalse%2C%22stages%22%3A%5B%5D%7D`;
const CONTEST = id => `https://results.elections.ny.gov/api/download_contest/${id}_table.csv?split_party=true`;
const STATEWIDE = {
  2018: [['vd_NY_2018_governor_county.csv', 1336, 'GOVERNOR'], ['vd_NY_2018_attorney_general_county.csv', 597, 'ATTORNEY GENERAL'], ['vd_NY_2018_comptroller_county.csv', 595, 'COMPTROLLER']],
  2022: [['vd_NY_2022_governor_county.csv', 1, 'GOVERNOR'], ['vd_NY_2022_attorney_general_county.csv', 3, 'ATTORNEY GENERAL'], ['vd_NY_2022_comptroller_county.csv', 2, 'COMPTROLLER']],
};
const GENERAL_DATE = { 2016: '2016-11-08', 2018: '2018-11-06', 2020: '2020-11-03', 2022: '2022-11-08', 2024: '2024-11-05' };

const NOT_CAND = /^(Blank|Void|Blank Enrollment|Total Votes)$/;
const WRITEIN = /^(Scattering|Unattributable Write-In|Uncounted Write-In Per Statute)$/;
function contestOf(x) {
  const off = x.office_name, mod = x.office_modifier ? ` (${x.office_modifier.toUpperCase()})` : '';
  if (x.question_text) return { o: 'b', office: 'PROPOSITION', d: `${x.question_text} ${x.question_type}`.trim() };
  if (off === 'State Senator') return { o: 'u', office: 'STATE SENATOR', d: x.district_name };
  if (off === 'Member of Assembly') return { o: 'l', office: 'MEMBER OF ASSEMBLY', d: x.district_name };
  if (/^(President of the United States|United States Senator)$/.test(off)) return { o: 'f', office: off.toUpperCase(), d: null };
  if (off === 'Representative in Congress') return { o: 'f', office: 'REPRESENTATIVE IN CONGRESS', d: x.district_name };
  if (off === 'Supreme Court Justice') return { o: 'c', office: 'SUPREME COURT JUSTICE', d: x.district_name };
  // party positions elected at primaries (delegates, state committee): local/other contests by their district
  if (/^(State Committee|Judicial Delegate|Alternate Judicial Delegate|Presidential Delegate)$/.test(off)) return { o: 'k', office: off.toUpperCase() + mod, d: `${x.district_type} ${x.district_name}` };
  throw new Error('unrecognised office: ' + off);
}

const b = builder(st), checks = [], sources = {}, notes = [];

for (const y of [2016, 2018, 2020, 2022, 2024]) {
  const url = SEARCH(y), src = { url, label: `New York State Board of Elections, Elections Database: all ${y} contests by county (search results CSV)` };
  const r = csv(text(local(st, `vd_NY_${y}_county_all_contests.csv`)));
  const h = r[0]; const rows = r.slice(1).filter(z => z.length >= h.length).map(z => Object.fromEntries(h.map((k, i) => [k, z[i]])));
  const contests = new Map();
  for (const x of rows) {
    let c = contests.get(x.contest_id);
    if (!c) contests.set(x.contest_id, c = { x, cands: new Map(), wi: 0, rows: 0, total: 0 });
    const v = num(x.votes); if (!Number.isFinite(v)) throw new Error(`${y} bad votes ${x.votes}`);
    const n = x.candidate_name.replace(/\s+/g, ' ').trim();
    if (n === 'Total Votes') { c.total += v; continue; }
    c.rows += v;
    if (NOT_CAND.test(n)) continue;
    if (WRITEIN.test(n)) { c.wi += v; continue; }
    const lines = c.cands.get(n) || new Map(); lines.set(x.candidate_party_name, (lines.get(x.candidate_party_name) || 0) + v); c.cands.set(n, lines);
  }
  for (const [id, c] of contests) {
    const x = c.x, k = contestOf(x), date = x.election_date.slice(0, 10);
    const special = x.election_type === 'Special', primary = /Primary/.test(x.election_type) && x.primary_party ? x.primary_party : null;
    const base = { y, el: `${date} ${x.election_type}`, o: k.o, office: k.office, d: k.d, sp: special, primary, mag: num(x.number_seats) || 1, src };
    for (const [n, lines] of c.cands) {
      let tot = 0, best = '', bv = -1; for (const [p, v] of lines) { tot += v; if (v > bv) { bv = v; best = p; } }
      b.add({ ...base, name: n, party: k.o === 'b' ? '' : best, votes: tot });
    }
    if (c.wi) b.add({ ...base, name: 'Scattering', votes: c.wi, writein: true });
    if (!c.cands.size && !c.wi) b.add({ ...base, name: 'Scattering', votes: 0, writein: true });
    const lbl = `${y} ${date} ${x.election_type}${primary ? ' (' + primary + ')' : ''} ${x.office_name || x.question_text}${x.office_modifier ? ' ' + x.office_modifier : ''} ${x.district_name}`.replace(/\s+/g, ' ');
    checks.push({ what: `${lbl}: candidate, Blank, Void and Scattering rows vs Total Votes rows (contest ${id})`, ours: c.rows, official: c.total });
  }
  sources[y] = [{ label: src.label, url }];
}

// statewide contest tables
for (const [y, files] of Object.entries(STATEWIDE)) {
  for (const [name, id, office] of files) {
    const url = CONTEST(id), src = { url, label: `New York State Board of Elections, Elections Database: ${y} ${office} by county (contest ${id} table CSV)` };
    const r = csv(text(local(st, name))).filter(z => z.length > 2);
    const heads = r[0], parties = r[1], state = r.find(z => z[0] === 'State'), counties = r.filter(z => z[0] === 'County');
    const totCol = heads.indexOf('Total Votes');
    const base = { y: +y, el: `${GENERAL_DATE[y]} General`, o: 'x', d: null, src };
    const main = new Map(), mate = new Map(); let wi = 0, stateSum = 0;
    for (let k = 2; k < heads.length; k++) {
      const hd = heads[k].replace(/\s+/g, ' ').trim();
      const cs = counties.reduce((a, z) => a + num(z[k]), 0);
      checks.push({ what: `${y} ${office} ${hd}${parties[k] ? ' (' + parties[k] + ')' : ''}: county rows vs State row`, ours: cs, official: num(state[k]) });
      if (k === totCol) continue;
      stateSum += num(state[k]);
      if (/^(Blank|Void)$/.test(hd)) continue;
      if (hd === 'Scattering') { wi += cs; continue; }
      const [g, lt] = office === 'GOVERNOR' ? hd.split(/ and /) : [hd];
      const add = (m, n) => { const l = m.get(n) || new Map(); l.set(parties[k], (l.get(parties[k]) || 0) + cs); m.set(n, l); };
      add(main, g.trim()); if (lt) add(mate, lt.trim());
    }
    checks.push({ what: `${y} ${office}: State row candidate, Scattering, Blank and Void columns vs State Total Votes`, ours: stateSum, official: num(state[totCol]) });
    for (const [m, off] of [[main, office], [mate, 'LIEUTENANT GOVERNOR']]) {
      if (!m.size) continue;
      for (const [n, lines] of m) { let tot = 0, best = '', bv = -1; for (const [p, v] of lines) { tot += v; if (v > bv) { bv = v; best = p; } } b.add({ ...base, office: off, name: n, party: best, votes: tot }); }
      b.add({ ...base, office: off, name: 'Scattering', votes: wi, writein: true });
    }
    sources[y].push({ label: src.label, url });
  }
}

// Statewide federal contests and the 2022 proposition are not in the database CSVs: they were read from the Board's
// certified results PDFs (rendered page images where the text layer is rotated) into
// RAW/NY/transcribed/NY_statewide_from_pdf.csv with the page each figure is printed on. Kinds: line (candidate x party
// line), recap (printed "Total Votes by Candidate"), writein (named write-in), scattering, blank, void, total.
// Checks: party lines summed per candidate vs the printed recap; every row except total vs the printed total.
// Source documents as listed in the Elections Database (results.elections.ny.gov/document/{id}).
const PDF = { 2016: 'https://ny.elstats2.civera.com/eng/files/serve/116', 2018: 'https://ny.elstats2.civera.com/eng/files/serve/123', 2020: 'https://ny.elstats2.civera.com/eng/files/serve/128', 2022: 'https://ny.elstats2.civera.com/eng/files/serve/70' };
const PDF_NAME = { 2016: '2016 General Election Results, November 8, 2016 (2016-11-08_General.pdf)', 2018: 'Certified Results from the November 6, 2018 General Election (2018-11-06_General.pdf)', 2020: '2020 General Election Results, November 3, 2020 (2020-11-03_General.pdf)', 2022: '2022 General Election Results, November 8, 2022 (2022-11-08-General-Concatenated.pdf)' };
const FED = { 'PRESIDENT': 'PRESIDENT OF THE UNITED STATES', 'U.S. SENATOR': 'UNITED STATES SENATOR', 'UNITED STATES SENATOR': 'UNITED STATES SENATOR' };
{
  const r = csv(text(local(st, 'transcribed/NY_statewide_from_pdf.csv'))); const h = r[0];
  const rows = r.slice(1).filter(z => z.length >= h.length).map(z => Object.fromEntries(h.map((k, i) => [k, z[i]])));
  const groups = new Map();
  for (const x of rows) { const k = x.year + '|' + x.contest; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  for (const [, g] of groups) {
    const y = +g[0].year, pages = [...new Set(g.map(x => x.page))].join(', ');
    const [head, q] = g[0].contest.split('|');
    const k = q ? { o: 'b', office: head, d: q } : { o: 'f', office: FED[head], d: null };
    if (!k.office) throw new Error('unrecognised transcribed contest ' + head);
    const pp = `page${pages.includes(',') ? 's' : ''} ${pages}`;
    const src = { url: PDF[y], label: `New York State Board of Elections, ${PDF_NAME[y]}, ${pp}` };
    const base = { y, el: `${GENERAL_DATE[y]} General`, o: k.o, office: k.office, d: k.d, src };
    const cands = new Map(), recap = new Map(); let sum = 0, total = null, wi = 0;
    for (const x of g) {
      const v = num(x.votes); if (!Number.isFinite(v)) throw new Error(`${y} transcribed bad votes ${x.votes}`);
      if (x.kind === 'total') { total = v; continue; }
      if (x.kind === 'recap') { recap.set(x.candidate, v); continue; }
      sum += v;
      if (x.kind === 'line') { const l = cands.get(x.candidate) || new Map(); l.set(x.party, (l.get(x.party) || 0) + v); cands.set(x.candidate, l); }
      else if (x.kind === 'writein') b.add({ ...base, name: x.candidate, votes: v, writein: true });
      else if (x.kind === 'scattering') wi += v;
      else if (!/^(blank|void)$/.test(x.kind)) throw new Error('unknown kind ' + x.kind);
    }
    const lbl = `${y} ${k.o === 'b' ? q : k.office}`;
    for (const [n, lines] of cands) {
      let tot = 0, best = '', bv = -1; for (const [p, v] of lines) { tot += v; if (v > bv) { bv = v; best = p; } }
      b.add({ ...base, name: n, party: k.o === 'b' ? '' : best, votes: tot });
      if (recap.has(n)) checks.push({ what: `${lbl}: ${n} party lines summed vs printed Total Votes by Candidate (source PDF ${pp})`, ours: tot, official: recap.get(n) });
    }
    if (g.some(x => x.kind === 'scattering')) b.add({ ...base, name: 'Scattering', votes: wi, writein: true });
    if (total !== null) checks.push({ what: `${lbl}: candidate, write-in, Scattering, Blank and Void rows vs printed Total (source PDF ${pp})`, ours: sum, official: total });
    notes.push({ y, text: `Read from the ${PDF_NAME[y]}, ${pp}: ${k.o === 'b' ? q : k.office}` });
    if (!sources[y].some(s => s.url === PDF[y])) sources[y].push({ label: `New York State Board of Elections, ${PDF_NAME[y]}`, url: PDF[y] });
  }
}

write(st, { authority:'New York State Board of Elections', sources, contests: b.contests(), checks, notes });
