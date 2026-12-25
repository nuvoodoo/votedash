'use strict';
// North Carolina: State Board of Elections. Every election 2016-2026 the State Board publishes results for, every contest.
//
// Sources, per election date (folder ENRS/YYYY_MM_DD on the State Board's download bucket):
// - results_pct_YYYYMMDD.zip, the precinct results file: one row per county x precinct x contest x choice, every contest on
//   the ballot (federal, statewide, legislative, judicial, district attorney, county, municipal, school, special district,
//   referenda). Contests are summed from it unless a certified abstract (below) gives the figures.
// - General elections 2018-2026: the State Board's certified composite abstract by county ("Results by County"), summed to
//   contest totals, for every contest it lists (the state-jurisdiction contests: federal, Council of State, legislature,
//   judicial, district attorney, statewide referenda); checked candidate by candidate against the certified composite
//   abstract by contest ("Results by Contest"). Contests the abstract leaves blank (recount pending) come from the precinct
//   file, with a note.
// - 2016 general: no county-level canvass was published. The State Board's amended canvass by contest (2016-12-09) is the
//   superseding official figure for every contest it prints; each candidate whose precinct-file sum differs from it gets a
//   note quoting both. Its own vote-method columns are checked against its printed totals. The Auditor and House 8 were
//   still in recount and print no figures; they come from the precinct file, with a note.
// - The State Board's election-results site (er.ncsbe.gov) names each election and labels it OFFICIAL or UNOFFICIAL
//   (enr/YYYYMMDD/data/county.txt, first row "tle"); its statewide results file (results_0.txt) states candidate totals for
//   every multi-county contest. Every contest summed from a precinct file is checked against those totals where the
//   statewide file lists it. The 2024-05-14 second primary has no precinct file (the State Board withheld precinct results
//   for ballot secrecy, er.ncsbe.gov enr/elections_filter.txt); it is read from the results site's own files
//   (results_0.txt and results_{county id}.txt), which the site labels OFFICIAL.
//
// Coding: `el` is the election as the State Board names it: general elections as the certified abstracts head every page
// ("November 08, 2016 General Election"); every other election as the results site titles it ("03/15/2016 PRIMARY
// ELECTION", "06/23/2020 SECOND PRIMARY ELECTION"), without the OFFICIAL/UNOFFICIAL word. `status: 'unofficial'` for
// contests summed from a precinct file in an election the results site labels UNOFFICIAL. A contest whose name ends in a
// party code, e.g. "(DEM)", is that party's primary. `runoff` on the elections the site titles SECOND PRIMARY / 2NDPRIMARY.
// `sp` when the contest name says UNEXPIRED. `mag` = the file's "Vote For". District attorneys are coded judicial: the
// results site files them under office group JUD (enr/*/data/contest.txt "ogl"). Ballot questions = contests whose only
// choices are Yes/No or For/Against (or In Favor Of/Against). A county-run contest (type C) that the file lists in more than one county under one
// contest group id is one contest when the id carries a county prefix (>= 1000) or the name is a municipality's; otherwise
// each county's contest is its own. Named write-in candidates ship as candidates; "Write-In (Miscellaneous)" is the write-in
// total.
const { execFileSync } = require('child_process');
const { get, unzip, text, csv, builder, write, num } = require('../lib');
const st = 'NC';
const S3 = 'https://s3.amazonaws.com/dl.ncsbe.gov/';
const BM = S3 + 'State_Board_Meeting_Docs/';
const ER = 'https://er.ncsbe.gov/enr/';
// certified abstracts of the general elections
const GEN = {
  2016: { contest: [['2016-12-09/Amended_Canvass_20161108.pdf', '2016-amended-canvass.pdf', '2016 General Election - Amended State Canvass, Results by Contest (2016-12-09)']] },
  2018: {
    county: ['2018-11-27/Canvass/Supplement_11_30_2018/State%20Composite%20Abstract%20Report%20-%20County.pdf', '2018-supp-county.pdf', '2018 General Election - Supplemental Canvass, Results by County (2018-11-30)'],
    contest: [['2018-11-27/Canvass/Supplement_11_30_2018/State%20Composite%20Abstract%20Report%20-%20Contest.pdf', '2018-supp-contest.pdf', '2018 General Election - Supplemental Canvass, Results by Contest (2018-11-30)']],
  },
  2020: {
    county: ['2020-11-24/Canvass/State%20Composite%20Abstract%20Report%20-%20County.pdf', '2020-county.pdf', '2020 General Election - State Composite Abstract, Results by County (2020-11-24)'],
    contest: [['2020-11-24/Canvass/State%20Composite%20Abstract%20Report%20-%20Contest.pdf', '2020-contest.pdf', '2020 General Election - State Composite Abstract, Results by Contest (2020-11-24)']],
  },
  2022: {
    county: ['2022-11-29/Canvass%20-%20Unofficial%20Abstracts/State_Composite_Abstract_Report-County.pdf', '2022-county.pdf', '2022 General Election - State Composite Abstract, Results by County (2022-11-29)'],
    contest: [['2022-11-29/Canvass%20-%20Unofficial%20Abstracts/State_Composite_Abstract_Report-Contest.pdf', '2022-contest.pdf', '2022 General Election - State Composite Abstract, Results by Contest (2022-11-29)']],
  },
  2024: {
    county: ['2024-11-26/Canvass/Authentication%20of%20Composite%20Abstract%20112624.pdf', '2024-composite.pdf', '2024 General Election - Authentication of Composite Abstract, Results by County (2024-11-26)'],
    contest: [['2024-11-26/Canvass/State_Composite_Abstract_Report-Contest.pdf', '2024-contest2.pdf', '2024 General Election - State Composite Abstract, Results by Contest (2024-11-26)'],
      ['2024-12-11/Supplemental%20Canvass/Supplemental%20Composite%20Abstract-Contest-Combined.pdf', '2024-supp-combined.pdf', '2024 General Election - Supplemental Canvass, Composite Abstract by Contest (2024-12-11)']],
  },
  2026: {
    county: ['2026-11-24/Canvass/State_Composite_Abstract_Report-County-redacted_NCH62_DA21_w.pdf', '2026-county.pdf', '2026 General Election - State Composite Abstract, Results by County (2026-11-24)'],
    // NC House 62 and District Attorney 21, left out of the 11-24 abstracts, certified in the 12-04 supplemental canvass
    supCounty: ['2026-12-04/Supplemental%20Canvass/Suppl_State_Composite_Abstract_Report-County-NCH62_DA21.pdf', '2026-supp-county.pdf', '2026 General Election - Supplemental Canvass, Results by County (2026-12-04)'],
    contest: [['2026-11-24/Canvass/State_Composite_Abstract_Report-Contest-redacted_NCH62_DA21_w.pdf', '2026-contest.pdf', '2026 General Election - Certified Results by Contest (2026-11-24)'],
      ['2026-12-04/Supplemental%20Canvass/Suppl_State_Composite_Abstract_Report-Contest-NCH62_DA21.pdf', '2026-supp-contest.pdf', '2026 General Election - Supplemental Canvass, Results by Contest (2026-12-04)']],
  },
};
// every election date 2016-2026 on the State Board's results site (er.ncsbe.gov enr/elections.txt)
const DATES = ['2016_03_15', '2016_06_07', '2016_11_08', '2017_09_12', '2017_10_10', '2017_11_07', '2018_05_08', '2018_06_26', '2018_11_06',
  '2019_04_30', '2019_05_14', '2019_07_09', '2019_09_10', '2019_10_08', '2019_11_05', '2020_03_03', '2020_06_23', '2020_11_03', '2021_10_05',
  '2021_11_02', '2022_05_17', '2022_07_26', '2022_11_08', '2022_12_06', '2023_03_07', '2023_09_12', '2023_10_10', '2023_11_07', '2024_03_05',
  '2024_05_14', '2024_11_05', '2025_09_09', '2025_10_07', '2025_11_04', '2026_03_03', '2026_11_03'];
