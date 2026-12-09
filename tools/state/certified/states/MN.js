'use strict';
// Minnesota: Secretary of State results files (semicolon-delimited, no header) on electionresultsfiles.sos.mn.gov/{date}/,
// certified by the State Canvassing Board (state/federal/judicial) and the local canvassing boards (local contests).
// Columns: State;County;Precinct;OfficeId;OfficeName;District;CandOrder;Candidate;Suffix;Incumbent;Party;PctsRep;PctsTot;
//          Votes;Pct;TotalVotes
// The results site (electionresults.sos.mn.gov) is behind a captcha; the files host answers directly. Election dates and
// file names were found by asking the files host for every date 2016-2026 (see DATES): each date's directory is listed
// with the files it holds.
//   allracesbyprecinct.txt  federal, state, judicial, county races and questions by precinct (summed here)
//   local.txt               city / township races and questions (contest totals)
//   SDRaceQuestions.txt, sdrace.txt  school district races and questions (contest totals)
//   hospital.txt            hospital district races (contest totals)
//   uspres/ussenate/ushouse/LegislativeByDistrict/stsenate/judicial/judicialdst/cntyRaces.txt  district totals, used to
//                           check the precinct sums
// Election kind by date: November = general; the second Tuesday in August = the state primary (partisan contests by party,
// primary = the party code as printed; nonpartisan contests primary = 'nonpartisan'); any other date = special election
// (a special primary where the district file states TotalVotes per party). Checks: candidate rows summed vs TotalVotes
// summed, per contest (per party in a primary). On constitutional amendment rows TotalVotes is larger than YES + NO in
// every year; those checks are left failing as printed.
// "Special Election for ..." in an office name marks a special (sp). "(Elect N)" in a name is its seat count (mag).
// The 2026 general files are shipped as the state posts them; they carry no certification flag of their own.
const { get, text, builder, write } = require('../lib');
const st = 'MN';
const BASE = 'https://electionresultsfiles.sos.mn.gov/';
const DATES = require('./MN-dates.json'); // { "20241105": ["allracesbyprecinct.txt", ...], ... } found by probing the host
const DISTRICT_FILES = ['uspres.txt', 'ussenate.txt', 'ushouse.txt', 'LegislativeByDistrict.txt', 'stsenate.txt', 'judicial.txt', 'judicialdst.txt', 'cntyRaces.txt'];
const CONTEST_FILES = ['local.txt', 'SDRaceQuestions.txt', 'sdrace.txt', 'hospital.txt'];

const b = builder(st), checks = [], sources = {}, notes = [];
// plain split: the files carry no quoting, and names with a stray " (nicknames) would derail a quote-aware parser
const rows = f => text(f).split(/\r?\n/).map(l => l.split(';')).filter(r => r.length >= 16);
const isWI = r => r[10] === 'WI' || /^WRITE-IN/i.test(r[7]);
const COUNTY_LEVEL = /^(Special Election for )?(County |Soil and Water|COUNTY QUESTION|Sheriff|Attorney|Auditor|Recorder|Treasurer|Surveyor|Coroner)/i;

