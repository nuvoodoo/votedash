'use strict';
// West Virginia: Secretary of State, Elections Division. Every election the SoS "Historical Election Results" page lists
// (https://sos.wv.gov/elections/election-data/historical-election-results-and-turnout):
// - 2018 through 2026 on Clarity ENR. The state-level detail.xml carries each contest it reports (federal, statewide,
//   legislative, judicial, state party executive committee, Greater Huntington Park district, amendments) by county; each
//   of the 55 county sites carries the county's own ballot (county offices, municipal races, levies, county and district
//   party committees, magistrates) by precinct. County-site contests that repeat a state-level contest are checked against
//   it and not counted twice; a county's figures for a state-level contest that the state-level file lacks are added to it.
// - 2016 and the 2017 bond election in the SoS "Election Results Center" (2008-2017), StateCountyTotals CSV export, which
//   carries an unofficial (election-night) and an official copy of each row; the official rows are used.
// Counties sum to candidate totals and every total is checked against the figure the same file states.
const fs = require('fs'), path = require('path');
const { RAW, text, csv, unzip, num, builder, write } = require('../lib');
const ST = 'WV';
const b = builder(ST), checks = [], sources = {}, notes = [];
const DIR = path.join(RAW, ST);
const CL = 'https://results.enr.clarityelections.com/WV/';
const ELECTIONS = [ // id: Clarity election id; el as the SoS page names it; status from electionsettings.json header
  { id: '74487', y: 2018, el: '2018 Primary Election', pri: true },
  { id: '92360', y: 2018, el: '2018 General Election' },
  { id: '103231', y: 2020, el: '2020 Primary Election', pri: true },
  { id: '106210', y: 2020, el: '2020 General Election' },
  { id: '112674', y: 2022, el: '2022 Primary Election', pri: true },
  { id: '115844', y: 2022, el: '2022 General Election' },
  { id: '120641', y: 2024, el: '2024 Primary Election', pri: true },
  { id: '122766', y: 2024, el: '2024 General Election' },
  { id: '126209', y: 2026, el: '2026 Primary Election', pri: true },
  { id: '127496', dir: '127496_387804', y: 2026, el: '2026 General Election' }, // header "Official Results" (Dec 14, 2026); the Nov 17 download stays in clarity/127496
];
const PARTY = { REP: 'Republican', DEM: 'Democratic', MTN: 'Mountain', M: 'Mountain', LBN: 'Libertarian', LIB: 'Libertarian' };
const EXEC = /^(GOVERNOR|SECRETARY OF STATE|AUDITOR|TREASURER|COMMISSIONER OF AGRICULTURE|ATTORNEY GENERAL)$/;
const ent = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const attr = (s, k) => { const m = s.match(new RegExp('\\b' + k + '="([^"]*)"')); return m ? ent(m[1]) : null; };
const U = s => String(s).toUpperCase().replace(/\s+/g, ' ').trim();
const L = s => String(s).normalize('NFD').toUpperCase().replace(/[^A-Z0-9]+/g, ''); // a name as letters only: "DAVID B MCKINLEY" = "DAVID B. McKINLEY"
const surname = s => { const t = String(s).normalize('NFD').toUpperCase().replace(/[^A-Z ]+/g, ' ').split(/\s+/).filter(w => w && !/^(JR|SR|II|III|IV)$/.test(w)); return t.pop() || ''; };
const ver = p => fs.readFileSync(path.join(p, 'current_ver.txt'), 'utf8').trim();

