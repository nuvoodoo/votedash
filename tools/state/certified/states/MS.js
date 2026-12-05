'use strict';
// Mississippi: Secretary of State, Elections Division. Every results file is a PDF printed by the SOS "Statewide
// Election Management System" (SEMS) or a party spreadsheet; a few years also have a recap CSV.
//  - SEMS "Official Recapitulation" PDFs: county columns x candidate rows, contest headings in bold, a TOTAL column on
//    the last page of each block. Read with MS-grid.py (PyMuPDF word positions). Every row ships; the printed TOTAL is
//    the check for our county sum.
//  - Recap CSVs (2019, 2020, 2024 generals) print each candidate's "State Total": checked against the PDF.
//  - Party spreadsheets (2019 primaries) printed down-then-across: read with MS-grid.py in 'xls' mode.
//  - Scanned certifications: transcribed into RAW/MS/transcribed/*.csv (page numbers kept) and read from there.
// Files are kept in RAW/MS under the paths the SOS publishes them at (www.sos.ms.gov/elections/electionresults/...).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, local, text, csv, num, builder, write } = require('../lib');

const st = 'MS';
const ER = 'https://www.sos.ms.gov/elections/electionresults/';
const ERR = 'https://www.sos.ms.gov/elections/electionResults/';
const CONTENT = 'https://www.sos.ms.gov/content/documents/elections/';
const url = (base, p) => base + p.split('/').map(encodeURIComponent).join('/');
const b = builder(st), checks = [], notes = [], sources = {};
const src = (y, label, u) => { const a = (sources[y] ||= []); if (!a.some(s => s.url === u)) a.push({ label, url: u }); return { label, url: u }; };
const fmt = n => Number(n).toLocaleString('en-US');

// ---- PDF readers (cached next to the raw file: RAW/MS/parsed/{file}.{mode}.json) ----
function parsed(file, mode = 'grid') {
  const f = local(st, file), out = path.join(RAW, st, 'parsed', path.basename(file).replace(/\.pdf$/i, '') + '.' + mode + '.json');
  if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(f).mtimeMs || fs.statSync(out).mtimeMs < fs.statSync(path.join(__dirname, 'MS-grid.py')).mtimeMs) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, execFileSync('python', ['-I', path.join(__dirname, 'MS-grid.py'), f, mode], { maxBuffer: 1 << 30, encoding: 'utf8', windowsHide: true }));
  }
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

// ---- contest headings as the SOS prints them -> { o, office, d } ----
// the 82 counties in the order the SOS and party sheets print them (alphabetical; "Jefferson Davis" after "Jefferson")
const COUNTY_LIST = 'Adams,Alcorn,Amite,Attala,Benton,Bolivar,Calhoun,Carroll,Chickasaw,Choctaw,Claiborne,Clarke,Clay,Coahoma,Copiah,Covington,DeSoto,Forrest,Franklin,George,Greene,Grenada,Hancock,Harrison,Hinds,Holmes,Humphreys,Issaquena,Itawamba,Jackson,Jasper,Jefferson,Jefferson Davis,Jones,Kemper,Lafayette,Lamar,Lauderdale,Lawrence,Leake,Lee,Leflore,Lincoln,Lowndes,Madison,Marion,Marshall,Monroe,Montgomery,Neshoba,Newton,Noxubee,Oktibbeha,Panola,Pearl River,Perry,Pike,Pontotoc,Prentiss,Quitman,Rankin,Scott,Sharkey,Simpson,Smith,Stone,Sunflower,Tallahatchie,Tate,Tippah,Tishomingo,Tunica,Union,Walthall,Warren,Washington,Wayne,Webster,Wilkinson,Winston,Yalobusha,Yazoo'.split(',');
const STATEWIDE = { 'LIEUTENANT GOV.': 'LIEUTENANT GOVERNOR', TREASURER: 'STATE TREASURER', 'COMMISSIONER OF AGRICULTURE': 'COMMISSIONER OF AGRICULTURE & COMMERCE', 'COMMISSIONER OF AGRICULTURE AND COMMERCE': 'COMMISSIONER OF AGRICULTURE & COMMERCE', AUDITOR: 'STATE AUDITOR' };
const pad = d => String(+d);
function cls(raw) {
  const t = String(raw).replace(/\s+/g, ' ').trim(); let m;
  if (/^United States-President/i.test(t) || /^President$/i.test(t)) return { o: 'f', office: 'PRESIDENT', d: null };
  if ((m = t.match(/^United States(?:-| )Senat(?:e|or)\s*(Special)?/i))) return { o: 'f', office: 'U.S. SENATE', d: null, sp: !!m[1] };
  if ((m = t.match(/^(?:US House Of Rep|United States House of Representatives|U\.?S\.? House|Congressional District|U\.S\. Representative)\D*(\d+)/i))) return { o: 'f', office: 'U.S. HOUSE', d: pad(m[1]) };
  if ((m = t.match(/^(?:State Of Mississippi|State of MS)\s*-\s*(.+)$/i))) { const o = m[1].toUpperCase().trim(); return { o: 'x', office: STATEWIDE[o] || o, d: null }; }
  if ((m = t.match(/^(Lt\.? Governor|Lieutenant Governor|Governor|Secretary of State|Attorney General|State Auditor|State Treasurer|Commissioner of Agriculture(?: and| &)? ?Commerce|Commissioner of Insurance)$/i))) { const o = m[1].toUpperCase().replace(/^LT\.? /, 'LIEUTENANT '); return { o: 'x', office: STATEWIDE[o] || o, d: null }; }
  if ((m = t.match(/^(Public Service|Transportation) Commissioner\s*[-,]?\s*(Central|Northern|Southern)(?: District)?$/i))) return { o: 'x', office: m[1].toUpperCase() + ' COMMISSIONER', d: m[2].toUpperCase() };
  if ((m = t.match(/^District Attorney,?\s*(?:District)?\s*0?(\d+)/i))) return { o: 'k', office: 'DISTRICT ATTORNEY', d: pad(m[1]) };
  if ((m = t.match(/^State Se[nb]ate,?\s*(?:\d+-)?\s*(?:Distr?i?c?t\.?)?\s*0?(\d+)/i))) return { o: 'u', office: 'STATE SENATE', d: pad(m[1]) };
  if ((m = t.match(/^State House (?:Of|or) Rep(?:resentatives?|\.)?,?\s*(?:\d+-)?\s*(?:District)?\s*0?(\d+)/i))) return { o: 'l', office: 'STATE HOUSE', d: pad(m[1]) };
  if ((m = t.match(/Supreme Court (?:Judge, )?District (\d)\s*\(?(Central|Southern|Northern)?\)?,? (?:Position|Place) (\d)/i))) return { o: 'c', office: 'SUPREME COURT', d: `District ${m[1]} Position ${m[3]}` };
  if ((m = t.match(/Court Of Appeals(?: Judge)?\s*(?:0?\d+-)?\s*District 0?(\d+),?\s+(?:Position|Place) (\d)/i))) return { o: 'c', office: 'COURT OF APPEALS', d: `District ${m[1]} Position ${m[2]}` };
  if ((m = t.match(/^(Chancery|Circuit) Court\b(.*)$/i))) {
    const kind = m[1].toUpperCase(), rest = m[2].replace(/^[^-]*-/, ''); // "Chancery Court 5-3-Chancery Court, District 5-3" -> after the first dash
    const dm = rest.match(/(?:District|Court)\s*,?\s*0?(\d+(?:-\d+)?)/i) || m[2].match(/^\s*(\d+(?:-\d+)?)/);
    const pm = rest.match(/Place (\d+)/i);
    return { o: 'c', office: kind + ' COURT', d: `District ${dm ? dm[1].replace(/^0/, '') : '?'}${pm ? ' Place ' + pm[1] : ''}` };
  }
  if ((m = t.match(/^Ballot Measure (\d+)(?:\s*-\s*(.*))?$/i))) return { o: 'b', office: 'BALLOT MEASURE', d: `Measure ${m[1]}${m[2] ? ' - ' + m[2] : ''}` };
  throw new Error('MS: unknown office ' + JSON.stringify(raw));
}