const NO_PCT = new Set(['2024_05_14']); // precinct results withheld; read from the results site's own files

const EXEC = /^NC (GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|SECRETARY OF STATE|AUDITOR|TREASURER|SUPERINTENDENT OF PUBLIC INSTRUCTION|COMMISSIONER OF (AGRICULTURE|INSURANCE|LABOR))$/;
const PARTY = { DEM: 'DEMOCRATIC', REP: 'REPUBLICAN', LIB: 'LIBERTARIAN', GRE: 'GREEN', CST: 'CONSTITUTION', UNA: 'UNAFFILIATED' };
const sp = s => String(s).replace(/\s+/g, ' ').trim();
const canon = s => sp(s).toUpperCase().replace(/\b0+(\d)/g, '$1').replace(/\bBD\b/g, 'BOARD'); // "DISTRICT 001" = "DISTRICT 1", "BD" = "BOARD"
const isWritein = c => /^write-?in \(misc/i.test(sp(c));
const isQuestion = chs => chs.length > 0 && chs.every(c => isWritein(c) || /^(YES|NO|FOR|AGAINST|IN FAVOR OF)$/i.test(sp(c)));
function classify(raw, choices) {
  let name = sp(raw), primary = null, m;
  if ((m = name.match(/^(.*?)\s*\((DEM|REP|LIB|GRE|CST|UNA)\)$/))) { name = m[1]; primary = PARTY[m[2]]; }
  const U = name.toUpperCase(), base = { primary, sp: /UNEXPIRED/.test(U) || undefined };
  if (isQuestion(choices)) return { ...base, o: 'b', office: 'REFERENDUM', d: name };
  if ((m = U.match(/^NC STATE SENATE DISTRICT (\d+)$/))) return { ...base, o: 'u', office: 'STATE SENATE', d: String(+m[1]) };
  if ((m = U.match(/^NC HOUSE OF REPRESENTATIVES DISTRICT (\d+)$/))) return { ...base, o: 'l', office: 'HOUSE OF REPRESENTATIVES', d: String(+m[1]) };
  if (/^NC (STATE SENATE|HOUSE OF REP)/.test(U)) throw new Error('unrecognised legislative contest ' + name);
  if (EXEC.test(U)) return { ...base, o: 'x', office: U.replace(/^NC /, ''), d: null };
  if ((m = U.match(/^US HOUSE OF REPRESENTATIVES DISTRICT (\d+)$/))) return { ...base, o: 'f', office: 'US HOUSE OF REPRESENTATIVES', d: String(+m[1]) };
  if (/^(US |PRESIDENTIAL PREFERENCE)/.test(U)) return { ...base, o: 'f', office: U, d: null };
  if ((m = U.match(/^((?:NC )?(?:SUPREME COURT (?:CHIEF |ASSOCIATE )?JUSTICE|COURT OF APPEALS JUDGE|SUPERIOR COURT JUDGE|DISTRICT COURT JUDGE)|DISTRICT ATTORNEY)\b\s*(.*)$/)))
    return { ...base, o: 'c', office: m[1], d: m[2] || null };
  m = U.match(/^(.*?)\s*-?\s*\b((?:DISTRICT|DIST|WARD|AREA|ZONE|SEAT)\s+(?:[A-Z]?\d+[A-Z]?|[A-Z]|[IVX]+))$/);
  return m && m[1] ? { ...base, o: 'k', office: m[1], d: m[2] } : { ...base, o: 'k', office: U, d: null };
}

// rows of a State Board abstract PDF (by contest or by county): [{ county, contest, choice, party, nums[] }]
function abstract(f, parties) {
  const out = []; let county = null, contest = null, last = null, start = 0, fresh = false, pending = null;
  const t = execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
  let cols = null;
  for (const l of t.split(/\r?\n/)) {
    if (/^\s*(County\s+)?Contest\s+Choice\s+Party\s+(Total|Votes)/.test(l)) { cols = { ct: l.indexOf('Contest'), ch: l.indexOf('Choice') }; county = null; fresh = true; continue; }
    if (!cols || !l.trim() || /Results\s+by\s+(Contest|County)|Page\s+\d+\s+of\b|^\s*Total\s+Election\s+Early/.test(l) || /^NORTH CAROLINA STATE BOARD OF ELECTIONS$/.test(sp(l))) continue;
    // a parenthesis with lower-case text in the contest column is a remark ("(Recount ongoing as of 12/9)"), not the name
    const c0 = sp(l.slice(0, cols.ct)), c1 = sp(l.slice(cols.ct, cols.ch).replace(/\([^)]*[a-z][^)]*\)/g, '')), rest = l.slice(cols.ch).trim();
    if (c0) county = c0;
    // wrapped contest name: its continuation comes after the first choice row, so rename the rows read so far
    // (right under a page header it is the first line of the next contest's name instead)
    if (c1 && !rest) { if (fresh) { pending = c1; continue; } contest = sp(contest + ' ' + c1); for (let i = start; i < out.length; i++) out[i].contest = contest; continue; }
    if (c1) { contest = pending ? sp(pending + ' ' + c1) : c1; start = out.length; }
    pending = null; fresh = false;
    const m = rest.match(/^(.*?)((?:\s+[\d,]+)*)$/);
    let name = m[1].trim(), party = '';
    const nums = m[2].trim() ? m[2].trim().split(/\s+/).map(num) : [];
    const pm = name.match(/^(.*\S)\s+([A-Z]{3})$/);
    if (pm && parties.has(pm[2])) { name = pm[1]; party = pm[2]; }
    name = sp(name);
    if (!party && !nums.length && last && !c0 && !c1) { last.choice = sp(last.choice + ' ' + name); continue; } // wrapped choice name
    out.push(last = { county, contest, choice: name, party, nums, total: nums.length ? nums[0] : null });
  }
  return out;
}