// the party a primary contest's name carries ("... - REP", "REP FOR ...", "DEL DIST EXEC CMTE DEM - MALE ...")
function partyOf(n, local) {
  let m = n.match(/\s-\s(REP|DEM|MTN|LBN|LIB|M)(?=\s*$|\s+-\s+UNEXPIRED)/);
  if (m) return [PARTY[m[1]], n.replace(m[0], '').trim()];
  if ((m = n.match(/^(REP|DEM|MTN|LBN)\s+((REP|DEM|MTN|LBN)\s+)?(FOR\s+)?/))) return [PARTY[m[1]], n.slice(m[0].length).trim()];
  if (local && (m = n.match(/\b(REP|DEM|MTN|LBN)\b/))) return [PARTY[m[1]], n];
  return [null, n];
}
const ord = s => (s.match(/(\d+)\s*(ST|ND|RD|TH|H)?\b/) || [])[1] || null;
const divOf = s => (s.match(/DIV(?:ISION|\.)?\s*(\d+)/) || [])[1] || null;
// contest classification from its printed name; state: a contest of the state-level kinds (not a county's own office)
function classify(name, local) {
  const N = U(name), [party, B] = partyOf(N, local), sp = /UNEXP/.test(N);
  let m;
  if (/^(U\.S\. )?PRESIDENT$/.test(B)) return { state: 1, party, o: 'f', office: 'U.S. PRESIDENT' };
  if (/^U\.S\. SENATOR\b/.test(B)) return { state: 1, party, o: 'f', office: 'U.S. SENATE', sp };
  if (/^U\.S\. HOUSE OF REPRESENTATIVES/.test(B)) return { state: 1, party, o: 'f', office: 'U.S. HOUSE', d: ord(B.slice(28)), sp };
  if (EXEC.test(B)) return { state: 1, party, o: 'x', office: B };
  if (/^STATE SENATOR\b/.test(B)) return { state: 1, party, o: 'u', office: 'STATE SENATE', d: ord(B), sp };
  if (/^(MEMBER OF )?HOUSE OF DELEGATES\b/.test(B)) return { state: 1, party, o: 'l', office: 'HOUSE OF DELEGATES', d: ord(B), sp };
  if (/SUPREME COURT OF APPEALS/.test(B)) return { state: 1, party, o: 'c', office: 'JUSTICE OF THE SUPREME COURT OF APPEALS', d: divOf(B), sp };
  if (/INTERMEDIATE COURT OF APPEALS/.test(B)) return { state: 1, party, o: 'c', office: 'INTERMEDIATE COURT OF APPEALS', d: divOf(B), sp };
  if ((m = B.match(/(CIRCUIT|FAMILY) (COURT )?JUDGE\b(.*)$/))) { const c = ord(m[3]), dv = divOf(m[3]); return { state: 1, party, o: 'c', office: m[1] === 'CIRCUIT' ? 'CIRCUIT JUDGE' : 'FAMILY COURT JUDGE', d: c ? c + (dv ? ' DIVISION ' + dv : '') : null, sp }; }
  if ((m = B.match(/^STATE EXECUTIVE COMMITTEE\b(.*)$/))) { const g = /\bFEMALE\b/.test(m[1]) ? 'FEMALE' : /\bMALE\b/.test(m[1]) ? 'MALE' : null; return { state: 1, party, o: 'k', office: 'STATE EXECUTIVE COMMITTEE' + (g ? ' - ' + g : ''), d: ord(m[1]) }; }
  if (!local && /HUNTINGTON PARK/.test(B)) return { state: 1, party, o: 'k', office: B, sp };
  if (!local && /^AMENDMENT/.test(B)) return { state: 1, party, o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: name.trim() };
  if (!local) return { state: 1, party, o: 'k', office: B, sp };
  if (/MAGIS?T?RATE/.test(B)) return { party, o: 'c', office: N, sp };
  return { party, o: 'k', office: N, sp };
}
const QA = /^(YES|NO|FOR|AGAINST)\b(?! CANDIDATE)/i;
const isQuestion = chs => chs.length >= 2 && chs.every(c => QA.test(c.name.trim()));
// primary label: the party the contest name carries, else the one party all its choices carry, else nonpartisan
function primaryOf(k, chs) { if (k.party) return k.party; const ps = new Set(chs.map(c => (c.party || '').toUpperCase()).filter(Boolean)); return ps.size === 1 && PARTY[[...ps][0]] ? PARTY[[...ps][0]] : 'nonpartisan'; }
const keyOf = (k, pri) => [k.o, k.office, k.d || '', !!k.sp, pri || ''].join('|');

