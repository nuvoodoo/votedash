'use strict';
// Nevada: Secretary of State, Elections Division. "Official Statewide General Election Results" abstract pages
// (ElectionSummary.aspx) for 2016, 2018, 2020 and 2024: per contest, each candidate's Total Votes and one column per
// county. County cells are summed; check: every candidate's county sum = its stated Total Votes. For 2024 the
// Silver State results feed (USandNV.xml, "Election results are official") supplies party labels, and each candidate's
// abstract total is also checked against the feed's Votes.
// "None of these candidates" (a ballot line, not a person) is kept in the write-in/other bucket.
// Left out: 2022 (the abstract still reads "Unofficial" and the precinct CSV carries no official wording),
// 2026 (no official results yet). The precinct CSVs are not used: low-turnout cells are masked with "*".
const { local, text, num, builder, write } = require('../lib');
const ST = 'NV';
const b = builder(ST), checks = [], sources = {};
const strip = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();
const flip = n => n.replace(/^([^,]+),\s*(.+)$/, '$2 $1').trim(); // "LAST, FIRST" -> "FIRST LAST"
const EXEC = { 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LIEUTENANT GOVERNOR', 'Secretary Of State': 'SECRETARY OF STATE', 'Attorney General': 'ATTORNEY GENERAL', 'State Treasurer': 'STATE TREASURER', 'State Controller': 'STATE CONTROLLER' };
const URL = { 2016: '2016StatewideGeneral', 2018: '2018StateWideGeneral', 2020: '2020StateWideGeneral', 2024: '2024StateWideGeneral' };

// 2024 feed: party + votes per candidate, keyed by contest title and upper-cased name
const feed = new Map();
{
  const x = text(local(ST, 'vd_NV_2024_enr_USandNV.xml'));
  for (const r of x.matchAll(/<Race [^>]*RaceTitle="([^"]*)"[^>]*>([\s\S]*?)<\/Race>/g))
    for (const c of r[2].matchAll(/<Candidate [^>]*CandidateName="([^"]*)"[^>]*Party="([^"]*)" Votes="([^"]*)"/g))
      feed.set(strip(r[1]) + '|' + strip(c[1]).toUpperCase(), { party: c[2], votes: num(c[3]) });
}

for (const [y, slug] of Object.entries(URL)) {
  const url = `https://www.nvsos.gov/SOSelectionPages/results/${slug}/ElectionSummary.aspx`;
  const h = text(local(ST, `vd_NV_${y}_official_summary.html`));
  if (!/Official Statewide General Election Results/.test(h) || /Unofficial Statewide/i.test(h)) throw new Error(y + ' page is not labeled official');
  const src = { url, label: `Nevada Secretary of State, ${y} Official Statewide General Election Results` };
  sources[y] = [{ label: src.label, url }];
  if (y === '2024') sources[y].push({ label: 'Nevada Secretary of State, Silver State 2024 General Election results feed (USandNV.xml)', url: 'https://www.nvsos.gov/silverstate2024Gen/_xml/USandNV.xml' });
  for (const m of h.matchAll(/<strong>([^<]*)<\/strong><br><br>\s*<table[^>]*>([\s\S]*?)<\/table>/g)) {
    const title = strip(m[1]); let k, d;
    if ((d = title.match(/^State Senate, District (\d+)$/))) k = { o: 'u', office: 'STATE SENATE', d: d[1] };
    else if ((d = title.match(/^State Assembly, District (\d+)$/))) k = { o: 'l', office: 'STATE ASSEMBLY', d: d[1] };
    else if (EXEC[title]) k = { o: 'x', office: EXEC[title], d: null };
    else continue;
    const heads = [...m[2].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(x => strip(x[1]));
    const ti = heads.indexOf('Total Votes');
    if (ti !== 2 || heads[1] !== 'Percent') throw new Error(`${y} ${title}: unexpected header ${heads.join('|')}`);
    for (const r of m[2].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => strip(x[1]));
      if (!cells.length) continue;
      if (cells.length !== heads.length) throw new Error(`${y} ${title}: row width ${cells.length}`);
      const raw = cells[0], other = /^none of these candidates$/i.test(raw);
      const counties = cells.slice(3).filter(v => v !== 'N/A');
      if (counties.some(v => !/^[\d,]+$/.test(v))) throw new Error(`${y} ${title} ${raw}: bad cell`);
      const sum = counties.reduce((a, v) => a + num(v), 0), total = num(cells[ti]);
      const f = y === '2024' ? feed.get(title + '|' + raw.toUpperCase()) : null;
      if (y === '2024' && !f) throw new Error(`2024 ${title} ${raw}: not in the results feed`);
      b.add({ y: +y, ...k, name: other ? 'None of these candidates' : flip(raw), party: f && !other ? f.party : '', votes: sum, writein: other, src });
      checks.push({ what: `${y} ${title} ${raw}: county sum = stated Total Votes`, ours: sum, official: total });
      if (f) checks.push({ what: `${y} ${title} ${raw}: county sum = results feed Votes`, ours: sum, official: f.votes });
    }
  }
}

write(ST, { authority: 'Nevada Secretary of State', sources, contests: b.contests(), checks });
