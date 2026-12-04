'use strict';
// Nevada: Secretary of State, Elections Division. Every contest in the state's general-election files ships.
//  - Results Abstract pages (ElectionSummary.aspx): statewide/district contests with each choice's Total Votes and one
//    column per county. 2016, 2018, 2020, 2024 read "Official Statewide General Election Results"; 2022 still reads
//    "Unofficial". County cells are summed; check: county sum = the stated Total Votes.
//  - Precinct-Level Results CSVs (2016, 2018, 2020, 2022): every other contest (county, city, school, district offices
//    and ballot questions, incl. state questions), summed over precincts. In 2016, 2020 and 2022 the state masks precinct cells
//    with turnout 1-9 as "*" (counted as 0 here, so those totals can be low; disclosed in notes). 2022: the abstract is
//    still labeled unofficial, so every 2022 contest is marked unofficial.
//  - 2024: the Silver State results feed (USandNV.xml, "Election results are official") supplies party labels and a
//    second check of each abstract total.
// Seats (mag): 1 unless the contest title states the number of seats ("2 Seats", "Seats 3 and 4").
const { local, text, csv, unzip, num, builder, write } = require('../lib');
const ST = 'NV';
const b = builder(ST), checks = [], sources = {}, notes = [];
const strip = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();
const sq = s => String(s).replace(/\s+/g, ' ').trim();
const norm = s => sq(s).toLowerCase().replace(/\bdist\.\s*/g, 'district ').replace(/[.,]/g, '');
const flip = n => /^none of these/i.test(n) ? 'None of these candidates' : sq(n).replace(/^([^,]+),\s*(.+)$/, '$2 $1'); // "LAST, FIRST" -> "FIRST LAST"
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|State Treasurer|State Controller)$/i;

// state-level contest (aggregated statewide) or null (local: kept per county)
function stateLevel(t) {
  t = sq(t); let m;
  if (/^President and Vice President/i.test(t)) return { o: 'f', office: 'PRESIDENT', d: null };
  if (/^United States Senator$/i.test(t)) return { o: 'f', office: 'U.S. SENATOR', d: null };
  if ((m = t.match(/^U\.?S\.? Representative in Congress,? (?:Dist\.|District) (\d+)$/i))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: m[1] };
  if ((m = t.match(/^State Senate,? (?:Dist\.|District) (\d+)$/i))) return { o: 'u', office: 'STATE SENATE', d: m[1] };
  if ((m = t.match(/^State Assembly,? (?:Dist\.|District) (\d+)$/i))) return { o: 'l', office: 'STATE ASSEMBLY', d: m[1] };
  if (EXEC.test(t)) return { o: 'x', office: t.toUpperCase(), d: null };
  if (/^(Supreme Court Justice|Court of Appeals Judge|District Court Judge)/i.test(t)) return { o: 'c', office: t, d: null };
  if ((m = t.match(/^(University Board of Regents|State Board of Education),? (?:Dist\.|District) (\d+)$/i))) return { o: 'k', office: m[1], d: m[2] };
  if (/^STATE QUESTION/i.test(t)) return { o: 'b', office: 'STATE QUESTION', d: t };
  return null;
}
const localOf = (t, jur) => /QUESTION/i.test(t) ? { o: 'b', office: 'QUESTION', d: sq(t), jur } : { o: 'k', office: sq(t), d: null, jur };
const seats = t => { let m = t.match(/\b(\d+) Seats\b/i); if (m) return +m[1]; m = t.match(/Seats (\d+) and (\d+)/i); return m ? 2 : 1; };

// ---------- abstracts ----------
const ABS = { 2016: '2016StatewideGeneral', 2018: '2018StateWideGeneral', 2020: '2020StateWideGeneral', 2022: '2022StateWideGeneral', 2024: '2024StateWideGeneral' };
const FILE = { 2016: 'vd_NV_2016_official_summary.html', 2018: 'vd_NV_2018_official_summary.html', 2020: 'vd_NV_2020_official_summary.html', 2022: 'vd_NV_2022_summary.html', 2024: 'vd_NV_2024_official_summary.html' };
const abstract = {}; // y -> Map(norm title -> { title, rows: [{ raw, total, sum }] })
const feed = new Map();
for (const r of text(local(ST, 'vd_NV_2024_enr_USandNV.xml')).matchAll(/<Race [^>]*RaceTitle="([^"]*)"[^>]*>([\s\S]*?)<\/Race>/g))
  for (const c of r[2].matchAll(/<Candidate [^>]*CandidateName="([^"]*)"[^>]*Party="([^"]*)" Votes="([^"]*)"/g))
    feed.set(strip(r[1]) + '|' + strip(c[1]).toUpperCase(), { party: c[2], votes: num(c[3]) });

