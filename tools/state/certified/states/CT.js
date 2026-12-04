'use strict';
// Connecticut: Secretary of the State (SOTS).
//  1. electionhistory.ct.gov, the SOTS elections database (GraphQL /api/graphql_pr, tenant "ct"): every contest it holds
//     2016-2026, all offices (federal, state, probate, municipal) and ballot questions, with each candidate's votes by
//     party line and the database's own "Total Votes Cast" per contest (a check).
//  2. The Statements of Vote (the certified general-election returns by town): 2016 (text layer in subset fonts without a
//     ToUnicode map, decoded by CT_2016_decode.py), 2018 (scanned; read from the page images into
//     RAW/CT/transcribed/CT2018_sov.csv), 2020, 2022, 2024. Town rows are checked against the Statement's printed
//     district totals; where the Statement's totals differ from the database the Statement's figure ships, with a note.
//  3. ctemspublic (the SOTS election-night results site): contests the database does not hold (the 2026 general
//     election, the 2023 and 2025 municipal primaries, some municipal contests), shipped as unofficial.
// Cross-endorsed candidates (one name on several party lines) are one candidate: votes summed, party = the line with most
// votes. A joint Governor / Lieutenant Governor ticket ships as both contests with the ticket's figures.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, num, csv, text, builder, write } = require('../lib');
const ST = 'CT';
const DIR = path.join(RAW, ST);
const sp1 = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const norm = s => sp1(s).toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const lastName = s => norm(String(s).split(/ and | \/ /i)[0].replace(/,? (Jr|Sr|II|III|IV)\.?$/i, '')).split(' ').pop();
const b = builder(ST), checks = [], notes = [], sources = {};
const addSrc = (y, label, url) => { const a = sources[y] = sources[y] || []; if (!a.some(s => s.label === label && s.url === url)) a.push({ label, url }); };
const EH = 'https://electionhistory.ct.gov/', EH_API = 'https://electionhistory.ct.gov/api/graphql_pr';
const ENR = 'https://ctemspublic.tgstg.net/', ENR_DATA = ENR + 'ng-app/data/';
const SOV_LAND = 'https://portal.ct.gov/sots/election-services/statement-of-vote-pdfs/general-elections-statement-of-vote-1922';

const OFFICE_O = { 'President': 'f', 'United States Senator': 'f', 'Representative in Congress': 'f', 'Governor': 'x', 'Lieutenant Governor': 'x',
  'Secretary of the State': 'x', 'Treasurer': 'x', 'Comptroller': 'x', 'Attorney General': 'x', 'State Senator': 'u', 'State Representative': 'l', 'Judge of Probate': 'c' };

// ---------------------------------------------------------------- 1. electionhistory.ct.gov
// contests: { k: {y, el, o, office, d, jur, sp, primary, mag, status}, cands: [{name, party, votes, wi}], src, date, town, db }
const contests = [];
function fetchDB() {
  const out = path.join(DIR, 'electionhistory');
  if (fs.existsSync(path.join(out, 'search_001.json'))) return out;
  fs.mkdirSync(out, { recursive: true });
  const filters = { global: { years: { from: 2016, to: 2026 } }, ballotQuestions: { text: '', types: [], number: '', divisions: [] }, contests: { candidates: [], divisions: [], offices: [] }, specialElectionsOnly: false, voterStats: false, stages: [] };
  const Q = `query SearchContests($pagination: Pagination!, $filters: SearchFilters!) { search(pagination: $pagination, filters: $filters) { meta { currentPage totalPages totalResults }
    results { id name nSeats isSpecial isRunoff verifiedAt eventTypeDisplayName officeModifier isVoterStat ballotsCount event { id startDate isSpecial type { id name } } primaryParty { name }
    office { id name } division { id displayName } ballotQuestion { id questionNumber questionNickname questionText type { name questionNumberPrefix } }
    candidates { displayName shortDisplayName nVotes isWriteIn isMasked nVotesParty1 nVotesParty2 nVotesParty3 nVotesParty4 party { name } party2 { name } party3 { name } party4 { name } candidate { pseudocandidate displayName } }
    ballotVerification { sourceDocumentId sourceDocumentPage } } } }`;
  const post = (query, variables) => execFileSync('curl.exe', ['-s', '-f', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'X-Elstats-Tenant: ct', '--data-binary', '@-', EH_API], { input: JSON.stringify({ query, variables }), maxBuffer: 1 << 30, windowsHide: true }).toString();
  for (let page = 1; ; page++) {
    const t = post(Q, { pagination: { page, size: 500 }, filters });
    fs.writeFileSync(path.join(out, `search_${String(page).padStart(3, '0')}.json`), t);
    if (page >= JSON.parse(t).data.search.meta.totalPages) break;
  }
  fs.writeFileSync(path.join(out, 'events.json'), post('query($f: SearchFilters!) { searchSuggestions(filters: $f) { events { id name group count } } }', { f: filters }));
  return out;
}
const dbDir = fetchDB();
const DB = fs.readdirSync(dbDir).filter(f => f.startsWith('search_')).flatMap(f => JSON.parse(text(path.join(dbDir, f))).data.search.results);
const EVENTS = Object.fromEntries(JSON.parse(text(path.join(dbDir, 'events.json'))).data.searchSuggestions.events.map(e => [e.id, e.name]));