// ---- SEMS grid: blocks of pages (county columns) ending with a TOTAL column; rows align across a block's pages ----
function grid(file, { y, el, primary = null, runoff = false, status = 'official', label, sp = () => false }) {
  const pages = parsed(file);
  const blocks = []; let cur = [];
  for (const p of pages) { cur.push(p); if (p.counties.includes('TOTAL')) { blocks.push(cur); cur = []; } }
  if (cur.length) throw new Error(`${file}: pages after the last TOTAL column`);
  const out = new Map(); // contest key -> { c, name, sum, total }
  let carry = null; // the contest still open at the bottom of the previous block of pages
  let bpart = null;
  for (const bl of blocks) {
    const n = bl[0].rows.length;
    if (bl.some(p => p.rows.length !== n)) throw new Error(`${file}: block at page ${bl[0].page} has uneven rows`);
    for (let i = 0; i < n; i++) {
      const r0 = { ...bl[0].rows[i], office: (bl.find(p => p.rows[i].office) || { rows: { [i]: {} } }).rows[i].office || carry };
      if (!r0.office) throw new Error(`${file} p${bl[0].page}: no contest heading for ${r0.name}`);
      carry = r0.office;
      let c = cls(r0.office); const name = r0.name.trim(), party = r0.party;
      // 2020 Measure 1 is two questions on one ballot (approve either 65 or 65A / against both; then 65 or 65A)
      if (c.o === 'b') { if (bpart && bpart.office !== r0.office) bpart = null; const part = /EITHER|AGAINST BOTH/i.test(name) ? 1 : /^FOR (INITIATIVE|ALTERNATIVE) MEASURE/i.test(name) ? 2 : null; if (part) bpart = { office: r0.office, part }; if (bpart) c = { ...c, d: `${c.d} (Part ${bpart.part})` }; } else bpart = null;
      if (c.o === 'b' && /^(over|under) ?votes?$/i.test(name)) {
        // over/under votes on a ballot measure are printed as rows; they are not choices, so they are quoted in notes
        const tot = bl.map(p => p.rows[i].cells[p.counties.indexOf('TOTAL')]).find(v => v);
        const s = bl.reduce((a, p) => a + p.rows[i].cells.reduce((x, v, j) => x + (p.counties[j] !== 'TOTAL' && /^\d[\d,]*$/.test(v) ? num(v) : 0), 0), 0);
        notes.push({ y, text: `${el}, ${c.d}: the ${label} also prints ${name} ${fmt(num(tot))} (county figures sum to ${fmt(s)}).` });
        if (tot != null) checks.push({ what: `${y} ${el}: ${c.office} ${c.d}: ${name} (county sum vs printed TOTAL, ${label})`, ours: s, official: num(tot) });
        continue;
      }
      let sum = 0, total = null;
      for (const p of bl) {
        const r = p.rows[i];
        if (r.name.trim() !== name || (r.office || carry) !== r0.office) throw new Error(`${file} p${p.page}: row ${i} ${r.name} vs ${name}`);
        p.counties.forEach((co, j) => {
          const v = r.cells[j]; if (!/^\d[\d,]*$/.test(v)) return;
          if (co === 'TOTAL') { total = num(v); return; }
          sum += num(v);
          b.add({ y, el, status, primary, runoff, ...c, sp: c.sp || sp(c), name, party, votes: num(v), src: file });
        });
      }
      // a candidate on the ballot with no county figure (every cell blank) still ships with 0
      if (!sum) b.add({ y, el, status, primary, runoff, ...c, sp: c.sp || sp(c), name, party, votes: 0, src: file });
      const what = `${y} ${el}: ${c.office}${c.d ? ' ' + c.d : ''}: ${name}`;
      if (total != null) checks.push({ what: `${what} (county sum vs printed TOTAL, ${label})`, ours: sum, official: total });
      out.set(`${r0.office.replace(/\s+/g, ' ')}|${name.toUpperCase()}`, { c, name, sum, total });
    }
    if (bl[0].tail) carry = bl[0].tail;
  }
  return out;
}

