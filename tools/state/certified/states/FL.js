'use strict';
// Florida: Department of State, Division of Elections.
// Every election 2016-2026 in the Division's results archive (results.elections.myflorida.com: the Past Election Results
// list of generals, primaries and presidential preference primaries, and the Special Election Results list), read from the
// Division's tab-delimited results extract (one row per candidate per county), plus the November 3, 2026 general from
// Florida Election Watch (floridaelectionwatch.gov, the Division's 2026 results site and its downloadable results file).
// Every contest in those files ships: federal, statewide, legislative, State Attorney / Public Defender, judicial races and
// retention questions, special districts and constitutional amendments.
// Checks: every candidate, write-in and contest total against the Division's own summary reports (SummaryRpt.asp, one page
// per office group and party), and for 2026 against the Election Watch race pages.
const fs = require('fs');
const { get, csv, num, builder, write } = require('../lib');
const ST = 'FL';
const BASE = 'https://results.elections.myflorida.com/';
const EW = 'https://floridaelectionwatch.gov/';
// the archive files are Windows-1252, the 2026 files UTF-8
const read = f => { const buf = fs.readFileSync(f); try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\s+/, ''); } catch { return new TextDecoder('windows-1252').decode(buf); } };
const norm = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&QUOT;|&AMP;|&NBSP;/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim();
const clean = s => String(s).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();
const z = s => { s = String(s || '').trim(); return /^\d+$/.test(s) ? String(Number(s)) : s; };
const tagOf = dt => { const [m, d, y] = dt.split('/'); return `${y}${m.padStart(2, '0')}${d.padStart(2, '0')}`; };

const b = builder(ST), checks = [], sources = {}, notes = [];
const ours = new Map(); // contest key -> Map(candidate match key -> { names, party, votes })
const addOurs = (k, cand) => { if (!ours.has(k)) ours.set(k, []); const l = ours.get(k); const e = l.find(x => x.full === cand.full && x.party === cand.party); if (e) e.votes += cand.votes; else l.push({ ...cand }); };
const src = (y, label, url) => { (sources[y] = sources[y] || []).push({ label, url }); return { label, url }; };

const PARTY = r => r.code === 'NOP' ? 'NONPARTISAN' : r.code === 'NPA' ? 'NPA' : r.code === 'WRI' ? '' : r.name;
const PRIMARY = { REP: 'Republican', DEM: 'Democratic', NOP: 'nonpartisan' };
const ORD = ['', 'FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH'];
const SIMPLE = { PRE: ['f', 'PRESIDENT OF THE UNITED STATES'], USS: ['f', 'UNITED STATES SENATOR'], USR: ['f', 'UNITED STATES REPRESENTATIVE', 1], GOV: ['x', 'GOVERNOR'], ATG: ['x', 'ATTORNEY GENERAL'], CFO: ['x', 'CHIEF FINANCIAL OFFICER'], AGR: ['x', 'COMMISSIONER OF AGRICULTURE'], STS: ['u', 'STATE SENATOR', 1], STR: ['l', 'STATE REPRESENTATIVE', 1] };

// what a race code is: { o, office, d, jur }
function classify(code, desc, j1, j2, counties, raceName) {
  if (SIMPLE[code]) { const [o, office, dist] = SIMPLE[code]; return { o, office, d: dist ? j1 : null }; }
  if (code === 'STA' || code === 'PUB') return { o: 'k', office: code === 'STA' ? 'STATE ATTORNEY' : 'PUBLIC DEFENDER', jur: `Circuit ${j1}` };
  if (code === 'CTJ') return { o: 'c', office: 'CIRCUIT JUDGE', d: `Circuit ${j1}, Group ${j2}` };
  if (/^SC\w$/.test(code) || code === 'SCJ') return { o: 'c', office: 'JUSTICE OF THE SUPREME COURT', d: desc };
  if (/^D[1-6].$/.test(code) || code === 'DCA') return { o: 'c', office: `${ORD[+j1]} DISTRICT COURT OF APPEAL`, d: desc };
  if (/^A\d\d$/.test(code)) return { o: 'b', office: desc, d: `Amendment ${Number(code.slice(1))}` };
  if (code === 'AMD') { const m = raceName.match(/^(Amendment No\. \d+):\s*(.*)$/); return { o: 'b', office: m[2], d: m[1] }; }
  if (j2 || raceName) { const m = (raceName || '').match(/^(.*), ((?:Seat|District) \d+)$/); return { o: 'k', office: m ? m[1] : desc, d: m ? m[2] : `Seat ${j2}`, jur: counties }; }
  throw new Error('unknown race code ' + code + ' ' + desc);
}

