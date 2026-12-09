'use strict';
// District of Columbia Board of Elections (DCBOE). Every election DCBOE's results site lists from 2016 on (generals,
// primaries, specials), every contest in each one, from the precinct CSV (one row per precinct x contest x candidate).
// Elections are discovered from DCBOE's own results API (the one electionresults.dcboe.org's pages call):
//   /electionResults/getElectionResultsId          -> every election (name, date, url slug)
//   /electionResults/getElectionInfo/{slug}        -> its CsvLink / XmlLink / PdfLink, results type ("Certified Results"),
//                                                     ranked-choice flags and the write-in candidate report file name
//   /RCV/GetContestStats/{slug}?displayName=...    -> the ranked-choice tabulation reports (2026 on)
// Checks: every candidate, write-in, over/under and contest total against the XML report of the same election (same
// authority, citywide totals per contest).
const { get, text, csv, num, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const st = 'DC';
const SITE = 'https://electionresults.dcboe.org';
const WARDS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8 };
const PARTY = { DEM: 'DEMOCRATIC', REP: 'REPUBLICAN', STG: 'DC STATEHOOD GREEN', LIB: 'LIBERTARIAN' }; // DCBOE's own names (2016 "BALLOTS CAST - ..." rows)
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const JUR = 'District of Columbia';
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const isWrite = n => /^WRITE-?IN$/i.test(n);
const isOver = n => /^OVER ?VOTES$/i.test(n), isUnder = n => /^UNDER ?VOTES$/i.test(n);
const isStatContest = n => /^(REGISTERED VOTERS|BALLOTS CAST)\b/i.test(clean(n));
// 2020+ files prefix the candidate with the party code ("IND Christina D. Henderson")
const candName = (n, p) => { n = clean(n); p = clean(p); return p && n.toUpperCase().startsWith(p.toUpperCase() + ' ') ? n.slice(p.length + 1).trim() : n; };
const candParty = p => ({ STG: 'DC STATEHOOD GREEN', NPN: 'NONPARTISAN' })[clean(p)] || clean(p);
const apiJson = (url, name) => JSON.parse(text(get(st, url, name)));

// contest name (party prefix already stripped) -> { o, office, d, jur }
// Classes: Delegate to the U.S. House and President (electors / presidential preference) are 'f'. The "UNITED STATES
// SENATOR" and "UNITED STATES REPRESENTATIVE" contests are DC's shadow delegation: elected citywide by DC voters but not
// seated in Congress, so they are classed as DC offices ('k', jur District of Columbia) with the office as printed, never
// as federal contests. Council = 'j', Mayor / Attorney General = 'x', State Board of Education, Advisory Neighborhood
// Commissioners and party offices elected in the primaries (national/ward committee members, party chairs) = 'k',
// initiatives / referenda / charter amendments = 'b'.
function classify(name, wardOfRows) {
  const n = clean(name).toUpperCase();
  const wm = n.match(/\bWARD\s+(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|\d)\b/);
  const ward = wm ? 'Ward ' + (WARDS[wm[1]] || wm[1]) : null;
  const anc = n.match(/^ANC\s*-\s*(\d(?:\/\d)?[A-Z]\d\d)\b/);
  if (anc) return { o: 'k', office: 'ADVISORY NEIGHBORHOOD COMMISSIONER', d: anc[1], jur: JUR };
  if (/PRESIDENTIAL PREFERENCE|^ELECTORS OF PRESIDENT/.test(n)) return { o: 'f', office: 'PRESIDENT', d: null };
  if (/^DELEGATE TO THE (U\.S\. )?HOUSE/.test(n)) return { o: 'f', office: 'DELEGATE TO THE U.S. HOUSE OF REPRESENTATIVES', d: null };
  if (/^UNITED STATES SENATOR/.test(n)) return { o: 'k', office: 'UNITED STATES SENATOR', d: null, jur: JUR };
  if (/^UNITED STATES REPRESENTATIVE/.test(n)) return { o: 'k', office: 'UNITED STATES REPRESENTATIVE', d: null, jur: JUR };
  if (/^MAYOR OF THE DISTRICT/.test(n)) return { o: 'x', office: 'MAYOR', d: null };
  if (/^ATTORNEY GENERAL ?FOR THE DISTRICT/.test(n)) return { o: 'x', office: 'ATTORNEY GENERAL', d: null };
  if (/^CHAIRMAN OF THE COUNCIL/.test(n)) return { o: 'j', office: 'COUNCIL', d: 'Chairman' };
  if (/^AT ?- ?LARGE MEMBER OF THE COUNCIL/.test(n)) return { o: 'j', office: 'COUNCIL', d: 'At-Large' };
  if (/MEMBER OF THE COUNCIL/.test(n)) {
    // the 2018 primary prints ward council contests without the ward ("MEMBER OF THE COUNCIL OF THE DISTRICT OF
    // COLUMBIA"); the ward is then the one ward all of the contest's precinct rows belong to
    const d = ward || (wardOfRows ? 'Ward ' + wardOfRows : null);
    if (!d) throw new Error('council contest without a ward: ' + n);
    return { o: 'j', office: 'COUNCIL', d };
  }
  if (/STATE BOARD OF EDUCATION/.test(n)) return { o: 'k', office: 'STATE BOARD OF EDUCATION', d: /^AT ?- ?LARGE/.test(n) ? 'At-Large' : ward, jur: JUR };
  if (/^(INITIATIVE|ADVISORY REFERENDUM|REFERENDUM|CHARTER AMENDMENT|PROPOSED CHARTER AMENDMENT)\b/.test(n))
    return { o: 'b', office: n.match(/^(INITIATIVE|ADVISORY REFERENDUM|REFERENDUM|PROPOSED CHARTER AMENDMENT|CHARTER AMENDMENT)/)[1], d: n };
  return null; // party office: decided by the caller (only in primaries)
}
// a party office elected in a primary: the office as printed without its ward, d = the ward
function partyOffice(name) {
  const n = clean(name).toUpperCase();
  const wm = n.match(/\bWARD\s+(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|\d)\b/);
  const office = clean(n.replace(/\bWARD\s+(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|\d)\b/g, '').replace(/\bCITYWIDE$/, ''));
  return { o: 'k', office, d: wm ? 'Ward ' + (WARDS[wm[1]] || wm[1]) : null, jur: JUR };
}