// ---- party spreadsheets printed down-then-across: groups of pages share a county header; rows align across groups ----
function xls(file, { y, el, primary = null, runoff = false, status = 'official', label, nohdr = false }) {
  const pages = parsed(file, nohdr ? 'xlsnohdr' : 'xls').filter(p => p.rows.length || p.counties.length);
  if (nohdr) {
    // the slanted county names are clipped at page edges: the columns are the 82 counties in the sheet's alphabetical
    // order, then TOTAL (checked: the column count comes out at exactly 83)
    const names = [...COUNTY_LIST, 'TOTAL']; let k = 0;
    for (const p of pages) p.counties = p.counties.map(() => names[k++]);
    if (k !== names.length) throw new Error(`${file}: ${k} columns, expected ${names.length}`);
  }
  const groups = []; let key = null;
  for (const p of pages) { const k = nohdr ? p.page : p.counties.join('|'); if (k !== key) { groups.push([]); key = k; } groups[groups.length - 1].push(p); }
  const seqs = groups.map(g => {
    const rows = []; let carry = /^office$/i.test(g[0].title) ? null : g[0].title;
    let hv = null;
    for (const p of g) for (const r of p.rows) {
      const office = r.office || carry; carry = office;
      if (r.hv) { hv = { cells: r.cells, counties: p.counties, office }; continue; }
      const row = { ...r, office, counties: p.counties };
      if (hv) {
        // a figure printed on a contest's heading line belongs to no candidate row (the printed TOTALS leave it out)
        const stray = hv.cells.map((v, j) => v && `${hv.counties[j]} ${v}`).filter(Boolean);
        if (stray.length) notes.push({ y, text: `${el}, ${office}: the ${label} prints ${stray.join(', ')} on the contest's heading line, outside any candidate's row; the printed TOTALS do not include it.` });
        hv = null;
      }
      rows.push(row);
    }
    return rows;
  });
  const n = seqs[0].length;
  if (seqs.some(s => s.length !== n)) throw new Error(`${file}: column groups have ${seqs.map(s => s.length).join('/')} rows`);
  const out = new Map();
  for (let i = 0; i < n; i++) {
    const r0 = seqs[0][i]; if (!r0.office) throw new Error(`${file}: no contest for ${r0.name}`);
    const c = cls(r0.office), name = r0.name.trim();
    let sum = 0, total = null;
    for (const s of seqs) {
      const r = s[i]; if (r.name.trim() !== name) throw new Error(`${file}: row ${i} ${r.name} vs ${name}`);
      r.counties.forEach((co, j) => {
        const v = r.cells[j]; if (!/^\d[\d,]*$/.test(v)) return;
        if (/^TOTALS?$/i.test(co)) { total = num(v); return; }
        sum += num(v); b.add({ y, el, status, primary, runoff, ...c, name, party: primary || '', votes: num(v), src: file });
      });
    }
    if (!sum) b.add({ y, el, status, primary, runoff, ...c, name, party: primary || '', votes: 0, src: file });
    if (total != null) checks.push({ what: `${y} ${el}: ${c.office}${c.d ? ' ' + c.d : ''}: ${name} (county sum vs printed TOTALS, ${label})`, ours: sum, official: total });
    out.set(`${c.office}|${c.d}|${name.toUpperCase()}`, { c, name, sum, total });
  }
  return out;
}