// one results extract -> contests; isParty(row key) says whether a row is a party-primary row
function load({ y, el, status, sp, file, source, partyRows, raceNames, govNames, namedPrimaries = new Set() }) {
  const rows = csv(read(file), '\t'); const h = rows[0].map(c => c.trim());
  const ix = Object.fromEntries(h.map((c, i) => [c, i]));
  const desc = ix.OfficeDesc != null ? ix.OfficeDesc : ix.RaceName;
  // the archive extract repeats some rows (identical votes, differing precinct counts): count each candidate-county row once
  const seen = new Map(), uniq = [];
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const k = [ix.PartyCode, ix.RaceCode, desc, ix.CountyCode, ix.Juris1num, ix.Juris2num, ix.CanNameLast, ix.CanNameFirst, ix.CanNameMiddle].map(i => r[i].trim()).join('|');
    if (seen.has(k)) { if (seen.get(k) !== r[ix.CanVotes].trim()) notes.push({ y, text: `${el}: the results extract lists ${k} twice with ${seen.get(k)} and ${r[ix.CanVotes].trim()} votes; the first is used` }); continue; }
    seen.set(k, r[ix.CanVotes].trim()); uniq.push(r);
  }
  // counties each contest spans (special districts' jurisdiction)
  const cty = new Map();
  for (const r of uniq) { const k = r[ix.RaceCode].trim() + '|' + r[desc].trim() + '|' + r[ix.Juris2num].trim(); if (!cty.has(k)) cty.set(k, new Set()); cty.get(k).add(r[ix.CountyName].trim()); }
  const ppc = [];
  for (const r of uniq) {
    const code = r[ix.RaceCode].trim(), d0 = r[desc].trim(), j1 = z(r[ix.Juris1num]), j2 = z(r[ix.Juris2num]);
    const pc = r[ix.PartyCode].trim(), pn = r[ix.PartyName].trim();
    if (code === 'PPC') { // presidential preference primary by congressional district: checked, not a separate contest
      addOurs([el, code, d0, j1, j2, pc].join('|'), { id: norm(r[ix.CanNameLast]), first: norm(r[ix.CanNameFirst]), full: norm(r[ix.CanNameFirst] + ' ' + r[ix.CanNameMiddle] + ' ' + r[ix.CanNameLast]), party: pc, votes: num(r[ix.CanVotes]) });
      ppc.push(r);
      continue;
    }
    const raceName = raceNames ? raceNames(d0) : '';
    const counties = [...cty.get(code + '|' + d0 + '|' + r[ix.Juris2num].trim())].join(', ');
    const k0 = classify(code, d0, j1, j2, counties, raceName);
    const inParty = namedPrimaries.has(code + '|' + j1) || partyRows && partyRows.has([pc, code, r[ix.CountyCode].trim(), r[ix.Juris1num].trim(), r[ix.Juris2num].trim(), r[ix.CanNameLast].trim(), r[ix.CanNameFirst].trim(), r[ix.CanNameMiddle].trim()].join('|'));
    const pk = inParty ? pc : '';
    const primary = inParty && k0.o !== 'b' ? (PRIMARY[pc] || pn) : null;
    const last = r[ix.CanNameLast].trim(), first = r[ix.CanNameFirst].trim(), mid = r[ix.CanNameMiddle].trim();
    const ticket = mid === '/'; // "First" = head of ticket's last name, "Last" = running mate's last name
    let name = ticket ? first : [first, mid, last].filter(Boolean).join(' ');
    let mate = ticket ? last : null;
    if (ticket && govNames && code === 'GOV') { const g = govNames.find(x => norm(x[0]).endsWith(' ' + norm(first)) && norm(x[1]).endsWith(' ' + norm(last))); if (!g) throw new Error('no ticket names for ' + first + '/' + last); [name, mate] = g; }
    const votes = num(r[ix.CanVotes]), wri = pc === 'WRI';
    const party = k0.o === 'b' ? '' : PARTY({ code: pc, name: pn });
    const base = { y, el, status, sp, primary, src: source };
    b.add({ ...base, ...k0, name, party, votes, writein: wri });
    const key = [el, code === 'GOV' ? 'GOV' : code, d0, j1, j2, pk].join('|');
    const id = ticket ? norm(first) : norm(last || first);
    addOurs(key, { id, first: norm(first), full: norm(first + ' ' + mid + ' ' + last), party: pc, votes });
    if (ticket && code === 'GOV') { // Lieutenant Governor: the ticket's figures under the running mate's name
      b.add({ ...base, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: mate, party, votes, writein: wri });
      addOurs([el, 'LTG', d0, j1, j2, pk].join('|'), { id: norm(last), first: norm(last), full: norm(last), party: pc, votes });
    }
  }
  // the 2016 presidential preference primary extract carries only the congressional-district rows: the statewide contest
  // is their sum
  for (const pc of new Set(ppc.map(r => r[ix.PartyCode].trim()))) {
    if ([...ours.keys()].some(k => k.startsWith(el + '|PRE|') && k.endsWith('|' + pc))) continue;
    notes.push({ y, text: `${el}: the Division's results extract reports the ${PRIMARY[pc] || pc} presidential preference primary only by congressional district; the statewide figures are the sum of those rows` });
    for (const r of ppc.filter(r => r[ix.PartyCode].trim() === pc)) {
      const [last, first, mid] = [ix.CanNameLast, ix.CanNameFirst, ix.CanNameMiddle].map(i => r[i].trim()), votes = num(r[ix.CanVotes]);
      b.add({ y, el, status, sp, primary: PRIMARY[pc] || r[ix.PartyName].trim(), src: source, o: 'f', office: 'PRESIDENT OF THE UNITED STATES', d: null, name: [first, mid, last].filter(Boolean).join(' '), party: r[ix.PartyName].trim(), votes });
      addOurs([el, 'PRE', 'President of the United States', '', '', pc].join('|'), { id: norm(last), first: norm(first), full: norm(first + ' ' + mid + ' ' + last), party: pc, votes });
    }
  }
}

