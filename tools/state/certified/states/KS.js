'use strict';
// Kansas: Kansas Secretary of State, Elections Division. Contests come from the certified "Official Vote Totals" PDF of each
// general election (one line per candidate with district/statewide votes). Checks: the Secretary of State's precinct-level
// workbooks for the same election (a second official file) summed per candidate must equal the PDF, for every contest
// whose counties the workbooks fully cover. The workbooks keep Johnson, Sedgwick, Shawnee and Wyandotte on their own sheets
// in each county's own layout; for those the sheet's "COUNTY TOTALS"/"Totals" row is the county's unit.
// Contests the workbooks cannot check (2026 has no workbooks; 2016/2018 sheets missing a big county) are left out.
const { execFileSync } = require('child_process');
const { get, xlsx, num, builder, write } = require('../lib');
const ST = 'KS';
const SOS = 'https://sos.ks.gov/elections/';
const PDF = {
  2016: '16elec/2016_General_Election_Official_Results.pdf',
  2018: '18elec/2018_General_Election_Official_Votes_Cast.pdf',
  2020: '20elec/2020_General_Official_Vote_Totals.pdf',
  2022: '22elec/2022-General-Official-Vote-Totals.pdf',
  2024: '24elec/2024-General-Election-Official-Vote-Totals.pdf',
  2026: '26elec/2026-General-Election-Official-Vote-Totals.pdf',
};
// precinct workbooks: [file, office it holds ('' = legislative, contest from the race/district)]
const XLS = {
  2016: [['16elec/2016_General_Election_Kansas_House_of_Representatives_Precinct_Level_Results.xlsx', 'H'], ['16elec/2016_General_Election_Kansas_Senate_Precinct_Level_Results.xlsx', 'S']],
  2018: [['18elec/2018_General_Election_Attorney_General_Precinct_Level_Results.xlsx', 'ATTORNEY GENERAL'], ['18elec/2018_General_Election_Commissioner_of_Insurance_Precinct_Level_Results.xlsx', 'COMMISSIONER OF INSURANCE'],
    ['18elec/2018_General_Election_Governor_Lt_Governor_Precinct_Level_Results.xlsx', 'GOVERNOR'], ['18elec/2018_General_Election_Kansas_House_of_Representatives_Precinct_Level_Results.xlsx', 'H'],
    ['18elec/2018_General_Election_Kansas_Senate_Precinct_Level_Results.xlsx', 'S'], ['18elec/2018_General_Election_Secretary_of_State_Precinct_Level_Results.xlsx', 'SECRETARY OF STATE'],
    ['18elec/2018_General_Election_State_Treasurer_Precinct_Level_Results.xlsx', 'STATE TREASURER']],
  2020: [['20elec/2020_General_Election_Kansas_House_of_Representatives_results_by_precinct.xlsx', 'H'], ['20elec/2020_General_Election_Kansas_Senate_results_by_precinct.xlsx', 'S']],
  2022: [['22elec/2022-General-Election-Attorney-General-Results-By-Precinct.xlsx', 'ATTORNEY GENERAL'], ['22elec/2022-General-Election-Commissioner-of-Insurance-Results-By-Precinct.xlsx', 'COMMISSIONER OF INSURANCE'],
    ['22elec/2022-General-Election-Governor-Results-By-Precinct.xlsx', 'GOVERNOR'], ['22elec/2022-General-Election-Kansas-House-of-Representatives-Results-By-Precinct.xlsx', 'H'],
    ['22elec/2022-General-Election-Kansas-Senate-Results-By-Precinct.xlsx', 'S'], ['22elec/2022-General-Election-Secretary-of-State-Results-By-Precinct.xlsx', 'SECRETARY OF STATE'],
    ['22elec/2022-General-Election-State-Treasurer-Results-By-Precinct.xlsx', 'STATE TREASURER']],
  2024: [['24elec/2024-General-Election-Kansas-House-of-Representatives-Precinct-Results.xlsx', 'H'], ['24elec/2024-General-Election-Kansas-Senate-Precinct-Results.xlsx', 'S']],
};
const EXEC = { 'GOVERNOR / LT. GOVERNOR': 'GOVERNOR', 'SECRETARY OF STATE': 'SECRETARY OF STATE', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE TREASURER': 'STATE TREASURER', 'COMMISSIONER OF INSURANCE': 'COMMISSIONER OF INSURANCE' };
const PARTY = { D: 'DEMOCRAT', R: 'REPUBLICAN', L: 'LIBERTARIAN', I: 'INDEPENDENT', UK: 'UNITED KANSAS' };
const BIG = ['JOHNSON', 'SEDGWICK', 'SHAWNEE', 'WYANDOTTE'];

// ---- the Official Vote Totals PDF: race heading lines, then "P-Name votes pct%" lines (pdftotext -raw keeps them whole)
const NOISE = /^(Kansas Secretary of State|Candidate|Race|Votes|Page|Percent|\d+|Official Vote Totals.*|\d{4} General Election|Race Candidate Votes Percent)$/;
function readPdf(f) {
  const t = execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', windowsHide: true });
  const races = new Map(); let race = null;
  for (let l of t.split(/\r?\n/)) {
    l = l.trim(); if (!l || NOISE.test(l)) continue;
    const m = l.match(/^(.*?)\s+(?:([\d,]+)\s+)?(\d*\.\d+)\s?%$/);
    if (m && race) { races.get(race).push({ raw: m[1], votes: m[2] ? num(m[2]) : 0 }); continue; }
    if (/[a-z]/i.test(l)) { race = l; if (!races.has(race)) races.set(race, []); }
    else throw new Error('unparsed PDF line ' + l);
  }
  return races;
}
// race heading -> { o, office, d } or null
function contestOf(race) {
  const m = race.match(/^Kansas (Senate|House of Representatives) (\d+)$/);
  if (m) return { o: m[1] === 'Senate' ? 'u' : 'l', office: m[1] === 'Senate' ? 'KANSAS SENATE' : 'KANSAS HOUSE OF REPRESENTATIVES', d: m[2], key: (m[1] === 'Senate' ? 'S' : 'H') + (+m[2]) };
  const x = EXEC[race.toUpperCase()]; return x ? { o: 'x', office: x, d: null, key: x } : null;
}
function candOf(raw) {
  const m = raw.match(/^([A-Za-z]{1,2})-(.*)$/);
  const writein = !m || /\(Write-In\)/i.test(raw);
  return { party: m ? PARTY[m[1].toUpperCase()] || m[1] : '', name: (m ? m[2] : raw).replace(/\(Write-In\)/i, '').replace(/\s+/g, ' ').trim(), writein };
}

// ---- precinct workbooks -> Map(countyUnit -> Map(contestKey -> Map(candidateLabel -> votes)))
const toks = s => String(s).toUpperCase().replace(/^(REP|DEM|LIB|IND|NON)\s+/, '').replace(/[^A-Z ]+/g, ' ').split(/\s+/).filter(w => w.length > 1 && !/^(JR|SR|II|III)$/.test(w));
const isWrite = s => /WRITE[- ]?IN/i.test(s);
const skipCol = s => /OVER ?VOTES|UNDER ?VOTES|TOTAL VOTES|REGISTERED|BALLOTS/i.test(s);
function districtKey(title, office) {
  if (office !== 'H' && office !== 'S') return office;
  const m = String(title).match(/(Senat|Represent|House)\D*?(\d+)/i);
  if (!m) return null;
  return (/Senat/i.test(m[1]) ? 'S' : 'H') + (+m[2]);
}
function addTo(units, county, key, cand, v) {
  if (!units.has(county)) units.set(county, new Map());
  const u = units.get(county); if (!u.has(key)) u.set(key, new Map());
  u.get(key).set(cand, (u.get(key).get(cand) || 0) + v);
}
// a big county's own sheet: rows of a title line (contest names, forward-filled), a candidate line, precinct rows and a
// totals row. Returns Map(contestKey -> Map(candidate -> votes)) from the totals rows, or null if the sheet has none we can
// attribute (Wyandotte 2018 is a "please contact us" note; Johnson 2018 House titles carry no district number).
function bigSheet(rows, office) {
  const out = new Map(); let title = [], cands = [], seen = new Set(), unattributed = false;
  const TITLE = /District|Gov|Secretary of State|Attorney General|Treasurer|Insurance|Senat|Represent/i;
  for (const r of rows) {
    const cells = r.map(c => String(c).trim());
    const totals = cells.slice(0, 3).some(c => /^(COUNTY )?TOTALS$/i.test(c));
    if (!totals && cells.some(c => TITLE.test(c)) && !cells.some(c => /^(REP|DEM|LIB|IND|Rep|Dem|Lib)\s/.test(c))) {
      let last = ''; title = cells.map(c => (last = c || last)); continue;
    }
    // candidate line: two or more names and no numbers ("KSA 25-2701(a)(2)" marks a suppressed precinct, not a name)
    if (!totals && cells.filter(c => /[a-z]/i.test(c) && !/^(VOTE FOR \d+|NON|REP|DEM|LIB|IND|-)$/i.test(c) && !/^KSA /.test(c)).length >= 2 && r.every(c => typeof c !== 'number')) { cands = cells; continue; }
    if (!totals) continue;
    cells.forEach((c, i) => {
      const name = cands[i]; if (!name || i < 1 || skipCol(name) || c === '' || !/^[\d,]+$/.test(c)) return;
      if (/US REP|United States|Congress/i.test(title[i])) return; // federal columns on the same county sheet
      if ((office === 'H' || office === 'S') && !/Senat|Represent|House/i.test(title[i])) return; // judges etc. on the same sheet
      const key = districtKey(title[i], office); if (!key) { unattributed = true; return; }
      if ((office === 'H' || office === 'S') && key[0] !== office) return; // the other chamber's columns are read from its own workbook
      const label = isWrite(name) ? '#WRITEIN' : name;
      const sk = key + '|' + label; if (seen.has(sk)) return; seen.add(sk); // a repeated totals row (Shawnee 2018)
      if (!out.has(key)) out.set(key, new Map());
      out.get(key).set(label, (out.get(key).get(label) || 0) + num(c));
    });
  }
  return out.size && !unattributed ? out : null;
}
// Sedgwick 2018 statewide sheets open with an "Overall Results" table: Candidate | Party | Votes | Percent
function overall(rows, office) {
  if (!/Overall Results/i.test(String(rows[0][0]))) return null;
  const m = new Map();
  for (const r of rows.slice(2)) { if (!r[0] || typeof r[2] !== 'number') break; m.set(isWrite(r[0]) ? '#WRITEIN' : String(r[0]).trim(), r[2]); }
  return new Map([[office, m]]);
}
function readPrecincts(y) {
  const units = new Map(), missing = new Set(), files = [];
  for (const [rel, office] of XLS[y] || []) {
    const url = SOS + rel; files.push(url);
    const wb = xlsx(get(ST, url)); const names = Object.keys(wb);
    const own = new Set();
    for (const sh of names.slice(1)) {
      const c = sh.toUpperCase(); if (!BIG.includes(c)) continue;
      const got = bigSheet(wb[sh], office) || (office !== 'H' && office !== 'S' ? overall(wb[sh], office) : null);
      if (!got) { missing.add(office + '|' + c); continue; }
      own.add(c);
      for (const [k, m] of got) for (const [n, v] of m) addTo(units, c, k, n, v);
    }
    const main = wb[names[0]], h = main[0].map(x => String(x).trim());
    const ix = k => h.indexOf(k);
    for (const r of main.slice(1)) {
      const county = String(r[ix('County')]).trim().toUpperCase(); if (!county || own.has(county)) continue;
      const race = String(r[ix('Race')]) + (ix('District') >= 0 ? ' ' + r[ix('District')] : '');
      const key = office === 'H' || office === 'S' ? districtKey(race.replace(/House of Representatives/, 'Representative'), office) : office;
      if (!key) throw new Error('no district in ' + race);
      const cand = String(r[ix('Candidate')]).trim();
      addTo(units, county, key, isWrite(cand) ? '#WRITEIN' : cand, num(r[ix('Votes')]));
    }
    // a big county with neither its own sheet nor rows in the main sheet is missing for this workbook's offices
    for (const c of BIG) if (!own.has(c) && !main.some(r => String(r[ix('County')]).trim().toUpperCase() === c)) missing.add(office + '|' + c);
  }
  return { units, missing, files };
}

// which districts each big county holds, by map era, from the county sheets that carry district numbers (2020 for the
// 2012 maps used 2016-2020; 2022/2024 have every county present, so nothing needs to be known there)
const era = y => (y <= 2020 ? 2020 : 2024);
const bigDistricts = {};
function districtsOf(county, y) {
  const e = era(y); if (!bigDistricts[e]) { bigDistricts[e] = {}; const { units } = readPrecincts(e); for (const c of BIG) bigDistricts[e][c] = new Set(units.has(c) ? units.get(c).keys() : []); }
  return bigDistricts[e][county];
}

const b = builder(ST), checks = [], sources = {}, removed = {}, kept = new Set();
for (const [y, rel] of Object.entries(PDF)) {
  const Y = +y, url = SOS + rel;
  const src = { url, label: `Kansas Secretary of State, ${y} General Election Official Vote Totals` };
  const races = readPdf(get(ST, url));
  const pre = XLS[y] ? readPrecincts(Y) : null;
  sources[y] = [{ label: src.label, url }, ...(pre ? pre.files.map(u => ({ label: `Kansas Secretary of State, ${y} General Election precinct-level results: ` + decodeURIComponent(u.split('/').pop()), url: u })) : [])];
  for (const [race, rows] of races) {
    const c = contestOf(race); if (!c) continue;
    const cands = rows.map(r => ({ ...candOf(r.raw), votes: r.votes }));
    // ---- check against the precinct workbooks when they cover every county of the contest; a contest that cannot be
    // checked (no workbook for it, or a big county missing from it) is left out
    const office = c.o === 'x' ? c.office : c.o === 'u' ? 'S' : 'H';
    const checkable = pre && cands.some(x => !x.writein) && [...pre.units.values()].some(u => u.has(c.key)) &&
      !BIG.some(cn => pre.missing.has(office + '|' + cn) && (c.o === 'x' || districtsOf(cn, Y).has(c.key)));
    if (!checkable) { removed[y] = (removed[y] || 0) + 1; continue; }
    kept.add(y);
    for (const x of cands) {
      if (c.o === 'x' && c.office === 'GOVERNOR') {
        const [gov, lg] = x.name.split(/\s*\/\s*/);
        b.add({ y: Y, o: 'x', office: 'GOVERNOR', name: gov, party: x.party, votes: x.votes, writein: x.writein, src });
        if (lg) b.add({ y: Y, o: 'x', office: 'LIEUTENANT GOVERNOR', name: lg, party: x.party, votes: x.votes, writein: x.writein, src });
      } else b.add({ y: Y, o: c.o, office: c.office, d: c.d, name: x.name, party: x.party, votes: x.votes, writein: x.writein, src });
    }
    const sums = new Map(cands.map((x, i) => [i, 0])); let unmatched = 0;
    for (const [county, u] of pre.units) {
      const m = u.get(c.key); if (!m) continue;
      for (const [label, v] of m) {
        if (label === '#WRITEIN') continue;
        const t = toks(label); let best = -1, score = 0;
        cands.forEach((x, i) => { const s = toks(c.office === 'GOVERNOR' ? x.name.split('/')[0] : x.name).filter(w => t.includes(w)).length; if (s > score) { score = s; best = i; } });
        if (best < 0) { unmatched += v; continue; }
        sums.set(best, sums.get(best) + v);
      }
    }
    cands.forEach((x, i) => { if (!x.writein) checks.push({ what: `${y} ${race}: ${x.name}`, ours: sums.get(i), official: x.votes }); });
    if (unmatched) checks.push({ what: `${y} ${race}: precinct votes matching no candidate on the Official Vote Totals`, ours: unmatched, official: 0 });
  }
}

for (const y of Object.keys(sources)) if (!kept.has(y)) delete sources[y];
console.log('contests left out (no check possible):', JSON.stringify(removed));
write(ST, { authority: 'Kansas Secretary of State', sources, contests: b.contests(), checks });
