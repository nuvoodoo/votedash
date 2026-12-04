'use strict';
// Kentucky: State Board of Elections (elect.ky.gov). Everything the Board publishes for 2016-2026 ships:
//   - the certified statewide results PDFs of every general and primary (county rows per contest and a stated
//     "Total Votes" row): federal, statewide executive (odd years; Governor and Lieutenant Governor run as a joint
//     ticket, so LIEUTENANT GOVERNOR ships with the ticket's figures and the running mate's name), General Assembly,
//     judicial, Commonwealth's Attorney and constitutional amendments;
//   - the special-election certifications on the Board's Special Elections page and year pages;
//   - the scanned certifications (2018 general and primary, 2019 general and primary, 2022 general, several
//     specials), read page by page into RAW/KY/transcribed/*.csv (with the PDF page of every figure);
//   - 2026 general: no statewide certification posted yet, so the county precinct recaps the Board posts
//     (labeled "Official Results" by each county, run on different dates) ship as each county labels them.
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

write(st, { authority: 'Kentucky State Board of Elections', sources, contests: b.contests(), checks, notes });