// one official summary table -> checks against our sums for the same contest
function compare(y, el, keys, cands, label) {
  keys = [].concat(keys);
  const lists = keys.map(k => ours.get(k)).filter(Boolean);
  const what = `${y} ${el} ${keys[0].split('|').slice(1, keys.length > 1 ? 5 : 6).filter(Boolean).join(' ')}`;
  if (!lists.length) { checks.push({ what: `${what}: contest in the extract (${label})`, ours: 0, official: 1 }); return; }
  lists.forEach(l => { l.used = true; });
  const mine = lists.flat();
  for (const c of cands) {
    const nm = norm(c.name);
    let hit = mine.filter(m => (!c.party || c.party === m.party) && (nm === m.id || nm.endsWith(' ' + m.id) || nm.startsWith(m.id + ' ') || nm.includes(' ' + m.id + ' ')));
    if (hit.length > 1) hit = hit.filter(m => nm.split(' ').includes(m.first.split(' ')[0]));
    checks.push({ what: `${what} ${c.name}${c.party ? ' (' + c.party + ')' : ''} (${label})`, ours: hit.length === 1 ? hit[0].votes : null, official: c.votes });
  }
  checks.push({ what: `${what} total votes (${label})`, ours: mine.reduce((a, m) => a + m.votes, 0), official: cands.reduce((a, c) => a + c.votes, 0) });
  checks.push({ what: `${what} candidates listed (${label})`, ours: mine.length, official: cands.length });
}

