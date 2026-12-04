'use strict';
// Shared helpers for the per-state certified-results importers in ./states/{XX}.js.
// An importer reads the state's own official/certified result files (kept outside the repo in RAW/{XX}/), sums them to
// candidate totals per contest, checks those sums against the totals the official source itself states, and writes
// ./data/{XX}.json. run.js merges every verified state file into server/congress/data/state-elections.json.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const RAW = process.env.CERT_RAW || path.join(__dirname, '../../../../votedash-certified-raw');
const DATA = path.join(__dirname, 'data');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// a file from the official source, downloaded once into RAW/{st}/{name} and read from there afterwards
function get(st, url, name, root = RAW) {
  const f = path.join(root, st, name || decodeURIComponent(new URL(url).pathname.split('/').pop()));
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  execFileSync('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '300', '-A', UA, '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', '-o', f, url], { windowsHide: true });
  return f;
}
// a file already collected by hand or in a browser (bot-walled sites): RAW/{st}/{name}
const local = (st, name) => { const f = path.join(RAW, st, name); if (!fs.existsSync(f)) throw new Error('missing raw file ' + f); return f; };

const text = f => fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
// rows of a delimited file (handles quotes); sep defaults to comma
function csv(s, sep = ',') {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
// every sheet of an xls/xlsx as arrays of cell values: { sheetName: [[...], ...] }
function xlsx(f) {
  const X = require(path.join(__dirname, '../../node_modules/xlsx'));
  const wb = X.readFile(f, { cellDates: false });
  return Object.fromEntries(wb.SheetNames.map(n => [n, X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' })]));
}
// text of a PDF with its layout kept (poppler pdftotext)
const pdf = (f, first, last) => execFileSync('pdftotext', ['-layout', ...(first ? ['-f', String(first)] : []), ...(last ? ['-l', String(last)] : []), f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
// unzip into RAW/{st}/{dir}/ once; returns the list of extracted file paths
function unzip(f, dir) {
  const d = path.join(path.dirname(f), dir || path.basename(f).replace(/\.zip$/i, ''));
  if (!fs.existsSync(d)) { fs.mkdirSync(d, { recursive: true }); execFileSync('tar.exe', ['-xf', f, '-C', d], { windowsHide: true }); }
  const out = []; const walk = p => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); e.isDirectory() ? walk(q) : out.push(q); } }; walk(d); return out;
}
const num = v => { const n = Number(String(v).replace(/[,\s]/g, '')); return Number.isFinite(n) ? n : NaN; };

// Contest builder. o: 'u' upper chamber, 'l' lower chamber, 'j' unicameral/council, 'x' statewide executive office,
// 'c' judicial, 'f' federal (U.S. President/Senate/House), 'k' county/municipal/school/district (local), 'b' ballot
// question (the choices, e.g. YES/NO, are the "candidates").
// el: the election as the state names it ("2024 General Election", "2025 Primary", "2026-03-31 Special") — primaries,
// runoffs, specials and odd-year elections all ship. status: 'official' | 'unofficial' as the state labels the file.
// jur: for local contests, the county/municipality as printed.
// add(...) may be called once per county/precinct row; votes for the same candidate in the same contest are summed.
function builder(st) {
  const m = new Map();
  return {
    add({ y, el = null, status = 'official', o, office, d = null, jur = null, sp = false, runoff = false, primary = null, mag = 1, name, party = '', votes, writein = false, src }) {
      if (!['u', 'l', 'j', 'x', 'c', 'f', 'k', 'b'].includes(o)) throw new Error('bad o ' + o);
      const v = num(votes); if (!(v >= 0)) throw new Error(`bad votes ${votes} for ${name} in ${office} ${d}`);
      const k = [y, el, o, office, d, jur, sp, runoff, primary].join('|');
      let c = m.get(k); if (!c) m.set(k, c = { y, el: el || undefined, status: status === 'unofficial' ? 'unofficial' : undefined, o, office: String(office).toUpperCase(), d: d == null ? null : String(d), jur: jur || undefined, sp: sp || undefined, runoff: runoff || undefined, primary: primary || undefined, mag, cand: new Map(), w: 0, src });
      if (writein) { c.w += v; return; }
      const key = String(name).trim().replace(/\s+/g, ' ');
      const e = c.cand.get(key) || { n: key, p: party, v: 0 }; e.v += v; if (!e.p && party) e.p = party; c.cand.set(key, e);
    },
    contests() { return [...m.values()].map(c => ({ y: c.y, el: c.el, status: c.status, o: c.o, office: c.office, d: c.d, jur: c.jur, sp: c.sp, runoff: c.runoff, primary: c.primary, mag: c.mag > 1 ? c.mag : undefined, w: c.w || undefined, c: [...c.cand.values()].sort((a, b) => b.v - a.v).map(e => [e.n.toUpperCase(), partyOf(e.p), e.v]), src: c.src })); },
  };
}
const partyOf = p => { p = String(p || '').toUpperCase().trim(); return /^(DEM|D$|DFL)|DEMOCRAT/.test(p) ? 'DEMOCRAT' : /^(REP|R$|GOP)|REPUBLICAN/.test(p) ? 'REPUBLICAN' : /^LIB|LIBERTARIAN/.test(p) ? 'LIBERTARIAN' : /^GR|GREEN/.test(p) ? 'GREEN' : /NONPARTISAN|^NP$/.test(p) ? 'NONPARTISAN' : !p ? '' : /^(IND|I$|NPA|UNA|U$|NO PARTY)/.test(p) ? 'INDEPENDENT' : 'OTHER'; };

// Write data/{st}.json. checks: [{ what, ours, official, ok }] comparing our summed totals with totals the official source
// itself states. A state counts as verified only when it has checks and every one matches exactly.
// Every contest in the official files ships. Checks never remove data: a check whose figures differ is published with the
// year as a discrepancy in the state's own files. notes: [{ y, text }] for anything else the official files show
// (two figures for one candidate, a recount printed only as a scan and read from the image, etc.).
function write(st, { authority, sources, contests, checks, notes = [] }) {
  const bad = checks.filter(c => c.ours !== c.official);
  // checks per election year (the year a check's label starts with); a check without one counts against every year
  const yearOf = c => c.y || (/^(\d{4})\b/.exec(c.what) || [])[1] || null, years = {};
  for (const y of new Set(contests.map(c => String(c.y)))) {
    const mine = checks.filter(c => { const k = yearOf(c); return !k || String(k) === y; });
    years[y] = { n: mine.length, failed: mine.filter(c => c.ours !== c.official).length };
  }
  const out = { state: st, authority, built: new Date().toISOString().slice(0, 10), verified: checks.length > 0 && !bad.length, sources, checks: { n: checks.length, failed: bad, years }, notes, contests };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, st + '.json'), JSON.stringify(out));
  console.log(st, contests.length, 'contests;', checks.length, 'checks,', bad.length, 'failed', bad.slice(0, 5).map(b => `${b.what}: ours ${b.ours} vs official ${b.official}`).join('; '));
  return out;
}

module.exports = { RAW, get, local, text, csv, xlsx, pdf, unzip, num, builder, partyOf, write };