// ---- recap CSV "State Total" as a second check on a grid election ----
function csvCheck(file, y, el, g, label) {
  const rows = csv(text(local(st, file))).slice(1).filter(r => r.length >= 6 && r[1]);
  const seen = new Map();
  for (const r of rows) {
    const off = r[1].replace(/\s+/g, ' ').trim(), name = r[2].replace(/\s+/g, ' ').replace(/" "|"$/g, '"').trim();
    if (/^(Over|Under) Vote$/i.test(name)) continue;
    const k = `${off}|${name.toUpperCase()}`; const e = seen.get(k) || { off, name, sum: 0, total: num(r[5]) }; e.sum += num(r[4]); seen.set(k, e);
  }
  const norm = s => s.toUpperCase().replace(/[^A-Z0-9]+/g, '');
  const key = (c, n) => norm(c.office + (c.o === 'b' ? c.d.match(/Measure \d+/)[0] : c.d || '') + n);
  const gi = new Map([...g.values()].map(v => [key(v.c, v.name), v]));
  let miss = 0;
  for (const e of seen.values()) {
    const c = cls(e.off), v = gi.get(key(c, e.name));
    const what = `${y} ${el}: ${c.office}${c.d ? ' ' + c.d : ''}: ${e.name}`;
    if (!v) { miss++; notes.push({ y, text: `${label} lists ${e.name} (${e.off}) with a State Total of ${fmt(e.total)}; the PDF recapitulation has no such row.` }); continue; }
    checks.push({ what: `${what} (PDF recapitulation vs ${label} State Total)`, ours: v.sum, official: e.total });
  }
  return miss;
}

// ---- elections read from SEMS recapitulation PDFs ----
const D = 'DEMOCRAT', R = 'REPUBLICAN';
const G = [
  { y: 2016, el: '2016 General Election', file: '2016 GE Statewide Recap Report.pdf', u: url(ER, '2016 GE Statewide Recap Report.pdf'), label: '2016 General Election Statewide Recap Report' },
  { y: 2019, el: '2019 General Election', file: '2019General/Certified Results/2019 General Election Official Statewide Recapitulation (PDF).pdf', u: url(ER, '2019General/Certified Results/2019 General Election Official Statewide Recapitulation (PDF).pdf'), label: '2019 General Election Official Statewide Recapitulation (PDF)',
    csv: ['2019General/Certified Results/csv2019/2019 General Election Official Statewide Recapitulation (CSV).csv', url(ER, '2019General/Certified Results/2019 General Election Official Statewide Recapitulation (CSV).zip'), '2019 General Election Official Statewide Recapitulation (CSV)'] },
  { y: 2019, el: '2019 Democratic Primary Runoff', primary: D, runoff: true, file: 'DEM Official Recap 8-27-19.pdf', u: url(ERR, 'DEM Official Recap 8-27-19.pdf'), label: 'Democratic Primary Runoff Official Recap 8-27-19' },
  { y: 2019, el: '2019 Republican Primary Runoff', primary: R, runoff: true, file: 'REP Official Recap 8-27-19.pdf', u: url(ERR, 'REP Official Recap 8-27-19.pdf'), label: 'Republican Primary Runoff Official Recap 8-27-19' },
  { y: 2020, el: '2020 Democratic Primary', primary: D, file: '2020 State Democratic Party Certified Primary Election Results.pdf', u: url(ERR, '2020 State Democratic Party Certified Primary Election Results.pdf'), label: '2020 State Democratic Party Certified Primary Election Results' },
  { y: 2020, el: '2020 Republican Primary', primary: R, file: '2020 State Republican Party Certified Primary Election Results.pdf', u: url(ERR, '2020 State Republican Party Certified Primary Election Results.pdf'), label: '2020 State Republican Party Certified Primary Election Results' },
  { y: 2020, el: '2020 General Election', file: '2020 GE Statewide Recapitulation Report.pdf', u: url(ER, '2020 GE Statewide Recapitulation Report.pdf'), label: '2020 GE Statewide Recapitulation Report',
    csv: ['2020 General Election Official Statewide Recapitulation (CSV).csv', url(ER, '2020 General Election Official Statewide Recapitulation (CSV).csv'), '2020 General Election Official Statewide Recapitulation (CSV)'],
    // the SOS lists the District 87 runoff under "2020 Special Elections" (2020Special/HD87Runoff/Certified Results.pdf)
    sp: c => c.o === 'l' && c.d === '87' },
  { y: 2022, el: '2022 Democratic Primary', primary: D, file: '2022 Democratic Primary Official Results.pdf', u: url(ERR, '2022 Democratic Primary Official Results.pdf'), label: '2022 Democratic Primary Official Results' },
  { y: 2022, el: '2022 Republican Primary Runoff', primary: R, runoff: true, file: '2022 June 28th Republican Runoff Final Results.pdf', u: url(ERR, '2022 June 28th Republican Runoff Final Results.pdf'), label: '2022 June 28th Republican Runoff Final Results' },
  { y: 2023, el: '2023 Democratic Primary', primary: D, file: '2023DemocraticPrimary/2023 Democratic Primary Official Results 2.pdf', u: url(ERR, '2023DemocraticPrimary/2023 Democratic Primary Official Results 2.pdf'), label: '2023 Democratic Primary Official Results 2' },
  { y: 2023, el: '2023 Republican Primary', primary: R, file: '2023RepublicanPrimary/2023 Republican Primary Official Results.pdf', u: url(ERR, '2023RepublicanPrimary/2023 Republican Primary Official Results.pdf'), label: '2023 Republican Primary Official Results' },
  { y: 2023, el: '2023 General Election', file: '2023General/State Certified Results/2023 Statewide Recapitulation Sheet.pdf', u: url(ER, '2023General/State Certified Results/2023 Statewide Recapitulation Sheet.pdf'), label: '2023 Statewide Recapitulation Sheet' },
  { y: 2024, el: '2024 Democratic Primary', primary: D, file: 'Statewide Democratic Recap24.pdf', u: url(ERR, 'Statewide Democratic Recap24.pdf'), label: '2024 Statewide Democratic Recap' },
  { y: 2024, el: '2024 Republican Primary', primary: R, file: 'Statewide Republican Results24.pdf', u: url(ERR, 'Statewide Republican Results24.pdf'), label: '2024 Statewide Republican Results' },
  { y: 2024, el: '2024 Republican Primary Runoff', primary: R, runoff: true, file: 'Republican Primary Runoff Certified Results24.pdf', u: url(ERR, 'Republican Primary Runoff Certified Results24.pdf'), label: '2024 Republican Primary Runoff Certified Results' },
  { y: 2024, el: '2024 General Election', file: '2024 Official Statewide Results.pdf', u: url(ER, '2024 Official Statewide Results.pdf'), label: '2024 Official Statewide Results',
    csv: ['2024ElectionRecapSheets.csv', url(ER, '2024ElectionRecapSheets.csv'), '2024 Election Recap Sheets (CSV)'] },
  { y: 2024, el: '2024 General Election Runoff', runoff: true, file: '11.26.2024 General Election Runoff Statewide Recap.pdf', u: url(ER, '11.26.2024 General Election Runoff Statewide Recap.pdf'), label: '11.26.2024 General Election Runoff Statewide Recap' },
  { y: 2026, el: 'March 10, 2026 Democratic Primary', primary: D, file: 'Content/documents/Elections/2026/Recap report Democratic Primary 2026.pdf', u: url(CONTENT, '2026/Recap report Democratic Primary 2026.pdf'), label: 'Recap report Democratic Primary 2026' },
  { y: 2026, el: 'March 10, 2026 Republican Primary', primary: R, file: 'Content/documents/Elections/2026/republican primary 2026.pdf', u: url(CONTENT, '2026/republican primary 2026.pdf'), label: 'Republican Primary 2026 recap' },
  // "Certification of Vote for Special Election State House District 70" (2026GeneralCertified/State House of Representatives District 70.pdf); District 77 is certified the same way
  { y: 2026, el: '2026 General Election', file: 'Content/documents/Elections/results/Statewide Recapitulation Report2026.pdf', u: url(CONTENT, 'results/Statewide Recapitulation Report2026.pdf'), label: 'Statewide Recapitulation Report 2026', sp: c => c.o === 'l' },
];
for (const e of G) {
  src(e.y, `Mississippi Secretary of State, ${e.label}`, e.u);
  const g = grid(e.file, e);
  if (e.csv) { src(e.y, `Mississippi Secretary of State, ${e.csv[2]}`, e.csv[1]); csvCheck(e.csv[0], e.y, e.el, g, e.csv[2]); }
}

// ---- 2016 party primaries (March 8, 2016) ----
{
  const rF = '2016 Republican Primary Certified Results.pdf', dF = '2016 Democratic Primary Certified Results.pdf';
  src(2016, 'Mississippi Republican Party, 2016 Republican Primary Certified Results (posted by the Secretary of State)', url(ERR, rF));
  src(2016, 'Mississippi Democratic Party, 2016 Democratic Primary Certified Results (posted by the Secretary of State)', url(ERR, dF));
  xls(rF, { y: 2016, el: '2016 Republican Primary', primary: R, label: '2016 Republican Primary Certified Results', nohdr: true });
  // The Democratic file prints county rows under candidate names, without contest titles. Each table's contest is the
  // one these candidates ran for in the 2016 general election recapitulation (same SOS, same year) when they appear
  // there; the presidential table is the only one covering all 82 counties.
  const ge = b.contests().filter(c => c.y === 2016 && c.el === '2016 General Election');
  for (const t of parsed(dF, 'ctab')) {
    const cands = t.cands.map(s => s.replace(/\s+/g, ' ').trim());
    const rows = t.rows.filter(r => !/^Totals?$/i.test(r[0])), tot = t.rows.find(r => /^Totals?$/i.test(r[0]));
    const up = s => s.toUpperCase().replace(/[^A-Z]/g, '');
    const hit = ge.find(c => c.c.some(([n]) => cands.some(x => !/write/i.test(x) && up(n).includes(up(x)))));
    let c = hit && { o: hit.o, office: hit.office, d: hit.d };
    if (!c && rows.length === 82) c = { o: 'f', office: 'PRESIDENT', d: null };
    if (!c) throw new Error('2016 D primary: no contest for ' + cands.join(', '));
    const label = '2016 Democratic Primary Certified Results';
    cands.forEach((n, j) => {
      const writein = /^write.?in$/i.test(n); let sum = 0;
      for (const [, cells] of rows) if (/^\d[\d,]*$/.test(cells[j])) { sum += num(cells[j]); b.add({ y: 2016, el: '2016 Democratic Primary', primary: D, ...c, name: n, party: D, votes: num(cells[j]), writein, src: dF }); }
      if (!sum && !writein) b.add({ y: 2016, el: '2016 Democratic Primary', primary: D, ...c, name: n, party: D, votes: 0, src: dF });
      if (tot && /^\d[\d,]*$/.test(tot[1][j])) checks.push({ what: `2016 2016 Democratic Primary: ${c.office}${c.d ? ' ' + c.d : ''}: ${n} (county sum vs printed Totals, ${label})`, ours: sum, official: num(tot[1][j]) });
    });
  }
}

// ---- 2019 party primaries (August 6, 2019): the parties' spreadsheets as posted by the SOS ----
{
  const dA = 'Democratic Primary Election Results_2019 PE AMENDED 8 27 2019.pdf', dO = 'Democratic Primary Election Results_2019 PE.pdf', rF = 'Republican Certified Election Results_2019 PE.pdf';
  src(2019, 'Mississippi Secretary of State, Democratic Primary Election Results 2019 PE (AMENDED 8/27/2019)', url(ERR, dA));
  src(2019, 'Mississippi Secretary of State, Democratic Primary Election Results 2019 PE (original, differences in notes)', url(ERR, dO));
  src(2019, 'Mississippi Secretary of State, Republican Certified Election Results 2019 PE', url(ERR, rF));
  const e = { y: 2019, el: '2019 Democratic Primary', primary: D };
  const amended = xls(dA, { ...e, label: 'Democratic Primary Election Results 2019 PE AMENDED' });
  // the original printing is read into a throwaway builder only to quote where it differs from the amended one
  const keep = b.add; b.add = () => {}; const orig = xls(dO, { ...e, label: 'original' }); b.add = keep;
  checks.splice(checks.findIndex(c => / original\)$/.test(c.what)), checks.filter(c => / original\)$/.test(c.what)).length);
  for (const [k, v] of amended) { const o = orig.get(k); if (!o) notes.push({ y: 2019, text: `2019 Democratic Primary, ${v.c.office}${v.c.d ? ' ' + v.c.d : ''}: ${v.name} (${fmt(v.sum)}) appears only in the amended results of 8/27/2019.` }); else if (o.sum !== v.sum) notes.push({ y: 2019, text: `2019 Democratic Primary, ${v.c.office}${v.c.d ? ' ' + v.c.d : ''}: ${v.name} has ${fmt(v.sum)} in the amended results of 8/27/2019 (shown) and ${fmt(o.sum)} in the original results.` }); }
  for (const [k, o] of orig) if (!amended.has(k)) notes.push({ y: 2019, text: `2019 Democratic Primary, ${o.c.office}${o.c.d ? ' ' + o.c.d : ''}: ${o.name} (${fmt(o.sum)}) is in the original results but not in the amended results of 8/27/2019.` });
  xls(rF, { y: 2019, el: '2019 Republican Primary', primary: R, label: 'Republican Certified Election Results 2019 PE' });
}