for (const [y, slug] of Object.entries(ABS)) {
  const url = `https://www.nvsos.gov/SOSelectionPages/results/${slug}/ElectionSummary.aspx`;
  const h = text(local(ST, FILE[y]));
  const unofficial = /Unofficial Statewide/i.test(h);
  if (!unofficial && !/Official Statewide General Election Results/.test(h)) throw new Error(y + ' abstract label');
  const src = { url, label: `Nevada Secretary of State, ${y} ${unofficial ? 'Unofficial' : 'Official'} Statewide General Election Results (Results Abstract)` };
  sources[y] = [{ label: src.label, url }];
  if (y === '2024') sources[y].push({ label: 'Nevada Secretary of State, Silver State 2024 General Election results feed (USandNV.xml)', url: 'https://www.nvsos.gov/silverstate2024Gen/_xml/USandNV.xml' });
  const map = abstract[y] = new Map();
  for (const m of h.matchAll(/<strong>([^<]*)<\/strong><br><br>\s*<table[^>]*>([\s\S]*?)<\/table>/g)) {
    const title = strip(m[1]);
    const k = stateLevel(title); if (!k) throw new Error(`${y} abstract contest not classified: ${title}`);
    const heads = [...m[2].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(x => strip(x[1]));
    if (heads[2] !== 'Total Votes' || heads[1] !== 'Percent') throw new Error(`${y} ${title}: header ${heads.join('|')}`);
    const e = { title, k, rows: [] }; map.set(norm(title), e);
    for (const r of m[2].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => strip(x[1]));
      if (!cells.length) continue;
      if (cells.length !== heads.length) throw new Error(`${y} ${title}: row width ${cells.length}`);
      const counties = cells.slice(3).filter(v => v !== 'N/A');
      if (counties.some(v => !/^[\d,]+$/.test(v))) throw new Error(`${y} ${title} ${cells[0]}: bad cell`);
      const sum = counties.reduce((a, v) => a + num(v), 0), total = num(cells[2]);
      e.rows.push({ raw: cells[0], sum, total });
      checks.push({ what: `${y} ${title} ${cells[0]}: county sum = stated Total Votes${unofficial ? ' (unofficial abstract)' : ''}`, ours: sum, official: total });
      const f = y === '2024' ? feed.get(title + '|' + cells[0].toUpperCase()) : null;
      if (y === '2024' && !f) throw new Error(`2024 ${title} ${cells[0]}: not in the results feed`);
      if (f) checks.push({ what: `${y} ${title} ${cells[0]}: county sum = results feed Votes`, ours: sum, official: f.votes });
      b.add({ y: +y, el: `${y} General Election`, status: unofficial ? 'unofficial' : 'official', ...k, name: flip(cells[0]), party: f && !/^none of these/i.test(cells[0]) ? f.party : '', votes: sum, src });
    }
  }
  if (unofficial) notes.push({ y: +y, text: `The Secretary of State's ${y} Results Abstract still reads "${y} Unofficial Statewide General Election Results"; ${y} contests are marked unofficial.` });
}

// ---------- precinct CSVs ----------
const PCT = {
  2016: ['vd_NV_2016_precinct.csv', 'https://www.nvsos.gov/home/showpublisheddocument/4615/636160169602900000', true],
  2018: ['vd_NV_2018_precinct_csv.zip', 'https://www.nvsos.gov/home/showpublisheddocument/6097/636806447693030000', false],
  2020: ['vd_NV_2020_precinct.csv', 'https://www.nvsos.gov/home/showpublisheddocument/9195/637441629458970000', true],
  2022: ['vd_NV_2022_precinct.csv', 'https://www.nvsos.gov/home/showpublisheddocument/11419/638120732004870000', true],
};
for (const [y, [file, url, masked]] of Object.entries(PCT)) {
  const src = { url, label: `Nevada Secretary of State, ${y} General Election Precinct-Level Results (CSV)` };
  sources[y].push({ label: src.label, url });
  const f = /\.zip$/i.test(file) ? unzip(local(ST, file)).find(p => /\.csv$/i.test(p)) : local(ST, file);
  const all = csv(text(f)); const hi = all.findIndex(r => r[0] === 'Jurisdiction');
  const H = all[hi].map(sq), J = H.indexOf('Jurisdiction'), C = H.indexOf('Contest'), S = H.indexOf('Selection'), V = H.indexOf('Votes');
  if ([J, C, S, V].some(i => i < 0)) throw new Error(y + ' precinct header');
  const status = y === '2022' ? 'unofficial' : 'official';
  const sums = new Map(); let stars = 0, starContests = new Set();
  for (const r of all.slice(hi + 1)) {
    if (r.length <= V || !r[C]) continue;
    const title = sq(r[C]);
    const st = stateLevel(title);
    if (st && abstract[y].has(norm(title))) continue; // already imported from the official abstract
    if (r[V] === '*') { stars++; starContests.add(st ? title : sq(r[J]) + ': ' + title); }
    else if (!/^\d+$/.test(r[V])) throw new Error(`${y} bad votes ${r.join('|')}`);
    const k = st || localOf(title, sq(r[J]));
    const key = [k.o, k.office, k.d, k.jur].join('|') + '|' + sq(r[S]);
    const e = sums.get(key) || { k, title, sel: sq(r[S]), v: 0 }; e.v += r[V] === '*' ? 0 : +r[V]; sums.set(key, e);
  }
  for (const e of sums.values()) b.add({ y: +y, el: `${y} General Election`, status, ...e.k, sp: /Unexpired/i.test(e.title) || undefined, mag: e.k.o === 'b' ? 1 : seats(e.title), name: e.k.o === 'b' ? e.sel : flip(e.sel), votes: e.v, src });
  if (masked && stars) notes.push({ y: +y, text: `${stars} precinct cells in the Secretary of State's ${y} Precinct-Level Results CSV are masked as "*" (turnout 1-9, per the file's own note); they count as 0 here, so totals for these contests taken from that file can be below the official totals: ${[...starContests].sort().join('; ')}.` });
}

write(ST, { authority: 'Nevada Secretary of State', sources, contests: b.contests(), checks, notes });
