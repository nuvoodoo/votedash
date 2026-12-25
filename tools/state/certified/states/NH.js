'use strict';
// New Hampshire: Secretary of State, Elections Division. The general-election results pages on sos.nh.gov link one
// spreadsheet per office (and per county for the larger ones): President (with a write-in summary), Governor, U.S.
// Senator, Representative in Congress, Executive Council, State Senate, State Representatives, county offices and
// constitutional amendment questions, with town/ward rows, a "Totals" row per block, and the recount ("Recount"/"RECOUNT")
// and Ballot Law Commission ("BLC") figures beside or below the figures they replace. Final figures = BLC decision, else
// recount, else the return.
// Checks: for every block with a stated Totals row, the sum of its town rows vs that row, column by column (returns,
// recounts and BLC decisions each); statewide offices and questions: towns of each county vs the county's row on the
// summary sheet, and the summary's county rows vs its Totals row. Blocks without a Totals row ship without a check.
// sos.nh.gov now answers every scripted request with 403 (Akamai): this reads only the files cached in RAW/NH; the rest
// (2016 State Senate 19-24, part of 2026, every primary and special election) are listed for collection in a browser.
// The 2024 "recount-results-sheet" files are recount audit sheets, not separate contests.
const fs = require('fs');
const path = require('path');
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

// a cached file from RAW/NH, or null
const cached = name => { const f = path.join(RAW, st, name); return fs.existsSync(f) && fs.statSync(f).size ? f : null; };

const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const isNum = v => typeof v === 'number' || /^\s*-?[\d,]+\s*$/.test(String(v));
const DASH = /^[-\s]*$/;                      // "-", "--", "- ---": no votes
const NOTE = /^\s*-?\d[\d,]*\s*\(/;           // "622 (+1 vote, -1 vote =no change)"
const TITLE = /State of New Hampshire|^Governor$|State Senate Dist(?:rict|\.)|State Representatives?\s*-|^AUDIT$|Top of Ticket|^United States Senator$|^President and Vice-President|Executive Council\s*-|^Congressional District|County Offices/i;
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
  const PT = /^(r|d|l|lib|i|g|c|u|ind|und|cl|sgi|a\.d\.)(\s*[&\/]\s*(r|d|l|i|u|g))*$/i;
  const i = s.lastIndexOf(',');
  if (i >= 0 && PT.test(sp(s.slice(i + 1)))) { name = sp(s.slice(0, i)); party = sp(s.slice(i + 1)).toLowerCase(); }
  else if (i >= 0 && !sp(s.slice(i + 1))) name = sp(s.slice(0, i));
  else { const m = s.match(/^(.*\S)\s+(r|d|l|lib)$/); if (m) { name = m[1]; party = m[2].toLowerCase(); } }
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
    const t = r.map(sp).find(s => /State Senate Dist(?:rict|\.)\s*\d+|Executive Council\s*-\s*District/i.test(s)); if (t) title = t;
    if (isHeader(r)) {
      const cols = r.map((c, j) => j ? colDef(c) : null);
      // 2016 Strafford District 18: "Sprague, d | (blank) | Berube, d | Recount | Sherman, d | Recount": the blank heading
      // between two candidates, in a row whose other candidates each have a Recount column beside them, is Sprague's recount
      if (cols.some(d => d && d.k === 'mod')) cols.forEach((d, j) => { if (!d && cols[j - 1] && cols[j - 1].k === 'c' && cols[j + 1] && cols[j + 1].k === 'c' && cols[j + 2] && cols[j + 2].k === 'mod' && rows.slice(i + 1, i + 4).some(t => isNum(t[j]))) { cols[j] = { k: 'mod' }; notes.push({ y: tag.slice(0, 4), text: `${tag} row ${i + 1}: the column after ${cols[j - 1].name} has no heading; read as ${cols[j - 1].name}'s recount, the heading printed beside each other candidate in the row` }); } });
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
      if (!d) { if (s && !DASH.test(s) && !/^no election$/i.test(s) && num(s) !== 0) notes.push(`${where}: value ${s} in column ${j + 1} has no heading (row "${t.label}"); not counted`); continue; }
      if (d.k === 'mod') {
        const prev = v[j - 1];
        if (!s) { v[j] = prev; sum[j] += prev; continue; }
        const x = num(String(s).match(/^-?[\d,]+/)[0]);
        v[j] = prev > 2 && Math.abs(x) < prev / 2 ? prev + x : x;   // the 2018 BLC column holds changes (-1), later ones the decided figure
      } else v[j] = !s || DASH.test(s) || /^no election$/i.test(s) ? 0 : num(NOTE.test(s) ? s.match(/^-?[\d,]+/)[0] : s);
      if (!(v[j] >= 0)) throw new Error(`${where}: bad value ${s} (${t.label})`);
      sum[j] += v[j];
    }
  }
  const fin = {}; for (let j = 1; j < n; j++) { const d = b.cols[j]; if (d && (d.k === 'c' || d.k === 'w')) { let k = j; while (k + 1 < n && owner[k + 1] === j) k++; fin[j] = k; } }
  return { sum, fin };
}
const label = (b, j) => { const d = b.cols[j]; if (d.k === 'mod') { let o = j - 1; while (b.cols[o].k === 'mod') o--; return label(b, o) + ' ' + sp(b.cols[j] && 'recount/BLC'); } return d.k === 'w' ? 'write-ins' : d.name; };