// rows of one election: [{ county, type, gid, contest, choice, party, vf, votes }]
function pctRows(ds) {
  const url = `${S3}ENRS/${ds}/results_pct_${ds.replace(/_/g, '')}.zip`;
  const rows = csv(text(unzip(get(st, url)).find(f => /\.txt$/i.test(f))), '\t');
  const H = rows[0].map(sp), ix = n => { const i = H.indexOf(n); if (i < 0) throw new Error(`${ds}: no column ${n}`); return i; };
  const cC = ix('County'), cY = ix('Contest Type'), cG = ix('Contest Group ID'), cN = ix('Contest Name'), cH = ix('Choice'), cP = ix('Choice Party'), cV = ix('Vote For'), cT = ix('Total Votes');
  const out = [];
  for (const r of rows.slice(1)) {
    if (r.length <= cT) continue;
    out.push({ county: sp(r[cC]), type: sp(r[cY]), gid: sp(r[cG]), contest: sp(r[cN]), choice: sp(r[cH]), party: sp(r[cP]), vf: num(r[cV]) || 1, votes: num(r[cT]) });
  }
  return { url, rows: out };
}
const erName = s => sp(s).replace(/\s*\(VOTE FOR \d+\)$/, '').replace(/\s+-\s+(DEM|REP|LIB|GRE|CST|UNA)$/, ' ($1)');
// 20261103 was first fetched while the site labeled it UNOFFICIAL; the files under its OFFICIAL label are kept apart
const ER_DIR = { 20261103: '20261103_official' };
const erGet = (ymd, f) => JSON.parse(text(get(st, `${ER}${ymd}/data/${f}`, `enr/${ER_DIR[ymd] || ymd}/${f}`)).replace(/^ï»¿/, '').trim() || '[]'); // an election with no multi-county contest has an empty statewide file
// the results site's own rows (2024-05-14): county contests from results_{cid}.txt, multi-county contests from results_0.txt
function erRows(ymd, counties) {
  const out = [];
  for (const c of counties) {
    for (const r of erGet(ymd, `results_${c.cid}.txt`)) {
      if (String(r.cid) !== String(c.cid)) continue;
      out.push({ county: c.cid === '0' ? null : sp(c.cnm), type: c.cid === '0' ? 'S' : 'C', gid: sp(r.gid), contest: erName(r.cnm), choice: sp(r.bnm), party: sp(r.pty), vf: num(r.vfr) || 1, votes: num(r.vct) });
    }
  }
  return out;
}

