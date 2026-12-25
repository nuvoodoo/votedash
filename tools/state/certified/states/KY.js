'use strict';
// Kentucky: State Board of Elections (elect.ky.gov). Everything the Board publishes for 2016-2026 ships:
//   - the certified statewide results PDFs of every general and primary (county rows per contest and a stated
//     "Total Votes" row): federal, statewide executive (odd years; Governor and Lieutenant Governor run as a joint
//     ticket, so LIEUTENANT GOVERNOR ships with the ticket's figures and the running mate's name), General Assembly,
//     judicial, Commonwealth's Attorney and constitutional amendments;
//   - the special-election certifications on the Board's Special Elections page and year pages;
//   - the scanned certifications (2018 general and primary, 2019 general and primary, 2022 general, several
//     specials), read page by page into RAW/KY/transcribed/*.csv (with the PDF page of every figure);
//   - 2026 general: the statewide certification (in the list above) for the state-level contests; county, city, school
//     and other local contests from the county precinct files, which the Board has not certified (unofficial).
// Text PDFs are read by word position (PyMuPDF via python), because candidate names are printed as right-aligned
// column headings (sometimes rotated) that plain text extraction scrambles.
// Checks: every candidate's county sum against the stated "Total Votes" of the same document.
// Named write-in candidates are counted in each contest's write-in total (w), as the lib does for every state.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, csv, text, builder, write, num } = require('../lib');
const st = 'KY';
const E = 'https://elect.ky.gov';
const b = builder(st), checks = [], sources = {}, notes = [];
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const src_ = (y, label, url) => { (sources[y] ||= []).some(s => s.url === url && s.label === label) || sources[y].push({ label, url }); return { label, url }; };

// ---------- words of a text PDF with their positions ----------
// Horizontal text: one entry per word; rotated text (vertical column headings): one entry per text line (rot = 1).
// Spaces narrower than 2pt inside rotated lines are letter-spacing artefacts ("Q UARLES"), not word breaks.
const PY = `
import sys, json, pymupdf
d = pymupdf.open(sys.argv[1]); out = []
for i in range(d.page_count):
    W = []
    for bl in d[i].get_text('rawdict')['blocks']:
        for ln in bl.get('lines', []):
            ch = [c for s in ln['spans'] for c in s['chars']]
            if not ch: continue
            if abs(ln['dir'][0] - 1) > 0.01:
                t = ''.join(c['c'] for c in ch if not (c['c'] == ' ' and abs(c['bbox'][3] - c['bbox'][1]) < 2.0 and abs(c['bbox'][2] - c['bbox'][0]) > 4)).strip()
                if t: W.append([ln['bbox'][0], ln['bbox'][1], ln['bbox'][2], ln['bbox'][3], ' '.join(t.split()), 1])
                continue
            cur = None
            for c in ch:
                if c['c'].isspace() or (cur and c['bbox'][0] - cur[2] > 3):
                    if cur: W.append(cur); cur = None
                    if c['c'].isspace(): continue
                x0, y0, x1, y1 = c['bbox']
                if cur is None: cur = [x0, y0, x1, y1, c['c'], 0]
                else: cur[2] = max(cur[2], x1); cur[1] = min(cur[1], y0); cur[3] = max(cur[3], y1); cur[4] += c['c']
            if cur: W.append(cur)
    out.append([[round(w[0], 1), round(w[1], 1), round(w[2], 1), round(w[3], 1), w[4], w[5]] for w in W])
sys.stdout.write(json.dumps(out))
`;
const pdfWords = f => JSON.parse(execFileSync('python', ['-I', '-c', PY, f], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }));

const NUM = /^[\d,]+$/;
const PARTYW = /^((?:[A-Z][a-z]+ )*?[A-Z][a-z]+ Party|Independent|Write-In|Nonpartisan)$/;
const PARTYLINE = /^((?:[A-Z][a-z]+ )*?[A-Z][a-z]+ Party|Independent|Write-In|Nonpartisan)( ((?:[A-Z][a-z]+ )*?[A-Z][a-z]+ Party|Independent|Write-In|Nonpartisan))*$/;
const SUB = /^(\d+(st|nd|rd|th) .*(District|Circuit|Division)|.*\bDivision|\(?Unexpired Term\)?|Family Court)$/i;
const isHeader = t => /Secretary of State/.test(t) && /Commonwealth/.test(t) || /^Representative District Results$/.test(t);