// parse a Clarity detail.xml into contests: { name, mag, chs: [{ name, party, total, vt: [{ name, votes, rows: [[area, votes]] }] }] }
function parse(file) {
  const x = text(file), out = [];
  for (const cm of x.matchAll(/<Contest\b([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    const chs = [];
    for (const ch of cm[2].matchAll(/<Choice\b([^>]*)>([\s\S]*?)<\/Choice>/g)) {
      const vt = [...ch[2].matchAll(/<VoteType\b([^>]*)>([\s\S]*?)<\/VoteType>/g)].map(v => ({ name: attr(v[1], 'name'), votes: num(attr(v[1], 'votes')), rows: [...v[2].matchAll(/<(?:County|Precinct)\b([^>]*)\/>/g)].map(r => [attr(r[1], 'name'), num(attr(r[1], 'votes'))]) }));
      chs.push({ name: attr(ch[1], 'text').trim(), party: attr(ch[1], 'party') || '', total: num(attr(ch[1], 'totalVotes')), vt });
    }
    out.push({ name: attr(cm[1], 'text').trim(), mag: +attr(cm[1], 'voteFor'), chs });
  }
  return out;
}
// a county summary.csv (county sites that publish no detail.xml): contest totals only
function parseSummary(file) {
  const rows = csv(text(file)), h = rows.shift().map(s => s.toLowerCase()), ix = k => h.indexOf(k), m = new Map();
  for (const r of rows) {
    if (r.length < 5) continue;
    const t = r[ix('contest name')].match(/^(.*?)\s*\(Vote For (\d+)\)$/), name = t ? t[1] : r[ix('contest name')];
    const c = m.get(name) || { name, mag: t ? +t[2] : 1, chs: [] }; m.set(name, c);
    c.chs.push({ name: r[ix('choice name')].trim(), party: r[ix('party name')] || '', total: num(r[ix('total votes')]), vt: null });
  }
  return [...m.values()];
}
const groupBy = (xs, f) => { const m = new Map(); for (const x of xs) { const k = f(x); m.set(k, (m.get(k) || []).concat([x])); } return m; };
// writein.csv: read from the page images; writein_2026g.csv: the text of the 2026 General Election document
const WRITEIN = ['writein.csv', 'writein_2026g.csv'].flatMap(f => { const [h, ...rs] = csv(text(path.join(DIR, 'transcribed', f))); return rs.filter(r => r.length === h.length).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]]))); });
const tot = (c, area) => { let v = 0, has = false; for (const t of c.vt) for (const [a, n] of t.rows) if (a === area) { v += n; has = true; } return has ? v : null; };

