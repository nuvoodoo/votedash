'use strict';
// Arkansas Secretary of State: every election 2016-2026 listed on sos.arkansas.gov/elections/research/election-results.
// 1. Elections on the state's election-night reporting system (KNOWiNK TotalResults, arkansas.tally-enr.com, linked from
//    the SoS page; its list of elections is Election/GetElectionList): every contest of every contest type. Results come
//    per county (locations keyed by county FIPS) with the contest's own totals per choice. Checks: every choice's county
//    sum against the contest's stated total for that choice, and the contest's stated total votes.
// 2. Elections the SoS page links only as a PDF report or CSV (primary runoffs, legislative specials): the report's
//    county (or precinct) rows; checks: candidate row sums against the report's "Totals" row, and each row's candidate
//    votes (+ over/under votes where printed) against that row's "Total".
// Election names (el) are the SoS page's link text, with the year of the page section it sits under prefixed where the
// link text has none; elections not linked from the page keep the name the results system gives them.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { get, text, builder, write, num } = require('../lib');
const st = 'AR';
const API = 'https://enr-results-api.totalresults.com/';
const LANDING = 'https://www.sos.arkansas.gov/elections/research/election-results';
// earlier downloads of the general elections kept the year as their file prefix
const GEN = { '1836': 2016, '1838': 2018, '1841': 2020, '1844': 2022, '1846': 2024, '11b07106-031e-4d7c-911a-d01fb473d6dd': 2026 };
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

// ---- the SoS page: election names and the PDF/CSV-only elections, by year section ----
const page = text(get(st, LANDING, 'election-results.html'));
const pageLinks = []; // { y, name, href }
{
  const re = /(\b(20\d\d) Elections\b)|<a\b[^>]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g; let m, y = null;
  while ((m = re.exec(page))) {
    if (m[1]) { y = +m[2]; continue; }
    const t = clean(decode(m[4].replace(/<[^>]+>/g, ' ')));
    if (t.length > 200) { re.lastIndex = m.index + 2; continue; }
    if (y && y >= 2016 && y <= 2026) pageLinks.push({ y, name: /^\d{4}\b/.test(t) ? t : `${y} ${t}`, href: decode(m[3]) });
  }
}
const pageName = id => (pageLinks.find(l => l.href.endsWith('#election=' + id)) || {}).name;

