'use strict';
// Oregon: Secretary of State, Elections Division. "General Election Official Results" (Abstract of Votes) PDFs from the
// SoS records system (records.sos.state.or.us). The detail page's Download button is an ASP.NET postback (no data
// entered), so the file is fetched by replaying that button press once into RAW/OR/.
// Each contest: a last-names header line ("**" = elected, "Misc." = write-ins), a "County  First (Party) ..." line,
// county rows and a Total row. Candidates are summed over the county rows and checked against the abstract's own Total
// row, candidate by candidate (write-in column included).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, unzip, csv, builder, write } = require('../lib');
const st = 'OR';
const DETAIL = 'https://records.sos.state.or.us/ORSOSCMSearch/Search/SearchDetail.aspx?uri=';
const DOCS = { 2016: '6873777', 2018: '6873825', 2020: '13735450', 2022: '13735454', 2024: '13735458' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function fetchRecord(name, uri, magic = '%PDF') {
  const f = path.join(RAW, st, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const jar = path.join(RAW, st, '.cookies');
  const html = execFileSync('curl.exe', ['-s', '-f', '-L', '-A', UA, '-c', jar, DETAIL + uri], { encoding: 'utf8', windowsHide: true });
  const field = n => { const m = html.match(new RegExp(`name="${n}" id="${n}" value="([^"]*)"`)); return m ? m[1] : ''; };
  const args = ['-s', '-f', '-L', '-A', UA, '-b', jar, '-c', jar, '-o', f, DETAIL + uri];
  for (const n of ['__EVENTTARGET', '__EVENTARGUMENT', '__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) args.push('--data-urlencode', `${n}=${field(n)}`);
  args.push('--data-urlencode', 'ctl00$ContentPlaceHolder1$lnkDownload=Download', '--data-urlencode', 'ctl00$ContentPlaceHolder1$hdnIsPaging=0');
  execFileSync('curl.exe', args, { windowsHide: true });
  fs.rmSync(jar, { force: true });
  if (fs.readFileSync(f).subarray(0, magic.length).toString() !== magic) { fs.unlinkSync(f); throw new Error(`${name}: download did not return the expected file`); }
  return f;
}

const pdfx = (f, mode) => execFileSync('pdftotext', [mode, f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const PARTY = { C: 'Constitution', D: 'Democratic', I: 'Independent', L: 'Libertarian', NAV: 'Nonaffiliated', PG: 'Pacific Green', P: 'Progressive', R: 'Republican', WF: 'Working Families', WTP: 'We The People' };
const OURS = { 'Governor': 'x', 'Secretary of State': 'x', 'State Treasurer': 'x', 'Attorney General': 'x', 'Commissioner of the Bureau of Labor and Industries': 'x', 'State Senator': 'u', 'State Representative': 'l' };
const TITLE = /^(US .*|Governor|Secretary of State|State Treasurer|Attorney General|Commissioner of the Bureau of Labor and Industries|State Senator|State Representative|Judge of .*|District Attorney|County Judge|\*Indicates Passage.*)$/;
const FURN = /^(.*General Election Abstract\s+of\s+Votes|\* Indicates Passage.*|\*\* Elected.*|Key \|.*|\| \(.*|\(WF\) Working Families.*|.*\(WTP\) We The People|\(NAV\) Nonaffiliated \|.*)$/;
const ROW = /^([A-Za-z][A-Za-z .'-]*?) ([\d,]+(?: [\d,]+)*)$/;
const num = s => Number(s.replace(/,/g, ''));
const SUFFIX = /^(Jr|Jr\.|Sr|Sr\.|II|III|IV)$/;

function parse(f) {
  const L = pdfx(f, '-raw').split(/\r?\n/).map(s => s.trim()).filter(s => s && !FURN.test(s));
  const out = []; let title = null, district = null, sp = false, pre = [], phase = 'pre', cur = null;
  for (let i = 0; i < L.length; i++) {
    const s = L[i];
    if (phase !== 'pre') {
      let m = s.match(ROW);
      if (!m && /^total$/i.test(s) && /^[\d,]+( [\d,]+)*$/.test(L[i + 1] || '')) m = [null, 'Total', L[++i]];
      if (m) {
        const v = m[2].split(' ').map(num);
        if (/^total$/i.test(m[1])) { cur.total = v; if (cur.ours) out.push(cur); phase = 'pre'; pre = []; cur = null; continue; }
        if (!cur.rows.length) cur.firstRow = m[1] + ' ' + m[2];
        cur.rows.push([m[1], v]); phase = 'rows'; continue;
      }
      if (phase === 'names') { cur.first += ' ' + s; continue; }
      // a district inside one county prints its single county row and no Total row
      if (phase === 'rows' && cur.rows.length === 1) { if (cur.ours) out.push(cur); phase = 'pre'; pre = []; cur = null; i--; continue; }
      if (/^County\b/.test(s)) { phase = 'names2'; continue; } // header repeated after a page break
      if (phase === 'names2') continue;
      cur.junk.push(s); continue;
    }
    if (/^County\b/.test(s) && s !== 'County Judge') {
      const last = [];
      for (const p of pre) {
        let m;
        if (TITLE.test(p)) { title = p; district = null; sp = false; }
        else if ((m = p.match(/^(\d+)(?:st|nd|rd|th) District( \(2 year term\))?$/))) { district = m[1]; sp = !!m[2]; }
        else if (p === '(2 year term)') sp = true;
        else last.push(p);
      }
      cur = { title, ours: !!OURS[title], district, sp, last: last.join(' '), lastLines: last, first: s.replace(/^County\s*/, ''), rows: [], total: null, junk: [] };
      phase = 'names'; continue;
    }
    pre.push(s);
  }
  if (cur && cur.ours && cur.rows.length === 1) out.push(cur);
  return out;
}

// Candidate headers come from the table-mode text of the same PDF, which keeps each header piece over its own column
// (raw mode runs wrapped names together and out of order). A block = the header lines above a "County" header up to the
// first county row; each header piece is assigned to the vote column whose position is nearest.
function tableBlocks(tbl) {
  const cells = t => [...t.matchAll(/\S+(?: \S+)*/g)].map(m => ({ x: m.index, s: m[0] }));
  const isRow = t => /^[A-Za-z][A-Za-z .'-]*?\s{2,}[\d,]+(\s{2,}[\d,]+)*$/.test(t.trim());
  const blocks = []; let hdr = [], seenCounty = false;
  for (const t of tbl) {
    if (!t.trim()) continue;
    if (isRow(t)) {
      if (seenCounty) {
        const cs = cells(t).slice(1), cols = cs.map(c => ({ x: c.x, parts: [] }));
        // header lines after the last title / district / furniture line
        let start = 0; hdr.forEach((h, k) => { const w = h.trim().replace(/\s+/g, ' '); if (TITLE.test(w) || FURN.test(w) || /District|\(2 year term\)|Position \d/.test(w)) start = k + 1; });
        // pieces on or below the "County" line are first names (with party); above it, last names, except a piece that
        // carries a party marker, which is a first name that sits a line higher
        const hl = hdr.slice(start), ci = hl.findIndex(h => /^\s*County(\s|$)/.test(h));
        const hcs = hl.map((h, li) => cells(h).filter(c => c.s !== 'County').map(c => { const s = c.s.replace(/^County\s+/, ''); return { x: c.x, s, f: li >= ci || /\([A-Z]+\)/.test(s) }; }));
        // positions: a full header line (one piece per column) is the better guide than the right-aligned vote figures
        const full = hcs.find(hc => hc.length === cols.length); if (full) full.forEach((c, i) => { cols[i].x = c.x; });
        // a line with one piece per candidate (all columns but the write-in "Misc.") is also taken in order
        const nCand = hcs.some(hc => hc.some(c => c.s === 'Misc.')) ? cols.length - 1 : cols.length;
        // last-name pieces first, then first-name pieces, which never go to the write-in "Misc." column; a line with one
        // piece per target column is taken in order, partial lines go by nearest position
        let miscIdx = -1;
        for (const pass of [false, true]) {
          const targets = cols.map((_, k) => k).filter(k => !(pass && k === miscIdx));
          for (const hc of hcs) {
            const pcs = hc.filter(c => c.f === pass);
            pcs.forEach((c, i) => {
              const k = pcs.length === targets.length || (!pass && pcs.length === nCand) ? targets[i] : targets.reduce((best, k2) => Math.abs(cols[k2].x - c.x) < Math.abs(cols[best].x - c.x) ? k2 : best, targets[0]);
              cols[k].parts.push(c);
            });
          }
          if (!pass) miscIdx = cols.findIndex(col => col.parts.some(p => p.s === 'Misc.'));
        }
        blocks.push({ firstRow: cs.length ? t.trim().split(/\s{2,}/).join(' ') : '', cols });
      }
      hdr = []; seenCounty = false; continue;
    }
    if (/^\s*County(\s|$)/.test(t) && t.trim() !== 'County Judge') seenCounty = true;
    hdr.push(t);
  }
  return blocks;
}

// ---- Second figure for districts that lie inside one county -------------------------------------------------------
// The abstract prints such a district's single county row and no Total row. The SoS records system also holds the
// counties' own certified precinct reports for each general election ("Precinct Level Results by County", one ZIP per
// election; none is posted for 2024). The district's total in that county report is checked against the abstract's
// county row, candidate by candidate. Files used, by format:
//   csv   Multnomah's result export (county totals per choice; 2020 by precinct, summed)
//   ess   ES&S "Canvass Results" / "Final Report" by precinct, with a Totals row per contest
//   hart  Hart "Statement of Votes Cast by Contests", precinct rows and a Total row per contest
//   block one block per precinct ("Name votes pct" lines), summed over the precinct blocks
// The other counties' files in these ZIPs are scanned images with no text (not read), or, for Lane 2016, a sheet
// titled "Unofficial", or, for Josephine 2018, a list of county election contacts.
const PRECINCT = { 2016: '6570960', 2018: '7132820', 2020: '7879432' };
const COUNTY_FILES = {
  2016: { Multnomah: ['Multnomah.csv', 'csv'], Marion: ['Marion.pdf', 'ess'], Clackamas: ['Clackamas.pdf', 'ess'], Washington: ['Washington.pdf', 'hart'] },
  2018: { Multnomah: ['Multnomah.csv', 'csv'], Marion: ['Marion.pdf', 'ess'], Jackson: ['Jackson.pdf', 'block'], Lane: ['Lane.pdf', 'hart'] },
  2020: { Multnomah: ['Multnomah.csv', 'csv'], Marion: ['Marion.pdf', 'block'], Jackson: ['Jackson.pdf', 'block'], Washington: ['Washington.pdf', 'block'], Benton: ['Benton.pdf', 'block'], Lane: ['Lane.pdf', 'hart'] },
};
const norm = s => String(s).toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const ord = d => d + (/1[123]$/.test(d) ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[d.slice(-1)] || 'th');
// the county file's heading of a district contest, e.g. "State Representative, 19th District"
// (Marion's 2016 report spells one heading "State Represntative")
const headRe = (title, d) => new RegExp(`^\\s*${title.replace('Representative', 'Repres(?:e)?ntative')},?\\s+${ord(d)}\\s+District\\b`, 'i');
const WRITEIN = /^(write-?ins?|misc\.? write-?in|write-in totals)/i;
// x position of a candidate's column in a table-mode header: leftmost of the first- and last-name words
function colX(hdr, name) {
  const w = name.split(' '), keys = [w[w.length - 1], w[0]].filter(k => k.length > 1).map(k => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
  let x = Infinity; for (const h of hdr) for (const k of keys) { const m = h.match(k); if (m && m.index < x) x = m.index; }
  return x;
}
// returns Map(choice -> votes) for one contest, choices being our candidate names and 'Misc.'; null when not found
function countyFigure(file, kind, title, d, names) {
  const H = headRe(title, d), out = new Map();
  if (kind === 'csv') {
    const rows = csv(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    const hdr = rows[0], ci = hdr.indexOf('Contest'), ch = hdr.indexOf('Choice'), vi = hdr.indexOf('Votes');
    const mine = rows.slice(1).filter(r => H.test(r[ci] || ''));
    if (!mine.length) return null;
    // the export cuts names to 20 characters by dropping letters from the middle ("Laurie Mo.. Anderson",
    // "Bru Alexander Knight"): a cut name matches the full name it is the start and end of
    const cut = (full, c) => { c = c.replace(/\.\./g, ''); if (c.length >= full.length) return false; for (let k = 0; k <= c.length; k++) if (full.startsWith(c.slice(0, k)) && full.endsWith(c.slice(k))) return true; return false; };
    for (const r of mine) {
      const k = WRITEIN.test(r[ch]) ? 'Misc.' : names.find(n => norm(n) === norm(r[ch])) || names.find(n => r[ch].length === 20 && cut(n, r[ch])) || r[ch];
      out.set(k, (out.get(k) || 0) + num(r[vi]));
    }
    return out;
  }
  if (kind === 'block') {
    const L = pdfx(file, '-raw').split(/\r?\n/).map(s => s.trim());
    let on = false; const blocks = [];
    for (const s of L) {
      if (H.test(s)) { on = true; blocks.push(new Map()); continue; }
      if (!on) continue;
      const out = blocks[blocks.length - 1];
      if (/\(Vote for \d+\)|- Vote for |^Vote For \d+$/i.test(s) || /^(State Senator|State Representative|US |United States|Judge|County)/i.test(s) && !H.test(s)) { on = false; continue; }
      const m = s.match(/^(.*?[A-Za-z.)])(?::)?((?:\s+[\d,]+(?:\.\d+%)?)+)$/); if (!m) continue;
      const counts = m[2].trim().split(/\s+/).filter(t => !/%$/.test(t)).map(num); if (!counts.length) continue;
      let k = null;
      if (WRITEIN.test(m[1])) k = 'Misc.';
      else { const t = norm(m[1]); k = names.find(n => t === norm(n) || t.endsWith(' ' + norm(n))); }
      if (k) out.set(k, (out.get(k) || 0) + counts[counts.length - 1]);
    }
    if (!blocks.length) return null;
    // some reports end with an "All Precincts" block: the block equal to the sum of all the others is the county's
    // stated total; otherwise the precinct blocks are summed
    const keys = [...new Set(blocks.flatMap(m => [...m.keys()]))];
    const sum = new Map(keys.map(k => [k, blocks.reduce((a, m) => a + (m.get(k) || 0), 0)]));
    const all = blocks.find(m => keys.every(k => 2 * (m.get(k) || 0) === sum.get(k)));
    return all || sum;
  }
  // ess / hart: table-mode text; header lines run from the contest heading to its first precinct row
  const L = pdfx(file, '-table').split(/\r?\n/);
  const start = L.findIndex(s => H.test(s.replace(/\s+/g, ' ')));
  if (start < 0) return null;
  const isData = s => (s.match(/(^|\s)[\d,]+(?=\s|$)/g) || []).length >= 3;
  let i = start + 1; const hdr = [];
  while (i < L.length && !isData(L[i])) hdr.push(L[i++]);
  const totIdx = L.findIndex((s, k) => k > start && (kind === 'ess' ? /^\s*Totals\s{2,}\d/ : /^\s*Total\s{2,}\d/).test(s));
  if (totIdx < 0) return null;
  const cells = L[totIdx].trim().split(/\s{2,}/).slice(1);
  const cols = names.map(n => ({ k: n, x: colX(hdr, n) }));
  if (cols.some(c => c.x === Infinity)) return null;
  let vals;
  if (kind === 'hart') {
    cols.push({ k: 'Misc.', x: Math.min(...hdr.map(h => h.search(/\bWrite-in\b/i)).filter(x => x >= 0)) });
    vals = cells.filter((c, j) => /%$/.test(cells[j + 1] || '')).map(num);
  } else {
    // candidates, then the summary columns in the order the header places them
    for (const [k, re] of [['cast', /\bCast Votes\b/i], ['under', /\bUndervotes\b/i], ['over', /\bOvervotes\b/i], ['Misc.', /\bWrite-Ins\b|\bWrite-in\b/i]]) {
      const x = Math.min(...hdr.map(h => h.search(re)).filter(x => x >= 0)); cols.push({ k, x });
    }
    vals = cells.map(num);
  }
  cols.sort((a, b2) => a.x - b2.x);
  cols.forEach((c, j) => { if (c.k !== 'cast' && c.k !== 'under' && c.k !== 'over') out.set(c.k, vals[j]); });
  return out;
}

const b = builder(st), checks = [], sources = {}, dropped = {};
for (const [y, uri] of Object.entries(DOCS)) {
  const Y = +y, f = fetchRecord(`${y}-General-Election-Official-Results.pdf`, uri);
  const src = { url: DETAIL + uri, label: `Oregon SoS ${y} General Election Official Results (Abstract of Votes)` };
  sources[y] = [src];
  const blocks = tableBlocks(pdfx(f, '-table').split(/\r?\n/)); let cursor = 0;
  for (const c of parse(f)) {
    const where = `${y} ${c.title} ${c.district || ''}`;
    if (c.junk.length) throw new Error(`${where}: unparsed ${c.junk.join(' | ')}`);
    const cols = (c.total || c.rows[0][1]).length;
    // candidate headers from the table-mode block whose first county row is this contest's first county row
    const bi = blocks.findIndex((bl, k) => k >= cursor && bl.firstRow === c.firstRow && bl.cols.length === cols);
    if (bi < 0) throw new Error(`${where}: header block not found for "${c.firstRow}"`);
    cursor = bi + 1;
    const heads = blocks[bi].cols.map(col => col.parts);
    const misc = heads[cols - 1].some(p => p.s === 'Misc.'), n = cols - (misc ? 1 : 0);
    // first names + parties: the raw "County First (P) First (P) ..." line when it splits into exactly one segment per
    // candidate; otherwise the table-mode pieces of each column
    const MARK = /(.*?)\s*\(([A-Z]+)\)\s*/g;
    const segs = [...c.first.matchAll(MARK)].map(m => ({ first: m[1].trim(), party: PARTY[m[2]] || m[2] }));
    const rawOk = !c.first.replace(MARK, '').trim() && segs.length === n && segs.every(s => s.first);
    const cand = heads.slice(0, n).map((parts, i) => {
      const lastP = parts.filter(p => !p.f).map(p => p.s), firstP = parts.filter(p => p.f).map(p => p.s);
      const last = lastP.reduce((a, p) => a.endsWith('-') ? a + p : (a ? a + ' ' : '') + p, '').replace(/^\*\*/, '');
      let first, party = '';
      if (rawOk) ({ first, party } = segs[i]);
      else { const t = firstP.join(' '), m = t.match(/^(.*?)\s*\(([A-Z]+)\)\s*(.*)$/); first = m ? (m[1] + ' ' + m[3]).trim() : t; party = m ? PARTY[m[2]] || m[2] : ''; }
      if (!last || !first) throw new Error(`${where}: column ${i + 1} header "${parts.map(p => p.s).join(' / ')}" lacks a first or last name`);
      return { name: `${first} ${last}`, party };
    });
    const sums = Array.from({ length: cols }, (_, i) => c.rows.reduce((a, r) => { if (r[1].length !== cols) throw new Error(`${where}: row ${r[0]} has ${r[1].length} columns`); return a + r[1][i]; }, 0));
    const o = OURS[c.title];
    const office = c.title.toUpperCase();
    const names = Array.from({ length: cols }, (_, i) => misc && i === n ? 'Misc.' : cand[i].name.replace(/\s+/g, ' '));
    // a district inside one county: its total in that county's certified precinct report
    let fig = null, county = c.rows[0][0], cf = !c.total && (COUNTY_FILES[y] || {})[county];
    if (cf) {
      const file = unzip(fetchRecord(`${y}-General-Election-Precinct-Level-Results.zip`, PRECINCT[y], 'PK')).find(p => path.basename(p) === cf[0]);
      fig = file && countyFigure(file, cf[1], c.title, c.district, names.filter(x => x !== 'Misc.'));
      if (fig) {
        const u = DETAIL + PRECINCT[y];
        if (!sources[y].some(s => s.url === u)) sources[y].push({ url: u, label: `Oregon SoS records, ${y} General Election Precinct Level Results by County (county precinct reports)` });
      }
    }
    // no second figure (no county report posted, or the county's file is a scan not yet read): ships unchecked
    if (!c.total && !fig) (dropped[y] = dropped[y] || []).push(`${c.title} ${c.district} (${county})`);
    for (let i = 0; i < cols; i++) {
      const wi = misc && i === n, name = names[i];
      b.add({ y: Y, o, office, d: o === 'x' ? null : c.district, sp: c.sp, name, party: wi ? '' : cand[i].party, votes: sums[i], writein: wi, src });
      if (c.total) checks.push({ what: `${where} ${name}: county rows summed vs Total row`, ours: sums[i], official: c.total[i] });
      else if (fig) checks.push({ what: `${where} ${name}: abstract ${county} row vs ${county} County precinct report (${cf[0]}) total`, ours: sums[i], official: fig.has(name) ? fig.get(name) : 'missing' });
    }
  }
}

// districts inside one county with no second official figure: shipped without a check
for (const [y, list] of Object.entries(dropped)) console.log(`OR ${y}: no second official figure (unchecked): ${list.join('; ')}`);

write(st, { authority: 'Oregon Secretary of State, Elections Division', sources, contests: b.contests(), checks });
