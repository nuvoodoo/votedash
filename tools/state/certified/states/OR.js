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
const { RAW, get, unzip, csv, builder, write } = require('../lib');
const st = 'OR';
const DETAIL = 'https://records.sos.state.or.us/ORSOSCMSearch/Search/SearchDetail.aspx?uri=';
const DOCS = { 2016: '6873777', 2018: '6873825', 2020: '13735450', 2022: '13735454', 2024: '13735458' };
// every statewide election's abstract in the SoS records system ("... Election Official Results"). The 2026 May Primary
// record (uri 16180585) fails on the SoS server ("Cannot write to the output file ... read only"); both 2026 abstracts
// are read from their sos.oregon.gov copies below. results.oregonvotes.gov now redirects away: keep RAW/OR/results-site.
const ABSTRACTS = [
  ...Object.entries(DOCS).map(([y, uri]) => ({ y, kind: 'General', uri })),
  { y: '2016', kind: 'Primary', uri: '6873801' }, { y: '2018', kind: 'Primary', uri: '6873849' }, { y: '2020', kind: 'Primary', uri: '13735448' },
  { y: '2022', kind: 'Primary', uri: '13735452' }, { y: '2024', kind: 'Primary', uri: '13735456' },
  { y: '2018', kind: 'Special', el: 'January Special', uri: '6873542' },
  // 2026 abstracts, linked from sos.oregon.gov/elections/pages/historical-data.aspx
  ...['General', 'Primary'].map(kind => ({ y: '2026', kind, url: `https://sos.oregon.gov/elections/Documents/statistics/2026-${kind === 'General' ? 'November-General' : 'May-Primary'}-Election-Official-Results.pdf` })),
];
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
// "(WI)" marks a write-in candidate printed by name, not a party
const partyName = p => p === 'WI' ? '' : PARTY[p] || p;
const OURS = { 'Governor': 'x', 'Secretary of State': 'x', 'State Treasurer': 'x', 'Attorney General': 'x', 'Commissioner of the Bureau of Labor and Industries': 'x', 'State Senator': 'u', 'State Representative': 'l' };
const TITLE = /^(US (?:President|Vice President|Senator|Representative)|President|Governor|Secretary of State|State Treasurer|Attorney General|Commissioner of the Bureau of Labor and Industries|State Senator|State Representative|Judge of .*|District Attorney(?:, .* County)?|County Judge(?:, .* County)?|Measure \d+|State Measure No\. \d+|\*Indicates Passage.*)$/i;
// a title line, possibly carrying its district / position / county after a comma (the 2016 primary prints
// "Judge Of The Circuit Court, 4th District, Position 3", "District Attorney, Baker County")
function splitTitle(p) {
  let t = p, district = null, pos = null, jur = null, m;
  if ((m = t.match(/^(.*?), (.*) County$/))) { t = m[1]; jur = m[2]; }
  if ((m = t.match(/^(.*?), (?:(\d+)(?:st|nd|rd|th) District, )?(Position \d+)$/))) { t = m[1]; district = m[2] || null; pos = m[3]; }
  t = t.replace(/^State Measure No\. (\d+)$/i, 'Measure $1').replace(/^President$/, 'US President').replace(/^Judge of the /i, 'Judge of the ').replace(/(Supreme|Court|Appeals|Circuit|Tax|Oregon)\b/gi, w => w[0].toUpperCase() + w.slice(1).toLowerCase()).replace(/ Of The /g, ' of the ');
  return { t, district, pos, jur };
}
// office type of each title in the abstracts
const kindOf = t => OURS[t] || (/^US /.test(t) ? 'f' : /^Judge of /.test(t) ? 'c' : /^(District Attorney|County Judge)$/.test(t) ? 'k' : /^Measure \d+$/.test(t) ? 'b' : null);
const FURN = /^(.*Election Abstract\s+of\s+Votes|Amended \d\d\/\d\d\/\d\d|\* Indicates Passage.*|\*\* Elected.*|\* Nominee|WI = Write In|\*\*\* The apparent winner .*|Key \|.*|\(R\) Republican.*|\| \(.*|\(WF\) Working Families.*|.*\(WTP\) We The People|\(NAV\) Nonaffiliated \|.*)$/;
// the party heading of a partisan primary contest (it may share its line with the candidates' last names)
const PARTYLINE = /^(Democrat|Republican|Independent|Libertarian|Pacific Green|Progressive|Constitution|Working Families)(?:\s+(.*))?$/;
const ROW = /^([A-Za-z][A-Za-z .'-]*?) ([\d,]+(?: [\d,]+)*)$/;
const num = s => Number(s.replace(/,/g, ''));
const SUFFIX = /^(Jr|Jr\.|Sr|Sr\.|II|III|IV)$/;

function parse(f, primary) {
  const L = pdfx(f, '-raw').split(/\r?\n/).map(s => s.trim()).filter(s => s && !FURN.test(s));
  for (let i = L.length - 2; i >= 0; i--) if (/^\d+(st|nd|rd|th)$/.test(L[i]) && L[i + 1] === 'District') L.splice(i, 2, L[i] + ' District');
  const out = []; let title = null, district = null, pos = null, jur = null, party = null, sp = false, desc = [], pre = [], phase = 'pre', cur = null;
  for (let i = 0; i < L.length; i++) {
    const s = L[i];
    if (phase !== 'pre') {
      let m = !TITLE.test(s) && s.match(ROW); // "Measure 94" is a title, not a county row
      if (!m && /^totals?$/i.test(s) && /^[\d,]+( [\d,]+)*$/.test(L[i + 1] || '')) m = [null, 'Total', L[++i]];
      if (m) {
        const v = m[2].split(' ').map(num);
        if (/^totals?$/i.test(m[1])) { cur.total = v; if (cur.ours) out.push(cur); phase = 'pre'; pre = []; cur = null; continue; }
        if (!cur.rows.length) cur.firstRow = m[1] + ' ' + m[2];
        cur.rows.push([m[1], v]); phase = 'rows'; continue;
      }
      if (phase === 'names') { cur.first += ' ' + s; continue; }
      // a district inside one county prints its single county row and no Total row
      // (the 2026 primary also prints one two-county circuit judge contest with no Total row, followed by the next heading)
      if (phase === 'rows' && (cur.rows.length === 1 || /^\d+(st|nd|rd|th) District\b/.test(s))) { if (cur.ours) out.push(cur); phase = 'pre'; pre = []; cur = null; i--; continue; }
      if (/^County\b/.test(s)) { phase = 'names2'; continue; } // header repeated after a page break
      if (phase === 'names2') continue;
      cur.junk.push(s); continue;
    }
    if (/^County\b/.test(s) && !/^County Judge\b/.test(s)) {
      const last = [];
      for (const p of pre) {
        let m;
        if (TITLE.test(p)) { ({ t: title, district, pos, jur } = splitTitle(p)); party = null; sp = false; desc = []; }
        else if (primary && !/^Measure/.test(title || '') && (m = p.match(PARTYLINE))) { party = m[1]; if (m[2]) last.push(m[2]); }
        else if ((m = p.match(/^(\d+)(?:st|nd|rd|th) District(?:, (Position \d+))?( \(2 year term\))?$/))) { district = m[1]; pos = m[2] || null; sp = !!m[3]; }
        else if ((m = p.match(/^(Position \d+)$/))) pos = m[1];
        else if ((m = p.match(/^([A-Z][a-z]+(?: [A-Z][a-z]+)?) County$/))) jur = m[1];
        else if (p === '(2 year term)') sp = true;
        else if (/^Measure \d+/.test(title || '')) desc.push(p);
        else last.push(p);
      }
      if (!title) throw new Error(`contest without a title before "${s}"`);
      cur = { title, ours: true, district, pos, jur, party, sp, desc: desc.join(' '), last: last.join(' '), lastLines: last, first: s.replace(/^County\s*/, ''), rows: [], total: null, junk: [] };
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
function tableBlocks(tbl, primary) {
  const cells = t => [...t.matchAll(/\S+(?: \S+)*/g)].map(m => ({ x: m.index, s: m[0] }));
  const isRow = t => /^[A-Za-z][A-Za-z .'-]*?\s{2,}[\d,]+(\s{2,}[\d,]+)*$/.test(t.trim());
  const blocks = []; let hdr = [], seenCounty = false;
  for (const t of tbl) {
    if (!t.trim()) continue;
    if (isRow(t)) {
      if (seenCounty) {
        const cs = cells(t).slice(1), cols = cs.map(c => ({ x: c.x, parts: [] }));
        // header lines after the last title / district / furniture line
        let start = 0; hdr.forEach((h, k) => { const w = h.trim().replace(/\s+/g, ' '); if (TITLE.test(w) || FURN.test(w) || /District|\(2 year term\)|Position \d|^[A-Z][a-z]+(?: [A-Z][a-z]+)? County$/.test(w)) start = k + 1; });
        // pieces on or below the "County" line are first names (with party); above it, last names, except a piece that
        // carries a party marker, which is a first name that sits a line higher
        const hl = hdr.slice(start), ci = hl.findIndex(h => /^\s*County(\s|$)/.test(h));
        // a primary's party heading and a title sharing a header line are not name pieces
        const hcs = hl.map((h, li) => cells(h).filter(c => c.s !== 'County' && !TITLE.test(c.s)).map(c => { const pm = primary && c.s.match(PARTYLINE), x = pm && pm[2] ? c.x + c.s.length - pm[2].length : c.x; const s = (pm ? pm[2] || '' : c.s).replace(/^County\s+/, '').replace(/^\*{3}(Misc\.)$/, '$1'); return { x, s, f: li >= ci || /\([A-Z]+\)/.test(s) }; }).filter(c => c.s));
        // a header that names a "Misc." column the county rows print no figure for (2018 primary, Circuit 25-2)
        let miscBlank = false;
        // (only when a first-name line shows one name per figure column)
        if (hcs.some(hc => hc.length === cols.length && hc.every(c => c.f))) for (const hc of hcs) if (hc.length === cols.length + 1 && hc[hc.length - 1].s === 'Misc.') { hc.pop(); miscBlank = true; }
        // positions: a full header line (one piece per column) is the better guide than the right-aligned vote figures
        const full = hcs.find(hc => hc.length === cols.length); if (full) full.forEach((c, i) => { cols[i].x = c.x; });
        // a line with one piece per candidate (all columns but the write-in "Misc.") is also taken in order
        const nCand = hcs.some(hc => hc.some(c => c.s === 'Misc.')) ? cols.length - 1 : cols.length;
        // otherwise a first-name line with one name per candidate places the candidate columns
        if (!full) { const fl = hcs.find(hc => hc.length === nCand && nCand < cols.length && hc.every(c => c.f)); if (fl) fl.forEach((c, i) => { cols[i].x = c.x; }); }
        // last-name pieces first, then first-name pieces, which never go to the write-in "Misc." column; a line with one
        // piece per target column is taken in order, partial lines go by nearest position
        let miscIdx = -1;
        for (const pass of [false, true]) {
          const targets = cols.map((_, k) => k).filter(k => !(pass && k === miscIdx));
          for (const hc of hcs) {
            const pcs = hc.filter(c => c.f === pass);
            pcs.forEach((c, i) => {
              const k = c.s === 'Misc.' ? cols.length - 1 : pcs.length === targets.length || (!pass && pcs.length === nCand) ? targets[i] : targets.reduce((best, k2) => Math.abs(cols[k2].x - c.x) < Math.abs(cols[best].x - c.x) ? k2 : best, targets[0]);
              cols[k].parts.push(c);
            });
          }
          if (!pass) miscIdx = cols.findIndex(col => col.parts.some(p => p.s === 'Misc.'));
        }
        blocks.push({ firstRow: cs.length ? t.trim().split(/\s{2,}/).join(' ') : '', cols, miscBlank });
      }
      hdr = []; seenCounty = false; continue;
    }
    if (/^\s*County(\s|$)/.test(t) && !/^County Judge\b/.test(t.trim())) seenCounty = true;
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

const b = builder(st), checks = [], sources = {}, dropped = {}, notes = [], withMeasures = new Set();
for (const doc of ABSTRACTS) {
  const { y, kind, uri } = doc, Y = +y, isPrimary = kind === 'Primary', el = `${y} ${doc.el || kind} Election`;
  const name = `${y}-${(doc.el || kind).replace(/ /g, '-')}-Election-Official-Results.pdf`;
  const f = doc.url ? get(st, doc.url, name) : fetchRecord(name, uri);
  const src = { url: doc.url || DETAIL + uri, label: `Oregon SoS ${el} Official Results (Abstract of Votes)` };
  (sources[y] = sources[y] || []).push(src);
  const blocks = tableBlocks(pdfx(f, '-table').split(/\r?\n/), isPrimary); let cursor = 0;
  for (const c of parse(f, isPrimary)) {
    const where = `${y} ${kind === 'General' ? '' : (doc.el || kind) + ' '}${c.title} ${[c.party, c.district, c.pos, c.jur].filter(Boolean).join(' ')}`.trim();
    if (c.junk.length) throw new Error(`${where}: unparsed ${c.junk.join(' | ')}`);
    const cols = (c.total || c.rows[0][1]).length;
    // candidate headers from the table-mode block whose first county row is this contest's first county row
    const bi = blocks.findIndex((bl, k) => k >= cursor && bl.firstRow === c.firstRow && bl.cols.length === cols);
    if (bi < 0) throw new Error(`${where}: header block not found for "${c.firstRow}"`);
    cursor = bi + 1;
    const heads = blocks[bi].cols.map(col => col.parts);
    if (blocks[bi].miscBlank) notes.push({ y: Y, text: `${el}, ${c.title} ${[c.party, c.district && 'District ' + c.district, c.pos].filter(Boolean).join(', ')}: the Official Results head a "Misc." (write-in) column but print no figure in it.` });
    const misc = heads[cols - 1].some(p => p.s === 'Misc.'), n = cols - (misc ? 1 : 0);
    // first names + parties: the raw "County First (P) First (P) ..." line when it splits into exactly one segment per
    // candidate; otherwise the table-mode pieces of each column
    const MARK = /(.*?)\s*\(([A-Z]+)\)\s*/g;
    const segs = [...c.first.matchAll(MARK)].map(m => ({ first: m[1].trim(), party: partyName(m[2]) }));
    const rawOk = !c.first.replace(MARK, '').trim() && segs.length === n && segs.every(s => s.first);
    // "***" marks a contest whose apparent (write-in) winner was disqualified; the abstract's footnote says so
    if (/(^| )\*{3}Misc\./.test(c.last)) notes.push({ y: Y, text: `${el}, ${c.title}${c.district ? ' District ' + c.district : ''} (${c.party || 'nonpartisan'}): the Official Results mark the write-in column "***": The apparent winner was disqualified due to ORS 249.048. Vacancy in nomination exists.` });
    const o = kindOf(c.title);
    if (!o) throw new Error(`${where}: unknown contest title`);
    // a measure's choices are the "County *Yes No" line ("*" marks the prevailing side)
    const yn = o === 'b' && c.first.split(/\s+/).map(t => t.replace(/^\*+/, '').toUpperCase());
    if (yn && yn.length !== cols) throw new Error(`${where}: choices "${c.first}" vs ${cols} columns`);
    const cand = yn ? yn.map(name => ({ name, party: '' })) : heads.slice(0, n).map((parts, i) => {
      const lastP = parts.filter(p => !p.f).map(p => p.s), firstP = parts.filter(p => p.f).map(p => p.s);
      // a party mark can sit alone on the County line: a whole name printed on one line above it (2026), or the first
      // name pushed up a line among the last names
      const alone = firstP.join(' ').match(/^\s*\(([A-Z]+)\)\s*$/);
      if (alone && lastP.length === 1 && /\S \S/.test(lastP[0])) return { name: lastP[0].replace(/^\*+/, ''), party: partyName(alone[1]) };
      // the 2026 General abstract heads each column first name on top, last name (party) below
      if (y === '2026' && kind === 'General') {
        const tidy = v => v.replace(/\(cont\.?\)|\*+/gi, '').replace(/- /g, '-').replace(/\s+/g, ' ').trim();
        // partisan columns: the raw text runs "First Last (P)" per candidate, whole
        if (segs.length === n && segs.every(s => s.first)) return { name: tidy(segs[i].first), party: segs[i].party };
        const all = [...lastP, ...firstP].join(' '), pm = all.match(/\(([A-Z]+)\)/);
        return { name: tidy(all.replace(/\([A-Z]+\)/g, '')), party: pm ? partyName(pm[1]) : '' };
      }
      if (lastP.length >= 2 && !firstP.join(' ').replace(/\([A-Z]+\)/g, '').trim()) firstP.unshift(lastP.pop());
      const last = lastP.reduce((a, p) => a.endsWith('-') ? a + p : (a ? a + ' ' : '') + p, '').replace(/^\*+/, '');
      let first, party = '';
      // a column the abstract heads with two tied write-in names ("Dan Mason (Tie) / Janee Sollman (Tie)", 2016 primary
      // HD 30 Independent) ships under both names as printed, with a note
      if (parts.some(p => /\(Tie\)/.test(p.s))) {
        const both = parts.map(p => p.s).filter(s => s !== 'Misc.').join(' ').replace(/\s*\((?:WI)\)/g, '').replace(/\s+/g, ' ').trim();
        notes.push({ y: Y, text: `${el}, ${c.title}${c.district ? ' District ' + c.district : ''} (${c.party || 'nonpartisan'}): the Official Results print one vote column headed "${both}"; it is published under both names as printed.` });
        return { name: both.replace(/ \(Tie\) /, ' (Tie) / '), party: '' };
      }
      if (rawOk) ({ first, party } = segs[i]);
      else { const t = firstP.join(' '), m = t.match(/^(.*?)\s*\(([A-Z]+)\)\s*(.*)$/); first = m ? (m[1] + ' ' + m[3]).trim() : t; party = m ? partyName(m[2]) : ''; }
      if (!last || !first) throw new Error(`${where}: column ${i + 1} header "${parts.map(p => p.s).join(' / ')}" lacks a first or last name`);
      return { name: `${first} ${last}`, party };
    });
    // a county row printed with a blank cell whose printed cells are all 0: the blank is 0 whichever column it sits in
    for (const r of c.rows) if (r[1].length < cols && r[1].every(v => v === 0)) {
      notes.push({ y: Y, text: `${el}, ${c.title}${c.district ? ' District ' + c.district : ''}${c.party ? ' (' + c.party + ')' : ''}: the Official Results print the ${r[0]} row with ${r[1].length} figure(s) (all 0) for ${cols} columns; the blank cell is read as 0.` });
      r[1] = Array(cols).fill(0);
    }
    const sums = Array.from({ length: cols }, (_, i) => c.rows.reduce((a, r) => { if (r[1].length !== cols) throw new Error(`${where}: row ${r[0]} has ${r[1].length} columns`); return a + r[1][i]; }, 0));
    if (o === 'b') withMeasures.add(el);
    const office = o === 'b' ? 'STATE MEASURE' : c.title.toUpperCase();
    // d: the district / position / measure as printed; jur: the county of a county office
    const d = o === 'b' ? `${c.title}${c.desc ? ' - ' + c.desc : ''}` : o === 'x' ? null : o === 'c' ? ([c.district && ord(c.district) + ' District', c.pos].filter(Boolean).join(', ') || null) : o === 'k' ? null : c.district;
    const jur = o === 'k' ? c.jur || c.rows[0][0] : null;
    const names = Array.from({ length: cols }, (_, i) => misc && i === n ? 'Misc.' : cand[i].name.replace(/\s*\(cont\.?\)/i, '').replace(/\s+/g, ' '));
    // a district inside one county: its total in that county's certified precinct report
    let fig = null, county = c.rows[0][0], cf = kind === 'General' && !c.total && (o === 'u' || o === 'l') && (COUNTY_FILES[y] || {})[county];
    if (cf) {
      const file = unzip(fetchRecord(`${y}-General-Election-Precinct-Level-Results.zip`, PRECINCT[y], 'PK')).find(p => path.basename(p) === cf[0]);
      fig = file && countyFigure(file, cf[1], c.title, c.district, names.filter(x => x !== 'Misc.'));
      if (fig) {
        const u = DETAIL + PRECINCT[y];
        if (!sources[y].some(s => s.url === u)) sources[y].push({ url: u, label: `Oregon SoS records, ${y} General Election Precinct Level Results by County (county precinct reports)` });
      }
    }
    // no second figure (no county report posted, or the county's file is a scan not yet read): ships unchecked
    if (!c.total && !fig) (dropped[el] = dropped[el] || []).push(`${c.title} ${c.district} (${county})`);
    for (let i = 0; i < cols; i++) {
      const wi = misc && i === n, name = names[i];
      b.add({ y: Y, el, o, office, d, jur, sp: c.sp, primary: isPrimary && o !== 'b' ? c.party || 'nonpartisan' : null, name, party: wi ? '' : isPrimary ? c.party || '' : cand[i].party, votes: sums[i], writein: wi, src });
      if (c.total) checks.push({ what: `${where} ${name}: county rows summed vs Total row`, ours: sums[i], official: c.total[i] });
      else if (fig) checks.push({ what: `${where} ${name}: abstract ${county} row vs ${county} County precinct report (${cf[0]}) total`, ours: sums[i], official: fig.has(name) ? fig.get(name) : 'missing' });
    }
  }
}

// districts inside one county with no second official figure: shipped without a check
for (const [y, list] of Object.entries(dropped)) console.log(`OR ${y}: no second official figure (unchecked): ${list.join('; ')}`);

// ---- SoS election-night results site (results.oregonvotes.gov) ---------------------------------------------------
// The site keeps every election since 2016 under an election id ("eid"); its pages are labeled "Unofficial". It is the
// state's only publication of (1) the county, city, district and local-measure contests, (2) the special elections
// held between the statewide ones (odd years included), (3) the 2026 May Primary (its abstract fails to download, see
// ABSTRACTS) and (4) the 2026 November General, not yet certified (the site's current election, no eid).
// From each county page ("Local Contests" tab) every local contest; from the statewide pages every state contest of an
// election that has no abstract above. A contest that spans counties appears on each county's page with that county's
// figures (same race id); those are summed. Each contest's candidates are checked against the page's "total votes".
const SITE = 'https://results.oregonvotes.gov/';
const SITE_ELECTIONS = [ // eid, date, type, as the site lists them (ResultsExport.aspx?eid=N); null = current election
  [82, '2016-11-08', 'General'], [3, '2017-03-14', 'Special'], [4, '2017-05-16', 'Special'], [5, '2017-11-07', 'Special'],
  [6, '2018-01-23', 'Special'], [8, '2018-03-13', 'Special'], [9, '2018-05-15', 'Primary'], [12, '2018-11-06', 'General'],
  [17, '2019-05-21', 'Special'], [19, '2019-11-05', 'Special'], [20, '2020-03-10', 'Special'], [88, '2020-05-19', 'Primary'],
  [89, '2020-08-11', 'Special'], [90, '2020-09-15', 'Special'], [91, '2020-11-03', 'General'], [93, '2021-05-18', 'Special'],
  [94, '2021-09-21', 'Special'], [95, '2021-11-02', 'Special'], [96, '2022-05-17', 'Primary'], [97, '2022-08-23', 'Special'],
  [98, '2022-11-08', 'General'], [99, '2023-03-14', 'Special'], [100, '2023-05-16', 'Special'], [102, '2023-08-22', 'Special'],
  [103, '2023-10-03', 'Special'], [104, '2023-11-07', 'Special'], [106, '2024-05-21', 'Primary'], [107, '2024-11-05', 'General'],
  [111, '2025-11-04', 'Special'], [113, '2026-05-19', 'Primary'], [null, '2026-11-03', 'General'],
];
const SITE_COUNTIES = { '20': 'Baker', '13': 'Benton', '23': 'Clackamas', '36': 'Clatsop', '35': 'Columbia', '04': 'Coos', '12': 'Crook', '02': 'Curry', '10': 'Deschutes', '07': 'Douglas', '30': 'Gilliam', '16': 'Grant', '08': 'Harney', '25': 'Hood River', '03': 'Jackson', '15': 'Jefferson', '01': 'Josephine', '05': 'Klamath', '06': 'Lake', '09': 'Lane', '17': 'Lincoln', '14': 'Linn', '11': 'Malheur', '21': 'Marion', '32': 'Morrow', '26': 'Multnomah', '19': 'Polk', '27': 'Sherman', '29': 'Tillamook', '34': 'Umatilla', '31': 'Union', '33': 'Wallowa', '24': 'Wasco', '28': 'Washington', '18': 'Wheeler', '22': 'Yamhill' };
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// one page of the site, fetched once into RAW/OR/results-site/{date}/{name}.html; post = a postback button to press
function sitePage(date, url, name, post) {
  const f = path.join(RAW, st, 'results-site', date, name + '.html');
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const jar = f + '.cookies', part = f + '.part', body = f + '.body', args = ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-c', jar, '-o', part, url];
  if (post) {
    const html = execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-c', jar, url], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 });
    args.splice(5, 0, '-b', jar);
    // the form body goes in a file: the page's view state is longer than a Windows command line allows
    const kv = [];
    for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)) if (!/^__EVENT(TARGET|ARGUMENT)$/.test(m[1])) kv.push([m[1], m[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"')]);
    kv.push(['__EVENTTARGET', ''], ['__EVENTARGUMENT', ''], post);
    fs.writeFileSync(body, kv.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'));
    args.push('--data-binary', '@' + body);
  }
  execFileSync('curl.exe', args, { windowsHide: true });
  fs.rmSync(jar, { force: true }); fs.rmSync(body, { force: true });
  fs.renameSync(part, f); // a run stopped mid-download leaves no partial page behind
  return fs.readFileSync(f, 'utf8');
}
const unhtml = s => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
// contests on a site page: title, race id, candidates [name, party, votes], the page's "total votes"
function siteContests(html) {
  const out = [];
  for (const p of html.split('display-results-box-a"').slice(1)) {
    const tm = p.match(/^\s*>\s*<h1>([\s\S]*?)<\/h1>/); if (!tm) continue;
    const raw = tm[1].replace(/<a [^>]*class="mcr-link"[\s\S]*?<\/a>/, '');
    const ext = (raw.match(/view results at\s*<a href=["']([^"']+)["']/) || [])[1] || null;
    const title = unhtml(raw.replace(/\s*-\s*view results at[\s\S]*$/, ''));
    const raceid = (p.match(/raceid="(\d+)"/) || [])[1];
    const cands = [...p.matchAll(/display-results-box-d">\s*<h1>([\s\S]*?)<\/h1>\s*<h2[^>]*>([\s\S]*?)<\/h2>[\s\S]*?display-results-box-f">\s*<div>([^<]*)<\/div>/g)].map(m => [unhtml(m[1]), unhtml(m[2]), m[3].trim()]);
    const tot = (p.match(/id="\d+totals">([^<]*)</) || [])[1];
    out.push({ title, raceid, ext, cands, total: tot == null ? null : num(tot.trim() || '0') });
  }
  return out;
}
// a site contest title -> builder fields
function siteKind(title, county) {
  let t = title, primary = null, m;
  if ((m = t.match(/^(.*) - (Democrat|Republican|Independent|Libertarian|Pacific Green|Progressive|Constitution|Working Families|Nonaffiliated)$/i))) { t = m[1]; primary = m[2][0].toUpperCase() + m[2].slice(1).toLowerCase().replace(/ (\w)/, (_, w) => ' ' + w.toUpperCase()); }
  const mag = (m = t.match(/\(Vote For (\d+)\)/i)) ? +m[1] : 1;
  const sp = /unexpired/i.test(t);
  if (!county) {
    if ((m = t.match(/^(US (?:President|Vice President|Senator|Representative))(?:, (\d+)(?:st|nd|rd|th) District)?$/i))) return { o: 'f', office: m[1], d: m[2] || null, primary, mag, sp };
    if ((m = t.match(/^(State Senator|State Representative), (\d+)(?:st|nd|rd|th) District/i))) return { o: /senator/i.test(m[1]) ? 'u' : 'l', office: m[1], d: m[2], primary, mag, sp };
    const ok = Object.keys(OURS).find(x => x.toUpperCase() === t.toUpperCase()); if (ok) return { o: OURS[ok], office: ok, d: null, primary, mag, sp };
    if ((m = t.match(/^(Judge of the [^,]+?)(?:, (.*))?$/i))) return { o: 'c', office: m[1], d: m[2] || null, primary, mag, sp };
    if ((m = t.match(/^(Measure \d+)(?![-\d])/i))) return { o: 'b', office: 'STATE MEASURE', d: t.replace(/:\s*/, ' - '), mag, sp };
  }
  // local measures carry the county's measure number, "26-249 City of Portland: ..."
  if (/^\d{2}-\d+\b/.test(t)) return { o: 'b', office: 'LOCAL MEASURE', d: t, mag, sp };
  return { o: 'k', office: t.replace(/\s*\(Vote For \d+\)/i, ''), d: null, primary, mag, sp };
}
const siteNotes = new Set();
for (const [eid, date, type] of SITE_ELECTIONS) {
  const [yy, mm] = date.split('-'), Y = +yy;
  const el = type === 'Special' ? `${yy} ${MONTH[+mm - 1]} Special Election` : `${yy} ${type} Election`;
  const q = eid == null ? '' : `&eid=${eid}`;
  const label = `Oregon SoS election results site, ${MONTH[+mm - 1]} ${+date.slice(8)}, ${yy} ${type} Election (unofficial)`;
  const hasAbstract = ABSTRACTS.some(a => a.y === yy && (a.kind === type || (type === 'Special' && a.el === `${MONTH[+mm - 1]} Special`)));
  const races = new Map(); // race id (or title) -> { k, jur: Set, cands: Map(name -> {party, votes}), w }
  const swIds = new Set(); // race ids read from this election's statewide pages
  const elChecks = [];
  const take = (c, county, url) => {
    // a county page ("CTYALL") lists every contest on that county's ballot, the state ones included: a contest read from
    // the statewide pages is not taken again; a state contest (federal, statewide, legislative, judicial, state measure)
    // of an election with an abstract is the abstract's; other state contests (no statewide page lists them, e.g. the
    // 2026 May Primary's judges) are typed as state contests and summed over the counties
    if (county && swIds.has(c.raceid)) return;
    const ks = county && siteKind(c.title, null), state = ks && (/^[fulxc]$/.test(ks.o) || ks.office === 'STATE MEASURE');
    if (state && hasAbstract) return;
    const k = state ? ks : siteKind(c.title, county);
    if (!county) swIds.add(c.raceid);
    // a contest the abstract already carries (the county pages list the District Attorney / County Judge again)
    if (county && hasAbstract && /^(District Attorney|County Judge)$|^.* County,? (District Attorney|Judge)$/i.test(k.office) ) return;
    const where = `${yy} ${el.slice(5)} ${c.title}${county ? ' (' + county + ')' : ''}`;
    if (c.total != null) elChecks.push({ what: `${where}: candidates summed vs the page's total votes`, ours: c.cands.reduce((a, x) => a + num(x[2] || '0'), 0), official: c.total });
    const key = c.raceid || c.title;
    let r = races.get(key); if (!r) races.set(key, r = { k, jur: new Set(), cands: new Map(), w: 0, url });
    if (county) r.jur.add(county);
    // a county office on a statewide page names its county in the title ("DISTRICT ATTORNEY, CURRY COUNTY")
    else if (k.o === 'k') { const jm = c.title.match(/,\s*([^,]+?) County$/i); if (jm) r.jur.add(jm[1]); }
    if (c.ext) siteNotes.add(JSON.stringify({ y: Y, text: `${el}, ${c.title}: the SoS results site lists every candidate with 0 votes and points to ${c.ext} for the ranked-choice results.` }));
    for (const [name, party, v] of c.cands) {
      const votes = num(v || '0');
      if (/^Write-?in$/i.test(name)) { r.w += votes; continue; }
      const e = r.cands.get(name) || { party, votes: 0 }; e.votes += votes; r.cands.set(name, e);
    }
  };
  const types = !hasAbstract ? ['FED', 'SWPAR', 'SWNON', 'SENATE', 'HOUSE', 'MEASURE'] : yy === '2026' && !withMeasures.has(el) ? ['MEASURE'] : [];
  if (types.length) {
    for (const type2 of types) {
      const url = `${SITE}ResultsSW.aspx?type=${type2}&map=CTY${q}`;
      const pages = [sitePage(date, url, type2)];
      if (type2 === 'HOUSE' && /btnHouse4/.test(pages[0])) pages.push(sitePage(date, url, 'HOUSE-31-60', ['ctl00$MainContent$btnHouse4', '31 - 60']));
      for (const h of pages) {
        const cs = siteContests(h);
        // for an election with no House contests the site's House page lists House contests of many elections at once
        // (the same page whatever the eid: one title under several race ids, generals and party primaries mixed, no
        // election named); those cannot be placed in an election, so that page is not read for this one
        const ids = new Map(); for (const c of cs) (ids.get(c.title.toUpperCase()) || ids.set(c.title.toUpperCase(), new Set()).get(c.title.toUpperCase())).add(c.raceid);
        if ([...ids.values()].some(s => s.size > 1)) { console.log(`OR ${el}: ${type2} page lists ${cs.length} contests of several elections (same page for every election without ${type2} contests); not read`); continue; }
        for (const c of cs) take(c, null, url);
      }
    }
  }
  for (const [code, county] of Object.entries(SITE_COUNTIES)) {
    const url = `${SITE}ResultsSW.aspx?type=CTYALL&cty=${code}&map=CTY${q}`;
    for (const c of siteContests(sitePage(date, url, 'county-' + code))) take(c, county, url);
  }
  // the primaries' pages print "total votes 0" under every contest (no total is stated there): no check for those
  if (elChecks.some(x => x.official)) checks.push(...elChecks);
  else if (elChecks.length) console.log(`OR ${el}: the site prints "total votes 0" for all ${elChecks.length} contest boxes; no total to check against`);
  if (!races.size) continue;
  (sources[yy] = sources[yy] || []).push({ url: eid == null ? SITE : `${SITE}Default.aspx?eid=${eid}`, label });
  for (const r of races.values()) {
    const { k } = r, jur = k.o === 'k' || (k.o === 'b' && k.office === 'LOCAL MEASURE') ? [...r.jur].join(', ') : null;
    const src = { url: r.url, label };
    const base = { y: Y, el, status: 'unofficial', o: k.o, office: k.office, d: k.d, jur, sp: k.sp, mag: k.mag, primary: type === 'Primary' && k.o !== 'b' ? k.primary || 'nonpartisan' : null, src };
    if (!r.cands.size) b.add({ ...base, name: 'Write-in', votes: r.w, writein: true });
    for (const [name, e] of r.cands) b.add({ ...base, name, party: /nonpartisan/i.test(e.party) ? '' : e.party, votes: e.votes });
    if (r.w && r.cands.size) b.add({ ...base, name: 'Write-in', votes: r.w, writein: true });
  }
}
for (const n of siteNotes) notes.push(JSON.parse(n));

write(st, { authority: 'Oregon Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
