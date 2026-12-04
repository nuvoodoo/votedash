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
const nm = s => String(s).toUpperCase().replace(/"[^"]*"/g, ' ').replace(/\s+/g, ' ').trim();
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
  const sums = new Map(); let wsum = 0, tvsum = 0;
  for (const t of towns) {
    for (const i of candCols) {
      if (!rc) b.add({ ...base, name: head[i], party: partyAt(i), votes: t[i] || 0 });
      sums.set(i, (sums.get(i) || 0) + num(t[i] || 0));
    }
    if (wiC >= 0) { b.add({ ...base, name: 'Write-Ins', votes: t[wiC] || 0, writein: true }); wsum += num(t[wiC] || 0); }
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

// The SoS 2020 General Election winner listing (a second official document) prints a different count for one candidate.
notes.push({ y: 2020, text: 'Governor: the Elections Database gives David Zuckerman 99,215 votes; the Secretary of State\'s 2020 General Election winner listing (2020_general_election_winner_listing.xlsx) gives 99,214. The Elections Database figure is shown.' });
sources[2020].set('winner listing', { label: 'Vermont Secretary of State, 2020 General Election winner listing (xlsx)', url: 'https://sos.vermont.gov/elections/election-info-resources/elections-results-data/' });

write(ST, { authority: 'Vermont Secretary of State, Elections Division', sources: Object.fromEntries(Object.entries(sources).map(([y, m]) => [y, [...m.values()]])), contests: b.contests(), checks, notes });