const b = builder(st), checks = [], sources = {}, notes = [];
const fmt = n => Number(n).toLocaleString('en-US');
const tally = { pct: 0, abs: 0, er: 0 };
for (const ds of DATES) {
  const ymd = ds.replace(/_/g, ''), y = +ds.slice(0, 4);
  const counties = erGet(ymd, 'county.txt');
  const tle = sp(counties[0].tle);
  const status = /\bUNOFFICIAL\b/.test(tle) ? 'unofficial' : 'official';
  let el = tle.replace(/^(\d\d\/\d\d\/\d{4}) (UN)?OFFICIAL /, '$1 ').replace(/ RESULTS - STATEWIDE$/, '');
  const runoff = /SECOND PRIMARY|2NDPRIMARY/.test(tle);
  const G = ds.slice(5) === '11_08' && y === 2016 || /^(2018_11_06|2020_11_03|2022_11_08|2024_11_05|2026_11_03)$/.test(ds) ? GEN[y] : null;
  const erSrc = { url: `https://er.ncsbe.gov/?election_dt=${ds.slice(5, 7)}/${ds.slice(8)}/${ds.slice(0, 4)}`, label: `${tle} (State Board election results site)` };
  let rows, zsrc;
  if (NO_PCT.has(ds)) { rows = erRows(ymd, counties); zsrc = erSrc; }
  else { const p = pctRows(ds); rows = p.rows; zsrc = { url: p.url, label: `${el} - precinct results file (results_pct)` }; }
  (sources[y] = sources[y] || []).push(zsrc);
  if (!NO_PCT.has(ds)) sources[y].push(erSrc);
  const parties = new Set(rows.map(r => r.party).filter(Boolean));

  // group rows into contests
  const span = new Map();
  for (const r of rows) if (r.type === 'C' && r.county) { const k = r.contest + '|' + r.gid; (span.get(k) || span.set(k, new Set()).get(k)).add(r.county); }
  const keyOf = r => {
    if (r.type !== 'C' || !r.county) return 'S|' + canon(r.contest);
    const s = span.get(r.contest + '|' + r.gid);
    if (s.size > 1 && (+r.gid >= 1000 || /^(TOWN|CITY|VILLAGE) OF /i.test(r.contest))) return 'M|' + r.contest + '|' + r.gid;
    return 'C|' + r.county + '|' + r.contest;
  };
  const con = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    let c = con.get(k);
    if (!c) con.set(k, c = { name: r.contest, type: r.type, gid: r.gid, vf: r.vf, counties: new Set(), ch: new Map() });
    if (r.county && r.type === 'C') c.counties.add(r.county);
    const e = c.ch.get(r.choice) || { party: r.party, votes: 0 }; e.votes += r.votes; if (!e.party && r.party) e.party = r.party; c.ch.set(r.choice, e);
  }

  // the certified abstracts of a general election: data by county, stated totals by contest
  const absSrc = new Map(); // contests whose county figures come from a supplemental canvass
  const absData = new Map(), blank = new Set(), stated = new Map(), absNums = new Map(), supLocal = new Map();
  let csrc = null;
  if (G) {
    el = null;
    const sNames = new Set([...con.values()].filter(c => c.type === 'S').map(c => canon(c.name)));
    for (const [p, name, label] of G.contest) {
      sources[y].unshift({ url: BM + p, label });
      const f = get(st, BM + p, name);
      if (!el) el = (execFileSync('pdftotext', ['-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true }).match(/([A-Z][a-z]+ \d\d, \d{4}) General Election/) || [])[1] + ' General Election';
      const sup = new Map();
      for (const r of abstract(f, parties)) {
        // county contests in a supplemental canvass (recounts): the superseding figure for that contest
        if (r.county) { if (r.total != null) { const k = sp(r.county).toUpperCase() + '|' + canon(r.contest); (supLocal.get(k) || supLocal.set(k, { label, url: BM + p, m: new Map() }).get(k)).m.set(r.choice, { party: r.party, votes: r.total }); } continue; }
        if (!sNames.has(canon(r.contest))) continue;
        const k = canon(r.contest);
        (sup.get(k) || sup.set(k, new Map()).get(k)).set(r.choice, r.total);
        if (r.total != null) (absNums.get(k) || absNums.set(k, new Map()).get(k)).set(r.choice, { party: r.party, nums: r.nums });
      }
      for (const [c, m] of sup) if ([...m.values()].some(v => v != null)) stated.set(c, m); else blank.add(c);
    }
    if (G.county) {
      csrc = { url: BM + G.county[0], label: G.county[2] };
      sources[y].unshift(csrc);
      for (const r of abstract(get(st, BM + G.county[0], G.county[1]), parties)) {
        const k = canon(r.contest);
        if (!sNames.has(k)) continue;
        if (r.total == null) { blank.add(k); continue; }
        const m = absData.get(k) || absData.set(k, new Map()).get(k), e = m.get(r.choice) || { party: r.party, votes: 0 };
        e.votes += r.total; m.set(r.choice, e);
      }
      if (G.supCounty) {
        const src = { url: BM + G.supCounty[0], label: G.supCounty[2] };
        sources[y].unshift(src);
        const m2 = new Map();
        for (const r of abstract(get(st, BM + G.supCounty[0], G.supCounty[1]), parties)) {
          const k = canon(r.contest);
          if (!sNames.has(k) || r.total == null) continue;
          const m = m2.get(k) || m2.set(k, new Map()).get(k), e = m.get(r.choice) || { party: r.party, votes: 0 };
          e.votes += r.total; m.set(r.choice, e);
        }
        for (const [k, m] of m2) { absData.set(k, m); blank.delete(k); absSrc.set(k, src); }
      }
      for (const c of blank) absData.delete(c);
    } else {
      // 2016: the amended canvass by contest is the figure; its vote-method columns are checked against its totals
      csrc = sources[y][0];
      for (const [k, m] of absNums) {
        if (blank.has(k) && !stated.has(k)) continue;
        absData.set(k, new Map([...m].map(([ch, e]) => [ch, { party: e.party, votes: e.nums[0] }])));
        for (const [ch, e] of m) checks.push({ what: `${y} ${k} ${ch}: sum of vote-method columns vs Total Votes (amended canvass)`, ours: e.nums.slice(1).reduce((a, v) => a + v, 0), official: e.nums[0] });
      }
    }
  }

  zsrc.label = `${el} - ${NO_PCT.has(ds) ? 'State Board election results site' : 'precinct results file (results_pct)'}`;
  // statewide results file of the results site: stated totals for multi-county contests, by contest group id
  // (by contest name; a party's primaries share one group id there)
  const erTot = new Map();
  if (!NO_PCT.has(ds)) for (const r of erGet(ymd, 'results_0.txt')) { const k = canon(erName(r.cnm)); (erTot.get(k) || erTot.set(k, new Map()).get(k)).set(sp(r.bnm), num(r.vct)); }

  for (const [k, c] of con) {
    const chs = [...c.ch.keys()];
    const cls = classify(c.name, chs);
    const ck = canon(c.name), jur = c.type === 'C' && c.counties.size ? [...c.counties].sort().join(', ') : undefined;
    const base = { y, el, ...cls, runoff, jur, mag: c.vf };
    if (absData.has(ck)) {
      const m = absData.get(ck);
      for (const [ch, e] of m) b.add({ ...base, name: ch, party: e.party, votes: e.votes, writein: isWritein(ch), src: absSrc.get(ck) || csrc });
      tally.abs++;
      if (G.county) {
        const o = stated.get(ck);
        if (!o) { notes.push({ y, text: `${c.name}: the certified contest abstract prints no figures for this contest; the figures shown are the sum of the counties (county abstract)` }); continue; }
        // the 12-04 supplemental contest report prints District Attorney 21's rows with the party and no name
        for (const [ch, e] of m) if (!o.has(ch) && o.has(e.party)) { o.set(ch, o.get(e.party)); o.delete(e.party); }
        for (const ch of new Set([...m.keys(), ...o.keys()])) checks.push({ what: `${y} ${c.name} ${ch}: sum of counties (county abstract) vs certified contest total`, ours: m.has(ch) ? m.get(ch).votes : null, official: o.has(ch) ? (o.get(ch) ?? 0) : null });
      } else {
        // 2016: candidate figures where the precinct file disagrees with the amended canvass
        for (const [ch, e] of m) {
          const p = c.ch.get(ch);
          if (!p || p.votes !== e.votes) notes.push({ y, text: `${c.name}, ${ch}: the State Board's amended canvass, Results by Contest (2016-12-09) prints ${fmt(e.votes)}; the precinct results file (results_pct_20161108) sums to ${p ? fmt(p.votes) : 'no figure'}. The figure shown is the amended canvass's.` });
        }
      }
      continue;
    }
    const loc = c.type === 'C' && c.counties.size === 1 && supLocal.get([...c.counties][0] + '|' + ck);
    if (loc) {
      // a county contest recounted in a supplemental canvass: its figures supersede the precinct file's
      const src = { url: loc.url, label: loc.label };
      for (const [ch, e] of loc.m) b.add({ ...base, name: ch, party: e.party || (c.ch.get(ch) || {}).party, votes: e.votes, writein: isWritein(ch), src });
      tally.abs++;
      for (const ch of new Set([...c.ch.keys(), ...loc.m.keys()])) {
        const p = c.ch.get(ch), s = loc.m.get(ch);
        if (!p || !s || p.votes !== s.votes) notes.push({ y, text: `${jur}, ${c.name}, ${ch}: the ${loc.label} prints ${s ? fmt(s.votes) : 'no figure'}; the precinct results file sums to ${p ? fmt(p.votes) : 'no figure'}. The figure shown is the supplemental canvass's.` });
      }
      continue;
    }
    const isUnoff = status === 'unofficial';
    for (const [ch, e] of c.ch) b.add({ ...base, status: isUnoff ? 'unofficial' : 'official', name: ch, party: e.party, votes: e.votes, writein: isWritein(ch), src: zsrc });
    NO_PCT.has(ds) ? tally.er++ : tally.pct++;
    if (G && c.type === 'S') {
      const o = stated.get(ck);
      if (!o) notes.push({ y, text: `${c.name}: the certified ${G.county ? 'contest abstract' : 'amended canvass'} prints no figures for this contest; the figures shown are the sum of the precincts (results file)` });
      else for (const ch of new Set([...c.ch.keys(), ...o.keys()])) checks.push({ what: `${y} ${c.name} ${ch}: sum of precincts (results file) vs certified contest total`, ours: c.ch.has(ch) ? c.ch.get(ch).votes : null, official: o.has(ch) ? (o.get(ch) ?? 0) : null });
    }
    const o = erTot.get(ck);
    if (o && (c.type === 'S' || k.startsWith('M|'))) for (const ch of new Set([...c.ch.keys(), ...o.keys()]))
      checks.push({ what: `${y} ${el} ${c.name} ${ch}: sum of precincts (results file) vs results site statewide total`, ours: c.ch.has(ch) ? c.ch.get(ch).votes : null, official: o.has(ch) ? o.get(ch) : null });
  }
  console.error(`  ${ds} ${el}${status === 'unofficial' ? ' (unofficial)' : ''}: ${con.size} contests`);
}
console.error(`  ${tally.abs} from certified abstracts, ${tally.pct} from precinct files, ${tally.er} from the results site`);

write(st, { authority: 'North Carolina State Board of Elections', sources, contests: b.contests(), checks, notes });