const b = builder(st), checks = [], sources = {}, mag2018 = {}, notes = [], need = {};
const EL = y => `${y} General Election`;
// a results page that says its tallies are "subject to change if clerks submit amendments" is not final; the SOS page
// carries no such wording for a finished year
const STATUS = y => /subject to change if clerks/i.test(fs.readFileSync(cached(`${y}-page.html`), 'utf8')) ? 'unofficial' : 'official';
const add = (y, o) => b.add({ y, el: EL(y), status: STATUS(y), ...o });
const cell = v => { const s = sp(v); return !s || DASH.test(s) ? 0 : num(NOTE.test(s) ? s.match(/^-?[\d,]+/)[0] : s); };
const KIND = n => /ballots-cast|names?-on-checklist/i.test(n) ? null : /recount-results-sheet/i.test(n) ? 'audit' : /presidential-write-ins/i.test(n) ? 'pwi'
  : /president/i.test(n) ? 'pres' : /governor/i.test(n) ? 'gov' : /us-senator/i.test(n) ? 'uss' : /congressional/i.test(n) ? 'cd' : /executive-council/i.test(n) ? 'ec'
  : /state-senate/i.test(n) ? 'sen' : /house/i.test(n) ? 'house' : /concon|constitutional/i.test(n) ? 'q' : /county/i.test(n) ? 'county' : 'unknown';
const STATEWIDE = { gov: { o: 'x', office: 'GOVERNOR', lbl: 'Governor' }, uss: { o: 'f', office: 'UNITED STATES SENATOR', lbl: 'U.S. Senator' }, pres: { o: 'f', office: 'PRESIDENT AND VICE-PRESIDENT OF THE UNITED STATES', lbl: 'President' } };
// a county name as printed ("Cheshire*": corrected by the clerk; "Merrimack  County")
const countyOf = s => { const u = sp(s).toUpperCase().replace(/\s*\*+$/, '').replace(/\s+COUNTY$/, ''); return COUNTIES.includes(u) ? u : null; };
const jurOf = c => c[0] + c.slice(1).toLowerCase() + ' County';
const totalsChecks = (bl, where, sum) => { if (bl.totals) bl.cols.forEach((d, j) => { if (d && d.k !== 'skip' && isNum(bl.totals[j])) checks.push({ what: `${where} ${label(bl, j)}: sum of town rows vs stated Totals`, ours: sum[j], official: num(bl.totals[j]) }); }); };

