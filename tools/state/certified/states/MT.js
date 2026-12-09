'use strict';
// Montana: Secretary of State, Elections and Voter Services (https://sosmt.gov/elections/results/). Every contest in the
// Secretary of State's precinct-by-precinct results files ships: federal, statewide executive (Lt. Governor from the joint
// ticket where the file names the running mate), Public Service Commission, judicial (Supreme Court, District Court,
// justice of the peace and city judges, retention questions), legislature, county and municipal offices and ballot
// questions (statewide and local), for the 2016-2026 general and primary elections and the 2017 special election.
// Precinct rows are summed to contest totals. Local contests (county offices, municipal offices, local ballot questions,
// justices of the peace and city judges) are reported per county as the precinct file lists them (jur = the county).
// Checks, candidate by candidate, against the Secretary of State's canvass PDFs: "LEGISLATIVE GENERAL/PRIMARY ELECTION
// CANVASS" (district rows with a Total per candidate) and "STATEWIDE GENERAL/PRIMARY/SPECIAL ELECTION CANVASS" (county rows
// and a Total row per contest; it covers the federal, statewide, Public Service Commission, Supreme Court, District Court
// and statewide ballot contests). County and municipal contests have no Secretary of State canvass and ship without a check.
// Recount figures supersede the original count: races the precinct file marks "- RECOUNT" replace the original race in the
// counties they cover (2016 SD 26, 2018 HD 22, HD 51 and District Court Judge District 13 Dept 8, 2016/2022/2024 primary
// recounts); 2024 HD 57 from the recount report, which is not in the precinct file.
// Not published by the Secretary of State and so not here: odd-year municipal elections (run by the counties) other than
// the 2017 special election. Seat counts for multi-seat local offices are not in the precinct files and are not set.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, xlsx, text, csv, builder, write, num, partyOf } = require('../lib');
const st = 'MT';

