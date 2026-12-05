'use strict';
// Vermont: Secretary of State Elections Database (electionarchive.vermont.gov, the "Election Results Archive" linked from the
// SoS elections results page). Every contest the archive holds for 2016-2026 ships: general elections, the August party
// primaries (Democratic, Republican, Progressive), the March presidential primaries, every office (federal, statewide,
// legislature, county offices) and the statewide ballot questions (constitutional amendments).
// One CSV per contest: a district (or statewide) total row, then one row per city/town (and precinct rows nested under some
// towns). Contests are built by summing the city/town rows; every candidate, the write-ins and the total votes cast are
// checked against the district/statewide total row the same file states.
// Contest ids, election names, seat counts, primary party, special-election and official flags come from the archive's own
// search API (cached in RAW/VT/search_*.json, events.json, ballot_questions.json).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, text, csv, xlsx, pdf, num, builder, write } = require('../lib');
const ST = 'VT';
const b = builder(ST), checks = [], sources = {}, notes = [];
const FROM = 2016, TO = 2026;
const API = 'https://electionarchive.vermont.gov/api/graphql_pr';
const SITE = 'https://electionarchive.vermont.gov/';
const EXEC = /^(Governor|Lieutenant Governor|State Treasurer|Secretary of State|Auditor of Accounts|Attorney General)$/;
const FED = /^(President|U\.S\. Senate|Representative to Congress)$/;
const COUNTY = /^(Probate Judge|Assistant Judge|State's Attorney|Sheriff|High Bailiff)$/;

// one POST to the archive's GraphQL API, cached once in RAW/VT/{name}
function gql(name, query, variables) {
  const f = path.join(RAW, ST, name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const bf = f + '.body'; fs.writeFileSync(bf, JSON.stringify({ query, variables }));
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '120', '-H', 'content-type: application/json', '-H', 'X-Elstats-Tenant: vt2', '--data-binary', '@' + bf, '-o', f, API], { windowsHide: true });
    fs.unlinkSync(bf);
  }
  const j = JSON.parse(text(f)); if (!j.data) { fs.unlinkSync(f); throw new Error(`archive query ${name} failed: ${JSON.stringify(j.errors)}`); }
  return j.data;
}
const FIELDS = 'id isSpecial isOfficial nSeats status primaryParty { name } eventTypeDisplayName office { name } division { displayName } event { id startDate isSpecial } ballotQuestion { type { name } questionText questionNumber }';
const filters = extra => ({ global: { years: { from: FROM, to: TO } }, specialElectionsOnly: false, voterStats: false, stages: [], ...extra });

// the archive's names for its elections ("2024 Aug 13 - Primary Election")
const events = new Map(gql(`events_${FROM}-${TO}.json`, 'query Q($f: SearchFilters!) { searchSuggestions(filters: $f) { events { id name group count } } }',
  { f: filters({ contests: { candidates: [], divisions: [], offices: [] } }) }).searchSuggestions.events.map(e => [String(e.id), e.name]));
// every candidate contest, paged 500 at a time until a short page
const list = [];
for (let page = 1; ; page++) {
  const rs = gql(`search_${FROM}-${TO}_p${page}.json`, `query Q($f: SearchFilters!, $p: Pagination!) { search(filters: $f, pagination: $p) { results { ${FIELDS} } } }`,
    { f: filters({ contests: { candidates: [], divisions: [], offices: [] } }), p: { page, size: 500 } }).search.results;
  list.push(...rs); if (rs.length < 500) break;
}
// the statewide ballot questions (a separate search in the archive)
list.push(...gql(`ballot_questions_${FROM}-${TO}.json`, `query Q($f: SearchFilters!, $p: Pagination!) { search(filters: $f, pagination: $p) { results { ${FIELDS} } } }`,
  { f: filters({ ballotQuestions: { text: '', types: [], number: '', divisions: [] } }), p: { page: 1, size: 500 } }).search.results);
if (new Set(list.map(r => r.id)).size !== list.length) throw new Error('duplicate contest ids in archive search');