// read a precinct CSV into contests: Map(contestNumber -> { raw, party, rows: [{ precinct, ward, cand, party, votes }] })
// plus ballots cast per precinct per party ('ALL' = every ballot)
function readCsv(f) {
  const rows = csv(text(f));
  const h = rows[0].map(x => clean(x).toUpperCase());
  const I = (...k) => h.findIndex(x => k.includes(x));
  const C = { num: I('CONTEST_ID', 'CONTESTNUMBER'), contest: I('CONTEST_NAME', 'CONTESTNAME'), prec: I('PRECINCT_NUMBER', 'PRECINCTNUMBER'), ward: I('WARD', 'WARDNUMBER'), cand: I('CANDIDATE'), party: I('PARTY'), votes: I('VOTES') };
  const contests = new Map(), ballots = {};
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const name = clean(r[C.contest]), p = clean(r[C.party]).toUpperCase(), prec = clean(r[C.prec]), v = num(r[C.votes]);
    if (isStatContest(name)) {
      // ballots cast per precinct: 2018+ one "BALLOTS CAST - TOTAL" contest with a row per party (CITYWIDE = all);
      // 2016 one contest per party ("BALLOTS CAST - DEMOCRATIC", party DEM) plus "BALLOTS CAST - TOTAL"
      const m = name.toUpperCase().match(/^BALLOTS CAST - (.*)$/); if (!m) continue;
      const key = m[1] === 'TOTAL' ? (p && p !== 'CITYWIDE' ? p : 'ALL') : (PARTY[p] ? p : null);
      if (!key) continue;
      (ballots[prec] ||= {})[key] = (ballots[prec][key] || 0) + v;
      continue;
    }
    const k = clean(r[C.num]);
    const c = contests.get(k) || { num: k, raw: name, rows: [] }; contests.set(k, c);
    c.rows.push({ prec, ward: clean(r[C.ward]), cand: candName(r[C.cand], r[C.party]), party: p, votes: v });
  }
  return { contests, ballots };
}

