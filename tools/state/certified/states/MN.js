'use strict';
// Minnesota: Secretary of State results files (semicolon-delimited, no header), certified by the State Canvassing Board.
// Columns: State;County;Precinct;OfficeId;OfficeName;District;CandOrder;Candidate;;;Party;PctsRep;PctsTot;Votes;Pct;TotalVotes
// Legislature from the district files (LegislativeByDistrict.txt = House, stsenate.txt = Senate); statewide executive
// offices from allracesbyprecinct.txt. Checks: each district contest's summed rows = the file's TotalVotes column; each
// legislative candidate's district-file votes = the sum of that candidate's rows in the precinct file (second official
// file); each statewide contest's summed rows = the sum of the precinct file's per-precinct TotalVotes.
const { get, text, builder, write } = require('../lib');
const st = 'MN';
const BASE = 'https://electionresultsfiles.sos.mn.gov/';
const YEARS = { 2016: '20161108', 2018: '20181106', 2020: '20201103', 2022: '20221108', 2024: '20241105', 2026: '20261103' };
// Senate regular elections: 2016, 2020, 2022, 2026; the 2018 (SD13) and 2024 (SD45) Senate contests are specials
const SENATE_REGULAR = new Set([2016, 2020, 2022, 2026]);
const EXEC = { 'Governor & Lt Governor': 'GOVERNOR', 'Secretary of State': 'SECRETARY OF STATE', 'State Auditor': 'STATE AUDITOR', 'Attorney General': 'ATTORNEY GENERAL' };

const b = builder(st), checks = [], sources = {};
// plain split: the files carry no quoting, and names with a stray " (nicknames) would derail a quote-aware parser
const rows = f => text(f).split(/\r?\n/).map(l => l.split(';')).filter(r => r.length >= 16);
const isWI = r => r[10] === 'WI' || /^WRITE-IN/i.test(r[7]);
// joint Governor & Lt Governor ticket printed "A and B": the Lt Governor is not listed separately, keep the Governor
const gov = n => n.split(/ and /)[0];

for (const [y, dir] of Object.entries(YEARS)) {
  const Y = +y; sources[y] = [];
  const precUrl = BASE + dir + '/allracesbyprecinct.txt';
  const prec = rows(get(st, precUrl, dir + '/allracesbyprecinct.txt'));
  const precSrc = { url: precUrl, label: `Minnesota SoS ${y} General Election results, all races by precinct` };
  // precinct-file sums per legislative candidate, keyed by office id + candidate
  const precCand = new Map();
  for (const r of prec) if (/^State (Representative|Senator) District/.test(r[4])) { const k = r[4] + '|' + r[7]; precCand.set(k, (precCand.get(k) || 0) + +r[13]); }

  for (const [file, o, lbl] of [['LegislativeByDistrict.txt', 'l', 'State Representative by district'], ['stsenate.txt', 'u', 'State Senator by district']]) {
    const url = BASE + dir + '/' + file;
    const src = { url, label: `Minnesota SoS ${y} General Election results, ${lbl}` };
    const rs = rows(get(st, url, dir + '/' + file)); if (!rs.length) continue;
    sources[y].push(src);
    const stated = new Map(), ours = new Map();
    for (const r of rs) {
      const office = o === 'u' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE';
      b.add({ y: Y, o, office, d: r[5], sp: o === 'u' && !SENATE_REGULAR.has(Y), name: r[7], party: r[10], votes: r[13], writein: isWI(r), src });
      const k = r[4];
      if (stated.has(k) && stated.get(k) !== +r[15]) throw new Error('TotalVotes differs within ' + k);
      stated.set(k, +r[15]); ours.set(k, (ours.get(k) || 0) + +r[13]);
      checks.push({ what: `${y} ${r[4]} ${r[7]}: district file vs precinct file`, ours: +r[13], official: precCand.get(r[4] + '|' + r[7]) });
    }
    for (const [k, v] of stated) checks.push({ what: `${y} ${k} total votes`, ours: ours.get(k), official: v });
  }

  // statewide executive offices (precinct file)
  const stated = new Map(), ours = new Map();
  for (const r of prec) {
    const office = EXEC[r[4]]; if (!office) continue;
    b.add({ y: Y, o: 'x', office, d: null, name: office === 'GOVERNOR' ? gov(r[7]) : r[7], party: r[10], votes: r[13], writein: isWI(r), src: precSrc });
    const pk = r[1] + '|' + r[2] + '|' + office;
    stated.set(pk, +r[15]); ours.set(office, (ours.get(office) || 0) + +r[13]);
  }
  if (ours.size) {
    sources[y].push(precSrc);
    const tot = new Map(); for (const [k, v] of stated) { const off = k.split('|')[2]; tot.set(off, (tot.get(off) || 0) + v); }
    for (const [off, v] of ours) checks.push({ what: `${y} ${off}: summed rows vs summed precinct TotalVotes`, ours: v, official: tot.get(off) });
  }
}

write(st, { authority: 'Minnesota Secretary of State (results certified by the State Canvassing Board)', sources, contests: b.contests(), checks });
