'use strict';
// Michigan: Michigan Department of State, Bureau of Elections, "Election Data" files from the Michigan Voter Information
// Center (mvic.sos.state.mi.us, bot-walled; collected in a browser into RAW/MI/). Tab-delimited, one row per candidate
// per county, every office on the ballot; header line "TOTAL VOTER TURNOUT: n", footer "RECORDS: n  RESULTS: OFFICIAL".
// Every contest in the files ships: legislature, statewide executive, federal, judicial, the statewide education boards
// (State Board of Education, university regents/trustees/governors: o 'k', jur 'STATEWIDE') and state proposals.
// The Governor rows name the governor only (no running mate in the file), so there is no Lt. Governor contest.
// sp: the office description printed "Partial Term Ending ...". mag: the description's "(n) Positions".
// Checks: the file's stated TOTAL VOTER TURNOUT = the sum of every row's CandidateVotes, and RECORDS = the row count.
// The files state no per-contest total, so contests have no check of their own.
const { local, text, builder, write } = require('../lib');
const st = 'MI';
const IDS = { 2016: 670, 2018: 676, 2020: 683, 2022: 691, 2024: 699, 2026: 707 };

const ORD = '(?:ST|ND|RD|TH)';
function contestOf(desc0) {
  const desc = desc0.replace(/\s+/g, ' ').replace(/ Files (?:In|With) .*$/i, '').trim().toUpperCase();
  const sp = /PARTIAL TERM/.test(desc), mag = +((/\((\d+)\) POSITIONS?/.exec(desc) || [])[1] || 1);
  let m;
  if ((m = new RegExp(`^(\\d+)${ORD} DISTRICT STATE SENATOR\\b`).exec(desc))) return { o: 'u', office: 'STATE SENATOR', d: m[1], sp };
  if ((m = new RegExp(`^(\\d+)${ORD} DISTRICT REPRESENTATIVE IN STATE LEGISLATURE\\b`).exec(desc))) return { o: 'l', office: 'REPRESENTATIVE IN STATE LEGISLATURE', d: m[1], sp };
  if (/^GOVERNOR( AND LIEUTENANT GOVERNOR)? \d+ YEAR TERM/.test(desc)) return { o: 'x', office: 'GOVERNOR', d: null, sp };
  if ((m = /^(SECRETARY OF STATE|ATTORNEY GENERAL) \d+ YEAR TERM/.exec(desc))) return { o: 'x', office: m[1], d: null, sp };
  if (/^(PRESIDENT OF THE UNITED STATES|ELECTORS OF PRESIDENT|UNITED STATES SENATOR)/.test(desc)) return { o: 'f', office: desc, d: null, sp, mag };
  if ((m = new RegExp(`^(\\d+)${ORD} DISTRICT (REPRESENTATIVE IN CONGRESS.*)$`).exec(desc))) return { o: 'f', office: m[2], d: m[1], sp, mag };
  if (/^(STATE )?PROPOSAL/.test(desc)) return { o: 'b', office: 'STATE PROPOSAL', d: desc0.replace(/\s+/g, ' ').trim(), sp };
  if ((m = /^(.*?)\b((?:JUDGE|JUSTICE) OF .*)$/.exec(desc))) {
    const pre = m[1].trim();
    if (/^JUDGE OF PROBATE COURT/.test(m[2])) return { o: 'c', office: m[2], d: null, jur: pre + ' COUNTY', sp, mag };
    return { o: 'c', office: m[2], d: pre || null, sp, mag };
  }
  if (/^(MEMBER OF THE STATE BOARD OF EDUCATION|REGENT OF THE UNIVERSITY OF MICHIGAN|TRUSTEE OF MICHIGAN STATE UNIVERSITY|GOVERNOR OF WAYNE STATE UNIVERSITY)/.test(desc)) return { o: 'k', office: desc, d: null, jur: 'STATEWIDE', sp, mag };
  throw new Error('unrecognised office: ' + desc0);
}

