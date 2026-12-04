'use strict';
// North Carolina: State Board of Elections. Data = the State Board's certified composite abstract by county ("Results by
// County", one row per county x contest x choice), summed to contest totals; checked candidate by candidate against the
// certified composite abstract by contest ("Results by Contest"). Both are adopted at the state canvass.
// Contests the canvass left blank (recount pending) come from the precinct results file (results_pct zip), checked against
// the State Board's supplemental canvass where one was published as text.
// 2016 is left out: no county-level canvass was published, and the precinct file and the 2016-12-09 amended canvass
// (Auditor and House 8 still in recount) differ by 1-7 votes in 24 candidate totals.
const { execFileSync } = require('child_process');
const { get, unzip, text, csv, builder, write, num } = require('../lib');
const st = 'NC';
const S3 = 'https://s3.amazonaws.com/dl.ncsbe.gov/';
const BM = S3 + 'State_Board_Meeting_Docs/';
const YEARS = {
  2018: {
    zip: 'ENRS/2018_11_06/results_pct_20181106.zip',
    county: ['2018-11-27/Canvass/Supplement_11_30_2018/State%20Composite%20Abstract%20Report%20-%20County.pdf', '2018-supp-county.pdf', '2018 General Election - Supplemental Canvass, Results by County (2018-11-30)'],
    contest: [['2018-11-27/Canvass/Supplement_11_30_2018/State%20Composite%20Abstract%20Report%20-%20Contest.pdf', '2018-supp-contest.pdf', '2018 General Election - Supplemental Canvass, Results by Contest (2018-11-30)']],
  },
  2020: {
    zip: 'ENRS/2020_11_03/results_pct_20201103.zip',
    county: ['2020-11-24/Canvass/State%20Composite%20Abstract%20Report%20-%20County.pdf', '2020-county.pdf', '2020 General Election - State Composite Abstract, Results by County (2020-11-24)'],
    contest: [['2020-11-24/Canvass/State%20Composite%20Abstract%20Report%20-%20Contest.pdf', '2020-contest.pdf', '2020 General Election - State Composite Abstract, Results by Contest (2020-11-24)']],
  },
  2022: {
    zip: 'ENRS/2022_11_08/results_pct_20221108.zip',
    county: ['2022-11-29/Canvass%20-%20Unofficial%20Abstracts/State_Composite_Abstract_Report-County.pdf', '2022-county.pdf', '2022 General Election - State Composite Abstract, Results by County (2022-11-29)'],
    contest: [['2022-11-29/Canvass%20-%20Unofficial%20Abstracts/State_Composite_Abstract_Report-Contest.pdf', '2022-contest.pdf', '2022 General Election - State Composite Abstract, Results by Contest (2022-11-29)']],
  },
  2024: {
    zip: 'ENRS/2024_11_05/results_pct_20241105.zip',
    county: ['2024-11-26/Canvass/Authentication%20of%20Composite%20Abstract%20112624.pdf', '2024-composite.pdf', '2024 General Election - Authentication of Composite Abstract, Results by County (2024-11-26)'],
    contest: [['2024-11-26/Canvass/State_Composite_Abstract_Report-Contest.pdf', '2024-contest2.pdf', '2024 General Election - State Composite Abstract, Results by Contest (2024-11-26)'],
      ['2024-12-11/Supplemental%20Canvass/Supplemental%20Composite%20Abstract-Contest-Combined.pdf', '2024-supp-combined.pdf', '2024 General Election - Supplemental Canvass, Composite Abstract by Contest (2024-12-11)']],
  },
  2026: {
    zip: 'ENRS/2026_11_03/results_pct_20261103.zip',
    county: ['2026-11-24/Canvass/State_Composite_Abstract_Report-County-redacted_NCH62_DA21_w.pdf', '2026-county.pdf', '2026 General Election - State Composite Abstract, Results by County (2026-11-24)'],
    contest: [['2026-11-24/Canvass/State_Composite_Abstract_Report-Contest-redacted_NCH62_DA21_w.pdf', '2026-contest.pdf', '2026 General Election - Certified Results by Contest (2026-11-24)']],
  },
};
const EXEC = /^NC (GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|SECRETARY OF STATE|AUDITOR|TREASURER|SUPERINTENDENT OF PUBLIC INSTRUCTION|COMMISSIONER OF (AGRICULTURE|INSURANCE|LABOR))$/;
const sp = s => String(s).replace(/\s+/g, ' ').trim();
function classify(name) {
  name = sp(name);
  let m;
  if ((m = name.match(/^NC STATE SENATE DISTRICT (\d+)$/))) return { o: 'u', office: 'STATE SENATE', d: String(+m[1]) };
  if ((m = name.match(/^NC HOUSE OF REPRESENTATIVES DISTRICT (\d+)$/))) return { o: 'l', office: 'HOUSE OF REPRESENTATIVES', d: String(+m[1]) };
  if (/^NC (STATE SENATE|HOUSE OF REP)/.test(name)) throw new Error('unrecognised legislative contest ' + name);
  if (EXEC.test(name)) return { o: 'x', office: name.replace(/^NC /, ''), d: null };
  return null;
}
const isWritein = c => /write-?in/i.test(c);

