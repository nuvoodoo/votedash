'use strict';
// Utah: Lieutenant Governor's Office of Elections, State Board of Canvassers statewide canvasses
// (vote.utah.gov/historical-election-results/).
// Spreadsheet canvasses (2016-2020 generals and primaries, 2017 CD3 special, 2020 presidential primary): row 1 names the
// contests (one per group of columns), in primaries the row above the candidates names the party, then one row per county,
// then the per-candidate TOTAL and the per-contest "Contest Sum". Every contest of every result sheet is imported
// (federal, statewide executive incl. the Lt. Governor half of the joint ticket, State Board of Education, legislature,
// judicial retention incl. justice courts, constitutional amendments and ballot propositions), built by summing the county
// rows and checked against both stated totals. Named write-in candidates ship as candidates.
// Not contests, so not imported: the "Straight Ticket" party tallies, turnout and rejected-ballot sheets.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, xlsx, csv, num, builder, write } = require('../lib');
const ST = 'UT';
const b = builder(ST), checks = [], sources = {}, notes = [];
const U = 'https://vote.utah.gov/wp-content/uploads/';
const clean = s => String(s).replace(/\s+/g, ' ').trim();
const src_ = (y, label, url) => { const s = { label, url }; (sources[y] = sources[y] || []).push(s); return s; };