const b = builder(st), checks = [], sources = {};
for (const [y, id] of Object.entries(IDS)) {
  const url = `https://mvic.sos.state.mi.us/VoteHistory/GetElectionResultFile?electionId=${id}`;
  const src = { url, label: `Michigan Bureau of Elections, ${y} State General election results by county (official)` };
  const lines = text(local(st, `vd_MI_${y}_county_all_offices.txt`)).split(/\r?\n/);
  const turnout = Number((/^TOTAL VOTER TURNOUT: ([\d,]+)/.exec(lines[0]) || [])[1].replace(/,/g, ''));
  const records = Number((/^RECORDS: (\d+)/m.exec(lines.join('\n')) || [])[1]);
  const rows = lines.filter(l => /^\d{4}-\d\d-\d\d\t/.test(l)).map(l => l.split('\t'));
  let all = 0;
  for (const r of rows) {
    const v = Number(r[14]); all += v;
    const c = contestOf(r[6]);
    const [yy, mm, dd] = r[0].split('-');
    const el = `${+mm}/${+dd}/${yy} State General`;
    const name = [r[11], r[12], r[10]].map(s => s.trim()).filter(Boolean).join(' ');
    // party as printed; "No Affiliation" / "No Party Affiliation" is the file's label for candidates without a party,
    // which on the judicial (nonpartisan) ballot the 2024 file prints as "NON PARTISAN"
    let party = r[8].replace(/\s+/g, ' ').trim().replace(/^NON[ -]?PARTISAN$/i, 'NONPARTISAN').replace(/^NO (PARTY )?AFFILIATION$/i, 'NO PARTY');
    if (c.o === 'c' && party === 'NO PARTY') party = 'NONPARTISAN';
    if (c.o === 'b') party = ''; // proposal choices (Yes / No) carry no party
    b.add({ y: +y, el, o: c.o, office: c.office, d: c.d, jur: c.jur, sp: c.sp, mag: c.mag || 1, name, party, votes: v, writein: /^[WY]$/.test(r[15].trim()), src });
  }
  checks.push({ what: `${y} file-wide: sum of all CandidateVotes vs stated TOTAL VOTER TURNOUT`, ours: all, official: turnout });
  checks.push({ what: `${y} file-wide: data rows vs stated RECORDS`, ours: rows.length, official: records });
  sources[y] = [src];
}

const notes = [];
// The 2022 file prints State Proposals 22-2 and 22-3 as "(RECOUNT)" with the Recount(*) flag set; the Bureau's "Official
// Recount Results" scans give the recount's net change in the recounted precincts.
notes.push({ y: 2022, text: 'Read from the scanned Official Recount Results for Proposal 2022-2 (Kalamazoo, Macomb, Muskegon, Oakland): recounted precincts Yes 37,527 in the canvass, 37,541 on recount (+14); No 22,234 in the canvass, 22,254 on recount (+20). The results file marks this proposal "(RECOUNT)".' });
notes.push({ y: 2022, text: 'Read from the scanned Official Recount Results for Proposal 2022-3 (37 counties): recounted precincts Yes 418,657 in the canvass, 418,773 on recount (+116); No 207,539 in the canvass, 207,547 on recount (+8). The results file marks this proposal "(RECOUNT)".' });
sources[2022].push({ url: 'https://www.michigan.gov/sos/-/media/Project/Websites/sos/Election-Results-and-Statistics/Recount-results/Official-22-2-recount-results.pdf', label: 'Michigan Bureau of Elections, Official Recount Results, Proposal 2022-2 (scan)' });
sources[2022].push({ url: 'https://www.michigan.gov/sos/-/media/Project/Websites/sos/Election-Results-and-Statistics/Recount-results/Official-22-3-recount-results.pdf', label: 'Michigan Bureau of Elections, Official Recount Results, Proposal 2022-3 (scan)' });