// Recounts. The SoS publishes recount results for some general-election contests (linked from its Elections Results page);
// the Elections Database keeps the election-night figures for these. The recount figures supersede them: each recounted
// candidate ships with the recount figure and a note quotes both. Write-ins are not in the recount files and stay as the
// database has them.
const RC = 'https://outside.vermont.gov/dept/sos/Elections_Division/election_info_resources/elections_results_data/';
const RECOUNTS = { 2018: '2018_general_election_recount_results.xlsx', 2022: '2022_general_election_recount_results.xlsx', 2024: '2024_general_election_recount_results.xlsx', 2026: '2026_general_election_recount_results.pdf' };
const nm = s => String(s).toUpperCase().replace(/"[^"]*"/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
// section title as printed in the recount file -> the database's office / district or county
function recountContest(t) {
  let m;
  if ((m = /^House of Representatives\s*-\s*(.+)$/i.exec(t))) return { office: 'STATE REPRESENTATIVE', d: m[1].trim().replace(/-(\d+)$/, ' $1') };
  if ((m = /^(\w[\w ]*? County) (Probate Judge|State's Attorney|Sheriff|High Bailiff|Assistant Judge)$/i.exec(t))) return { office: m[2].toUpperCase(), jur: m[1] };
  if ((m = /^(\w[\w ]*?) County State Senate$/i.exec(t))) return { office: 'STATE SENATE', d: m[1] };
  throw new Error('unrecognized recount contest ' + t);
}
const recounts = new Map();
for (const [y, file] of Object.entries(RECOUNTS)) {
  const f = get(ST, RC + file);
  // rows: [title] / [Candidate, Election Night Result, Recount Result(s), Winner] / [name, night, recount, X] ...
  const rows = /\.pdf$/.test(file)
    ? pdf(f).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => { const m = /^(.+?)\s+([\d,.]+)\s+([\d,.]+)(?:\s+X)?$/.exec(l); return m ? [m[1], m[2], m[3]] : [l]; })
    : Object.values(xlsx(f))[0].filter(r => r.some(v => v !== '')).map(r => r.filter((v, i) => i < 3 || v !== '').map(String));
  let cur = null;
  for (const r of rows.slice(1)) {
    if (/^Candidate\b/i.test(r[0])) continue;
    if (r.length === 1 || r.slice(1).every(v => v === '')) { const c = recountContest(r[0].trim()); cur = new Map(); recounts.set([y, c.office, c.d || null, c.jur || null].join('|'), { cand: cur, title: r[0].trim(), used: false }); continue; }
    cur.set(nm(r[0]), { name: r[0].trim(), night: r[1], votes: num(r[2]) });
  }
  sources[y] = sources[y] || new Map();
  sources[y].set('recount', { label: `Vermont Secretary of State, ${y} General Election Recount Results`, url: RC + file });
}

// 2020 Governor: the certified Official Report of the Canvassing Committee (United States and Vermont Statewide Offices,
// General Election, November 3, 2020) differs by one vote from the Elections Database for two lines. The canvass is the
// certified document, so where it differs its figure ships and a note quotes both.
const CANVASS_2020 = RC + '2020_general_election_official_report_canvassing_committee_united_states_vermont_statewide_offices.pdf';
const canvass2020Gov = (() => {
  const lines = pdf(get(ST, CANVASS_2020)).split(/\r?\n/), m = new Map();
  const i = lines.findIndex(l => /\bFor GOVERNOR\s*/.test(l)); if (i < 0) throw new Error('2020 canvass: no Governor section');
  for (const l of lines.slice(i + 1)) { if (/Total votes counted/i.test(l)) break; const x = /^\s+([A-Za-z][A-Za-z .'-]*?)\*?\s{2,}([\d,]+)/.exec(l); if (x) m.set(/^Write-In$/i.test(x[1]) ? 'WRITE-INS' : nm(x[1]), num(x[2])); }
  return m;
})();
// a candidate's figure in the SoS 2020 General Election winner listing (xlsx), a second official document
const WL2020 = RC + '2020_general_election_winner_listing.xlsx';
const wl2020 = (() => {
  const rows = Object.values(xlsx(get(ST, WL2020)))[0], h = rows[0].map(String), c = n => h.indexOf(n);
  return (office, district, name) => {
    const r = rows.filter(r => r[c('Office Name')] === office && String(r[c('District')]) === district && nm(r[c('Ballot Name')]) === nm(name));
    if (r.length !== 1) throw new Error(`2020 winner listing: ${r.length} rows for ${office} ${district} ${name}`);
    return num(r[0][c('Vote Cast')]);
  };
})();

for (const r of list) {
  const y = +r.event.startDate.slice(0, 4);
  const el = events.get(r.event.id); if (!el) throw new Error('unknown event ' + r.event.id);
  // the archive's primary contests carry the party whose primary it is ("Democratic", "Republican", "Progressive")
  const primary = r.primaryParty ? r.primaryParty.name : null;
  // the archive's own special-election flag (contest or event); none is set for 2016-2026, kept so any later one ships as sp
  const sp = !!(r.isSpecial || r.event.isSpecial);
  const status = r.isOfficial === false ? 'unofficial' : 'official';
  const on = r.office && r.office.name, dn = r.division && r.division.displayName || '';
  let o, office, d = null, jur = null;
  if (r.ballotQuestion) { o = 'b'; office = r.ballotQuestion.type.name; d = `${r.ballotQuestion.questionNumber}: ${r.ballotQuestion.questionText}`; }
  else if (on === 'State Senate') { o = 'u'; office = 'STATE SENATE'; d = dn.replace(/\s+State Senate District$/, ''); }
  else if (on === 'State Representative') { o = 'l'; office = 'STATE REPRESENTATIVE'; d = dn.replace(/\s+State House District$/, ''); }
  else if (EXEC.test(on || '')) { o = 'x'; office = on; }
  else if (FED.test(on || '')) { o = 'f'; office = on; }
  else if (COUNTY.test(on || '')) { o = 'k'; office = on; jur = dn; } // county offices; the division is the county as printed
  else throw new Error(`unhandled office ${on} (${dn}) in contest ${r.id}`);
  // seats: the archive's nSeats for the contest (2 for assistant judge, 1-6 for senate districts, 1-2 for house districts)
  const mag = r.nSeats || 1;
  const url = `${SITE}api/download_contest/${r.id}_table.csv?split_party=false`;
  const src = { url, label: `Vermont SoS Elections Database, ${el}${primary ? ` (${primary})` : ''}, ${on || office}${d ? ' ' + d : ''}${jur ? ' ' + jur : ''}` };
  (sources[y] = sources[y] || new Map()).set(el, { label: `Vermont Secretary of State, Elections Database: ${el}, results by contest (city/town), one CSV per contest`, url: SITE });
  const f = get(ST, url, `${y}/${r.id}.csv`);
  const raw = text(f); if (!/^,,/.test(raw)) { fs.unlinkSync(f); throw new Error(`contest ${r.id}: download is not a results table`); }
  const rows = csv(raw).filter(x => x.length > 2);
  const head = rows[0], parties = rows[1];
  const col = n => head.indexOf(n);
  const wiC = col('Write-Ins'), tvC = col('Total Votes Cast');
  const candCols = head.map((h, i) => i).filter(i => i >= 2 && i < (wiC >= 0 ? wiC : tvC));
  const totRows = rows.filter(x => x[0] && !/^(City\/Town|Precinct)$/.test(x[0]) && x !== head && x !== parties);
  if (totRows.length !== 1) throw new Error(`${y} ${r.id}: expected one total row, found ${totRows.length}`);
  const tot = totRows[0], towns = rows.filter(x => x[0] === 'City/Town');
  const base = { y, el, status, o, office, d, jur, sp, primary, mag, src };
  // fusion: VT reports one count per candidate; label the candidate with the first-listed party ("Democratic/Progressive").
  // Primary files leave the party row blank for some contests: the candidate runs in that party's primary.
  const partyAt = i => String(parties[i] || primary || '').split('/')[0];
  const rc = !primary && /General/.test(el) && recounts.get([y, office.toUpperCase(), d, jur].join('|'));
  if (rc) {
    rc.used = true;
    const diff = [], fmt = n => n.toLocaleString('en-US');
    for (const i of candCols) {
      const e = rc.cand.get(nm(head[i])); if (!e) throw new Error(`${y} recount ${rc.title}: no recount figure for ${head[i]}`);
      b.add({ ...base, name: head[i], party: partyAt(i), votes: e.votes });
      if (e.votes !== num(tot[i])) diff.push(`${head[i]} ${fmt(num(tot[i]))} in the Elections Database, ${fmt(e.votes)} in the recount`);
    }
    const where = `${on} ${d || jur}`;
    notes.push({ y, text: `${where} was recounted. The Secretary of State's ${y} General Election Recount Results (${RECOUNTS[y]}) supersede the Elections Database's figures${diff.length ? ': ' + diff.join('; ') : ', which they match'}. The recount figures are shown.` });
    if (rc.cand.size !== candCols.length) throw new Error(`${y} recount ${rc.title}: ${rc.cand.size} candidates vs ${candCols.length} in the database`);
  }
  // lines where the certified 2020 canvass differs from this file: the canvass figure ships, once, in place of the town rows
  const fixed = new Map();
  if (y === 2020 && on === 'Governor' && !primary) {
    const diff = [], fmt = n => n.toLocaleString('en-US');
    for (const [i, key, label] of [...candCols.map(i => [i, nm(head[i]), head[i]]), [wiC, 'WRITE-INS', 'write-ins']]) {
      const v = canvass2020Gov.get(key); if (v == null) throw new Error('2020 canvass: no Governor figure for ' + label);
      if (v !== num(tot[i])) { fixed.set(i, v); diff.push(`${label} ${fmt(num(tot[i]))} in the Elections Database, ${fmt(v)} in the canvass report`); }
    }
    for (const [i, v] of fixed) b.add({ ...base, name: i === wiC ? 'Write-Ins' : head[i], party: partyAt(i), votes: v, writein: i === wiC });
    if (diff.length) notes.push({ y, text: `Governor: the certified Official Report of the Canvassing Committee, United States and Vermont Statewide Offices, General Election, November 3, 2020, differs from the Elections Database: ${diff.join('; ')}. The Secretary of State's 2020 General Election winner listing (2020_general_election_winner_listing.xlsx) gives David Zuckerman ${fmt(wl2020('GOVERNOR', '', 'DAVID ZUCKERMAN'))}. The canvass figures are shown.` });
  }
  const sums = new Map(); let wsum = 0, tvsum = 0;
  for (const t of towns) {
    for (const i of candCols) {
      if (!rc && !fixed.has(i)) b.add({ ...base, name: head[i], party: partyAt(i), votes: t[i] || 0 });
      sums.set(i, (sums.get(i) || 0) + num(t[i] || 0));
    }
    if (wiC >= 0) { if (!fixed.has(wiC)) b.add({ ...base, name: 'Write-Ins', votes: t[wiC] || 0, writein: true }); wsum += num(t[wiC] || 0); }
    tvsum += num(t[tvC] || 0);
  }
  // a contest with no town rows (none at present) still ships, from its total row
  if (!towns.length) {
    if (!rc) for (const i of candCols) b.add({ ...base, name: head[i], party: partyAt(i), votes: tot[i] || 0 });
    if (wiC >= 0) b.add({ ...base, name: 'Write-Ins', votes: tot[wiC] || 0, writein: true });
  }
  const lab = `${y} ${el.replace(/^\d{4} /, '')}${primary ? ' ' + primary : ''}: ${office}${d ? ' ' + d : ''}${jur ? ' ' + jur : ''}`;
  if (!towns.length) continue;
  for (const i of candCols) checks.push({ what: `${lab}: ${head[i]}`, ours: sums.get(i) || 0, official: num(tot[i]) });
  if (wiC >= 0) checks.push({ what: `${lab}: write-ins`, ours: wsum, official: num(tot[wiC]) });
  checks.push({ what: `${lab}: total votes cast`, ours: [...sums.values()].reduce((a, v) => a + v, 0) + wsum, official: num(tot[tvC]) });
  checks.push({ what: `${lab}: total votes cast (town rows)`, ours: tvsum, official: num(tot[tvC]) });
}

for (const r of recounts.values()) if (!r.used) throw new Error('recount not matched to a database contest: ' + r.title);

// 2018 Republican primary runoff, Chittenden 9-2 (Sep 10, 2018). Not in the Elections Database; the SoS links the Town of
// Colchester's signed "Official Results, Vermont Primary Runoff Election, Republican Party" (a scanned PDF) from its Elections
// Results page. Transcribed into RAW/VT/transcribed/ with its page number; checked against the scan's own Total Votes Cast.
{
  const url = RC + '2018_vermont_primary_runoff_election_republican_party_official_results.pdf';
  get(ST, url); // the scan itself, kept beside the transcription
  const rows = csv(text(path.join(RAW, ST, 'transcribed', '2018_primary_runoff_republican_chittenden_9-2.csv'))).slice(1).filter(r => r.length > 4);
  const src = { url, label: 'Town of Colchester, Official Results, Vermont Primary Runoff Election, Republican Party, September 10, 2018, Chittenden 9-2 District (scan, page 1)' };
  // mag 1: one nomination was at stake; the scan's two candidate counts sum exactly to its Total Votes Cast (303 + 29 = 332),
  // i.e. one vote per ballot
  const base = { y: 2018, el: '2018 Sep 10 - Primary Runoff Election', o: 'l', office: 'STATE REPRESENTATIVE', d: rows[0][1], primary: 'Republican', runoff: true, mag: 1, src };
  let sum = 0, total = null;
  for (const r of rows) { if (/^Total Votes Cast$/i.test(r[3])) total = num(r[4]); else { b.add({ ...base, name: r[3], party: 'Republican', votes: r[4] }); sum += num(r[4]); } }
  checks.push({ what: '2018 Sep 10 - Primary Runoff Election Republican: STATE REPRESENTATIVE Chittenden 9-2: total votes cast', ours: sum, official: total });
  notes.push({ y: 2018, text: 'Read from the scanned Town of Colchester Official Results of the Vermont Primary Runoff Election, Republican Party, September 10, 2018, Chittenden 9-2 District (State Representative).' });
  sources[2018].set('runoff', { label: src.label, url });
}

// 2024 General Election: Justices of the Peace and town/city ballot questions. These are not in the Elections Database; the
// SoS 2024 General Election winner listing (xlsx) has them on its "JPs" and "Muni Questions" sheets, with every candidate /
// choice and its votes for the town or city. No totals are stated there, so these carry no checks.
{
  const url = RC + '2024_general_election_winner_listing.xlsx';
  const wb = xlsx(get(ST, url));
  const el = [...events.values()].find(n => /^2024 Nov \d+ - General Election$/.test(n));
  const label = 'Vermont Secretary of State, 2024 General Election winner listing (xlsx)';
  const jp = wb.JPs, h = jp[0].map(String);
  const C = n => { const i = h.indexOf(n); if (i < 0) throw new Error('2024 winner listing JPs: no column ' + n); return i; };
  const [cOff, cDist, cParty, cVotes, cWin, cName] = ['Office Name', 'District', 'Party Name', 'Vote Cast', 'Winner', 'Ballot Name'].map(C);
  const rows = jp.slice(1).filter(r => r[cOff]);
  // seats: the number of candidates the listing marks as winners in the town (JP seats per town are set by population)
  const seats = new Map(); for (const r of rows) if (r[cWin] === 'Y') seats.set(r[cDist], (seats.get(r[cDist]) || 0) + 1);
  for (const r of rows) {
    if (!/^JUSTICE OF THE PEACE$/i.test(r[cOff])) throw new Error('2024 winner listing JPs: unexpected office ' + r[cOff]);
    b.add({ y: 2024, el, o: 'k', office: 'Justice of the Peace', jur: String(r[cDist]), mag: seats.get(r[cDist]) || 1, name: r[cName], party: r[cParty], votes: r[cVotes], src: { url, label: `${label}, JPs sheet, ${r[cDist]}` } });
  }
  const mq = wb['Muni Questions'], mh = mq[0].map(String);
  const M = n => { const i = mh.indexOf(n); if (i < 0) throw new Error('2024 winner listing Muni Questions: no column ' + n); return i; };
  const [mDist, mQ, mVotes, mChoice] = ['District', 'Question', 'Vote Cast', 'Prevailing Vote'].map(M);
  for (const r of mq.slice(1).filter(r => r[mDist])) {
    // the question as printed (its first line; a few run to several paragraphs of charter text)
    const q = String(r[mQ]).split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
    b.add({ y: 2024, el, o: 'b', office: 'Municipal Question', jur: String(r[mDist]), d: q, name: r[mChoice], votes: r[mVotes], src: { url, label: `${label}, Muni Questions sheet, ${r[mDist]}` } });
  }
  sources[2024].set('winner listing', { label, url });
}

// 2026 General Election: Justices of the Peace and town/city/school ballot questions. Not in the Elections Database; the SoS
// 2026 General Election winner listing (a PDF, the only form published) carries them after the county offices. Read with
// pdftotext -raw (one record per candidate / answer). No totals are stated, so these carry no checks. Seats per town: the winners the
// listing marks with a check mark in the town.
{
  const url = RC + '2026_general_election_winner_listing.pdf';
  const el = events.get('327');
  const lines = execFileSync('pdftotext', ['-raw', '-enc', 'UTF-8', get(ST, url), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/).map(l => l.trim());
  const label = 'Vermont Secretary of State, 2026 General Election winner listing (PDF)';
  // drop each page's header and footer
  // the listing prints a check mark before each winner (alone on its line when the name wraps)
  const body = [], won = new Set(); let pend = false;
  for (let l of lines) {
    if (/^✔/.test(l)) { l = l.replace(/^✔\s*/, ''); pend = true; }
    if (l && pend) { won.add(body.length); pend = false; }
    if (/^Office of the Secretary of State \|/.test(l) || /^\d+\/\d+\/\d{4} Page \d+ of \d+$/.test(l) || /^WINNER LISTING$/.test(l) || /^Election Name:/.test(l) || /^Winner Name on Ballot/.test(l) || !l) continue;
    body.push(l);
  }
  const jpAt = body.indexOf('JUSTICE OF THE PEACE'); if (jpAt < 0) throw new Error('2026 winner listing: no JP section');
  const VOTE = /(?:^|\s)([\d,]+) (\d+\.\d+)%$/;

  const PARTY = /\b(REPUBLICAN|DEMOCRATIC|INDEPENDENT|UNKNOWN|PROGRESSIVE|LIBERTARIAN|DEM\/PROG|DEM\/REP|REP\/DEM)\b/;
  // JP records: name, party, town, address (first line with a digit), optional phone, votes. A few records carry only name,
  // town and votes (no party, no address); their town is matched against the towns of the other records.
  const yesAt = body.findIndex((l, i) => i > jpAt && /^(YES|NO)(\s|$)/.test(l));
  let k = yesAt; while (k > jpAt && !VOTE.test(body[k - 1])) k--; // the section's last record ends at the last votes line before the first answer
  const raw = []; let buf = [], start = 0;
  for (let i = jpAt + 1; i < k; i++) { const l = body[i]; if (!buf.length) start = i; buf.push(l); if (VOTE.test(l)) { buf.win = won.has(start); raw.push(buf); buf = []; } }
  if (buf.length) throw new Error('2026 JP section ended mid-record: ' + buf.join(' / '));
  // the PDF wraps a few long town names mid-word ("LONDONDERR Y"): a one- or two-letter tail rejoins its word
  const fixTown = t => t.replace(/(\S{6,}) ([A-Z]{1,2})$/, '$1$2');
  const jps = [], bare = [];
  for (const r of raw) {
    const m = VOTE.exec(r[r.length - 1]); r[r.length - 1] = r[r.length - 1].replace(VOTE, '').trim(); if (!r[r.length - 1]) r.pop();
    const ai = r.findIndex((x, i) => i > 0 && (/\d/.test(x) || /^P\.?\s?O\.? BOX/i.test(x)));
    const head = r.slice(0, ai < 0 ? r.length : ai).join(' ').replace(/-\s+/g, '-').replace(/\s+/g, ' ');
    const pm = PARTY.exec(head);
    if (pm) jps.push({ name: head.slice(0, pm.index).trim(), party: pm[1], town: fixTown(head.slice(pm.index + pm[0].length).trim()), votes: num(m[1]), win: r.win });
    else bare.push({ head, votes: num(m[1]), win: r.win });
  }
  const towns = [...new Set(jps.map(r => r.town))].sort((a, b) => b.length - a.length);
  for (const r of bare) {
    const t = towns.find(t => r.head.endsWith(' ' + t)); if (!t) throw new Error('2026 JP record without party or known town: ' + r.head);
    jps.push({ name: r.head.slice(0, -t.length).trim(), party: '', town: t, votes: r.votes, win: r.win });
  }
  const cnt = new Map(); for (const r of jps) if (r.win) cnt.set(r.town, (cnt.get(r.town) || 0) + 1);
  for (const r of jps) {
    if (!r.name || !r.town) throw new Error('2026 JP record incomplete: ' + JSON.stringify(r));
    b.add({ y: 2026, el, o: 'k', office: 'Justice of the Peace', jur: r.town, mag: cnt.get(r.town) || 1, name: r.name, party: r.party, votes: r.votes, src: { url, label: `${label}, Justice of the Peace, ${r.town}` } });
  }
  // municipal questions: question text, then YES / NO lines (town may wrap onto its own lines), each with votes and percent
  const qs = body.slice(k); let q = [], ans = null, qn = 0;
  for (let i = 0; i < qs.length; i++) {
    const l = qs[i], m = /^(YES|NO)\b\s*(.*)$/.exec(l);
    if (m && (VOTE.test(l) || /^(YES|NO)$/.test(l))) {
      // gather up to the votes line
      let t = l; while (!VOTE.test(t) && i + 1 < qs.length) t += ' ' + qs[++i];
      const mm = /^(YES|NO)\s+(.+?)\s+([\d,]+) (\d+\.\d+)%$/.exec(t); if (!mm) throw new Error('2026 muni answer unparsed: ' + t);
      if (q.length) { qn++; ans = { d: q.join(' ').replace(/\s+/g, ' ').trim() }; q = []; }
      b.add({ y: 2026, el, o: 'b', office: 'Municipal Question', jur: fixTown(mm[2]), d: ans.d, name: mm[1], votes: num(mm[3]), src: { url, label: `${label}, municipal questions, ${mm[2]}` } });
    } else q.push(l);
  }
  if (q.length) throw new Error('2026 muni questions: trailing text without answers');
  console.log(`VT 2026 winner listing: ${jps.length} JP records in ${cnt.size} towns, ${qn} municipal questions`);
  sources[2026].set('winner listing', { label, url });
}

sources[2020].set('canvass', { label: 'Vermont Canvassing Committee, Official Report, United States and Vermont Statewide Offices, General Election, November 3, 2020', url: CANVASS_2020 });
sources[2020].set('winner listing', { label: 'Vermont Secretary of State, 2020 General Election winner listing (xlsx)', url: WL2020 });

const contests = b.contests();
// 2020 High Bailiff, Washington County: the 2020 winner listing prints a different count for one candidate than the Elections
// Database. No certified county-office canvass is published, so the Elections Database figure (town rows, matching its own
// county total) ships and a note quotes both.
{
  const c = contests.find(c => c.y === 2020 && !c.primary && c.office === 'HIGH BAILIFF' && c.jur === 'Washington County');
  const e = c && c.c.find(x => x[0] === 'ASA SKINDER'); if (!e) throw new Error('2020 High Bailiff Washington County: no Asa Skinder');
  const w = wl2020('HIGH BAILIFF', 'WASHINGTON', 'ASA SKINDER');
  if (w !== e[2]) notes.push({ y: 2020, text: `High Bailiff, Washington County: the Elections Database gives Asa Skinder ${e[2].toLocaleString('en-US')} votes; the Secretary of State's 2020 General Election winner listing (2020_general_election_winner_listing.xlsx) gives ${w.toLocaleString('en-US')}. The Elections Database figure is shown.` });
}

write(ST, { authority: 'Vermont Secretary of State, Elections Division', sources: Object.fromEntries(Object.entries(sources).map(([y, m]) => [y, [...m.values()]])), contests, checks, notes });