// ---- contest classification ----
const EXEC = /^(Governor|Lieutenant Governor|Attorney General|Secretary of State|State Treasurer|Auditor of State|Commissioner of State Lands)$/i;
const PMARK = { REP: 'REPUBLICAN', DEM: 'DEMOCRAT', LIB: 'LIBERTARIAN', GRN: 'GREEN' };
// a party primary marks the party in the contest name: "State Senate District 19 - REP", "DEM Justice of the Peace District 7"
function partyMark(name) {
  let m = name.match(/^(.*?)\s*-\s*(REP|DEM|LIB|GRN)$/i); if (m) return { party: PMARK[m[2].toUpperCase()], name: m[1] };
  m = name.match(/^(REP|DEM|LIB|GRN)\s+(.+)$/); if (m) return { party: PMARK[m[1]], name: m[2] };
  return { party: null, name };
}
const isJP = n => /justice o[ft] (the )?peace|^J\.?P\.?\b|\bJP\b|\bJ\.O\.P\.|quorum court/i.test(n);
const isQuestion = choices => { const a = choices.filter(c => !c.isWriteIn); return a.length > 1 && a.every(c => /^(for|against|yes|no)\b/i.test(clean(c.name))); };
// o, office, d for a contest name; type = the results system's contest-type code
function classify(name, type, question) {
  const statewideType = /^(STW|Statewide)$/i.test(type);
  // some counties print their unopposed candidates as one line with a single "FOR" choice ("UNOPPOSED STATE SEN. 29
  // STATE SENATE DIST 29"): kept as that county's own contest, as printed
  if (/^unopposed\b/i.test(name)) return { o: 'k', office: name, d: null, local: true };
  if (question) { const m = name.match(/\bISSUE\s*(?:NO\.?|#)?\s*\d+/i); return { o: 'b', office: name, d: m ? m[0].toUpperCase() : null, local: !statewideType }; }
  if (EXEC.test(name)) return { o: 'x', office: name.toUpperCase(), d: null };
  // "State Senate District 08", "State Senate, District 32", "STATE REPRESENTATIVE - DISTRICT 6 (UNION)", "State House District 53"
  let m = name.match(/^(?:Special (?:Primary |General )?Election for )?State Senate\W+(?:District|Dist\.?|Dst\.?)\s*(\d+)\b/i); if (m) return { o: 'u', office: 'STATE SENATE', d: String(+m[1]) };
  m = name.match(/^(?:Special (?:Primary |General )?Election for )?State (?:Representative|Rep\.?|House)\W+(?:District|Dist\.?|Dst\.?)\s*(\d+)\b/i); if (m) return { o: 'l', office: 'STATE REPRESENTATIVE', d: String(+m[1]) };
  m = name.match(/^U\.?\s?S\.? (?:Congress|Representative|House)\W+(?:District|Dist\.?|Dst\.?)\s*(\d+)\b/i); if (m) return { o: 'f', office: 'U.S. CONGRESS', d: String(+m[1]) };
  if (/^U\.?\s?S\.? |^United States /i.test(name) || /^(FED|Federal)$/i.test(type)) return { o: 'f', office: name, d: null };
  if (/^(SEN|State Senate)$/i.test(type)) return { o: 'u', office: name, d: null };
  if (/^(REP|State Representative)$/i.test(type) || /^(unopposed )?state rep(resentatives?)?\.?$/i.test(name)) return { o: 'l', office: name, d: null };
  if (isJP(name)) return { o: 'k', office: name, d: null, local: true }; // quorum court seats, filed by the system under "Judge"
  // county offices the system sometimes files under "Judge": clerks, and the County Judge (the county's executive)
  if (/\bclerk\b|\b(county|co\.?|cty)\s+judge\b/i.test(name)) return { o: 'k', office: name, d: null, local: true };
  const judicial = /\b(judge|justice|court|sup\.? ct)\b/i.test(name); // "STATE SUP. CT. ASSOC. JUSTICE POS. 3"
  // prosecuting attorneys: filed under "Judge" in 2026 and under county/other types earlier; kept together as judicial
  if (/^(JUD|Judge)$/i.test(type) || judicial || /prosecuting attorney/i.test(name)) return { o: 'c', office: name, d: null, judicial };
  if (statewideType) return { o: 'x', office: name.toUpperCase(), d: null };
  return { o: 'k', office: name, d: null, local: true };
}
// ballot names may lead with the party code ("REP Kim Hammer", "R REP LES WARREN"); the party is kept separately
const candName = s => clean(s).replace(/^(?:[RDL] )?(?:REP|DEM|LIB|IND|GRN) (?=\S)/, '');
const PARTY = p => { p = clean(p).toUpperCase(); return /^REPUBLICAN/.test(p) ? 'REPUBLICAN' : /^DEMOCRAT/.test(p) ? 'DEMOCRAT' : /^LIBERTARIAN/.test(p) ? 'LIBERTARIAN' : /^GREEN$/.test(p) ? 'GREEN' : /^INDEPENDENT$/.test(p) ? 'INDEPENDENT' : /^NON ?PARTISAN/.test(p) ? 'NONPARTISAN' : ''; };

const b = builder(st), checks = [], sources = {}, notes = [];
const src0 = y => (sources[y] ||= []);
const lbl = (el, s) => /^\d{4}\b/.test(el) ? `${el}: ${s}` : `${el.slice(0, 4)} ${el}: ${s}`;

// ---- 1. elections on the results system ----
const elections = JSON.parse(text(get(st, `${API}Election/GetElectionList?cid=arkansas`, 'elections.json')));
const skipped = [], splits = {}, failed = [];
for (const e of elections) {
  const id = e.electionID, yr = +String(e.electionDate).slice(0, 4);
  if (yr < 2016 || yr > 2026) continue;
  const legacy = /^\d+$/.test(id), pre = GEN[id] ? String(GEN[id]) : id;
  const info = JSON.parse(text(get(st, `${API}Election/GetElectionInfo?cid=arkansas&electionID=${id}`, `${pre}_info.json`)));
  const el = pageName(id) || (GEN[id] && pageLinks.find(l => l.y === yr && /general election/i.test(l.name) && /tally-enr/.test(l.href)) || {}).name || (/^\d{4}\b/.test(e.electionName) ? e.electionName : `${yr} ${e.electionName}`);
  const listUrl = `${API}Contest/GetContestSearchList?cid=arkansas&electionID=${id}`;
  let list;
  try { list = JSON.parse(text(get(st, listUrl, `${pre}_search.json`))).response.contests || {}; } catch (err) { skipped.push(`${el} (${id}): ${listUrl} failed (${err.status ? 'curl exit ' + err.status + ', HTTP error' : err.message})`); continue; }
  const parties = info.response.parties || {}, nCounties = Object.keys(info.response.locations || {}).length;
  // 2016-2024 (numeric election ids) carry the vendor's shared party table (e.g. "Nevada Green Party"); only the Republican
  // and Democratic ids are Arkansas parties there, every other candidate is id 1 (none given)
  const partyOf = pid => { const n = (parties[pid] || {}).partyName || ''; return legacy ? (/^Republican Party$/.test(n) ? 'REPUBLICAN' : /^Democratic Party$/.test(n) ? 'DEMOCRAT' : '') : PARTY(n); };
  const isPrimary = /primary/i.test(el), elRunoff = /runoff/i.test(el), genRunoff = /general election.*runoff/i.test(el), elSpecial = /special/i.test(el);
  let used = 0; const seenIds = new Set();
  for (const t of Object.values(info.response.contestTypes || {}).map(t => t.code)) {
    const url = `${API}Contest/GetContestResults?cId=arkansas&electionID=${id}&contestType=${encodeURIComponent(t)}`;
    let r;
    try { r = JSON.parse(text(get(st, url, `${pre}_${t.replace(/ /g, '_')}.json`))); } catch (err) { failed.push(`${url} (${err.status ? 'curl exit ' + err.status : err.message})`); continue; }
    const status = r.isOfficial === true ? 'official' : 'unofficial';
    const src = { url, label: `Arkansas Secretary of State, ${el} ${status} results (${t})` };
    const cs = Object.values((r.response || {}).contests || {});
    if (!cs.length) continue;
    used++; src0(yr).push({ label: src.label, url });
    for (const c of cs) {
      seenIds.add(c.contestID);
      const meta = list[c.contestID]; if (!meta) throw new Error(`${el}: contest ${c.contestID} not in contest list`);
      const full = clean(meta.contestName);
      // turnout lines the system files as a contest ("REGISTERED VOTERS - Democratic Party"): not a contest, not candidates
      if (/^(REGISTERED VOTERS|BALLOTS CAST)\b/i.test(full)) continue;
      const choices = meta.choices, chs = Object.values(choices);
      const question = isQuestion(chs);
      const pm = partyMark(full);
      const k = classify(pm.name, t, question);
      const ballotParties = new Set(chs.filter(ch => !ch.isWriteIn).map(ch => partyOf(ch.partyID)));
      let primary = null;
      if (k.o !== 'b') {
        if (pm.party) primary = pm.party;
        // a primary election's unmarked contests: one party's candidates only = that party's primary; the nonpartisan
        // judicial contests the state holds with the primary = 'nonpartisan'; anything else held the same day (special
        // general elections, school and municipal contests, questions) is not a primary
        else if (isPrimary) primary = ballotParties.size === 1 && /^(REPUBLICAN|DEMOCRAT)$/.test([...ballotParties][0]) ? [...ballotParties][0] : k.o === 'c' ? 'nonpartisan' : null;
      }
      const sp = elSpecial || /special election|unexpired/i.test(full);
      const runoff = /runoff/i.test(full) || (elRunoff && !genRunoff) || (genRunoff && k.o === 'c' && !!k.judicial);
      const mag = meta.voteFor || 1;
      const writeIn = ch => { const m = choices[ch.choiceID]; return !!m.isWriteIn || /^write-?ins?$/i.test(clean(m.name)); };
      // locations -> contests. The 2016-2024 files merge same-named local contests of different counties under one id
      // ("Collector" in two counties): counties whose candidates never overlap are separate contests, and a local question
      // is reported per county.
      const locs = Object.entries(c.locations || {});
      let groups;
      if (!locs.length) groups = [[null]];
      else if (!k.local && k.o !== 'c') groups = [locs.map(l => l[0])];
      else if (k.o === 'b' && legacy && locs.length >= nCounties) groups = [locs.map(l => l[0])]; // a statewide question
      else if (k.o === 'b' && legacy) groups = locs.map(l => [l[0]]);
      else {
        const par = new Map(locs.map(l => [l[0], l[0]])), find = x => par.get(x) === x ? x : find(par.get(x)), seen = new Map();
        for (const [lid, loc] of locs) for (const ch of loc.choices || []) { if (writeIn(ch)) continue; const o = seen.get(ch.choiceID); if (o) par.set(find(lid), find(o)); else seen.set(ch.choiceID, lid); }
        const g = new Map(); for (const [lid] of locs) { const rt = find(lid); (g.get(rt) || g.set(rt, []).get(rt)).push(lid); }
        groups = [...g.values()];
      }
      if (groups.length > 1) (splits[el] ||= []).push(full);
      const sums = new Map();
      for (const grp of groups) {
        const jur = (k.local || (k.o === 'c' && groups.length > 1)) && grp[0] && grp.length < nCounties ?grp.map(l => clean((info.response.locations[l] || {}).locationName || l)).join(', ') : null;
        const rows = grp[0] === null ? [[...(c.choices || []), ...(c.writeInChoices || c.writeinChoices || [])]] : grp.map(l => [...(c.locations[l].choices || []), ...(c.locations[l].writeinChoices || c.locations[l].writeInChoices || [])]);
        for (const row of rows) for (const ch of row) {
          const m = choices[ch.choiceID]; if (!m) throw new Error(`${el} ${full}: unknown choice ${ch.choiceID}`);
          b.add({ y: yr, el, status, o: k.o, office: k.office, d: k.d, jur, sp, runoff, primary, mag, name: k.o === 'b' ? clean(m.name) : candName(m.name), party: k.o === 'b' ? '' : partyOf(ch.partyID || m.partyID), votes: ch.totalVotes, writein: writeIn(ch), src });
          sums.set(ch.choiceID, (sums.get(ch.choiceID) || 0) + ch.totalVotes);
        }
      }
      if (grp0(groups)) continue; // no county breakdown: the contest totals themselves were added, nothing to check against
      let all = 0;
      for (const ch of [...(c.choices || []), ...(c.writeInChoices || c.writeinChoices || [])]) {
        checks.push({ what: lbl(el, `${full}: ${clean(choices[ch.choiceID].name)} (county sum vs contest total)`), ours: sums.get(ch.choiceID) || 0, official: ch.totalVotes });
        all += sums.get(ch.choiceID) || 0;
      }
      checks.push({ what: lbl(el, `${full}: total votes`), ours: all, official: c.totalVotes });
    }
  }
  if (!used) skipped.push(`${el} (${id}): the results system returns no contests`);
  // contests the system lists (with their candidates) but publishes no results for in any contest type
  const noRes = Object.values(list).filter(c => !seenIds.has(c.contestId) && !/^(REGISTERED VOTERS|BALLOTS CAST)\b/i.test(clean(c.contestName)));
  if (noRes.length) notes.push({ y: yr, text: `${el}: the state's results system lists ${noRes.length} contest${noRes.length > 1 ? 's' : ''} for which it publishes no results: ${noRes.map(c => `${clean(c.contestName)} (${Object.values(c.choices).map(ch => candName(ch.name)).join(', ')})`).join('; ')}.` });
}
for (const y of [...new Set(elections.filter(e => /^\d+$/.test(e.electionID)).map(e => +String(e.electionDate).slice(0, 4)))].filter(y => y >= 2016 && y <= 2026))
  notes.push({ y, text: `${y}: the state's results files for this year name a party only for Republican and Democratic candidates (other candidates carry a generic party code or a party table entry that is not an Arkansas party), so other candidates show no party.` });
function grp0(groups) { return groups.length === 1 && groups[0][0] === null; }
for (const [el, a] of Object.entries(splits)) notes.push({ y: +el.slice(0, 4), text: `${el}: the state's results files report ${a.length} contest names (e.g. "${a[0]}") under one contest id for several counties with different candidates or separate local questions; each county's contest is shown separately, and the checks compare the county figures with the combined totals the file states.` });

// ---- 2. elections published only as a PDF report / CSV on the SoS page ----
const tableText = f => execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
function parseReport(t) {
  const out = []; let pending = [], cur = null;
  for (const raw of t.split(/\r?\n/)) {
    const line = clean(raw); if (!line) continue;
    if (/^Page \d+ of \d+$/i.test(line)) { if (!cur) pending = []; continue; }
    if (/^#\d+-/.test(line)) {
      if (!cur) { cur = { name: clean(pending.join(' ')), cands: [], rows: [], extra: [] }; pending = []; }
      const m = line.match(/^#(\d+)-(.*?)\s*\((\w+)\)$/); if (!m) throw new Error('candidate line ' + line);
      cur.cands.push({ n: clean(m[2]), p: m[3] }); continue;
    }
    if (!cur) { pending.push(line); continue; }
    if (/^Candidates\/Choices$/.test(line)) continue;
    let m = line.match(/^(County|Precinct)\s+([\d\s]+?)\s*((?:Over\s+Votes\s+Under\s+Votes\s+)?)Total$/i);
    if (m) { cur.unit = m[1]; cur.extra = m[3] ? ['over', 'under'] : []; continue; }
    m = line.match(/^(.*?)\s*((?:\d[\d,]*\s*)+)$/);
    const n = cur.cands.length + cur.extra.length + 1;
    if (m) {
      let unit = m[1], v = m[2].trim().split(/\s+/).map(num);
      if (!unit && cur.unit === 'Precinct') { unit = String(v[0]); v = v.slice(1); }
      if (v.length !== n) throw new Error(`row "${line}" has ${v.length} figures, expected ${n}`);
      if (/^Totals$/i.test(unit)) { cur.totals = v; out.push(cur); cur = null; pending = []; } else cur.rows.push({ unit, v });
      continue;
    }
    throw new Error('unparsed line: ' + line);
  }
  return out;
}
const docs = pageLinks.filter(l => /\/uploads\/elections\/.+\.(pdf|csv)$/i.test(l.href) && !/GE2024_report\.pdf$/i.test(l.href)); // GE2024_report.pdf summarizes an election taken from the results system
for (const l of docs) {
  const url = l.href.replace(/^http:/, 'https:');
  const el = l.name.replace(/\s*-?\s*\(?(PDF|CSV)\)?$/i, '').trim(), yr = l.y;
  const f = get(st, url);
  const src = { url, label: `Arkansas Secretary of State, ${el} (${/csv$/i.test(url) ? 'CSV' : 'PDF report'})` };
  src0(yr).push({ label: src.label, url });
  const isPrimary = /primary/i.test(el), runoff = /runoff/i.test(el), sp = /special/i.test(el);
  if (/csv$/i.test(url)) {
    // line number, contest name, choice name, party name, total votes, ... (no contest totals stated)
    const rows = require('../lib').csv(text(f)); const h = rows.shift().map(clean);
    const ix = n => h.indexOf(n);
    for (const r of rows) {
      if (r.length < h.length) continue;
      const full = clean(r[ix('contest name')]), pm = partyMark(full), k = classify(pm.name, '', false);
      b.add({ y: yr, el, o: k.o, office: k.office, d: k.d, sp, runoff, primary: isPrimary ? (pm.party || PMARK[clean(r[ix('party name')]).toUpperCase()] || 'nonpartisan') : null, name: clean(r[ix('choice name')]), party: clean(r[ix('party name')]), votes: r[ix('total votes')], src });
    }
    continue;
  }
  for (const c of parseReport(tableText(f))) {
    const pm = partyMark(c.name), k = classify(pm.name.replace(/^Special Election for /i, ''), '', false);
    if (!['u', 'l'].includes(k.o) || k.d == null) throw new Error(`${el}: unclassified contest ${c.name}`);
    const cp = new Set(c.cands.map(x => PMARK[x.p.toUpperCase()] || x.p.toUpperCase()));
    const primary = isPrimary ? (pm.party || (cp.size === 1 ? [...cp][0] : 'nonpartisan')) : null;
    const sums =c.cands.map((_, i) => c.rows.reduce((s, r) => s + r.v[i], 0));
    const lab = s => lbl(el, `${c.name}: ${s}`);
    c.cands.forEach((x, i) => checks.push({ what: lab(`${x.n} (${c.unit.toLowerCase()} rows vs Totals row)`), ours: sums[i], official: c.totals[i] }));
    for (const r of c.rows) checks.push({ what: lab(`${c.unit} ${r.unit}: candidate votes${c.extra.length ? ' + over/under votes' : ''} vs row Total`), ours: r.v.slice(0, -1).reduce((s, v) => s + v, 0), official: r.v[r.v.length - 1] });
    checks.push({ what: lab('Totals row: candidate votes vs Total'), ours: c.totals.slice(0, -1).reduce((s, v) => s + v, 0), official: c.totals[c.totals.length - 1] });
    // the contest's figures are the report's Totals row; where the county rows differ, both are quoted in a note
    if (sums.some((s, i) => s !== c.totals[i])) notes.push({ y: yr, text: `${el}, ${c.name} (${src.label}): the Totals row gives ${c.cands.map((x, i) => `${x.n} ${c.totals[i].toLocaleString('en-US')}`).join(', ')}; the ${c.unit.toLowerCase()} rows give ${c.rows.map(r => `${r.unit}: ${c.cands.map((x, i) => `${x.n} ${r.v[i].toLocaleString('en-US')}`).join(', ')}`).join('; ')}. The Totals row is shown.` });
    c.cands.forEach((x, i) => b.add({ y: yr, el, o: k.o, office: k.office, d: k.d, sp, runoff, primary, name: x.n, party: x.p, votes: c.totals[i], src }));
  }
}

for (const y of Object.keys(sources)) sources[y].unshift({ label: 'Arkansas Secretary of State, Election Results (links the official results site and reports)', url: LANDING });
if (skipped.length) console.log('no results:', skipped.join('; '));
if (failed.length) console.log('download failed:', failed.join('; '));
write(st, { authority: 'Arkansas Secretary of State', sources, contests: b.contests(), checks, notes });