// Parse one certification PDF into contests: { page, office, subs, primary, cols: [{ name, mate, party }], rows, total }
function parseCert(file, { primaryDoc = false } = {}) {
  const pages = pdfWords(file);
  // office titles this document announces ("For the office of" / the next line), plus the short form it uses
  const offices = new Set(['US Representative', 'President and Vice President of the United States', 'President of the United States', 'United States Senator', 'United States Representative in Congress', 'State Senator', 'State Representative', 'Governor', 'Secretary of State', 'Attorney General', 'Auditor of Public Accounts', 'State Treasurer', 'Commissioner of Agriculture', 'Justice of the Supreme Court', 'Judge of the Court of Appeals', 'Circuit Judge', 'Circuit Judge Family Court', 'District Judge', "Commonwealth's Attorney"]);
  for (const W of pages) {
    const ls = lines(W.filter(w => !w[5]));
    for (let i = 0; i < ls.length - 1; i++) if (ls[i].t === 'For the office of') offices.add(ls[i + 1].t);
  }
  const out = []; let open = null, pendingQ = null;
  pages.forEach((W, pi) => {
    const page = pi + 1;
    // a section's cover lines ("For the office of ...") may share the page: keep what follows the last page header
    let H = lines(W.filter(w => !w[5])); const hy = H.filter(l => isHeader(l.t)).map(l => l.yc).at(-1) ?? -1;
    H = H.filter(l => l.yc > hy && !isHeader(l.t));
    const R = W.filter(w => w[5] && (w[1] + w[3]) / 2 > hy);
    if (!H.some(l => rowOf(l))) { // cover page, or a page carrying only a ballot question's text (its figures follow)
      const q = H.map(l => l.t).filter(t => t !== 'For the office of'); const k = q.findIndex(t => /Are you in favor/.test(t));
      if (k >= 0) pendingQ = sp(q.slice(k).join(' '));
      return;
    }
    // blocks: head lines, then data rows
    const blocks = []; let cur = null;
    for (const l of H) {
      const r = rowOf(l);
      if (r) { if (!cur) blocks.push(cur = { head: [], rows: [] }); cur.rows.push(r); }
      else { if (!cur || cur.rows.length) blocks.push(cur = { head: [], rows: [] }); cur.head.push(l); }
    }
    blocks.forEach((bk, bi) => {
      if (!bk.rows.length) return; // trailing text without figures
      const top = bi ? blocks[bi - 1].rows.at(-1).y : 0, bottom = bk.rows[0].y;
      const rot = R.filter(w => w[1] > top && w[3] <= bottom + 2);
      // columns: right edges of the figures
      const xs = bk.rows.flatMap(r => r.nums.map(n => n.x1)).sort((a, c) => a - c), colX = [];
      for (const x of xs) if (!colX.length || x - colX.at(-1) > 8) colX.push(x); else colX[colX.length - 1] = Math.max(colX.at(-1), x);
      const colOf = x1 => { const c = colX.findIndex(cx => cx >= x1 - 4); return c; };
      const rows = bk.rows.map(r => { const v = Array(colX.length).fill(null); for (const n of r.nums) { const c = colOf(n.x1); if (c < 0 || v[c] != null) throw new Error(`${file} p${page}: figure ${n.t} of ${r.label} does not fit the columns`); v[c] = num(n.t); } if (v.some(x => x == null)) throw new Error(`${file} p${page}: row ${r.label} lacks a figure: ${JSON.stringify(v)}`); return [r.label, v]; });
      // head: titles, party lines, name lines
      const head = bk.head.map(l => l.t); let i = 0;
      let kind = 'cont', office = null, subs = [], qtext = null, primary = null;
      if (head.length && offices.has(head[0])) { kind = 'office'; office = head[0]; i = 1; while (i < head.length && SUB.test(head[i])) subs.push(head[i++]); }
      else if (head.length && PARTYLINE.test(head[0]) && head.some(h => /^(YES NO|NO YES)$/.test(h)) && pendingQ && (!open || open.total)) { kind = 'question'; qtext = qTitle(pendingQ); office = 'Constitutional Amendment'; }
      else if (head.length && !PARTYLINE.test(head[0]) && head.some(h => /^(YES NO|NO YES)$/.test(h))) {
        kind = 'question'; const q = []; while (i < head.length && !PARTYLINE.test(head[i]) && !/^(YES NO|NO YES)$/.test(head[i])) q.push(head[i++]);
        qtext = qTitle(sp(q.join(' '))) || qTitle(pendingQ || ''); office = 'Constitutional Amendment';
      }
      const cols = colX.map(() => ({ lines: [], party: '' }));
      const put = (c, t, y, w) => { if (c < 0) throw new Error(`${file} p${page}: heading word "${t}" right of every column`); cols[c].lines.push({ t, y, rot: w }); };
      for (const l of bk.head.slice(i)) {
        if (primaryDoc && PARTYLINE.test(l.t) && !l.t.includes(' Party ') && kind !== 'question') { primary = l.t; continue; }
        if (PARTYLINE.test(l.t)) { // party labels over their columns
          let k = 0; const ws = l.w;
          while (k < ws.length) { let t = ws[k].t, e = ws[k]; while (!PARTYW.test(t) && k + 1 < ws.length) { e = ws[++k]; t += ' ' + e.t; } cols[colOf(e.x1)] && (cols[colOf(e.x1)].party = t); k++; }
          continue;
        }
        if (kind === 'question' && /^(YES NO|NO YES)$/.test(l.t)) { for (const w of l.w) put(colOf(w.x1), w.t, l.y, 0); continue; }
        for (const w of l.w) put(colOf(w.x1), w.t, l.y, 0);
      }
      for (const w of rot) { const c = colOf(w[2]); if (PARTYW.test(w[4])) { cols[c].party = w[4]; continue; } put(c, w[4], w[1], 1); }
      // each column's name lines: horizontal words grouped by line; rotated lines in content-stream order
      const names = cols.map(c => {
        const hl = []; for (const w of c.lines.filter(w => !w.rot)) { const l = hl.find(l => Math.abs(l.y - w.y) < 3); if (l) l.t += ' ' + w.t; else hl.push({ y: w.y, t: w.t }); }
        const L = [...hl.sort((a, c2) => a.y - c2.y).map(l => l.t), ...c.lines.filter(w => w.rot).map(w => w.t)], out2 = [];
        for (const t of L) { const prev = out2.at(-1); if (prev != null && (prev.split('"').length % 2 === 0 || /^[A-Z]{1,3}$/.test(t) && !/^(II|III|IV|VI|JR|SR)$/.test(t) && /[A-Z]{6,}$/.test(prev))) out2[out2.length - 1] = prev + t; else out2.push(t); } // a word wrapped onto the next line
        return { lines: out2, party: c.party };
      });
      const total = rows.find(r => r[0] === 'Total Votes'), body = rows.filter(r => r[0] !== 'Total Votes');
      if (kind === 'cont') {
        if (!open || open.total) throw new Error(`${file} p${page}: figures with no contest heading: ${JSON.stringify(head)}`);
        if (open.names.length !== colX.length) throw new Error(`${file} p${page}: continuation has ${colX.length} columns, contest has ${open.names.length}`);
        open.rows.push(...body); if (total) open.total = total[1];
        return;
      }
      if (open && !open.total) throw new Error(`${file} p${open.page}: ${open.office} ${open.subs.join(' ')} has no Total Votes row`);
      open = { page, office, subs, qtext, primary, names, rows: body, total: total ? total[1] : null }; pendingQ = null;
      out.push(open);
    });
  });
  if (open && !open.total) throw new Error(`${file}: last contest has no Total Votes row`);
  return out.map(c => ({ ...c, cols: c.names.map(n => ({ ...n })) }));
}
// a ballot question's title: its question sentence as printed ("Are you in favor of ... ?")
function qTitle(t) {
  const i = t.search(/are you in favor/i); if (i < 0) return null;
  const p = Math.max(t.lastIndexOf('. ', i), t.lastIndexOf('? ', i)), s = p < 0 ? 0 : p + 2, e = t.indexOf('?', i);
  return sp(t.slice(s, e < 0 ? undefined : e + 1));
}
function lines(W) {
  const ls = [];
  for (const w of [...W].sort((a, c) => (a[1] + a[3]) / 2 - (c[1] + c[3]) / 2 || a[0] - c[0])) {
    const yc = (w[1] + w[3]) / 2, l = ls.find(l => Math.abs(l.yc - yc) < 3);
    const o = { x0: w[0], x1: w[2], y: w[1], t: w[4] };
    if (l) l.w.push(o); else ls.push({ yc, y: w[1], w: [o] });
  }
  for (const l of ls) { l.w.sort((a, c) => a.x0 - c.x0); l.t = sp(l.w.map(w => w.t).join(' ')); }
  return ls.sort((a, c) => a.yc - c.yc);
}
// a county (or Total Votes) row: one to three capitalized words, then only figures
function rowOf(l) {
  const k = l.w.findIndex(w => NUM.test(w.t));
  if (k < 1 || l.w.slice(k).some(w => !NUM.test(w.t))) return null;
  const lab = l.w.slice(0, k).map(w => w.t);
  if (lab.length > 3 || lab.some(t => !/^[A-Z][A-Za-z.']*$/.test(t))) return null;
  if (/^(January|February|March|April|May|June|July|August|September|October|November|December)$/i.test(lab[0])) return null; // a date line
  return { label: lab.join(' '), nums: l.w.slice(k), y: l.y };
}

// ---------- contest identity ----------
function classify(c) {
  const O = c.office, S = c.subs.join(' | '), spT = /Unexpired Term/i.test(S);
  const subs = c.subs.filter(s => !/^\(?Unexpired Term\)?$/i.test(s)).join(', ');
  const n = (S.match(/(\d+)(?:st|nd|rd|th) (?:Senatorial|Representative|Congressional) District/i) || [])[1];
  if (/^President/.test(O)) return { o: 'f', office: 'PRESIDENT', ticket: /Vice President/.test(O) };
  if (O === 'United States Senator') return { o: 'f', office: 'UNITED STATES SENATOR', sp: spT };
  if (/^(United States Representative in Congress|US Representative)$/.test(O)) return { o: 'f', office: 'UNITED STATES REPRESENTATIVE IN CONGRESS', d: n, sp: spT };
  if (O === 'State Senator') return { o: 'u', office: 'STATE SENATOR', d: n, sp: spT };
  if (O === 'State Representative') return { o: 'l', office: 'STATE REPRESENTATIVE', d: n, sp: spT };
  if (O === 'Governor') return { o: 'x', office: 'GOVERNOR', ticket: true };
  if (/^(Secretary of State|Attorney General|Auditor of Public Accounts|State Treasurer|Commissioner of Agriculture)$/.test(O)) return { o: 'x', office: O, sp: spT };
  if (/^(Justice of the Supreme Court|Judge of the Court of Appeals|Circuit Judge|Circuit Judge Family Court|District Judge)$/.test(O)) return { o: 'c', office: O, d: subs || null, sp: spT };
  if (O === "Commonwealth's Attorney") return { o: 'k', office: O, jur: subs, sp: spT };
  if (O === 'Constitutional Amendment') return { o: 'b', office: O, d: c.qtext };
  throw new Error('unclassified office ' + O + ' ' + S);
}
const partyName = p => (p || '').replace(/ Party$/, '');

// add one parsed/transcribed contest: cols [{ name, mate, party }], rows [[county, [v...]]], total [v...]
function addContest({ y, el, status = 'official', id, cols, rows, total, primary, src, what }) {
  const k = cols.length;
  for (let c = 0; c < k; c++) {
    const { name, mate, party } = cols[c], wi = /^Write-In$/i.test(party);
    let s = 0;
    for (const [, v] of rows) {
      s += v[c];
      // in a partisan primary every candidate is of the primary's party (the certification prints it once, over the contest)
      b.add({ y, el, status, o: id.o, office: id.office, d: id.d || null, jur: id.jur || null, sp: id.sp, primary, name, party: wi ? '' : partyName(party) || (primary && primary !== 'nonpartisan' ? primary : ''), votes: v[c], writein: wi, src });
      if (id.ticket && id.office === 'GOVERNOR' && mate) b.add({ y, el, status, o: 'x', office: 'LIEUTENANT GOVERNOR', primary, name: mate, party: wi ? '' : partyName(party), votes: v[c], writein: wi, src });
    }
    if (total) checks.push({ what: `${y} ${el}: ${id.office}${id.d ? ' ' + id.d : ''}${id.jur ? ' ' + id.jur : ''}${primary ? ' (' + primary + ' primary)' : ''} ${name}: counties vs Total Votes`, ours: s, official: total[c] });
  }
}

// columns' name lines -> { name, mate } per the ticket layout
function colNames(c, id, file) {
  return c.cols.map(({ lines: L, party }) => {
    if (id.ticket && id.office === 'PRESIDENT') { if (L.length !== 2) throw new Error(`${file} p${c.page}: president column ${JSON.stringify(L)}`); return { name: L[0], mate: L[1], party }; }
    if (id.ticket && id.office === 'GOVERNOR') {
      if (L.length === 4) return { name: L[0] + ' ' + L[1], mate: L[2] + ' ' + L[3], party };
      if (L.length === 2) return { name: L.join(' '), party }; // the 2023 primary certification prints the Governor candidates only
      throw new Error(`${file} p${c.page}: governor column ${JSON.stringify(L)}`);
    }
    if (id.o === 'b') return { name: L.join(' '), party };
    if (!L.length) throw new Error(`${file} p${c.page}: ${id.office} ${id.d || ''}: a column has no name`);
    return { name: L.join(' '), party };
  });
}

// ---------- 1. certified statewide text PDFs (generals and primaries) ----------
const CERT = [
  [2016, 'General', `${E}/results/2010-2019/Documents/2016%20General%20Election%20Results.pdf`, 'Official 2016 General Election Results'],
  [2020, 'General', `${E}/results/2020-2029/Documents/2020%20General%20Election%20Results.pdf`, 'Official 2020 General Election Results (certified)'],
  [2024, 'General', `${E}/results/2020-2029/Documents/2024%20General%20Election%20Certification%20as%20Amended%20on%20December%209th%202024.pdf`, '2024 General Election Certification as Amended on December 9th 2024'],
  [2026, 'General', `${E}/results/2020-2029/Documents/2026%20General%20Certification%20of%20Vote%20Totals%20Final.pdf`, '2026 General Certification of Vote Totals Final'],
  [2023, 'General', `${E}/results/2020-2029/Documents/Certification%20of%20Election%20Results%20for%202023%20General%20Election%20Final.pdf`, 'Certification of Election Results for 2023 General Election Final'],
  [2016, 'Primary', `${E}/results/2010-2019/Documents/2016%20primary%20election%20results.pdf`, 'Official 2016 Primary Election Results'],
  [2020, 'Primary', `${E}/results/2020-2029/Documents/2020%20Primary%20Election%20Results.pdf`, 'Official 2020 Primary Election Results (certified)'],
  [2022, 'Primary', `${E}/results/2020-2029/Documents/2022%20Primary%20Election%20results.pdf`, 'Official 2022 Primary Election Results (certified)'],
  [2023, 'Primary', `${E}/results/2020-2029/Documents/Certification%20of%20Election%20Results%20for%202023%20Primary.pdf`, 'Certification of Election Results for 2023 Primary'],
  [2024, 'Primary', `${E}/results/2020-2029/Documents/2024%20Primary%20Results.pdf`, '2024 Primary Results - Official Certification'],
  [2026, 'Primary', `${E}/Documents/2026%20Primary%20Certification%20of%20Vote%20Totals%20Final.pdf`, '2026 Primary Results - Official Certification'],
];
const DEBUG = process.env.KY_DEBUG;
for (const [y, kind, url, label] of CERT) {
  const name = decodeURIComponent(url.split('/').pop());
  const f = fs.existsSync(path.join(RAW, st, name)) ? get(st, url) : get(st, url, 'docs/' + name);
  const src = src_(y, label, url), el = `${y} ${kind} Election`;
  const cs = parseCert(f, { primaryDoc: kind === 'Primary' });
  for (const c of cs) {
    const id = classify(c);
    const primary = kind === 'Primary' ? (c.primary && !/Nonpartisan/i.test(c.primary) ? partyName(c.primary) : 'nonpartisan') : null;
    const cols = colNames(c, id, name);
    if (DEBUG) console.log(y, kind, 'p' + c.page, id.o, id.office, id.d || id.jur || '', primary || '', cols.map(x => `${x.name}${x.mate ? ' / ' + x.mate : ''} [${x.party}]`).join('; '));
    addContest({ y, el, id, cols, rows: c.rows, total: c.total, primary, src });
  }
}

// ---------- 2. scanned certifications, read page by page into RAW/KY/transcribed/ ----------
// Long files (page,office,district,party,candidate,running_mate,county,votes) and wide files (C = contest heading with its
// parties and candidates as printed, R = county row with the figures in candidate order). Every figure carries its page.
const OFFICE_ALIASES = { 'GOVERNOR AND LIEUTENANT GOVERNOR': 'Governor', GOVERNOR: 'Governor', 'OFFICE OF THE SECRETARY OF STATE': 'Secretary of State',
  'US REPRESENTATIVE': 'United States Representative in Congress', 'UNITED STATES REPRESENTATIVE IN CONGRESS': 'United States Representative in Congress',
  'CIRCUIT JUDGE "FAMILY COURT"': 'Circuit Judge Family Court', 'STATE SENATE': 'State Senator' };
const KNOWN = ['United States Senator', 'State Senator', 'State Representative', 'Secretary of State', 'Attorney General', 'Auditor of Public Accounts', 'State Treasurer', 'Commissioner of Agriculture', 'Justice of the Supreme Court', 'Judge of the Court of Appeals', 'Circuit Judge', 'Circuit Judge Family Court', 'District Judge', "Commonwealth's Attorney", 'Constitutional Amendment'];
const tidy = s => s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s(])([a-z])/g, (m, a, c) => a + c.toUpperCase()) : s;
function scanContest(office, district) {
  const U = sp(office).toUpperCase();
  let O = OFFICE_ALIASES[U] || KNOWN.find(k => k.toUpperCase() === U);
  const parts = sp(district).split(/\s*\|\s*|,\s*/).filter(Boolean);
  if (parts.some(p => /^"?FAMILY COURT"?$/i.test(p))) O = 'Circuit Judge Family Court';
  if (!O) throw new Error('transcribed office ' + office);
  const subs = parts.filter(p => !/^"?FAMILY COURT"?$/i.test(p)).map(p => tidy(p).replace(/\b(\d+)(St|Nd|Rd|Th|ST|ND|RD|TH)\b/g, (m, n, x) => n + x.toLowerCase()));
  return { office: O, subs };
}
const scanParty = p => { const u = sp(p).toUpperCase(); return !u ? '' : /^REP/.test(u) ? 'Republican Party' : /^DEM/.test(u) ? 'Democratic Party' : /^LIB/.test(u) ? 'Libertarian Party' : /^IND/.test(u) ? 'Independent' : /^NON/.test(u) ? 'Nonpartisan' : /^WRITE/.test(u) ? 'Write-In' : sp(p); };
// rows of every transcription file with this prefix, as { page, office, district, party, candidate, mate, county, votes, date, doc }
function scanRows(prefix) {
  const dir = path.join(RAW, st, 'transcribed'), out = [];
  for (const fn of fs.readdirSync(dir).filter(f => f.startsWith(prefix + '-') || f === prefix + '.csv' || f === prefix + '.wide.csv').sort()) {
    const R = csv(text(path.join(dir, fn))).filter(r => r.length > 1 && !/^#/.test(r[0])); const h = R.shift();
    if (h[0] === 'kind') { // wide
      let c = null;
      for (const r of R) {
        if (r[0] === 'C') { const [, date, doc, page, office, district, parties, cands, mates = ''] = r; c = { date, doc, page: +page, office, district, parties: parties.split('|'), cands: cands.split('|'), mates: mates.split('|') }; continue; }
        if (r[0] !== 'R' || !c) throw new Error(`${fn}: row ${r.join(',')}`);
        const vs = r.slice(2).filter(v => v !== ''); if (vs.length !== c.cands.length) throw new Error(`${fn}: ${r[1]} has ${vs.length} figures for ${c.cands.length} candidates (${c.office} ${c.district})`);
        vs.forEach((v, i) => out.push({ page: c.page, office: c.office, district: c.district, party: c.parties[i] || '', candidate: c.cands[i], mate: c.mates[i] || '', county: r[1], votes: num(v), date: c.date, doc: c.doc }));
      }
    } else {
      const ix = k => h.indexOf(k);
      for (const r of R) out.push({ page: +r[ix('page')], office: r[ix('office')], district: r[ix('district')], party: r[ix('party')], candidate: r[ix('candidate')], mate: r[ix('running_mate')] || '', county: r[ix('county')], votes: num(r[ix('votes')]), date: ix('date') >= 0 ? r[ix('date')] : null, doc: ix('doc') >= 0 ? r[ix('doc')] : null });
    }
  }
  return out;
}
// group transcribed rows into contests and add them; Total Votes rows become checks
function addScanned(rowsIn, { y, el, kind, src, status = 'official', sp: spAll = false }) {
  const groups = new Map();
  for (const r of rowsIn) {
    if (!Number.isFinite(r.votes)) throw new Error(`transcribed figure ${r.votes} p${r.page} ${r.office} ${r.candidate} ${r.county}`);
    const party = scanParty(r.party);
    const primary = kind === 'Primary' ? (/Nonpartisan/.test(party) ? 'nonpartisan' : partyName(party)) : null;
    const k = [r.office.toUpperCase(), sp(r.district).toUpperCase(), primary].join('|');
    if (!groups.has(k)) groups.set(k, { r, primary, cands: new Map() });
    const ck = sp(r.candidate).toUpperCase() + '|' + party;
    const g = groups.get(k); if (!g.cands.has(ck)) g.cands.set(ck, { name: sp(r.candidate), mate: sp(r.mate), party, rows: [], total: null, pages: new Set() });
    const c = g.cands.get(ck); c.pages.add(r.page);
    if (/^\**total votes\**$/i.test(sp(r.county))) c.total = r.votes; else c.rows.push([sp(r.county), r.votes]);
  }
  for (const { r, primary, cands } of groups.values()) {
    const sc = scanContest(r.office, r.district), id = classify(sc);
    if (spAll) id.sp = true;
    for (const c of cands.values()) {
      const wi = c.party === 'Write-In'; let s = 0;
      for (const [, v] of c.rows) {
        s += v;
        b.add({ y, el, status, o: id.o, office: id.office, d: id.d || null, jur: id.jur || null, sp: id.sp, primary, name: c.name, party: wi ? '' : partyName(c.party), votes: v, writein: wi, src });
        if (id.ticket && id.office === 'GOVERNOR' && c.mate) b.add({ y, el, status, o: 'x', office: 'LIEUTENANT GOVERNOR', primary, name: c.mate, party: wi ? '' : partyName(c.party), votes: v, writein: wi, src });
      }
      if (c.total != null) checks.push({ what: `${y} ${el}: ${id.office}${id.d ? ' ' + id.d : ''}${id.jur ? ' ' + id.jur : ''}${primary ? ' (' + primary + ' primary)' : ''} ${c.name}: counties vs Total Votes (scan p${[...c.pages].join('/')})`, ours: s, official: c.total });
    }
  }
}
const SCANS = [
  ['g2018', 2018, 'General', `${E}/results/2010-2019/Documents/2018GeneralElectionCertified.pdf`, 'Official Results - November 20, 2018 Certification'],
  ['p2018', 2018, 'Primary', `${E}/results/Documents/June%205%202018%20Certification.pdf`, 'Official Results - June 5, 2018 Certification'],
  ['g2019', 2019, 'General', `${E}/results/2010-2019/Documents/2019%20General%20Certified%20Results.pdf`, '2019 General Certified Election Results'],
  ['p2019', 2019, 'Primary', `${E}/results/2010-2019/Documents/2019PrimaryCertifiedResults.pdf`, '2019 Primary Certified Election Results'],
  ['g2022', 2022, 'General', `${E}/results/2020-2029/Documents/1.17.2023%20Certified%20General%20Election%20Results.pdf`, 'Certified 2022 General Election Results (January 17, 2023)'],
];
for (const [pre, y, kind, url, label] of SCANS) {
  get(st, url, 'docs/' + decodeURIComponent(url.split('/').pop()));
  const rs = scanRows(pre); if (!rs.length) continue;
  const src = src_(y, label + ' (scanned; transcribed)', url);
  addScanned(rs, { y, el: `${y} ${kind} Election`, kind, src });
  notes.push({ y, text: `Read from the scanned ${label}` });
}

// ---------- 3. special elections (the Board's Special Elections page and year pages) ----------
const SPECIAL_URL = {
  '11_08_2016 1st cong special.pdf': `${E}/results/Documents/11_08_2016%201st%20cong%20special.pdf`,
  '54th Senatorial District Vote Totals.pdf': `${E}/results/Documents/54th%20Senatorial%20District%20Vote%20Totals.pdf`,
  '62nd Representative District Vote Totals.pdf': `${E}/results/Documents/62nd%20Representative%20District%20Vote%20Totals.pdf`,
  '8th Representative District Vote Totals.pdf': `${E}/results/Documents/8th%20Representative%20District%20Vote%20Totals.pdf`,
  '98th Representative District Vote Totals.pdf': `${E}/results/Documents/98th%20Representative%20District%20Vote%20Totals.pdf`,
  'siteassets-Certified Election Results (SBE approved 2-27-2018).pdf': `${E}/results/SiteAssets/Pages/Special-Elections/Certified%20Election%20Results%20%28SBE%20approved%202-27-2018%29.pdf`,
  'siteassets-89th Representative District.pdf': `${E}/results/SiteAssets/Pages/Special-Elections/89th%20Representative%20District.pdf`,
  '2019_special_31st_senatorial.pdf': `${E}/results/Documents/2019_special_31st_senatorial.pdf`,
  '2019_11_5_18thRepresentativeDistrict.pdf': `${E}/results/Documents/2019_11_5_18thRepresentativeDistrict.pdf`,
  '2019_11_5_63rdRepresentativeDistrict.pdf': `${E}/results/Documents/2019_11_5_63rdRepresentativeDistrict.pdf`,
  '2020_01_14_38thSenatorialDistrict.pdf': `${E}/results/Documents/2020_01_14_38thSenatorialDistrict.pdf`,
  'House District 67 Special 2-25-2020.pdf': `${E}/results/Documents/House%20District%2067%20Special%202-25-2020.pdf`,
  'House District 99 Special 2-25-2020.pdf': `${E}/results/Documents/House%20District%2099%20Special%202-25-2020.pdf`,
  '26th Senatorial District Vote Totals.pdf': `${E}/results/Documents/26th%20Senatorial%20District%20Vote%20Totals.pdf`,
  '22nd Senatorial District.pdf': `${E}/results/Documents/22nd%20Senatorial%20District.pdf`,
  '51st Representative District.pdf': `${E}/results/Documents/51st%20Representative%20District.pdf`,
  '89th Representative District.pdf': `${E}/results/Documents/89th%20Representative%20District.pdf`,
  '42nd State Representative Vote Totals.pdf': `${E}/results/Documents/42nd%20State%20Representative%20Vote%20Totals.pdf`,
  '5-16-23 Certification of Election Results for 28th Senatorial District State Senate Special Election.pdf': `${E}/results/2020-2029/Documents/5-16-23%20Certification%20of%20Election%20Results%20for%2028th%20Senatorial%20District%20State%20Senate%20Special%20Election.pdf`,
  'State Representative 93rd Representative Distict Vote Totals.pdf': `${E}/results/2020-2029/2023ElectionReports/State%20Representative%2093rd%20Representative%20Distict%20Vote%20Totals.pdf`,
  'Certification of Election Results for 2024 Special Election 24th Representative District.pdf': `${E}/Documents/Certification%20of%20Election%20Results%20for%202024%20Special%20Election%2024th%20Representative%20District.pdf`,
  'Certification of Election Results for 2024 Special Election 26th Representative District.pdf': `${E}/Documents/Certification%20of%20Election%20Results%20for%202024%20Special%20Election%2026th%20Representative%20District.pdf`,
};
// The 2019 general certification itself carries the two November 5, 2019 unexpired-term House contests (same figures as
// the stand-alone special-election sheets): those ship once, from the certification; the sheets are compared with it.
const inGeneralCert = d => d === '2019-11-05';
const specials = scanRows('specials'); // specials.csv + specials.wide.csv
const byDoc = new Map(); for (const r of specials) { const k = r.date + '|' + r.doc; if (!byDoc.has(k)) byDoc.set(k, []); byDoc.get(k).push(r); }
for (const [k, rs] of byDoc) {
  const [date, doc] = k.split('|'), y = +date.slice(0, 4), url = SPECIAL_URL[doc];
  if (!url) throw new Error('special document without URL ' + doc);
  const scanned = !/Vote Totals|Certification of Election Results for 2024|siteassets-89th/.test(doc);
  const src = src_(y, `${date} Special Election: ${doc.replace(/\.pdf$/, '')}${scanned ? ' (scanned; transcribed)' : ''}`, url);
  if (inGeneralCert(date)) {
    const gen = b.contests().filter(c => c.el === `${y} General Election` && c.o === 'l');
    for (const r of rs.filter(r => /^total votes$/i.test(r.county))) {
      const d = (/(\d+)(st|nd|rd|th)/i.exec(r.district) || [])[1], c = gen.find(c => c.d === d && c.sp);
      const e = c && c.c.find(x => x[0] === sp(r.candidate).toUpperCase());
      checks.push({ what: `${y} ${date} special-election sheet vs ${y} general certification: State Representative ${d} ${r.candidate}`, ours: e ? e[2] : null, official: r.votes });
    }
    continue;
  }
  addScanned(rs, { y, el: `${date} Special Election`, kind: 'Special', src, sp: true }); // every contest here is a special election for an unexpired term (each sheet's heading)
  if (scanned) notes.push({ y, text: `Read from the scanned ${date} special-election sheet "${doc}"` });
}

// ---------- 4. 2026 general (November 3, 2026): the Board's statewide results file and every county's results file ----------
// State-level contests the Board's certification carries (section 1) ship from it; a statewide-file contest it lacks ships
// from that file as unofficial, as do the local contests. The Board posts, per county, a precinct results CSV
// (General/{COUNTY}/{County}_2026g_summary.csv) and a precinct recap PDF (GeneralRecaps/{County}.pdf, printed "Official
// Results" by the county's election software), and one statewide CSV (General/STATEWIDE/KY_2026g_summary.csv). Breathitt and
// Rowan have no county file or recap posted (404), so the county files sum to less than the statewide file in every contest
// that includes them; those differences are published as discrepancies.
// Statewide contests ship from the statewide file (every statewide row is checked against the sum of the county files);
// every other contest (county, city, school-district, magisterial/educational-district offices, local questions, and the
// Circuit Clerk, which the statewide file merges across counties) ships per county from that county's file.
// "(Unexpired Term)" is printed in the contest title of the county recap PDFs but not in the CSVs; it sets `sp`.
const G26 = `${E}/results/2020-2029/2026ElectionReports/General`;
const g26dir = path.join(RAW, st, 'general2026');
const split26 = line => line.replace(/^"/, '').replace(/"$/, '').split('","');
const rows26 = f => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n(?=")/).filter(Boolean).slice(1).map(l => split26(l.replace(/\s*\r?\n\s*/g, ' ')));
const PARTY26 = { REP: 'Republican', DEM: 'Democratic', LIB: 'Libertarian', KEN: 'Kentucky Party', IND: 'Independent', NP: 'Nonpartisan' };
const isWi = n => /^write[- ]?in$|\(W\)$/i.test(n.trim());
const ord = /\d+(?:st|nd|rd|th)/;
const countyName = u => u.toLowerCase().replace(/(^|[\s-])([a-z])/g, (m, a, x) => a + x.toUpperCase()).replace(/^Mc([a-z])/, (m, x) => 'Mc' + x.toUpperCase());
const split26subs = s => s.match(/\d+(?:st|nd|rd|th) [A-Za-z]+(?: [A-Za-z]+)*?(?= \d+(?:st|nd|rd|th)|$)/g) || [];
const normTitle = s => sp(s).replace(/\s*\(Unexpired Term\)\s*-?\s*\(Vote for \w+\)$/, '').replace(/^MEMBER BOARD of EDUCATION (.*?)\s*$/, 'MEMBER BOARD of EDUCATION $1');
// unexpired-term contest titles per county recap PDF (cached)
const PYU = `
import sys, json, pymupdf, re
d = pymupdf.open(sys.argv[1]); out = []
for p in d:
    for ln in p.get_text().split('\\n'):
        m = re.match(r'^(.*?)\\s*\\(Unexpired Term\\)\\s*-\\s*\\(Vote for (\\w+)\\)\\s*$', ln.strip())
        if m: out.append([' '.join(m.group(1).split()), m.group(2)])
sys.stdout.write(json.dumps(out))
`;
const NUMW = { One: 1, Two: 2, Three: 3, Four: 4, Five: 5, Six: 6, Seven: 7, Eight: 8, Nine: 9, Ten: 10, Eleven: 11, Twelve: 12 };
function unexpired26(county) {
  const cache = path.join(g26dir, 'unexpired.json'); const all = fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf8')) : {};
  if (!all[county]) {
    const url = `${E}/results/2020-2029/2026ElectionReports/GeneralRecaps/${county}.pdf`;
    const f = get(st, url, `general2026/${county}.pdf`);
    all[county] = JSON.parse(execFileSync('python', ['-I', '-c', PYU, f], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true })).map(([t, n]) => [t.replace(/^(\w[\w ]*?)\s+"Family Court"/, '$1 Family Court').replace(/"/g, ''), NUMW[n] || +n]);
    fs.writeFileSync(cache, JSON.stringify(all));
  }
  return all[county];
}
// statewide contest names -> identity
function id26(name) {
  const m = /^(.*?)\s*\(Vote for (\d+)\)$/.exec(name.replace(/"/g, '')); const t = m ? m[1] : name.replace(/"/g, ''), mag = m ? +m[2] : 1;
  let r;
  if (/^UNITED STATES SENATOR/.test(t)) r = { o: 'f', office: 'UNITED STATES SENATOR' };
  else if (/^UNITED STATES REPRESENTATIVE in CONGRESS/.test(t)) r = { o: 'f', office: 'UNITED STATES REPRESENTATIVE IN CONGRESS', d: (ord.exec(t) || [])[0].replace(/\D+$/, '') };
  else if (/^STATE SENATOR/.test(t)) r = { o: 'u', office: 'STATE SENATOR', d: (ord.exec(t) || [])[0].replace(/\D+$/, '') };
  else if (/^STATE REPRESENTATIVE/.test(t)) r = { o: 'l', office: 'STATE REPRESENTATIVE', d: (ord.exec(t) || [])[0].replace(/\D+$/, '') };
  else if (/^CONSTITUTIONAL AMENDMENT/.test(t)) r = { o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: tidy(t) };
  else if (/^JUSTICE of the SUPREME COURT/.test(t)) r = { o: 'c', office: 'JUSTICE OF THE SUPREME COURT', d: split26subs(t).join(', ') };
  else if (/^JUDGE of the COURT of APPEALS/.test(t)) r = { o: 'c', office: 'JUDGE OF THE COURT OF APPEALS', d: split26subs(t).join(', ') };
  else if (/^CIRCUIT JUDGE Family Court/.test(t)) r = { o: 'c', office: 'CIRCUIT JUDGE FAMILY COURT', d: split26subs(t).join(', ') };
  else if (/^CIRCUIT JUDGE/.test(t)) r = { o: 'c', office: 'CIRCUIT JUDGE', d: split26subs(t).join(', ') };
  else if (/^DISTRICT JUDGE/.test(t)) r = { o: 'c', office: 'DISTRICT JUDGE', d: split26subs(t).join(', ') };
  else if (/^COMMONWEALTH'S ATTORNEY/.test(t)) r = { o: 'k', office: "COMMONWEALTH'S ATTORNEY", jur: split26subs(t).join(', ') };
  else return null;
  return { ...r, mag, title: t };
}
// county-file contests -> identity (office, jurisdiction as printed, district)
const OFF26 = ['COUNTY JUDGE/EXECUTIVE', 'COUNTY CLERK', 'COUNTY ATTORNEY', 'CIRCUIT CLERK', 'SHERIFF', 'CORONER', 'JAILER', 'PROPERTY VALUATION ADMINISTRATOR', 'COUNTY SURVEYOR', 'COUNTY COMMISSIONER', 'MAGISTRATE', 'CONSTABLE', 'JUSTICE of the PEACE', 'MEMBER BOARD of EDUCATION', 'SOIL and WATER CONSERVATION DISTRICT', 'METRO COUNCIL', 'URBAN COUNTY COUNCIL', 'CITY COUNCIL', 'CITY COMMISSIONERS', 'MAYOR', 'PUBLIC QUESTION', 'CHARTER AMENDMENT', 'LOCAL OPTION'];
const odd26 = new Set(), QOFF = ['PUBLIC QUESTION', 'CHARTER AMENDMENT', 'LOCAL OPTION'];
function local26(name, county) {
  const m = /^(.*?)\s*\(Vote for (\d+)\)$/.exec(name); const t = sp(m ? m[1] : name), mag = m ? +m[2] : 1;
  const off = OFF26.find(o => t === o || t.startsWith(o + ' '));
  if (!off) { odd26.add(t); return null; }
  const rest = sp(t.slice(off.length)), cn = countyName(county) + ' County';
  let jur = cn, d = null;
  if (QOFF.includes(off)) d = rest || null;
  else if (!rest) { /* county-wide */ }
  else if (new RegExp('^' + ord.source + ' ').test(rest)) d = rest;
  else if (/^City of /.test(rest)) { const w = /^(City of .+?)(?: (Ward \S+|\d+.*))?$/.exec(rest); jur = w[1]; d = w[2] || null; }
  else if (/Independent|School District|Schools|Board of Education/i.test(rest)) jur = rest;
  else d = rest;
  return { o: QOFF.includes(off) ? 'b' : 'k', office: off.toUpperCase().replace(/\bOF\b/, 'OF'), jur, d, mag };
}
{
  const stateFile = get(st, `${G26}/STATEWIDE/KY_2026g_summary.csv`, 'general2026/KY_2026g_summary.csv');
  const sRows = rows26(stateFile);   // Line, Contest, Choice, Party, Total, Election Day
  const sSrc = src_(2026, 'Statewide results by contest (KY_2026g_summary.csv), unofficial', `${G26}/STATEWIDE/KY_2026g_summary.csv`);
  src_(2026, 'General election recap sheets (precinct recaps, one PDF per county)', `${E}/results/2020-2029/Pages/2026General-Recap-Sheets.aspx`);
  const stateNames = new Set(sRows.map(r => r[1]));
  // county files
  const countyFiles = fs.readdirSync(g26dir).filter(f => /_2026g_summary\.csv$/.test(f) && !/^KY_/.test(f)).sort();
  const sums = new Map();   // contest|choice|party -> votes over counties
  const local = new Map();  // county -> Map(contest name -> Map(choice|party -> votes))
  for (const fn of countyFiles) {
    const rs = rows26(path.join(g26dir, fn)); if (!rs.length) continue;
    const county = rs[0][1], byC = new Map(); local.set(county, byC);
    src_(2026, `${countyName(county)} County precinct results (${fn}), unofficial`, `${G26}/${county}/${fn}`);
    for (const r of rs) {
      if (r.length < 9) throw new Error(`${fn}: bad row ${r.join('|')}`);
      const [, , , , , contest, choice, party, votes] = r, v = num(votes);
      if (!(v >= 0)) throw new Error(`${fn}: bad votes ${votes}`);
      const k1 = contest + '|' + choice + '|' + party; sums.set(k1, (sums.get(k1) || 0) + v);
      if (!byC.has(contest)) byC.set(contest, new Map()); const cm = byC.get(contest); const k2 = choice + '|' + party; cm.set(k2, (cm.get(k2) || 0) + v);
    }
  }
  // contests already added from the certification (section 1), by level, office and the numbers in district / jurisdiction
  // (the one 2026 amendment is titled by its number in the statewide file and by its question in the certification)
  const ckey = c => [c.o, String(c.office).toUpperCase(), c.o === 'b' ? '' : String(c.d || '').match(/\d+/g) + '|' + String(c.jur || '').match(/\d+/g)].join('|');
  const certified = new Set(b.contests().filter(c => c.y === 2026 && c.el === '2026 General Election').map(ckey)), fromFile = new Set();
  if (b.contests().filter(c => c.el === '2026 General Election' && c.o === 'b').length > 1 || sRows.filter(r => /^CONSTITUTIONAL AMENDMENT/.test(r[1])).length > 2) throw new Error('more than one 2026 amendment: match them by question');
  // statewide contests (the Circuit Clerk, a county office, ships per county below)
  const shipState = new Set();
  for (const r of sRows) {
    const [, contest, choice, party, total] = r, id = id26(contest);
    if (!id) { if (!/^CIRCUIT CLERK/.test(contest)) throw new Error('unclassified statewide contest ' + contest); }
    else if (shipState.add(contest), certified.has(ckey(id))) continue;
    else {
      fromFile.add(contest.replace(/"/g, ''));
      const sp26 = ['JUDGE of the COURT of APPEALS 3rd Appellate District 2nd Division', 'JUDGE of the COURT of APPEALS 5th Appellate District 1st Division', 'CIRCUIT JUDGE 50th Judicial Circuit 1st Division', 'CIRCUIT JUDGE 6th Judicial Circuit 1st Division', 'CIRCUIT JUDGE Family Court 8th Judicial Circuit 3rd Division', "COMMONWEALTH'S ATTORNEY 1st Judicial Circuit", "COMMONWEALTH'S ATTORNEY 4th Judicial Circuit"].includes(id.title.replace(/"/g, '')); // titles printed "(Unexpired Term)" in the county recap PDFs
      const wi = isWi(choice);
      b.add({ y: 2026, el: '2026 General Election', status: 'unofficial', o: id.o, office: id.office, d: id.d || null, jur: id.jur || null, sp: sp26, mag: id.mag, name: choice, party: wi ? '' : (id.o === 'b' ? '' : PARTY26[party] || party), votes: total, writein: wi, src: sSrc });
    }
    const ours = sums.get(contest + '|' + choice + '|' + party) || 0;
    checks.push({ what: `2026 General Election: ${contest.replace(/"/g, '')} ${choice} (${party}): statewide file vs sum of the county files`, ours, official: num(total) });
  }
  // per-county contests
  for (const [county, byC] of local) {
    const cname = countyName(county), unexp = unexpired26(cname).map(([t, n]) => [t.replace(/\bFt\./, 'Fort').replace('Raceland/Worthington', 'Raceland-Worthington').replace('Independent District', 'Independent School District').toLowerCase(), n]); // the recap prints a few district names differently from the CSV
    const fn = countyFiles.find(f => f.toUpperCase().startsWith(county.toUpperCase() + '_')) || countyFiles.find(f => f.toUpperCase().startsWith(county.toUpperCase().replace(/\s/g, '') + '_'));
    const src = { label: `${cname} County precinct results (${fn}), unofficial`, url: `${G26}/${county}/${fn}` };
    for (const [contest, cm] of byC) {
      if (shipState.has(contest)) continue;
      const id = local26(contest, county); if (!id) continue;
      const base = contest.replace(/\s*\(Vote for \d+\)$/, '').replace(/"/g, '');
      let spx = unexp.some(([t, n]) => t.replace(/\s+/g, ' ') === base.toLowerCase().replace(/\s+/g, ' ').replace(/ family court/, ' family court') && n === id.mag);
      if (county === 'KENTON' && ((/Erlanger-Elsmere Independent School District/.test(base) && id.mag === 1) || (/2nd Educational District/.test(base)))) spx = true; // Kenton's recap prints these as "Unexpired Term" (county-specific layout)
      for (const [ck, v] of cm) {
        const [choice, party] = ck.split('|'), wi = isWi(choice);
        b.add({ y: 2026, el: '2026 General Election', status: 'unofficial', o: id.o, office: id.office, d: id.d, jur: id.jur, sp: spx, mag: id.mag, name: choice, party: wi || id.o === 'b' ? '' : PARTY26[party] || party, votes: v, writein: wi, src });
      }
    }
  }
  if (odd26.size) throw new Error('unclassified county contests: ' + [...odd26].slice(0, 20).join(' ;; '));
  notes.push({ y: 2026, text: 'The Board has posted no county results file or recap sheet for Breathitt or Rowan County; the statewide results file includes them. Its Circuit Clerk rows, which ship from the county files, are checked against the sum of the 118 county files posted.' });
  notes.push({ y: 2026, text: 'The county recap sheets are printed "Official Results" by each county; the Board\'s statewide certification of the 2026 general election carries the state-level contests only, so county, city, school-district and other local results ship as unofficial.' });
  console.log('2026 general: certified contests', certified.size, '; still from the statewide file', [...fromFile]);
}
// ---------- 5. county, city, school-district and every other local contest, 2016-2024 and the 2026 primary ----------
// The Board posts, for every election, one results file per county (2016-2020: summary.zip holding summary.csv with county
// totals per contest; 2022 and later: {County}_{year}{g|p}_summary.zip/.csv, precinct rows) plus a STATEWIDE file. Every contest
// in a county file that the certified statewide documents above do not already carry (county offices, cities, school
// boards, magisterial and council districts, local questions, ...) ships here, per county, summed over its precincts.
// Contest titles are printed by each county's election software and vary from county to county; office/jurisdiction/district
// are split out where the title makes them plain, and the printed title is kept whole otherwise. A contest's "Unexpired term"
// wording sets `sp`; a partisan primary's party comes from the title or from the candidates' party column.
const EP = path.join(RAW, st, 'ep');
const csvsplit = l => { const out = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else if (l[i + 1] === ',' || i + 1 === l.length) q = false; else cur += ch; } else cur += ch; } else if (ch === '"' && cur === '') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
const ep_rows = file => { const t = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); const recs = t.split(/\r?\n(?=["\d])/).filter(Boolean); const H = csvsplit(recs.shift()).map(s => s.toLowerCase().trim()); return { H, rows: recs.map(r => { r = r.replace(/\s*\r?\n\s*/g, ' '); return /^"[^",]*","/.test(r) ? r.replace(/,\s*$/, '').replace(/^"/, '').replace(/"$/, '').split('","') : csvsplit(r); }) }; };
const files_in = d => { const o = []; (function w(p) { for (const f of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, f.name); f.isDirectory() ? w(q) : /\.csv$/i.test(f.name) && o.push(q); } })(d); return o; };
const stripVote = n => sp(n).replace(/\s*\(Vote [Ff]or \w+\)\s*$/, '');
const normN = n => stripVote(n).toLowerCase().replace(/[^a-z0-9]/g, '');
const STATE_RX = /^(US |U\.S\. |United States |State (Senator|Representative|Senate)|Justice of the Supreme|Judge of the Court of Appeals|Circuit Judge|District Judge|Commonwealth'?s Attorney|President|Governor|Secretary of State|Attorney General|Auditor of Public|State Treasurer|Commissioner of Agriculture|Constitutional Amendment|Are you in favor|Representative in Congress|Lieutenant)/i;
const PRIM_RX = /\s*(?:-\s*|\()\s*(REPUBLICAN|DEMOCRAT(?:IC)?|LIBERTARIAN|GREEN|CONSTITUTION|REFORM|INDEPENDENT|NONPARTISAN|REP|DEM)\s*\)?\s*$/i;
const PNAME = { NP: 'nonpartisan', IND: 'Independent', LIB: 'Libertarian', KEN: 'Kentucky Party', REPUBLICAN: 'Republican', REP: 'Republican', DEMOCRAT: 'Democratic', DEMOCRATIC: 'Democratic', DEM: 'Democratic', LIBERTARIAN: 'Libertarian', GREEN: 'Green', CONSTITUTION: 'Constitution', REFORM: 'Reform', INDEPENDENT: 'Independent', NONPARTISAN: 'nonpartisan' };
const ELEC = [ // [year, General|Primary, base, status]
  [2016, 'General'], [2016, 'Primary'], [2018, 'General'], [2018, 'Primary'], [2019, 'General'], [2019, 'Primary'], [2020, 'General'], [2020, 'Primary'],
  [2022, 'General'], [2022, 'Primary'], [2023, 'General'], [2023, 'Primary'], [2024, 'General'], [2024, 'Primary'], [2026, 'Primary']];
const YESNO = new Set(['yes', 'no', 'for', 'against']);
const unmatchedLocal = [];
function classifyLocal(title0, county, isPrimary, cands) {
  let t = stripVote(title0), mag = (/\(Vote [Ff]or (\d+)\)\s*$/.exec(title0) || [])[1]; mag = mag ? +mag : 1;
  let spx = false; if (/,?\s*\(?unexpired term\)?/i.test(t)) { spx = true; t = sp(t.replace(/,?\s*\(?unexpired term\)?/ig, '')); }
  let primary = null;
  if (isPrimary) { const m = PRIM_RX.exec(t); if (m) { primary = PNAME[m[1].toUpperCase()]; t = sp(t.slice(0, m.index)); } }
  const cn = countyName(county) + ' County';
  const isQ = cands.size && [...cands].every(x => YESNO.has(x.toLowerCase()));
  let o = isQ ? 'b' : 'k', jur = cn, d = null, office = t;
  if (isQ) { office = /^(.*?(?:question|amendment|local option|referendum))\b/i.test(t) ? RegExp.$1 : 'LOCAL QUESTION'; d = t; }
  else {
    const city = /\bCity of ([A-Za-z.' -]+?)(?=\s+(?:MAYOR|COUNCIL\w*|COMMISSION\w*|Ward\b|WARD\b|\d)|$)/.exec(t);
    const sch = /\b([A-Z][\w.'-]*(?:[ -][A-Z][\w.'-]*)* Independent(?: School)?(?: District)?)\b/.exec(t);
    if (city) { jur = 'City of ' + city[1].trim(); t = sp(t.replace(city[0], ' ')); }
    else if (sch && !/^MEMBER BOARD/i.test(sch[1])) { jur = sch[1].replace(/^MEMBER BOARD of EDUCATION /i, ''); t = sp(t.replace(sch[1], ' ')); }
    else if (sch) { jur = sch[1].replace(/^(MEMBER )?BOARD of EDUCATION /i, ''); t = sp(t.replace(/\bMEMBER BOARD of EDUCATION [A-Z][\w.'-]*(?:[ -][A-Z][\w.'-]*)* Independent(?: School)?(?: District)?/, 'MEMBER BOARD of EDUCATION')); }
    const dm = /(\d+(?:st|nd|rd|th)(?: DIST\.?)?\s+(?:Magisterial|Educational)(?: School)? District|\b(?:District|DISTRICT|Ward|WARD)\s+\w+|\d+(?:st|nd|rd|th)\s+District|\b\w+\s+(?:Ward|WARD)\b)/i.exec(t);
    if (dm) { d = sp(dm[1]); t = sp(t.replace(dm[1], ' ')); }
    office = sp(t) || sp(title0);
  }
  return { o, office: office.toUpperCase(), jur, d, mag, sp: spx, primary };
}
// statewide-type contests: the same state-level summary file also carries contests the certified documents above do not; any
// contest of the STATEWIDE file with no counterpart in the data so far ships from that file.
function kindOf(s) {
  s = s.toUpperCase();
  if (/FAMILY/.test(s)) return 'FAM'; if (/UNITED STATES SENATOR|US SENATOR/.test(s)) return 'USS'; if (/CONGRESS/.test(s) || /^US REPRESENTATIVE/.test(s)) return 'USR';
  if (/STATE SENAT/.test(s)) return 'SS'; if (/STATE REPRESENTATIVE/.test(s)) return 'SR'; if (/SUPREME COURT/.test(s)) return 'SC'; if (/COURT OF APPEALS/.test(s)) return 'CA';
  if (/CIRCUIT JUDGE/.test(s)) return 'CJ'; if (/DISTRICT JUDGE/.test(s)) return 'DJ'; if (/COMMONWEALTH/.test(s)) return 'CWA'; if (/LIEUTENANT/.test(s) && !/GOVERNOR AND|GOVERNOR\//.test(s.replace(/LIEUTENANT GOVERNOR$/, ''))) return 'LG';
  if (/PRESIDENT/.test(s)) return 'PRES'; if (/GOVERNOR/.test(s)) return 'GOV'; if (/SECRETARY OF STATE/.test(s)) return 'SOS'; if (/ATTORNEY GENERAL/.test(s)) return 'AG'; if (/AUDITOR/.test(s)) return 'AUD';
  if (/TREASURER/.test(s)) return 'TRE'; if (/AGRICULTURE/.test(s)) return 'AGR'; if (/AMENDMENT|ARE YOU IN FAVOR|QUESTION/.test(s)) return 'Q'; return 'OTHER';
}
const nums = s => ((s || '').match(/\d+/g) || []).join('-');
const pkey = p => p ? '|' + String(p).toLowerCase().slice(0, 3) : '';
function idStatewide(name0) {
  let t = stripVote(name0).replace(/"/g, '').replace(/'Family Court'/i, 'Family Court'); let spx = false, primary = null;
  if (/,?\s*\(?unexpired term\)?/i.test(t)) { spx = true; t = sp(t.replace(/,?\s*\(?unexpired term\)?/ig, '')); }
  const m = PRIM_RX.exec(t); if (m) { primary = PNAME[m[1].toUpperCase()]; t = sp(t.slice(0, m.index)); }
  const k = kindOf(t), subs = split26subs(sp(t.replace(/,/g, ' '))), dd = (/(\d+)(?:st|nd|rd|th)/.exec(t) || [])[1] || null;
  const R = { USS: { o: 'f', office: 'UNITED STATES SENATOR' }, USR: { o: 'f', office: 'UNITED STATES REPRESENTATIVE IN CONGRESS', d: dd }, SS: { o: 'u', office: 'STATE SENATOR', d: dd }, SR: { o: 'l', office: 'STATE REPRESENTATIVE', d: dd },
    SC: { o: 'c', office: 'JUSTICE OF THE SUPREME COURT', d: subs.join(', ') }, CA: { o: 'c', office: 'JUDGE OF THE COURT OF APPEALS', d: subs.join(', ') }, CJ: { o: 'c', office: 'CIRCUIT JUDGE', d: subs.join(', ') }, FAM: { o: 'c', office: 'CIRCUIT JUDGE FAMILY COURT', d: subs.join(', ') },
    DJ: { o: 'c', office: 'DISTRICT JUDGE', d: subs.join(', ') }, CWA: { o: 'k', office: "COMMONWEALTH'S ATTORNEY", jur: subs.join(', ') }, PRES: { o: 'f', office: 'PRESIDENT' }, GOV: { o: 'x', office: 'GOVERNOR', ticket: true }, LG: { o: 'x', office: 'LIEUTENANT GOVERNOR' },
    SOS: { o: 'x', office: 'SECRETARY OF STATE' }, AG: { o: 'x', office: 'ATTORNEY GENERAL' }, AUD: { o: 'x', office: 'AUDITOR OF PUBLIC ACCOUNTS' }, TRE: { o: 'x', office: 'STATE TREASURER' }, AGR: { o: 'x', office: 'COMMISSIONER OF AGRICULTURE' }, Q: { o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: tidy(t) } }[k];
  if (!R) return null;
  return { ...R, kind: k, sp: spx, primary, key: k + '|' + (k === 'Q' ? '' : nums(R.d) + ' ' + nums(R.jur)) };
}
// detail.txt (counties with no summary file): per contest a title line "... (Vote For N)", a line of choice names, a column header
// line starting "Precinct", precinct rows and a "Totals:" row. Column positions come from the header line; each choice's
// figure is the "Choice Total" column of its group. The text file carries no party column.
function parseDetail(file) {
  const L = fs.readFileSync(file, 'utf8').split(/\r?\n/), by = new Map();
  for (let i = 0; i + 2 < L.length; i++) {
    if (!/\(Vote For \d+\)\s*$/i.test(L[i]) || !/^Precinct\b/.test(L[i + 2])) continue;
    const title = sp(L[i]), hdr = L[i + 2], starts = [0];
    for (const m of hdr.matchAll(/ {2,}(\S)/g)) starts.push(m.index + m[0].length - 1);
    const lab = starts.map((s, k) => sp(hdr.slice(s, starts[k + 1])));
    const colAt = pos => { let k = 0; while (k + 1 < starts.length && starts[k + 1] <= pos) k++; return k; };
    const names = []; for (const m of L[i + 1].matchAll(/\S+(?: \S+)*/g)) names.push({ name: m[0].trim(), col: colAt(m.index) });
    let j = i + 3; while (j < L.length && !/^Totals?:/.test(L[j])) j++;
    if (j >= L.length) continue;
    const tot = starts.map((s, k) => L[j].slice(s, starts[k + 1]).trim());
    if (!by.has(title)) by.set(title, new Map());
    const cm = by.get(title);
    for (const nm of names) {
      let k = nm.col; if (!/Choice Total/i.test(lab[k])) { let q = k; while (q < lab.length && !/Choice Total/i.test(lab[q]) && !/^Total$/i.test(lab[q])) q++; if (q < lab.length && /Choice Total/i.test(lab[q])) k = q; }
      const v = num(tot[k]); if (!(v >= 0)) throw new Error(`${file}: bad total for ${nm.name} in ${title}: ${tot[k]}`);
      cm.set(nm.name + '|', (cm.get(nm.name + '|') || 0) + v);
    }
  }
  return by;
}
// Electionware precinct recap PDF (a county with neither summary nor detail file: Jefferson, 2026 primary): per contest a title
// line, "Vote For N", a column-header block, then candidate name + six figures (TOTAL first), repeated for every precinct page.
const PYR = `
import sys, json, re, pymupdf
HDR = {'TOTAL','Absentee','(Mail)','Early','Excused','(6 Day)','Early No','Excuse (3','Day)','Provision','al','Election','Day'}
isnum = lambda s: re.fullmatch(r'[\\d,]+', s) is not None
d = pymupdf.open(sys.argv[1]); out = {}; title = None
for p in d:
    L = [x.strip() for x in p.get_text().split('\\n') if x.strip()]
    i = 0
    while i < len(L):
        if i + 1 < len(L) and re.fullmatch(r'Vote For \\d+', L[i + 1]) and not isnum(L[i]):
            title = L[i] + ' (' + L[i + 1] + ')'; i += 2
            while i < len(L) and L[i] in HDR: i += 1
            continue
        if title and i + 6 < len(L) and not isnum(L[i]) and all(isnum(x) for x in L[i + 1:i + 7]) and L[i] not in HDR:
            k = (title, L[i]); out[k] = out.get(k, 0) + int(L[i + 1].replace(',', '')); i += 7; continue
        i += 1
print(json.dumps([[k[0], k[1], v] for k, v in out.items()]))
`;
function parseRecapPdf(file) {
  const rows = JSON.parse(execFileSync('python', ['-I', '-c', PYR, file], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true })), by = new Map();
  for (const [title0, choice, v] of rows) {
    const m = /^(REP|DEM|LIB|GRN|NON)\s+(.*)\(Vote For (\d+)\)$/.exec(title0);
    const title = m ? `${sp(m[2])} - ${{ REP: 'REPUBLICAN', DEM: 'DEMOCRAT', LIB: 'LIBERTARIAN', GRN: 'GREEN', NON: 'NONPARTISAN' }[m[1]]} (Vote For ${m[3]})` : title0;
    if (!by.has(title)) by.set(title, new Map()); by.get(title).set(choice + '|', v);
  }
  return by;
}
for (const [y, E_] of ELEC) {
  const dir = path.join(EP, String(y), E_); if (!fs.existsSync(dir)) continue;
  const base = y < 2020 ? '2010-2019' : '2020-2029', isPrimary = E_ === 'Primary';
  const el = `${y} ${E_} Election`;
  // statewide names of this election
  const stateNames = new Set();
  const sdir = path.join(dir, 'STATEWIDE');
  if (fs.existsSync(sdir)) for (const f of files_in(sdir)) { const { H, rows } = ep_rows(f), ci = H.indexOf('contest name'); for (const r of rows) if (r[ci]) stateNames.add(normN(r[ci])); }
  // ---- statewide-type contests of the STATEWIDE file that the data does not carry yet ----
  if (fs.existsSync(sdir)) {
    const have = new Set(); for (const c0 of b.contests()) if (c0.el === el) have.add(kindOf(c0.office) + '|' + (kindOf(c0.office) === 'Q' ? '' : nums(c0.d) + ' ' + nums(c0.jur)) + pkey(c0.primary));
    for (const f of files_in(sdir)) {
      const { H, rows } = ep_rows(f), ci = H.indexOf('contest name'), hi = H.indexOf('choice name'), pi = H.indexOf('party name'), vi = H.indexOf('total votes');
      const fname = path.basename(f), zip = fs.existsSync(path.join(sdir, 'summary.zip')) ? 'summary.zip' : fs.readdirSync(sdir).find(x => /\.zip$/i.test(x)) || fname;
      const src = src_(y, `Statewide results, ${el} (${zip})`, `${E}/results/${base}/${y}ElectionReports/${E_}/STATEWIDE/${zip}`);
      const by = new Map(); for (const r of rows) { if (!r[ci]) continue; const k = sp(r[ci]); if (!by.has(k)) by.set(k, []); by.get(k).push({ choice: sp(r[hi]), party: sp(pi >= 0 ? r[pi] : ''), v: num(r[vi]) || 0 }); }
      let nf = 0;
      for (const [title, rs] of by) {
        const id = idStatewide(title); if (!id) { if (STATE_RX.test(stripVote(title))) throw new Error('unclassified statewide contest ' + title); continue; }
        // a partisan primary file may carry both parties' contests under one title: split by the party column
        const groups = new Map();
        for (const r of rs) { let pr = id.primary; if (isPrimary && !pr) pr = r.party ? (PNAME[r.party.toUpperCase()] || partyName(r.party)) : null; if (isPrimary && !pr) pr = 'nonpartisan'; if (!groups.has(pr)) groups.set(pr, []); groups.get(pr).push(r); }
        for (const [pr, g] of groups) {
          if (have.has(id.key + pkey(isPrimary ? pr : null))) continue;
          { const nm = new Set(g.map(r => r.choice.toUpperCase())); if (b.contests().some(c0 => c0.y === y && /Special Election/.test(c0.el || '') && kindOf(c0.office) === id.kind && nums(c0.d) + ' ' + nums(c0.jur) === nums(id.d) + ' ' + nums(id.jur) && [...nm].every(x => c0.c.some(z => z[0] === x)))) { notes.push({ y, text: `The ${el} statewide results file also lists the ${id.office.toLowerCase()} ${id.d || ''} contest that ships here as its special election` }); continue; } }
          nf++;
          const mag = (/\(Vote [Ff]or (\d+)\)/.exec(title) || [])[1];
          for (const r of g) {
            const wi = isWi(r.choice); const party = wi ? '' : (isPrimary ? (pr !== 'nonpartisan' ? pr : '') : (id.o === 'b' ? '' : r.party));
            if (id.ticket && /\s\/\s/.test(r.choice)) { const [a, c2] = r.choice.split(/\s\/\s/); b.add({ y, el, o: 'x', office: 'GOVERNOR', primary: isPrimary ? pr : null, sp: id.sp, name: a, party, votes: r.v, src }); b.add({ y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', primary: isPrimary ? pr : null, sp: id.sp, name: c2, party, votes: r.v, src }); continue; }
            b.add({ y, el, o: id.o, office: id.office, d: id.d || null, jur: id.jur || null, sp: id.sp, mag: mag ? +mag : 1, primary: isPrimary ? pr : null, name: r.choice, party, votes: r.v, writein: wi, src });
          }
        }
      }
      if (nf) console.log('filled from statewide file', el, nf);
    }
  }  let n = 0;
  for (const county of fs.readdirSync(dir).filter(d => d !== 'STATEWIDE').sort()) {
    const cdir = path.join(dir, county); if (!fs.statSync(cdir).isDirectory()) continue;
    for (const f of files_in(cdir)) {
      const { H, rows } = ep_rows(f), ci = H.indexOf('contest name'), hi = H.indexOf('choice name'), pi = H.indexOf('party name'), vi = H.indexOf('total votes');
      if (ci < 0 || hi < 0 || vi < 0) throw new Error('unknown columns in ' + f + ': ' + H.join('|'));
      const by = new Map();
      for (const r of rows) { if (!r[ci]) continue; const k = sp(r[ci]); if (!by.has(k)) by.set(k, new Map()); const cm = by.get(k), ck = sp(r[hi]) + '|' + sp(pi >= 0 ? r[pi] : ''); cm.set(ck, (cm.get(ck) || 0) + (num(r[vi]) || 0)); }
      shipLocal(f, by);
    }
    // a county with no summary file: its detail.txt
    const dtx = path.join(cdir, 'detailtxt', 'detail.txt');
    if (!files_in(cdir).length && fs.existsSync(dtx)) shipLocal(dtx, parseDetail(dtx));
    const pdfs = fs.readdirSync(cdir).filter(x => /\.pdf$/i.test(x));
    if (!files_in(cdir).length && !fs.existsSync(dtx) && pdfs.length === 1) shipLocal(path.join(cdir, pdfs[0]), parseRecapPdf(path.join(cdir, pdfs[0])));
    function shipLocal(f, by) {
      const rel = path.relative(dir, f).split(path.sep), fname = rel[rel.length - 1];
      const zipName = fname === 'detail.txt' ? 'detailtxt.zip' : fs.existsSync(path.join(cdir, 'summary.zip')) ? 'summary.zip' : fs.existsSync(path.join(cdir, county + '_' + y + (isPrimary ? 'P' : 'G') + '_summary.zip')) ? county + '_' + y + (isPrimary ? 'P' : 'G') + '_summary.zip' : fname;
      const src = src_(y, `${countyName(county)} County results, ${el} (${zipName}${zipName !== fname ? ': ' + fname : ''})`, /\.pdf$/i.test(fname) ? `${E}/results/${base}/${y}ElectionReports/${E_}Recaps/${fname}` : `${E}/results/${base}/${y}ElectionReports/${E_}/${county}/${zipName}`);
      for (const [title, cm] of by) {
        if (stateNames.has(normN(title)) || STATE_RX.test(stripVote(title))) continue;
        const cands = new Set([...cm.keys()].map(k => k.split('|')[0]).filter(c => !isWi(c)));
        const id = classifyLocal(title, county, isPrimary, cands);
        let primary = id.primary;
        if (isPrimary && !primary) { const ps = new Set([...cm.keys()].map(k => k.split('|')[1]).filter(Boolean)); primary = ps.size === 1 ? (PNAME[[...ps][0].toUpperCase()] || partyName([...ps][0])) : 'nonpartisan'; }
        for (const [ck, v] of cm) {
          const [choice, party] = ck.split('|'), wi = isWi(choice);
          b.add({ y, el, o: id.o, office: id.office, d: id.d, jur: id.jur, sp: id.sp, mag: id.mag, primary: isPrimary ? primary : null, name: choice, party: wi || id.o === 'b' ? '' : (party || (isPrimary && primary !== 'nonpartisan' ? primary : '')), votes: v, writein: wi, src });
        }
        n++;
      }
    }
  }
  console.log('local contests', el, n);
}
write(st, { authority: 'Kentucky State Board of Elections', sources, contests: b.contests(), checks, notes: notes.filter((n, i) => notes.findIndex(m => m.y === n.y && m.text === n.text) === i) });