// XML report: [{ id, raw, rows: [{ cand, party, votes }] }] in document order
function readXml(f) {
  const s = text(f);
  const dec = x => x.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  if (s.includes('<CONTEST ')) return [...s.matchAll(/<CONTEST contest_id="([^"]*)" CONTEST_NAME="([^"]*)">([\s\S]*?)<\/CONTEST>/g)].map(m => ({ id: m[1].trim(), raw: clean(dec(m[2])), rows: [...m[3].matchAll(/<CANDIDATE PARTY="([^"]*)" CANDIDATE="([^"]*)" VOTES="(\d+)"/g)].map(r => ({ cand: candName(dec(r[2]), r[1]), party: clean(r[1]).toUpperCase(), votes: +r[3] })) }));
  return [...s.matchAll(/<ContestDataExportViewModel>\s*<ContestName>([^<]*)<\/ContestName>([\s\S]*?)<\/ContestDataExportViewModel>/g)].map(m => ({ id: null, raw: clean(dec(m[1])), rows: [...m[2].matchAll(/<ElectionDataExportViewModel>([\s\S]*?)<\/ElectionDataExportViewModel>/g)].map(r => { const g = t => dec((r[1].match(new RegExp('<' + t + '>([^<]*)<')) || [])[1] || ''); return { cand: candName(g('Candidate'), g('Party')), party: clean(g('Party')).toUpperCase(), votes: +g('Votes') }; }) }));
}
// totals of one contest's rows: candidates (upper-cased name -> votes), write-in, over, under
function tally(rows) {
  const t = { cands: new Map(), w: 0, over: 0, under: 0 };
  for (const r of rows) {
    if (isWrite(r.cand)) t.w += r.votes; else if (isOver(r.cand)) t.over += r.votes; else if (isUnder(r.cand)) t.under += r.votes;
    else { const n = r.cand.toUpperCase(); t.cands.set(n, (t.cands.get(n) || 0) + r.votes); }
  }
  return t;
}
// the party a primary contest belongs to: its name's prefix ("DEM MAYOR ..."), else the party its rows carry
function contestParty(raw, rows) {
  const pre = clean(raw).toUpperCase().match(/^(DEM|REP|STG|LIB)\s/);
  if (pre) return pre[1];
  const ps = new Set(rows.map(r => r.party).filter(p => PARTY[p]));
  return ps.size === 1 ? [...ps][0] : null;
}
const stripPrefix = raw => clean(raw).replace(/^(DEM|REP|STG|LIB)\s+/i, '');
// signature for pairing a CSV contest with its XML contest: name + (primary) party + candidate names
const sig = (raw, party, rows) => [clean(raw).toUpperCase(), party || '', [...new Set(rows.map(r => r.cand.toUpperCase()).filter(n => !isWrite(n) && !isOver(n) && !isUnder(n)))].sort().join(';')].join('|');

// RCTab summary CSV -> { winner, seats, rounds, cands: [{ n, r1, last }] }; general-election reports prefix names
// with the party code ("DEM Robert White"), dropped here as in the results file
const noPartyCode = n => clean(n).replace(/^(DEM|REP|STG|LIB|IND|NPN|SWP)\s+/, '');
function readRcv(f) {
  const rows = csv(text(f));
  const winner = ((rows.find(r => r[0] === 'Winner(s)') || [])[1] || '').split(',').map(noPartyCode).join(', ');
  const seats = num((rows.find(r => r[0] === 'Number to be Elected') || [])[1]);
  const hi = rows.findIndex(r => r[0] === 'Rounds');
  const vcols = rows[hi].map((x, i) => /^Round \d+ Votes$/.test(x) ? i : -1).filter(i => i >= 0);
  const cands = [];
  for (const r of rows.slice(hi + 1)) {
    if (!r[0] || /^(Eliminated|Elected|Active Ballots|Current Round Threshold|Inactive Ballots)/.test(r[0])) continue;
    cands.push({ n: noPartyCode(r[0]), r1: num(r[vcols[0]]), last: num(r[vcols[vcols.length - 1]]) });
  }
  return { winner, seats, rounds: vcols.length, cands };
}
const fmt = n => Number(n).toLocaleString('en-US');