// classify an office name as printed
function cls(name, district) {
  let sp = false, n = name.trim();
  if (/^Special Election for /i.test(n)) { sp = true; n = n.replace(/^Special Election for /i, ''); }
  const mag = (n.match(/\(Elect (\d+)\)/i) || [])[1];
  let m;
  if (/^U\.S\. President/i.test(n)) return { o: 'f', office: n, d: null, sp };
  if (/^U\.S\. Senator/i.test(n)) return { o: 'f', office: 'U.S. Senator', d: null, sp: sp || /special/i.test(n) };
  if ((m = n.match(/^U\.S\. Representative District (\d+)/i))) return { o: 'f', office: 'U.S. Representative', d: m[1], sp };
  if ((m = n.match(/^State Senator District (\w+)/i))) return { o: 'u', office: 'STATE SENATOR', d: m[1], sp };
  if ((m = n.match(/^State Representative District (\w+)/i))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  if (/^Governor & Lt Governor$/i.test(n)) return { o: 'x', office: 'GOVERNOR', d: null, sp, joint: true };
  if (/^Governor$/i.test(n)) return { o: 'x', office: 'GOVERNOR', d: null, sp };
  if (/^(Lieutenant|Lt\.?) Governor$/i.test(n)) return { o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, sp };
  if (/^(Secretary of State|State Auditor|Attorney General)$/i.test(n)) return { o: 'x', office: n, d: null, sp };
  if (/^(Chief Justice|Associate Justice|Judge)\b/i.test(n)) return { o: 'c', office: n.replace(/\s+\d+$/, ''), d: n, sp };
  if (/QUESTION|AMENDMENT/i.test(n)) return { o: 'b', office: n.replace(/\s+\d+\b.*$/, '').replace(/ QUESTION.*$/i, ' QUESTION'), d: n, sp };
  return { o: 'k', office: n, d: district || null, sp, mag: mag ? +mag : undefined };
}

for (const [date, files] of Object.entries(DATES)) {
  const y = +date.slice(0, 4), md = date.slice(4), ds = `${date.slice(0, 4)}-${md.slice(0, 2)}-${md.slice(2)}`;
  // the state general (even years) and the municipal general (odd years) fall on the Tuesday after the first Monday in
  // November; any other November date is a special. A special date whose district file states a separate TotalVotes per
  // party in one contest is a special primary (as 2023-11-16 HD52B: R 230, DFL 1965).
  const dd = +md.slice(2), nov = md.startsWith('11') && dd >= 2 && dd <= 8 && new Date(`${ds}T12:00:00Z`).getUTCDay() === 2;
  const spPrimary = !nov && !md.startsWith('08') && DISTRICT_FILES.some(f => {
    if (!files.includes(f)) return false;
    const tot = new Map();
    for (const r of rows(get(st, BASE + date + '/' + f, date + '/' + f))) { const k = r[3] + '|' + r[5]; (tot.get(k) || tot.set(k, new Set()).get(k)).add(r[15]); }
    return [...tot.values()].some(s => s.size > 1);
  });
  const aug = md.startsWith('08') || spPrimary;
  const el = nov ? `${ds} General Election` : spPrimary ? `${ds} Special Primary` : aug ? `${ds} Primary Election` : `${ds} Special Election`;
  const kind = nov ? 'general' : aug ? 'primary' : 'special';
  const special = spPrimary || kind === 'special';
  sources[y] = sources[y] || [];
  const url = f => BASE + date + '/' + f, file = f => get(st, url(f), date + '/' + f);
  // party group in a primary: the party code; nonpartisan ('NP' / 'N P') and write-in rows share one group
  const grp = r => kind === 'primary' && r[10] && !/^(N ?P|WI)$/.test(r[10]) ? r[10] : '';
  // ranked-choice rounds ("First Choice" ...) on a primary date are special elections decided that day, not primaries
  const primaryOf = r => kind === 'primary' && !/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH) CHOICE\b/i.test(r[4]) ? (grp(r) || 'nonpartisan') : null;
  const add = (r, src, c, votes) => {
    const base = { y, el, o: c.o, office: c.office, d: c.d, sp: c.sp || special, primary: c.o === 'b' ? null : primaryOf(r), // questions on a primary ballot are decided that day
      mag: c.mag, src, votes, writein: isWI(r), party: r[10] };
    if (c.o === 'k' && COUNTY_LEVEL.test(r[4]) && r[1]) base.jur = `County ${r[1]}`;
    if (c.joint && !isWI(r)) {
      const [g, lt] = r[7].split(/ and /);
      b.add({ ...base, name: g.trim() });
      if (lt) b.add({ ...base, office: 'LIEUTENANT GOVERNOR', name: lt.trim() });
    } else b.add({ ...base, name: r[7] });
  };
  const contestKey = r => [r[3], r[4], r[5], COUNTY_LEVEL.test(r[4]) ? r[1] : ''].join('|');

  // ---- all races by precinct: summed
  const ours = new Map(); // contestKey|candidate -> votes
  if (files.includes('allracesbyprecinct.txt')) {
    const src = { url: url('allracesbyprecinct.txt'), label: `Minnesota SoS ${el} results, all races by precinct` };
    sources[y].push(src);
    const prec = rows(file('allracesbyprecinct.txt'));
    const sum = new Map(), statedTot = new Map(), firstRow = new Map();
    for (const r of prec) {
      const ck = contestKey(r), k = ck + '|' + r[7] + '|' + r[10];
      sum.set(k, (sum.get(k) || 0) + +r[13]); if (!firstRow.has(k)) firstRow.set(k, r);
      const pk = ck + '|' + grp(r); // in a primary TotalVotes is stated per party
      statedTot.set(pk + '|' + r[1] + '|' + r[2], [pk, +r[15]]);
    }
    const byContest = new Map();
    for (const [k, v] of sum) {
      const r = firstRow.get(k), c = cls(r[4], r[5]);
      add(r, src, c, v);
      ours.set(k, v);
      const ck = contestKey(r) + '|' + grp(r);
      byContest.set(ck, (byContest.get(ck) || 0) + v);
    }
    // the per-precinct TotalVotes (stated) summed vs the candidate rows summed, per contest (per party in a primary)
    {
      const totBy = new Map(); for (const [ck, v] of statedTot.values()) totBy.set(ck, (totBy.get(ck) || 0) + v);
      for (const [ck, v] of byContest) checks.push({ what: `${y} ${el} ${ck.split('|')[1]} ${ck.split('|')[2]}${ck.split('|')[4] ? ' ' + ck.split('|')[4] : ''}: candidate rows summed vs precinct TotalVotes summed`, ours: v, official: totBy.get(ck) });
    }
  }
  // ---- district totals: checks of the precinct sums
  for (const f of DISTRICT_FILES) {
    if (!files.includes(f) || !ours.size) continue;
    const rs = rows(file(f)); if (!rs.length) continue;
    sources[y].push({ url: url(f), label: `Minnesota SoS ${el} results, ${f}` });
    for (const r of rs) {
      const k = contestKey(r) + '|' + r[7] + '|' + r[10];
      checks.push({ what: `${y} ${el} ${r[4]} ${r[5]} ${r[7]}: ${f} vs precinct file summed`, ours: ours.has(k) ? ours.get(k) : 'missing', official: +r[13] });
    }
  }
  // ---- contest-total files (local, school, hospital; and, on dates with no precinct file, the district files)
  const seen = new Set();
  for (const f of ours.size ? CONTEST_FILES : [...DISTRICT_FILES, ...CONTEST_FILES]) {
    if (!files.includes(f)) continue;
    const rs = rows(file(f)); if (!rs.length) continue;
    const src = { url: url(f), label: `Minnesota SoS ${el} results, ${f}` };
    sources[y].push(src);
    const tot = new Map(), sum = new Map(), mine = new Set();
    for (const r of rs) {
      const ck = [r[3], r[4], r[5], COUNTY_LEVEL.test(r[4]) ? r[1] : ''].join('|');
      if (seen.has(ck)) continue; // sdrace.txt repeats the races of SDRaceQuestions.txt
      mine.add(ck);
      add(r, src, cls(r[4], r[5]), r[13]);
      const tk = ck + '|' + grp(r);
      sum.set(tk, (sum.get(tk) || 0) + +r[13]); tot.set(tk, +r[15]);
    }
    for (const ck of mine) seen.add(ck);
    for (const [tk, v] of sum) checks.push({ what: `${y} ${el} ${tk.split('|')[1]}${tk.split('|')[4] ? ' ' + tk.split('|')[4] : ''}: candidate rows summed vs TotalVotes (${f})`, ours: v, official: tot.get(tk) });
  }
}

write(st, { authority: 'Minnesota Secretary of State (results certified by the State Canvassing Board and local canvassing boards)', sources, contests: b.contests(), checks, notes });
