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

write(st, { authority: 'Michigan Department of State, Bureau of Elections', sources, contests: b.contests(), checks });