for (const E of ELECTIONS) {
  const { id, y, el, pri } = E, status = E.status || 'official';
  const sd = path.join(DIR, 'clarity', E.dir || id), sv = ver(sd);
  const surl = `${CL}${id}/${sv}/reports/detailxml.zip`;
  const ssrc = { url: surl, label: `West Virginia Secretary of State, ${el} results (Clarity ENR state-level detail XML)` };
  (sources[y] ||= []).push({ label: ssrc.label + (status === 'unofficial' ? ' - unofficial' : ''), url: surl });
  const [sf] = unzip(path.join(sd, 'detailxml.zip'), 'detailxml').filter(p => /detail\.xml$/i.test(p));
  const stateContests = parse(sf), byName = new Map(), byKey = new Map();
  const add = (k, pri2, c, ch, votes, src, jur) => b.add({ y, el, status, o: k.o, office: k.office, d: k.d || null, jur, sp: !!k.sp, primary: pri ? pri2 : null, mag: c.mag || 1, name: ch.name, party: PARTY[U(ch.party)] || ch.party, votes, writein: /^WRITE[- ]?INS?$/i.test(ch.name.trim()), src });
  const label = (k, pri2, jur) => `${el}${pri ? ' (' + pri2 + ')' : ''} ${jur ? jur + ' ' : ''}${k.office}${k.d ? ' ' + k.d : ''}${k.sp ? ' (unexpired)' : ''}`;
  for (const c of stateContests) {
    if (/^BALLOTS CAST\b/i.test(c.name) || c.mag === 0) continue; // turnout lines, not contests
    const k = classify(c.name, false); if (isQuestion(c.chs) && k.o !== 'b') { k.o = 'b'; k.d = c.name; k.office = 'BALLOT QUESTION'; }
    const p = primaryOf(k, c.chs), key = keyOf(k, pri ? p : '');
    const counties = new Set(c.chs.flatMap(ch => ch.vt.flatMap(t => t.rows.map(r => r[0]))));
    byName.set(c.name, { c, k, p, counties }); byKey.set(key, { c, k, p, counties });
    for (const ch of c.chs) {
      let sum = 0;
      for (const t of ch.vt) { let s = 0; for (const [, v] of t.rows) { s += v; } checks.push({ what: `${label(k, p)} ${ch.name} [${t.name}]`, ours: s, official: t.votes }); sum += s; }
      for (const t of ch.vt) for (const [cty, v] of t.rows) add(k, p, c, ch, v, ssrc);
      if (!ch.vt.length) add(k, p, c, ch, 0, ssrc);
      checks.push({ what: `${label(k, p)} ${ch.name} total`, ours: sum, official: ch.total });
    }
  }
  // certified write-in candidates: the SoS publishes them only in a separate PDF per election (transcribed from the page
  // images into transcribed/writein.csv); each joins the contest it was cast in
  const wr = WRITEIN.filter(r => r.el === el);
  for (const [heading, rs] of groupBy(wr, r => r.contest)) {
    const H = U(heading).replace(/^US /, 'U.S. ').replace(/^STATE SENATE /, 'STATE SENATOR ');
    let S = /HUNTINGTON PARK/.test(H) ? [...byName.values()].find(T => /HUNTINGTON PARK.*UNEXPIRED 2 YEAR/.test(U(T.c.name))) : byKey.get(keyOf(classify(H, false), ''));
    if (!S && /^U\.S\. HOUSE/.test(H)) { // the 2022 sheet names no district: the one district holding every county it lists
      const cs = rs.map(r => r.county).filter(c => c !== 'Total'), m = [...byName.values()].filter(T => T.k.office === 'U.S. HOUSE' && cs.every(c => T.counties.has(c)));
      if (m.length === 1) S = m[0];
    }
    if (!S) throw new Error(`${el} write-in contest not found: ${heading}`);
    const wsrc = { url: rs[0].doc, label: `West Virginia Secretary of State, ${el} Write-in Candidate Results (PDF)` };
    if (!sources[y].some(s => s.url === wsrc.url)) sources[y].push({ label: wsrc.label + (el === '2026 General Election' ? '' : ' - read from the page images'), url: wsrc.url });
    for (const [cand, xs] of groupBy(rs, r => r.candidate)) {
      const rows = xs.filter(r => r.county !== 'Total'), total = xs.find(r => r.county === 'Total');
      const v = rows.length ? rows.reduce((a, r) => a + num(r.votes), 0) : num(total.votes);
      add(S.k, S.p, S.c, { name: cand, party: '' }, v, wsrc);
      if (rows.length && total) checks.push({ what: `${label(S.k, S.p)} ${cand} (write-in) total`, ours: v, official: num(total.votes) });
    }
    notes.push({ y, text: `${el}: write-in candidates for ${heading} are read from the SoS's ${el} Write-in Candidate Results document.` });
  }
  // the county sites
  for (const cd of fs.readdirSync(sd, { withFileTypes: true }).filter(e => e.isDirectory() && /_\d+$/.test(e.name))) {
    const [county, cid] = cd.name.split('_'), cp = path.join(sd, cd.name), cv = ver(cp);
    let contests, curl;
    if (fs.existsSync(path.join(cp, 'detailxml.zip'))) { curl = `${CL}${county}/${cid}/${cv}/reports/detailxml.zip`; contests = parse(unzip(path.join(cp, 'detailxml.zip'), 'detailxml').find(p => /detail\.xml$/i.test(p))); }
    else { curl = `${CL}${county}/${cid}/${cv}/reports/summary.zip`; contests = parseSummary(unzip(path.join(cp, 'summary.zip'), 'summary').find(p => /summary\.csv$/i.test(p))); }
    const csrc = { url: curl, label: `West Virginia Secretary of State, ${el} results, ${county} County (Clarity ENR ${/summary/.test(curl) ? 'summary CSV' : 'detail XML'})` };
    let used = false;
    // county files cut long contest names short, so distinct contests can print the same name ("NONPARTISAN BALLOT OF
    // ELECTION OF MAGISTRATE - DIVISION" for each division): those are told apart by their order on the county's page
    const sig = c => c.name + '|' + [...new Set(c.chs.map(ch => ch.party))].sort().join(','), seen = new Map(), nth = new Map();
    for (const c of contests) seen.set(sig(c), (seen.get(sig(c)) || 0) + 1);
    for (const c of contests) if (seen.get(sig(c)) > 1) { const i = (nth.get(sig(c)) || 0) + 1; nth.set(sig(c), i); c.nth = i; c.nof = seen.get(sig(c)); }
    for (const [s, n] of seen) if (n > 1 && !/^BALLOTS CAST/i.test(s)) notes.push({ y, text: `${el}, ${county} County: the county's results file prints ${n} separate contests under the same name "${s.split('|')[0]}"; they are shown as "${s.split('|')[0]} (1 OF ${n})" and so on, in the county's order.` });
    for (const c of contests) {
      if (/^BALLOTS CAST\b/i.test(c.name) || c.mag === 0) continue;
      const cTot = ch => ch.vt ? ch.vt.reduce((a, t) => a + t.rows.reduce((s, r) => s + r[1], 0), 0) : ch.total;
      // a contest the state-level file reports: the same name, or the same kind/party with identical figures for this county
      let S = byName.get(c.name), k = S ? S.k : classify(c.name, true), p = S ? S.p : primaryOf(k, c.chs);
      if (!S && k.state) S = byKey.get(keyOf(k, pri ? p : ''));
      if (!S) for (const T of byName.values()) {
        if (T.p !== p || !T.counties.has(county) || T.k.o !== k.o) continue;
        const a = c.chs.map(ch => L(ch.name) + '=' + cTot(ch)).sort().join(';'), bb = T.c.chs.map(ch => L(ch.name) + '=' + tot(ch, county)).sort().join(';');
        if (a === bb && c.chs.some(ch => cTot(ch) > 0)) { S = T; break; }
      }
      if (S && S.counties.has(county)) { // repeated: check the county site against the state-level file's row for this county
        for (const ch of c.chs) {
          if (/^NO CANDIDATE/i.test(ch.name) && !cTot(ch)) continue;
          // the same candidate: same letters, else the only one with the same surname ("CHERYL S. LAWRENCE" / "CHERYL STARKEY LAWRENCE")
          let T = S.c.chs.find(x => L(x.name) === L(ch.name));
          if (!T) { const sn = surname(ch.name), m = S.c.chs.filter(x => surname(x.name) === sn); if (m.length === 1) T = m[0]; }
          if (!T && isQuestion(c.chs)) { const w = U(ch.name).split(' ')[0], m = S.c.chs.filter(x => U(x.name).split(' ')[0] === w); if (m.length === 1) T = m[0]; } // "FOR" / "For the Amendment"
          checks.push({ what: `${label(S.k, S.p)} ${ch.name}${T && U(T.name) !== U(ch.name) ? ' (state-level file: ' + T.name + ')' : ''} ${county} County site vs state-level file`, ours: cTot(ch), official: T ? tot(T, county) : null });
        }
        continue;
      }
      used = true;
      if (S) { k = S.k; p = S.p; notes.push({ y, text: `${el}: ${c.name} - the state-level results file has no ${county} County figures for this contest; ${county} County's own results page reports them and they are included.` }); }
      else if (!k.state && isQuestion(c.chs)) { k = { ...k, o: 'b', office: U(c.name), d: null }; }
      const jur = k.state ? null : county;
      if (c.nth && !k.state) k = { ...k, office: `${k.office} (${c.nth} OF ${c.nof})` };
      for (const ch of c.chs) {
        if (!ch.vt) { add(k, p, c, ch, ch.total, csrc, jur); continue; }
        let sum = 0;
        for (const t of ch.vt) { let s = 0; for (const [, v] of t.rows) s += v; checks.push({ what: `${label(k, p, jur || county)} ${ch.name} [${t.name}]`, ours: s, official: t.votes }); sum += s; }
        add(k, p, c, ch, sum, csrc, jur);
        checks.push({ what: `${label(k, p, jur || county)} ${ch.name} total`, ours: sum, official: ch.total });
      }
    }
    if (used) sources[y].push({ label: csrc.label + (status === 'unofficial' ? ' - unofficial' : ''), url: curl });
  }
}