// tables of one SummaryRpt page: [{ code, dist, grp, party, title, link, cands }]
function summary(html) {
  const out = []; let title = '';
  for (const seg of html.split(/(?=<P CLASS="tableheader">)|(?=<TABLE)/i)) {
    const t = seg.match(/^<P CLASS="tableheader">([\s\S]*?)<\/P>/i); if (t) { title = clean(t[1]); continue; }
    if (!/^<TABLE/i.test(seg)) continue;
    const lk = seg.match(/HREF="DetailRpt\.Asp\?ELECTIONDATE=[^&]*&RACE=([^&]*)&PARTY=([^&]*)&DIST=([^&]*)&GRP=([^&]*)&[^"]*"[^>]*>([^<]*)</i); if (!lk) continue;
    const heads = [...seg.matchAll(/tableheaderright[^>]*>([\s\S]*?)<\/TD>/gi)].map(x => { const m = x[1].match(/^([\s\S]*?)(?:<BR>\s*\(([^)]*)\))?\s*$/i); return { name: clean(m[1]), party: m[2] ? m[2].trim() : '' }; });
    const tot = (seg.match(/ColumnHeaders">Total<\/TD>([\s\S]*?)<\/TR>/i) || [])[1] || '';
    const vals = [...tot.matchAll(/tablecellright">\s*([\d,]+)\s*</gi)].map(x => num(x[1]));
    if (vals.length !== heads.length) throw new Error('summary columns ' + lk[0]);
    out.push({ code: lk[1], party: lk[2], dist: z(lk[3]), grp: z(lk[4]), title, link: clean(lk[5]), cands: heads.map((c, i) => ({ ...c, votes: vals[i] })) });
  }
  return out;
}

// ---- archive and special elections ----
const fetchText = (url, name) => read(get(ST, url, name));
const lists = [
  { page: 'ElectionRaces.asp', sp: false },
  { page: 'SpecialRaces.asp', sp: true }, // sp: the Division's "Special Election Results" list
];
const elections = [];
for (const l of lists) {
  const h = fetchText(`${BASE}${l.page}?ElectionDate=&DATAMODE=`, `list_${l.page.replace('.asp', '')}.html`);
  for (const m of h.matchAll(/<option[^>]*value="?(\d+\/\d+\/(\d{4}))"?[^>]*>([^<]*)/gi)) if (+m[2] >= 2016) elections.push({ date: m[1], y: +m[2], label: m[3].trim(), sp: l.sp, page: l.page });
}

for (const E of elections) {
  const tag = tagOf(E.date);
  const xurl = p => `${BASE}ResultsExtract.Asp?ElectionDate=${E.date}&OfficialResults=Y&PartyRaces=${p}&DataMode=`;
  const fN = get(ST, xurl('N'), `FL_${tag}_N.txt`), fY = get(ST, xurl('Y'), `FL_${tag}_Y.txt`);
  // rows the Division's party-races extract lists are the party primaries (and the nonpartisan primary races)
  const partyRows = new Set(csv(read(fY), '\t').slice(1).filter(r => r.length > 10).map(r => [1, 3, 5, 7, 8, 11, 12, 13].map(i => r[i].trim()).join('|')));
  // the office groups of this election, per party for archive primaries
  const menu = fetchText(`${BASE}${E.page}?ElectionDate=${E.date}&DATAMODE=`, `races_${tag}.html`);
  const groups = [];
  for (const sec of menu.split(/SwitchRace\(this,/).slice(1)) { const p = sec.match(/^'[^']*','([^']*)'/)[1]; for (const o of sec.split('</SELECT>')[0].matchAll(/<option value="([A-Z0-9]{3})">/gi)) groups.push([o[1], p]); }
  for (const m of menu.matchAll(/SummaryRpt\.asp\?ElectionDate=[^&"]*&Race=([A-Z0-9]{3})/gi)) groups.push([m[1], '']);
  if (!groups.length) throw new Error('no office groups for ' + E.date);
  // special elections' menu links have no party; their primaries are also reported per party (&Party=REP / DEM)
  if (E.sp) for (const p of new Set([...partyRows].map(k => k.split('|')[0]))) for (const [race] of groups.filter(g => !g[1])) groups.push([race, p]);
  for (let i = groups.length - 1; i >= 0; i--) if (groups.findIndex(g => g[0] === groups[i][0] && g[1] === groups[i][1]) < i) groups.splice(i, 1);
  const pages = groups.map(([race, party]) => { const url = `${BASE}SummaryRpt.asp?ElectionDate=${E.date}&Race=${race}${party ? '&Party=' + party : ''}&DATAMODE=`; return { url, html: fetchText(url, `sum_${tag}_${race}${party ? '_' + party : ''}.html`) }; });
  const head = pages[0].html;
  // the election's name as the Division's election list gives it (the summary pages' own titles are not always the same:
  // e.g. the January 16, 2024 House 35 special general is titled "Primary Election" there)
  const el = E.label.replace(/\s+/g, ' ');
  const title = clean(((head.match(/ElectionName">([\s\S]*?)<\/SPAN>/i) || [])[1] || '').split(/<BR>/i)[0]);
  const kind = s => /preference/i.test(s) ? 'P' : /primary|pri\b/i.test(s) && !/gen/i.test(s) ? 'R' : /general|special election|gen\b/i.test(s) && !/pri/i.test(s) ? 'G' : '?';
  if (kind(el) !== '?' && kind(title) !== '?' && kind(el) !== kind(title)) notes.push({ y: E.y, text: `The Division's election list names the ${E.date} election "${el}"; its summary reports are titled "${title}"` });
  const heading = clean((head.match(/OfficialHeading">([^<]*)/i) || [])[1] || '');
  const status = /^Official Results$/i.test(heading) ? 'official' : 'unofficial';
  const source = src(E.y, `Florida Division of Elections, ${el} ${status} results extract`, xurl('N'));
  src(E.y, `Florida Division of Elections, ${el} party-races results extract`, xurl('Y'));
  // a special election whose name says it is the primary for a district ("General for House 44<br/>Primary for House 58")
  // while the party-races extract is empty: that district's contest is the party primary
  const fullTitle = (head.match(/ElectionName">([\s\S]*?)<\/SPAN>/i) || [])[1] || '';
  const namedPrimaries = new Set(!partyRows.size ? [...fullTitle.matchAll(/Primary for (House|Senate) (\d+)/gi)].map(m => (m[1] === 'House' ? 'STR' : 'STS') + '|' + m[2]) : []);
  load({ y: E.y, el, status, sp: E.sp, file: fN, source, partyRows, namedPrimaries });
  for (const p of pages) {
    src(E.y, `Florida Division of Elections, ${el} summary report`, p.url);
    const seenT = new Set();
    for (const t of summary(p.html)) {
      const sig = JSON.stringify(t); if (seenT.has(sig)) continue; seenT.add(sig); // some special pages print a table twice
      // which of our contests this table is: same race code, district, group; party from the page or from the extract
      const cand = [...ours.keys()].filter(k => { const [e, c, , j1, j2, pk] = k.split('|'); return e === el && c === t.code && j1 === t.dist && j2 === t.grp && (!t.party || pk === t.party); });
      const exact = cand.filter(k => k.split('|')[5] === (t.party || ''));
      let keys = t.party ? exact : (exact.length ? exact : cand);
      // special-election pages put each party's primary in its own table without a party in the link: use the
      // candidates' party labels
      if (keys.length > 1) { const ps = new Set(t.cands.map(c => c.party)); if (ps.size === 1 && [...ps][0]) keys = keys.filter(k => k.split('|')[5] === [...ps][0]); }
      // special primaries: one table holds every party's primary candidates, unlabeled; it is checked against them together
      if (keys.length > 1 && t.cands.some(c => c.party)) throw new Error('ambiguous summary table ' + E.date + ' ' + t.code + ' ' + t.dist + ' ' + t.grp + ' ' + keys.join(' / '));
      if (keys.length > 1) {
        const mine = keys.flatMap(k => ours.get(k)), sum = mine.reduce((a, m) => a + m.votes, 0), tot = t.cands.reduce((a, c) => a + c.votes, 0);
        if (sum !== tot) notes.push({ y: E.y, text: `${el}: the Division's combined summary report (${p.url}) prints ${t.title} ${t.link} with ${t.cands.map(c => `${c.name} ${c.votes.toLocaleString('en-US')}`).join(', ')} (total ${tot.toLocaleString('en-US')}); its per-party reports (&Party=${keys.map(k => k.split('|')[5]).join(' / &Party=')}) and the results extract give ${sum.toLocaleString('en-US')} in total, which is what is published` });
      }
      if (!keys.length) { // a contest the summary report prints and the extract lacks: it ships from the report
        const k0 = classify(t.code, t.link, t.dist, t.grp, '', '');
        for (const c of t.cands) b.add({ y: E.y, el, status, sp: E.sp, primary: t.party && k0.o !== 'b' ? PRIMARY[t.party] || t.party : null, src: { label: `Florida Division of Elections, ${el} summary report`, url: p.url }, ...k0, name: c.name, party: k0.o === 'b' ? '' : c.party === 'NOP' ? 'NONPARTISAN' : c.party, votes: c.votes, writein: c.party === 'WRI' });
        notes.push({ y: E.y, text: `${el}: the Division's summary report (${p.url}) lists ${t.title} "${t.link}" (${t.cands.map(c => `${c.name} ${c.votes.toLocaleString('en-US')}`).join(', ')}), which is not in the Division's results extract for this election; it is published from the summary report` });
      }
      const key = keys.length ? keys : [[el, t.code, t.link, t.dist, t.grp, t.party].join('|')];
      compare(E.y, el, key, t.cands.map(c => ({ ...c, name: c.name.split(' / ')[0] })), 'Division summary report');
      if (t.code === 'GOV' && t.cands.some(c => c.name.includes(' / '))) compare(E.y, el, key.map(k => k.replace('|GOV|', '|LTG|')), t.cands.map(c => ({ ...c, name: c.name.split(' / ')[1] })), 'Division summary report');
    }
  }
  for (const [k, v] of ours) if (k.startsWith(el + '|') && !v.used && !k.split('|')[1].startsWith('PPC')) checks.push({ what: `${E.y} ${el} ${k.split('|').slice(1).filter(Boolean).join(' ')}: contest in the Division summary report`, ours: 1, official: 0 });
}

// ---- 2026 general: Florida Election Watch ("2026 General Election November 3, 2026 Official Election Results") ----
{
  const y = 2026, home = read(get(ST, EW, 'EW2026_Home.html'));
  const banner = clean((home.match(/2026 General Election<br \/>[\s\S]*?<\/span>/i) || [''])[0].replace(/<br \/>/gi, ' | '));
  const status = /\|\s*Official Election Results/i.test(banner) ? 'official' : 'unofficial';
  const el = '2026 General Election';
  const INFO = 'https://flelectionfiles.floridados.gov/enightfilespublic/20261103_ElecResultsFL_PipeDlm_Info.txt';
  const info = read(get(ST, INFO, '20261103_ElecResultsFL_PipeDlm_Info.txt'));
  const raceName = new Map([...info.matchAll(/\[r\|FLDOS\|\d+\|([^|]+)\|[^|]*\|(\d+)\]/g)].map(m => [m[2], m[1].replace(/\s+/g, ' ').trim()]));
  const fullName = d => { const hits = [...raceName.values()].filter(n => n === d || n.endsWith(': ' + d)); return hits.length === 1 ? hits[0] : d; };
  const PAGES = ['FederalOffices/USSenator', 'FederalOffices/USRepresentative', 'StateOffices/Governor', 'StateOffices/AttorneyGeneral', 'StateOffices/ChiefFinancialOfficer', 'StateOffices/CommissionerOfAgriculture', 'DistrictOffices/StateSenator', 'DistrictOffices/StateRepresentative', 'DistrictOffices/SpecialDistricts', 'JudicialOffices/SupremeCourt', 'JudicialOffices/DistrictCourtOfAppeal', 'JudicialOffices/CircuitCourt', 'Amendments'];
  const tables = []; let govNames = [];
  for (const p of PAGES) {
    const h = read(get(ST, EW + p, 'EW2026_' + p.replace('/', '_') + '.html'));
    for (const blk of h.split('/ContestResultsByCounty/').slice(1)) {
      const id = blk.match(/^(\d+)/)[1], rn = raceName.get(id); if (!rn) throw new Error('no race name for Election Watch id ' + id);
      const body = blk.split('</tbody>')[0];
      const cands = [...body.matchAll(/grid-cell">\s*([^<]+?)\s*<\/td>\s*<td class="pt-2 font-weight-normal grid-cell">([^<]*)<\/td>\s*<td[^>]*>\s*<span>([\d,]+)<\/span>/g)].map(x => ({ name: clean(x[1]), party: x[2].trim(), votes: num(x[3]) }));
      if (/^Governor/.test(rn)) govNames = cands.map(c => c.name.split(' and '));
      tables.push({ rn, cands, url: EW + p });
    }
  }
  const url = 'https://flelectionfiles.floridados.gov/enightfilespublic/20261103_ElecResultsFL.txt';
  const source = src(y, `Florida Division of Elections, November 3, 2026 General Election ${status} results file (Florida Election Watch)`, url);
  src(y, 'Florida Division of Elections, November 3, 2026 General Election race names (Florida Election Watch)', INFO);
  for (const p of PAGES) src(y, `Florida Election Watch, 2026 General Election ${status} results: ${p}`, EW + p);
  load({ y, el, status, sp: false, file: get(ST, url, 'FL2026.txt'), source, partyRows: null, raceNames: fullName, govNames });
  // our keys for 2026 carry the file's RaceName; Election Watch names add "Amendment No. N:" / court prefixes
  for (const t of tables) {
    const keys = [...ours.keys()].filter(k => { const [e, c, d] = k.split('|'); return e === el && c !== 'LTG' && fullName(d) === t.rn; });
    if (keys.length !== 1) { checks.push({ what: `2026 ${el} ${t.rn}: contest in the results file (Florida Election Watch)`, ours: keys.length, official: 1 }); continue; }
    const gov = /^Governor/.test(t.rn);
    compare(y, el, keys[0], t.cands.map(c => ({ ...c, name: gov ? c.name.split(' and ')[0] : c.name, party: c.party === 'Write-In' ? 'WRI' : '' })), 'Florida Election Watch');
    if (gov) compare(y, el, keys[0].replace('|GOV|', '|LTG|'), t.cands.map(c => ({ ...c, name: c.name.split(' and ')[1], party: '' })), 'Florida Election Watch');
  }
  for (const [k, v] of ours) if (k.startsWith(el + '|') && !v.used) checks.push({ what: `2026 ${el} ${k.split('|').slice(1).filter(Boolean).join(' ')}: contest on Florida Election Watch`, ours: 1, official: 0 });
}

// presidential preference primaries: the Division also reports the statewide vote by congressional district (race PPC);
// those tables are checked above against the extract's PPC rows and are not separate contests
write(ST, { authority: 'Florida Department of State, Division of Elections', sources, contests: b.contests(), checks, notes });