// The 2023 Democratic primary page also links "2023 Democratic Primary Certified Results.pdf", an earlier printing with
// different figures (Hinds County missing from several contests). The later "Official Results 2" ships; every difference
// is quoted here.
{
  const tot = f => { const m = new Map(); for (const p of parsed(f)) { const k = p.counties.indexOf('TOTAL'); if (k >= 0) for (const r of p.rows) m.set(`${r.office}|${r.name}`, r.cells[k]); } return m; };
  const a = tot('2023DemocraticPrimary/2023 Democratic Primary Certified Results.pdf'), b2 = tot('2023DemocraticPrimary/2023 Democratic Primary Official Results 2.pdf');
  const byOffice = new Map();
  for (const [k, v] of a) { const w = b2.get(k); if (w !== v) { const [off, name] = k.split('|'); (byOffice.get(off) || byOffice.set(off, []).get(off)).push(`${name} ${w == null ? 'not listed' : fmt(num(w))} vs ${fmt(num(v))}`); } }
  for (const [off, l] of byOffice) notes.push({ y: 2023, text: `2023 Democratic Primary, ${off}: "2023 Democratic Primary Official Results 2" (shown) prints ${l.map(s => s.replace(/ vs .*/, '')).join('; ')}; the earlier "2023 Democratic Primary Certified Results" prints ${l.map(s => s.replace(/ [\d,]+ vs /, ' ')).join('; ')}.` });
  src(2023, 'Mississippi Secretary of State, 2023 Democratic Primary Certified Results (earlier printing, differences in notes)', url(ERR, '2023DemocraticPrimary/2023 Democratic Primary Certified Results.pdf'));
}