// Governor, U.S. Senator, President: the figures are the summary sheet's county rows; each county sheet's town rows are
// checked against its county row, and the summary's county rows against the summary's Totals row
function statewide(y, kind, files) {
  const { o, office, lbl } = STATEWIDE[kind], g = { sum: null, counties: {} };
  for (const { f, src, name } of files) for (const [sheet, rows] of Object.entries(xlsx(f))) for (const bl of blocks(rows, `${y} ${name} [${sheet}]`)) {
    if (!bl.towns.length && !bl.totals) continue;
    const where = `${y} ${name} [${sheet}] row ${bl.row + 1}`;
    const { sum, fin } = resolve(bl, where);
    totalsChecks(bl, where, sum);
    if (/^SUMMARY/i.test(sp(bl.head))) { if (g.sum) throw new Error(where + ': second summary'); g.sum = { bl, where, src }; continue; }
    const cn = countyOf(bl.head);
    if (!cn) throw new Error(where + `: ${lbl} block for ` + bl.head);
    if (g.counties[cn]) throw new Error(where + ': second block for ' + cn);
    g.counties[cn] = { entry: Object.entries(fin).map(([j, k]) => ({ d: bl.cols[j], v: sum[k] })), src, where };
  }
  if (!g.sum) throw new Error(`${y} ${lbl}: no summary`);
  const S = g.sum.bl, snames = Object.keys(S.cols).filter(j => S.cols[j] && ['c', 'w'].includes(S.cols[j].k)).map(Number);
  const full = d => { if (d.k === 'w') return snames.find(j => S.cols[j].k === 'w'); const hit = snames.filter(j => S.cols[j].k === 'c' && (S.cols[j].name.toUpperCase() === d.name.toUpperCase() || S.cols[j].name.toUpperCase().split(' ').includes(d.name.toUpperCase().split(' ').pop()))); if (hit.length !== 1) throw new Error(`${y} ${lbl}: ${d.name} matches ${hit.length} summary columns`); return hit[0]; };
  const rowOf = cn => S.towns.find(t => countyOf(t.label) === cn);
  if (S.towns.length !== 10 || !COUNTIES.every(rowOf)) throw new Error(`${y} ${lbl} summary: ${S.towns.map(t => t.label).join(', ')}`);
  for (const t of S.towns) for (const j of snames) add(y, { o, office, d: null, name: S.cols[j].k === 'w' ? 'Write-ins' : S.cols[j].name, party: S.cols[j].party || '', votes: cell(t.v[j]), writein: S.cols[j].k === 'w', src: g.sum.src });
  if (S.totals) for (const j of snames) { if (isNum(S.totals[j])) checks.push({ what: `${y} ${lbl} ${S.cols[j].k === 'w' ? 'write-ins' : S.cols[j].name}: sum of the summary sheet's county rows vs its stated Totals`, ours: S.towns.reduce((a, t) => a + cell(t.v[j]), 0), official: num(S.totals[j]) }); }
  else notes.push(`${y} ${lbl}: the summary sheet has no Totals row`);
  for (const cn of COUNTIES) {
    const c = g.counties[cn]; if (!c) { notes.push(`${y} ${lbl}: no town sheet for ${cn}`); continue; }
    for (const e of c.entry) checks.push({ what: `${y} ${lbl} ${cn}: sum of towns (${e.d.k === 'w' ? 'write-ins' : e.d.name}) vs summary sheet county row`, ours: e.v, official: cell(rowOf(cn).v[full(e.d)]) });
  }
}

// write-in votes for President by county (each named write-in candidate as printed; "Scatter" = other write-ins)
function presWriteIns(y, f, src, name) {
  const sheets = xlsx(f), sh = sheets.SUMMARY ? 'SUMMARY' : Object.keys(sheets).find(n => /summary/i.test(n));
  const rows = sheets[sh];
  for (const bl of blocks(rows, `${y} ${name} [${sh}]`)) {
    if (!bl.towns.length) continue;
    const where = `${y} ${name} [${sh}] row ${bl.row + 1}`;
    const { sum } = resolve(bl, where);
    totalsChecks(bl, where, sum);
    for (const t of bl.towns) { if (!countyOf(t.label)) throw new Error(where + ': not a county row ' + t.label); bl.cols.forEach((d, j) => { if (d && (d.k === 'c' || d.k === 'w')) add(y, { o: 'f', office: STATEWIDE.pres.office, name: d.k === 'w' ? 'Write-ins' : d.name, votes: cell(t.v[j]), writein: d.k === 'w', src }); }); }
  }
  // "The following candidates who filed papers indicating that they are running write-in campaigns ... received 0 votes:"
  const i = rows.findIndex(r => /received 0 votes/i.test(sp(r[0])));
  if (i >= 0) for (const r of rows.slice(i + 1)) for (const n of sp(r[0]).split(',').map(sp).filter(Boolean)) add(y, { o: 'f', office: STATEWIDE.pres.office, name: n, votes: 0, src });
}