const EXEC = { 'GOVERNOR & LIEUTENANT GOVERNOR': 'GOVERNOR', 'UTAH GOVERNOR & LIEUTENANT GOVERNOR': 'GOVERNOR', 'GOVERNOR, LIEUTENANT GOVERNOR': 'GOVERNOR', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE AUDITOR': 'STATE AUDITOR', 'STATE TREASURER': 'STATE TREASURER' };

// a contest title (row 1) -> contest keys; raw keeps the 2020 judicial titles' wide gap between judge and court
function contestOf(raw, y) {
  // a contest continued from the previous page: "U.S. SENATE CONT'D"
  const cm = clean(raw).match(/^(.*?)\s+CONT'?D$/i);
  if (cm) return { ...contestOf(cm[1], y), cont: true };
  const t = clean(raw); let m;
  if (/^(U\.S\. President (?:&|and) Vice President|United States President - (Democratic|Republican) Party|U\.S\. President)( - Write-in Candidates)?$/i.test(t)) return { o: 'f', office: 'PRESIDENT', ticket: true, wiBlock: /Write-in/i.test(t) };
  if (/^U\.S\. Senate$/i.test(t)) return { o: 'f', office: 'U.S. SENATE' };
  if ((m = t.match(/^U\.S\.? House\s*-?\s*(?:District )?(\d+)$/i))) return { o: 'f', office: 'U.S. HOUSE', d: m[1] };
  if (EXEC[t.toUpperCase()]) return { o: 'x', office: EXEC[t.toUpperCase()], ticket: /LIEUTENANT/i.test(t) };
  if ((m = t.match(/^(?:Utah )?(?:State Board of Education|State School Board)\s*-?\s*District #?\s*(\d+)$/i))) return { o: 'x', office: 'STATE BOARD OF EDUCATION', d: m[1] };
  if ((m = t.match(/^Utah (Senate|House|House of Representatives)\s*-?\s*District\s*-?\s*#?(\d+)\s*(\((.*)\))?$/i))) {
    const sp = !!m[3] && /2 year term/i.test(m[4]); if (m[3] && !sp) throw new Error('unknown qualifier ' + t);
    return { o: /senate/i.test(m[1]) ? 'u' : 'l', office: /senate/i.test(m[1]) ? 'UTAH SENATE' : 'UTAH HOUSE', d: m[2], sp };
  }
  if ((m = t.match(/^Constitutional Amendment ([A-Z])$/i))) return { o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: m[1] };
  if ((m = t.match(/^Proposition #(\d+)$/i))) return { o: 'b', office: 'PROPOSITION', d: m[1] };
  if ((m = t.match(/^Nonbinding Opinion Question #(\d+)$/i))) return { o: 'b', office: 'NONBINDING OPINION QUESTION', d: m[1] };
  // judicial retention: the judge is the district (d), the court as printed is the office
  let judge, court;
  // transcribed scans: "JUDGE | COURT" (the scan prints the court above the judge)
  if ((m = t.match(/^(.+?) \| (.+)$/))) [judge, court] = [m[1], m[2]];
  // 2026 on: "JUDGE NAME IN CAPITALS Court as printed"
  if ((m = t.match(/^([A-Z0-9 .,'"()\-]+?)\s+([A-Z0-9][a-z].*)$/)) && /[A-Z]{2}/.test(m[1])) [judge, court] = [m[1], m[2]];
  else if (y === 2020) [judge, court] = String(raw).trim().split(/\s{3,}/);
  else if ((m = t.match(/^(.*?),?\s+((?:\d+(?:st|nd|rd|th) District|Justice of|Judge of)\b.*)$/))) [judge, court] = [m[1], m[2]];
  if (judge && court) return { o: 'c', office: clean(court), d: clean(judge).replace(/\s*-$/, '') };
  throw new Error(`${y}: unknown contest ${t}`);
}

const PARTY_SUFFIX = /^(.*?)\s+(Democratic|Democrat|Republican|Libertarian|Unaffiliated|Independent American|Constitution|Forward|Green|United Utah|Write-?In)$/i;
const COUNTIES = ['Beaver', 'Box Elder', 'Cache', 'Carbon', 'Daggett', 'Davis', 'Duchesne', 'Emery', 'Garfield', 'Grand', 'Iron', 'Juab', 'Kane', 'Millard', 'Morgan', 'Piute', 'Rich', 'Salt Lake', 'San Juan', 'Sanpete', 'Sevier', 'Summit', 'Tooele', 'Uintah', 'Utah', 'Wasatch', 'Washington', 'Wayne', 'Weber'];
const PRIMARY = p => /non-?partisan/i.test(p) ? 'nonpartisan' : clean(p);

// one canvass sheet laid out as contest column groups over county rows
function sheetGrid(rows, { y, el, isPrimary, fixedPrimary = null, status = 'official', sp: spAll = false, src, sheet }) {
  const col0 = rows.map(r => clean(r[0]).replace(/ County$/, ''));
  // the county rows start at Beaver (all 29 counties), or under the "County" header in a district-only table (2017 CD3)
  const iFirst = col0.findIndex(v => COUNTIES.includes(v)), iCand = iFirst - 1;
  const iTot = col0.findIndex(v => /^(TOTAL|Total Votes Cast Per (?:Candidate|Retention Option))$/i.test(v));
  const iSum = col0.findIndex(v => /^(Contest Sum|Conest Sum|Total Votes Cast in Contest|Total Votes in Race)$/i.test(v));
  if (iFirst < 1 || iTot < 0 || iSum < 0) throw new Error(`${y} ${el} ${sheet}: layout`);
  const countyRows = rows.slice(iFirst, iTot);
  if (!/^p\. /.test(sheet) && countyRows.length !== 29) throw new Error(`${y} ${sheet}: ${countyRows.length} county rows`);
  const hdr = rows[0], cands = rows[iCand], parties = isPrimary ? rows[iCand - 1] : null;
  const starts = hdr.map((v, i) => i > 0 && clean(v) ? i : -1).filter(i => i > 0);
  starts.forEach((s, si) => {
    const k = contestOf(hdr[s], y), end = si + 1 < starts.length ? starts[si + 1] : Math.max(hdr.length, cands.length);
    const primary = fixedPrimary || (isPrimary ? PRIMARY(parties[s]) : null);
    if (isPrimary && !primary) throw new Error(`${y} ${sheet} ${hdr[s]}: no party`);
    const base = { y, el, status, o: k.o, office: k.office, d: k.d || null, sp: !!k.sp || spAll, primary, src };
    const label = `${el}${primary ? ' ' + primary : ''}: ${k.office}${k.d ? ' ' + k.d : ''}${k.sp ? ' (2 year term)' : ''}${k.wiBlock ? ' write-in candidates' : ''}`;
    let tsum = 0;
    for (let c = s; c < end; c++) {
      const h = clean(cands[c]); if (!h) continue;
      // a per-county TOTAL column (2023 CD2): not a candidate; checked against the county's candidate votes
      if (/^TOTAL$/i.test(h)) { for (const r of countyRows) { let t = 0; for (let i = s; i < c; i++) t += num(clean(r[i]) || 0); checks.push({ what: `${label}: ${clean(r[0])} total`, ours: t, official: num(r[c]) }); } continue; }
      // "Name (PARTY)", "NAME Party" (2026 general) or the name alone (primaries: the party of the primary)
      const ps = h.match(PARTY_SUFFIX), pm = h.match(/^(.*?)\s*\(([^)]*)\)$/) || (ps && ps[1] === ps[1].toUpperCase() ? ps : null);
      let name = pm ? pm[1] : h, party = pm ? pm[2] : (primary && primary !== 'nonpartisan' ? primary : '');
      // 2024 general: "INVALID WRITE IN" votes are printed but left out of the contest's Total Votes Cast in Contest
      const invalid = /^INVALID WRITE[- ]?INS?$/i.test(h), unq = /^UNQUALIFIED WRITE[- ]?INS?$/i.test(h);
      if (k.wiBlock && !party) party = 'Write-in';
      if (/write-?in/i.test(party)) party = 'Write-in';
      // joint tickets printed "Governor, Lt. Governor" / "President, Vice President": the contest takes the first name;
      // the Lt. Governor contest gets the ticket's figures with the running mate's name (the ticket as printed when the
      // canvass names no running mate)
      const [top, mate] = k.ticket ? name.split(',').map(clean) : [clean(name)];
      let sum = 0;
      for (const r of countyRows) {
        const v = clean(r[c]); if (v === '') continue;
        b.add({ ...base, name: top, party, votes: v, writein: invalid || unq });
        if (k.ticket && k.o === 'x') b.add({ ...base, office: 'LIEUTENANT GOVERNOR', name: mate || top, party, votes: v, writein: invalid });
        sum += num(v);
      }
      checks.push({ what: `${label}: ${clean(name)}`, ours: sum, official: num(rows[iTot][c]) });
      if (!invalid) tsum += sum;
    }
    // 2016: the President sheet lists write-in tickets in a second block with no Contest Sum of its own; the main
    // block's Contest Sum covers both, so the write-in block's votes are carried into that one contest-sum check
    // a continued contest (2022 "CONT'D" pages) prints the whole contest's total again: one check for the contest
    if (k.wiBlock || k.cont) {
      const main = checks.find(x => x.what === label.replace(/ write-in candidates$/, '') + ': contest sum');
      if (!main || (k.wiBlock ? clean(rows[iSum][s]) !== '' : num(rows[iSum][s]) !== main.official)) throw new Error('continued contest layout ' + label);
      main.ours += tsum;
    }
    else checks.push({ what: `${label}: contest sum`, ours: tsum, official: num(rows[iSum][s]) });
  });
}

// ---- spreadsheet canvasses
const BOOKS = [
  { y: 2016, el: '2016 General Election', url: U + '2023/09/2016-General-Election-Statewide-Canvass.xlsx', label: 'Utah State Board of Canvassers, 2016 General Election statewide canvass' },
  { y: 2016, el: '2016 Primary Election', isPrimary: true, url: U + '2023/09/2016-Primary-Election-State-Canvass-2-1.xlsx', label: 'Utah State Board of Canvassers, 2016 Primary Election state canvass' },
  { y: 2018, el: '2018 General Election', url: U + '2023/09/2018-General-Election-Canvass-1.xlsx', label: 'Utah State Board of Canvassers, 2018 General Election statewide canvass' },
  { y: 2018, el: '2018 Primary Election', isPrimary: true, url: U + '2023/09/2018-Primary-Election-State-Canvass-1.xlsx', label: 'Utah State Board of Canvassers, 2018 Primary Election state canvass' },
  { y: 2020, el: '2020 General Election', url: U + '2021/02/2020-General-Election-Statewide-Canvass.xlsx', label: 'Utah State Board of Canvassers, 2020 General Election statewide canvass' },
  { y: 2020, el: '2020 Primary Election', isPrimary: true, url: U + '2021/02/2020-Primary-Election-State-Canvass.xlsx', label: 'Utah State Board of Canvassers, June 30, 2020 Primary Election canvass' },
];
const SKIP = /^(Cover|TOC|Front Page|Straight Ticket|Voter Turnout|Historical Voter Turnout|Total Ballots Cast)$/;
for (const bk of BOOKS) {
  const src = src_(bk.y, bk.label, bk.url);
  for (const [sheet, rows] of Object.entries(xlsx(get(ST, bk.url)))) {
    if (SKIP.test(sheet.trim())) continue;
    sheetGrid(rows, { ...bk, src, sheet });
  }
}

// 2020 presidential primary (March 3, 2020): one sheet per party; "Total Valid Ballots Cast" per county is the stated total
{
  const url = U + '2021/02/2020-Presidential-Primary-Election-State-Canvass.xlsx', y = 2020, el = '2020 Presidential Primary Election';
  const src = src_(y, 'Utah State Board of Canvassers, 2020 Presidential Primary Election state canvass', url);
  for (const [sheet, rows] of Object.entries(xlsx(get(ST, url)))) {
    const col0 = rows.map(r => clean(r[0])), iH = col0.indexOf('County'), iTot = col0.indexOf('Total');
    if (iH < 0 || iTot - iH - 1 !== 29 || clean(rows[iH][1]) !== 'Total Valid Ballots Cast') throw new Error('2020 PP layout ' + sheet);
    const title = clean(rows[0].find(v => clean(v))), pm = title.match(/^United States President - (Democratic|Republican) Party$/);
    if (!pm) throw new Error('2020 PP title ' + title);
    const primary = pm[1], label = `${el} ${primary}: PRESIDENT`;
    let all = 0, valid = 0;
    for (let c = 2; c < rows[iH].length; c++) {
      const name = clean(rows[iH][c]); if (!name) continue;
      let sum = 0;
      for (const r of rows.slice(iH + 1, iTot)) { const v = clean(r[c]); if (v === '') continue; b.add({ y, el, o: 'f', office: 'PRESIDENT', primary, name, party: primary, votes: v, src }); sum += num(v); }
      checks.push({ what: `${label}: ${name}`, ours: sum, official: num(rows[iTot][c]) });
      all += sum;
    }
    for (const r of rows.slice(iH + 1, iTot)) valid += num(r[1]);
    checks.push({ what: `${label}: total valid ballots cast`, ours: all, official: num(rows[iTot][1]) });
    checks.push({ what: `${label}: county valid ballots add to the total`, ours: valid, official: num(rows[iTot][1]) });
  }
}

// 2017 Third Congressional District special general election (November 7, 2017)
{
  const url = U + '2023/09/2017-General-Election-Statewide-Canvass.xlsx', y = 2017, el = '2017 Third Congressional District Special Election';
  const src = src_(y, 'Utah State Board of Canvassers, 2017 Third Congressional District Special Election canvass', url);
  const rows = xlsx(get(ST, url)).Votes, col0 = rows.map(r => clean(r[0]));
  const iH = col0.indexOf('County'), iTot = col0.indexOf('Votes'), iAll = col0.indexOf('Total Votes Cast');
  if (clean(rows[0][0]) !== el || iH < 0 || iTot < 0 || iAll < 0) throw new Error('2017 layout');
  let all = 0;
  for (let c = 1; c < rows[iH].length; c++) {
    const h = clean(rows[iH][c]); if (!h) continue;
    const [, name, party] = h.match(/^(.*?)\s*\(([^)]*)\)$/);
    let sum = 0;
    for (const r of rows.slice(iH + 1, iTot)) { const v = clean(r[c]); if (v === '') continue; b.add({ y, el, o: 'f', office: 'U.S. HOUSE', d: '3', sp: true, name, party: /write-?in/i.test(party) ? 'Write-in' : party, votes: v, src }); sum += num(v); }
    checks.push({ what: `${el}: ${name}`, ours: sum, official: num(rows[iTot][c]) });
    all += sum;
  }
  checks.push({ what: `${el}: total votes cast`, ours: all, official: num(rows[iAll][1]) });
}

// ---- PDF canvasses (printed from the same spreadsheets: a title row, in primaries a party row, the candidates, the 29
// county rows, "Total Votes Cast Per Candidate", "% of Votes", "Total Votes Cast in Contest"). Text-layer pages are read
// from their ruled tables (UT_tables.py, cached in RAW/UT/tables/); scanned pages were read from the page images and
// transcribed cell for cell, as printed, into RAW/UT/transcribed/<pdf name>-pNN.csv (one table after another, separated by
// a blank line).
const TDIR = path.join(RAW, ST, 'transcribed');
function pdfTables(file) {
  const j = path.join(RAW, ST, 'tables', file.replace(/\.pdf$/i, '.json'));
  if (!fs.existsSync(j)) { fs.mkdirSync(path.dirname(j), { recursive: true }); execFileSync('python', ['-I', path.join(__dirname, 'UT_tables.py'), path.join(RAW, ST, file), j], { windowsHide: true }); }
  const scans = fs.existsSync(TDIR) ? fs.readdirSync(TDIR).filter(f => f.startsWith(file.replace(/\.pdf$/i, '') + '-p') && f.endsWith('.csv')).sort() : [];
  const fromScans = scans.flatMap(f => {
    const page = +f.match(/-p(\d+)\.csv$/)[1], blocks = []; let cur = [];
    for (const r of csv(fs.readFileSync(path.join(TDIR, f), 'utf8'))) { if (r.every(v => !String(v).trim())) { if (cur.length) blocks.push(cur); cur = []; } else cur.push(r); }
    if (cur.length) blocks.push(cur);
    return blocks.map(rows => ({ page, rows, scan: true }));
  });
  return { tables: JSON.parse(fs.readFileSync(j, 'utf8')).concat(fromScans), scanned: scans.length };
}
const PDFS = [
  { y: 2017, el: '2017 Third Congressional District Special Primary Election', file: '2017-Primary-Election-Canvass-1.pdf', url: U + '2023/09/2017-Primary-Election-Canvass-1.pdf', isPrimary: true, sp: true, label: 'Utah State Board of Canvassers, 2017 Third Congressional District special primary election canvass' },
  { y: 2022, el: '2022 Primary Election', file: '2022-Signed-Primary-Election-Statewide-Canvass.pdf', url: U + '2022/07/2022-Signed-Primary-Election-Statewide-Canvass.pdf', isPrimary: true, label: 'Utah State Board of Canvassers, 2022 Primary Election statewide canvass (signed)' },
  { y: 2022, el: '2022 General Election', file: 'Signed-2022-General-Election-State-Canvass-Certification.pdf', url: U + '2022/12/Signed-2022-General-Election-State-Canvass-Certification.pdf', label: 'Utah State Board of Canvassers, 2022 General Election state canvass certification (signed)' },
  { y: 2023, el: '2023 Second Congressional District Special General Election', file: 'Signed-Certification-of-2023-CD2-Election.pdf', sp: true, url: U + '2023/12/Signed-Certification-of-2023-CD2-Election.pdf', label: 'Utah State Board of Canvassers, certification of the 2023 Second Congressional District special election (signed)' },
  { y: 2024, el: '2024 Presidential Primary Election', file: '2024-Presidential-Primary-Election-State-Canvass-Signed.pdf', url: U + '2024/03/2024-Presidential-Primary-Election-State-Canvass-Signed.pdf', fixedPrimary: 'Democratic' /* certification page: "the Statewide Democratic Presidential Primary Election held on March 5, 2024" */, label: 'Utah State Board of Canvassers, March 5, 2024 Presidential Primary Election canvass (signed)' },
  { y: 2024, el: '2024 Primary Election', file: '2024-Primary-Election-State-Canvass-Final-Signed.pdf', url: U + '2024/07/2024-Primary-Election-State-Canvass-Final-Signed.pdf', isPrimary: true, label: 'Utah State Board of Canvassers, June 25, 2024 Primary Election statewide canvass (final, signed)' },
  { y: 2024, el: '2024 General Election', file: '2024-General-Election-Statewide-Canvass-2.pdf', url: U + '2025/02/2024-General-Election-Statewide-Canvass-2.pdf', label: 'Utah State Board of Canvassers, 2024 General Election statewide canvass' },
  { y: 2026, el: '2026 Primary Election', file: '2026-Primary-Election-Results-Certification.pdf', url: U + '2026/11/2026-Primary-Election-Results-Certification.pdf', isPrimary: true, label: 'Utah State Board of Canvassers, June 23, 2026 Primary Election results certification' },
  { y: 2026, el: '2026 General Election', file: '2026-General-Election-State-Canvass-Certification.pdf', url: U + '2026/11/2026-General-Election-State-Canvass-Certification.pdf', label: 'Utah State Board of Canvassers, November 3, 2026 General Election state canvass certification' },
];
for (const p of PDFS) {
  get(ST, p.url, p.file);
  const src = src_(p.y, p.label, p.url), { tables, scanned } = pdfTables(p.file);
  if (scanned) notes.push({ y: p.y, text: `Read from the scanned ${p.label.replace(/^Utah State Board of Canvassers, /, '')} (${scanned} page${scanned > 1 ? 's' : ''}).` });
  for (const t of tables) {
    if (!t.rows.some(r => COUNTIES.includes(clean(r[0]).replace(/ County$/, '')))) continue;
    if (/Registered|Ballots Cast/i.test(t.rows.slice(0, 3).flat().join(' '))) continue; // turnout tables carry no contest
    sheetGrid(t.rows, { ...p, src, sheet: `p. ${t.page}${t.scan ? ' (scan)' : ''}` });
  }
}
// where the canvass's own figures disagree with each other (left failing as published discrepancies)
notes.push(
  { y: 2022, text: 'General Election: Constitutional Amendment A and judicial retention were certified by a State Board of Canvassers addendum on November 30, 2022.' },
  { y: 2024, text: 'General Election, Utah Senate District 4: the canvass prints a Total Votes Cast in Contest of 62,829, while its one candidate, Calvin Ray Musselman, has 38,687 (9,099 in Davis County and 29,588 in Weber County); 62,829 is 38,687 plus the 24,142 printed for Todd Weiler in District 8.' },
  { y: 2016, text: 'Primary Election, State Board of Education District 4 (nonpartisan): the canvass prints a Contest Sum of 15,730, while its five candidate totals add to 20,780 (Brent J. Strate 3,024, Brad Asay 2,834, Jennifer Graviet 7,049, Dave Thomas 5,536, Elizabeth Carlin 2,337).' },
  { y: 2018, text: 'Utah House District 12: the canvass prints a Contest Sum of 3,759, while its candidate totals are Mike Schultz 8,790 and Rick Edwin Jones 3,759 (12,549 together).' },
  { y: 2020, text: 'U.S. House District 4: the canvass prints a Contest Sum of 376,701, which leaves out the 29 votes it lists for write-in candidate Jonathan L. Peterson (candidate totals add to 376,730).' },
  { y: 2020, text: 'Utah House District 40: the canvass prints a Contest Sum of 19,102, which leaves out the 7 votes it lists for write-in candidate David A Else (candidate totals add to 19,109).' },
);

// every other contest the state's results site publishes for 2023-2026 (county offices, school boards, single-county
// legislative districts, municipal races, local questions)
require('./UT_api')({ b, checks, sources, notes, contests: b.contests() });

write(ST, { authority: 'Utah Lieutenant Governor, Office of Elections (State Board of Canvassers)', sources, contests: b.contests(), checks, notes });