// ---- scanned SEMS "Election Summary Report" certifications, transcribed into RAW/MS/transcribed/*.csv ----
// Columns: doc (path under electionresults/), page, [date], contest (heading as printed), name, votes, total (the printed
// "Total for ..." line, the check for the transcribed figures). Rows with a date go to the election in `dates`.
function clsScan(raw) {
  const t = raw.replace(/\s+/g, ' ').trim(); let m;
  if ((m = t.match(/^(?:United States|US|U\.S\.),? Senate( Unexpired Term)?/i))) return { o: 'f', office: 'U.S. SENATE', d: null, sp: !!m[1] };
  if ((m = t.match(/^(Chancery|Circuit) Court\b.*?District (\d+(?:-\d+)?)(?: Place (\d+))?$/i))) return { o: 'c', office: m[1].toUpperCase() + ' COURT', d: `District ${pad(m[2].split('-')[0])}${m[2].includes('-') ? '-' + m[2].split('-')[1] : ''}${m[3] ? ' Place ' + m[3] : ''}` };
  if ((m = t.match(/^(Chancery|Circuit) Court \d+, \w+ Court (\d+) Place (\d+)$/i))) return { o: 'c', office: m[1].toUpperCase() + ' COURT', d: `District ${m[2]} Place ${m[3]}` };
  if ((m = t.match(/^Court Of Appeals,? 0?\d+, (District .*)$/i))) return cls('Court Of Appeals ' + m[1]);
  if ((m = t.match(/^(?:Southern|Central|Northern) District, (Supreme Court .*)$/i))) return cls(m[1]);
  return cls(t);
}
function scans(file, { dates, label: lab = d => path.basename(d, '.pdf'), sp = () => false, base = ER }) {
  const rows = csv(text(local(st, 'transcribed/' + file))).slice(1).filter(r => r.length >= 6 && r[0]);
  const hasDate = rows[0].length === 7;
  const groups = new Map();
  for (const r of rows) {
    const [doc, page, date, contest, name, votes, total] = hasDate ? r : [r[0], r[1], null, r[2], r[3], r[4], r[5]];
    const e = dates[date || '*']; if (!e) throw new Error(`MS ${file}: no election for ${date}`);
    const k = `${doc}|${date}|${contest}`;
    const g = groups.get(k) || groups.set(k, { doc, e, contest, pages: new Set(), cands: [], total: num(total) }).get(k);
    g.pages.add(+page); g.cands.push([name, num(votes)]);
  }
  const seen = new Map(), docs = new Map();
  for (const g of groups.values()) {
    const { e, doc } = g, c = clsScan(g.contest), what = `${e.y} ${e.el}: ${c.office}${c.d ? ' ' + c.d : ''}`;
    const dk = `${e.el}|${c.office}|${c.d}|${g.contest}`;
    const prev = seen.get(dk);
    if (prev && prev.doc !== doc) {
      // the same contest printed again in a second certification: its figures are the check, not added twice
      src(e.y, `Mississippi Secretary of State, ${lab(doc)} (scanned certification)`, url(base, doc));
      g.cands.forEach(([n, v]) => checks.push({ what: `${what}: ${n} (${lab(prev.doc)} vs ${lab(doc)})`, ours: (prev.cands.find(x => x[0] === n) || [, null])[1], official: v }));
      continue;
    }
    seen.set(dk, g);
    for (const [n, v] of g.cands) b.add({ y: e.y, el: e.el, status: e.status || 'official', primary: e.primary || null, runoff: !!e.runoff, ...c, sp: c.sp || sp(c, e), name: n, party: e.primary || '', votes: v, src: doc });
    checks.push({ what: `${what}: total votes (transcribed candidate figures vs printed total, ${lab(doc)}: "${g.contest}")`, ours: g.cands.reduce((a, x) => a + x[1], 0), official: g.total });
    const d = docs.get(doc) || docs.set(doc, { y: e.y, els: new Set(), pages: new Set() }).get(doc);
    d.els.add(e.el); g.pages.forEach(p => d.pages.add(p));
  }
  for (const [doc, d] of docs) {
    const pp = [...d.pages].sort((a, b) => a - b), pr = pp.length > 1 ? `pages ${pp[0]}-${pp[pp.length - 1]}` : `page ${pp[0]}`;
    src(d.y, `Mississippi Secretary of State, ${lab(doc)} (scanned certification)`, url(base, doc));
    notes.push({ y: d.y, text: `${[...d.els].join(' and ')}: read from the scanned "${lab(doc)}" (${pr}).` });
  }
}
// scanned party spreadsheets (county columns x candidate rows), transcribed wide: contest, name, pages, one column per
// county as printed, TOTALS. Each candidate's county figures are checked against the printed TOTALS.
function wideScan(file, { y, el, primary = null, runoff = false, sp = false, doc, label, base = ERR }) {
  const rows = csv(text(local(st, 'transcribed/' + file))).filter(r => r.length > 3);
  const hdr = rows.shift(), pages = new Set();
  const out = new Map();
  for (const r of rows) {
    const c = clsScan(r[0]), name = r[1]; let sum = 0;
    r[2].split(' ').forEach(p => pages.add(+p));
    hdr.forEach((h, j) => {
      if (j < 3 || h === 'TOTALS' || !/^\d+$/.test(r[j])) return;
      sum += +r[j]; b.add({ y, el, primary, runoff, ...c, sp, name, party: primary || '', votes: +r[j], src: doc });
    });
    if (!sum) b.add({ y, el, primary, runoff, ...c, sp, name, party: primary || '', votes: 0, src: doc });
    const tot = r[hdr.indexOf('TOTALS')];
    if (/^\d+$/.test(tot)) checks.push({ what: `${y} ${el}: ${c.office}${c.d ? ' ' + c.d : ''}: ${name} (county sum vs printed TOTALS, ${label})`, ours: sum, official: +tot });
    out.set(name, { c, sum, total: tot });
  }
  const pp = [...pages].sort((a, b) => a - b);
  src(y, `Mississippi Secretary of State, ${label} (scanned)`, url(base, doc));
  notes.push({ y, text: `${el}: read from the scanned "${label}" (${pp.length > 1 ? `pages ${pp[0]}-${pp[pp.length - 1]}` : `page ${pp[0]}`}).` });
  return out;
}
{
  const dp = wideScan('2018-democratic-primary.csv', { y: 2018, el: '2018 Democratic Primary', primary: D, doc: '2018 Democratic Primary Certified Results.pdf', label: '2018 Democratic Primary Certified Results' });
  // pages 7-12 of the same file are the party's earlier certification of June 15, 2018 (the June 18 letter on page 1
  // says it accompanies amended results); its printed TOTALS (page 12) are quoted where they differ
  const o15 = { 'David Baria': 26859, 'Jensen Bohren': 2738, 'Jerone Garland': 4154, 'Victor G. Maurice, Jr.': 4233, 'Omeria Scott': 20786, 'Howard Sherman': 27106, 'Randy Mack Wadkins': 11692, 'Bennie Thompson': 29729, 'Kevin Michael Aycox': 7449, 'Michael Ted Evans': 16420, 'Jeramey Anderson': 14560 };
  const dd = [...dp].filter(([n, v]) => o15[n] !== +v.total).map(([n, v]) => `${n} ${fmt(v.total)} (June 15: ${fmt(o15[n])})`);
  if (dd.length) notes.push({ y: 2018, text: `2018 Democratic Primary: the amended certification of June 18, 2018 (pages 1-6, shown) prints these TOTALS that differ from the party's June 15, 2018 certification (pages 7-12 of the same file): ${dd.join('; ')}.` });
  const rp = wideScan('2018-republican-primary.csv', { y: 2018, el: '2018 Republican Primary', primary: R, doc: '2018 Republican Primary Certified Results.pdf', label: '2018 Republican Primary Certified Results' });
  // pages 8-14 are the party's July 15, 2018 certification; pages 1-7 the amended certified results that replace it
  const o = { 'Richard Warren Boyanton': 26466, 'Roger F. Wicker': 130118, 'Trent Kelly': 30151, 'Sally Doty': 6581, 'Morgan Dunn': 3820, 'Michael Guest': 29121, 'Whit Hughes': 14464, 'Perry Parker': 10562, "K. 'Bitzi' Tate": 416, 'Steven Palazzo': 28368, 'E. Brian Rose': 12649 };
  const rd = [...rp].filter(([n, v]) => o[n] !== +v.total).map(([n, v]) => `${n} ${fmt(v.total)} (earlier: ${fmt(o[n])})`);
  if (rd.length) notes.push({ y: 2018, text: `2018 Republican Primary: the amended certified results (pages 1-7, shown) print these TOTALS that differ from the party's earlier certification in the same file (pages 8-14, letter dated July 15, 2018): ${rd.join('; ')}.` });
  wideScan('2018-democratic-primary-runoff.csv', { y: 2018, el: '2018 Democratic Primary Runoff', primary: D, runoff: true, doc: '2018 State Democratic Party Certified Primary Runoff Results.pdf', label: '2018 State Democratic Party Certified Primary Runoff Results' });
  wideScan('2018-republican-primary-runoff.csv', { y: 2018, el: '2018 Republican Primary Runoff', primary: R, runoff: true, doc: '2018 State Republican Party Certified Primary Runoff Results.pdf', label: '2018 State Republican Party Certified Primary Runoff Results' });
}
scans('2018-general.csv', { dates: { '*': { y: 2018, el: '2018 General Election' } }, label: d => '2018 General Election Certified Results, ' + path.basename(d, '.pdf') });
scans('2018-general-runoff.csv', {
  dates: { '11/06/2018': { y: 2018, el: '2018 General Election' }, '11/27/2018': { y: 2018, el: '2018 General Election Runoff', runoff: true } },
  label: d => '2018 General Election Runoff Certified Results, ' + path.basename(d, '.pdf'),
  // House Districts 31 and 85 were filled by special elections held with the general election
  sp: c => c.o === 'l',
});
scans('2022-general.csv', {
  dates: { '*': { y: 2022, el: '2022 General Election' } },
  label: d => '2022 General Election Statewide Certified, ' + path.basename(d, '.pdf'),
  // the certifications for District Attorney 17 and 18 and State House 37 are titled "Special Election"
  sp: c => c.o === 'k' || c.o === 'l',
});
{
  // Circuit District 17 Place 4 is printed in two parts (sub-districts 17-1 and 17-2), each with its own total
  const c = b.contests().find(x => x.y === 2018 && x.el === '2018 General Election' && x.office === 'CIRCUIT COURT' && x.d === 'District 17 Place 4');
  if (c) notes.push({ y: 2018, text: `2018 General Election, Circuit Court District 17 Place 4: the certified results print this contest in two parts, "Circuit Court 17-1" (Gerald W. Chatham, Sr. 38,459) and "Circuit Court 17-2" (Gerald W. Chatham, Sr. 22,064); the two parts are added together here.` });
}