// ---------- 2016 and 2017: Election Results Center StateCountyTotals ----------
// House of Delegates seats per district (the 2011 plan, in force 2012-2020): the voteFor of each district in the SoS's
// 2018 General Election detail.xml.
const HOD_MAG = {};
for (const c of parse(path.join(DIR, 'clarity', '92360', 'detailxml', 'detail.xml'))) { const m = c.name.match(/^HOUSE OF DELEGATES, (\d+)/); if (m) HOD_MAG[m[1]] = c.mag; }
const LEG = [
  { eid: 22, y: 2016, el: 'Primary Election - May 10, 2016', pri: true },
  { eid: 23, y: 2016, el: 'General Election - November 8, 2016' },
  { eid: 24, y: 2017, el: 'Bond Amendment Election - October 7, 2017' },
];
const legRows = eid => csv(text(path.join(DIR, 'legacy', `eid${eid}_StateCountyTotals.csv`)));
// county offices are numbered by county (District); the files' county rows name the county for each number
const cnum = {};
for (const { eid } of LEG) { const [h, ...rs] = legRows(eid), ix = Object.fromEntries(h.map((k, i) => [k, i])); for (const r of rs) if (r[ix.Type] === 'County' && r[ix.TicketCode] === 'C') cnum[r[ix.District]] = r[ix.CountyName]; }
const LP = { R: 'Republican', D: 'Democratic', M: 'Mountain', L: 'Libertarian', C: 'Constitution', G: 'Green' };
for (const { eid, y, el, pri } of LEG) {
  const url = `https://apps.sos.wv.gov/elections/results/readfile.aspx?eid=${eid}&type=StateCountyTotals&format=csv`;
  const src = { url, label: `West Virginia Secretary of State, Election Results Center, ${el} (state and county totals CSV)` };
  (sources[y] ||= []).push({ label: src.label, url });
  const rows = legRows(eid), h = rows.shift(), ix = Object.fromEntries(h.map((k, i) => [k, i]));
  const g = r => k => (r[ix[k]] || '').trim();
  // the official copy of each row (it supersedes the election-night copy); a row only the unofficial copy has is noted
  const id = r => ['Type', 'CountyName', 'Name', 'PartyCode', 'OfficeCode', 'District', 'Division'].map(g(r)).join('|');
  const hasYes = new Set(rows.filter(r => g(r)('OfficialResults') === 'Yes').map(id));
  const use = rows.filter(r => r.length > 10 && g(r)('OfficialResults') === 'Yes');
  for (const r of rows) if (r.length > 10 && g(r)('OfficialResults') === 'No' && !hasYes.has(id(r)) && g(r)('Type') === 'County') notes.push({ y, text: `${el}: the unofficial copy of the SoS results file gives ${g(r)('Name')} ${g(r)('Votes')} votes for ${g(r)('OfficeDescription')} in ${g(r)('CountyName')} County; the official copy has no ${g(r)('CountyName')} County row for this candidate, and the official figures are shown.` });
  const kind = r => {
    const f = g(r), oc = f('OfficeCode'), od = U(f('OfficeDescription')), d = f('District'), dn = U(f('DistrictName')), dv = f('Division');
    if (oc === 'AA') return { o: 'f', office: 'U.S. PRESIDENT' };
    if (oc === 'CA') return { o: 'f', office: 'U.S. HOUSE', d };
    if (f('TicketCode') === 'S' && /^(GOVERNOR|SECRETARY OF STATE|AUDITOR|STATE TREASURER|COMMISSIONER OF AGRICULTURE|ATTORNEY GENERAL)$/.test(od)) return { o: 'x', office: od === 'STATE TREASURER' ? 'TREASURER' : od };
    if (oc === 'JA') return { o: 'c', office: 'JUSTICE OF THE SUPREME COURT OF APPEALS' };
    if (oc === 'KA' || oc === 'KU') return { o: 'u', office: 'STATE SENATE', d, sp: oc === 'KU' };
    if (oc === 'LA') return { o: 'l', office: 'HOUSE OF DELEGATES', d, mag: HOD_MAG[d] };
    if (oc === 'MA' || oc === 'NA') return { o: 'c', office: oc === 'MA' ? 'CIRCUIT JUDGE' : 'FAMILY COURT JUDGE', d: dn.replace(/\s+/g, ' ').trim() };
    if (oc === 'TX') return { o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: f('OfficeDescription') };
    if (f('TicketCode') === 'C') return { o: /MAGISTRATE/.test(od) ? 'c' : 'k', office: od, d: dv !== '0' ? 'DIVISION ' + dv : null, jur: f('CountyName'), sp: /UNEXPIRED/.test(od), county: 1 };
    return { o: 'k', office: od.replace(/\s*--\s*UNEXPIRED TERM$/, ''), d: d !== '0' ? d : null, sp: /UNEXPIRED/.test(od) };
  };
  const stated = new Map(), sums = new Map();
  for (const r of use) {
    const f = g(r), k = kind(r), p = pri ? (LP[f('PartyCode')] || (/^non ?partisan$/i.test(f('PartyName')) ? 'nonpartisan' : f('PartyName')) || 'nonpartisan') : null;
    const ck = [f('OfficeCode'), f('District'), f('Division'), U(f('Name')), f('PartyCode')].join('|');
    const lbl = `${y} ${el}${pri ? ' (' + p + ')' : ''} ${k.county ? f('CountyName') + ' ' : ''}${k.office}${k.d ? ' ' + k.d : ''} ${f('Name')}`;
    if (f('Type') === 'Statewide') { stated.set(ck, { v: num(f('Votes')), lbl, r, k, p }); continue; }
    b.add({ y, el, o: k.o, office: k.office, d: k.d || null, jur: k.jur || null, sp: !!k.sp, primary: p, mag: k.mag || 1, name: f('Name'), party: LP[f('PartyCode')] || f('PartyName'), votes: f('Votes'), src });
    const s = sums.get(ck) || { v: 0, lbl }; s.v += num(f('Votes')); sums.set(ck, s);
  }
  for (const [ck, s] of stated) {
    if (sums.has(ck)) { checks.push({ what: `${s.lbl} statewide total`, ours: sums.get(ck).v, official: s.v }); continue; }
    // a candidate the file reports only in its state-total rows: shipped from that row
    const f = g(s.r), jur = s.k.county ? cnum[f('District')] : null;
    if (s.k.county && !jur) throw new Error(`${y} no county for district ${f('District')} (${s.lbl})`);
    b.add({ y, el, o: s.k.o, office: s.k.office, d: s.k.d || null, jur, sp: !!s.k.sp, primary: s.p, mag: s.k.mag || 1, name: f('Name'), party: LP[f('PartyCode')] || f('PartyName'), votes: f('Votes'), src });
    notes.push({ y, text: `${el}: ${f('Name')} (${f('OfficeDescription')}${jur ? ', ' + jur + ' County' : ''}) appears in the SoS results file only in its state-total rows (${f('Votes')} votes), with no county row; that figure is shown.` });
  }
}

const seenNote = new Set();
write(ST, { authority: 'West Virginia Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes: notes.filter(n => !seenNote.has(n.y + n.text) && seenNote.add(n.y + n.text)) });
