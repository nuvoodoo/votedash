'use strict';
// Maryland: State Board of Elections. Every general and primary 2016-2026 (MD holds state elections only in even years;
// odd-year elections in MD are municipal or special and are handled below). Votes come from the official election-data
// CSVs, one per county (candidate files with every contest on the county's ballot: federal, state, judicial, county, municipal,
// party offices; question files with every state and local ballot question). A contest that spans counties is summed over
// the county files. Checks: every row and every Totals row of every contest on the official HTML results pages (the
// per-county pages and the statewide / district pages), plus the seat count ("Vote for N") and question choice wording,
// which the CSVs do not carry.
const fs = require('fs');
const { get, csv, builder, write, num } = require('../lib');
// files are UTF-8 or Windows-1252 (2018 county CSVs, 2022 results pages)
const text = f => { const b = fs.readFileSync(f); let s; try { s = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { s = b.toString('latin1'); } return s.replace(/^﻿/, ''); };
const st = 'MD', SBE = 'https://elections.maryland.gov/elections/';
const E = [ // y, g: G general / P primary; res: results index; data: election-data folder; cand / q: file-name patterns (group 1 = county, group 2 = party)
  { y: 2016, g: 'G', res: 'archive/2016/results/general/index.html', data: 'archive/2016/election_data/', cand: /^(.*?)_County_2016_General\.csv$/, q: /^(.*?)_Questions_County_2016\.csv$/ },
  { y: 2016, g: 'P', res: 'archive/2016/results/primary/index.html', data: 'archive/2016/election_data/', cand: /^(.*?)_County_(Democratic|Republican|NonPartisan)_2016_Primary\.csv$/ },
  { y: 2018, g: 'G', res: 'archive/2018/results/general/index.html', data: 'archive/2018/election_data/', cand: /^(.*?)_County_2018_General\.csv$/, q: /^(.*?)_Questions_County_2018\.csv$/ },
  { y: 2018, g: 'P', res: 'archive/2018/results/primary/index.html', data: 'archive/2018/election_data/', cand: /^(.*?)_County_(Democratic|Republican|NonPartisan)_2018_Primary\.csv$/ },
  { y: 2020, g: 'G', res: 'archive/2020/results/General/index.html', data: 'archive/2020/election_data/', cand: /^(.*?)_County_2020_General\.csv$/, q: /^(.*?)_Questions_County_2020\.csv$/ },
  { y: 2020, g: 'P', res: 'archive/2020/results/primary/index.html', data: 'archive/2020/election_data/', cand: /^(.*?)_County_(Democratic|Republican|NonPartisan)_2020_Primary\.csv$/ },
  { y: 2022, g: 'G', res: 'archive/2022/general_results/index.html', data: 'archive/2022/election_data/', cand: /^GG22_(\d\d)CountyResults\.csv$/, q: /^GG22_(\d\d)QuestionResults\.csv$/ },
  { y: 2022, g: 'P', res: 'archive/2022/primary_results/index.html', data: 'archive/2022/election_data/', cand: /^GP22_(\d\d)(Democratic|Republican|Non-Partisan)Results\.csv$/ },
  { y: 2024, g: 'G', res: 'archive/2024/General_Results/index.html', data: 'archive/2024/election_data/', cand: /^PG24_(\d\d)CountyResults\.csv$/, q: /^PG24_(\d\d)QuestionResults\.csv$/ },
  { y: 2024, g: 'P', res: 'archive/2024/Primary_Results/index.html', data: 'archive/2024/election_data/', cand: /^PP24_(\d\d)(Democratic|Republican|Non-Partisan)Results\.csv$/ },
  { y: 2026, g: 'G', res: '2026/general_results/index.html', data: '2026/election_data/', cand: /^GG26_(\d\d)CountyResults\.csv$/, q: /^GG26_(\d\d)QuestionResults\.csv$/ },
  { y: 2026, g: 'P', res: '2026/primary_results/index.html', data: '2026/election_data/', cand: /^GP26_(\d\d)(Democratic|Republican|Non-Partisan)Results\.csv$/ },
];

const sp = s => String(s || '').replace(/\s+/g, ' ').trim();
const dist = d => sp(d).replace(/^0+(?=\w)/, '') || null;          // "01A" -> "1A", "04" -> "4"
const ent = s => s.replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&ntilde;?/g, 'ñ').replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n));
const html = s => sp(ent(s.replace(/<[^>]+>/g, ' ')));
// matching key for a name on a results page and in the CSV: the page adds residence / write-in notes in parentheses and
// nickname quotes; the 2022 pages print one name with a replacement character ("Pe�a-Melnyk"), which matches any letter
const nameKey = n => sp(String(n).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\([^)]*\)/g, ' ').replace(/�/g, '?').replace(/[^A-Z? ]+/g, ' '));
const SUFFIX = /^(JR|SR|II|III|IV|V)$/;
const lastTok = k => { const t = k.split(' ').filter(x => x && !SUFFIX.test(x)); return t[t.length - 1] || ''; };
const ckey = n => sp(String(n).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\bcounty\b/g, '').replace(/^saint\b/, 'st').replace(/[^a-z]/g, ''));
const WI = /^other write-?ins?$/i;