// Representative in Congress (one sheet per district) and Executive Council (one sheet or file per district)
function flat(y, kind, f, src, name) {
  for (const [sheet, rows] of Object.entries(xlsx(f))) for (const bl of blocks(rows, `${y} ${name} [${sheet}]`)) {
    if (!bl.towns.length && !bl.totals) continue;
    const where = `${y} ${name} [${sheet}] row ${bl.row + 1}`;
    if (/RECOUNT/i.test(bl.head) || bl.cols.some(d => d && d.rc)) throw new Error(where + ': recount block');
    const { sum, fin } = resolve(bl, where);
    totalsChecks(bl, where, sum);
    const d = kind === 'cd' ? (name.match(/congressional-district-(\d)/) || [])[1] : (bl.title.match(/District\s*(?:No\.?)?\s*(\d+)/i) || [])[1];
    if (!d) throw new Error(where + ': no district');
    for (const [j, kk] of Object.entries(fin)) { const c = bl.cols[j]; add(y, { o: kind === 'cd' ? 'f' : 'x', office: kind === 'cd' ? 'REPRESENTATIVE IN CONGRESS' : 'EXECUTIVE COUNCILOR', d: String(+d), name: c.k === 'w' ? 'Write-ins' : c.name, party: c.party || '', votes: sum[kk], writein: c.k === 'w', src }); }
  }
}