// "City/Town of Hamden - 02" -> jur Hamden, d 02; "Representative Town Meeting District Branford - 01" -> Branford, 01
function place(div) {
  let m;
  if (div === 'State of Connecticut') return { jur: null, d: null };
  if ((m = div.match(/^City\/Town (?:of|Subdivision) (.+?)(?: - (.+))?$/))) return { jur: m[1], d: m[2] || null };
  if ((m = div.match(/^.+? District (.+?)(?: - (.+))?$/))) return { jur: m[1], d: m[2] || null };
  return { jur: div, d: null };
}
const TICKET = /^(.+?) and (.+)$/;
const dbKeys = new Map();
for (const c of DB) {
  const date = c.event.startDate.slice(0, 10), y = +date.slice(0, 4), el = EVENTS[c.event.id] || date;
  const etype = c.event.type.name, primary = etype === 'Primary' ? (c.primaryParty ? c.primaryParty.name : 'nonpartisan') : null;
  const sp = !!(c.isSpecial || c.event.isSpecial || /special/i.test(etype) || /vacancy/i.test(c.officeModifier || ''));
  let k, town = null;
  const real = c.candidates.filter(x => !/^(TOTAL_|VOTER_STAT)/.test(x.candidate.pseudocandidate || ''));
  if (c.ballotQuestion) {
    const q = c.ballotQuestion, p = place(c.division.displayName); town = p.jur;
    const title = sp1(q.questionNickname || q.questionText || '').slice(0, 200);
    k = { o: 'b', office: (q.type && q.type.name) || 'Ballot Question', d: [q.questionNumber ? `${(q.type && q.type.questionNumberPrefix) || 'Question '}${q.questionNumber}` : '', title].filter(Boolean).join(': '), jur: p.jur };
  } else {
    const on = c.office.name, o = OFFICE_O[on] || 'k';
    if (o === 'k') { const p = place(c.division.displayName); town = p.jur; k = { o, office: on + (c.officeModifier ? ' - ' + sp1(c.officeModifier) : ''), d: p.d, jur: p.jur }; }
    else { const m = c.division.displayName.match(/District (\S+)$/); k = { o, office: on, d: o === 'x' || on === 'President' || on === 'United States Senator' ? null : (m ? String(+m[1] || m[1]) : c.division.displayName) }; }
  }
  Object.assign(k, { y, el, sp, primary, mag: c.nSeats || 1 });
  // two contests the database files identically (e.g. two "Library Trustees" races in one town): tell them apart by id
  const key = [k.y, k.el, k.o, k.office, k.d, k.jur, k.primary].join('|');
  if (dbKeys.has(key)) k.d = [k.d, `electionhistory contest ${c.id}`].filter(Boolean).join(' ');
  dbKeys.set(key, true);
  const cands = real.map(x => {
    const lines = [[x.party, x.nVotesParty1], [x.party2, x.nVotesParty2], [x.party3, x.nVotesParty3], [x.party4, x.nVotesParty4]].filter(l => l[0]);
    const best = lines.slice().sort((a, b) => (b[1] || 0) - (a[1] || 0))[0];
    const party = best ? best[0].name : '';
    return { name: sp1(x.displayName), party, votes: x.nVotes, wi: !!x.isWriteIn || /^write[ -]?in$/i.test(party), pseudo: x.candidate.pseudocandidate };
  });
  const src = { url: `${EH}contest/${c.id}`, label: `Connecticut Secretary of the State, elections database (electionhistory.ct.gov), contest ${c.id}` };
  const rec = { k, cands, src, date, town, db: c };
  contests.push(rec);
  addSrc(y, 'Connecticut Secretary of the State, elections database (electionhistory.ct.gov)', EH);
  // the database's own "Total Votes Cast" (it leaves out "Uncommitted" in presidential primaries, a ballot choice)
  const tv = c.candidates.find(x => x.candidate.pseudocandidate === 'TOTAL_VOTES');
  if (tv) checks.push({ what: `${y} ${el} ${k.office}${k.jur ? ' ' + k.jur : ''}${k.d ? ' ' + k.d : ''}${primary ? ' (' + primary + ' primary)' : ''}: candidates' votes = stated Total Votes Cast`, ours: cands.filter(x => x.pseudo !== 'PSEUDOCANDIDATE').reduce((a, x) => a + x.votes, 0), official: tv.nVotes });
}
// the database files the Nov 7, 2023 town ballot questions under its "2023 Dec 26 - Municipal" event; the election-night
// site lists them on the Nov 7, 2023 municipal ballot (checked below by question text): ship them on Nov 7
{
  const enr83 = JSON.parse(text(enrFile('83', 'ballotQuestion_Electiondata')));
  const qs = new Set(Object.entries(enr83).flatMap(([t, l]) => l.map(q => t + '|' + qkey(q.QN))));
  let n = 0;
  for (const r of contests) if (r.date === '2023-12-26' && r.k.o === 'b' && qs.has(r.town + '|' + qkey(r.db.ballotQuestion.questionText || r.db.ballotQuestion.questionNickname))) {
    r.k.el = EVENTS['584'] || '2023 Nov 07 - General'; r.date = '2023-11-07'; n++;
  }
  if (n) notes.push({ y: 2023, text: `electionhistory.ct.gov files ${n} town ballot questions under its "2023 Dec 26 - Municipal" event; the Secretary of the State's election-night results list the same questions (same towns, same text) on the November 7, 2023 municipal ballot, so they are shown on November 7, 2023.` });
}
const unver = {};
for (const r of contests) if (!r.db.verifiedAt) unver[r.k.y] = (unver[r.k.y] || 0) + 1;
for (const [y, n] of Object.entries(unver)) notes.push({ y: +y, text: `${n} contests from electionhistory.ct.gov are marked there as not yet verified against their source documents.` });

