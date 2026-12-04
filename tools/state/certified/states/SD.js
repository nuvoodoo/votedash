'use strict';
// South Dakota: Secretary of State, State Board of Canvassers. Official state canvass PDFs (county rows + a Total row
// per contest). Every candidate column is summed from its county rows and checked against the Total row the canvass prints.
// 2016 from the SoS "Official Election Returns" booklet (the certified canvass itself is scanned; see parse2016).
// 2018: the certified state canvass is a scanned image (no text layer), left out. 2026: certified canvass not posted yet.
// Recounted contests: taken from the recount canvass where it has text (2016 House 25, 2022 House 15); left out where
// the recount result is only a scanned image (2020 House 12, 2024 House 15).
const { execFileSync } = require('child_process');
const { get, num, builder, write } = require('../lib');
const ST = 'SD';
const b = builder(ST), checks = [], sources = {};

// pdftotext -table keeps each canvass table's rows and columns aligned (the -layout text from lib.pdf does not here)
const table = f => execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

const EXEC = ['Secretary of State', 'Attorney General', 'State Auditor', 'State Treasurer', 'Commissioner of School and Public Lands', 'Public Utilities Commissioner'];
const sq = s => s.replace(/\s+/g, ' ').trim();
const ns = s => s.replace(/\s+/g, '').toUpperCase();
// heading text -> contest; compared with all spaces removed (the PDF text splits words: "Sta  te", "R  e  presentative") and
// a leading "County" column label dropped; d undefined = the district follows on the next line
function heading(t) {
  t = ns(t.replace(/^\s*County\b/, ''));
  let m = t.match(/^STATESENATOR(?:DISTRICT(\w+))?$/); if (m) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  m = t.match(/^STATEREPRESENTATIVE(?:-RECOUNT)?(?:DISTRICT(\w+))?$/); if (m) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  if (t === 'STATE') return { o: 'l?', office: null, d: undefined };
  if (t === 'GOVERNORANDLIEUTENANTGOVERNOR') return { o: 'x', office: 'GOVERNOR', d: null }; // joint ticket, listed only as a pair
  const x = EXEC.find(e => ns(e) === t); if (x) return { o: 'x', office: x.toUpperCase(), d: null };
  return null;
}
const OTHER = /^(Presidential Electors|United States (Senator|Representative)|Supreme Court|Circuit Court|Constitutional Amendment|Initiated|Referred|Amendment|Measure|District Director|STATE OF SOUTH DAKOTA|COUNTY OF|We, )/i;
// fragments of a line (split on 2+ spaces) with their start column
const frags = l => [...l.matchAll(/\S+(?: \S+)*/g)].map(m => ({ s: m.index, t: m[0] }));
const ROW = /^([A-Z][A-Za-z.' ]*?[a-z.])\s{2,}((?:[\d,]+\s*)+)$/;

function parse(y, file) {
  const out = [];
  let cur = null, mode = null, pend = null;
  const close = () => { if (cur && cur.total) out.push(cur); cur = null; mode = null; };
  for (const raw of table(file).split(/\r?\n/)) {
    const l = raw.replace(/\f/g, '').replace(/\s+$/, ''); if (!l.trim()) continue;
    // any other table (federal, judicial, ballot measures) or the signed certificate ends the current one
    if (OTHER.test(sq(l.replace(/^County\b/, '')))) { close(); pend = null; continue; }
    const h = heading(l);
    if (h) { if (h.o === 'l?' || h.d === undefined && h.o !== 'x') pend = h; else start(h); continue; }
    if (pend) {
      const t = sq(l);
      if (pend.o === 'l?' && /^Representative$/i.test(t)) { pend = { o: 'l', office: 'STATE REPRESENTATIVE' }; continue; }
      const m = t.match(/^District (\w+)$/i); if (m) { start({ ...pend, d: m[1] }); pend = null; continue; }
      pend = null;
    }
    if (!cur) continue;
    const m = l.match(ROW), tot = l.match(/^Total\s+((?:[\d,]+\s*)+)$/);
    if (tot || m) {
      const vals = frags(l).slice(1).map(f => ({ s: f.s, v: num(f.t) }));
      if (tot) { cur.total = vals; close(); continue; }
      mode = 'rows'; cur.rows.push({ county: m[1].trim(), vals }); continue;
    }
    if (!mode) cur.head.push(l);
  }
  close();
  function start(h) {
    const c = { o: h.o, office: h.office, d: h.d == null ? null : h.d.replace(/^0+(?=\d)/, '') };
    // a table running onto the next page repeats its heading and candidate header: keep adding rows to the same table
    if (cur && !cur.total && cur.c.o === c.o && cur.c.office === c.office && cur.c.d === c.d) { mode = 'cont'; return; }
    close(); cur = { c, head: [], rows: [] };
  }

  for (const t of out) {
    // column positions from the first county row (same page as the header; a table's second page is laid out narrower);
    // a header fragment belongs to the column whose position is nearest
    const cols = (t.rows[0] ? t.rows[0].vals : t.total).map(x => x.s);
    let cands = null;
    // header on one line, "Name - PTY Name - PTY ...": take the entries in order when there is one per column
    for (const l of t.head) {
      const s = sq(l.replace(/^\s*County\b/, '')), ms = [...s.matchAll(/(\S.*?)\s+-\s*([A-Z]{2,4})(?=\s|$)/g)];
      if (ms.length === cols.length && sq(ms.map(m => m[0]).join(' ')) === s) cands = ms.map(m => ({ name: sq(m[1]), party: m[2] }));
    }
    if (!cands) {
      // otherwise by position: each header fragment goes to the column nearest its middle
      const nearest = s => cols.reduce((bi, c, i) => Math.abs(c - s) < Math.abs(cols[bi] - s) ? i : bi, 0);
      const text = cols.map(() => []);
      for (const l of t.head) {
        const fs = frags(l).filter(f => !(f.t === 'County' && f.s < 8));
        // "- REP", a lone "-", or a party code right after "Name -" all finish the name before them
        // (only when close: the next column's "- REP" can sit on the same line)
        for (let i = fs.length - 1; i > 0; i--) {
          const near = fs[i].s - (fs[i - 1].s + fs[i - 1].t.length) <= 6;
          if (fs[i].t === '-' || near && (/^-/.test(fs[i].t) || /^[A-Z]{2,4}$/.test(fs[i].t) && /-$/.test(fs[i - 1].t))) { fs[i - 1].t += ' ' + fs[i].t; fs.splice(i, 1); }
        }
        for (const f of fs) text[nearest(f.s + f.t.length / 2)].push(f.t);
      }
      cands = text.map(w => { const s = sq(w.join(' ')).replace(/\s*-\s*$/, ''); const m = s.match(/^(.*?)\s*-\s*([A-Z]{2,4})$/); return m ? { name: m[1], party: m[2] } : { name: s, party: '' }; });
      cands.forEach(c => { c.name = c.name.replace(/(\w)- (?=\w)/g, '$1-'); }); // a hyphenated name wrapped across lines
    }
    for (const r of t.rows) if (r.vals.length !== cols.length) throw new Error(`${y} ${t.c.office} ${t.c.d}: row ${r.county} has ${r.vals.length} values for ${cols.length} columns`);
    t.cands = cands;
  }
  return out;
}
const ckey = c => [c.o, c.office, c.d].join('|');

// add one canvass table to the contests, with a check of every candidate column against the table's Total row
function build(y, t, src, note = '') {
  const label = `${y} ${t.c.office}${t.c.d ? ' District ' + t.c.d : ''}${note}`;
  // SD House districts elect two members, except the single-member sub-districts (26A, 26B, 28A, 28B)
  const mag = t.c.o === 'l' && !/[AB]$/i.test(t.c.d) ? 2 : 1;
  t.cands.forEach((c, i) => {
    if (!c.name) throw new Error(`${label}: no candidate name for column ${i + 1}`);
    let sum = 0;
    for (const r of t.rows) { b.add({ y, ...t.c, mag, name: c.name, party: c.party, votes: r.vals[i].v, src }); sum += r.vals[i].v; }
    checks.push({ what: `${label} ${c.name} (Total row)`, ours: sum, official: t.total[i].v });
  });
}

// 2016: the certified state canvass is a scanned image; the Secretary of State's "Official Election Returns and
// Registration Figures" booklet has the same tables as text. Two tables share each page side by side, so it is read in
// content order (pdftotext -raw), where each table comes out whole: heading, candidate name lines ending in the party
// code, county rows, Total row. Only the general election part of the booklet is read; its "Legislative District
// Recount" page replaces the canvass table of the recounted contest.
const PARTY = new Set(['REP', 'DEM', 'LIB', 'IND', 'CON', 'NON', 'GRN']);
const OTHER16 = /^(Presidential Electors|United States|Constitutional Amendment|Initiated|Referred|Amendment|West Dakota|East Dakota|.*Water Development|.*District Director|Voter Registration|Voter Turnout)/i;
// candidate names of a 2016 table from its name lines, n = number of columns. A name ends at its party code ("- REP",
// "-DEM", "REP"); a few names are printed without one. Each run of lines up to a party code is one name, unless more
// names are needed: then a run splits into its multi-word lines and its single-word lines taken in pairs (first, last).
function names2016(lines, n, label) {
  const chunks = []; let cur = [];
  for (const l of lines) {
    const pieces = [...l.matchAll(/(.*?)\s*-?\s*\b(REP|DEM|LIB|IND|CON|NON|GRN)\b/g)];
    if (!pieces.length) { cur.push(l); continue; }
    pieces.forEach((p, i) => { if (sq(p[1].replace(/-$/, ''))) cur.push(sq(p[1].replace(/-$/, ''))); chunks.push({ lines: cur, party: p[2] }); cur = []; });
  }
  if (cur.length) chunks.push({ lines: cur, party: '' });
  const split = ch => { const out = []; for (let i = 0; i < ch.lines.length; i++) { const l = ch.lines[i]; if (/\s/.test(l) || i + 1 >= ch.lines.length || /\s/.test(ch.lines[i + 1])) out.push(l); else { out.push(l + ' ' + ch.lines[i + 1]); i++; } } return out; };
  let extra = n - chunks.length;
  const cands = [];
  for (const ch of chunks) {
    let parts = [ch.lines.join(' ')];
    if (extra > 0 && ch.lines.length > 1) {
      // lines in first/last pairs, or one name per line, or the multi-word/single-word split
      const L = ch.lines;
      const pairs = L.length % 2 === 0 && L.length / 2 <= extra + 1 ? L.filter((_, i) => i % 2 === 0).map((l, i) => l + ' ' + L[2 * i + 1]) : null;
      parts = pairs && pairs.length > 1 ? pairs : L.length <= extra + 1 ? L : split(ch);
      if (parts.length - 1 > extra) throw new Error(`${label}: cannot split names ${L.join(' / ')}`);
      extra -= parts.length - 1;
    }
    parts.forEach((p, i) => cands.push({ name: sq(p), party: i === parts.length - 1 ? ch.party : '' }));
  }
  if (cands.length !== n) throw new Error(`${label}: ${cands.length} names for ${n} columns (${lines.join(' / ')})`);
  return cands;
}
function parse2016(file) {
  const L = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split(/\r?\n/).map(s => s.replace(/\f/g, '').trim());
  const out = []; let cur = null, rec = false;
  let i = L.findIndex(l => /^2016 GENERAL ELECTION--Voter Registration/.test(l)); if (i < 0) throw new Error('2016: general election part not found');
  for (; i < L.length; i++) {
    const l = L[i]; if (!l) continue;
    if (l === 'Legislative District Recount') { rec = true; continue; }
    if (OTHER16.test(l)) { cur = null; continue; }
    let h = heading(l);
    if (l === 'State' && /^(Senator|Representative)$/.test(L[i + 1])) { h = heading('State ' + L[i + 1]); i++; }
    if (h && h.o !== 'x' && h.d === undefined) { const m = (L[i + 1] || '').match(/^District (\w+)$/); if (m) { h = { ...h, d: m[1] }; i++; } }
    // one Senate table (District 28) prints no district number: d stays undefined and is resolved below
    if (h && h.o === 'u' && h.d === undefined) h = { ...h, d: '?' };
    if (h && h.o !== 'l?' && h.d !== undefined) { cur = { c: { o: h.o, office: h.office, d: h.d == null ? null : h.d.replace(/^0+(?=\d)/, '') }, names: [], rows: [], rec }; continue; }
    if (!cur || l === 'County') continue;
    const m = l.match(/^(.*[A-Za-z].*?) ((?:[\d,]+ ?)+)$/);
    if (!m) { if (!cur.rows.length) cur.names.push(l); continue; } // (a table continued on the next page repeats its names)
    const vals = m[2].trim().split(' ').map(v => ({ v: num(v) }));
    if (m[1] !== 'Total') { cur.rows.push({ county: m[1], vals }); continue; }
    cur.total = vals;
    const cands = names2016(cur.names, vals.length, `2016 ${cur.c.office} ${cur.c.d}`);
    if (cands.length !== vals.length) throw new Error(`2016 ${cur.c.office} ${cur.c.d}: ${cands.length} names for ${vals.length} columns`);
    for (const r of cur.rows) if (r.vals.length !== vals.length) throw new Error(`2016 ${cur.c.office} ${cur.c.d}: row ${r.county} has ${r.vals.length} values`);
    cands.forEach(c => { c.name = c.name.replace(/(\w)- (?=\w)/g, '$1-'); }); // a hyphenated name wrapped across lines
    cur.cands = cands; out.push(cur); cur = null;
  }
  // a Senate table without its district number: the district whose House table(s) cover exactly the same counties
  const set = t => t.rows.map(r => r.county).sort().join('|'), house = new Map();
  for (const t of out) if (t.c.o === 'l') { const d = t.c.d.replace(/[AB]$/i, ''); house.set(d, [...new Set([...(house.get(d) || '').split('|').filter(Boolean), ...t.rows.map(r => r.county)])].sort().join('|')); }
  for (const t of out) if (t.c.d === '?') {
    const ds = [...house].filter(([, s]) => s === set(t)).map(([d]) => d).filter(d => !out.some(x => x.c.o === 'u' && x.c.d === d));
    if (ds.length !== 1) throw new Error('2016: cannot place a Senate table without a district (' + set(t) + ')');
    t.c.d = ds[0];
  }
  return out;
}
{
  const url = 'https://sdsos.gov/elections-voting/assets/Archive/Prior%20to%202026/ElectionReturns2016_Web.pdf';
  const src = { url, label: 'South Dakota Secretary of State, 2016 Official Election Returns and Registration Figures (General Election)' };
  sources[2016] = [{ label: src.label, url }];
  const tabs = parse2016(get(ST, url)), byKey = new Map();
  for (const t of tabs) {
    const k = ckey(t.c);
    if (byKey.has(k) && !t.rec) throw new Error(`2016: two canvass tables for ${k}`);
    if (t.rec && !byKey.has(k)) throw new Error(`2016: recount table for ${k} without a canvass table`);
    byKey.set(k, t);
  }
  for (const t of byKey.values()) build(2016, t, src, t.rec ? ' (recount)' : '');
}

const A = 'https://sdsos.gov/elections-voting/assets/Archive/';
// recounts certified by the State Board of Canvassers replace the canvass numbers for their contest. Where the recount
// result exists only as a scanned/handwritten image, the contest is left out (its canvass numbers are superseded).
const YEARS = [
  [2020, A + '2020%20Assests/2020GeneralStateCanvassFinal%26Certificate.pdf', '2020 General Election State Canvass (certified)', null,
    ['l|STATE REPRESENTATIVE|12']], // recount: 2020_GenEleRecount_Dist12StateCert.pdf, results scanned only
  [2022, A + '2022%20Assets/2022Generalcanvassreport.pdf', '2022 General Election State Canvass Report (certified)',
    [A + '2022%20Assets/2022GeneralStateCanvassRecountReport.pdf', '2022 General Election State Canvass Recount Report (certified)'], []],
  [2024, A + '2024%20Assets/Recount-Canvass-and-Canvass-Docs-General/2024GeneralElectionCanvassWithCert.pdf', '2024 General Election State Canvass with certificate', null,
    ['l|STATE REPRESENTATIVE|15']], // recount: Recount-Certificate.pdf, results scanned only
];
for (const [y, url, label, recount, drop] of YEARS) {
  const src = { url, label: 'South Dakota Secretary of State, ' + label };
  sources[y] = [{ label: src.label, url }];
  const rc = new Map();
  if (recount) {
    const rsrc = { url: recount[0], label: 'South Dakota Secretary of State, ' + recount[1] };
    sources[y].push({ label: rsrc.label, url: recount[0] });
    for (const t of parse(y, get(ST, recount[0]))) rc.set(ckey(t.c), [t, rsrc]);
  }
  const seen = new Set();
  for (const t of parse(y, get(ST, url))) {
    const k = ckey(t.c);
    if (seen.has(k)) throw new Error(`${y}: two tables for ${k}`); seen.add(k);
    if (drop.includes(k)) continue;
    if (rc.has(k)) { const [rt, rsrc] = rc.get(k); build(y, rt, rsrc, ' (recount)'); rc.delete(k); continue; }
    build(y, t, src);
  }
  if (rc.size) throw new Error(`${y}: recount contests not in the canvass: ${[...rc.keys()]}`);
  for (const k of drop) if (!seen.has(k)) throw new Error(`${y}: ${k} to leave out is not in the canvass`);
}

write(ST, { authority: 'South Dakota Secretary of State (State Board of Canvassers)', sources, contests: b.contests(), checks });