// rows of a State Board abstract PDF (by contest or by county): [{ county, contest, choice, party, total|null }]
function abstract(f, parties) {
  const out = []; let county = null, contest = null, last = null;
  const t = execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
  let cols = null;
  for (const l of t.split(/\r?\n/)) {
    if (/^\s*(County\s+)?Contest\s+Choice\s+Party\s+(Total|Votes)/.test(l)) { cols = { ct: l.indexOf('Contest'), ch: l.indexOf('Choice') }; county = null; continue; }
    if (!cols || !l.trim() || /Results\s+by\s+(Contest|County)|Page \d+ of \d+|^\s*Total\s+Election\s+Early/.test(l) || /^NORTH CAROLINA STATE BOARD OF ELECTIONS$/.test(sp(l))) continue;
    const c0 = sp(l.slice(0, cols.ct)), c1 = sp(l.slice(cols.ct, cols.ch).replace(/\(.*\)/, '')), rest = l.slice(cols.ch).trim();
    if (c0) county = c0;
    if (c1 && !rest) { contest = sp(contest + ' ' + c1); continue; }           // wrapped contest name
    if (c1) contest = c1;
    const m = rest.match(/^(.*?)((?:\s+[\d,]+)*)$/);
    let name = m[1].trim(), party = '';
    const nums = m[2].trim() ? m[2].trim().split(/\s+/) : [];
    const pm = name.match(/^(.*\S)\s+([A-Z]{3})$/);
    if (pm && parties.has(pm[2])) { name = pm[1]; party = pm[2]; }
    name = sp(name);
    if (!party && !nums.length && last && !c0 && !c1) { last.choice = sp(last.choice + ' ' + name); continue; } // wrapped choice name
    out.push(last = { county, contest, choice: name, party, total: nums.length ? num(nums[0]) : null });
  }
  return out;
}

const b = builder(st), checks = [], sources = {}, notes = [];
for (const [y, Y] of Object.entries(YEARS)) {
  const zurl = S3 + Y.zip, curl = BM + Y.county[0];
  const zsrc = { url: zurl, label: `${y} General Election - precinct results file (results_pct)` }, csrc = { url: curl, label: Y.county[2] };
  sources[y] = [csrc, ...Y.contest.map(c => ({ url: BM + c[0], label: c[2] })), zsrc];
  const rows = csv(text(unzip(get(st, zurl)).find(f => /\.txt$/i.test(f))), '\t');
  const H = rows[0].map(sp), ix = n => { const i = H.indexOf(n); if (i < 0) throw new Error(`${y}: no column ${n}`); return i; };
  const cN = ix('Contest Name'), cC = ix('Choice'), cP = ix('Choice Party'), cT = ix('Total Votes'), cV = ix('Vote For');
  const parties = new Set(rows.slice(1).map(r => sp(r[cP] || '')).filter(Boolean));
  const mag = new Map();
  for (const r of rows.slice(1)) if (r.length > cV && classify(r[cN])) mag.set(sp(r[cN]), num(r[cV]) || 1);

  // certified county abstract: contest -> Map(choice -> { party, votes }) ; contests with any blank total are left to the precinct file
  const county = new Map(), blank = new Set();
  for (const r of abstract(get(st, curl, Y.county[1]), parties)) {
    if (!classify(r.contest)) continue;
    if (r.total == null) { blank.add(r.contest); continue; }
    const m = county.get(r.contest) || new Map(), e = m.get(r.choice) || { party: r.party, votes: 0 };
    e.votes += r.total; m.set(r.choice, e); county.set(r.contest, m);
  }
  for (const c of blank) county.delete(c);
  // certified contest abstract(s); a later supplement replaces the totals of the contests it lists
  const stated = new Map();
  for (const [p, name] of Y.contest) {
    const sup = new Map();
    for (const r of abstract(get(st, BM + p, name), parties)) { if (r.county || !classify(r.contest)) continue; (sup.get(r.contest) || sup.set(r.contest, new Map()).get(r.contest)).set(r.choice, r.total); }
    for (const [c, m] of sup) if ([...m.values()].some(v => v != null)) stated.set(c, m);
  }
  // contests not in the county abstract: precinct file
  const pct = new Map();
  for (const r of rows.slice(1)) {
    if (r.length <= cT || !classify(r[cN]) || county.has(sp(r[cN]))) continue;
    const m = pct.get(sp(r[cN])) || new Map(), ch = sp(r[cC]), e = m.get(ch) || { party: r[cP], votes: 0 };
    e.votes += num(r[cT]); m.set(ch, e); pct.set(sp(r[cN]), m);
  }
  let nk = 0;
  for (const [src, set, how] of [[csrc, county, 'sum of counties (county abstract)'], [zsrc, pct, 'sum of precincts (results file)']]) {
    for (const [contest, m] of set) {
      const k = classify(contest);
      const o = stated.get(contest);
      for (const [ch, e] of m) b.add({ y: +y, ...k, mag: mag.get(contest) || 1, name: ch, party: e.party, votes: e.votes, writein: isWritein(ch), src });
      // a contest the certified abstracts leave blank ships from the precinct file, unchecked, with a note
      if (!o) { notes.push({ y: +y, text: `${contest}: the certified contest abstract prints no figures for this contest; the figures shown are the sum of the ${how.replace(/^sum of /, '')}` }); continue; }
      for (const ch of new Set([...m.keys(), ...o.keys()])) {
        checks.push({ what: `${y} ${contest} ${ch}: ${how} vs certified contest total`, ours: m.has(ch) ? m.get(ch).votes : null, official: o.has(ch) ? (o.get(ch) ?? 0) : null });
        nk++;
      }
    }
  }
  console.error(`  ${y}: ${county.size} contests from the county abstract, ${pct.size} from the precinct file, ${nk} candidate checks`);
}

write(st, { authority: 'North Carolina State Board of Elections', sources, contests: b.contests(), checks, notes });