function enrFile(id, f) { return path.join(DIR, 'enr', id, f + '.json'); }
function qkey(s) { return norm(String(s || '').replace(/^\s*\d+\.\s*/, '')).replace(/ /g, '').slice(0, 60); }

// ---------------------------------------------------------------- 2. Statements of Vote
// sov contest: lines [{name, party, total (printed), sum (town rows)}]; registers line checks; returns fused candidates
const sovs = [];
function sov(y, k, cols, rows, tot, hasCast, src, what) {
  const n = cols.length, sums = cols.map(() => 0);
  for (const r of rows) {
    if (r.length !== n + 1 + (hasCast ? 1 : 0)) throw new Error(`${what}: row width ${r.join(' ')}`);
    let s = 0; for (let j = 0; j < n; j++) { const v = num(r[j + 1]); sums[j] += v; s += v; }
    if (hasCast) checks.push({ what: `${what} ${r[0]} party lines = stated total votes cast`, ours: s, official: num(r[n + 1]) });
  }
  if (!tot) throw new Error(what + ': no totals row');
  cols.forEach((c, j) => checks.push({ what: `${what} ${c.name} (${c.party}): town rows = printed total`, ours: sums[j], official: num(tot[j + 1]) }));
  if (hasCast) checks.push({ what: `${what} total votes cast`, ours: sums.reduce((a, v) => a + v, 0), official: num(tot[n + 1]) });
  sovs.push({ y, k, src, what, lines: cols.map((c, j) => ({ name: c.name, party: c.party.replace(/ Party$/, ''), total: num(tot[j + 1]), sum: sums[j] })) });
}

// ---- 2016: decoded text layer, cells joined by " | "
{
  const y = 2016, url = 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/2016statementofvotepdf.pdf?rev=05bd4d31e3284e2a8d485a77762891e6&hash=7F7E77B6C275733E11B61EB1C4BE4C7F';
  const src = { url, label: 'Connecticut Secretary of the State, Statement of Vote, 2016 General Election' };
  addSrc(y, src.label, url); addSrc(y, 'Connecticut Secretary of the State, Statement of Vote archive', SOV_LAND);
  const pdf16 = get(ST, url, 'CT2016.pdf'), dec = path.join(DIR, 'CT2016_decoded.txt');
  if (!fs.existsSync(dec)) execFileSync('python', ['-I', path.join(__dirname, 'CT_2016_decode.py'), pdf16, dec], { windowsHide: true });
  notes.push({ y, text: 'The 2016 Statement of Vote PDF carries its text in subset fonts without a character map; its figures were read by decoding those fonts (every glyph identified from the embedded font outlines), and every district\'s town rows are checked against the totals the Statement prints.' });
  // each line: cells "text@x" joined by " | " (x = position along the line)
  const CELLS = text(dec).split(/\r?\n/).map(l => l.startsWith('=== page') ? [] : l.split(' | ').map(c => { const m = c.match(/^(.*)@(-?\d+)$/); return m ? { t: m[1], x: +m[2] } : { t: c, x: 0 }; }));
  const L = text(dec).split(/\r?\n/).map((l, i) => l.startsWith('=== page') ? l : CELLS[i].map(c => c.t).join(' | '));
  const TITLE = { 'Presidential Electors for': ['f', 'PRESIDENT'], 'United States Senator': ['f', 'UNITED STATES SENATOR'], 'Representative in Congress': ['f', 'REPRESENTATIVE IN CONGRESS'], 'State Senator': ['u', 'STATE SENATOR'], 'State Representative': ['l', 'STATE REPRESENTATIVE'] };
  let cur = null, mode = null; // mode: 'town' collecting, 'skip'
  const isParty = l => { const c = l.split(' | '); return c.length > 0 && c.every(x => /(Party|Petitioning Candidate|Write[ -]?In)$/.test(x)); };
  const finish = () => { if (cur && cur.rows.length) throw new Error(`2016 ${cur.what}: no Total row`); cur = null; };
  for (let i = 0; i < L.length; i++) {
    const l = L[i];
    let m;
    if ((m = l.match(/^Election Results for (.+)$/))) {
      const t = TITLE[m[1]]; if (!t) throw new Error('2016 title ' + l);
      const sub = L[i + 1] || '';
      let k, d = null;
      if ((m = sub.match(/^(?:Senatorial|Assembly|Congressional) District (\d+)$/))) d = m[1];
      else if (sub === 'Summarized by Town') d = null;
      else { mode = 'skip'; continue; } // summaries by congressional district / county, and write-in lists
      k = { o: t[0], office: t[1], d };
      const what = `2016 ${t[1]}${d ? ' ' + d : ''}`;
      if (cur && cur.what === what) { mode = 'town'; i++; continue; } // same table continued on a new page
      if (cur && cur.rows.length) throw new Error('2016 table not closed: ' + cur.what);
      cur = { k, what, cols: null, rows: [] }; mode = 'town'; i++; continue;
    }
    if (!cur || mode !== 'town') continue;
    if (/^Total Votes Write-In/.test(l)) { mode = 'skip'; continue; }
    if (isParty(l)) {
      // the first name line sets the columns (one party label can span two columns, e.g. two petitioning candidates);
      // a long name wraps onto a second line: each cell goes to the column it starts under
      const P = CELLS[i], nx = CELLS[i + 1].map(c => c.x), names = nx.map(() => []);
      while (i + 1 < L.length && CELLS[i + 1].length && !CELLS[i + 1].slice(1).some(c => /^[\d,]+$/.test(c.t)) && !/^Election Results/.test(L[i + 1])) {
        i++;
        for (const c of CELLS[i]) { let j = nx.length - 1; while (j > 0 && nx[j] > c.x + 4) j--; names[j].push(c.t); }
      }
      const parties = nx.map(x => { let j = P.length - 1; while (j > 0 && P[j].x > x + 4) j--; return P[j].t; });
      for (let j = 0; j < names.length; j++) names[j] = names[j].join(' ').replace(/^\*/, '');
      const cols = parties.map((p, j) => ({ name: names[j], party: p }));
      if (cur.cols && JSON.stringify(cur.cols) !== JSON.stringify(cols)) throw new Error('2016 header changed in ' + cur.what);
      cur.cols = cols; continue;
    }
    if (!cur.cols) continue;
    const c = l.split(' | ');
    if (c.length === cur.cols.length + 1 && c.slice(1).every(x => /^[\d,]+$/.test(x)) && !/^\d+$/.test(c[0])) {
      if (c[0] === 'Total') { sov(y, cur.k, cur.cols, cur.rows, c, false, src, cur.what); cur.rows = []; cur = null; mode = null; }
      else cur.rows.push(c);
      continue;
    }
    if (/^\d{1,3}$/.test(l) || l.startsWith('=== page') || l === '* Includes Overseas Ballot Votes') continue;
    if (c.length === 1 && cur.rows.length === 0) continue;
    throw new Error(`2016 ${cur.what}: unparsed ${l}`);
  }
  finish();
}

