'use strict';
// New Hampshire: Secretary of State, Elections Division. The general-election results pages on sos.nh.gov link one
// spreadsheet per office and county (Governor; State Senate in groups of districts; State Representatives per county),
// with town/ward rows, a "Totals" row per district, and the recount ("Recount"/"RECOUNT") and Ballot Law Commission
// ("BLC") figures beside or below the figures they replace. Final figures = BLC decision, else recount, else the return.
// Checks: for every district block with a stated Totals row, the sum of its town rows vs that row, column by column
// (returns, recounts and BLC decisions each); Governor: towns of each county vs the county's row on the summary sheet and
// the county sheet's own Totals row.
// Districts whose block has no Totals row (mostly one-town districts) ship without a check.
// Left out: 2016 State Senate (every linked xls and pdf returns 404 on sos.nh.gov), 2016 and 2018 Strafford County House
// (same), and the 2024 "recount-results-sheet" files (audits of the Congress race, not legislative contests).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { xlsx, builder, write, num, RAW } = require('../lib');
const st = 'NH';
const SITE = 'https://www.sos.nh.gov';
const PAGES = {
  2016: '/elections/2016-election-results/2016-general-election-results',
  2018: '/elections/2018-election-results/2018-general-election-results',
  2020: '/elections/2020-election-results/2020-general-election-results',
  2022: '/elections/2022-election-results/2022-general-election-results',
  2024: '/2024-general-election-results',
  2026: '/2026-general-election-results',
};
const COUNTIES = ['BELKNAP', 'CARROLL', 'CHESHIRE', 'COOS', 'GRAFTON', 'HILLSBOROUGH', 'MERRIMACK', 'ROCKINGHAM', 'STRAFFORD', 'SULLIVAN'];

// sos.nh.gov sits behind Akamai: browser headers, and a pause between downloads
let lastFetch = 0;
function fetchNH(url, name) {
  const f = path.join(RAW, st, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const wait = lastFetch + 4000 - Date.now(); if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
  lastFetch = Date.now();
  execFileSync('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '300', '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', '-H', 'Accept-Language: en-US,en;q=0.9', '-H', 'Upgrade-Insecure-Requests: 1',
    '-H', 'Referer: https://www.sos.nh.gov/elections', '-o', f, url], { windowsHide: true });
  return f;
}