// County offices: a heading row of offices (and for commissioners a row of districts) over a row of candidates, town rows,
// a TOTALS row; several offices side by side, several such blocks per sheet
const OFFICE_WORD = /sheriff|attorney|treasurer|deeds|probate|commission/i;
function countyOffices(y, f, src, name) {
  const cty = COUNTIES.find(c => name.toUpperCase().replace(/SULLIVANL/, 'SULLIVAN').includes(c)); if (!cty) throw new Error(name + ': no county');
  const jur = jurOf(cty);
  for (const [sheet, rows] of Object.entries(xlsx(f))) {
    let labels = [], lone = null, cur = null; const out = [];
    rows.forEach((r, i) => {
      const c = r.map(sp), c0 = c[0];
      if (c.some(s => /State of New Hampshire|County Offices/i.test(s))) return;
      const text = c.map((s, j) => ({ s, j })).filter(x => x.j && x.s && !isNum(x.s) && !DASH.test(x.s) && !NOTE.test(x.s) && !/^no election$/i.test(x.s));
      // headings have no town in column A (blank, the election date, or an office name); a town row may say "NO ELECTION"
      const headish = !c0 || isNum(c0) || /^(november|\w+ \d+, ?\d{4}$)/i.test(c0) || OFFICE_WORD.test(c0);
      const candRow = headish && text.some(x => /,\s*[a-z&\/.]+$/i.test(x.s) || /^(scat+e?r+e?r?|write-?ins?)$/i.test(x.s));
      if (headish && text.length && !candRow) { labels.push(c); cur = null; return; }
      if (!text.length && c0 && !c.slice(1).some(Boolean) && OFFICE_WORD.test(c0) && !/^\d/.test(c0)) { lone = c0; cur = null; return; }
      if (candRow) {
        // over each column: the nearest heading cell at or left of it in each heading row; office and district headings can
        // share a row ("Reg. of Probate" | "Dist. 1" | "District 2"); a district left of the office heading belongs to another office
        const over = j => { let off = null, dist = null; for (const l of labels) for (let k = j; k >= 1; k--) if (l[k]) { const x = { s: l[k], k }; if (/^dist/i.test(l[k])) { if (!dist || k > dist.k) dist = x; } else if (!off || k > off.k) off = x; break; } return { office: off && off.s, dist: dist && (!off || dist.k >= off.k) ? dist.s : null }; };
        const cols = r.map((v, j) => {
          if (!j || !c[j] || /^no election$|^dist/i.test(c[j])) return null;   // 2016 Rockingham prints "District 3" in the candidate row
          const d = colDef(v); if (!d) return null;
          const o = over(j); let office = o.office || lone, dist = o.dist;
          // district headings are the commissioner districts (the sheets that name the office print "County Commissioner(s)"
          // over them; 2016 Coos prints the districts alone, right of "Register of Probate")
          if (dist && !/commission/i.test(office || '')) office = 'County Commissioner';
          const m = office && office.match(/^(.*?)\s*\bDist\w*\.?\s*(?:No\.?)?\s*(\d+)\s*$/i); if (m) { office = m[1]; dist = m[2]; }
          if (dist) { const n = dist.match(/(\d+)/); dist = n ? String(+n[1]) : dist; }
          if (!office) throw new Error(`${y} ${name} [${sheet}] row ${i + 1}: no office over column ${j + 1}`);
          return { ...d, office: sp(office), dist };
        });
        cur = { row: i, head: '', cols, towns: [], totals: null }; out.push(cur); labels = [];
        return;
      }
      if (!cur || !c.slice(1).some(Boolean)) return;
      if (/^totals?\b/i.test(c0)) { cur.totals = r; return; }
      if (!c0 || /^\*/.test(c0)) { notes.push(`${y} ${name} [${sheet}] row ${i + 1}: unlabelled figures not counted`); return; }
      if (cur.totals) { notes.push(`${y} ${name} [${sheet}] row ${i + 1}: figures after the Totals row not counted`); return; }
      cur.towns.push({ label: c0, v: r.slice() });
    });
    for (const bl of out) {
      const where = `${y} ${name} [${sheet}] row ${bl.row + 1}`;
      const { sum, fin } = resolve(bl, where);
      if (bl.totals) bl.cols.forEach((d, j) => { if (d && d.k !== 'skip' && d.k !== 'mod' && isNum(bl.totals[j])) checks.push({ what: `${where} ${d.office}${d.dist ? ' District ' + d.dist : ''} ${d.k === 'w' ? 'write-ins' : d.name}: sum of town rows vs stated Totals`, ours: sum[j], official: num(bl.totals[j]) }); });
      for (const [j, kk] of Object.entries(fin)) { const d = bl.cols[j]; add(y, { o: 'k', office: d.office, jur, d: d.dist, name: d.k === 'w' ? 'Write-ins' : d.name, party: d.party || '', votes: sum[kk], writein: d.k === 'w', src }); }
    }
  }
}