// DCBOE's write-in candidate report (PDF with a text layer, read with pdftotext -table): one row per write-in candidate
// who filed an affirmation, with the office, DCBOE's outcome text and the votes counted for that write-in ("n/a" where a
// candidate on the ballot had more votes; "1+" where DCBOE prints no exact figure). Layouts differ by election:
//   office, name, results, count          (2024 general, 2024 primary, 2025 special, 2026 primary)
//   SMD code or office, name, results, count (2022 general)
//   name, office, party, results, count   (2026 general)
//   candidate, party, contest             (2022 primary: write-in contest winners only, no figures)
// -> [{ office, name, party, count (number | null), countText, text }]
const OFFICE_RE = String.raw`Advisory\s+Neighborhood\s+Commissioner\s+[0-9\/]+[A-Z]\d\d|ANC\s+[0-9\/]+[A-Z]\d\d|[0-9\/]+[A-Z]\d\d|President\s+&\s+Vice\s+President|Presidential\s+Nominee\s+-\s+[A-Z]{3}|Ward\s+\d\s+Member\s+of\s+the\s+(?:State\s+Board\s+of\s+Education|(?:DC\s+)?Council)|Ward\s+\d\s+DC\s+Council\s+-\s+[A-Z]{3}|Delegate\s+to\s+US\s+House\s+of\s+Representatives\s+-\s+[A-Z]{3}|Mayor\s+-\s+[A-Z]{3}|Chairman\s+of\s+the\s+Council\s+-\s+[A-Z]{3}|MAYOR|CHAIR\s+OF\s+THE\s+COUNCIL|AT-LARGE\s+COUNCIL|US\s+REPRESENTATIVE`;
const OFFICE_26 = String.raw`Delegate\s+to\s+the\s+U\.S\.\s+House\s+of\s+Representatives|Mayor\s+of\s+the\s+District\s+of\s+Columbia|Chairman\s+of\s+the\s+Council|At-Large\s+Member\s+of\s+the\s+Council|ANC\s+[0-9\/]+[A-Z]\d\d`;
function readWriteIns(f) {
  const lines = execFileSync('pdftotext', ['-table', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', windowsHide: true }).replace(/\f/g, '\n').replace(/\*\*/g, '').split(/\r?\n/).map(l => l.replace(/\s+$/, '')).filter(l => l.trim());
  const out = [], conts = [];
  const re1 = new RegExp(`^\\s*(${OFFICE_RE})\\s{2,}(.+)$`), re26 = new RegExp(`^\\s*(\\S.*?)\\s{2,}(${OFFICE_26})\\s{2,}(\\S.*?)(?:\\s{2,}(.*))?$`);
  const winners22 = /^CANDIDATE\s+PARTY\s+CONTEST/;
  let mode = null;
  for (const l of lines) {
    if (winners22.test(l.trim())) { mode = 'winners'; continue; }
    if (mode === 'winners') { const m = l.trim().match(/^(.+?)\s{2,}([A-Z]{3})\s{2,}(.+)$/); if (m) out.push({ office: clean(m[3]), name: clean(m[1]), party: m[2], count: null, countText: '', text: 'Write-in contest winner' }); continue; }
    let office, name, party = '', rest;
    let m = l.match(re26);
    if (m) { name = m[1]; office = m[2]; party = clean(m[3]) === 'N/A' ? '' : clean(m[3]); rest = m[4] || ''; }
    else if ((m = l.match(re1))) {
      office = m[1]; const r = m[2];
      // the office cell of a two-line row can print on the row's second line, without the name (2024 general:
      // "Jason Young ... 3" then "Advisory Neighborhood Commissioner 4A07  there is no winner for this contest.")
      if (/^[a-z]/.test(r.trim()) && out.length && !out[out.length - 1].office) { const p = out[out.length - 1]; p.office = clean(office); p.text = clean(p.text + ' ' + r); continue; }
      // names hold at most two spaces in a row ("EVERETTE E. BURWELL,  JR."); three or more end the name cell
      const k = r.search(/\s{3,}|\s{2,}(There|This)\b|\s{2,}(\d+\+?|n\/a)$/);
      name = k >= 0 ? r.slice(0, k) : r; rest = k >= 0 ? r.slice(k) : '';
    } else if ((m = l.match(/^\s{20,}(\S.*?)(?:\s{3,}(\S.*?))?\s+(\d+\+?|n\/a)$/)) && !/^(There|This)\b/.test(m[1])) {
      out.push({ office: '', name: clean(m[1]), party: '', count: /^\d+$/.test(m[3]) ? +m[3] : null, countText: m[3], text: clean(m[2] || '') }); continue;
    } else { if (out.length && !/^(Office|Candidate's\s+Name|All\s+of|Note:|\*\*|District\s+of\s+Columbia|Write-In|Official|Certified|Unofficial|Complete\s+recount|\d+\/\d+\/\d+|\d{4}\s)/i.test(l.trim())) conts.push({ i: out.length, t: clean(l) }); continue; }
    const cm = rest.match(/\s(\d+\+?|n\/a)$/) || (rest.trim().match(/^(\d+\+?|n\/a)$/));
    const countText = cm ? cm[1] : '';
    const text = clean(cm ? rest.slice(0, rest.length - cm[1].length) : rest);
    out.push({ office: clean(office), name: clean(name), party, count: /^\d+$/.test(countText) ? +countText : null, countText, text });
  }
  // wrapped outcome text: a line between rows belongs to the row above when that row's text does not end a sentence,
  // otherwise to the row below
  for (const { i, t } of conts) {
    const above = out[i - 1], below = out[i];
    const startsNew = /^(This|There)\b/.test(t) && !(above && above.text && !/\.$/.test(above.text));
    if (above && (!startsNew || !below)) above.text = clean(above.text + ' ' + t); else if (below) below.text = clean(t + ' ' + below.text);
  }
  // one outcome cell spanning two rows of the same contest (2024 general, 2F08)
  for (let i = 1; i < out.length; i++) {
    const p = out[i - 1], r = out[i];
    if (/^[a-z]/.test(r.text) && p.office === r.office && p.text && !/\.$/.test(p.text)) p.text = r.text = clean(p.text + ' ' + r.text);
  }
  return out;
}
// write-in report office (+ party) -> the key of the contest it belongs to (see contestWiKey)
function wiKey(office, party, isPrimary) {
  const o = clean(office).toUpperCase();
  const pm = o.match(/\s-\s(DEM|REP|STG|LIB)$/); const p = isPrimary ? (pm ? pm[1] : PARTY[party] ? party : '') : '';
  const wm = o.match(/WARD\s+(\d)/);
  let k;
  const anc = o.match(/(\d(?:\/\d)?[A-Z]\d\d)$/);
  if (anc && /^(ADVISORY|ANC|\d)/.test(o)) k = 'ANC|' + anc[1];
  else if (/PRESIDENT/.test(o)) k = 'PRESIDENT';
  else if (/^DELEGATE/.test(o)) k = 'DELEGATE';
  else if (/^MAYOR/.test(o)) k = 'MAYOR';
  else if (/^(CHAIRMAN OF THE COUNCIL|CHAIR OF THE COUNCIL|CHAIR OF DC COUNCIL)/.test(o)) k = 'COUNCIL|Chairman';
  else if (/^AT-LARGE (MEMBER OF THE )?(DC )?COUNCIL/.test(o)) k = 'COUNCIL|At-Large';
  else if (/STATE BOARD OF EDUCATION/.test(o) && wm) k = 'STATE BOARD OF EDUCATION|Ward ' + wm[1];
  else if (/COUNCIL/.test(o) && wm) k = 'COUNCIL|Ward ' + wm[1];
  else if (/^US REPRESENTATIVE/.test(o)) k = 'UNITED STATES REPRESENTATIVE';
  else if (/^CHAIR OF LIB PARTY/.test(o)) k = 'CHAIR';
  else return null;
  return k + '|' + p;
}
const contestWiKey = (cl, party) => (cl.office === 'ADVISORY NEIGHBORHOOD COMMISSIONER' ? 'ANC|' + cl.d : cl.o === 'f' && cl.office === 'PRESIDENT' ? 'PRESIDENT' : cl.o === 'f' ? 'DELEGATE' : cl.office === 'COUNCIL' || cl.office === 'STATE BOARD OF EDUCATION' ? cl.office + '|' + cl.d : cl.d == null ? cl.office : cl.office + '|' + cl.d) + '|' + (party || '');

const b = builder(st), checks = [], sources = {}, notes = [];
const list = apiJson(SITE + '/electionResults/getElectionResultsId', 'api/elections.json');
const elections = list.filter(e => +e.ElectionDate.slice(0, 4) >= 2016).sort((a, z) => a.ElectionDate.localeCompare(z.ElectionDate));
for (const e of elections) {
  const info = apiJson(SITE + '/electionResults/getElectionInfo/' + e.UrlText, 'api/' + e.UrlText + '.json');
  const y = +e.ElectionDate.slice(0, 4), [, mo, da] = e.ElectionDate.slice(0, 10).split('-').map(Number);
  const el = `${MONTHS[mo - 1]} ${da}, ${y} ${clean(info.ElectionName)}`;
  const status = /unofficial/i.test(info.ElectionResultsTypeName) ? 'unofficial' : 'official';
  const isPrimary = info.ElectionCode === 'P', isSpecialEl = /special/i.test(info.ElectionName);
  const src = { url: info.CsvLink, label: `DCBOE ${el} ${info.ElectionResultsTypeName} (precinct CSV)` };
  (sources[y] ||= []).push({ label: src.label, url: info.CsvLink }, { label: `DCBOE ${el} ${info.ElectionResultsTypeName} (XML)`, url: info.XmlLink });
  const { contests, ballots } = readCsv(get(st, info.CsvLink));
  const xml = readXml(get(st, info.XmlLink)).filter(x => !isStatContest(x.raw));
  // ranked-choice tabulation (2026 on): DCBOE's certified RCTab report per tabulated contest, published beside the
  // results (latest "Certified RCV Results" release); its "Number to be Elected" is the contest's seat count
  const rcv = [];
  if (info.IsRCV) {
    const disp = (info.RCVPublishedDisplayNames || []).find(n => /^Certified/i.test(n));
    if (!disp) throw new Error(`${el}: ranked-choice election without a certified ranked-choice release`);
    for (const s of apiJson(`${SITE}/RCV/GetContestStats/${e.UrlText}?displayName=${encodeURIComponent(disp)}`, `api/rcv-${e.UrlText}.json`)) {
      const url = SITE + s.DetailedReportUrl;
      sources[y].push({ label: `DCBOE ${el} ${disp}: ${s.OfficeName}`, url });
      const r = readRcv(get(st, url, 'rcv/' + e.UrlText + '-' + s.ContestNumber + '.csv'));
      if (r.seats !== s.SeatCount) throw new Error(`${el} ${s.OfficeName}: seat count ${s.SeatCount} vs report ${r.seats}`);
      rcv.push({ s, r, disp });
    }
  }
  const rcvSeats = new Map(rcv.map(({ s, r }) => [String(s.ContestNumber), r.seats]));
  // write-in candidate report (2022 on), grouped by contest
  const wiBy = new Map(); let wiStatus = 'official';
  if (info.WriteInCandidateFileName) {
    const url = SITE + '/Downloads/Reports/' + info.WriteInCandidateFileName;
    wiStatus = /unofficial/i.test(info.WriteInCandidateFileName) ? 'unofficial' : 'official';
    sources[y].push({ label: `DCBOE ${el} write-in candidate report${wiStatus === 'unofficial' ? ' (Unofficial Results)' : ''}`, url });
    for (const r of readWriteIns(get(st, url))) {
      const k = wiKey(r.office, r.party, isPrimary);
      if (process.env.DC_WI) console.log(el, '|', k, '|', JSON.stringify(r));
      if (!k) throw new Error(`${el}: write-in report office not mapped: ${r.office}`);
      (wiBy.get(k) || wiBy.set(k, []).get(k)).push(r);
    }
  }

  // pair XML contests with CSV contests: by contest id where the XML carries one (2016), else by signature, in order
  const xmlBySig = new Map();
  for (const x of xml) { const k = x.id != null ? 'id:' + x.id : sig(x.raw, isPrimary ? contestParty(x.raw, x.rows) : null, x.rows); (xmlBySig.get(k) || xmlBySig.set(k, []).get(k)).push(x); }

  // pair each CSV contest with its XML contest; a contest whose candidate names differ between the two files is paired
  // by name + party when that is unique among the unpaired ones
  const sorted = [...contests.values()].sort((a, z) => +a.num - +z.num), pair = new Map();
  for (const c of sorted) {
    const k = xml[0] && xml[0].id != null ? 'id:' + c.num : sig(c.raw, isPrimary ? contestParty(c.raw, c.rows) : null, c.rows);
    const xs = xmlBySig.get(k); if (xs && xs.length) pair.set(c, xs.shift());
  }
  const leftX = [...xmlBySig.values()].flat();
  for (const c of sorted.filter(c => !pair.has(c))) {
    const p = isPrimary ? contestParty(c.raw, c.rows) : null;
    const m = leftX.filter(x => x.raw.toUpperCase() === clean(c.raw).toUpperCase() && (!isPrimary || contestParty(x.raw, x.rows) === p));
    const others = sorted.filter(o => o !== c && !pair.has(o) && clean(o.raw).toUpperCase() === clean(c.raw).toUpperCase() && (!isPrimary || contestParty(o.raw, o.rows) === p));
    if (m.length === 1 && !others.length) { pair.set(c, m[0]); leftX.splice(leftX.indexOf(m[0]), 1); }
  }
  for (const x of leftX) checks.push({ what: `${y} ${el} XML contest ${x.raw} present in the precinct CSV`, ours: 0, official: 1 });

  const seen = new Map();
  for (const c of sorted) {
    const party = isPrimary ? contestParty(c.raw, c.rows) : null;
    const x = pair.get(c);
    // a candidate printed differently in the two files (the 2018 primary CSV pads "Renée J. Johnson" with a stray
    // "P"): when the CSV name is the XML name plus trailing characters and the votes agree, use the XML report's
    // spelling and say so in the notes
    if (x) {
      const ct = tally(c.rows), xt = tally(x.rows);
      for (const n of ct.cands.keys()) {
        if (xt.cands.has(n)) continue;
        const hit = [...xt.cands.keys()].filter(k => !ct.cands.has(k) && n.startsWith(k + ' ') && xt.cands.get(k) === ct.cands.get(n));
        if (hit.length !== 1) continue;
        const xname = x.rows.find(r => r.cand.toUpperCase() === hit[0]).cand;
        const cname = c.rows.find(r => r.cand.toUpperCase() === n).cand;
        for (const r of c.rows) if (r.cand.toUpperCase() === n) r.cand = xname;
        notes.push({ y, text: `${el}, ${stripPrefix(c.raw)}: the precinct CSV prints the candidate as "${cname}", the XML report as "${xname}" (same votes, ${fmt(xt.cands.get(hit[0]))}); shown as "${xname}".` });
      }
    }
    const wards = new Set(c.rows.map(r => r.ward));
    const name = stripPrefix(c.raw);
    let cl = classify(name, wards.size === 1 ? [...wards][0] : null);
    if (!cl) { if (!party) throw new Error(`${el}: unclassified contest ${c.raw}`); cl = partyOffice(name); }
    // sp: every contest of a DCBOE "Special Election"; in the June 16, 2026 "Primary and Special Election" the one
    // candidate contest with no party is the special (DCBOE's certified ranked-choice report names it "AT LARGE SPECIAL")
    const sp = isSpecialEl && (!/primary/i.test(info.ElectionName) || (!party && cl.o !== 'b'));
    const primary = party ? PARTY[party] : null;
    const key = [y, el, cl.o, cl.office, cl.d, cl.jur, sp, primary].join('|');
    if (seen.has(key)) throw new Error(`${el}: contests ${seen.get(key)} and ${c.num} both map to ${key}`);
    seen.set(key, c.num);
    const t = tally(c.rows);
    // seats: (candidate votes + write-ins + over + under) / ballots cast in the contest's precincts (the party's
    // ballots in a party primary), all from the same file: under votes are counted per seat, so this is 1 for a
    // single-seat contest, 2 for the general-election at-large council seats, 2 for the Democratic ward committee
    // seats and 7 for its at-large committee seats (2026). The 2020 files do not count every ballot's under votes
    // (ratios run 0.9 for single-seat contests and 1.55 for the at-large council seats), and rounding still gives 1 and
    // 2. Advisory Neighborhood Commissioners: 1, each contest is a single-member district (DCBOE's 2016 and 2018 files
    // print it in the contest name, "ANC - 1A01 SINGLE MEMBER DISTRICT"); an SMD covers part of a precinct, so its
    // ballots cannot be taken from the precinct rows.
    const precs = new Set(c.rows.map(r => r.prec));
    let bal = 0; for (const p of precs) bal += (ballots[p] || {})[party || 'ALL'] || 0;
    const tot = [...t.cands.values()].reduce((a, v) => a + v, 0) + t.w + t.over + t.under;
    const isAnc = cl.office === 'ADVISORY NEIGHBORHOOD COMMISSIONER';
    // A ranked-choice contest (2026 on) counts one under vote per ballot, not per seat: its seats are the RCTab report's.
    const ratio = bal ? tot / bal : 1, mag = rcvSeats.get(c.num) || (cl.o === 'b' || isAnc ? 1 : Math.max(1, Math.round(ratio)));
    if (process.env.DC_DEBUG && !rcvSeats.has(c.num) && cl.o !== 'b' && !isAnc && Math.abs(ratio - mag) > 0.1) console.warn(`${el} #${c.num} ${c.raw}: votes/ballots ${ratio.toFixed(3)} -> ${mag}`);
    // named write-ins: the write-in report's figures are part of the contest's write-in total, so each counted write-in
    // candidate ships as a candidate and the write-in total keeps only the remainder
    const wk = contestWiKey(cl, party), wrows = wiBy.get(wk) || [];
    wiBy.delete(wk);
    const counted = wrows.filter(r => r.count != null), named = counted.reduce((a, r) => a + r.count, 0);
    const useNamed = counted.length && named <= t.w;
    for (const r of c.rows) {
      if (isOver(r.cand) || isUnder(r.cand)) continue;
      const w = isWrite(r.cand);
      if (w && useNamed) continue;
      b.add({ y, el, status, o: cl.o, office: cl.office, d: cl.d, jur: cl.jur, sp, primary, mag, name: r.cand, party: cl.o === 'b' ? '' : candParty(r.party), votes: r.votes, writein: w, src });
    }
    if (useNamed) {
      const add = (name, party, votes, writein) => b.add({ y, el, status, o: cl.o, office: cl.office, d: cl.d, jur: cl.jur, sp, primary, mag, name, party, votes, writein, src });
      for (const r of counted) add(r.name, r.party, r.count, false);
      add('Write-in', '', t.w - named, true);
    }
    if (wrows.length) {
      const what = cl.office === 'ADVISORY NEIGHBORHOOD COMMISSIONER' ? 'ANC ' + cl.d : stripPrefix(c.raw);
      notes.push({ y, text: `${el}, ${what}${primary ? ` (${primary} primary)` : ''}: DCBOE write-in candidate report${wiStatus === 'unofficial' ? ' (labeled Unofficial Results)' : ''}: ` + wrows.map(r => `${r.name}${r.countText && r.countText !== 'n/a' ? ' ' + r.countText : ''}${r.text ? ` ("${r.text}")` : ''}`).join('; ') + '.' + (useNamed ? ' The counted write-in candidates are listed with the contest\'s candidates; the write-in total shown is the remainder.' : counted.length ? ` The report's figures (${fmt(named)}) exceed the results file's write-in total (${fmt(t.w)}), so they are not listed as candidates.` : '') });
    }
    // checks against the XML report
    const label = `${y} ${el} #${c.num} ${c.raw}`;
    if (!x) { checks.push({ what: `${label}: present in the XML report`, ours: 1, official: 0 }); continue; }
    const o = tally(x.rows);
    for (const [n, v] of t.cands) checks.push({ what: `${label}: ${n}`, ours: v, official: o.cands.has(n) ? o.cands.get(n) : null });
    for (const n of o.cands.keys()) if (!t.cands.has(n)) checks.push({ what: `${label}: ${n} (in XML only)`, ours: null, official: o.cands.get(n) });
    checks.push({ what: `${label}: write-in`, ours: t.w, official: o.w });
    checks.push({ what: `${label}: over votes`, ours: t.over, official: o.over });
    checks.push({ what: `${label}: under votes`, ours: t.under, official: o.under });
    const sum = z => [...z.cands.values()].reduce((a, v) => a + v, 0) + z.w;
    checks.push({ what: `${label}: contest total`, ours: sum(t), official: sum(o) });
  }

  // ranked-choice tabulation notes (2026 on)
  for (const [k, rows] of wiBy) console.warn(`${el}: write-in report rows with no contest in the results file: ${k} ${rows.map(r => r.name).join(', ')}`);
  // The contest itself ships with the first-choice totals of the certified results file (checked against the XML);
  // the certified ranked-choice tabulation is quoted in the notes: rounds, winner(s), final round, and every candidate
  // whose round-1 figure in the RCTab report differs from the results file.
  for (const { s, r, disp } of rcv) {
    const c = contests.get(String(s.ContestNumber)), t = c ? tally(c.rows) : null;
    const diffs = r.cands.filter(k => !isWrite(k.n) && t && t.cands.get(k.n.toUpperCase()) !== k.r1).map(k => `${k.n} ${fmt(k.r1)} (results file ${t.cands.has(k.n.toUpperCase()) ? fmt(t.cands.get(k.n.toUpperCase())) : 'not listed'})`);
    const wk = r.cands.find(k => isWrite(k.n)); if (wk && t && wk.r1 !== t.w) diffs.push(`Write-in ${fmt(wk.r1)} (results file ${fmt(t.w)})`);
    const lead = t && [...t.cands.entries()].sort((a, z) => z[1] - a[1])[0];
    const upset = lead && r.seats === 1 && lead[0] !== r.winner.toUpperCase() ? ` The winner of the tabulation is not the leader on first choices in the results file (${lead[0]}).` : '';
    notes.push({ y, text: `${el}, ${stripPrefix(s.OfficeName)}${s.OfficeName !== stripPrefix(s.OfficeName) ? ` (${PARTY[s.OfficeName.slice(0, 3)]} primary)` : ''}: ranked-choice tabulation (DCBOE "${disp}"), ${r.seats} seat${r.seats > 1 ? 's' : ''}, ${r.rounds} round${r.rounds > 1 ? 's' : ''}; elected ${r.winner}. Final round: ${r.cands.filter(k => k.last > 0).sort((a, z) => z.last - a.last).map(k => `${k.n} ${fmt(k.last)}`).join(', ')}.` + upset + (diffs.length ? ` Round 1 of the ranked-choice report differs from the first-choice totals in the certified results file: ${diffs.join('; ')}.` : '') });
  }
}
write(st, { authority: 'District of Columbia Board of Elections', sources, contests: b.contests(), checks, notes });