const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const isNum = v => typeof v === 'number' || /^\s*-?[\d,]+\s*$/.test(String(v));
const DASH = /^[-\s]*$/;                      // "-", "--", "- ---": no votes
const NOTE = /^\s*-?\d[\d,]*\s*\(/;           // "622 (+1 vote, -1 vote =no change)"
const TITLE = /State of New Hampshire|^Governor$|State Senate District|State Representatives?\s*-|^AUDIT$|Top of Ticket/i;
// header cell -> column definition
function colDef(c) {
  let s = sp(c); if (!s || DASH.test(s) || isNum(s)) return null;   // (a stray "16" sits in one 2020 heading row)
  let rc = false; if (/^RECOUNT\s+\S/i.test(s)) { rc = true; s = s.replace(/^RECOUNT\s+/i, ''); }
  if (/^(scat+e?r+e?r?|write-?ins?)$/i.test(s)) return { k: 'w', rc };   // Scatter, Scattter, Scattrer
  if (/^(recount|blc|blc decision)$/i.test(s)) return { k: 'mod' };
  if (/^(undervotes|overvotes|audit|sum of all votes)$/i.test(s)) return { k: 'skip' };
  let writein = false;
  if (/\(w(rite)?-in\)|\bw-in\b|\bwrite-in\b/i.test(s)) { writein = true; s = sp(s.replace(/\(w(rite)?-in\)|\bw-in\b|\bwrite-in\b/ig, '')); }
  let name = s, party = '';
  const PT = /^(r|d|l|lib|i|g|c|u|ind|und|cl|sgi)(\s*[&\/]\s*(r|d|l|i|u|g))*$/i;
  const i = s.lastIndexOf(',');
  if (i >= 0 && PT.test(sp(s.slice(i + 1)))) { name = sp(s.slice(0, i)); party = sp(s.slice(i + 1)).toLowerCase(); }
  else if (i >= 0 && !sp(s.slice(i + 1))) name = sp(s.slice(0, i));
  else { const m = s.match(/^(.*\S)\s+(r|d|l)$/); if (m) { name = m[1]; party = m[2].toLowerCase(); } }
  party = { r: 'Republican', d: 'Democratic', l: 'Libertarian', lib: 'Libertarian', g: 'Green', i: 'Independent', ind: 'Independent' }[party] || party;
  return { k: 'c', name, party, writein, rc };
}
const DIST = /^Dist\w*\s*(?:No\.?)?\s*\d+/i;
const isHeader = r => !r.some(c => TITLE.test(sp(c))) && r.slice(1).some(c => { const s = sp(c); return s && typeof c === 'string' && !isNum(s) && !DASH.test(s) && !NOTE.test(s); });

// a sheet -> blocks: { head, row, title, cols, towns: [{ label, v: [] }], totals }
function blocks(rows, tag) {
  const out = []; let cur = null, title = '', pending = null;
  rows.forEach((r, i) => {
    let c0 = sp(r[0]);
    const t = r.map(sp).find(s => /State Senate District \d+/i.test(s)); if (t) title = t;
    if (isHeader(r)) {
      const cols = r.map((c, j) => j ? colDef(c) : null);
      // a heading row can carry the town in column 1 (its figures on the row below, column 1 blank), under a district
      // line of its own ("District No. 6" / "Derry | Vargas, d | ...") or continuing the district above
      let town = null;
      if (c0 && !DIST.test(c0) && !/^\d+$|summary|county|november|^\d/i.test(c0) && !COUNTIES.includes(c0.toUpperCase()) && !/\d+\s*\(\d+\)\s*$/.test(c0)) { town = c0; c0 = pending || ''; }
      pending = null;
      // a continuation header without the write-in/undervote columns keeps those of the header above it
      // (a lone "RECOUNT" over the write-in column of the header above is the recount of the write-ins)
      if (cur && !c0) cur.cols.forEach((d, j) => {
        if (d && d.k === 'w' && cols[j] && cols[j].k === 'mod' && !cols[j - 1]) cols[j] = { k: 'w', rc: true };
        else if (d && d.k !== 'c' && d.k !== 'mod' && !cols[j]) cols[j] = { ...d, rc: false };
      });
      cur = { head: c0, row: i, title, cols, towns: [], totals: null, town }; out.push(cur); return;
    }
    if (DIST.test(c0) && !r.slice(1).some(v => sp(v))) { pending = c0; return; }
    if (!cur) return;
    if (!c0 && cur.town && !cur.towns.length) c0 = cur.town;
    // an unlabelled row counts only as the single row under its heading (the 2026 "RECOUNT" rows); others are stray figures
    const vals = r.slice(1); if (!vals.some(v => sp(v) !== '')) return;
    if (r.some(c => TITLE.test(sp(c)))) return;
    if (!c0) {
      // unlabelled rows: figures after a Totals row are stray; an unlabelled row equal to the sum of the rows above it is
      // their Totals row (2022 Rockingham District 1 prints its towns and total without labels)
      if (cur.totals) { notes.push(`${tag} row ${i + 1}: unlabelled figures ${JSON.stringify(r.filter(v => sp(v)))} after the Totals of the block at row ${cur.row + 1}; not counted`); return; }
      const nums = r.map((v, j) => j && isNum(v) ? num(v) : null);
      if (cur.towns.length > 1 && nums.some(v => v != null) && nums.every((v, j) => v == null || v === cur.towns.reduce((a, t) => a + (isNum(t.v[j]) ? num(t.v[j]) : 0), 0))) { cur.totals = r; return; }
    }
    if (/^totals?\b/i.test(c0)) { cur.totals = r; return; }
    if (/^recount$/i.test(c0)) {   // recount of a one-town district, on the row below it
      if (cur.towns.length !== 1) throw new Error(`row ${i}: Recount row under ${cur.towns.length} towns`);
      r.forEach((v, j) => { if (j && isNum(v)) cur.towns[0].v[j] = v; }); cur.towns[0].recount = true; return;
    }
    if (r.some(c => TITLE.test(sp(c)))) return;
    cur.towns.push({ label: c0, v: r.slice() });
  });
  return out;
}
// per-column town sums with modifier columns resolved; returns { sum: [], final: [col -> index of its final column] }
function resolve(b, where) {
  const n = b.cols.length, sum = new Array(n).fill(0), owner = new Array(n).fill(-1);
  for (let j = 1; j < n; j++) { const d = b.cols[j]; if (!d) continue; if (d.k === 'mod') { let o = j - 1; while (o > 0 && b.cols[o] && b.cols[o].k === 'mod') o--; if (b.cols[o] && b.cols[o].k === 'skip') { b.cols[j] = { k: 'skip' }; continue; } if (!b.cols[o] || !['c', 'w'].includes(b.cols[o].k)) throw new Error(where + ': modifier column without a candidate'); owner[j] = o; } }
  for (const t of b.towns) {
    const v = new Array(n).fill(0);
    for (let j = 1; j < n; j++) {
      const d = b.cols[j], raw = t.v[j], s = sp(raw);
      if (!d) { if (s && !DASH.test(s)) notes.push(`${where}: value ${s} in column ${j + 1} has no heading (row "${t.label}"); not counted`); continue; }
      if (d.k === 'mod') {
        const prev = v[j - 1];
        if (!s) { v[j] = prev; sum[j] += prev; continue; }
        const x = num(String(s).match(/^-?[\d,]+/)[0]);
        v[j] = prev > 2 && Math.abs(x) < prev / 2 ? prev + x : x;   // the 2018 BLC column holds changes (-1), later ones the decided figure
      } else v[j] = !s || DASH.test(s) ? 0 : num(NOTE.test(s) ? s.match(/^-?[\d,]+/)[0] : s);
      if (!(v[j] >= 0)) throw new Error(`${where}: bad value ${s} (${t.label})`);
      sum[j] += v[j];
    }
  }
  const fin = {}; for (let j = 1; j < n; j++) { const d = b.cols[j]; if (d && (d.k === 'c' || d.k === 'w')) { let k = j; while (k + 1 < n && owner[k + 1] === j) k++; fin[j] = k; } }
  return { sum, fin };
}
const label = (b, j) => { const d = b.cols[j]; if (d.k === 'mod') { let o = j - 1; while (b.cols[o].k === 'mod') o--; return label(b, o) + ' ' + sp(b.cols[j] && 'recount/BLC'); } return d.k === 'w' ? 'write-ins' : d.name; };

const b = builder(st), checks = [], sources = {}, mag2018 = {}, notes = [];
for (const [y0, page] of Object.entries(PAGES)) {
  const y = +y0;
  const html = fs.readFileSync(fetchNH(SITE + page, `${y}-page.html`), 'utf8');
  const links = [...new Set([...html.matchAll(/href="([^"]+\.xlsx?)"/g)].map(m => m[1]))]
    .map(u => u.startsWith('/') ? SITE + u : u).filter((u, i, a) => a.findIndex(x => x.split('/').pop() === u.split('/').pop()) === i).filter(u => { const n = decodeURIComponent(u.split('/').pop()); return n.includes(String(y)) && /governor|state-senate|house/i.test(n) && !/council/i.test(n); });
  sources[y] = [{ url: SITE + page, label: `${y} General Election Results (Secretary of State)` }];
  const con = new Map();   // contest key -> { k, mag, src, cand: Map(name -> { party, votes, writein }) }
  const gov = { sum: null, counties: {} };
  let missing = [];
  for (const url of links) {
    const name = decodeURIComponent(url.split('/').pop());
    let f; try { f = fetchNH(url, name); } catch (e) { missing.push(name); continue; }
    const src = { url, label: `${y} General Election - ${name.replace(/\.xlsx?$/, '')}` };
    sources[y].push(src);
    const isGov = /governor/i.test(name), isSen = /senate/i.test(name);
    const county = !isGov && !isSen ? (name.match(/house-([a-z]+)/i) || [])[1].toUpperCase() : null;
    for (const [sheet, rows] of Object.entries(xlsx(f))) {
      if (/^dist\b/i.test(sheet) || /^sheet\d*$/i.test(sheet) && !rows.length) { if (rows.length) notes.push(`${y} ${name}: worksheet "${sheet}" not used`); continue; }
      let ctx = null;
      for (const bl of blocks(rows, `${y} ${name} [${sheet}]`)) {
        const where = `${y} ${name} [${sheet}] row ${bl.row + 1}`;
        const { sum, fin } = resolve(bl, where);
        // stated totals
        if (bl.totals) bl.cols.forEach((d, j) => { if (d && d.k !== 'skip' && isNum(bl.totals[j])) checks.push({ what: `${where} ${label(bl, j)}: sum of town rows vs stated Totals`, ours: sum[j], official: num(bl.totals[j]) }); });
        if (isGov) {
          const cn = sp(bl.head).toUpperCase().replace(/\s+COUNTY$/, '');
          const entry = Object.entries(fin).map(([j, k]) => ({ d: bl.cols[j], v: sum[k], j: +j }));
          if (/^SUMMARY/.test(cn)) { gov.sum = { bl, where, src }; continue; }
          if (!COUNTIES.includes(cn)) throw new Error(where + ': governor block for ' + bl.head);
          if (gov.counties[cn]) throw new Error(where + ': second block for ' + cn);
          gov.counties[cn] = { entry, src, where };
          continue;
        }
        let key, k, mag = 1, rc = /RECOUNT/i.test(bl.head) || Object.values(bl.cols).some(d => d && d.rc);
        if (isSen) {
          const m = bl.title.match(/State Senate District (\d+)/i); if (!m) throw new Error(where + ': no senate district');
          k = { o: 'u', office: 'STATE SENATOR', d: String(+m[1]) };
        } else {
          let m = bl.head.match(/^Dist\w*\s*(?:No\.?)?\s*(\d+)\s*(?:\((\d+)\))?/i);
          if (!m && bl.head && (m = bl.head.match(/(\d+)\s*\((\d+)\)\s*$/))) notes.push(`${where}: district heading "${bl.head}" read as District ${m[1]}`);
          if (m) { const d = `${county} ${+m[1]}`; ctx = { d, mag: m[2] ? +m[2] : ctx && ctx.d === d ? ctx.mag : null }; }
          else if (bl.head && !/^\d+$/.test(bl.head)) throw new Error(where + ': unrecognised heading ' + bl.head);
          // the 2022 Merrimack file prints "District No. 30 (21) FL"; the same district (2022 plan) is "(1)" in the 2024 and 2026 files
          if (y === 2022 && ctx && ctx.d === 'MERRIMACK 30' && ctx.mag === 21) { ctx.mag = 1; notes.push(`${where}: seat count "(21)" read as 1, as printed for this district in 2024 and 2026`); }
          if (!ctx) throw new Error(where + ': block before any district');
          if (ctx.mag == null) { ctx.mag = y === 2020 ? mag2018[ctx.d] : null; if (!ctx.mag) throw new Error(where + ': no seat count'); notes.push(`${where}: seat count for ${ctx.d} not printed; ${ctx.mag} from the 2018 file (same 2012 district plan)`); }
          k = { o: 'l', office: 'STATE REPRESENTATIVE', d: ctx.d }; mag = ctx.mag;
          if (y === 2018) mag2018[ctx.d] = mag;
        }
        key = k.o + '|' + k.d;
        const c = con.get(key) || con.set(key, { k, mag, src, cand: new Map() }).get(key);
        if (bl.totals) c.checked = true; c.towns = Math.max(c.towns || 0, bl.towns.length);
        for (const [j, kk] of Object.entries(fin)) {
          const d = bl.cols[j], nm = d.k === 'w' ? '\u0000W' : d.name, v = sum[kk];
          const e = c.cand.get(nm);
          if (rc) { if (!e) throw new Error(`${where}: recount of ${nm}, not a candidate above`); e.votes = v; e.recount = true; continue; }
          if (e) { if (d.k !== 'w') throw new Error(`${where}: ${nm} listed twice in ${key}`); e.votes += v; continue; }
          c.cand.set(nm, { party: d.party || '', votes: v, writein: d.k === 'w' || d.writein });
        }
      }
    }
  }
  if (missing.length) notes.push(`${y}: not downloadable (404): ${missing.join(', ')}`);
  // Governor: town sums per county vs the summary sheet's county rows
  if (Object.keys(gov.counties).length) {
    if (!gov.sum) throw new Error(y + ': no governor summary');
    const S = gov.sum.bl, snames = Object.keys(S.cols).filter(j => S.cols[j] && ['c', 'w'].includes(S.cols[j].k)).map(Number);
    const full = d => { if (d.k === 'w') return snames.find(j => S.cols[j].k === 'w'); const hit = snames.filter(j => S.cols[j].k === 'c' && (S.cols[j].name.toUpperCase() === d.name.toUpperCase() || S.cols[j].name.toUpperCase().split(' ').includes(d.name.toUpperCase().split(' ').pop()))); if (hit.length !== 1) throw new Error(`${y} governor: ${d.name} matches ${hit.length} summary columns`); return hit[0]; };
    const rowOf = cn => S.towns.find(t => sp(t.label).toUpperCase().replace(/\s+COUNTY$/, '') === cn);
    // the figures: the summary sheet's county rows (the 2016 workbook has no Coos town sheet); each county's town rows are checked against them
    if (S.towns.length !== 10 || !COUNTIES.every(rowOf)) throw new Error(`${y} governor summary: ${S.towns.map(t => t.label).join(', ')}`);
    for (const t of S.towns) for (const j of snames) b.add({ y, o: 'x', office: 'GOVERNOR', d: null, name: S.cols[j].k === 'w' ? 'Write-ins' : S.cols[j].name, party: S.cols[j].party || '', votes: !sp(t.v[j]) || DASH.test(sp(t.v[j])) ? 0 : num(t.v[j]), writein: S.cols[j].k === 'w' || S.cols[j].writein, src: gov.sum.src });
    if (S.totals) for (const j of snames) if (isNum(S.totals[j])) checks.push({ what: `${y} Governor ${S.cols[j].k === 'w' ? 'write-ins' : S.cols[j].name}: sum of the summary sheet's county rows vs its stated Totals`, ours: S.towns.reduce((a, t) => a + (isNum(t.v[j]) ? num(t.v[j]) : 0), 0), official: num(S.totals[j]) });
    else notes.push(`${y} Governor: the summary sheet has no Totals row`);
    for (const cn of COUNTIES) {
      const g = gov.counties[cn]; if (!g) { notes.push(`${y} Governor: no town sheet for ${cn}; its summary row is checked only through the summary Totals`); continue; }
      for (const e of g.entry) checks.push({ what: `${y} Governor ${cn}: sum of towns (${e.d.k === 'w' ? 'write-ins' : e.d.name}) vs summary sheet county row`, ours: e.v, official: num(rowOf(cn).v[full(e.d)]) });
    }
  }
  // a district with no stated Totals row (mostly one-town districts) ships unchecked: the SoS publishes no other district summary
  for (const c of con.values()) for (const [nm, e] of c.cand) b.add({ y, ...c.k, mag: c.mag, name: e.writein ? 'Write-ins' : nm, party: e.party, votes: e.votes, writein: e.writein, src: c.src });
  console.error(`  ${y}: ${[...con.values()].filter(c => c.k.o === 'u').length} senate, ${[...con.values()].filter(c => c.k.o === 'l').length} house districts, governor ${Object.keys(gov.counties).length ? 'yes' : 'no'}; ${[...con.values()].filter(c => !c.checked && c.towns === 1).length} one-town districts without a Totals row, ${[...con.values()].filter(c => !c.checked && c.towns > 1).length} multi-town without`);
}
for (const n of notes) console.error('  note: ' + n);

write(st, { authority: 'New Hampshire Secretary of State, Elections Division', sources, contests: b.contests(), checks });