// Constitutional amendment questions: Yes / No (Under / Over are blank and over-votes, not choices) by county on a summary
// sheet, by town on county sheets (two counties side by side on some sheets)
function questions(y, files) {
  const segsAll = [];
  for (const { f, src, name } of files) for (const [sheet, rows] of Object.entries(xlsx(f))) {
    let segs = null;
    rows.forEach((r, i) => {
      const c = r.map(sp);
      const ch = c.map((s, j) => j && /^(yes|no|under|over)$/i.test(s) ? j : -1).filter(j => j > 0);
      if (ch.length >= 2) {
        let qr = null; for (let k = i - 1; k >= Math.max(0, i - 3); k--) if (rows[k].some(v => /Question No/i.test(sp(v)))) { qr = rows[k].map(sp); break; }
        if (!qr) throw new Error(`${y} ${name} [${sheet}] row ${i + 1}: no question row`);
        const runs = []; for (const j of ch) { const last = runs[runs.length - 1]; if (last && j === last[last.length - 1] + 1) last.push(j); else runs.push([j]); }
        segs = runs.map(run => {
          const L = run[0] - 1;
          let county = null;
          for (let k = Math.max(0, i - 3); k <= i && !county; k++) { for (const jj of [L, ...Array.from({ length: run[0] }, (_, x) => x)]) { const cc = countyOf(rows[k][jj]); if (cc) { county = cc; break; } } }
          const cols = run.map(j => { let q = null; for (let k = j; k >= L && !q; k--) if (/Question No/i.test(qr[k] || '')) q = qr[k]; if (!q) throw new Error(`${y} ${name} [${sheet}] row ${i + 1}: no question over column ${j + 1}`); return { j, q: q.replace(/\s+/g, ' '), choice: c[j].toUpperCase() }; });
          const s = { name, sheet, src, row: i, L, county, cols, rows: [], totals: null }; segsAll.push(s); return s;
        });
        return;
      }
      if (!segs) return;
      for (const s of segs) {
        const lab = c[s.L]; if (!lab || s.totals) continue;
        const vs = s.cols.map(x => r[x.j]); if (!vs.some(v => sp(v))) continue;
        if (vs.some(v => sp(v) && !isNum(v) && !DASH.test(sp(v)))) continue;   // a heading line
        if (/^totals?$/i.test(lab)) s.totals = r; else s.rows.push({ label: lab, v: r });
      }
    });
  }
  const isSum = s => s.rows.filter(r => countyOf(r.label)).length >= 8;
  const sums = segsAll.filter(isSum), cos = segsAll.filter(s => !isSum(s));
  const Q = 'CONSTITUTIONAL AMENDMENT QUESTION';
  const tot = (s, x) => s.rows.reduce((a, r) => a + cell(r.v[x.j]), 0);
  for (const s of segsAll) if (s.totals) for (const x of s.cols) if (isNum(s.totals[x.j])) checks.push({ what: `${y} ${s.name} [${s.sheet}] ${s.county || 'summary'} ${x.q} ${x.choice}: sum of rows vs stated Totals`, ours: tot(s, x), official: num(s.totals[x.j]) });
  if (sums.length > 1) throw new Error(y + ': two question summaries');
  const S = sums[0];
  if (S) for (const r of S.rows) for (const x of S.cols) { if (!countyOf(r.label)) throw new Error(`${y} questions summary row ${r.label}`); if (/^(YES|NO)$/.test(x.choice)) add(y, { o: 'b', office: Q, d: x.q, name: x.choice, votes: cell(r.v[x.j]), src: S.src }); }
  for (const s of cos) {
    if (!s.county) throw new Error(`${y} ${s.name} [${s.sheet}] row ${s.row + 1}: no county`);
    // a question the summary file carries is checked against its county row; one it does not carry ships by county
    for (const x of s.cols) {
      const sx = S && S.cols.find(z => z.q === x.q && z.choice === x.choice);
      if (sx) { const row = S.rows.find(r => countyOf(r.label) === s.county); checks.push({ what: `${y} ${s.name} [${s.sheet}] ${s.county} ${x.q} ${x.choice}: sum of towns vs summary county row`, ours: tot(s, x), official: cell(row.v[sx.j]) }); }
      else if (/^(YES|NO)$/.test(x.choice)) for (const r of s.rows) add(y, { o: 'b', office: Q, jur: jurOf(s.county), d: x.q, name: x.choice, votes: cell(r.v[x.j]), src: s.src });
    }
  }
  if (!S && cos.length) notes.push(`${y} questions: no statewide summary cached; shipped by county for ${[...new Set(cos.map(s => s.county))].join(', ')}`);
}