// ---- special elections and runoffs published as one scanned "Election Summary Report" each (2017, 2020) ----
scans('specials-2017-2020.csv', {
  dates: {
    '07/25/2017': { y: 2017, el: '2017 July Special Election' },
    '11/07/2017': { y: 2017, el: '2017 November Special Election' },
    '11/28/2017': { y: 2017, el: '2017 November Special Election Runoff', runoff: true },
    '12/19/2017': { y: 2017, el: '2017 December Special Election' },
    '06/23/2020': { y: 2020, el: '2020 June Special Election' },
    '11/24/2020': { y: 2020, el: '2020 General Election Runoff', runoff: true },
  },
  label: d => d.split('/').slice(-2).join(' / ').replace(/\.pdf$/, ''),
  sp: () => true, // each is a special election (or the runoff of one) by the SOS's own election names
});
wideScan('2020-republican-primary-runoff.csv', { y: 2020, el: '2020 Republican Primary Runoff', primary: R, runoff: true, doc: 'Certified Official RecapRepRunoff2020.pdf', label: 'Certified Official Recap, Republican Primary Runoff 2020' });
wideScan('2022-special-hd119.csv', { y: 2022, el: '2022 July Special Election', sp: true, doc: '2022StateSpecial/District119/Harrison House District 119.pdf', label: 'Official Recapitulation, Special Election State House District 119 (July 19, 2022)', base: ER });