// ---- official results pages: { h1, contests: [{ title, d, mag, party, yesno, rows: [[name, total]], total }] }
function resultsPage(f) {
  const t = text(f), h1 = html((t.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '');
  const out = []; let lines = [], title = null, d = null, jctx = null; // jctx: county heading of the local-question page section
  for (const m of t.replace(/<script[\s\S]*?<\/script>/gi, '').matchAll(/<h([2-5])[^>]*>([\s\S]*?)<\/h\1>|<table([^>]*)>([\s\S]*?)<\/table>/gi)) {
    if (m[2] != null) { for (const l of m[2].split(/<br\s*\/?>/i).map(html).filter(Boolean)) lines.push(l); continue; }
    if (/noBorders|Election Results Header/i.test(m[3])) continue;
    let mag = null, yesno = false, party = null, nd; const tl = [];
    for (const l of lines) {
      let mm;
      if ((mm = l.match(/^(?:Congressional |Legislative |Councilmanic |Commissioner )?District\s+(.+)$/i))) nd = mm[1];
      else if ((mm = l.match(/^(.*?)\s*(?:Candidates)?\s*-?\s*Vote for (?:up to )?(\d+)/i))) { mag = +mm[2]; if (mm[1]) party = mm[1]; }
      else if (/Vote Yes or No/i.test(l)) yesno = true;
      else if (/^\(.*precincts reported\)$|^County Break ?Down$|^View Question Text$|^\(For continuance in office\)$|^Results by County$/i.test(l)) continue;
      else tl.push(l.replace(/\s*(County Break ?Down|View Question Text)\s*/gi, ' ').trim());
    }
    // a county heading above a table: the county part of a multi-county district, or (local-question pages) the county the following questions belong to
    let jhere = null; for (const l of lines) { const cn = typeof countyOf === 'function' ? countyOf(l) : null; if (cn) jhere = cn; }
    if (jhere) jctx = jhere;
    if (tl.length) { title = tl.join(' / '); if (!(nd === undefined && tl.length === 1 && countyOf(tl[0]) && d != null)) d = null; } // a table headed only by a county is that county's residency seat of the district above
    if (nd !== undefined) d = nd;
    lines = [];
    // county pages print no "District" heading line for a district contest; the table's own summary names it ("House of Delegates District 36(Cecil County)")
    let dd = d; if (d == null) { const sm = m[3].match(/summary="[^"]*?\bDistrict\s+(\d[0-9A-Za-z-]*?)(?:\(|\s|\.|")/i); if (sm) dd = sm[1]; }
    if (dd == null && title) { const jm = title.match(/Judicial Circuit\s+(\d+)/i); if (jm) dd = jm[1]; } // a judicial circuit's page names its number in the heading
    const c = { title, d: dd, mag, party, yesno, jur: jhere || (/Questions/i.test(h1) ? jctx : null), rows: [], total: null };
    for (const r of m[4].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...r[1].matchAll(/<t([hd])[^>]*>([\s\S]*?)<\/t\1>/gi)].map(x => html(x[2]));
      const pm = cells.length && cells[0].match(/^Precinct\s+(\d{3})-(\d{3})$/i); if (pm) c.pct = pm[1] + ' ' + pm[2]; // Garrett 2016: one table per precinct-level question
      if (!cells.length || cells.some(x => /^(Total|Name)$/i.test(x))) continue;
      const name = cells.find(x => x !== ''); if (name == null) continue;
      const tot = num(cells[cells.length - 2]);
      const party = cells.filter(x => x !== '').slice(1).find(x => /^[A-Za-z]/.test(x) && !/^(NR|N\/A)$/.test(x)) || '';
      if (/^totals?$/i.test(name)) c.total = tot; else c.rows.push([name, tot, party]);
    }
    if (c.rows.length) out.push(c);
  }
  return { h1, contests: out };
}

// ---- county names: code -> name as printed (JurisdictionName in the 2022-2026 question files)
const COUNTY = new Map();
const dataFiles = e => { const base = SBE + e.data; const t = text(get(st, base + 'index.html', `${e.y}/index.html`)); return [...new Set([...t.matchAll(/href\s*=\s*['"]([^'"\/]+\.csv)['"]/gi)].map(m => m[1]))].map(fn => ({ fn, url: base + encodeURI(fn), f: () => get(st, base + encodeURI(fn), `${e.y}/${fn}`) })); };
const table = f => { const r = csv(text(f)).filter(x => x.some(c => sp(c) !== '')); const h = r[0].map(sp); return { h, rows: r.slice(1), col: (x, ...ns) => { for (const n of ns) { const i = h.indexOf(n); if (i >= 0) return sp(x[i]); } return undefined; } }; };
for (const e of E) if (e.y >= 2022 && e.q) for (const df of dataFiles(e).filter(x => e.q.test(x.fn))) { const t = table(df.f()); for (const x of t.rows) COUNTY.set(t.col(x, 'County'), t.col(x, 'JurisdictionName')); }
const byKey = new Map([...COUNTY.values()].map(n => [ckey(n), n]));
const countyOf = s => /^\d\d$/.test(s) ? COUNTY.get(s) : byKey.get(ckey(s.replace(/_/g, ' ')));
if (COUNTY.size !== 24) throw new Error('expected 24 counties, found ' + COUNTY.size);

// ---- office classification
function classify(office) {
  if (/^President( - Vice Pres)?$|^President and Vice President/i.test(office)) return { o: 'f', office: 'PRESIDENT' };
  if (/^U\.?\s?S\.? Senator$/i.test(office)) return { o: 'f', office: 'U.S. SENATOR' };
  if (/^(Rep in Congress|Representative in Congress|U\.?S\.? Congress)$/i.test(office)) return { o: 'f', office: 'U.S. REPRESENTATIVE' };
  if (/^Governor/i.test(office)) return { o: 'x', office: 'GOVERNOR', state: true };
  if (/^(Comptroller|Attorney General)$/i.test(office)) return { o: 'x', office, state: true };
  if (/^State Senator$/i.test(office)) return { o: 'u', office: 'STATE SENATOR' };
  if (/^House of Delegates$/i.test(office)) return { o: 'l', office: 'HOUSE OF DELEGATES' };
  if (/Circuit Court|Orphans/i.test(office) && /Judge/i.test(office)) return { o: 'c', office, local: true };
  if (/Judge|Appellate|Court of Appeals|Special Appeals|Supreme Court/i.test(office)) return { o: 'c', office };
  if (/Delegates|Alternates/i.test(office)) return { o: 'k', office };           // national convention delegates (by congressional district)
  return { o: 'k', office, local: true };
}

const b = builder(st), checks = [], sources = {}, notes = [];
const seen = new Set(); const check = (what, ours, official) => { if (seen.has(what)) return; seen.add(what); checks.push({ what, ours, official }); };

for (const e of E) {
  const tag = `${e.y}${e.g}`, resBase = SBE + e.res.replace(/[^/]*$/, '');
  // ---- results pages
  const idx = text(get(st, SBE + e.res, `pages/${tag}/index.html`));
  const links = [...new Set([...idx.matchAll(/href\s*=\s*['"]([^'"#?]+\.html)['"]/gi)].map(m => m[1]).filter(l => !/^(\/|http|\.\.)/.test(l) && /results/i.test(l) && !/detail|_p\d|results_p/i.test(l)))];
  const pages = links.map(l => ({ url: resBase + l, ...resultsPage(get(st, resBase + l, `pages/${tag}/${l}`)) })).filter(p => /^Official /i.test(p.h1));
  if (!pages.length) throw new Error(tag + ': no results pages');
  const el = pages[0].h1.match(/^Official (.*? Election)/i)[1];          // "2016 Presidential General Election"
  for (const p of pages) { const m = p.h1.match(/ results for (.+)$/i); p.county = m ? countyOf(m[1]) || null : null; p.what = m ? m[1] : p.h1; }
  // running mates printed on the results pages ("Larry Hogan and Boyd K. Rutherford"), for files that list the governor only
  const mates = new Map();
  for (const p of pages) for (const c of p.contests) if (/Governor/i.test(c.title || '')) for (const [n] of c.rows) { const m = n.split(/ and /i); if (m.length === 2) mates.set(nameKey(m[0]), sp(m[1])); }

  // ---- data files
  sources[e.y] = sources[e.y] || [];
  const files = dataFiles(e).filter(x => e.cand.test(x.fn) || (e.q && e.q.test(x.fn)));
  const raw = [];  // { county, primary, office, d, name, party, wi, votes, against, q }
  for (const df of files) {
    const isQ = e.q && e.q.test(df.fn), mm = (isQ ? e.q : e.cand).exec(df.fn), county = countyOf(mm[1]);
    if (!county) throw new Error('no county for ' + df.fn);
    const primary = mm[2] ? (/non/i.test(mm[2]) ? 'nonpartisan' : mm[2]) : null;
    sources[e.y].push({ label: `${el} - ${county}${primary ? ' ' + (primary === 'nonpartisan' ? 'Non-Partisan' : primary) : ''} ${isQ ? 'question' : 'candidate'} results (CSV)`, url: df.url });
    const t = table(df.f());
    for (const x of t.rows) {
      if (isQ) {
        const how = t.col(x, 'How it Runs?'), qn = t.col(x, 'Question Number', 'QuestionNumber').replace(/^0+(?=\d)/, '');
        raw.push({ county, q: true, state: /^state$/i.test(how), d: 'Question ' + qn, how, votes: [t.col(x, 'Total Votes'), t.col(x, 'Total Votes Against'), t.col(x, 'Total 3rd option')].map(v => v === undefined || v === '' ? null : num(v)) });
      } else {
        const against = t.col(x, 'Total Votes Against');
        raw.push({ county, primary, office: t.col(x, 'Office Name'), d: dist(t.col(x, 'Office District')), name: t.col(x, 'Candidate Name'), party: t.col(x, 'Party'), wi: t.col(x, 'Write-In?') === 'Y', votes: num(t.col(x, 'Total Votes')), against: against ? num(against) : null });
      }
    }
  }
  // statewide-executive office names that appear in a single county's files are that county's offices (Baltimore City Comptroller)
  const spread = new Map();
  for (const r of raw) if (!r.q) { const k = [r.primary, r.office, r.d].join('|'); if (!spread.has(k)) spread.set(k, new Set()); spread.get(k).add(r.county); }

  // ---- contests
  const C = new Map(); // key -> { meta, rows: Map(rowName -> { n, p, wi, by: Map(county -> votes) }), labels }
  const put = (meta, rowName, party, wi, county, v) => {
    const k = [meta.o, meta.office, meta.d, meta.jur, meta.primary, meta.q ? 'q' : ''].join('|');
    let c = C.get(k); if (!c) C.set(k, c = { ...meta, rows: new Map() });
    const rk = wi && WI.test(rowName) ? '#W' : rowName;
    const e2 = c.rows.get(rk) || { n: rowName, p: party, wi: rk === '#W', by: new Map() }; c.rows.set(rk, e2);
    e2.by.set(county, (e2.by.get(county) || 0) + v);
  };
  for (const r of raw) {
    if (r.q) {
      const meta = { o: 'b', office: 'BALLOT QUESTION', d: r.d, jur: r.state ? null : r.county, primary: null, q: true };
      r.votes.forEach((v, i) => { if (v != null) put(meta, '#' + i, '', false, r.county, v); });
      continue;
    }
    const cl = classify(r.office);
    const local = cl.local || (cl.state && spread.get([r.primary, r.office, r.d].join('|')).size === 1);
    const meta = { o: cl.state && local ? 'k' : cl.o, office: cl.office, d: r.d, jur: local ? r.county : null, primary: r.primary };
    if (r.against != null) { // retention: "Judge ... - Name", Yes / No
      const m2 = { ...meta, office: `${cl.office} - ${sp(r.name)}`, yesno: true, judge: sp(r.name) };
      put(m2, 'Yes', '', false, r.county, r.votes); put(m2, 'No', '', false, r.county, r.against); continue;
    }
    if (meta.office === 'GOVERNOR' && meta.o === 'x') {
      const [gov, mate0] = sp(r.name).split(/ and /i), mate = mate0 || (WI.test(gov) ? null : mates.get(nameKey(gov)));
      put(meta, gov, r.party, r.wi, r.county, r.votes);
      if (mate || (r.wi && WI.test(gov))) put({ ...meta, office: 'LIEUTENANT GOVERNOR', lg: true }, mate || gov, r.party, r.wi, r.county, r.votes);
      continue;
    }
    put(meta, sp(r.name), r.party, r.wi, r.county, r.votes);
  }

  // ---- match results-page contests to ours; checks
  const tot = (row, county) => county ? (row.by.get(county) || 0) : [...row.by.values()].reduce((a, v) => a + v, 0);
  const list = [...C.values()].filter(c => !c.lg);
  const label = (c, county) => `${e.y} ${el}${c.primary ? ' (' + c.primary + ')' : ''}${county ? ' ' + county : ''}${c.jur && !county ? ' ' + c.jur : ''} ${c.office}${c.d ? ' ' + c.d : ''}`;
  const unmatched = [];
  for (const p of pages) for (const pc of p.contests) {
    const inScope = c => !p.county || [...c.rows.values()].some(r => r.by.has(p.county));
    const named = pc.rows.filter(([n]) => !WI.test(n));
    let cands;
    const qm = (pc.title || '').match(/Question\s+([A-Z0-9-]+)\b/);
    if (qm && !pc.yesno && (/question/i.test(p.what) || named.every(([n]) => /^(for|against)\b/i.test(n)) || named.length === 3)) {
      cands = list.filter(c => c.q && c.d === 'Question ' + qm[1] + (pc.pct ? ' ' + pc.pct : '') && inScope(c) && c.rows.size >= pc.rows.length);
      if (cands.length > 1 && pc.jur && !p.county) { const f2 = cands.filter(c => c.jur === pc.jur); if (f2.length) cands = f2; }
      if (cands.length > 1) { const ex = cands.filter(c => c.rows.size === pc.rows.length); if (ex.length) cands = ex; }
      if (cands.length > 1) cands = cands.filter(c => p.county ? c.jur === p.county : !c.jur);
      if (cands.length > 1 && p.county) cands = cands.filter(c => c.jur);
    } else if (pc.yesno || (named.length === 2 && /^yes$/i.test(named[0][0]) && /^no$/i.test(named[1][0]))) {
      const tk = nameKey(pc.title || '');
      cands = list.filter(c => c.yesno && inScope(c) && tk.includes(nameKey(c.judge)));
    } else {
      // every row of the page's contest is a row of ours (the page leaves out candidates with no votes in its scope, e.g. one
      // county part of a district); a county heading above a table in a district contest is the residency seat's county (the votes are the seat's, all counties)
      const sc = p.county;
      cands = list.filter(c => !c.q && !c.yesno && (!sc || [...c.rows.values()].some(r => r.by.has(sc))) && c.rows.size >= pc.rows.length && pc.rows.every(([n]) => matchRow(c, n, sc, c.rows.size !== pc.rows.length) !== null));
      if (cands.length > 1 && pc.party) { const pp = /non/i.test(pc.party.replace(/\s*ballots?$/i, '')) ? 'nonpartisan' : pc.party.replace(/\s*ballots?$/i, ''); const f2 = cands.filter(c => c.primary && c.primary.toLowerCase() === pp.toLowerCase()); if (f2.length) cands = f2; }
      if (cands.length > 1 && pc.d) { const f2 = cands.filter(c => c.d === dist(pc.d)); if (f2.length) cands = f2; }
      if (cands.length > 1) { const exact = cands.filter(c => c.rows.size === pc.rows.length); if (exact.length) cands = exact; }
      if (cands.length > 1 && !pc.d) { const f2 = cands.filter(c => c.d == null); if (f2.length) cands = f2; } // a page without a district is the contest as a whole, not a district's part of it
      if (cands.length > 1) { const f2 = cands.filter(c => nameKey(pc.title || '').includes(nameKey(c.office)) || sameOffice(pc.title || '', c.office)); if (f2.length) cands = f2; }
    }
    if (cands.length !== 1) { unmatched.push({ p, pc, n: cands.length }); continue; }
    const c = cands[0], where = p.county;
    if (pc.mag && !c.mag) c.mag = pc.mag;
    if (c.q && !c.labels) c.labels = pc.rows.map(r => r[0]), c.qtitle = pc.title;
    let all = 0;
    // a page that lists only some of the contest's rows (a residency seat of a multi-seat district) totals only those rows
    const partial = !c.q && !c.yesno && c.rows.size !== pc.rows.length, shown = new Set(partial ? pc.rows.map(([n]) => matchRow(c, n, where, true)) : []);
    pc.rows.forEach(([n, v], i) => {
      const row = c.q || c.yesno ? [...c.rows.values()][i] : matchRow(c, n, where, partial);
      check(`${label(c, where)} ${n}`, row ? tot(row, where) : null, v);
    });
    if (c.q) [...c.rows.values()].slice(pc.rows.length).forEach((r, i) => check(`${label(c, where)} option ${pc.rows.length + i + 1}`, tot(r, where), 0)); // the board's file lists a further option the results page does not
    for (const r of c.rows.values()) if (!partial || shown.has(r)) all += tot(r, where);
    if (pc.total != null) check(`${label(c, where)} contest total`, all, pc.total);
  }
  for (const u of unmatched) check(`${e.y} ${el} ${u.p.what}: ${u.pc.title || ''}${u.pc.d ? ' District ' + u.pc.d : ''}${u.pc.party ? ' (' + u.pc.party + ')' : ''} [${u.pc.rows.map(r => r[0]).slice(0, 3).join(', ')}] on the results page, ${u.n ? u.n + ' contests in the data fit' : 'not found in the data'}`, u.n, 1);

  // ---- ship
  for (const p of pages) sources[e.y].push({ label: `Official ${el} results for ${p.what}`, url: p.url });
  for (const c of C.values()) {
    const base = c.lg ? C.get(['x', 'GOVERNOR', c.d, c.jur, c.primary, ''].join('|')) : c;
    const mag = base.mag || 1;
    [...c.rows.values()].forEach((r, i) => {
      const name = c.q ? (c.labels ? c.labels[i] : ['FOR', 'AGAINST', 'OPTION 3'][+r.n.slice(1)]) : r.n;
      // sp: the 2024 Prince George's County Council At-Large seat on the November 2024 ballot is the one the board lists as the
      // "Prince George's Special General Election" (elections.maryland.gov/elections/archive/2024/special_primary/index.html)
      b.add({ y: e.y, el, o: c.o, office: c.office, d: c.d, jur: c.jur, sp: e.y === 2024 && e.g === 'G' && c.jur === "Prince George's County" && /COUNCIL.*AT LARGE/i.test(c.office), primary: c.primary, mag, name, party: r.p, votes: tot(r), writein: r.wi, src: { url: SBE + e.data + 'index.html', label: `${el} - results by county (CSV)` } });
    });
  }
}

// ---- special elections (the board's special-election pages; SBE lists no others 2016-2026). Each page is the board's official
// results page for the district / county; every row ships, the Totals row of each contest is checked.
const PG = "Prince George's County";
for (const s of [
  { y: 2020, el: '2020 Special 7th Congressional Primary Election', page: 'archive/2020/results/special_primary/gen_results_2020_7_009X.html', primary: true },
  { y: 2020, el: '2020 Special 7th Congressional General Election', page: 'archive/2020/results/special_general/gen_results_2020_3_009X.html' },
  { y: 2024, el: "2024 Prince George's Special Primary Election", page: 'archive/2024/special_primary/primary_results/gen_results_2024_by_county_17.html', primary: true, jur: PG },
  { y: 2025, el: "2025 Prince George's Special Primary Election", page: 'archive/2025/SP_Primary_Results/gen_results_2025_by_county_17.html', primary: true, jur: PG },
  { y: 2025, el: "2025 Prince George's Special General Election", page: 'archive/2025/SG_General_Results/gen_results_2025_by_county_17.html', jur: PG },
]) {
  const url = SBE + s.page, pg = resultsPage(get(st, url, `specials/${s.y}-${s.page.replace(/[^A-Za-z0-9.]+/g, '_')}`));
  if (!/^Official /i.test(pg.h1)) throw new Error('special page not official: ' + pg.h1);
  (sources[s.y] = sources[s.y] || []).push({ label: pg.h1.replace(/^Official /i, 'Official '), url });
  for (const c of pg.contests) {
    if (!c.title) continue; // the page's own header table (links, last-updated line)
    const cl = classify(c.title.replace(/^.* for /i, '')), party = c.party && /^non/i.test(c.party) ? 'nonpartisan' : c.party;
    let all = 0;
    for (const [n, v, p] of c.rows) {
      all += v;
      b.add({ y: s.y, el: s.el, o: s.jur ? 'k' : cl.o, office: cl.office, d: c.d ? dist(c.d) : null, jur: s.jur, sp: true, primary: s.primary ? party : null, mag: c.mag || 1, name: n, party: p, votes: v, writein: WI.test(n), src: { url, label: pg.h1 } });
    }
    if (c.total != null) check(`${s.el} ${c.title}${c.d ? ' District ' + c.d : ''}${party ? ' (' + party + ')' : ''} contest total`, all, c.total);
  }
}
// 2022 Prince George's County Council District 8 special primary (Jan 4, 2022): the board's PDF "Official Primary Election
// Results" (elections.maryland.gov/elections/archive/2022_special/PG_Special_Primary_Results.pdf), a text PDF whose own header reads
// "UNOFFICIAL RESULTS" (run 01/14/22); transcribed to transcribed/PG22_special_primary_D8.csv. The special general's results are only
// on a county-hosted PDF the county server refuses to serve (see need/MD.json).
{
  const url = SBE + 'archive/2022_special/PG_Special_Primary_Results.pdf', el = "2022 Prince George's Special Primary Election (District 8)";
  const t = table(require('path').join(__dirname, '../../../../../votedash-certified-raw/MD/transcribed/PG22_special_primary_D8.csv').replace(/\\/g, '/'));
  let all = 0, tot = null;
  for (const x of t.rows) { const n = t.col(x, 'name'), v = num(t.col(x, 'total')); if (n === 'Total') { tot = v; continue; } all += v; b.add({ y: 2022, el, status: 'unofficial', o: 'k', office: 'COUNTY COUNCIL', d: '8', jur: PG, sp: true, primary: 'Democratic', mag: 1, name: n, party: t.col(x, 'party'), votes: v, src: { url, label: 'Special Primary Election, Summary by Canvass, Prince George\'s (PDF)' } }); }
  check(`${el} COUNTY COUNCIL District 8 (Democratic) total, scan's printed total`, all, tot);
  (sources[2022] = sources[2022] || []).push({ label: 'Prince George\'s special primary results, District 8 (PDF; header reads UNOFFICIAL RESULTS, transcribed)', url });
  notes.push({ y: 2022, text: 'Read from the board\'s Special Primary Election results PDF for Prince George\'s County, Council District 8 (Jan 4, 2022); the document\'s header reads "UNOFFICIAL RESULTS" and its statistics block shows 4 of 5 precincts counted.' });
}

function firstOk(a, b) { const x = a.split(' ')[0], y = b.split(' ')[0]; return x === y || (x.length === 1 && y[0] === x) || (y.length === 1 && x[0] === y) || (x.length >= 3 && y.startsWith(x)) || (y.length >= 3 && x.startsWith(y)); } // Joe and Jim are two people; Dan and Daniel are one
function OFFTOK(s) { return nameKey(s).replace(/\b(OF|THE|FOR)\b/g, ' ').split(' ').filter(Boolean); }
function sameOffice(title, office) { const w = OFFTOK(title); return OFFTOK(office).every(t => w.some(x => (x.length >= 3 && t.length >= 3) && (x.startsWith(t) || t.startsWith(x)))); } // 'REP Cent Committee' = 'Republican Central Committee'
// a page row name against a contest's rows (exact key; "?" wildcard; running-mate / "Trump/ Pence" forms by the first name's
// surname when that is unique in the contest); returns the row or null
function matchRow(c, n, county, strict) {
  if (WI.test(n)) return c.rows.get('#W') || null;
  const rows = [...c.rows.values()].filter(r => !r.wi || !WI.test(r.n));
  const k = nameKey(n), first = nameKey(n.split(/ and |\//i)[0]);
  for (const kk of [k, first]) {
    const exact = rows.filter(r => nameKey(r.n) === kk); if (exact.length === 1) return exact[0];
    const pre = kk.length >= 6 ? rows.filter(r => nameKey(r.n).startsWith(kk + ' ')) : []; if (pre.length === 1) return pre[0]; // "Uncommitted" = "Uncommitted To Any Presidential Candidate"
    if (kk.includes('?')) { const re = new RegExp('^' + kk.replace(/\?/g, '[A-Z]') + '$'); const w = rows.filter(r => re.test(nameKey(r.n))); if (w.length === 1) return w[0]; }
  }
  if (strict) return null; // no surname-only fallback when the page lists fewer rows than the contest
  const lt = lastTok(first), byLast = rows.filter(r => lastTok(nameKey(r.n)) === lt && (/\/| and /i.test(n) || firstOk(k, nameKey(r.n)))); // same surname and a compatible first name
  return byLast.length === 1 && lt ? byLast[0] : null;
}

write(st, { authority: 'Maryland State Board of Elections', sources, contests: b.contests(), checks, notes });