// ---- 2018: scanned Statement, transcribed from the page images into RAW/CT/transcribed/CT2018_sov.csv
// columns: page,office,district,town,party,candidate,votes  (town "Total" = the printed total row)
{
  const y = 2018, url = 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/2018-sov.pdf?rev=8be496593b194904b09d6d73879214e2&hash=5FDE8C5C85345BD3A060FE6A8E947F31';
  get(ST, url, 'CT2018.pdf');
  const f = path.join(DIR, 'transcribed', 'CT2018_sov.csv');
  if (fs.existsSync(f)) {
    const src = { url, label: 'Connecticut Secretary of the State, Statement of Vote, 2018 General Election (scanned; transcribed from the page images)' };
    addSrc(y, src.label, url); addSrc(y, 'Transcription of the scanned 2018 Statement of Vote (CT2018_sov.csv, with page numbers)', url);
    notes.push({ y, text: 'Read from the scanned Statement of Vote, 2018 General Election' });
    const R = csv(text(f)).filter(r => r.length > 1); const H = R.shift();
    const ix = Object.fromEntries(H.map((h, i) => [h, i]));
    const groups = new Map();
    for (const r of R) { const key = r[ix.office] + '|' + r[ix.district]; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(r); }
    const O = { 'GOVERNOR': 'x', 'UNITED STATES SENATOR': 'f', 'REPRESENTATIVE IN CONGRESS': 'f', 'STATE SENATOR': 'u', 'STATE REPRESENTATIVE': 'l', 'SECRETARY OF THE STATE': 'x', 'TREASURER': 'x', 'COMPTROLLER': 'x', 'ATTORNEY GENERAL': 'x', 'JUDGE OF PROBATE': 'c' };
    for (const [key, rs] of groups) {
      const [office, d] = key.split('|');
      const cols = []; for (const r of rs) if (!cols.some(c => c.party === r[ix.party] && c.name === r[ix.candidate])) cols.push({ name: r[ix.candidate], party: r[ix.party] });
      const towns = [...new Set(rs.map(r => r[ix.town]))];
      const row = t => [t, ...cols.map(c => { const r = rs.find(r => r[ix.town] === t && r[ix.party] === c.party && r[ix.candidate] === c.name); if (!r) throw new Error(`2018 ${key} ${t}: no figure for ${c.name}`); return r[ix.votes]; })];
      if (!towns.includes('Total')) throw new Error('2018 no Total row for ' + key);
      sov(y, { o: O[office], office, d: d || null }, cols, towns.filter(t => t !== 'Total').map(row), row('Total'), false, src, `2018 ${office}${d ? ' ' + d : ''}`);
    }
  }
}