// sosmt.gov answers bare clients with a 403 / Cloudflare challenge; a normal browser request (language + referer) is served.
// The Secretary of State's "wpfd" viewer links (admin-ajax.php ... preview=1) are HTML pages whose iframe is the PDF under
// wp-content/uploads/wpfd/preview_files/; those PDFs are fetched directly.
function fetchMT(url, name) {
  const f = path.join(RAW, st, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', '-H', 'Accept-Language: en-US,en;q=0.9', '-H', 'Referer: https://sosmt.gov/elections/results/', '-o', f, url], { windowsHide: true });
  return f;
}

const U = 'https://sosmt.gov/';
// [path, raw file name, label]
const ELECTIONS = [
  { y: 2016, el: '2016 General Election', pct: ['Portals/142/Elections/archives/2010s/2016/2016-General-Results-by-Precinct.xlsx', '2016-General-Results-by-Precinct.xlsx', '2016 General Election - Results by Precinct'],
    leg: ['wp-content/uploads/attachments/2016LegStatewideCanvass.pdf', '2016LegStatewideCanvass.pdf', '2016 Legislative General Election Canvass'],
    recount: ['wp-content/uploads/attachments/2016SD26RecountCanvass.pdf', '2016SD26RecountCanvass.pdf', '2016 Legislative General Election Recount Canvass (SD 26)'],
    sw: ['wp-content/uploads/attachments/2016GeneralStatewideCanvass.pdf', '2016GeneralStatewideCanvass.pdf', '2016 Statewide General Election Canvass'] },
  { y: 2016, el: '2016 Primary Election', primary: true, pct: ['Portals/142/Elections/archives/2010s/2016/2016PrimaryresultsbyPrecinct.xlsx', '2016PrimaryresultsbyPrecinct.xlsx', '2016 Primary Election - Results by Precinct'],
    legp: ['wp-content/uploads/attachments/2016PrimaryLegStCanvass.pdf', '2016PrimaryLegStCanvass.pdf', '2016 Legislative Primary Election Canvass'],
    sw: ['wp-content/uploads/attachments/2016PrimaryStateCanvass.pdf', '2016PrimaryStateCanvass.pdf', '2016 Statewide Primary Election Canvass'] },
  { y: 2017, el: '2017 Special Election', pct: ['Portals/142/Elections/archives/2010s/2017/2017-Special-Statewide-Results-by-Precinct.xlsx', '2017-Special-Statewide-Results-by-Precinct.xlsx', '2017 Special Election - Results by Precinct'],
    sw: ['wp-content/uploads/attachments/2017-Special-Official-Statewide-Canvass.pdf', '2017-Special-Official-Statewide-Canvass.pdf', '2017 Statewide Special Election Canvass'] },
  { y: 2018, el: '2018 General Election', pct: ['wp-content/uploads/2018-GeneralPrecinct-by-Precinct_Votes.xlsx', '2018-GeneralPrecinct-by-Precinct_Votes.xlsx', '2018 General Election - Precinct by Precinct Results'],
    leg: ['wp-content/uploads/wpfd/preview_files/2018-General-Report-State-Canvass-Legislative(75a796c1a072d731e2210427610a52e8).pdf', '2018-leg-canvass.pdf', '2018 Legislative General Election Canvass'],
    recount: ['Portals/142/Elections/Documents/2018-ReportStateCanvassLegislativeRecount.pdf', '2018-ReportStateCanvassLegislativeRecount.pdf', '2018 Legislative General Election Recount Canvass (HD 22, HD 51)'],
    swrecount: ['Portals/142/Elections/Documents/2018-ReportStateRecountCanvass.pdf', '2018-ReportStateRecountCanvass.pdf', '2018 General Election - Statewide Recount Canvass (District Court Judge District 13 Dept 8)'],
    sw: ['wp-content/uploads/wpfd/preview_files/2018-General-Report-State-Canvass(5d9c1505039e949cee6f2fdf85a33a3d).pdf', '2018-sw-canvass.pdf', '2018 Statewide General Election Canvass'] },
  { y: 2018, el: '2018 Primary Election', primary: true, pct: ['docs/32/results/57542/2018-primary-precinct-by-precinct-votes', '2018-primary-precinct.xlsx', '2018 Primary Election - Precinct by Precinct Results'],
    legp: ['wp-content/uploads/2018-Primary-Official-Legislative-Canvass.pdf', '2018-Primary-Official-Legislative-Canvass.pdf', '2018 Legislative Primary Election Canvass'],
    sw: ['wp-content/uploads/2018-Primary-Official-Statewide-Canvass.pdf', '2018-Primary-Official-Statewide-Canvass.pdf', '2018 Statewide Primary Election Canvass'] },
  { y: 2020, el: '2020 General Election', pct: ['wp-content/uploads/2020_General_Precinct-by-Precinct.xlsx', '2020_General_Precinct-by-Precinct.xlsx', '2020 General Election - Precinct by Precinct Results'],
    leg: ['wp-content/uploads/State_Canvass_Legislative.pdf', '2020-leg-canvass.pdf', '2020 Legislative General Election Canvass'],
    sw: ['wp-content/uploads/State_Canvass_Report.pdf', '2020-sw-canvass.pdf', '2020 Statewide General Election Canvass'] },
  { y: 2020, el: '2020 Primary Election', primary: true, pct: ['wp-content/uploads/2020_Primary_PrecinctByPrecinct.xlsx', '2020_Primary_PrecinctByPrecinct.xlsx', '2020 Primary Election - Precinct by Precinct Results'],
    legp: ['wp-content/uploads/2020PrimaryReportStateCanvassLegislative.pdf', '2020PrimaryReportStateCanvassLegislative.pdf', '2020 Legislative Primary Election Canvass'],
    sw: ['wp-content/uploads/2020PrimaryReportStateCanvass.pdf', '2020PrimaryReportStateCanvass.pdf', '2020 Statewide Primary Election Canvass'] },
  { y: 2022, el: '2022 General Election', pct: ['docs/32/results/66993/2022_general_precinct_by_precinct', '2022-precinct.xlsx', '2022 General Election - Precinct by Precinct Results'],
    leg: ['wp-content/uploads/wpfd/preview_files/2022General-StateCanvassReport-Legislative(c946bc13dbb524aa32e2fc4900143e80).pdf', '2022-leg-canvass.pdf', '2022 Legislative General Election Canvass'],
    sw: ['wp-content/uploads/wpfd/preview_files/2022General-StateCanvassReport(b0cbc684c02ef796806b6300e19d76c3).pdf', '2022-sw-canvass.pdf', '2022 Statewide General Election Canvass'] },
  { y: 2022, el: '2022 Primary Election', primary: true, pct: ['docs/32/results/63309/2022-primary-precinct-by-precinct', '2022-primary-precinct.xlsx', '2022 Primary Election - Precinct by Precinct Results'],
    legp: ['wp-content/uploads/wpfd/preview_files/2022-Primary-Report-State-Canvass-Legislative(d2be906b228070b73c2193c6b810a1cb).pdf', '2022-primary-leg-canvass.pdf', '2022 Legislative Primary Election Canvass'],
    sw: ['wp-content/uploads/wpfd/preview_files/2022-Primary-Report-State-Canvass(f2da40062400e15827b78be2997ca997).pdf', '2022-primary-sw-canvass.pdf', '2022 Statewide Primary Election Canvass'] },
  { y: 2024, el: '2024 General Election', pct: ['docs/32/results/66992/2024_general_precinct_by_precinct', '2024-precinct.xlsx', '2024 General Election - Precinct by Precinct Results'],
    leg: ['docs/31/post-election/66773/2024-general-election-report-state-canvass-legislative', '2024-leg-canvass.pdf', '2024 Legislative General Election Canvass'],
    hd57: ['docs/31/post-election/66820/2024-general-election-legislative-hd-57-recount-report', '2024-hd57-recount.pdf', '2024 General Election - State Canvass - Recount, House District 57'],
    sw: ['docs/31/post-election/66775/2024-general-election-report-state-canvass', '2024-sw-canvass.pdf', '2024 Statewide General Election Canvass'] },
  { y: 2024, el: '2024 Primary Election', primary: true, pct: ['docs/32/results/64925/2024-primary-precinct-by-precinct', '2024-primary-precinct.xlsx', '2024 Primary Election - Precinct by Precinct Results'],
    legp: ['wp-content/uploads/wpfd/preview_files/2024-Primary-Legislative-Canvass(fce99b7f5ef11005a76b5019b27df0f4).pdf', '2024-primary-leg-canvass.pdf', '2024 Legislative Primary Election Canvass'],
    sw: ['wp-content/uploads/wpfd/preview_files/2024-Primary-State-Canvass(b50cfaddb2a87cff54f3cb6a4df8a621).pdf', '2024-primary-sw-canvass.pdf', '2024 Statewide Primary Election Canvass'] },
  { y: 2026, el: '2026 General Election', pct: ['docs/31/post-election/78070/2026-general-election-precinct-by-precinct-report', '2026-precinct.txt', '2026 General Election - Precinct by Precinct Report'],
    leg: ['wp-content/uploads/wpfd/preview_files/2026-General-Election-Report-State-Canvass-Legislative(6d13c2f44f841673e9097c2137cf6def).pdf', '2026-leg-canvass.pdf', '2026 Legislative General Election Canvass'],
    sw: ['wp-content/uploads/wpfd/preview_files/2026-General-Election-State-Canvass(da3adaf606ca4192b8d335998841e8e5).pdf', '2026-sw-canvass.pdf', '2026 Statewide General Election Canvass'] },
  { y: 2026, el: '2026 Primary Election', primary: true, pct: ['docs/31/post-election/76697/2026-primary-election-precinct-by-precinct-report', '2026-primary-precinct.xlsx', '2026 Primary Election - Precinct by Precinct Report'],
    legp: ['wp-content/uploads/wpfd/preview_files/2026-Primary-Legislative-Canvass(076b2ed8bde20942539d7c25042d66ff).pdf', '2026-primary-leg-canvass.pdf', '2026 Legislative Primary Election Canvass'],
    sw: ['wp-content/uploads/wpfd/preview_files/2026-Primary-State-Canvass(f0627306086b974f9ac2e416bb8125c9).pdf', '2026-primary-sw-canvass.pdf', '2026 Statewide Primary Election Canvass'] },
];
const EXEC = { 'GOVERNOR & LT. GOVERNOR': 'GOVERNOR', 'SECRETARY OF STATE': 'SECRETARY OF STATE', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE AUDITOR': 'STATE AUDITOR', 'STATE SUPERINTENDENT OF PUBLIC INSTRUCTION': 'STATE SUPERINTENDENT OF PUBLIC INSTRUCTION' };
const sp = s => String(s == null ? '' : s).replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
const letters = s => sp(s).toUpperCase().replace(/[^A-Z]/g, '');
const PARTY = /^(Democrat(ic)?|Republican|Libertarian|Green|Independent|Non-?Partisan|American Delta|We The People)$/i;
// party codes as the precinct files print them; NON/NP = nonpartisan, NULL = ballot-question choices
const PCODE = c => { c = sp(c).toUpperCase(); return /^(NP|NON.*)$/.test(c) ? 'NONPARTISAN' : /^(NULL|)$/.test(c) ? '' : c; };
const PRIMARY = { DEM: 'Democratic', REP: 'Republican', LIB: 'Libertarian', GRN: 'Green', GREEN: 'Green' };

// precinct rows -> [{ county, precinct, race, party, votes, name, last, area }]
function precinct(f) {
  const rows = /\.txt$/.test(f) ? csv(text(f), '\t') : Object.values(xlsx(f))[0];
  const hi = rows.findIndex(r => r.some(c => /^County(Name)?$/.test(sp(c))));
  const H = rows[hi].map(sp), ix = (...n) => H.findIndex(h => n.includes(h));
  const c = { county: ix('CountyName', 'County'), pct: ix('PrecinctName', 'Precinct'), race: ix('RaceName', 'Race Name', 'Race'), party: ix('PartyCode', 'Party'), votes: ix('Votes'),
    name: ix('NameOnBallot', 'Name On Ballot', 'Full Name On Ballot'), first: ix('First Name'), last: ix('Last Name', 'Candidate Last Name'), area: ix('Area', 'District') };
  if ([c.county, c.race, c.party, c.votes].some(i => i < 0) || (c.name < 0 && c.first < 0)) throw new Error('precinct header ' + H);
  return rows.slice(hi + 1).filter(r => sp(r[c.race])).map(r => ({ county: sp(r[c.county]).toUpperCase(), precinct: sp(r[c.pct]), race: sp(r[c.race]), party: sp(r[c.party]),
    // the 2022 general file prefixes ballot choices with their order ("1For", "2Against", "1Yes"): the choice is the word
    votes: r[c.votes], name: (c.name >= 0 ? sp(r[c.name]) : sp(r[c.first] + ' ' + r[c.last])).replace(/^\d(?=(YES|NO|FOR|AGAINST)$)/i, ''), last: c.last >= 0 ? sp(r[c.last]) : '', area: c.area >= 0 ? sp(r[c.area]) : '' }));
}

// race name -> contest coding. county/area from the row; returns { o, office, d, sp, jur, local, recount, key }
function classify(race, row) {
  let R = sp(race), u = R.toUpperCase(), m;
  const recount = /\s*-\s*RECOUNT$/.test(u); if (recount) { R = R.replace(/\s*-\s*RECOUNT$/i, ''); u = u.replace(/\s*-\s*RECOUNT$/, ''); }
  const unexp = /UNEXPIRED/.test(u);
  if ((m = u.match(/^STATE (SENATOR|REPRESENTATIVE) DISTRICT (\d+)( UNEXPIRED TERM)?$/)))
    return { o: m[1] === 'SENATOR' ? 'u' : 'l', office: m[1] === 'SENATOR' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: String(+m[2]), sp: !!m[3], recount, leg: (m[1] === 'SENATOR' ? 'SD' : 'HD') + (+m[2]) };
  if (/^STATE (SENATOR|REPRESENTATIVE)/.test(u)) throw new Error('unrecognised legislative race ' + race);
  if (/^PRESIDENT\b/.test(u)) return { o: 'f', office: 'PRESIDENT', d: null, recount };
  if (/^UNITED STATES SENATOR/.test(u)) return { o: 'f', office: 'UNITED STATES SENATOR', d: null, sp: unexp, recount };
  if (/^UNITED STATES REPRESENTATIVE/.test(u)) {
    m = u.match(/\b(\d)(?:ST|ND) DISTRICT\b/) || sp(row.area).toUpperCase().match(/^(\d)(?:ST|ND) CONGRESSIONAL/);
    return { o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: m ? m[1] : null, sp: unexp, recount };
  }
  if (EXEC[u]) return { o: 'x', office: EXEC[u], d: null, recount, exec: u };
  if (u === 'CLERK OF THE SUPREME COURT') return { o: 'x', office: u, d: null, recount };
  if ((m = u.match(/^PUBLIC SERVICE COMMISSIONER,? DISTRICT (\d+)$/))) return { o: 'x', office: 'PUBLIC SERVICE COMMISSIONER', d: m[1], recount };
  if ((m = u.match(/^SUPREME COURT (CHIEF JUSTICE|JUSTICE #\d+)\s*(\(?(FULL|UNEXPIRED) TERM\)?)?$/))) return { o: 'c', office: 'SUPREME COURT ' + m[1], d: null, sp: unexp, recount };
  if ((m = u.match(/^DISTRICT COURT JUDGE,? DISTRICT (\d+),? DEPT\.? (\d+)\s*(\(?(FULL|UNEXPIRED)( TERM)?\)?)?$/))) return { o: 'c', office: 'DISTRICT COURT JUDGE', d: `DISTRICT ${m[1]}, DEPT ${m[2]}`, sp: unexp, recount };
  if (/^SHALL (CHIEF JUSTICE|JUSTICE|JUDGE)\b/.test(u)) {   // retention: Supreme Court and District Court judges statewide/by district; justices of the peace and city judges by county
    const local = /JUSTICE OF THE PEACE|CITY JUDGE|CITY COURT|JUSTICE COURT/.test(u);
    return { o: 'c', office: R, d: null, jur: local ? row.county : null, local, recount, question: true };
  }
  if (/JUSTICE OF THE PEACE|CITY JUDGE|MUNICIPAL (COURT )?JUDGE/.test(u)) return { o: 'c', office: R, d: null, sp: unexp, jur: row.county, local: true, recount };
  // everything else: county / municipal / district office or ballot question (o decided from the choices), by county;
  // precinct committee races are by precinct
  return { o: null, office: R, d: /^PRECINCT COMMITTEE/.test(u) ? row.precinct : null, sp: unexp, jur: row.county, local: true, recount };
}
const CHOICE = /^(YES|NO|FOR|AGAINST)\b/i;
const qid = r => { const m = r.toUpperCase().match(/\b(CI-\d+|C-\d+|I-\d+|LR-\d+|R-\d+)\b/) || r.toUpperCase().match(/\b((?:CONSTITUTIONAL )?(?:INITIATIVE|AMENDMENT|REFERENDUM|ORDINANCE|RESOLUTION)(?: NO\.?)? ?[A-Z]?-?[\d][\d-]*)/); return m ? m[1] : null; };

const pdfT = f => execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

// legislative general canvass: Map('HD12' -> [[{ party, total, name }], ...]) (a district appearing twice — 2022 SD15/SD39 — is listed twice in order)
function legCanvass(f) {
  const out = new Map(); let cur = null, cand = null;
  for (const l of pdfT(f).split(/\r?\n/)) {
    let m;
    if ((m = l.match(/^\s*(HD|SD)\s*(\d+)\s+Total\s*$/))) { cur = []; const k = m[1] + (+m[2]); out.set(k, [...(out.get(k) || []), cur]); cand = null; continue; }
    if (!cur) continue;
    if ((m = l.match(/^(\S.*?)\s{2,}([\d,]+(?:\s+[\d,]+)*)\s*$/)) && PARTY.test(sp(m[1]))) { cur.push(cand = { party: sp(m[1]), total: num(m[2].trim().split(/\s+/).pop()), name: '' }); continue; }
    if (cand && /^[A-Z][A-Z.'"\- ]*$/.test(l.trim()) && !/SECRETARY OF STATE|CANVASS/.test(l)) cand.name = sp(cand.name + ' ' + l.trim());
    else if (/of \d+\s*$|SECRETARY OF STATE|CANVASS/.test(l)) cand = null;
  }
  return out;
}
// legislative primary canvass: same shape; district headers are "HD 01 Total", "HOUSE DISTRICT 2 Total" or "HOUSE / DISTRICT 1" over lines
// A district with too many counties for the page width has no Total column in its block; its last county columns and
// Total follow later as an overflow block (an indented "Total" header line, then rows of figures only, one per candidate).
function legPrimary(f) {
  const out = new Map(); let cur = null, cand = null, hdr = null, overflow = null; const pending = [];
  for (const l of pdfT(f).split(/\r?\n/)) {
    const t = l.trim(); if (!t) continue;
    if (/SECRETARY OF STATE|CANVASS|^\d+\s+of\s+\d+$/.test(t)) { cand = null; continue; }
    let m;
    if ((m = l.match(/^(\S.*?)\s{2,}([\d,]+(?:\s+[\d,]+)*)\s*$/)) && PARTY.test(sp(m[1]))) {
      overflow = null;
      if (hdr != null) {
        const k = hdr.match(/\b(HD|SD|HOUSE|SENATE)\b\D*?(\d+)/i); if (!k) throw new Error(f + ': district header ' + hdr);
        const key = (/^(HD|HOUSE)$/i.test(k[1]) ? 'HD' : 'SD') + (+k[2]); cur = []; out.set(key, [...(out.get(key) || []), cur]);
        if (!/\bTotal\b/.test(hdr)) pending.push(cur);
        hdr = null;
      }
      if (!cur) throw new Error(f + ': candidate before a district ' + l);
      cur.push(cand = { party: sp(m[1]), total: pending.includes(cur) ? null : num(m[2].trim().split(/\s+/).pop()), name: '' }); continue;
    }
    if (/^\s*Total\b\D*$/.test(l) && hdr == null && pending.length) { overflow = { block: pending.shift(), i: 0 }; cand = null; if (!overflow.block) throw new Error(f + ': overflow Total with no pending district'); continue; }
    if (overflow && /^[\d,]+(\s+[\d,]+)*$/.test(t)) { const c = overflow.block[overflow.i++]; if (!c) throw new Error(f + ': overflow rows exceed candidates'); c.total = num(t.split(/\s+/).pop()); continue; }
    if (/^\s/.test(l)) { if (/\b(HD|SD|HOUSE|SENATE)\b/i.test(t) || hdr != null) { hdr = (hdr == null ? '' : hdr + ' ') + t; cand = null; overflow = null; } continue; }
    if (overflow) continue;   // overflow header county names
    if (cand && /^[A-Z][A-Z.,'"()\- ]*$/.test(t)) cand.name = sp(cand.name + ' ' + t);
  }
  if (pending.length) throw new Error(f + ': ' + pending.length + ' districts without a Total');
  return out;
}
// statewide canvass (general exec offices, the 2016/2020/2024 form): Map(office -> [{ party, total }]) in column order
function swCanvass(f) {
  const out = new Map(); let office = null, head = [];
  for (const l of pdfT(f).split(/\r?\n/)) {
    const t = sp(l);
    if (/SECRETARY OF STATE (LINDA|COREY|CHRISTI)|STATEWIDE GENERAL ELECTION CANVASS|of \d+$/.test(t) && !/^(SECRETARY OF STATE)$/.test(t)) { if (/CANVASS|SECRETARY OF STATE \w+ \w+/.test(t)) { office = null; head = []; } continue; }
    if (!t) continue;
    const ofc = Object.keys(EXEC).find(k => sp(t.replace(/\s+/g, ' ')) === k || (k === 'STATE SUPERINTENDENT OF PUBLIC INSTRUCTION' && /^STATE SUPERINTENDENT OF( PUBLIC)?$/.test(t)) || (k === 'STATE AUDITOR' && t === 'STATE AUDITOR'));
    if (ofc && !office) { office = ofc; head = []; continue; }
    if (!office) continue;
    if (/^Total\s+[\d,]/.test(t)) {
      const nums = t.split(' ').slice(1).map(num);
      const parties = head.map(h => [...h.matchAll(/\b(Democrat(?:ic)?|Republican|Libertarian|Green|Independent|Non-Partisan|We The People|American Delta)\b/g)].map(x => ({ p: x[1], i: x.index }))).flat();
      parties.sort((a, b) => a.i - b.i);
      if (parties.length !== nums.length) throw new Error(`${f} ${office}: ${parties.length} party labels vs ${nums.length} totals`);
      out.set(office, parties.map((p, i) => ({ party: p.p, total: nums[i] })));
      office = null; head = []; continue;
    }
    if (!/\d/.test(t)) head.push(l);
  }
  return out;
}
// any statewide canvass: sections of { head: [lines], cols: [{ total, text }] } — a section is the indented header lines
// (title, candidate names, parties) followed by county rows and a Total row; header text is assigned to the Total column
// whose left edge is nearest
function sections(f) {
  const out = []; let head = [], rows = [];
  for (const l of pdfT(f).split(/\r?\n/)) {
    const t = l.trim(); if (!t) continue;
    if (/MONTANA SECRETARY OF STATE|ELECTION CANVASS|^(Page\s+)?\d+\s+of\s+\d+$/i.test(t.replace(/\s+/g, ' '))) continue;
    if (/^Total\s+[\d,]/.test(l)) {
      if (/%/.test(l)) { head = []; rows = []; continue; }   // Voting Information
      const cols = [...l.matchAll(/[\d,]+/g)].map(x => ({ total: num(x[0]), at: x.index, text: '' }));
      for (const h of head) for (const x of h.matchAll(/\S+(?: \S+)*/g)) {
        let best = 0; cols.forEach((c, i) => { if (Math.abs(c.at - x.index) < Math.abs(cols[best].at - x.index)) best = i; });
        cols[best].text += ' ' + x[0];
      }
      out.push({ head: head.map(sp).join(' '), cols, rows }); head = []; rows = []; continue;
    }
    if (/^\s/.test(l)) { head.push(l); continue; }
    const m = l.match(/^(\D+?)\s+([\d,]+(?:\s+[\d,]+)*)\s*$/);   // county row (the name may wrap onto the next line)
    if (m) rows.push({ county: letters(m[1]), v: m[2].trim().split(/\s+/).map(num) });
  }
  return out;
}
// 2024 HD 57 recount report: [{ party, name, total }] from the Recount columns; checks county sum = stated recount total
function hd57(f, checks) {
  const out = []; let party = null;
  for (const l of pdfT(f).split(/\r?\n/)) {
    const t = sp(l);
    if (PARTY.test(t)) { party = t; continue; }
    const m = t.match(/^([A-Z][A-Z' -]+?) ([\d ]+)$/);
    if (m && party) {
      const n = m[2].split(' ').map(Number); if (n.length !== 6) throw new Error('HD57 row ' + t);
      checks.push({ what: `2024 STATE REPRESENTATIVE HD 57 recount ${m[1]}: Gallatin + Park vs stated recount total`, ours: n[3] + n[4], official: n[5] });
      checks.push({ what: `2024 STATE REPRESENTATIVE HD 57 original ${m[1]}: Gallatin + Park vs stated original total`, ours: n[0] + n[1], official: n[2] });
      out.push({ party, name: m[1], counties: { GALLATIN: n[3], PARK: n[4] }, total: n[5], original: n[2] });
      party = null;
    }
  }
  if (out.length !== 2) throw new Error('HD57 recount report: ' + out.length + ' candidates');
  return out;
}
// 2018 statewide recount canvass: District Court Judge District 13 Dept 8, Total row = original HARADA, PIERCE, recount HARADA, PIERCE
function judgeRecount(f) {
  const t = pdfT(f), m = t.match(/^\s*Total\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/m);
  if (!m || !/DISTRICT COURT JUDGE DISTRICT 13[\s\S]*ASHLEY HARADA\s+JULI M\. PIERCE/.test(t.slice(0, m.index))) throw new Error('2018 recount canvass layout');
  return { original: { 'ASHLEY HARADA': +m[1], 'JULI M. PIERCE': +m[2] }, recount: { 'ASHLEY HARADA': +m[3], 'JULI M. PIERCE': +m[4] } };
}

// match canvass entries to our candidates: party category first, then name when a party has more than one candidate
function match(ours, off) {
  const pairs = [], left = [...ours];
  for (const o of off) {
    const cat = partyOf(o.party);
    let pool = left.filter(c => partyOf(c.party) === cat);
    if (pool.length > 1 && o.name) { const n = letters(o.name); pool = pool.filter(c => letters(c.name) === n || letters(c.last) === n || letters(c.name).endsWith(n)); }
    if (pool.length !== 1) { pairs.push([o, null]); continue; }
    left.splice(left.indexOf(pool[0]), 1); pairs.push([o, pool[0]]);
  }
  return { pairs, left };
}
// a candidate's surname for finding it in canvass header text
const surname = e => {
  if (CHOICE.test(e.name)) return e.name.toUpperCase().match(CHOICE)[1];
  if (e.last && !/^\d+$/.test(e.last)) return letters(e.last);
  const w = e.name.toUpperCase().split(/ AND /)[0].replace(/"[^"]*"|\([^)]*\)/g, ' ').replace(/,? (JR|SR|II|III|IV)\.?$/, '').trim().split(/\s+/);
  return letters(w[w.length - 1]);
};
const isWritein = e => /WRITE.?IN/i.test(e.name) || /^W/i.test(e.party) && !/^WTP$/i.test(e.party);

const b = builder(st), checks = [], sources = {}, notes = [];
const nCheck = {};
for (const E of ELECTIONS) {
  const y = E.y, src = { url: U + E.pct[0], label: E.pct[2] };
  sources[y] = [...(sources[y] || []), ...['pct', 'leg', 'legp', 'recount', 'hd57', 'swrecount', 'sw'].filter(k => E[k]).map(k => ({ url: U + E[k][0], label: E[k][2] }))];
  const rows = precinct(fetchMT(U + E.pct[0], E.pct[1]));
  const counties = new Set(rows.map(r => r.county)), raceCounties = new Map();
  for (const r of rows) { const k = r.race.toUpperCase(); (raceCounties.get(k) || raceCounties.set(k, new Set()).get(k)).add(r.county); }
  // a recount race replaces the original race in the counties it covers (and, in a primary, for the parties it covers)
  const recounted = new Set(rows.filter(r => /\s*-\s*RECOUNT$/i.test(r.race)).map(r => [r.race.toUpperCase().replace(/\s*-\s*RECOUNT$/, ''), r.county, E.primary ? PCODE(r.party) : ''].join('|')));
  // contest -> { k, cand: Map(name -> { name, last, party, votes }) }
  const con = new Map();
  const superseded = [];
  for (const r of rows) {
    const k = classify(r.race, r);
    if (!k.recount && recounted.has([r.race.toUpperCase(), r.county, E.primary ? PCODE(r.party) : ''].join('|'))) { superseded.push(r); continue; }
    const party = PCODE(r.party);
    // statewide ballot questions (on every county's ballot) are one contest; other questions are per county
    let primary = null;
    if (E.primary) primary = PRIMARY[party] || (party === 'NONPARTISAN' ? 'nonpartisan' : party === '' ? null : party);
    const ck = [k.o, k.office, k.d, k.jur, k.sp ? 'sp' : '', primary].join('|');
    const c = con.get(ck) || con.set(ck, { k, primary, cand: new Map(), recount: false, race: r.race.replace(/\s*-\s*RECOUNT$/i, '') }).get(ck);
    if (k.recount) c.recount = true;
    let name = r.name;
    const e = c.cand.get(name) || { name, last: r.last, party, votes: 0, county: {} };
    const v = num(r.votes); if (!(v >= 0)) throw new Error(`${E.el} bad votes ${r.votes} (${r.race} ${r.name})`); e.votes += v; c.cand.set(name, e);
    const ck2 = letters(r.county); e.county[ck2] = (e.county[ck2] || 0) + v;
  }
  // the original count of recounted races (the canvass may carry it)
  for (const r of superseded) {
    const k = classify(r.race, r), party = PCODE(r.party), primary = E.primary ? PRIMARY[party] || (party === 'NONPARTISAN' ? 'nonpartisan' : party === '' ? null : party) : null;
    const c = con.get([k.o, k.office, k.d, k.jur, k.sp ? 'sp' : '', primary].join('|')); if (!c) continue;
    const e = c.cand.get(r.name); if (!e) continue;
    e.orig = e.orig || { votes: 0, county: {} }; c.hasOrig = true;
    e.orig.votes += num(r.votes); e.orig.county[letters(r.county)] = (e.orig.county[letters(r.county)] || 0) + num(r.votes);
  }
  // o for county/municipal contests: a ballot question when the file gives its choices no party code (NULL) or every
  // choice is a YES/NO/FOR/AGAINST, an office otherwise; ballot questions on every county's ballot are statewide (one
  // contest, no jur)
  for (const [ck, c] of [...con]) {
    if (c.k.o) continue;
    const q = [...c.cand.values()].every(e => e.party === '') || [...c.cand.values()].every(e => /\b(YES|NO|FOR|AGAINST)\b/i.test(e.name));
    c.k = { ...c.k, o: q ? 'b' : 'k', question: q };
    if (q && raceCounties.get(c.race.toUpperCase()).size === counties.size) {
      // the county rows stay as the county-level results of the question (jur = county); the statewide total is added beside them
      const nk = ['b', c.k.office, null, null, '', null].join('|');
      const t = con.get(nk) || con.set(nk, { ...c, k: { ...c.k, jur: null, local: false }, primary: null, cand: new Map() }).get(nk);
      for (const e of c.cand.values()) { const x = t.cand.get(e.name) || { ...e, votes: 0, county: {} }; x.votes += e.votes; Object.assign(x.county, e.county); t.cand.set(e.name, x); }
    }
  }
  if (E.primary) for (const c of con.values()) if (!c.primary && !c.k.question) c.primary = 'nonpartisan';
  if (E.swrecount) {   // the recount figures for District Court Judge District 13 Dept 8 are in the precinct file's "- RECOUNT" race
    const jr = judgeRecount(fetchMT(U + E.swrecount[0], E.swrecount[1])), c = [...con.values()].find(c => c.k.office === 'DISTRICT COURT JUDGE' && c.k.d === 'DISTRICT 13, DEPT 8');
    if (!c || !c.recount) throw new Error('2018 District 13 Dept 8 recount race missing');
    for (const [n, v] of Object.entries(jr.recount)) checks.push({ what: `2018 DISTRICT COURT JUDGE DISTRICT 13, DEPT 8 ${n}: sum of recount precincts vs recount canvass total`, ours: c.cand.get(n) ? c.cand.get(n).votes : null, official: v });
    c.recountSrc = { url: U + E.swrecount[0], label: E.swrecount[2] };
    c.skipSw = true;   // the statewide canvass carries the original count
  }
  // 2024 HD 57: the recount report supersedes the precinct file (which has the original count)
  if (E.hd57) {
    const rc = hd57(fetchMT(U + E.hd57[0], E.hd57[1]), checks), orig = [...con.values()].find(c => c.k.leg === 'HD57' && !c.k.sp);
    const { pairs } = match([...orig.cand.values()], rc.map(r => ({ party: r.party, name: r.name })));
    for (const [o, c] of pairs) {
      const r = rc.find(x => x.name === o.name);
      checks.push({ what: `${y} STATE REPRESENTATIVE HD 57 ${o.name}: sum of precincts vs recount report original total`, ours: c ? c.votes : null, official: r.original });
      if (c) c.votes = r.total;   // recount supersedes
    }
    orig.hd57 = true; orig.recountSrc = { url: U + E.hd57[0], label: E.hd57[2] };
  }

  // ---- checks ----
  let nc = 0;
  const push = ch => { checks.push(ch); nc++; };
  // legislature, general: candidate totals vs the legislative canvass (recount canvass for recounted districts; HD 57 report)
  if (E.leg) {
    const legC = [...con.entries()].filter(([, c]) => c.k.leg).map(([ck, c]) => [[c.k.leg, c.k.sp ? 'sp' : '', c.recount ? 'recount' : ''].join('|'), c]).sort((a, b) => a[0] < b[0] ? -1 : 1);
    const leg = legCanvass(fetchMT(U + E.leg[0], E.leg[1]));
    const rec = E.recount ? legCanvass(fetchMT(U + E.recount[0], E.recount[1])) : new Map();
    for (const [ck, c] of legC) {
      const k = c.k; if (c.hd57) continue;
      const list = (c.recount ? rec : leg).get(k.leg) || [];
      const off = list.length > 1 ? list.find(l => match([...c.cand.values()], l).pairs.every(p => p[1])) : list[0];
      if (!off) { console.error(`  ${y} ${ck}: not in the canvass`); continue; }
      const { pairs, left } = match([...c.cand.values()].filter(e => !/WRITE.?IN/i.test(e.name)), off);
      for (const [o, e] of pairs) push({ what: `${y} ${k.office} ${k.d}${k.sp ? ' (unexpired term)' : ''} ${o.party} ${e ? e.name : o.name || '?'}: sum of precincts vs canvass total`, ours: e ? e.votes : null, official: o.total });
      for (const e of left) push({ what: `${y} ${k.office} ${k.d} ${e.name}: in the precinct file, not in the canvass`, ours: e.votes, official: null });
    }
  }
  // legislature, primary: per party, candidate by candidate
  if (E.legp) {
    const legp = legPrimary(fetchMT(U + E.legp[0], E.legp[1]));
    const used = new Set();
    for (const [, c] of [...con.entries()].filter(([, c]) => c.k.leg)) {
      const k = c.k, lists = legp.get(k.leg) || [];
      const ours = [...c.cand.values()].filter(e => !isWritein(e));
      // the district listing (regular or unexpired term) that has this party's candidates by name
      const cands = lists.map(l => l.filter(o => partyOf(o.party) === partyOf(c.primary)));
      // canvass names are the ballot name without nicknames, or the surname; a name wrapped over two lines may be cut
      const nm = (e, o) => { const a = letters(e.name.replace(/"[^"]*"|\([^)]*\)/g, ' ')), n = letters(o.name); return n && (a === n || a.endsWith(n) || n.endsWith(surname(e)) || a.startsWith(n)); };
      let off = cands.find(l => l.length && ours.every(e => l.some(o => nm(e, o)))) || cands.find(l => l.length) || [];
      const pair = new Map();
      for (const e of ours) { const o = off.filter(o => nm(e, o) && ![...pair.values()].includes(o)); if (o.length === 1) pair.set(e, o[0]); }
      const restE = ours.filter(e => !pair.has(e)), restO = off.filter(o => ![...pair.values()].includes(o));
      if (restE.length === 1 && restO.length === 1) pair.set(restE[0], restO[0]);
      for (const e of ours) {
        const o = pair.get(e); if (o) used.add(o);
        if (o && o.total !== e.votes) { c.fix = [...(c.fix || []), [e, o.total]]; c.legFix = true; }
        push({ what: `${y} ${c.primary} primary ${k.office} ${k.d}${k.sp ? ' (unexpired term)' : ''} ${e.name}: sum of precincts vs canvass total`, ours: e.votes, official: o ? o.total : null });
      }
    }
    for (const [key, lists] of legp) for (const l of lists) for (const o of l) if (!used.has(o)) push({ what: `${y} primary ${key} ${o.party} ${o.name}: in the canvass, not in the precinct file`, ours: null, official: o.total });
  }
  // statewide executive offices, general: the party-column canvass reader
  const execDone = new Set();
  if (!E.primary && E.sw && [...con.values()].some(c => c.k.exec)) {
    const sw = swCanvass(fetchMT(U + E.sw[0], E.sw[1]));
    for (const c of con.values()) {
      if (!c.k.exec) continue;
      const off = sw.get(c.k.exec); if (!off) { console.error(`  ${y} ${c.k.exec}: not in the canvass`); continue; }
      const { pairs, left } = match([...c.cand.values()].filter(e => !/WRITE.?IN/i.test(e.name)), off);
      for (const [o, e] of pairs) push({ what: `${y} ${c.k.office} ${o.party} ${e ? e.name : '?'}: sum of precincts vs canvass total`, ours: e ? e.votes : null, official: o.total });
      for (const e of left) push({ what: `${y} ${c.k.office} ${e.name}: in the precinct file, not in the canvass`, ours: e.votes, official: null });
      execDone.add(c);
    }
  }
  // every other contest the statewide canvass carries (federal, statewide, PSC, Supreme/District Court, retention,
  // statewide ballot questions): find the canvass section by the candidates' surnames (or the judge's name / question
  // number) in its header, then pair each candidate with the column whose header names it
  if (E.sw) {
    const secs = sections(fetchMT(U + E.sw[0], E.sw[1]));
    const pool = [...con.values()].filter(c => !c.k.leg && !c.k.local && !execDone.has(c) && !c.skipSw);
    const PW = { Democratic: /DEMOCRAT/, Republican: /REPUBLICAN/, Libertarian: /LIBERTARIAN/, Green: /GREEN/ };
    const usedC = new Set();
    // assignment of our candidates to canvass columns minimising the county-by-county difference
    const assign = (c, s) => {
      const ours = [...c.cand.values()].filter(e => !isWritein(e));
      const vec = e => c.hasOrig ? { ...e.county, ...(e.orig ? e.orig.county : {}) } : e.county;
      const tot = e => Object.values(vec(e)).reduce((a, b) => a + b, 0);
      const keys = Object.keys(Object.assign({}, ...ours.map(e => e.county)));
      const cost = (e, j) => s.rows.reduce((a, r) => { const k = keys.find(k => k.startsWith(r.county)); return a + Math.abs((k ? vec(e)[k] || 0 : 0) - (r.v[j] == null ? 0 : r.v[j])); }, 0) + Math.abs(tot(e) - s.cols[j].total);
      const M = ours.map(e => s.cols.map((x, j) => cost(e, j))), n = s.cols.length;
      let best = null, bestC = Infinity;
      if (n <= 8) { const perm = (i, used, acc, p) => { if (acc >= bestC) return; if (i === ours.length) { bestC = acc; best = p.slice(); return; } for (let j = 0; j < n; j++) if (!used[j]) { used[j] = 1; p.push(j); perm(i + 1, used, acc + M[i][j], p); p.pop(); used[j] = 0; } }; perm(0, [], 0, []); }
      else { best = []; bestC = 0; const used = new Set(); for (const i of ours.map((e, i) => i).sort((a, b) => Math.min(...M[a]) - Math.min(...M[b]))) { let j = -1; M[i].forEach((v, jj) => { if (!used.has(jj) && (j < 0 || v < M[i][j])) j = jj; }); used.add(j); best[i] = j; bestC += M[i][j]; } }
      return { ours, best, cost: bestC, tot };
    };
    for (const s of secs) {
      const H = letters(s.head), HN = s.head.toUpperCase().replace(/[^A-Z0-9]/g, '');
      let hits = pool.filter(c => {
        if (usedC.has(c)) return false;
        const ours = [...c.cand.values()].filter(e => !isWritein(e));
        if (!ours.length || ours.length > s.cols.length) return false;
        if (c.primary && PW[c.primary] && !PW[c.primary].test(s.head.toUpperCase())) return false;
        if (c.primary && !PW[c.primary] && Object.values(PW).some(p => p.test(s.head.toUpperCase()))) return false;
        if (c.k.question || c.k.o === 'b' || /^SHALL /i.test(c.k.office)) {
          const jm = c.k.office.toUpperCase().match(/^SHALL (?:CHIEF JUSTICE|JUSTICE|JUDGE) (.+?) OF /);
          if (jm) return H.includes(letters(jm[1]));
          const id = qid(c.k.office); if (!id) return false; const dg = id.replace(/\D/g, '');
          // the 2022 canvass heads the columns YES / NO where the precinct file names the choices FOR / AGAINST
          const SYN = { FOR: 'YES', AGAINST: 'NO' };
          return dg && HN.includes(dg) && ours.every(e => H.includes(surname(e)) || H.includes(SYN[surname(e)] || '\0'));
        }
        if (c.k.o === 'f' && c.k.office === 'UNITED STATES REPRESENTATIVE' && c.k.d && !(c.k.d === '1' ? /1ST|DIST(RICT)? ?1\b/ : /2ND|DIST(RICT)? ?2\b/).test(s.head.toUpperCase())) return false;
        const dept = s.head.toUpperCase().match(/DISTRICT (\d+),? DEPT\.? (\d+)/);
        if (c.k.office === 'DISTRICT COURT JUDGE' && dept && c.k.d !== `DISTRICT ${dept[1]}, DEPT ${dept[2]}`) return false;
        // names wrapped over two header lines (e.g. "FARRIS-" / "OLSEN") are not found whole: half the surnames suffice
        const found = ours.filter(e => H.includes(surname(e))).length;
        return ours.length === s.cols.length ? found * 2 >= ours.length : found === ours.length;
      });
      if (hits.length > 1) {   // several contests share surnames (e.g. a candidate in two races): the closest figures
        const sc = hits.map(c => [c, assign(c, s).cost]).sort((a, b) => a[1] - b[1]);
        if (sc[0][1] === sc[1][1]) { console.error(`  ${E.el}: canvass section "${s.head.slice(0, 60)}" matches ${hits.length} contests`); continue; }
        hits = [sc[0][0]];
      }
      if (!hits.length) continue;
      const c = hits[0]; usedC.add(c);
      const label = `${y} ${c.primary ? c.primary + ' primary ' : ''}${c.k.office.length > 90 ? c.k.office.slice(0, 90) + '...' : c.k.office}${c.k.d ? ' ' + c.k.d : ''}${c.k.sp ? ' (unexpired term)' : ''}`;
      // pair each candidate with a canvass column by the county rows (the column whose county figures are closest to the
      // candidate's precinct sums by county); header names are not reliably under their own column in the PDF text.
      // A recounted contest: the statewide canvass carries the count before the recount.
      const { ours, best, tot } = assign(c, s);
      ours.forEach((e, i) => { const off = s.cols[best[i]].total; push({ what: `${label} ${e.name}: ${c.hasOrig ? 'sum of precincts before the recount' : 'sum of precincts'} vs canvass total`, ours: tot(e), official: off }); if (!c.hasOrig && off !== e.votes) c.fix = [...(c.fix || []), [e, off]]; });
      if (c.hasOrig) notes.push({ y, text: `${E.el}, ${label.slice(5)}: the precinct file has the original count and a "- RECOUNT" count; the recount figures ship (${ours.map(e => `${e.name} ${e.votes} after the recount, ${tot(e)} before`).join('; ')}). The ${E.sw[2]} carries the count before the recount.` });
      // canvass columns with no candidate in the precinct file
      // (its name is the column's header text less the office title and party words)
      const ow = new Set(c.k.office.toUpperCase().split(/\W+/));
      s.cols.forEach((x, j) => { if (!best.includes(j)) {
        const name = sp(x.text.replace(/\b(Democrat(ic)?|Republican|Libertarian|Green|Independent|Non-? ?Partisan|We The People|American Delta)\b/gi, ' ')).toUpperCase().split(' ').filter(w => !ow.has(w)).join(' ');
        if (!name) throw new Error(`${E.el} ${label}: canvass column without a name`);
        push({ what: `${label} ${name}: in the canvass, not in the precinct file`, ours: null, official: x.total }); c.extra = [...(c.extra || []), { name, total: x.total }];
      } });
    }
    for (const c of pool) if (!usedC.has(c) && !c.k.local) {
      const ours = [...c.cand.values()].filter(e => !isWritein(e));
      if (ours.length) console.error(`  ${E.el}: no canvass section for ${c.k.office.slice(0, 70)} ${c.k.d || ''} ${c.primary || ''}` + (process.env.MTDEBUG ? ' [' + ours.map(e => surname(e) + ' ' + e.votes).join(', ') + ']' : ''));
    }
    if (process.env.MTDEBUG) for (const s of secs) if (!pool.some(c => usedC.has(c) && false)) console.error('    section:', s.cols.length, s.head.slice(0, 150), s.cols.map(x => x.total).join(' '));
  }
  // add to the builder (Lt. Governor as its own contest from the joint ticket where the running mate is named).
  // Where the certified canvass states a different total than the precinct file sums to, the canvass figure ships and a
  // note gives both; a candidate the canvass lists and the precinct file lacks ships from the canvass.
  for (const c of con.values()) {
    const k = c.k, csrc = c.recountSrc || (k.leg && c.recount && E.recount ? { url: U + E.recount[0], label: E.recount[2] } : src);
    const fix = new Map(c.fix || []), label = `${k.office.length > 90 ? k.office.slice(0, 90) + '...' : k.office}${k.d ? ' ' + k.d : ''}${k.sp ? ' (unexpired term)' : ''}${c.primary ? ' (' + c.primary + ' primary)' : ''}`;
    if (fix.size) notes.push({ y, text: `${E.el}, ${label}: the ${c.legFix ? E.legp[2] : E.sw[2]} total differs from the sum of the ${E.pct[2]} rows; the canvass total ships (${[...fix].map(([e, v]) => `${e.name} ${v} in the canvass, ${e.votes} in the precinct file`).join('; ')}).` });
    for (const e of c.cand.values()) {
      const wi = isWritein(e), [gov, lt] = k.o === 'f' || k.exec ? e.name.split(/ AND /) : [e.name];
      const base = { y, el: E.el, o: k.o, d: k.d, jur: k.jur, sp: !!k.sp, primary: c.primary, party: e.party, votes: fix.has(e) ? fix.get(e) : e.votes, writein: wi, src: csrc };
      b.add({ ...base, office: k.office, name: gov });
      if (k.exec === 'GOVERNOR & LT. GOVERNOR' && lt) b.add({ ...base, office: 'LIEUTENANT GOVERNOR', name: lt });
    }
    for (const x of c.extra || []) {
      b.add({ y, el: E.el, o: k.o, d: k.d, jur: k.jur, sp: !!k.sp, primary: c.primary, party: '', votes: x.total, name: x.name, src: csrc });
      notes.push({ y, text: `${E.el}, ${label}: ${x.name} (${x.total} votes) is in the ${E.sw[2]} but not in the ${E.pct[2]}; the canvass figure ships.` });
    }
  }
  nCheck[E.el] = nc;
  console.error(`  ${E.el}: ${con.size} contests, ${nc} checks`);
}

// 2018 General Election statewide ballot questions (LR-128, LR-129, I-185, I-186): the 2018 precinct file has no ballot
// questions at all; the 2018 Statewide General Election Canvass (pages 14-17) prints each by county with a Total row. Read
// from that PDF's text by position into transcribed/2018-statewide-canvass-ballot-questions.csv (page, question, county, yes, no).
{
  const f = path.join(RAW, st, 'transcribed', '2018-statewide-canvass-ballot-questions.csv'), E = ELECTIONS.find(e => e.el === '2018 General Election');
  const rows = csv(text(f)).slice(1), src = { url: U + E.sw[0], label: E.sw[2] };
  const qs = new Map(); for (const r of rows) (qs.get(r[1]) || qs.set(r[1], []).get(r[1])).push(r);
  for (const [q, rs] of qs) {
    const tot = rs.find(r => r[2] === 'Total'), cs = rs.filter(r => r[2] !== 'Total'), s = i => cs.reduce((t, r) => t + (+r[i]), 0), pg = rs[0][0];
    for (const [i, ch] of [[3, 'YES'], [4, 'NO']]) {
      checks.push({ what: `2018 ${q} ${ch}: sum of the canvass county rows vs its Total row (canvass page ${pg})`, ours: s(i), official: +tot[i] });
      b.add({ y: 2018, el: E.el, o: 'b', d: null, jur: null, sp: false, primary: null, party: '', votes: +tot[i], name: ch, office: q, src });
    }
  }
  sources[2018].push({ url: U + E.sw[0], label: E.sw[2] + ' (statewide ballot questions, pages 14-17)' });
  notes.push({ y: 2018, text: 'The 2018 General Election precinct file has no ballot questions; the four statewide questions (LR-128, LR-129, I-185, I-186) are from the 2018 Statewide General Election Canvass, pages 14-17, with the Total row as printed.' });
}

write(st, { authority: 'Montana Secretary of State, Elections and Voter Services', sources, contests: b.contests(), checks, notes });
