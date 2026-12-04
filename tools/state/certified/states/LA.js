'use strict';
// Louisiana: Secretary of State, Elections Division (voterportal.sos.la.gov). LA elects its legislature and statewide
// executives in odd years; the official race titles of the even-year ballots do not say special, so no contest is flagged sp.
// Votes: the per-race precinct CSVs (precincts + early voting rows). Checks: the "Total Votes" row of each race in the
// official whole-election workbook (sheet Multi-Parish(Parish)). Only elections the site flags ResultsOfficial = 1.
const { get, text, csv, xlsx, builder, write, num } = require('../lib');
const st = 'LA';
const D = 'https://voterportal.sos.la.gov/ElectionResults/ElectionResults/Data?blob=';
const XL = d => `https://s3-us-west-2.amazonaws.com/mediaresults.sos.la.gov/HumanReadableElectionResults/${d}/Election+Results+(${d.slice(4, 6)}-${d.slice(6)}-${d.slice(0, 4)}).xlsx`;
// November general (open primary) and December runoff dates of each even year
const DATES = [['20161108', 0], ['20161210', 1], ['20181106', 0], ['20181208', 1], ['20201103', 0], ['20201205', 1],
  ['20221108', 0], ['20221210', 1], ['20241105', 0], ['20241207', 1], ['20261103', 0], ['20261212', 1]];
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|State Treasurer|Treasurer|Commissioner of Agriculture( and Forestry)?|Commissioner of Insurance)$/i;
const PARTY = { REP: 'REP', DEM: 'DEM', LBT: 'LIBERTARIAN', GRN: 'GREEN', IND: 'IND', NOPTY: 'NO PARTY' };

const official = JSON.parse(text(get(st, D + 'ElectionDates.htm', 'ElectionDates.htm'))).Dates.Date;
const b = builder(st), checks = [], sources = {}, left = [];
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

for (const [dt, runoff] of DATES) {
  const date = `${dt.slice(4, 6)}/${dt.slice(6)}/${dt.slice(0, 4)}`, y = +dt.slice(0, 4);
  const e = official.find(x => x.ElectionDate === date);
  if (!e) throw new Error('no election listed for ' + date);
  const races = JSON.parse(text(get(st, D + dt + '/ElectionRaces.htm', dt + '-ElectionRaces.htm'))).Races.Race
    .map(r => ({ id: r.RaceID, title: sp(r.OfficeTitleAndDesc) }))
    .map(r => { const m = r.title.match(/^State (Senator|Representative) -- (\d+)(st|nd|rd|th) (Senatorial|Representative) District$/);
      return m ? { ...r, o: m[1] === 'Senator' ? 'u' : 'l', office: 'STATE ' + m[1].toUpperCase(), d: m[2] } : EXEC.test(r.title) ? { ...r, o: 'x', office: r.title.toUpperCase(), d: null } : null; })
    .filter(Boolean);
  if (!races.length) continue;
  if (e.ResultsOfficial !== '1') { left.push(`${date}: ${races.map(r => r.title).join('; ')} (results not yet official)`); continue; }
  const xurl = XL(dt), wb = xlsx(get(st, xurl, dt + '-Election Results.xlsx'));
  const sheet = wb['Multi-Parish(Parish)']; if (!sheet) throw new Error(dt + ': no Multi-Parish(Parish) sheet');
  (sources[y] ||= []).push({ label: `Election Results ${date} (official workbook)`, url: xurl });
  for (const r of races) {
    const url = `${D}${dt}/csv/ByPrecinct_${r.id}.csv`, src = { url, label: `${r.title}, ${date}: results by precinct (CSV)` };
    sources[y].push({ label: src.label, url });
    const rows = csv(text(get(st, url, `${dt}-ByPrecinct_${r.id}.csv`))).filter(x => x.some(v => sp(v)));
    const h = rows[0]; if (sp(h[0]) !== 'Office' || sp(h[3]) !== 'Precinct') throw new Error('unexpected header ' + h);
    const cands = h.slice(4).map(c => { const m = sp(c).match(/^(.*) \(([A-Z]+)\)$/); if (!m) throw new Error('candidate ' + c); return { name: m[1], party: PARTY[m[2]] || m[2] }; });
    const sum = cands.map(() => 0);
    for (const x of rows.slice(1)) {
      if (sp(x[0]) !== r.title) throw new Error(`${r.id}: row for ${x[0]}`);
      cands.forEach((c, i) => { const v = num(x[4 + i]); sum[i] += v; b.add({ y, o: r.o, office: r.office, d: r.d, runoff: !!runoff, name: c.name, party: c.party, votes: v, src }); });
    }
    // stated totals: the row "Total Votes" under this race's title and candidate row in the workbook
    const i = sheet.findIndex(x => sp(x[0]) === r.title);
    if (i < 0) { checks.push({ what: `${y} ${date} ${r.title}: race missing from workbook`, ours: 1, official: 0 }); continue; }
    const names = sheet[i + 1].map(sp), tot = sheet[i + 2];
    if (sp(tot[0]) !== 'Total Votes') throw new Error(`${r.title}: no Total Votes row`);
    h.slice(4).forEach((c, k) => { const j = names.indexOf(sp(c)); checks.push({ what: `${y} ${date} ${r.title} ${sp(c)}`, ours: sum[k], official: j < 0 ? null : num(tot[j]) }); });
    checks.push({ what: `${y} ${date} ${r.title}: number of candidates`, ours: cands.length, official: names.filter(Boolean).length });
  }
}
for (const l of left) console.error('left out: ' + l);

write(st, { authority: 'Louisiana Secretary of State, Elections Division', sources, contests: b.contests(), checks });