// ---- county recapitulations (scanned), one file per county, read from each county's printed TOTAL column ----
// Columns: doc, pages, contest (as printed; "LOCAL|jurisdiction|office|district" for a county or school office), county,
// party, name, votes. A contest in several counties is the sum of the counties' figures.
function countyScans(file, { y, el, sp = false, primary = null, runoff = false, statusOf = () => 'official', label }) {
  const rows = csv(text(local(st, 'transcribed/' + file))).slice(1).filter(r => r.length >= 7 && r[0]);
  const docs = new Map();
  for (const [doc, pages, contest, county, party, name, votes] of rows) {
    let c; if (contest.startsWith('LOCAL|')) { const [, jur, office, d] = contest.split('|'); c = { o: 'k', office, d, jur }; } else c = clsScan(contest);
    b.add({ y, el, status: statusOf(county), primary, runoff, ...c, sp: c.sp || sp, name, party, votes: num(votes), src: doc });
    if (!docs.has(doc)) docs.set(doc, { pages, county });
  }
  for (const [doc, d] of docs) {
    src(y, `Mississippi Secretary of State, ${label(d.county)} (scanned)`, url(ER, doc));
    notes.push({ y, text: `${el}: ${d.county} County's figures are read from the scanned "${label(d.county)}" (page${/-/.test(d.pages) ? 's' : ''} ${d.pages}), from its printed TOTAL column.` });
  }
}
countyScans('2017-special-county.csv', { y: 2017, el: '2017 November Special Election', sp: true, label: c => `Official Recapitulation, ${c} County, November 7, 2017` });
{
  const dem = 'DEMOCRAT', rep = 'REPUBLICAN';
  const rows = csv(text(local(st, 'transcribed/2025-special-primary.csv'))).slice(1).filter(r => r.length >= 7 && r[0]);
  // one election per party and contest; the printed primary label is the party
  for (const [doc, pages, contest, county, party, name, votes] of rows) {
    const c = clsScan(contest), p = party === dem ? dem : rep;
    // Coahoma County's recapitulation is headed "UnOfficial Recapitulation": that contest ships as unofficial
    const unof = rows.some(r => r[2] === contest && r[3] === 'Coahoma');
    b.add({ y: 2025, el: `2025 August 5 Special ${p === dem ? 'Democratic' : 'Republican'} Primary`, status: unof ? 'unofficial' : 'official', primary: p, ...c, sp: true, name, party: p, votes: num(votes), src: doc });
  }
  const seen = new Map();
  for (const r of rows) { const d = seen.get(r[0]) || seen.set(r[0], { pages: r[1], county: r[3] }).get(r[0]); }
  for (const [doc, d] of seen) {
    src(2025, `Mississippi Secretary of State, Official Recapitulation, ${d.county} County, 2025 Special Primary (scanned)`, url(ER, doc));
    notes.push({ y: 2025, text: `2025 Special Primary (August 5, 2025): ${d.county} County's figures are read from the scanned "${doc.split('/').pop()}" (page${/-/.test(d.pages) ? 's' : ''} ${d.pages}), from its printed TOTAL column.` });
  }
  notes.push({ y: 2025, text: `2025 Special Primary: the SOS posts one scanned recapitulation per county and no statewide summary; each contest is the sum of the county files posted. Coahoma County's file is headed "UnOfficial Recapitulation", so State Senate District 11 (Democratic) ships as unofficial.` });
  // totals the counties print themselves (Electionware Summary Results Reports) against the recapitulation figures
  const ck = (what, ours, official) => checks.push({ what: `2025 Special Primary: ${what}`, ours, official });
  ck('State House District 16 (Democratic), Chickasaw County: Brady Davis + Rickey W. Thompson vs printed Contest Totals 68 (Summary Results Report)', 6 + 62, 68);
  ck('State Senate District 42 (Republican), Greene County: three candidates vs printed Contest Totals 129 (Election Summary Report)', 69 + 3 + 57, 129);
  ck('State Senate District 42 (Republican), Jones County: Don Hartness, recapitulation 3,637 vs Summary Report 3,635', 3637, 3635);
  ck('State Senate District 42 (Republican), Jones County: Robin J. Robinson, recapitulation 1,131 vs Summary Report 1,129', 1131, 1129);
  ck('State Senate District 42 (Republican), Jones County: RJ Robinson, recapitulation 62 vs Summary Report 62', 62, 62);
  ck('State Senate District 42 (Republican), Jones County: recapitulation candidates + 5 write-ins vs printed Contest Totals 4,837 (Summary Report)', 3637 + 62 + 1131 + 5, 4837);
  notes.push({ y: 2025, text: `2025 Special Primary, State Senate District 42 (Republican), Jones County: the county's recapitulation (shown) prints Don Hartness 3,637 and Robin J. Robinson 1,131; the county's Election Summary Report prints Don Hartness 3,635, RJ Robinson 62, Robin J. Robinson 1,129, Write-In Totals 5 and Contest Totals 4,837.` });
}

// ---- 2022 Republican Primary (June 7, 2022): the party's scanned county-by-county certification, read from its TOTAL column ----
// (pages 2-17 of "2022 Republican Primary Official Results.pdf"; the TOTAL column is on pages 9 (first nine rows) and 17 (last rows))
{
  const doc = '2022 Republican Primary Official Results.pdf', el = '2022 Republican Primary';
  const T = [
    ['US House Of Rep 01-1st Congressional District', [['Trent Kelly', 27447], ['Mark D. Strauss', 3109]]],
    ['US House Of Rep 02-2nd Congressional District', [['Michael Carson', 2966], ['Ronald Eller', 4564], ['Brian Flowers', 6087], ['Stanford Johnson', 487]]],
    ['US House Of Rep 03-3rd Congressional District', [['Michael Cassidy', 23407], ['Thomas B. Griffin', 2785], ['Michael Guest', 23675]]],
    ['US House Of Rep 04-4th Congressional District', [['Carl Boyanton', 3224], ['Raymond N. Brooks', 2405], ['Mike Ezell', 13020], ['Steven M. Palazzo', 16387], ['Kidron Peterson', 449], ['Clay Wagner', 11698], ['Brice Wiggins', 4859]]],
  ];
  for (const [contest, cands] of T) { const c = clsScan(contest); for (const [name, votes] of cands) b.add({ y: 2022, el, primary: R, ...c, name, party: R, votes, src: doc }); }
  src(2022, 'Mississippi Republican Party, 2022 Republican Primary Official Results (posted by the Secretary of State, scanned)', url(ERR, doc));
  notes.push({ y: 2022, text: `${el}: read from the scanned "2022 Republican Primary Official Results" (pages 9 and 17, the TOTAL column of the county-by-county recapitulation).` });
  // county recapitulations posted beside the statewide files (Prentiss County Democratic primary; Wilkinson County Republican runoff)
  src(2022, 'Mississippi Secretary of State, Official Recapitulation, Prentiss County, 2022 Democratic Primary (scanned)', url(ER, '2022DemocraticPrimary/Prentiss Official.pdf'));
  src(2022, 'Mississippi Secretary of State, Official Recapitulation, Wilkinson County, 2022 Republican Primary Runoff (scanned)', url(ER, '2022RepublicanPrimaryRunoff/wilkinson.pdf'));
}

const contests = b.contests();
write(st, { authority: 'Mississippi Secretary of State, Elections Division', sources, contests, checks, notes });