// ---- 2020, 2024: "Election Results for State Senator / Senatorial District N" tables
const FILES = {
  2020: 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/2020-sov.pdf?rev=9c36d3e7edc540c098a4340a591050d1&hash=ECC69F0C09E2EA6BE7D4D9D129B8503B',
  2022: 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/sov_2022.pdf?rev=bd44699d83014c248e5fc0fdd9f7b607&hash=1E619763C6230F03883B2126377E9D9C',
  2024: 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/2024_statement_of_vote.pdf?rev=65d3101748fe4a4788e746a1cb651968&hash=C90841418D8BB4517705495F605CFD73',
};
const pdfText = (f, mode) => execFileSync('pdftotext', [mode, f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
const words = l => [...l.matchAll(/\S+/g)].map(m => ({ t: m[0], x: m.index, e: m.index + m[0].length }));
// party labels of a header row; a label cut off by the column width ("Socialist Resurgence P") is the remainder
function labels(l) {
  const s = sp1(l).replace(/Par ty/g, 'Party').replace(/W orking/g, 'Working');
  const out = (s.match(/.*?(?:Party|Write[ -]In|Petitioning Candidate)(?= |$)/g) || []).map(x => x.trim());
  const rest = s.slice(out.join(' ').length).trim(); if (rest) out.push(rest);
  return out;
}
// split a names row into n columns. Names are usually 3+ spaces apart; where they are not, use the column geometry:
// 2020 headers are left-aligned with the party label above them, 2024 headers right-aligned with the vote column.
function splitNames(y, partyLine, nameLine, totalLine, n) {
  const seg = nameLine.trim().split(/\s{3,}/); if (y !== 2020 && seg.length === n) return seg; // 2020 has wide gaps inside names
  const ws = words(nameLine), cols = [];
  if (y === 2020) {
    const starts = []; let cur = null;
    for (const w of words(partyLine)) { if (!cur) { cur = w.x; } const s = sp1(partyLine.slice(cur, w.e)); if (/(Party|Write[ -]In|Petitioning Candidate)$/.test(s)) { starts.push(cur); cur = null; } }
    if (cur !== null) starts.push(cur);
    const out = starts.map(() => []);
    for (const w of ws) { let j = starts.length - 1; while (j > 0 && starts[j] > w.x + 3) j--; out[j].push(w.t); }
    return out.map(c => c.join(' '));
  }
  const R = words(totalLine).slice(1).map(w => w.e); let a = 0;
  for (let j = 0; j < n; j++) {
    if (j === n - 1) { cols.push(ws.slice(a)); break; }
    let best = a, bd = 1e9;
    for (let q = a; q < ws.length - (n - 1 - j); q++) { const d = Math.abs(ws[q].e - R[j]); if (d < bd) { bd = d; best = q; } }
    cols.push(ws.slice(a, best + 1)); a = best + 1;
  }
  return cols.map(c => c.map(w => w.t).join(' '));
}
for (const y of [2020, 2024]) {
  const url = FILES[y], src = { url, label: `Connecticut Secretary of the State, Statement of Vote, ${y} General Election` };
  addSrc(y, src.label, url); addSrc(y, 'Connecticut Secretary of the State, Statement of Vote archive', SOV_LAND);
  const L = pdfText(get(ST, url, `CT${y}.pdf`), y === 2020 ? '-table' : '-simple').split(/\r?\n/)
    .map(l => l.replace(/\f/g, '').replace(/^\d{1,3}(?=\s{2,})/, m => ' '.repeat(m.length))) // page numbers printed at a line start
    .filter(l => l.trim() && !/^\s*\d{1,3}\s*$/.test(l));
  for (let i = 0; i < L.length; i++) {
    const m = sp1(L[i]).match(/^(?:\d+ )?(Senatorial|Assembly) District (\d+)$/); if (!m) continue;
    const k = m[1] === 'Senatorial' ? { o: 'u', office: 'STATE SENATOR', d: m[2] } : { o: 'l', office: 'STATE REPRESENTATIVE', d: m[2] };
    const rows = []; let tot = null, totLine = null;
    for (let j = i + 3; j < L.length; j++) {
      const r = L[j].match(/^\s*(.+?)\s{2,}([\d,]+(?:\s+[\d,]+)*)\s*$/);
      if (!r || /\d/.test(r[1])) throw new Error(`${y} ${m[0]}: unparsed row ${L[j]}`);
      const row = [r[1].trim(), ...r[2].trim().split(/\s+/)];
      if (row[0] === 'Total') { tot = row; totLine = L[j]; break; }
      rows.push(row);
    }
    const n = tot.length - 1;
    const parties = labels(L[i + 1]);
    const names = splitNames(y, L[i + 1], L[i + 2], totLine, n);
    if (parties.length !== n || names.length !== n || names.some(x => !x)) throw new Error(`${y} ${m[0]}: header ${JSON.stringify([parties, names])}`);
    sov(y, k, names.map((nm, j) => ({ name: sp1(nm), party: parties[j] })), rows, tot, false, src, `${y} ${k.office} ${k.d}`);
  }
}

// ---- 2022: raw text, each column = name line(s) + party line; "Total Votes Cast" column; statewide offices
{
  const y = 2022, url = FILES[y], src = { url, label: 'Connecticut Secretary of the State, Statement of Vote, 2022 General Election' };
  addSrc(y, src.label, url); addSrc(y, 'Connecticut Secretary of the State, Statement of Vote archive', SOV_LAND);
  const L = pdfText(get(ST, url, 'CT2022.pdf'), '-raw').split(/\r?\n/).map(sp1);
  const GEN = 'General Election - November 8, 2022';
  // party labels: the Statement's own Party Designations page, plus the write-in line
  const pd = L.indexOf('PARTY DESIGNATIONS'), body = L.indexOf(GEN, pd);
  const PARTIES = new Set(L.slice(pd + 1, body).filter(l => l && !/^_+$|Parties|Party Designations|^\(i\.e\./.test(l)).concat(['Write In']));
  const TITLES = [[/^State Senator - District (\d+)$/, m => ({ o: 'u', office: 'STATE SENATOR', d: m[1] })], [/^State Representative - District (\d+)$/, m => ({ o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] })],
    [/^(Governor) - State of Connecticut$/, () => ({ o: 'x', office: 'GOVERNOR', d: null })], [/^(Secretary of the State) - State of Connecticut$/, () => ({ o: 'x', office: 'SECRETARY OF THE STATE', d: null })],
    [/^(Treasurer|Comptroller|Attorney General)$/, m => ({ o: 'x', office: m[1].toUpperCase(), d: null })]];
  const END = /^(Representative in Congress - District|Judge of Probate|United States Senator|Proposed Constitutional Amendment|Election Day Registration|State Senator$|State Representative$|Governor$|Secretary of the State$)/;
  let cur = null;
  const finish = () => { if (cur) sov(y, cur.k, cur.cols, cur.rows, cur.tot, true, src, `2022 ${cur.k.office}${cur.k.d ? ' ' + cur.k.d : ''}`); cur = null; };
  for (let i = body; i < L.length; i++) {
    let l = L[i]; if (!l || l === GEN || /^\d+$/.test(l) || /^\* Includes/.test(l)) continue;
    if (cur && cur.cols && !/\d/.test(l) && /^[\d,]+( [\d,]+)+$/.test(L[i + 1] || '')) l += ' ' + L[++i]; // town name and its votes split by a page break
    const t = TITLES.find(([re]) => re.test(l));
    if (t) { finish(); cur = { k: t[1](l.match(t[0])), cols: null, rows: [], tot: null }; continue; }
    if (END.test(l)) { finish(); continue; }
    if (!cur) continue;
    if (/^City\/Town/.test(l)) { // header (repeated on each page of a statewide table)
      const cols = []; let name = [], j = i, s = l.replace(/^City\/Town\s*/, '');
      for (;; s = L[++j]) {
        if (s === 'Total Votes Cast' || s === 'Total Votes') { if (s === 'Total Votes' && L[j + 1] === 'Cast') j++; break; }
        if (PARTIES.has(s)) { cols.push({ name: sp1(name.join(' ')).replace(/\s*\/.*$/, ''), party: s }); name = []; } else name.push(s);
        if (j - i > 60) throw new Error('header runaway at ' + l);
      }
      if (name.length) throw new Error(`2022 ${cur.k.office} ${cur.k.d}: header text without party line: ${name.join(' ')}`);
      if (cur.cols && JSON.stringify(cur.cols) !== JSON.stringify(cols)) throw new Error('header changed within ' + cur.k.office);
      cur.cols = cols; i = j; continue;
    }
    const r = l.match(/^(\D+?) ((?:[\d,]+ )*[\d,]+)$/);
    if (!r || !cur.cols) throw new Error(`2022 ${cur.k.office} ${cur.k.d}: unparsed line ${l}`);
    const row = [r[1], ...r[2].split(' ')];
    // statewide tables print the Totals row at the top and again at the end
    if (r[1] === 'Totals') { if (cur.tot && cur.tot.join() !== row.join()) throw new Error('two different totals rows ' + cur.k.office); cur.tot = row; } else cur.rows.push(row);
  }
  finish();
}

// ---- apply the Statements to the database's general-election contests
const GENERAL_DATE = { 2016: '2016-11-08', 2018: '2018-11-06', 2020: '2020-11-03', 2022: '2022-11-08', 2024: '2024-11-05' };
for (const s of sovs) {
  const date = GENERAL_DATE[s.y];
  const office = s.k.office === 'GOVERNOR' ? 'Governor' : s.k.office;
  const rec = contests.find(r => r.date === date && r.k.o === s.k.o && r.k.office.toUpperCase() === office.toUpperCase() && String(r.k.d || '') === String(s.k.d || '') && !r.k.primary);
  // fuse the Statement's party lines by candidate name
  const fused = new Map();
  for (const l of s.lines) {
    const wi = /^write[ -]?in$/i.test(l.party), key = wi ? '#W' + l.name : norm(l.name);
    const e = fused.get(key) || { name: l.name, wi, total: 0, lines: [] }; e.total += l.total; e.lines.push(l); fused.set(key, e);
  }
  if (!rec) {
    const k = Object.assign({}, s.k, { y: s.y, el: Object.values(EVENTS).find(n => n.startsWith(`${s.y} Nov`)) || `${s.y} General`, sp: false, primary: null, mag: 1 });
    contests.push({ k, cands: [...fused.values()].map(e => ({ name: e.name, party: e.lines.slice().sort((a, b) => b.total - a.total)[0].party, votes: e.total, wi: e.wi })), src: s.src, date, town: null, db: null });
    notes.push({ y: s.y, text: `${s.what}: in the Statement of Vote but not in electionhistory.ct.gov; shipped from the Statement.` });
    continue;
  }
  for (const e of fused.values()) {
    if (e.wi) continue;
    const ln = lastName(e.name);
    const m = rec.cands.filter(c => !c.wi && (norm(c.name) === norm(e.name) || lastName(c.name) === ln));
    if (m.length !== 1) { notes.push({ y: s.y, text: `${s.what}: the Statement of Vote lists ${e.name} (${e.total.toLocaleString('en-US')} votes), which could not be matched to one candidate in electionhistory.ct.gov (${rec.cands.map(c => c.name).join(', ')}).` }); continue; }
    const c = m[0];
    if (c.votes !== e.total) {
      notes.push({ y: s.y, text: `${s.what}: ${e.name} has ${e.total.toLocaleString('en-US')} votes in the Statement of Vote (${s.src.label}) and ${c.votes.toLocaleString('en-US')} in electionhistory.ct.gov; the Statement's certified figure is shown.` });
      c.votes = e.total; c.fromSov = true;
    }
    c.sov = true;
  }
  rec.sovSrc = s.src;
}

// ---------------------------------------------------------------- 3. election-night site (ctemspublic)
{
  const els = JSON.parse(text(path.join(DIR, 'enr', 'Elections.json')));
  const byDate = new Map(); for (const r of contests) { if (!byDate.has(r.date)) byDate.set(r.date, []); byDate.get(r.date).push(r); }
  const ENR_O = { SW: 'x', C: 'f', S: 'u', A: 'l', PD: 'c' };
  const added = {};
  for (const e of els) {
    const rd = f => { const p = enrFile(e.ID, f); const t = fs.existsSync(p) ? text(p) : ''; return t ? JSON.parse(t) : null; };
    const lk = rd('Lookupdata'); if (!lk) continue;
    const [mm, dd, yy] = lk.election.DT.split('/'), date = `${yy}-${mm}-${dd}`, y = +yy;
    const tv = rd('townVotes_Electiondata') || {}, sv = rd('stateVotes_Electiondata') || {}, grp = rd('candidateGrouping_Electiondata') || {}, bq = rd('ballotQuestion_Electiondata') || {};
    const el = lk.election.NM.replace(/^\d\d\/\d\d\/\d{4} -- /, `${date} `), primary = lk.election.ET === 'P' ? (lk.election.P || '').replace(/ Party$/, '') || 'nonpartisan' : null;
    const sp = lk.election.ET === 'S' || /special/i.test(lk.election.NM);
    const offices = Object.fromEntries(lk.officeList.map(o => Object.entries(o)[0]));
    const cand = lk.candidateIds, party = id => (lk.partyIds[id] || {}).NM || '';
    const dbHere = (byDate.get(date) || []).concat(date === '2023-11-07' ? [] : []);
    const src = { url: `${ENR}#/home?electionId=${e.ID}`, label: `Connecticut Secretary of the State, election-night results: ${lk.election.NM}` };
    const pushed = [];
    // per office (state/district level) or per office and town (municipal offices)
    const groups = new Map();
    for (const [tid, os] of Object.entries(tv)) for (const [oid, list] of Object.entries(os)) {
      const o = offices[oid]; if (!o) continue;
      const key = o.OT === 'SM' ? oid + '@' + tid : oid;
      const g = groups.get(key) || { o, town: o.OT === 'SM' ? lk.townIds[tid] : null, v: new Map() };
      for (const x of list) for (const [cid, r] of Object.entries(x)) g.v.set(cid, (g.v.get(cid) || 0) + num(r.V));
      groups.set(key, g);
    }
    for (const [key, g] of groups) {
      const o = g.o, oid = String(o.ID);
      // stated statewide line totals: check the town rows against them (state/district offices only)
      if (o.OT !== 'SM' && sv[oid]) for (const x of sv[oid]) for (const [cid, r] of Object.entries(x)) checks.push({ what: `${y} ${el} ${o.NM} ${(cand[cid] || {}).NM} (${party((cand[cid] || {}).P)}): town rows = stated total`, ours: g.v.get(cid) || 0, official: num(r.V) });
      // fuse party lines by name
      const fused = new Map();
      for (const [cid, v] of g.v) {
        const c = cand[cid] || { NM: cid, P: '' }, p = party(c.P), wi = /^write[ -]?in$/i.test(p);
        const k2 = wi ? '#W' + c.NM : norm(c.NM);
        const f = fused.get(k2) || { name: sp1(c.NM), wi, v: 0, lines: [], cids: [] }; f.v += v; f.lines.push([p, v]); f.cids.push(cid); fused.set(k2, f);
      }
      for (const f of fused.values()) if (f.lines.length > 1 && o.OT !== 'SM' && grp[oid]) {
        const st = grp[oid].map(x => Object.entries(x)[0]).find(([cid]) => f.cids.includes(cid));
        if (st) checks.push({ what: `${y} ${el} ${o.NM} ${f.name}: party lines summed = stated combined total`, ours: f.v, official: num(st[1].V) });
      }
      const cands = [...fused.values()].map(f => ({ name: f.name, party: f.lines.slice().sort((a, b) => b[1] - a[1])[0][0].replace(/ Party$/, ''), votes: f.v, wi: f.wi }));
      // contest identity
      let k, ks = [];
      const od = String(+o.D || '');
      if (o.OT === 'SM') { const m = o.NM.match(/^(.+?) District (\S+)$/); k = { o: 'k', office: m ? m[1] : o.NM, d: m ? m[2] : null, jur: g.town }; ks = [k]; }
      else if (/^Governor and Lieutenant Governor$/i.test(o.NM)) {
        ks = [{ o: 'x', office: 'Governor', d: null, ticket: 0 }, { o: 'x', office: 'Lieutenant Governor', d: null, ticket: 1 }];
      } else if (ENR_O[o.OT]) {
        const base = o.NM.replace(/\s+\d+$/, '');
        k = { o: ENR_O[o.OT], office: base, d: ['x'].includes(ENR_O[o.OT]) ? null : od }; ks = [k];
      } else if (/President/i.test(o.NM)) ks = [{ o: 'f', office: 'President', d: null }];
      else if (/United States Senator/i.test(o.NM)) ks = [{ o: 'f', office: 'United States Senator', d: null }];
      else ks = [{ o: 'k', office: o.NM, d: null, jur: null }];
      for (const kk of ks) {
        // covered by the database?
        const cov = dbHere.some(r => r.db && r.k.o === kk.o && (r.k.primary || null) === primary && (
          kk.o === 'k' ? r.town === kk.jur && r.cands.some(c => cands.some(x => !x.wi && lastName(x.name) === lastName(c.name)))
            : r.k.office.toUpperCase() === kk.office.toUpperCase() && String(r.k.d || '') === String(kk.d || '')));
        if (cov) continue;
        const cc = kk.ticket == null ? cands : cands.map(c => { const m = c.name.match(TICKET); return Object.assign({}, c, { name: m ? m[kk.ticket + 1] : c.name }); });
        const kx = { o: kk.o, office: kk.office, d: kk.d, jur: kk.jur || null, y, el, sp, primary, mag: 1, status: 'unofficial' };
        contests.push({ k: kx, cands: cc, src, date, town: kk.jur || null, db: null });
        pushed.push(kx);
      }
    }
    // ballot questions: one list per town; a question on every town's ballot is a statewide question
    const qs = new Map();
    for (const [town, list] of Object.entries(bq)) for (const q of list) {
      const key = qkey(q.QN); const e2 = qs.get(key) || { qn: sp1(q.QN), towns: [] }; e2.towns.push({ town, yes: num(q.YES), no: num(q.NO) }); qs.set(key, e2);
    }
    for (const [key, q] of qs) {
      const statewide = q.towns.length >= 100;
      const units = statewide ? [{ town: null, yes: q.towns.reduce((a, t) => a + t.yes, 0), no: q.towns.reduce((a, t) => a + t.no, 0) }] : q.towns;
      for (const u of units) {
        if (Number.isNaN(u.yes) || Number.isNaN(u.no)) continue;
        const cov = dbHere.concat(date === '2023-11-07' ? contests.filter(r => r.date === '2023-11-07') : []).some(r => r.db && r.k.o === 'b' && (statewide ? !r.k.jur : r.town === u.town) && qkey(r.db.ballotQuestion.questionText || r.db.ballotQuestion.questionNickname) === key)
          || (statewide && dbHere.some(r => r.db && r.k.o === 'b' && !r.k.jur));
        if (cov) continue;
        const kx = { o: 'b', office: statewide ? 'Proposed Constitutional Amendment' : 'Ballot Question', d: q.qn.slice(0, 200), jur: u.town, y, el, sp, primary, mag: 1, status: 'unofficial' };
        contests.push({ k: kx, cands: [{ name: 'Yes', party: '', votes: u.yes, wi: false }, { name: 'No', party: '', votes: u.no, wi: false }], src, date, town: u.town, db: null });
        pushed.push(kx);
      }
    }
    if (pushed.length) {
      added[y] = (added[y] || 0) + pushed.length;
      addSrc(y, `Connecticut Secretary of the State, election-night results: ${lk.election.NM} (unofficial)`, `${ENR_DATA}election/${e.ID}/`);
      notes.push({ y, text: `${lk.election.NM}: ${pushed.length} contests are not in electionhistory.ct.gov and come from the Secretary of the State's election-night results site, which the state has not certified; shown as unofficial.` + (pushed.some(k => k.o === 'k') ? ' That site does not state how many seats each municipal office fills.' : '') });
    }
  }
}

// ---------------------------------------------------------------- build
for (const r of contests) {
  const k = r.k;
  // a joint Governor / Lieutenant Governor ticket in the database: both contests carry the ticket's figures
  const ticket = r.db && k.o === 'x' && k.office === 'Governor' && r.cands.some(c => !c.wi && TICKET.test(c.name));
  const parts = ticket ? [['GOVERNOR', 1], ['LIEUTENANT GOVERNOR', 2]] : [[k.office, 0]];
  for (const [office, t] of parts) {
    for (const c of r.cands) {
      const m = t && c.name.match(TICKET);
      b.add({ y: k.y, el: k.el, status: k.status || 'official', o: k.o, office, d: k.d, jur: k.jur, sp: k.sp, primary: k.primary, mag: k.mag, name: m ? m[t] : c.name, party: c.party, votes: c.votes, writein: c.wi, src: r.sovSrc && r.cands.some(x => x.fromSov) ? r.sovSrc : r.src });
    }
  }
}
write(ST, { authority: 'Connecticut Secretary of the State (elections database, Statements of Vote, election-night results)', sources, contests: b.contests(), checks, notes });
