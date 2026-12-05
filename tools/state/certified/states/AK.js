'use strict';
// Alaska Division of Elections: official results of every state-run election 2016-2026 that the Division publishes:
// general elections, primary elections (partisan ballots ADL/AD and REP through 2020; the nonpartisan top-four primary
// from 2022), the 2022 special primary and special general election for U.S. Representative, and every contest on them
// (federal, governor / lieutenant governor, legislature, judicial retention, ballot measures). REAA (regional school
// board) elections are below the statewide ones.
// Candidate figures are first-choice votes as printed in the Division's precinct files; from the 2022 special general
// election on, contests are ranked-choice: each carries its official final round (contest.rcv) and every round of the
// Division's RCV Detailed Report (contest.rounds).
// Checks, per election, against the Division's own stated totals:
//   2016, 2018  statewide results summary (results.txt), every candidate and write-in line
//   2020        Election Summary Report XML (OFFICIAL RESULTS), every candidate line
//   2022        the precinct report's own "Total" row per contest, and the Election Summary Report XML
//   2024, 2026  Election Summary Report PDF (OFFICIAL RESULTS), every candidate line and the contest's Total Votes
// Recounted contests take the Division's official recount results instead of the canvass figures, checked against the
// recount document's own Total Votes; the canvass figures are quoted in a note.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { get, text, csv, num, builder, write } = require('../lib');
const st = 'AK';
const b = builder(st), checks = [], sources = {}, notes = [];
const pdfRaw = f => execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
const clean = s => String(s || '').replace(/&#xD;&#xA;|&#xA;|&#xD;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/[\u0096–—�]/g, '-').replace(/\s+/g, ' ').trim();
const nk = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, ''); // name key for matching across files
const addSrc = (y, label, url) => { const l = sources[y] ||= []; if (!l.some(s => s.url === url)) l.push({ label, url }); };
const fmt = n => n == null ? 'none' : Number(n).toLocaleString('en-US');

// ---------- contest titles ----------
// title as printed -> { o, office, d, ballot, sp, ticket } or null (statistics rows). Unknown titles stop the import.
let RECALL = false; // set while reading a recall election's report
function classify(title) {
  let r = clean(title).replace(/^"+|"+$/g, '').replace(/\s*\(Vote for\s+\d+\)$/i, '');
  let ballot = null, sp = false, m;
  if ((m = r.match(/^(.*?)\s*\((ADL|AD|R|REP)\)$/)) || (m = r.match(/^(.*?) (ADL|AD|REP)$/))) { r = m[1]; ballot = m[2] === 'R' ? 'REP' : m[2]; }
  if ((m = r.match(/^(.*?)\s*\(Special General\)$/i))) { r = m[1]; sp = true; }
  const U = r.toUpperCase();
  const out = (o, office, d = null, extra = {}) => ({ o, office, d, ballot, sp, ...extra });
  if (/^RACE STATISTICS$/.test(U)) return null;
  if (/^U\.?S\.? PRESIDENT/.test(U)) return out('f', 'U.S. PRESIDENT');
  if (/^U\.?S\.? SENATOR$/.test(U)) return out('f', 'U.S. SENATE');
  if (/^U\.?S\.? REPRESENTATIVE$/.test(U)) return out('f', 'U.S. HOUSE');
  if (/^GOVERNOR ?\/ ?(LT\.?|LIEUTENANT) GOVERNOR$/.test(U)) return out('x', 'GOVERNOR', null, { ticket: true });
  if (U === 'GOVERNOR') return out('x', 'GOVERNOR');
  if (U === 'LIEUTENANT GOVERNOR') return out('x', 'LIEUTENANT GOVERNOR');
  if ((m = U.match(/^SENATE DISTRICT ([A-T])$/))) return out('u', 'STATE SENATE', m[1]);
  if ((m = U.match(/^HOUSE DISTRICT (\d+)$/))) return out('l', 'STATE HOUSE', m[1]);
  if (/^(BALLOT MEASURE|BM ?#)/.test(U)) return out('b', 'BALLOT MEASURE', r);
  // REAA (regional school board) seats, advisory questions and board-size questions; in a recall election the seat is the question
  if ((m = r.match(/^REAA (\d+(?:-\d+)?)(?:,\s*SEAT\s+([A-Z])|\s+(Advisory Question|Board Expansion))$/i))) {
    const jur = 'REAA ' + m[1];
    return m[2] ? (RECALL ? out('b', 'RECALL', 'Seat ' + m[2].toUpperCase(), { jur }) : out('k', 'SCHOOL BOARD', 'Seat ' + m[2].toUpperCase(), { jur })) : out('b', 'BALLOT MEASURE', m[3], { jur });
  }
  // judicial retention: "Supreme Crt-Justice Bolger", "Sup Court JD1 George", "Superior Court JD3 - Morse", "Dis Court JD3 Chung"
  if ((m = r.match(/^(Supreme (?:Crt|Court)|Court of Appeals|Sup(?:erior)? Court|Dis(?:trict)? Court)\s*(JD\d)?\s*-?\s*(?:Justice |Judge )?(.+)$/i))) {
    const court = /^Supreme/i.test(m[1]) ? 'SUPREME COURT' : /Appeals/i.test(m[1]) ? 'COURT OF APPEALS' : /^Sup/i.test(m[1]) ? 'SUPERIOR COURT' : 'DISTRICT COURT';
    return out('c', court + (m[2] ? ', ' + m[2].toUpperCase() + ' (JUDICIAL DISTRICT ' + m[2].slice(2) + ')' : ''), clean(m[3]));
  }
  throw new Error(`unknown contest title "${title}"`);
}
const ck = c => [c.o, c.office, String(c.d || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), c.ballot || '', c.sp ? 'SP' : '', c.jur || ''].join('|');
const lab = c => `${c.jur ? c.jur + ' ' : ''}${c.office}${c.d ? ' ' + c.d : ''}${c.ballot ? ' (' + c.ballot + ' ballot)' : ''}${c.sp ? ' (special)' : ''}`;
const isWrite = n => /^write-?in/i.test(clean(n));
const isStat = n => /^(Number of Precincts|Registered Voters|Times Counted|Times Cast|Total Votes|Cards Cast|Overvotes|Undervotes)/i.test(clean(n));
const PARTY = { NA: 'NO PARTY', NON: 'NO PARTY', N: 'NO PARTY', UN: 'NO PARTY', UND: 'NO PARTY', U: 'NO PARTY', GRE: 'GREEN', GRN: 'GREEN' };
const party = p => PARTY[clean(p).toUpperCase()] || clean(p);
// "Sullivan, Dan - R" / "Blatchford, Edgar - DEM": name and the party code printed after it
const splitParty = n => { const m = clean(n).match(/^(.*?) - ([A-Z]{1,4}(?:\/[A-Z]{2,4})?)$/); return m ? [m[1], m[2]] : [clean(n), '']; };
const ticketName = n => clean(n).replace(/\s*\/\s*/g, '/');

// per-election accumulation: contest key -> { c, cand: Map(nameKey -> { name, party, v }), w }
function acc() {
  const m = new Map();
  return {
    m,
    add(c, name, p, v, w) {
      const e = m.get(ck(c)) || { c, cand: new Map(), w: 0 }; m.set(ck(c), e);
      if (w) { e.w += v; return; }
      const k = nk(name), x = e.cand.get(k) || { name: ticketName(name), party: p, v: 0 }; x.v += v; if (!x.party && p) x.party = p; e.cand.set(k, x);
    },
  };
}
// official totals: contest key -> { c, cand: Map(nameKey -> v), w, total? }
function offAdd(o, c, name, v, w) { const e = o[ck(c)] ||= { c, cand: new Map(), w: 0 }; if (w) e.w += v; else e.cand.set(nk(name), (e.cand.get(nk(name)) || 0) + v); }

function compare(E, ours, off, label, { writeins = true, total = false } = {}) {
  const P = `${E.y} ${E.tag}`;
  for (const [k, e] of ours.m) {
    const o = off[k], L = lab(e.c);
    if (!o) { checks.push({ what: `${P} ${L} present in ${label}`, ours: 1, official: 0 }); continue; }
    for (const [n, x] of e.cand) checks.push({ what: `${P} ${L} ${x.name} vs ${label}`, ours: x.v, official: o.cand.has(n) ? o.cand.get(n) : null });
    for (const n of o.cand.keys()) if (!e.cand.has(n)) checks.push({ what: `${P} ${L} ${n} only in ${label}`, ours: null, official: o.cand.get(n) });
    if (writeins) checks.push({ what: `${P} ${L} write-in vs ${label}`, ours: e.w, official: o.w });
    if (total) checks.push({ what: `${P} ${L} Total Votes vs ${label}`, ours: [...e.cand.values()].reduce((a, x) => a + x.v, 0) + e.w, official: o.total });
  }
  for (const [k, o] of Object.entries(off)) if (!ours.m.has(k)) checks.push({ what: `${P} ${lab(o.c)} in ${label} but not in the precinct file`, ours: 0, official: 1 });
}

// Election Summary Report (Dominion) PDF, -raw text: blocks "Candidate Party Total" ... "Total Votes N" then the contest title
function summaryPdf(f, noParty = false) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean), out = {};
  for (let i = 0; i < L.length; i++) {
    if (L[i] !== 'Candidate Party Total' && L[i] !== 'Candidate Total') continue;
    const rows = []; let j = i + 1, total = null, held = '';
    for (; j < L.length; j++) {
      const t = L[j].match(/^Total Votes ([\d,]+)$/); if (t) { total = num(t[1]); break; }
      const line = clean(held + ' ' + L[j]);
      const m = line.match(/^(.*?) ([\d,]+) [\d.]+%$/) || (noParty ? line.match(/^(.+, .+?) ([\d,]+)$/) : null); // a REAA runoff report prints no percent column
      if (!m) { if (held.length > 120) throw new Error(`${f}: unparsed line "${line}"`); held = line; continue; } // long name wrapped onto the next line
      held = '';
      const pm = noParty ? null : m[1].match(/^(.*) ([A-Z]{2,4}(?:\/[A-Z]{2,4})?)$/); // party, or a ticket's two parties "DEM/NON"
      rows.push({ name: pm && !isWrite(m[1]) && !/^(YES|NO)$/i.test(m[1]) ? pm[1] : m[1], party: pm ? pm[2] : '', v: num(m[2]) });
    }
    // contest title: the line after the next "Precincts Reported:" line, or the line before it when a page break follows
    let k = j; while (k < L.length && !/^Precincts Reported:/.test(L[k])) k++;
    const t = /^(\d+\/\d+\/\d{4} |Page: |Candidate Party Total|Voters Cast)/.test(L[k + 1] || '') ? L[k - 1] : L[k + 1];
    const c = classify(t); if (!c) continue;
    if (out[ck(c)]) throw new Error(`${f}: contest ${t} twice: ${JSON.stringify(rows[0])} line ${k} [${L.slice(k - 2, k + 3).join(' | ')}] prev ${JSON.stringify(out[ck(c)].rows[0])}`);
    const e = out[ck(c)] = { c, cand: new Map(), w: 0, total, rows };
    for (const r of rows) if (isWrite(r.name)) e.w += r.v; else e.cand.set(nk(r.name), r.v);
  }
  return out;
}
// Election Summary Report XML: per contest, candidate name + total (vot8)
function summaryXml(f) {
  const s = text(f), out = {};
  for (const m of s.matchAll(/<ContestIdGroup contestId="([^"]*)">([\s\S]*?)<\/ContestIdGroup>/g)) {
    const c = classify(m[1]); if (!c) continue;
    const e = out[ck(c)] = { c, cand: new Map(), w: 0, rows: [] };
    for (const x of m[2].matchAll(/<candidateNameTextBox4 candidateNameTextBox4="([^"]*)">[\s\S]*?<Textbox13 vot8="(\d+)"/g)) {
      const [n, p] = splitParty(x[1]);
      e.rows.push({ name: n, party: p, v: +x[2] });
      if (isWrite(n)) e.w += +x[2]; else e.cand.set(nk(n), +x[2]);
    }
  }
  return out;
}

