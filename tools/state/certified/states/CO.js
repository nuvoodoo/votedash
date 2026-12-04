'use strict';
// Colorado: Secretary of State, Elections Division. Official abstract of votes cast: per-office HTML pages for 2018-2022,
// the 2023-2024 biennial abstract PDF for 2024, and the county-certified Clarity ENR detail XML for 2026. County rows are
// summed to candidate totals and checked against the "Total" row of each official table (2018-2024) and the XML's own
// per-candidate totalVotes (2026); every county row is also checked against its own stated "Total" column.
const { get, text, pdf, unzip, num, builder, write } = require('../lib');
const fs = require('fs');
const ST = 'CO';
const ABS = 'https://www.sos.state.co.us/pubs/elections/Results/Abstract/';
const b = builder(ST), checks = [], sources = {};

const strip = s => String(s).replace(/<span class="ADAhidden">[\s\S]*?<\/span>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();
// "Jared Polis / Dianne Primavera (DEM)", "Alex Mugatu (REP) (Write-in)", "Jessie Danielson (DEM" -> { name, party, wi }
function cand(h) {
  const wi = /\(write-?in\)/i.test(h);
  const s = h.replace(/\(write-?in\)/ig, '').trim();
  const m = s.match(/^(.*?)\s*\(([A-Z]{2,4})\)?\s*$/);
  let name = m ? m[1] : s; const party = m ? m[2] : '';
  return { name: name.replace(/\s*\/.*$/, '').trim(), ticket: /\//.test(name), party, wi };
}
const OFFICE = h => /^Governor/i.test(h) ? 'GOVERNOR' : h.toUpperCase();

// one official table: header labels + rows of cells ([county, ...]); the "Total" row holds the stated totals
function table(y, k, heads, rows, src, what) {
  const lc = heads.map(h => h.toLowerCase());
  const ci = lc.map((h, i) => ['county', 'registered voters', 'ballots cast', 'total', 'turnout %'].includes(h) ? -1 : i).filter(i => i > 0);
  const ti = lc.indexOf('total');
  const cs = ci.map(i => cand(heads[i]));
  const sums = ci.map(() => 0); let totalRow = null;
  for (const r of rows) {
    if (/^county$/i.test(r[0])) continue; // header repeated as a body row on some pages
    if (/^total$/i.test(r[0])) { totalRow = r; continue; }
    let rowSum = 0;
    ci.forEach((i, j) => { const v = num(r[i]); sums[j] += v; rowSum += v; b.add({ y, ...k, name: cs[j].name, party: cs[j].party, votes: v, writein: cs[j].wi, src }); });
    checks.push({ what: `${what} ${r[0]} candidates = stated row total`, ours: rowSum, official: num(r[ti]) });
  }
  if (!totalRow) throw new Error('no Total row in ' + what);
  ci.forEach((i, j) => checks.push({ what: `${what} ${cs[j].name}`, ours: sums[j], official: num(totalRow[i]) }));
  checks.push({ what: `${what} total`, ours: sums.reduce((a, v) => a + v, 0), official: num(totalRow[ti]) });
}

// ---- 2018, 2020, 2022: HTML abstract pages ----
const PAGES = { 2018: ['stateSenate', 'stateRepresentatives', 'governor', 'secretary', 'treasurer', 'attorneyGeneral'], 2020: ['stateSenate', 'stateRepresentatives'], 2022: ['stateSenate', 'stateRepresentatives', 'governor', 'secretary', 'treasurer', 'attorneyGeneral'] };
for (const [y, pages] of Object.entries(PAGES)) {
  sources[y] = [];
  for (const p of pages) {
    const url = `${ABS}${y}/general/${p}.html`;
    const h = text(get(ST, url, `CO${y}_${p}.html`));
    const title = strip((h.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || '');
    const src = { url, label: `Colorado Secretary of State, ${y} General Election abstract of votes cast: ${title}` };
    sources[y].push({ label: src.label, url });
    // walk headings and tables in order
    let dist = null, sp = false;
    for (const m of h.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>|<table[\s\S]*?<\/table>/gi)) {
      if (m[1] !== undefined) { const t = strip(m[1]); const d = t.match(/District (\d+)/i); dist = d ? d[1] : null; sp = /vacancy|special/i.test(t); continue; }
      const heads = [...m[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map(x => strip(x[1]));
      const rows = [...m[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map(x => [...x[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(c => strip(c[1]))).filter(r => r.length);
      let k;
      if (p === 'stateSenate') k = { o: 'u', office: 'STATE SENATOR', d: dist, sp };
      else if (p === 'stateRepresentatives') k = { o: 'l', office: 'STATE REPRESENTATIVE', d: dist, sp };
      else k = { o: 'x', office: OFFICE(title), d: null };
      if (k.o !== 'x' && !dist) throw new Error('no district for table in ' + url);
      table(+y, k, heads, rows, src, `${y} ${k.office}${k.d ? ' ' + k.d : ''}`);
    }
  }
}

// ---- 2024: biennial abstract PDF, general election section ----
{
  const y = 2024, url = 'https://www.sos.state.co.us/pubs/elections/Results/2024/2024BiennialAbstract.pdf';
  const src = { url, label: 'Colorado Secretary of State, 2023-2024 Biennial Abstract of Votes Cast (2024 General Election)' };
  sources[y] = [{ label: src.label, url }];
  const f = get(ST, url, 'CO2024.pdf');
  const lines = require('child_process').execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/);
  const GEN = 'General Election Results - November 5, 2024';
  const start = lines.findIndex(l => l.trim() === GEN);
  const seen = new Set();
  const skip = l => l === GEN || /^\d+$/.test(l) || !l; // page header / page number
  const VAL = /^(?:[\d,]+|[\d.]+%)$/;
  // a table segment starting at line j (the line after its title): header labels, then county rows down to "Total".
  // Wide tables continue in a second segment titled "... (continued)" with the remaining columns.
  function segment(j) {
    let hdr = '';
    for (; j < lines.length; j++) {
      const l = lines[j].trim(); if (skip(l)) continue;
      const toks = l.split(' '); let n = 0; while (n < toks.length && VAL.test(toks[toks.length - 1 - n])) n++;
      if (n && hdr && !/[\d]/.test(toks.slice(0, toks.length - n).join(' '))) break; // first data row
      hdr += ' ' + l;
    }
    hdr = hdr.trim().replace(/^County\s*/, '');
    const heads = [...hdr.matchAll(/\s*(Registered Voters|Ballots Cast|Turnout %|Total(?= |$)|.+?\([A-Z]{2,4}\)?(?:\s*\(Write-In\))?(?= |$))/gi)].map(x => x[1].trim());
    if (heads.join(' ').replace(/\s+/g, '') !== hdr.replace(/\s+/g, '')) throw new Error('header not fully parsed: ' + hdr + ' => ' + heads.join(' | '));
    const rows = [];
    for (; j < lines.length; j++) {
      const l = lines[j].trim(); if (skip(l)) continue;
      const toks = l.split(' '); let n = 0; while (n < toks.length && VAL.test(toks[toks.length - 1 - n])) n++;
      const name = toks.slice(0, toks.length - n).join(' '), vals = toks.slice(toks.length - n);
      if (!n || /\d/.test(name)) throw new Error('unparsed row: ' + l);
      if (vals.length !== heads.length) { if (vals.every(v => v === '0')) continue; throw new Error(`column count: ${l} / ${heads.join(' | ')}`); } // "Broomfield 0 0 0": county part with no voters
      rows.push([name, ...vals]);
      if (name === 'Total') return { heads, rows, next: j + 1 };
    }
    throw new Error('table without Total row');
  }
  for (let i = start; i < lines.length; i++) {
    const m = lines[i].trim().match(/^State (Senator|Representative) - District (\d+)$/); if (!m) continue;
    const k = { o: m[1] === 'Senator' ? 'u' : 'l', office: 'STATE ' + m[1].toUpperCase(), d: m[2] };
    let s = segment(i + 1); const heads = s.heads.slice(), rows = s.rows.map(r => r.slice());
    for (;;) { // continuation segments: same counties, more columns
      let j = s.next; while (j < lines.length && skip(lines[j].trim())) j++;
      if (lines[j].trim() !== `${lines[i].trim()} (continued)`) break;
      s = segment(j + 1);
      if (s.rows.length !== rows.length || s.rows.some((r, x) => r[0] !== rows[x][0])) throw new Error('continued table rows differ ' + lines[i]);
      heads.push(...s.heads); s.rows.forEach((r, x) => rows[x].push(...r.slice(1)));
    }
    const what = `2024 ${k.office} ${k.d}`;
    if (seen.has(what)) throw new Error('contest twice: ' + what); seen.add(what);
    table(y, k, ['County', ...heads.map(h => h.replace(/^Registered Voters$/i, 'Registered voters').replace(/^Ballots Cast$/i, 'Ballots cast'))], rows, src, what);
  }
}

// ---- 2026: Clarity ENR detail XML (county canvass boards certified) ----
{
  const y = 2026, url = 'https://results.enr.clarityelections.com/CO/127407/387525/reports/detailxml.zip';
  const src = { url, label: 'Colorado Secretary of State, 2026 General Election results (ENR detail XML, county-certified)' };
  sources[y] = [{ label: src.label, url }, { label: 'Colorado Secretary of State election results archives', url: 'https://www.sos.state.co.us/pubs/elections/Results/Archives.html' }];
  const x = fs.readFileSync(unzip(get(ST, url, 'CO2026detailxml.zip')).find(f => /detail\.xml$/i.test(f)), 'utf8');
  const attr = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? strip(m[1]) : null; };
  for (const c of x.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    const t = attr(c[1], 'text'); let k = null, m;
    if ((m = t.match(/^State (Senator|Representative) - District (\d+)$/))) k = { o: m[1] === 'Senator' ? 'u' : 'l', office: 'STATE ' + m[1].toUpperCase(), d: m[2] };
    else if (/^(Governor \/ Lieutenant Governor|Secretary of State|State Treasurer|Attorney General)$/.test(t)) k = { o: 'x', office: OFFICE(t), d: null };
    if (!k) continue;
    for (const ch of c[2].matchAll(/<Choice ([^>]*)>([\s\S]*?)<\/Choice>/g)) {
      const cd = cand(attr(ch[1], 'text') + (attr(ch[1], 'party') ? ` (${attr(ch[1], 'party')})` : ''));
      let sum = 0;
      for (const v of ch[2].matchAll(/<County name="([^"]*)" votes="(\d+)"/g)) { sum += +v[2]; b.add({ y, ...k, name: cd.name, party: cd.party, votes: v[2], writein: cd.wi || /write/i.test(attr(ch[1], 'text')), src }); }
      const tv = num(attr(ch[1], 'totalVotes'));
      checks.push({ what: `2026 ${t} ${cd.name}`, ours: sum, official: tv });
    }
  }
}

write(ST, { authority: 'Colorado Secretary of State, Elections Division', sources, contests: b.contests(), checks });