// 2022 special elections for four State House seats (partial terms ending Jan 1, 2023): the March 1 special primary and
// the May 3 special general, read from the Bureau's scanned official results (county canvass reports and statements of
// votes), transcribed in RAW/MI/transcribed/2022_special_elections.csv with page numbers. Each district lies in one county.
// The May 3 county reports also carry that county's local proposals (school and city), which ship as printed (the county's
// own figures; districts that cross a county line show that county's portion).
{
  const DOCS = {
    'SpecPrimOfficialResults.pdf': { url: 'https://www.michigan.gov/sos/-/media/Project/Websites/sos/Election-Results-and-Statistics/Election-Results/SpecPrimOfficialResults.pdf', label: 'Michigan Bureau of Elections, March 1, 2022 Special Primary official results (scan)' },
    '2022SpecGenOfficial.pdf': { url: 'https://www.michigan.gov/sos/-/media/Project/Websites/sos/Election-Results-and-Statistics/Election-Results/2022SpecGenOfficial.pdf', label: 'Michigan Bureau of Elections, May 3, 2022 Special General official results (scan)' },
  };
  const rows = require('../lib').csv(text(local(st, 'transcribed/2022_special_elections.csv'))).filter(r => r.length > 5);
  const H = Object.fromEntries(rows[0].map((k, i) => [k, i])), R = rows.slice(1).map(r => Object.fromEntries(Object.entries(H).map(([k, i]) => [k, (r[i] || '').trim()])));
  const sums = new Map();
  for (const r of R) {
    const src = DOCS[r.doc];
    const [yy, mm, dd] = r.date.split('-');
    const el = `${+mm}/${+dd}/${yy} ${r.election}`;
    const prop = !r.district;
    const c = prop ? { o: 'b', office: 'LOCAL PROPOSAL', d: r.office, jur: r.county + ' COUNTY' } : { o: 'l', office: 'REPRESENTATIVE IN STATE LEGISLATURE', d: r.district };
    b.add({ y: 2022, el, o: c.o, office: c.office, d: c.d, jur: c.jur, sp: !prop, primary: r.primary || null, name: r.candidate, party: r.party, votes: +r.votes, writein: r.writein === 'W', src });
    const k = [r.doc, r.page, el, r.office, r.primary].join('|');
    const s = sums.get(k) || { v: 0, t: r.printed_total, r }; s.v += +r.votes; sums.set(k, s);
    if (!sources[2022].includes(src)) sources[2022].push(src);
  }
  for (const s of sums.values()) if (s.t) checks.push({ what: `2022 ${s.r.election} ${s.r.date} ${s.r.county} ${s.r.office}${s.r.primary ? ' (' + s.r.primary + ')' : ''}: sum of rows vs printed Total Votes (${s.r.doc} p.${s.r.page})`, ours: s.v, official: +s.t });
  // the 36th District primary statement prints one total for both parties' candidates
  checks.push({ what: '2022 Special Primary 2022-03-01 MACOMB 36th District: sum of both parties\' rows vs printed TOTAL (SpecPrimOfficialResults.pdf p.2)', ours: R.filter(r => r.doc === 'SpecPrimOfficialResults.pdf' && r.district === '36').reduce((a, r) => a + +r.votes, 0), official: 12491 });
  notes.push({ y: 2022, text: 'Read from the scanned March 1, 2022 Special Primary and May 3, 2022 Special General official results (county canvass reports and statements of votes).' });
  notes.push({ y: 2022, text: 'May 3, 2022, 74th District (Kent County report p.27): Write-in 1,117 including qualified write-in Mike Milanowski\'s 1,062; Total Votes 14,102. Milanowski ships as a candidate; the other 55 write-ins are not itemized on the report.' });
  notes.push({ y: 2022, text: 'March 1, 2022, 74th District (Kent County report p.4): the printed Total Votes (DEM 3,756; REP 7,310) leave out the 6 write-in votes printed in each party\'s contest.' });
}

write(st, { authority: 'Michigan Department of State, Bureau of Elections', sources, contests: b.contests(), checks, notes });