// Statement of Votes Cast (recount) PDF, -raw text: candidate column headers between "Precinct" and "State", the
// jurisdiction total on the "State of Alaska - Total" line (percent columns dropped)
function sovcTotals(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean), names = [], vals = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i] !== 'Precinct') continue;
    const hdr = []; let j = i + 1; for (; j < L.length && L[j] !== 'State'; j++) hdr.push(L[j]);
    if (hdr.some(h => /Registered|Times Cast|Cards Cast|Undervotes/.test(h))) continue;
    const cols = [];
    // a column starts with "Last, First", "Write-in" or "Total Votes"; other lines continue a long name wrapped onto the
    // next line ('J. "Kathy" - R', "Jr. - R"); "(REP)" is the column's party
    for (const h of hdr) {
      if (/^\(.*\)$/.test(h)) cols[cols.length - 1].party = h.slice(1, -1);
      else if (cols.length && !h.includes(',') && !isWrite(h) && h !== 'Total Votes' && !/^(Total Votes|Write-in)$/i.test(cols[cols.length - 1].name)) cols[cols.length - 1].name += ' ' + h;
      else cols.push({ name: h });
    }
    for (const c of cols) c.name = splitParty(c.name)[0];
    let k = j; while (k < L.length && !/^State of Alaska - Total /.test(L[k])) k++;
    const nums = L[k].replace('State of Alaska - Total ', '').split(' ').filter(x => !/%$/.test(x)).map(num);
    if (nums.length !== cols.length) throw new Error(`${f}: ${cols.length} columns, ${nums.length} totals`);
    cols.forEach((c, i2) => { names.push(c); vals.push(nums[i2]); });
  }
  const out = { cand: [], w: 0, total: null };
  names.forEach((c, i) => { if (/^Total Votes$/i.test(c.name)) out.total = vals[i]; else if (isWrite(c.name)) out.w += vals[i]; else out.cand.push({ name: c.name, party: c.party || '', v: vals[i] }); });
  return out;
}
// "Official Recount Results" summary (2018 layout): "Name PARTY votes pct%", "Write-in Votes n pct%", "Total Votes n"
function recount2018(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean), out = { cand: [], w: 0, total: null };
  for (const l of L) {
    let m = l.match(/^Total Votes (\d+)$/); if (m) { out.total = +m[1]; continue; }
    m = l.match(/^Write-in Votes (\d+) [\d.]+%$/); if (m) { out.w = +m[1]; continue; }
    m = l.match(/^(.+, .+?) ([A-Z]{2,4}) (\d+) [\d.]+%$/); if (m) out.cand.push({ name: m[1], party: m[2], v: +m[3] });
  }
  return out;
}
// GEMS "Election Summary Report" HTML (2016/2018 recounts): "Total Votes n" then "Name PARTY votes pct%"
function gemsHtm(f) {
  const t = clean(text(f).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' '));
  const out = { cand: [], w: 0, total: num(t.match(/Total Votes ([\d,]+)/)[1]) };
  const body = t.slice(t.indexOf('Total Votes'));
  for (const m of body.matchAll(/([A-Z][A-Za-z.'" -]+, [A-Za-z.'" -]+?) ([A-Z]{2,4}) ([\d,]+) [\d.]+%/g)) out.cand.push({ name: m[1].trim(), party: m[2], v: num(m[3]) });
  const wm = body.match(/Write-in Votes ([\d,]+)/); if (wm) out.w = num(wm[1]);
  return out;
}
// one contest of a recount Summary Report (a report may hold several recounted contests)
function summaryRecount(f, k) { const s = [summaryPdf(f)[k]]; if (!s[0]) throw new Error(f + ': no contest ' + k); return { cand: s[0].rows.filter(r => !isWrite(r.name)).map(r => ({ name: r.name, party: r.party, v: r.v })), w: s[0].w, total: s[0].total }; }

// ---------- emit one election: precinct sums, except recounted contests which take the recount document's figures ----------
function emit(E, ours, src, recounts = {}) {
  if (!ours.m.size) throw new Error(`${E.el}: no contests parsed`);
  const P = `${E.y} ${E.tag}`;
  for (const k of Object.keys(recounts)) if (!ours.m.has(k)) throw new Error(`${E.el}: recount contest ${k} not in precinct file`);
  for (const [k, e] of ours.m) {
    const c = e.c, el = c.sp ? E.spEl : E.el;
    const primary = c.o === 'b' ? null : E.primary === 'ballot' ? c.ballot : E.primary || null;
    const base = { y: E.y, el, o: c.o, office: c.office, d: c.d, sp: c.sp, primary };
    const rc = recounts[k];
    if (rc) {
      const docs = (Array.isArray(rc) ? rc : [rc]).map(x => ({ ...x, r: x.read() })), fin = docs[docs.length - 1];
      for (const d of docs) addSrc(E.y, d.src.label, d.src.url);
      // party from the precinct file when the recount document prints none
      const pk = new Map([...e.cand.values()].map(x => [nk(x.name).slice(0, 6), x.party]));
      for (const x of fin.r.cand) b.add({ ...base, name: x.name, party: party(x.party) || pk.get(nk(x.name).slice(0, 6)) || '', votes: x.v, src: fin.src });
      b.add({ ...base, name: 'Write-in', votes: fin.r.w, writein: true, src: fin.src });
      for (const d of docs) {
        checks.push({ what: `${P} ${lab(c)} ${d.kind || 'recount'}: candidates + write-in vs its Total Votes`, ours: d.r.cand.reduce((a, x) => a + x.v, 0) + d.r.w, official: d.r.total });
        checks.push({ what: `${P} ${lab(c)} ${d.kind || 'recount'}: same candidates as canvass`, ours: d.r.cand.length, official: e.cand.size });
      }
      const fig = (cands, w) => cands.map(x => `${x.name} ${fmt(x.v)}`).join(', ') + (w ? `, write-in ${fmt(w)}` : '');
      notes.push({ y: E.y, text: `${E.el}, ${lab(c)}: the canvass (${src.label}) gives ${fig([...e.cand.values()], e.w)}; ` + docs.map(d => `${d.src.label} gives ${fig(d.r.cand, d.r.w)}`).join('; ') + `. The ${fin.kind || 'recount'} figures are published.` });
      continue;
    }
    for (const x of e.cand.values()) b.add({ ...base, name: x.name, party: party(x.party), votes: x.v, src });
    if (e.w) b.add({ ...base, name: 'Write-in', votes: e.w, writein: true, src });
  }
}

// ---------- 2016, 2018: GEMS comma text (summary results.txt and one row per precinct x race x candidate) ----------
// columns end "...,name,party,"Total",votes"; primaries carry the ballot (ADL / REP) before "NP" and the name
function gems(f, prim, prct) {
  const out = [];
  for (const r of csv(text(f))) {
    const iT = r.findIndex(x => clean(x) === 'Total'); if (iT < 3) continue;
    if (prct && clean(r[0]) === 'Election Total') continue; // the 2016 primary precinct file repeats the statewide totals
    const c = classify(r[iT - (prim ? 5 : 3)]); if (!c) continue;
    const n = clean(r[iT - 2]); if (isStat(n)) continue;
    if (prim && clean(r[iT - 4]) !== c.ballot) throw new Error(`${f}: ballot column ${r[iT - 4]} vs title ${r[iT - 5]}`);
    out.push({ c, n, p: party(r[iT - 1]), v: num(r[iT + 1]) });
  }
  return out;
}
const EL = [];
for (const [y, tag, prim, base, prct, rc] of [
  [2016, 'GENR', false, 'https://www.elections.alaska.gov/results/16GENR/data/', 'resultsbyprct.txt', {}],
  [2018, 'GENR', false, 'https://www.elections.alaska.gov/results/18GENR/data/', 'resultsbyprecinct.txt', { 'l|STATE HOUSE||': { kind: 'recount', src: { url: 'https://www.elections.alaska.gov/results/18GENR/data/results1rc.pdf', label: 'Alaska Division of Elections, 2018 General Election House District 1 Official Recount Results' }, read() { return recount2018(get(st, this.src.url, '2018_results1rc.pdf')); } } }],
  [2016, 'PRIM', true, 'https://www.elections.alaska.gov/results/16PRIM/data/', 'resultsbyprct.txt', {}],
  [2018, 'PRIM', true, 'https://www.elections.alaska.gov/results/18PRIM/data/', 'resultsbyprecinct.txt', {}],
]) {
  const E = { y, tag, el: `${y} ${tag === 'GENR' ? 'General' : 'Primary'} Election`, primary: prim ? 'ballot' : null };
  const name = tag === 'GENR' ? `${y}_` : `${y % 100}PRIM_`;
  const src = { url: base + prct, label: `Alaska Division of Elections, ${E.el} official results by precinct` };
  addSrc(y, src.label, src.url); addSrc(y, `Alaska Division of Elections, ${E.el} official results summary`, base + 'results.txt');
  const ours = acc(), off = {};
  for (const x of gems(get(st, base + prct, name + prct), prim, true)) ours.add(x.c, x.n, x.p, x.v, isWrite(x.n));
  for (const x of gems(get(st, base + 'results.txt', name + 'results.txt'), prim)) offAdd(off, x.c, x.n, x.v, isWrite(x.n));
  compare(E, ours, off, 'results summary');
  const recounts = {};
  const K = (o, office, d, ballot) => ck({ o, office, d, ballot });
  if (y === 2018 && tag === 'GENR') recounts[K('l', 'STATE HOUSE', '1')] = rc['l|STATE HOUSE||'];
  if (y === 2016 && tag === 'PRIM') recounts[K('l', 'STATE HOUSE', '40', 'ADL')] = [
    { kind: 'recount', src: { url: 'https://www.elections.alaska.gov/results/16PRIM/data/Recount/resultsHD40Recount-1.htm', label: 'Alaska Division of Elections, 2016 Primary Election House District 40 Recount Official Results (Sep 12, 2016)' }, read() { return gemsHtm(get(st, this.src.url, '16PRIM_resultsHD40Recount-1.htm')); } },
    { kind: 'post-court result', src: { url: 'https://www.elections.alaska.gov/results/16PRIM/data/PostCourt/results-1.htm', label: 'Alaska Division of Elections, 2016 Primary Election House District 40 Official Results after the Supreme Court ruling in Nageak v. Mallott & Bahnke (Oct 17, 2016)' }, read() { return gemsHtm(get(st, this.src.url, '16PRIM_PostCourt_results-1.htm')); } },
  ];
  if (y === 2018 && tag === 'PRIM') recounts[K('l', 'STATE HOUSE', '29', 'REP')] = { kind: 'recount', src: { url: 'https://www.elections.alaska.gov/results/18PRIM/data/recount.htm', label: 'Alaska Division of Elections, 2018 Primary Election House District 29 (R) Official Recount Results' }, read() { return gemsHtm(get(st, this.src.url, '18PRIM_recount.htm')); } };
  emit(E, ours, src, recounts);
  EL.push(E);
}

// ---------- 2020: comma text with broken doubled quotes; names hold no commas ("Lebon  Barton S.") ----------
function prct2020(f) {
  const out = [];
  for (const l of text(f).split(/\r?\n/)) {
    const r = l.replace(/"/g, '').split(','); if (r.length < 8) continue;
    const c = classify(r[1]); if (!c) continue;
    const raw = clean(r[4].replace(/ {2}/g, ', ')); if (isStat(raw)) continue;
    const [n, letter] = splitParty(raw), col = clean(r[5]);
    // primary AD ballot: the party column holds the ballot code; the candidate's own party is the letter after the name
    out.push({ c, n, p: party(col === c.ballot && letter ? letter : col), v: num(r[7]) });
  }
  return out;
}
for (const [tag, file, xml, recountDefs] of [
  ['GENR', 'http://www.elections.alaska.gov/results/20GENR/resultsbyprecinct.txt', 'http://www.elections.alaska.gov/results/20GENR/data/sovc/ElectionSummaryReportRPT24.xml',
    [[['l', 'STATE HOUSE', '27'], 'http://www.elections.alaska.gov/results/20GENR/data/sovc/HD27Recount.pdf', 'House District 27', '2020_HD27Recount.pdf']]],
  ['PRIM', 'http://www.elections.alaska.gov/results/20PRIM/data/sovc/resultsbyprecinct20.txt', 'http://www.elections.alaska.gov/results/20PRIM/ElectionSummaryReportRPT20.xml',
    [[['u', 'STATE SENATE', 'B', 'REP'], 'http://www.elections.alaska.gov/results/20PRIM/RecountSenateB.pdf', 'Senate District B (REP)', '20PRIM_RecountSenateB.pdf'],
     [['l', 'STATE HOUSE', '23', 'REP'], 'http://www.elections.alaska.gov/results/20PRIM/HD23%20RECOUNT.pdf', 'House District 23 (REP)', '20PRIM_HD23 RECOUNT.pdf']]],
]) {
  const y = 2020, E = { y, tag, el: `2020 ${tag === 'GENR' ? 'General' : 'Primary'} Election`, primary: tag === 'PRIM' ? 'ballot' : null };
  const pre = tag === 'GENR' ? '2020_' : '20PRIM_';
  const src = { url: file, label: `Alaska Division of Elections, ${E.el} official results by precinct` };
  addSrc(y, src.label, file); addSrc(y, `Alaska Division of Elections, ${E.el} Summary Report (OFFICIAL RESULTS, XML)`, xml);
  const ours = acc();
  for (const x of prct2020(get(st, file, pre + decodeURIComponent(file.split('/').pop())))) ours.add(x.c, x.n, x.p, x.v, isWrite(x.n));
  // the 2020 precinct files carry no write-in rows: write-ins come from the Summary Report's Write-in line
  const off = summaryXml(get(st, xml, pre + xml.split('/').pop()));
  for (const [k, e] of ours.m) if (off[k]) e.w = off[k].w;
  compare(E, ours, off, 'summary XML', { writeins: false });
  const recounts = {};
  for (const [[o, office, d, ballot], url, name, fname] of recountDefs) recounts[ck({ o, office, d, ballot })] = { kind: 'recount', src: { url, label: `Alaska Division of Elections, ${E.el} ${name} Official Recount Results (Statement of Votes Cast)` }, read() { return sovcTotals(get(st, url, fname)); } };
  emit(E, ours, src, recounts);
  EL.push(E);
}

// ---------- 2022: tab-delimited "Results per Precinct" blocks with a Total row (UTF-16LE) ----------
// The primary's report also holds the special general election for U.S. Representative held the same day.
function tab2022(f) {
  const L = fs.readFileSync(f, 'utf16le').replace(/^﻿/, '').split(/\r?\n/).map(l => l.split('\t'));
  const rows = [], stated = {};
  let c = null, cols = null;
  for (let i = 0; i < L.length; i++) {
    const f0 = L[i];
    if (/\((Vote for \d+|Special General)\)$/.test(clean(f0[0]))) { c = classify(f0[0]); cols = null; continue; }
    if (!c) continue;
    if (f0[0] === 'Precinct') { cols = f0.slice(1).map(clean).filter(Boolean).map(h => { h = h.replace(/^"|"$/g, '').replace(/""/g, '"'); const [n, p] = splitParty(h); return { name: n, party: party(p) }; }); continue; }
    if (!cols || !clean(f0[0])) continue;
    if (f0[0] === 'Total') { cols.forEach((h, j) => offAdd(stated, c, h.name, num(f0[j + 1]), isWrite(h.name))); c = null; continue; }
    cols.forEach((h, j) => rows.push({ c, n: h.name, p: h.party, v: num(f0[j + 1]) }));
  }
  return { rows, stated };
}
{
  const y = 2022;
  const SSPG = { y, tag: 'SSPG', el: '2022 Special General Election for U.S. Representative', primary: null };
  for (const [tag, file, xmls, rcs] of [
    ['GENR', 'https://elections.alaska.gov/results/22GENR/Results_per_Precinct_2022_11_30T14_17_52_To%20Excel.txt', ['https://elections.alaska.gov/results/22GENR/ElectionSummaryReportRPT.xml'], [
      [['u', 'STATE SENATE', 'E'], 'https://elections.alaska.gov/results/22GENR/SENATE%20E_recount.pdf', 'Senate District E', '2022_SENATE E_recount.pdf'],
      [['l', 'STATE HOUSE', '15'], 'https://elections.alaska.gov/results/22GENR/HD15_recount.pdf', 'House District 15', '2022_HD15_recount.pdf']]],
    ['PRIM', 'https://www.elections.alaska.gov/results/22PRIM/Results_per_Precinct_2022_09_02T11_47_17_To%20Excel.txt', ['https://www.elections.alaska.gov/results/22PRIM/ElectionSummaryReportRPT.xml', 'https://www.elections.alaska.gov/results/22SSPG/ElectionSummaryReportRPTS.xml'], []],
  ]) {
    const E = { y, tag, el: `2022 ${tag === 'GENR' ? 'General' : 'Primary'} Election`, primary: tag === 'PRIM' ? 'nonpartisan' : null, spEl: SSPG.el };
    const pre = tag === 'GENR' ? '2022_' : '22PRIM_';
    const src = { url: file, label: `Alaska Division of Elections, ${E.el} results per precinct` + (tag === 'PRIM' ? ' (also holds the Special General Election for U.S. Representative)' : '') };
    addSrc(y, src.label, file);
    const { rows, stated } = tab2022(get(st, file, pre + 'Results_per_Precinct.txt'));
    // the special general contest goes to its own election
    const main = acc(), spec = acc();
    for (const x of rows) (x.c.sp ? spec : main).add(x.c, x.n, x.p, x.v, isWrite(x.n));
    const off = {};
    for (const x of xmls) { Object.assign(off, summaryXml(get(st, x, (/22SSPG/.test(x) ? '22SSPG_' : pre) + x.split('/').pop()))); addSrc(y, `Alaska Division of Elections, ${/22SSPG/.test(x) ? SSPG.el : E.el} Summary Report (OFFICIAL RESULTS, XML)`, x); }
    const part = (o, keep) => Object.fromEntries(Object.entries(o).filter(([, v]) => keep(v.c)));
    compare(E, main, part(stated, c => !c.sp), 'report Total row');
    compare(E, main, part(off, c => !c.sp), 'summary XML');
    const recounts = {};
    for (const [[o, office, d], url, name, fname] of rcs) recounts[ck({ o, office, d })] = { kind: 'recount', src: { url, label: `Alaska Division of Elections, ${E.el} ${name} Official Recount Results (Statement of Votes Cast)` }, read() { return sovcTotals(get(st, url, fname)); } };
    emit(E, main, src, recounts);
    EL.push(E);
    if (spec.m.size) {
      compare(SSPG, spec, part(stated, c => c.sp), 'report Total row');
      compare(SSPG, spec, part(off, c => c.sp), 'summary XML');
      emit({ ...SSPG, spEl: SSPG.el }, spec, { ...src, label: `Alaska Division of Elections, ${SSPG.el} results per precinct (report shared with the 2022 Primary Election)` });
      EL.push(SSPG);
    }
  }
  // 2022 special primary (June 11): the Division's per-counting-group table (.txt) and the Summary Report XML
  const E = { y, tag: 'SSPE', el: '2022 Special Primary Election', primary: 'nonpartisan' };
  const txt = 'https://www.elections.alaska.gov/results/22SPECPRIM/ElectionSummaryReportRPT.txt', xml = 'https://www.elections.alaska.gov/results/22SPECPRIM/ElectionSummaryReportRPT.xml';
  const src = { url: txt, label: `Alaska Division of Elections, ${E.el} results by district and counting group` };
  addSrc(y, src.label, txt); addSrc(y, `Alaska Division of Elections, ${E.el} Summary Report (OFFICIAL RESULTS, XML)`, xml);
  const c = classify('U.S. Representative (Vote for 1)');
  const T = csv(text(get(st, txt, '22SPECPRIM_ElectionSummaryReportRPT.txt')), '\t'), hdr = T[0].slice(1).map(h => splitParty(h));
  const ours = acc(), stated = {};
  for (const r of T.slice(1)) {
    if (!clean(r[0])) continue;
    if (clean(r[0]) === 'Total') { hdr.forEach(([n], j) => offAdd(stated, c, n, num(r[j + 1]), isWrite(n))); continue; }
    hdr.forEach(([n, p], j) => ours.add(c, n, p, num(r[j + 1]), isWrite(n)));
  }
  compare(E, ours, stated, 'table Total row');
  compare(E, ours, summaryXml(get(st, xml, '22SPECPRIM_ElectionSummaryReportRPT.xml')), 'summary XML');
  emit(E, ours, src);
  EL.push(E);
}

// ---------- 2024, 2026: CSV with header, one row per precinct x contest x candidate (no write-in rows) ----------
for (const [y, tag, file, sum, rcs] of [
  [2024, 'GENR', 'https://www.elections.alaska.gov/results/24GENR/ENRbyPrecinct.csv', 'https://www.elections.alaska.gov/results/24GENR/ElectionSummaryReport.pdf', [[['l', 'STATE HOUSE', '28'], 'https://www.elections.alaska.gov/results/24GENR/ElectionSummaryReport-Recount-Result.pdf', 'House District 28 and Ballot Measure 2'], [['b', 'BALLOT MEASURE', 'BM#2 - 22AKHE'], 'https://www.elections.alaska.gov/results/24GENR/ElectionSummaryReport-Recount-Result.pdf', 'House District 28 and Ballot Measure 2']]],
  [2024, 'PRIM', 'https://www.elections.alaska.gov/results/24PRIM/ENRbyPrecinct.csv', 'https://www.elections.alaska.gov/results/24PRIM/ElectionSummaryReport.pdf', []],
  [2026, 'GENR', 'https://www.elections.alaska.gov/enr/26GENR/results/GA_ENR_Precinct_State_of_Alaska.csv', 'https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT.pdf', [[['l', 'STATE HOUSE', '6'], 'https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT%20HD6%20Recount.pdf', 'House District 6'], [['l', 'STATE HOUSE', '29'], 'https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT%20HD29%20Recount.pdf', 'House District 29'], [['l', 'STATE HOUSE', '30'], 'https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT%20HD30%20Recount.pdf', 'House District 30']]],
  [2026, 'PRIM', 'https://www.elections.alaska.gov/enr/26PRIM/results/GA_ENR_Precinct_State_of_Alaska.csv', 'https://www.elections.alaska.gov/enr/26PRIM/results/ElectionSummaryReportRPT.pdf', []],
]) {
  const E = { y, tag, el: `${y} ${tag === 'GENR' ? 'General' : 'Primary'} Election`, primary: tag === 'PRIM' ? 'nonpartisan' : null };
  const pre = tag === 'GENR' ? `${y}_` : `${y % 100}PRIM_`;
  const src = { url: file, label: `Alaska Division of Elections, ${E.el} official results by precinct (CSV)` };
  addSrc(y, src.label, file); addSrc(y, `Alaska Division of Elections, ${E.el} Summary Report (OFFICIAL RESULTS)`, sum);
  const ours = acc();
  const rows = csv(text(get(st, file, pre + decodeURIComponent(file.split('/').pop())))), h = rows[0], I = k => h.indexOf(k);
  for (const r of rows.slice(1)) {
    if (r.length < h.length - 1) continue;
    const c = classify(r[I('Contest_title')]); if (!c) continue;
    const n = clean(r[I('candidate_name')]);
    ours.add(c, n, party(r[I('Party_Code')]), num(r[I('total_votes')]), isWrite(n));
  }
  const off = summaryPdf(get(st, sum, pre + decodeURIComponent(sum.split('/').pop())));
  // the precinct CSV carries no write-in rows: write-ins come from the Summary Report's Write-in line
  for (const [k, e] of ours.m) if (off[k]) e.w = off[k].w;
  compare(E, ours, off, 'Summary Report', { writeins: false, total: true });
  const recounts = {};
  for (const [[o, office, d], url, name] of rcs) { const k = ck({ o, office, d }); recounts[k] = { kind: 'recount', src: { url, label: `Alaska Division of Elections, ${E.el} ${name} Official Recount Results` }, read() { return summaryRecount(get(st, url, `${y}_${decodeURIComponent(url.split('/').pop())}`), k); } }; }
  emit(E, ours, src, recounts);
  EL.push(E);
}

// ---------- ranked-choice rounds (general elections from 2022, and the 2022 special general) ----------
// The Division tabulates ranked choices only where no candidate has a majority of first choices ("Alaska law requires
// tabulation to continue until two candidates remain, unless a candidate achieves a majority in the first round"), and
// publishes an RCV Detailed Report for each contest it tabulated. Contests without a report were decided in round 1, so
// their final round is the first-choice count (checked: the leader holds a majority of all first-choice votes).
// Recounted contests use the recount's RCV report. 2022 reports also come as a tab-separated export, which states the
// rounds a second time; the final round is checked against it there.
const RCV = {
  '2022 General Election': { base: 'https://elections.alaska.gov/results/22GENR/', pre: '2022_rcv_', pdf: { 'f|U.S. SENATE': 'US%20SEN', 'f|U.S. HOUSE': 'US%20REP', 'l|11': '11', 'l|15': '15_recount_rcv', 'l|18': '18', 'l|28': '28', 'l|30': '30', 'l|31': '31', 'l|34': '34', 'u|D': 'D', 'u|E': 'E_recount_rcv', 'u|N': 'N' }, txt: ['f|U.S. SENATE', 'f|U.S. HOUSE', 'l|11', 'l|15', 'l|18', 'l|30', 'l|31', 'l|34', 'u|D', 'u|E', 'u|N'] },
  '2022 Special General Election for U.S. Representative': { base: 'https://www.elections.alaska.gov/results/22SSPG/', pre: '22SSPG_', pdf: { 'f|U.S. HOUSE': 'RcvDetailedReport' }, txt: ['f|U.S. HOUSE'] },
  '2024 General Election': { base: 'https://www.elections.alaska.gov/results/24GENR/', pre: '2024_rcv_', pdf: { 'f|U.S. HOUSE': 'RCV-USRep', 'l|6': 'RCV-HD6', 'l|28': 'RcvDetailedReport-HD28-Recount', 'l|36': 'RCV-HD36', 'l|38': 'RCV-HD38', 'l|40': 'RCV-HD40', 'u|D': 'RCV-SenD', 'u|F': 'RCV-SenF', 'u|L': 'RCV-SenL' }, txt: [] },
  '2026 General Election': { base: 'https://www.elections.alaska.gov/enr/26GENR/results/', pre: '2026_rcv_', pdf: { 'f|U.S. HOUSE': 'RCV-USRep', 'u|M': 'RCV-SenM', 'u|O': 'RCV-SenO', 'u|S': 'RCV-SenS', 'l|23': 'RCV-HD23', 'l|24': 'RCV-HD24', 'l|25': 'RCV-HD25', 'l|28': 'RCV-HD28', 'l|29': 'RCV-HD29%20Recount', 'l|30': 'HD30%20Recount', 'l|33': 'RCV-HD33', 'l|37': 'RCV-HD37', 'l|38': 'RCV-HD38', 'l|39': 'RCV-HD39' }, txt: [] },
};
// local file names already cached under other names
const RCV_FILE = { '2022_rcv_US%20SEN': '2022_rcv_US SEN', '2022_rcv_US%20REP': '2022_rcv_US REP', '22SSPG_RcvDetailedReport': '22SSPG_RcvDetailedReport' };
const short = c => c.o === 'f' || c.o === 'x' ? `${c.o}|${c.office}` : `${c.o}|${c.d}`;
const TITLE = k => k === 'f|U.S. SENATE' ? /^U\.S\. Senator$/ : k === 'f|U.S. HOUSE' ? /^U\.S\. Representative( \(Special General\))?$/ : new RegExp(`^${k[0] === 'l' ? 'House' : 'Senate'} District ${k.slice(2)}$`);
// RCV Detailed Report PDF, -raw text -> { title, rounds: [Map(name -> votes)], continuing: [n], prose: [text after each round],
//   eliminatedBefore: Set(nameKey) of candidates eliminated for fewest votes in a round before the last, elected: [names] }
function rcvPdf(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean).filter(l => l && !/^\d\d\/\d\d\/\d{4} \d/.test(l) && !/^Page: \d/.test(l));
  const out = { title: null, rounds: [], continuing: [], prose: [], eliminatedBefore: new Set(), elected: [] };
  let i = 0;
  for (; i < L.length; i++) { if (/^((House|Senate) District \w+|U\.S\. (Senator|Representative)( \(Special General\))?)$/.test(L[i]) && !out.title) out.title = L[i]; if (/^Round \d+$/.test(L[i])) break; }
  for (; i < L.length; i++) {
    if (/^Round \d+$/.test(L[i])) {
      if (L[i + 1] !== 'Candidate Votes Percentage') throw new Error(`${f}: no candidate header after ${L[i]}`);
      const r = new Map(); let held = ''; i += 2;
      for (; i < L.length; i++) {
        const t = L[i].match(/^Continuing Ballots Total ([\d,]+)$/); if (t) { out.continuing.push(num(t[1])); break; }
        const line = clean(held + ' ' + L[i]), m = line.match(/^(.*) ([\d,]+) [\d.]+%$/);
        if (!m) { if (held.length > 150) throw new Error(`${f}: unparsed "${line}"`); held = line; continue; }
        held = ''; r.set(m[1], num(m[2]));
      }
      out.rounds.push(r); out.prose.push(''); continue;
    }
    out.prose[out.prose.length - 1] += ' ' + L[i]; // the text after a round: who is eliminated or elected, and transfers
  }
  const R = out.rounds.length, names = [...out.rounds[0].keys()];
  out.prose = out.prose.map(clean);
  for (let r = 0; r < R - 1; r++) for (const n of names) if (out.prose[r].includes(`${n} is eliminated because the candidate had the least amount of votes`)) out.eliminatedBefore.add(nk(n));
  for (const n of names) if (out.prose[R - 1].includes(`${n} is elected because`)) out.elected.push(n);
  return out;
}
// the tab-separated RCV export (UTF-16 or UTF-8): rows "<area>\tRound n\t<name>\t<votes>\t..." (first listing per round)
function rcvTxt(f) {
  const rounds = [], buf = fs.readFileSync(f);
  const s = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le').slice(1) : text(f);
  for (const r of csv(s, '\t')) {
    const m = String(r[1] || '').match(/^Round (\d+)$/); if (!m || !clean(r[2]) || !/^[\d,]+$/.test(clean(r[3]))) continue;
    const rr = rounds[+m[1] - 1] ||= new Map(); if (!rr.has(clean(r[2]))) rr.set(clean(r[2]), num(r[3]));
  }
  return rounds;
}
const NOT_CAND = /^(Blanks|Exhausted|Overvotes|Remainder Points|Write-?ins?)$/i;
function addRcv(contests) {
  for (const [el, cfg] of Object.entries(RCV)) {
    const yc = contests.filter(c => c.el === el && ['u', 'l', 'x', 'f'].includes(c.o) && !c.primary);
    const y = yc[0].y;
    for (const k of Object.keys(cfg.pdf)) if (!yc.some(c => short(c) === k)) throw new Error(`${el}: RCV report for ${k} has no contest`);
    for (const c of yc) {
      const k = short(c), L = `${y} ${el} ${k}`, byKey = new Map(c.c.map(x => [nk(x[0]), x]));
      const name = cfg.pdf[k];
      if (!name) { // decided in round 1
        const all = c.c.reduce((a, x) => a + x[2], 0) + (c.w || 0);
        checks.push({ what: `${L} no RCV tabulation: round-1 leader holds a majority of first choices`, ours: c.c[0][2] * 2 > all, official: true });
        c.rcv = c.c.map(x => [x[0], x[2]]);
        continue;
      }
      const url = cfg.base + name + '.pdf', local = (RCV_FILE[cfg.pre + name] || cfg.pre + decodeURIComponent(name)) + '.pdf';
      const rep = rcvPdf(get(st, url, local));
      addSrc(y, `Alaska Division of Elections, ${el} RCV Detailed Report, ${rep.title}`, url);
      if (!TITLE(k).test(rep.title || '')) throw new Error(`${url}: report is for "${rep.title}", expected ${k}`);
      const toOurs = n => byKey.get(nk(n));
      // the report's round 1 is not the first-choice count: under AS 15.15.350(e)(2) a ballot whose first ranking is
      // skipped counts its next ranking, so round-1 votes are not checked against the canvass; where a candidate's
      // round-1 figure is below the canvass first-choice count both figures are published in a note
      const r1 = rep.rounds[0];
      for (const [n] of r1) { if (NOT_CAND.test(n)) continue; checks.push({ what: `${L} RCV report candidate ${n} is a contest candidate`, ours: !!toOurs(n), official: true }); }
      for (const x of c.c) if (![...r1.keys()].some(n => nk(n) === nk(x[0]))) checks.push({ what: `${L} RCV round 1 ${x[0]} missing from report`, ours: x[2], official: null });
      const below = c.c.filter(x => { const n = [...r1.keys()].find(n => nk(n) === nk(x[0])); return n && r1.get(n) < x[2]; });
      if (below.length) notes.push({ y, text: `${el}, ${lab(c)}: the RCV Detailed Report's round 1 is below the certified first-choice count for ${below.map(x => { const n = [...r1.keys()].find(n => nk(n) === nk(x[0])); return `${n} (round 1 ${fmt(r1.get(n))}, first choices ${fmt(x[2])})`; }).join(', ')}. Both documents are the Division's; both figures are published.` });
      // final round: every candidate not eliminated before it
      const last = rep.rounds[rep.rounds.length - 1], before = rep.eliminatedBefore;
      if (before.size !== rep.rounds.length - 1) throw new Error(`${L}: ${before.size} eliminations found for ${rep.rounds.length} rounds`);
      const fin = [...last].filter(([n]) => !NOT_CAND.test(n) && !before.has(nk(n)));
      for (const [n, v] of last) if (!NOT_CAND.test(n) && before.has(nk(n))) checks.push({ what: `${L} RCV final round: eliminated ${n} holds no votes`, ours: v, official: 0 });
      checks.push({ what: `${L} RCV final round: finalists sum to the report's Continuing Ballots Total`, ours: fin.reduce((a, [, v]) => a + v, 0), official: rep.continuing[rep.continuing.length - 1] });
      c.rcv = fin.map(([n, v]) => { const x = toOurs(n); if (!x) throw new Error(`${L}: finalist ${n} not a candidate`); return [x[0], v]; });
      // every round as the report prints it: candidates (our spelling) and the report's other lines
      c.rounds = rep.rounds.map((r, i) => {
        const cand = [...r].filter(([n]) => !NOT_CAND.test(n)).map(([n, v]) => [toOurs(n) ? toOurs(n)[0] : n.toUpperCase(), v]);
        const other = Object.fromEntries([...r].filter(([n]) => NOT_CAND.test(n)));
        for (const [, v] of cand) if (!(v >= 0)) throw new Error(`${L}: bad round value`);
        return { c: cand, other, cont: rep.continuing[i] };
      });
      checks.push({ what: `${L} RCV rounds: each round's candidates sum to its Continuing Ballots Total`, ours: c.rounds.every(r => r.c.reduce((a, [, v]) => a + v, 0) + (r.other['Write-in'] || r.other['Write-ins'] || 0) === r.cont), official: true });
      const top = [...c.rcv].sort((a, b) => b[1] - a[1])[0];
      checks.push({ what: `${L} RCV final-round leader is the candidate the report declares elected`, ours: nk(top[0]), official: rep.elected.length === 1 ? nk(rep.elected[0]) : `elected: ${rep.elected.join(' | ')}` });
      if (cfg.txt.includes(k)) {
        const turl = cfg.base + name + '.txt', tr = rcvTxt(get(st, turl, (RCV_FILE[cfg.pre + name] || cfg.pre + decodeURIComponent(name)) + '.txt'));
        addSrc(y, `Alaska Division of Elections, ${el} RCV Detailed Report (text export), ${rep.title}`, turl);
        checks.push({ what: `${L} RCV rounds in the text export`, ours: rep.rounds.length, official: tr.length });
        const tl = tr[tr.length - 1] || new Map();
        for (const [n, v] of fin) checks.push({ what: `${L} RCV final round ${n} vs text export`, ours: v, official: tl.has(n) ? tl.get(n) : null });
      }
    }
  }
  return contests;
}

// ---------- Lieutenant Governor: its own contest. Where governor and lieutenant governor run as a joint ticket the
// ticket's figures are the lieutenant governor's too, with the running mate's name (the part after "/"). ----------
function addLtGov(contests) {
  const out = [];
  for (const c of contests) {
    if (c.o !== 'x' || c.office !== 'GOVERNOR' || !c.c.some(x => x[0].includes('/'))) continue;
    const mate = n => n.includes('/') ? n.split('/').slice(1).join('/').trim() : n;
    out.push({ ...c, office: 'LIEUTENANT GOVERNOR', c: c.c.map(x => [mate(x[0]), x[1], x[2]]), rcv: c.rcv ? c.rcv.map(x => [mate(x[0]), x[1]]) : undefined, rounds: c.rounds ? c.rounds.map(r => ({ ...r, c: r.c.map(x => [mate(x[0]), x[1]]) })) : undefined });
  }
  return contests.concat(out);
}

// ---------- REAA (Regional Educational Attendance Area) school board elections, runoffs, recounts and recalls ----------
// The Division runs these for the rural school districts that have no city or borough government. Files: GEMS HTML reports
// (2016-2019), Election Summary Report XML + PDF (2020-2022), Election Summary Report PDF (2023-2026). Each contest is a
// board seat (jur = the REAA / district number as printed, d = the seat), an advisory or board-size question, or a recall.
// Checks: every contest's candidates + write-in against the report's own Total Votes; for 2020-2022 the XML against the
// PDF of the same report, candidate by candidate. A recount replaces the canvass figures (both are quoted in a note); a
// tie settled by draw is quoted from the Division's recount document.
const RB = 'https://www.elections.alaska.gov/results/';
const RLIST = 'https://www.elections.alaska.gov/election-results/';
const rf = n => get(st, RLIST, 'reaa/' + n);
function htmReaa(f) {
  const t = clean(text(f).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')), out = {};
  const ix = [...t.matchAll(/(REAA \d+(?:-\d+)?(?:, Seat [A-Z]| Advisory Question| Board Expansion)) Total Number of Precincts/g)];
  ix.forEach((m, i) => {
    const seg = t.slice(m.index + m[0].length, i + 1 < ix.length ? ix[i + 1].index : undefined), tv = seg.match(/Total Votes ([\d,]+)/);
    if (!tv) throw new Error(`${f}: no Total Votes for ${m[1]}`);
    const c = classify(m[1]), e = { c, cand: new Map(), w: 0, total: num(tv[1]), rows: [] };
    for (const x of seg.slice(seg.indexOf(tv[0]) + tv[0].length).matchAll(/(.+?) ([\d,]+) [\d.]+%/g)) {
      const n = clean(x[1]); e.rows.push({ name: n.replace(/^Write-in Votes$/i, 'Write-in'), party: '', v: num(x[2]) });
    }
    for (const r of e.rows) if (isWrite(r.name)) e.w += r.v; else e.cand.set(nk(r.name), r.v);
    if (out[ck(c)]) throw new Error(`${f}: ${m[1]} twice`);
    out[ck(c)] = e;
  });
  return out;
}
const pdfReaa = (f, recall = false) => { RECALL = recall; try { return summaryPdf(f, true); } finally { RECALL = false; } };
function compareReaa(E, ours, off, label) {
  const P = `${E.y} ${E.el}`;
  for (const [k, e] of Object.entries(ours)) {
    const o = off[k], L = lab(e.c);
    if (!o) { checks.push({ what: `${P} ${L} present in ${label}`, ours: 1, official: 0 }); continue; }
    for (const r of e.rows) if (!isWrite(r.name)) checks.push({ what: `${P} ${L} ${r.name} vs ${label}`, ours: r.v, official: o.cand.has(nk(r.name)) ? o.cand.get(nk(r.name)) : null });
    for (const n of o.cand.keys()) if (!e.cand.has(n)) checks.push({ what: `${P} ${L} ${n} only in ${label}`, ours: null, official: o.cand.get(n) });
    checks.push({ what: `${P} ${L} write-in vs ${label}`, ours: e.w, official: o.w });
  }
  for (const k of Object.keys(off)) if (!ours[k]) checks.push({ what: `${P} ${lab(off[k].c)} in ${label} but not in the file read`, ours: 0, official: 1 });
}
// recount / tie-break documents: the figures replace the canvass; the draw winner is quoted from the document
function recountReaa(E, list, f, url, label, recall = false) {
  addSrc(E.y, label, url);
  const rec = pdfReaa(f, recall), drawn = clean(pdfRaw(f).replace(/\r?\n/g, ' ')).match(/WINNER BY LOT \(DRAW\) IS: (.+?) Election results reviewed|Winner drawn by lot is (.+?)$/i);
  for (const [k, r] of Object.entries(rec)) {
    const e = list[k]; if (!e) throw new Error(`${f}: recount contest ${k} not in the canvass`);
    const fig = x => x.rows.map(y => `${y.name} ${fmt(y.v)}`).join(', ');
    notes.push({ y: E.y, text: `${E.el}, ${lab(e.c)}: the canvass gives ${fig(e)}${e.total != null ? ` (Total Votes ${fmt(e.total)})` : ''}; ${label} gives ${fig(r)} (Total Votes ${fmt(r.total)}). The recount figures are published.${drawn ? ` The Division's document records the tie as settled by a draw: "${clean(drawn[1] || drawn[2])}" wins by lot.` : ''}` });
    checks.push({ what: `${E.y} ${E.el} ${lab(e.c)} recount: same candidates as canvass`, ours: r.cand.size, official: e.cand.size });
    list[k] = r;
  }
}
function emitReaa(E, list, srcs) {
  for (const s of srcs) addSrc(E.y, s.label, s.url);
  for (const e of Object.values(list)) {
    const c = e.c, base = { y: E.y, el: E.el, o: c.o, office: c.office, d: c.d, jur: c.jur, runoff: !!E.runoff, status: E.status, src: srcs[0] };
    for (const r of e.rows) b.add({ ...base, name: r.name, party: '', votes: r.v, writein: isWrite(r.name) });
    if (e.total != null) checks.push({ what: `${E.y} ${E.el} ${lab(c)}: candidates + write-in vs the report's Total Votes`, ours: e.rows.reduce((a, r) => a + r.v, 0), official: e.total });
  }
}
{
  const lbl = (E, kind, file) => `Alaska Division of Elections, ${E.el} ${kind}${file ? ` (${file})` : ''}`;
  const EL2 = (y, el, extra = {}) => ({ y, el, ...extra });
  // GEMS HTML years
  for (const [y, name, url, pdfUrl] of [
    [2016, '16REAA_results.htm', RB + '16REAA/data/results.htm', RB + '16REAA/data/results.pdf'],
    [2017, '17REAA_results.htm', RLIST, null],
    [2018, '18REAA_results.htm', RB + '18REAA/data/results.htm', null],
    [2019, '19REAA_results.htm', RB + '19REAA/data/results.htm', null],
  ]) {
    const E = EL2(y, `${y} Regional Educational Attendance Area Election`), list = htmReaa(rf(name));
    emitReaa(E, list, [{ url, label: lbl(E, 'official results') }, ...(pdfUrl ? [{ url: pdfUrl, label: lbl(E, 'official results (PDF)') }] : [])]);
  }
  for (const [y, name, el, url] of [[2016, '16REAA_22runoff.htm', '2016 Regional Educational Attendance Area 22 Runoff', RLIST], [2017, '17REAA_resultsRF.htm', '2017 Regional Educational Attendance Area Runoff', RLIST]]) {
    const E = EL2(y, el, { runoff: true });
    emitReaa(E, htmReaa(rf(name)), [{ url, label: lbl(E, 'official results', name) }]);
  }
  // 2020-2022: XML read, PDF of the same report as the check
  for (const [y, el, runoff, xml, pdfn, xmlUrl, pdfUrl, rec] of [
    [2020, '2020 Regional Educational Attendance Area Election', false, '20REAA_ElectionSummaryReportRPT5.xml', '20REAA_ElectionSummaryReportRPT5.pdf', RB + '20REAA/data/sovc/ElectionSummaryReportRPT5.xml', RB + '20REAA/data/sovc/ElectionSummaryReportRPT5.pdf'],
    [2021, '2021 Regional Educational Attendance Area Election', false, '21REAA_ElectionSummaryReportRPT_final.xml', '21REAA_ElectionSummaryReportRPT_final.pdf', RB + '21REAA/ElectionSummaryReportRPT_final.xml', RB + '21REAA/ElectionSummaryReportRPT_final.pdf', { f: '21REAA_ElectionSummaryReport-3G.pdf', url: RLIST, label: 'Alaska Division of Elections, 2021 Lower Yukon School District Recount for Seat G (REAA 3)' }],
    [2022, '2022 Regional Educational Attendance Area Election', false, '22REAA_ElectionSummaryReportRPT.xml', '22REAA_ElectionSummaryReportRPT.pdf', RB + '22REAA/ElectionSummaryReportRPT.xml', RB + '22REAA/ElectionSummaryReportRPT.pdf'],
    [2022, '2022 Regional Educational Attendance Area Runoff', true, '22REAA_ElectionSummaryReportRPT_Runoff.xml', '22REAA_ElectionSummaryReportRPT_Runoff.pdf', 'https://elections.alaska.gov/results/22REAA/ElectionSummaryReportRPT_Runoff.xml', 'https://elections.alaska.gov/results/22REAA/ElectionSummaryReportRPT_Runoff.pdf'],
  ]) {
    const E = EL2(y, el, { runoff }), list = {};
    const xo = summaryXml(rf('' + xml)), po = pdfReaa(rf(pdfn));
    for (const [k, e] of Object.entries(xo)) { if (!po[k]) throw new Error(`${el}: ${k} not in the PDF`); list[k] = { ...e, total: po[k].total }; }
    compareReaa(E, list, po, 'the same report as PDF');
    if (rec) recountReaa(E, list, rf(rec.f), rec.url, rec.label);
    emitReaa(E, list, [{ url: xmlUrl, label: lbl(E, 'Summary Report (OFFICIAL RESULTS, XML)') }, { url: pdfUrl, label: lbl(E, 'Summary Report (OFFICIAL RESULTS, PDF)') }]);
  }
  // 2021 runoff, 2023-2026: PDF Summary Reports
  for (const [y, el, runoff, recall, pdfn, url, rec] of [
    [2021, '2021 Regional Educational Attendance Area Runoff', true, false, '21REAA_REAA22 Runoff.pdf', RLIST],
    [2023, '2023 Alaska Gateway School District Recall Election', false, true, '23REAA16RECALL_ElectionSummaryReportRPT.pdf', 'https://elections.alaska.gov/results/23REAA16RECALL/ElectionSummaryReportRPT.pdf'],
    [2023, '2023 Regional Educational Attendance Area Election', false, false, '23REAA_ElectionSummaryReportRPT.pdf', RB + '23REAA/ElectionSummaryReportRPT.pdf', [{ f: '23REAA_ElectionSummaryReportRecount.pdf', url: RB + '23REAA/ElectionSummaryReportRecount.pdf', label: 'Alaska Division of Elections, 2023 Bering Strait School District Recount for Seat F (REAA 2-3)' }]],
    [2023, '2023 Regional Educational Attendance Area Runoff', true, false, '23REAA_ElectionSummaryReportRPT_RO_ofc.pdf', RB + '23REAA/ElectionSummaryReportRPT_RO_ofc.pdf'],
    [2024, '2024 Regional Educational Attendance Area Election', false, false, '24REAA_ElectionSummaryReportRPT.pdf', RB + '24REAA/ElectionSummaryReportRPT.pdf', [{ f: '24REAA_REAA13-1-B-Recount.pdf', url: RB + '24REAA/REAA13-1-B-Recount.pdf', label: 'Alaska Division of Elections, 2024 REAA 13-1 Seat B Recount Results' }, { f: '24REAA_REAA23-B-Recount.pdf', url: RB + '24REAA/REAA23-B-Recount.pdf', label: 'Alaska Division of Elections, 2024 REAA 23 Seat B Recount Results' }]],
    [2025, '2025 Regional Educational Attendance Area Election', false, false, '25REAA_ElectionSummaryReportRPT.pdf', RB + '25REAA/ElectionSummaryReportRPT.pdf'],
    [2026, '2026 Alaska Gateway School District Recall Election', false, true, '26REAA16RC_ElectionSummaryReportRPT.pdf', 'https://www.elections.alaska.gov/wp-content/uploads/2026/07/ElectionSummaryReportRPT-1.pdf'],
    [2026, '2026 Regional Educational Attendance Area Election', false, false, '26REAA_ElectionSummaryReportRPT.pdf', RB + '26REAA/ElectionSummaryReportRPT.pdf'],
  ]) {
    const E = EL2(y, el, { runoff }), list = pdfReaa(rf(pdfn), recall);
    for (const r of rec || []) recountReaa(E, list, rf(r.f), r.url, r.label);
    emitReaa(E, list, [{ url, label: lbl(E, 'Summary Report (OFFICIAL RESULTS)') }]);
  }
  // 2017 Whale Pass incorporation election (January 3, 2017): the incorporation question and the city council candidates
  {
    const E = EL2(2017, '2017 Whale Pass Incorporation Election'), f = rf('17WhalePass_results.pdf');
    const L = pdfRaw(f).split(/\r?\n/).map(clean), list = {};
    for (let i = 0; i < L.length; i++) {
      const t = L[i].match(/^Total Votes (\d+)$/); if (!t) continue;
      const title = L[i - 5], c = /^Ballot Question #1 Incorporation$/.test(title) ? { o: 'b', office: 'BALLOT MEASURE', d: 'Question #1 Incorporation', jur: 'Whale Pass' } : title === 'City Council Candidates' ? { o: 'k', office: 'CITY COUNCIL', d: null, jur: 'Whale Pass' } : null;
      if (!c) throw new Error(`${f}: unknown contest "${title}"`);
      const e = { c, cand: new Map(), w: 0, total: +t[1], rows: [] };
      for (let j = i + 1; j < L.length; j++) { const m = L[j].match(/^(.+) ([\d,]+) [\d.]+%$/); if (!m) break; e.rows.push({ name: m[1], party: '', v: num(m[2]) }); }
      list[ck(c)] = e;
    }
    if (Object.keys(list).length !== 2) throw new Error(`${f}: ${Object.keys(list).length} contests`);
    emitReaa(E, list, [{ url: RLIST, label: lbl(E, 'Election Summary Report (official results)', '17WhalePass_results.pdf') }]);
  }
}

const all = addLtGov(addRcv(b.contests()));
write(st, { authority: 'Alaska Division of Elections', sources, contests: all, checks, notes });