for (const [y0, page] of Object.entries(PAGES)) {
  const y = +y0;
  const html = fs.readFileSync(cached(`${y}-page.html`), 'utf8');
  const links = [...new Set([...html.matchAll(/href="([^"]+\.xlsx?)"/g)].map(m => m[1]))]
    .map(u => u.startsWith('/') ? SITE + u : u).filter((u, i, a) => a.findIndex(x => x.split('/').pop() === u.split('/').pop()) === i);
  sources[y] = [{ url: SITE + page, label: `${y} General Election Results (Secretary of State)` }];
  const con = new Map();   // contest key -> { k, mag, src, cand: Map(name -> { party, votes, writein }) }
  const byKind = {};
  for (const url of links) {
    const name = decodeURIComponent(url.split('/').pop()), kind = KIND(name);
    if (!kind) continue;
    if (kind === 'unknown') throw new Error(`${y}: unclassified file ${name}`);
    const f = cached(name);
    if (!f) { (need[y] = need[y] || []).push({ name, url }); continue; }
    const src = { url, label: `${y} General Election - ${name.replace(/\.xlsx?$/, '')}` };
    if (kind === 'audit') { notes.push(`${y} ${name}: recount audit sheet, not a separate contest`); continue; }
    sources[y].push(src);
    (byKind[kind] = byKind[kind] || []).push({ f, src, name });
  }
  for (const kind of ['gov', 'uss', 'pres']) if (byKind[kind]) statewide(y, kind, byKind[kind]);
  for (const { f, src, name } of byKind.pwi || []) presWriteIns(y, f, src, name);
  for (const kind of ['cd', 'ec']) for (const { f, src, name } of byKind[kind] || []) flat(y, kind, f, src, name);
  for (const { f, src, name } of byKind.county || []) countyOffices(y, f, src, name);
  if (byKind.q) questions(y, byKind.q);
  for (const { f, src, name } of [...(byKind.sen || []), ...(byKind.house || [])]) {
    const isSen = /senate/i.test(name);
    const county = !isSen ? (name.match(/house-([a-z]+)/i) || [])[1].toUpperCase() : null;
    for (const [sheet, rows] of Object.entries(xlsx(f))) {
      if (/^dist\b/i.test(sheet) || /^sheet\d*$/i.test(sheet) && !rows.length) {
        // a working copy of one district beside the county sheet (2018 Rockingham District 2, kept in the 2020 file too)
        if (rows.length) notes.push(`${y} ${name}: worksheet "${sheet}" (${sp(rows[0][0])}: ${rows[0].slice(1).map(sp).filter(Boolean).join(', ')}) not used; its Totals rows read ${rows.filter(r => /^totals?$/i.test(sp(r[0]))).map(r => r.slice(1).map(sp).filter(Boolean).join(' / ')).join(' and ')}; the figures used are the county sheet's`);
        continue;
      }
      let ctx = null;
      for (const bl of blocks(rows, `${y} ${name} [${sheet}]`)) {
        if (!bl.towns.length && !bl.totals) continue;   // a title line read as a heading
        const where = `${y} ${name} [${sheet}] row ${bl.row + 1}`;
        const { sum, fin } = resolve(bl, where);
        totalsChecks(bl, where, sum);
        let key, k, mag = 1, rc = /RECOUNT/i.test(bl.head) || Object.values(bl.cols).some(d => d && d.rc);
        if (isSen) {
          const m = bl.title.match(/State Senate Dist(?:rict|\.)\s*(\d+)/i); if (!m) throw new Error(where + ': no senate district');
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
  // a district with no stated Totals row (mostly one-town districts) ships unchecked: the SoS publishes no other district summary
  for (const c of con.values()) for (const [nm, e] of c.cand) add(y, { ...c.k, mag: c.mag, name: e.writein ? 'Write-ins' : nm, party: e.party, votes: e.votes, writein: e.writein, src: c.src });
  console.error(`  ${y}: ${Object.entries(byKind).map(([k, v]) => k + ' ' + v.length).join(', ')} files; ${[...con.values()].filter(c => c.k.o === 'u').length} senate, ${[...con.values()].filter(c => c.k.o === 'l').length} house districts; not cached: ${(need[y] || []).map(x => x.name).join(', ') || 'none'}`);
}
for (const n of notes) console.error('  note: ' + (n.text || n));
// published: every figure not counted or read a particular way; not the bookkeeping lines
const pub = notes.map(n => typeof n === 'string' ? { y: +n.slice(0, 4), text: n } : { y: +n.y, text: n.text })
  .filter(n => !/recount audit sheet|no town sheet/.test(n.text));

const contests = b.contests();
const t = {}; for (const c of contests) { const k = c.y + ' ' + c.o; t[k] = (t[k] || 0) + 1; } console.error(t);
write(st, { authority: 'New Hampshire Secretary of State, Elections Division', sources, contests, checks, notes: pub });
if (process.env.NH_NEED) fs.writeFileSync(process.env.NH_NEED, JSON.stringify(need, null, 1));
