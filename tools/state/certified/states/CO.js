'use strict';
// Colorado: Secretary of State, Elections Division.
// - Every election 2016-2025 (generals, primaries, presidential primaries, odd-year coordinated, special generals) from the
//   Secretary of State's historical election results database (historicalelectiondata.coloradosos.gov), every contest it
//   holds: federal, statewide, CU Regents, State Board of Education, legislature, district attorneys, RTD directors,
//   judicial retention, statewide ballot measures. Each contest is checked against the database's own "Total Votes Cast".
// - Where the official abstract of votes cast is published as a table (2018-2022 HTML pages, 2023-2024 biennial abstract
//   PDF), the legislative and statewide-executive contests are imported from the abstract instead: county rows summed and
//   checked against each table's "Total" row, every county row against its own "Total" column, and the database's figures
//   checked against the abstract's.
// - 2025: the coordinated election's statewide ballot measure results workbook is checked against the database.
// - 2026 general: county-certified Clarity ENR detail XML (every contest in it), plus the certified write-in results
//   workbook (write-in votes are not in the XML) and the Front Range Passenger Rail 7A workbook (a check).
// - 2026 primary: the state primary results workbook (county rows + "Total Votes" rows) and certified write-in workbook.
const { get, text, xlsx, unzip, num, builder, write } = require('../lib');
const fs = require('fs');
const path = require('path');
const ST = 'CO';
const ABS = 'https://www.sos.state.co.us/pubs/elections/Results/Abstract/';
const RES = 'https://www.sos.state.co.us/pubs/elections/Results/';
const DBURL = 'https://historicalelectiondata.coloradosos.gov';
const b = builder(ST), checks = [], sources = {}, notes = [];
const src$ = (y, label, url) => { (sources[y] = sources[y] || []); if (!sources[y].some(s => s.url === url)) sources[y].push({ label, url }); return { label, url }; };

const strip = s => String(s).replace(/<span class="ADAhidden">[\s\S]*?<\/span>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();
const norm = s => String(s || '').toUpperCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();
const last = s => { const w = norm(String(s).split(/ and | \/ /)[0]).split(' ').filter(x => !/^(JR|SR|II|III|IV)$/.test(x)); return w[w.length - 1]; };
// "Jared Polis / Dianne Primavera (DEM)", "Alex Mugatu (REP) (Write-in)" -> { name, mate, party, wi }
function cand(h) {
  const wi = /\(write-?in\)/i.test(h);
  const s = h.replace(/\(write-?in\)/ig, '').trim();
  const m = s.match(/^(.*?)\s*\(([A-Z]{2,4})\)?\s*$/);
  const name = m ? m[1] : s; const party = m ? m[2] : '';
  const t = name.split(/\s*\/\s*/);
  return { name: t[0].trim(), mate: t[1] ? t[1].trim() : null, party, wi };
}
const OFFICE = h => /^Governor/i.test(h) ? 'GOVERNOR' : h.toUpperCase();
// governor contests also ship a Lieutenant Governor contest on the ticket's figures, under the running mate's name
const LG = k => ({ ...k, office: 'LIEUTENANT GOVERNOR' });

// DB event names (the database's own names for each election)
const EVENTS = { 15: '2016 Jun 28 - Primary', 17: '2016 Nov 08 - General', 13: '2018 Jun 26 - Primary', 14: '2018 Nov 06 - General', 10: '2019 Nov 05 - Odd-Year Coordinated', 6: '2020 Mar 03 - Primary', 7: '2020 Jun 30 - Primary', 11: '2020 Nov 03 - General', 151: '2021 Nov 02 - Odd-Year Coordinated', 152: '2022 Jun 28 - Primary', 154: '2022 Nov 08 - General', 155: '2023 Nov 07 - Odd-Year Coordinated', 156: '2024 Mar 05 - Primary', 157: '2024 Jun 25 - Primary', 162: '2024 Jun 25 - Special General', 159: '2024 Nov 05 - General', 161: '2025 Nov 04 - Odd-Year Coordinated' };
const GEN = { 2018: '2018 Nov 06 - General', 2020: '2020 Nov 03 - General', 2022: '2022 Nov 08 - General', 2024: '2024 Nov 05 - General' };

// contests imported from an abstract: key -> [{ name, official }] (the abstract's stated candidate totals)
const fromAbstract = new Map();
const akey = k => [k.y, k.el, k.o, k.office, k.d || '', k.primary || ''].join('|');

// one official abstract table: header labels + rows of cells ([county, ...]); the "Total" row holds the stated totals
function table(y, k, heads, rows, src, what) {
  const lc = heads.map(h => h.toLowerCase());
  const ci = lc.map((h, i) => ['county', 'registered voters', 'ballots cast', 'total', 'turnout %'].includes(h) ? -1 : i).filter(i => i > 0);
  const ti = lc.indexOf('total');
  const cs = ci.map(i => cand(heads[i]));
  const sums = ci.map(() => 0); let totalRow = null;
  const isGov = k.office === 'GOVERNOR';
  for (const r of rows) {
    if (/^county$/i.test(r[0])) continue; // header repeated as a body row on some pages
    if (/^total$/i.test(r[0])) { totalRow = r; continue; }
    let rowSum = 0;
    ci.forEach((i, j) => {
      const v = num(r[i]); sums[j] += v; rowSum += v;
      b.add({ y, ...k, name: cs[j].name, party: cs[j].party, votes: v, writein: cs[j].wi, src });
      if (isGov) b.add({ y, ...LG(k), name: cs[j].mate || cs[j].name, party: cs[j].party, votes: v, writein: cs[j].wi, src });
    });
    checks.push({ what: `${what} ${r[0]} candidates = stated row total`, ours: rowSum, official: num(r[ti]) });
  }
  if (!totalRow) throw new Error('no Total row in ' + what);
  ci.forEach((i, j) => checks.push({ what: `${what} ${cs[j].name}`, ours: sums[j], official: num(totalRow[i]) }));
  checks.push({ what: `${what} total`, ours: sums.reduce((a, v) => a + v, 0), official: num(totalRow[ti]) });
  const list = ci.map((i, j) => ({ name: cs[j].name, wi: cs[j].wi, official: num(totalRow[i]) }));
  fromAbstract.set(akey({ y, ...k }), list);
  if (isGov) fromAbstract.set(akey({ y, ...LG(k) }), ci.map((i, j) => ({ name: cs[j].mate || cs[j].name, wi: cs[j].wi, official: num(totalRow[i]) })));
}

// ---- 2018, 2020, 2022 general: HTML abstract pages (legislature + statewide executive) ----
const PAGES = { 2018: ['stateSenate', 'stateRepresentatives', 'governor', 'secretary', 'treasurer', 'attorneyGeneral'], 2020: ['stateSenate', 'stateRepresentatives'], 2022: ['stateSenate', 'stateRepresentatives', 'governor', 'secretary', 'treasurer', 'attorneyGeneral'] };
for (const [y, pages] of Object.entries(PAGES)) {
  for (const p of pages) {
    const url = `${ABS}${y}/general/${p}.html`;
    const h = text(get(ST, url, `CO${y}_${p}.html`));
    const title = strip((h.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || '');
    const src = src$(y, `Colorado Secretary of State, ${y} General Election abstract of votes cast: ${title}`, url);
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
      table(+y, { el: GEN[y], ...k }, heads, rows, src, `${y} ${k.office}${k.d ? ' ' + k.d : ''}`);
    }
  }
}

// ---- 2024 general: biennial abstract PDF, legislative tables ----
{
  const y = 2024, url = RES + '2024/2024BiennialAbstract.pdf';
  const src = src$(y, 'Colorado Secretary of State, 2023-2024 Biennial Abstract of Votes Cast (2024 General Election)', url);
  const f = get(ST, url, 'CO2024.pdf');
  const lines = require('child_process').execFileSync('pdftotext', ['-raw', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/);
  const GENH = 'General Election Results - November 5, 2024';
  const start = lines.findIndex(l => l.trim() === GENH);
  const seen = new Set();
  const skip = l => l === GENH || /^\d+$/.test(l) || !l; // page header / page number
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
    const k = { el: GEN[y], o: m[1] === 'Senator' ? 'u' : 'l', office: 'STATE ' + m[1].toUpperCase(), d: m[2] };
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

// ---- 2016-2025: the Secretary of State's historical election results database ----
// (fetched from its public GraphQL API, /api/graphql_pr, into RAW/CO/db/event_{id}.json; see the fetch note in sources)
const STATEWIDE = { 'Governor': 'GOVERNOR', 'Secretary of State': 'SECRETARY OF STATE', 'State Treasurer': 'STATE TREASURER', 'Attorney General': 'ATTORNEY GENERAL' };
function dbKey(c) {
  const off = c.office ? c.office.name : null, div = c.division.displayName, mod = c.officeModifier || '';
  const dnum = (div.match(/District (\w+)$/) || [])[1] || null;
  const bq = c.ballotQuestion;
  if (bq && bq.type.name === 'Judicial Retention') {
    const judge = bq.candidate.displayName;
    if (off === 'County Court') return { o: 'c', office: 'COUNTY COURT', jur: div, d: judge };
    return { o: 'c', office: off.toUpperCase(), d: div === 'State of Colorado' ? judge : `${div} - ${judge}` };
  }
  if (bq) return { o: 'b', office: bq.type.name.toUpperCase(), d: bq.questionText || bq.questionNickname || bq.questionNumber, jur: div === 'State of Colorado' ? null : div };
  if (off === 'President' || off === 'United States Senator') return { o: 'f', office: off.toUpperCase(), d: null };
  if (off === 'United States Congressperson') return { o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: dnum };
  if (STATEWIDE[off]) return { o: 'x', office: STATEWIDE[off], d: null };
  if (/^Regent of the University of Colorado$|^State Board of Education$/i.test(off)) return { o: 'x', office: off.toUpperCase(), d: mod === 'At Large' || div === 'State of Colorado' ? null : dnum };
  if (off === 'State Senate') return { o: 'u', office: 'STATE SENATOR', d: dnum };
  if (off === 'State Representative') return { o: 'l', office: 'STATE REPRESENTATIVE', d: dnum };
  if (off === 'District Attorney') return { o: 'k', office: 'DISTRICT ATTORNEY', d: dnum };
  if (off === 'Director Of Regional Transit District') return { o: 'k', office: 'DIRECTOR OF REGIONAL TRANSPORTATION DISTRICT', jur: 'Regional Transportation District', d: dnum };
  throw new Error('unmapped office ' + off + ' / ' + div);
}
const DBDIR = path.join(require('../lib').RAW, ST, 'db');
const dbContests = [], matched = new Set(); // for cross-checks
for (const [ev, el] of Object.entries(EVENTS)) {
  const f = path.join(DBDIR, `event_${ev}.json`);
  const all = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const c of all) {
    const y = +c.event.startDate.slice(0, 4);
    const src = src$(y, `Colorado Secretary of State, historical election results database: ${el}`, `${DBURL}/search?event=${ev}`);
    const k = { y, el, ...dbKey(c), sp: !!(c.isSpecial || c.event.isSpecial || /vacancy/i.test(c.officeModifier || '')), primary: c.primaryParty ? c.primaryParty.name : null, mag: c.nSeats || 1 };
    const ticket = k.office === 'GOVERNOR' && !k.primary, pres = k.office === 'PRESIDENT';
    const cands = c.candidates.filter(x => !/^TOTAL_/.test(x.candidate.pseudocandidate || ''));
    const total = c.candidates.find(x => x.candidate.pseudocandidate === 'TOTAL_VOTES');
    const what = `${el} ${k.office}${k.jur ? ' ' + k.jur : ''}${k.d ? ' ' + k.d : ''}${k.primary ? ' (' + k.primary + ')' : ''}`;
    const ab = fromAbstract.get(akey(k));
    if (ab) { // imported from the abstract: check the database's figures against the abstract's stated totals
      matched.add(akey(k)); if (ticket) matched.add(akey(LG(k)));
      // database entries summed per abstract candidate (the database sometimes lists one ticket twice, e.g. 2022 Fiorino)
      const flat = s => norm(s).replace(/ /g, '');
      const find = nm => { const list = ab; let h = list.filter(a => last(a.name) === last(nm)); if (!h.length) h = list.filter(a => flat(a.name) === flat(nm) || flat(a.name).endsWith(last(nm)) || flat(nm).endsWith(last(a.name))); return h; };
      // Lieutenant Governor: the running mate in the same column as the matched governor
      const lgOf = lg => a => lg[ab.indexOf(a)];
      const cross = (label, map = a => a) => {
        const per = new Map();
        for (const x of cands) {
          const hit = find(ticket ? x.displayName.split(/ and /)[0] : x.displayName).map(map);
          if (hit.length !== 1) { notes.push({ y, text: `${what}${label}: candidate "${x.displayName}" (${x.nVotes} votes) in the historical database could not be matched to one candidate in the abstract table` }); continue; }
          const e = per.get(hit[0]) || { v: 0, n: [] }; e.v += x.nVotes; e.n.push(x.displayName); per.set(hit[0], e);
        }
        for (const [a, e] of per) {
          checks.push({ what: `${what}${label} ${a.name}: historical database vs abstract`, ours: e.v, official: a.official });
          if (e.n.length > 1) notes.push({ y, text: `${what}${label}: the historical database lists ${a.name} ${e.n.length} times (${e.n.map(s => `"${s}"`).join(', ')}); summed for the check against the abstract` });
        }
      };
      cross('');
      const lg = ticket && fromAbstract.get(akey(LG(k)));
      if (lg) cross(' LIEUTENANT GOVERNOR', lgOf(lg));
      continue;
    }
    let sum = 0;
    for (const x of cands) {
      sum += x.nVotes;
      const party = x.party ? x.party.name : '';
      const parts = x.displayName.split(/ and /);
      b.add({ ...k, name: (ticket || pres) ? parts[0] : x.displayName, party, votes: x.nVotes, writein: !!x.isWriteIn, src });
      if (ticket) b.add({ ...LG(k), name: parts[1] || parts[0], party, votes: x.nVotes, writein: !!x.isWriteIn, src });
    }
    if (total) checks.push({ what: `${what}: candidates = database "Total Votes Cast"`, ours: sum, official: total.nVotes });
    dbContests.push({ k, c });
  }
}
// abstract contests with no counterpart in the database
for (const key of fromAbstract.keys()) if (!matched.has(key)) notes.push({ y: +key.slice(0, 4), text: `${key.replace(/\|+/g, ' ').trim()}: in the abstract of votes cast but not found in the historical database` });

// ---- 2025: coordinated election statewide ballot measures workbook (a check of the database figures) ----
{
  const y = 2025, url = RES + '2025/2025CoordinatedElectionFinalResults.xlsx';
  src$(y, 'Colorado Secretary of State, 2025 Coordinated Election statewide ballot measure results (XLSX)', url);
  src$(y, 'Colorado Secretary of State, 2025 Coordinated Election statewide abstract of votes cast (PDF, scanned)', RES + '2025/2025CoordinatedCertifiedResults.pdf');
  const rows = Object.values(xlsx(get(ST, url, '2025CoordinatedElectionFinalResults.xlsx')))[0];
  const q = new Map();
  for (const r of rows.slice(1)) {
    if (!/Proposition|Amendment/.test(r[3] || '')) continue;
    const e = q.get(r[3]) || { yes: 0, no: 0, tot: null };
    if (/^total$/i.test(r[2])) e.tot = [num(r[4]), num(r[5])]; else { e.yes += num(r[4]); e.no += num(r[5]); }
    q.set(r[3], e);
  }
  for (const [name, e] of q) {
    checks.push({ what: `2025 ${name} Yes: county rows = workbook TOTAL`, ours: e.yes, official: e.tot[0] });
    checks.push({ what: `2025 ${name} No: county rows = workbook TOTAL`, ours: e.no, official: e.tot[1] });
    const id = name.match(/^(\w+ \w+)/)[1]; // "Proposition LL"
    const db = dbContests.find(x => x.k.y === 2025 && x.k.o === 'b' && String(x.k.d).startsWith(id));
    if (!db) { notes.push({ y, text: `${name}: in the 2025 results workbook but not found in the historical database` }); continue; }
    for (const [ch, v] of [['Yes', e.tot[0]], ['No', e.tot[1]]]) { const x = db.c.candidates.find(z => z.displayName === ch); checks.push({ what: `2025 ${name} ${ch}: historical database vs results workbook`, ours: x.nVotes, official: v }); }
  }
}

// ---- 2026 general: Clarity ENR detail XML (county canvass boards certified) + certified write-ins ----
function key26(t) {
  let m;
  if (t === 'United States Senator') return { o: 'f', office: 'UNITED STATES SENATOR', d: null };
  if ((m = t.match(/^(?:Representative to the 120th United States Congress|United States Representative|US House of Representatives) - District (\d+)$/))) return { o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: m[1] };
  if (/^Governor( \/ Lieutenant Governor)?$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null };
  if (/^(Secretary of State|State Treasurer|Attorney General)$/.test(t)) return { o: 'x', office: t.toUpperCase(), d: null };
  if ((m = t.match(/^State Board of Education Member - (?:Congressional )?District (\d+)$/))) return { o: 'x', office: 'STATE BOARD OF EDUCATION', d: m[1] };
  if ((m = t.match(/^Regent of the University of Colorado - (?:Congressional )?District (\d+)$/))) return { o: 'x', office: 'REGENT OF THE UNIVERSITY OF COLORADO', d: m[1] };
  if ((m = t.match(/^State (Senator|Representative) - District (\d+)$/))) return { o: m[1] === 'Senator' ? 'u' : 'l', office: 'STATE ' + m[1].toUpperCase(), d: m[2] };
  if ((m = t.match(/^Regional Transportation District Director - District (\w+)$/))) return { o: 'k', office: 'DIRECTOR OF REGIONAL TRANSPORTATION DISTRICT', jur: 'Regional Transportation District', d: m[1] };
  if ((m = t.match(/^Colorado Supreme Court Justice - (.+)$/))) return { o: 'c', office: 'SUPREME COURT', d: m[1] };
  if ((m = t.match(/^Colorado Court of Appeals Judge - (.+)$/))) return { o: 'c', office: 'COURT OF APPEALS', d: m[1] };
  if ((m = t.match(/^District Court Judge - (.+)$/))) return { o: 'c', office: 'DISTRICT COURT', d: m[1] };
  if ((m = t.match(/^(Associate )?County Court Judge - (.+?) - (.+)$/))) return { o: 'c', office: (m[1] ? 'ASSOCIATE ' : '') + 'COUNTY COURT', jur: m[2], d: m[3] };
  if ((m = t.match(/^(Amendment|Proposition) (\w+) \((CONSTITUTIONAL|STATUTORY)\)$/))) return { o: 'b', office: m[3] === 'CONSTITUTIONAL' ? 'CONSTITUTIONAL AMENDMENT' : 'STATUTORY', d: `${m[1]} ${m[2]}` };
  if ((m = t.match(/^((?:Town|City) of .+?) (Council Member|Mayor|Trustee)(?: - District (\d+))?$/))) return { o: 'k', office: m[2].toUpperCase(), jur: m[1], d: m[3] || null };
  if ((m = t.match(/^(.+?) (?:Referred )?Ballot (Issue|Question) (\w+)$/))) return { o: 'b', office: 'BALLOT ' + m[2].toUpperCase(), jur: m[1], d: m[3] };
  throw new Error('unmapped 2026 contest ' + t);
}
{
  const y = 2026, url = 'https://results.enr.clarityelections.com/CO/127407/387525/reports/detailxml.zip';
  const src = src$(y, 'Colorado Secretary of State, 2026 General Election results (ENR detail XML; status: county canvass board certified)', url);
  src$(y, 'Colorado Secretary of State election results archives', RES + 'Archives.html');
  const x = fs.readFileSync(unzip(get(ST, url, 'CO2026detailxml.zip')).find(f => /detail\.xml$/i.test(f)), 'utf8');
  const el = strip((x.match(/<ElectionName>([^<]*)</) || [])[1]); // "2026 General"
  if (!/^2026 /.test(el)) throw new Error('unexpected ElectionName ' + el);
  const attr = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? strip(m[1]).replace(/&amp;/g, '&') : null; };
  const seen = new Map();
  const RAIL = 'Front Range Passenger Rail District Ballot Issue 7A'; // imported from its own results workbook below
  for (const c of x.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    const t = attr(c[1], 'text');
    if (t === RAIL) continue;
    const k = { y, el, ...key26(t), mag: +attr(c[1], 'voteFor') || 1 };
    seen.set(t, k);
    const gov = k.office === 'GOVERNOR';
    for (const ch of c[2].matchAll(/<Choice ([^>]*)>([\s\S]*?)<\/Choice>/g)) {
      // retention choices carry party="Y"/"N"; that is not a party
      const cd = cand(attr(ch[1], 'text')); if (!/^(Yes|No)\b/i.test(cd.name) && attr(ch[1], 'party')) cd.party = attr(ch[1], 'party');
      const wi = cd.wi || /write/i.test(attr(ch[1], 'text'));
      let sum = 0;
      for (const v of ch[2].matchAll(/<County name="([^"]*)" votes="(\d+)"/g)) {
        sum += +v[2];
        b.add({ ...k, name: cd.name, party: cd.party, votes: v[2], writein: wi, src });
        if (gov) b.add({ ...LG(k), name: cd.mate || cd.name, party: cd.party, votes: v[2], writein: wi, src });
      }
      checks.push({ what: `2026 ${t} ${attr(ch[1], 'text')}: county votes = XML totalVotes`, ours: sum, official: num(attr(ch[1], 'totalVotes')) });
    }
  }
  // certified write-in candidates (not carried in the XML)
  const wurl = RES + '2026/2026GeneralElectionWriteInResults.xlsx';
  const wsrc = src$(y, 'Colorado Secretary of State, 2026 General Election certified write-in results (XLSX)', wurl);
  const W = Object.values(xlsx(get(ST, wurl, '2026GeneralElectionWriteInResults.xlsx')))[0];
  const wsum = new Map();
  for (const r of W.slice(1)) {
    if (!r[1] || /^End of data/i.test(r[0])) continue;
    const k = { y, el, ...key26(String(r[0]).trim()) };
    const id = `${r[0]} ${r[1]}`;
    if (/^total$/i.test(String(r[3]).trim())) { checks.push({ what: `2026 ${r[0]} ${r[1]} (write-in): county rows = workbook Total`, ours: wsum.get(id) || 0, official: num(r[4]) }); continue; }
    wsum.set(id, (wsum.get(id) || 0) + num(r[4]));
    b.add({ ...k, mag: (seen.get([...seen.keys()].find(t => key26(t).office === k.office && key26(t).d === k.d)) || {}).mag || 1, name: r[1], party: r[2], votes: r[4], writein: true, src: wsrc });
  }
  // Front Range Passenger Rail District 7A: the official results workbook (all 13 counties of the district); the ENR XML
  // carries this contest for only some of them, so the workbook is shipped and the XML's figures are quoted in a note
  const rurl = RES + '2026/2026GeneralElectionBallotIssue7AResults.xlsx';
  const rsrc = src$(y, 'Colorado Secretary of State, 2026 Front Range Passenger Rail Ballot Issue 7A official results (XLSX)', rurl);
  const R = Object.values(xlsx(get(ST, rurl, '2026GeneralElectionBallotIssue7AResults.xlsx')))[0];
  const k7 = { y, el, ...key26(RAIL) };
  let yes = 0, no = 0, tot = null, nc = 0;
  for (const r of R.slice(1)) {
    if (!r[2] || /^End/.test(r[0])) continue;
    if (/^total$/i.test(r[2])) { tot = [num(r[3]), num(r[4])]; continue; }
    yes += num(r[3]); no += num(r[4]); nc++;
    b.add({ ...k7, name: 'Yes/For', votes: r[3], src: rsrc }); b.add({ ...k7, name: 'No/Against', votes: r[4], src: rsrc });
  }
  checks.push({ what: '2026 Front Range Passenger Rail District 7A Yes: county rows = workbook Total', ours: yes, official: tot[0] });
  checks.push({ what: '2026 Front Range Passenger Rail District 7A No: county rows = workbook Total', ours: no, official: tot[1] });
  const c7 = x.match(new RegExp(`<Contest [^>]*text="${RAIL}"[^>]*>([\\s\\S]*?)<\\/Contest>`));
  const tv = t => num((c7[1].match(new RegExp(`<Choice [^>]*text="${t}"[^>]*totalVotes="(\\d+)"`)) || [])[1]);
  const xc = new Set([...c7[1].matchAll(/<County name="([^"]*)" votes/g)].map(m => m[1])).size;
  const fmt = v => v.toLocaleString('en-US');
  notes.push({ y, text: `Front Range Passenger Rail District Ballot Issue 7A: the official 7A results workbook (2026GeneralElectionBallotIssue7AResults.xlsx, ${nc} counties) gives Yes ${fmt(tot[0])}, No ${fmt(tot[1])}; the ENR detail XML lists the contest in ${xc} counties with Yes ${fmt(tv('Yes/For'))}, No ${fmt(tv('No/Against'))}. The workbook's figures are shown.` });
  src$(y, 'Colorado Secretary of State, 2026 State General Election statewide abstract of votes cast (PDF, scanned)', RES + '2026/2026GeneralStateAbstractofResultsCast.pdf');
}

// ---- 2026 primary: state results workbook (county rows, "<candidate> Total Votes" rows) + certified write-ins ----
{
  const y = 2026, el = '2026 State Primary Election', url = RES + '2026/2026PrimaryElectionStateResults.xlsx';
  const src = src$(y, 'Colorado Secretary of State, 2026 State Primary Election results (XLSX)', url);
  src$(y, 'Colorado Secretary of State, 2026 State Primary Election statewide abstract of votes cast (PDF, scanned)', RES + '2026/2026PrimaryStateAbstractofResultsCast.pdf');
  const wurl = RES + '2026/2026PrimaryWriteInResults.xlsx';
  src$(y, 'Colorado Secretary of State, 2026 State Primary Election certified write-in results (XLSX)', wurl);
  const W = Object.values(xlsx(get(ST, wurl, '2026PrimaryWriteInResults.xlsx')))[0];
  const wiNames = new Set(), wtot = new Map();
  for (const r of W.slice(1)) { if (!r[1]) continue; wiNames.add(`${r[0]}|${r[1]}`); if (/^total votes$/i.test(String(r[3]).trim())) wtot.set(`${r[0]}|${r[1]}`, num(r[4])); }
  const P = Object.values(xlsx(get(ST, url, '2026PrimaryElectionStateResults.xlsx')))[0];
  const sums = new Map();
  for (const r of P.slice(1)) {
    if (!r[2] || /^End of data/i.test(r[0])) continue;
    const office = String(r[0]).trim(), party = String(r[1]).replace(/ Party$/, '').trim();
    const k = { y, el, ...key26(office), primary: party };
    const tm = String(r[2]).match(/^(.*) Total Votes$/);
    if (tm) { const id = `${office}|${party}|${tm[1]}`; checks.push({ what: `2026 primary ${office} (${party}) ${tm[1]}: county rows = workbook Total Votes`, ours: sums.get(id) || 0, official: num(r[4]) }); continue; }
    const id = `${office}|${party}|${r[2]}`; sums.set(id, (sums.get(id) || 0) + num(r[4]));
    const wi = [...wiNames].some(w => w.split('|')[1] === r[2] && key26(w.split('|')[0]).office === k.office && key26(w.split('|')[0]).d === k.d);
    b.add({ ...k, name: r[2], party, votes: r[4], writein: wi, src });
  }
  for (const [id, v] of wtot) { const [office, name] = id.split('|'); const ours = [...sums].filter(([s]) => s.split('|')[2] === name && key26(s.split('|')[0]).office === key26(office).office && key26(s.split('|')[0]).d === key26(office).d).reduce((a, [, n]) => a + n, 0); checks.push({ what: `2026 primary ${office} ${name} (write-in): results workbook vs write-in workbook Total Votes`, ours, official: v }); }
}

// ---- the scanned certified statewide abstracts (2025, 2026 primary, 2026 general), read from the page images into
// RAW/CO/transcribed/*.csv: every printed figure is checked against the figures shipped ----
{
  const { csv, RAW } = require('../lib');
  const C = b.contests();
  const T = f => { const r = csv(text(path.join(RAW, ST, 'transcribed', f))).filter(x => x.length > 1); return r.slice(1).map(x => Object.fromEntries(r[0].map((h, i) => [h, x[i]]))); };
  const bare = s => s.replace(/\((?:[A-Z]{2,4}|Write-In)\)/g, '').replace(/\s+/g, ' ').trim();
  const ours = (c, printed) => {
    const n = bare(printed);
    if (/^(Yes|No)$/i.test(n)) return c.c.filter(e => e[0].startsWith(n.toUpperCase())).reduce((a, e) => a + e[2], 0);
    let m = c.c.filter(e => norm(e[0]) === norm(n.split(' / ')[0]));
    if (!m.length) m = c.c.filter(e => last(e[0]) === last(n));
    return m.length === 1 ? m[0][2] : null;
  };
  const scan = (y, doc, label, rows, find) => {
    const per = new Map();
    for (const r of rows) { const id = r.contest + '|' + (r.ballot || ''); (per.get(id) || per.set(id, []).get(id)).push(r); }
    for (const [id, rs] of per) {
      const c = find(rs[0]);
      const at = `${label} p. ${rs[0].page}`;
      if (!c) throw new Error(`${y} scanned ${rs[0].contest}: no contest in the shipped files`);
      const tot = rs.find(r => r.candidate === 'Total'), cs = rs.filter(r => r.candidate !== 'Total');
      if (tot) checks.push({ what: `${y} ${rs[0].contest}${rs[0].ballot ? ` (${rs[0].ballot})` : ''}: candidates = printed Total (${at})`, ours: cs.reduce((a, r) => a + num(r.votes), 0), official: num(tot.votes) });
      const wi = cs.filter(r => /\(Write-In\)/i.test(r.candidate));
      if (wi.length) checks.push({ what: `${y} ${rs[0].contest}${rs[0].ballot ? ` (${rs[0].ballot})` : ''} write-ins: shipped vs ${at}`, ours: c.w || 0, official: wi.reduce((a, r) => a + num(r.votes), 0) });
      for (const r of cs.filter(r => !wi.includes(r))) {
        const v = ours(c, r.candidate);
        if (v == null) throw new Error(`${y} scanned ${r.contest} ${r.candidate}: candidate not matched`);
        checks.push({ what: `${y} ${r.contest}${r.ballot ? ` (${r.ballot})` : ''} ${r.candidate}: shipped vs ${at}`, ours: v, official: num(r.votes) });
      }
    }
    notes.push({ y, text: `Read from the scanned ${doc} and checked against the results shown.` });
  };
  // 2026 general
  const GEL = C.find(c => c.y === 2026 && !c.primary && c.office === 'UNITED STATES SENATOR').el;
  const gen = C.filter(c => c.y === 2026 && c.el === GEL);
  scan(2026, '2026 State General Election statewide abstract of votes cast (2026GeneralStateAbstractofResultsCast.pdf)', '2026 general abstract', T('2026GeneralStateAbstractofResultsCast.csv'), r => {
    const t = r.contest; let m;
    if (t === 'Governor/Lieutenant Governor') return gen.find(c => c.office === 'GOVERNOR');
    if ((m = t.match(/^(?:Justice|Judge) (.+) of the Colorado (Supreme Court|Court of Appeals)$/))) return gen.find(c => c.office === m[2].toUpperCase() && norm(c.d).endsWith(last(m[1])));
    if ((m = t.match(/^Judge (.+) of the (\d+\w\w Judicial District(?:\/\w+)?)$/))) return gen.find(c => c.office === 'DISTRICT COURT' && norm(c.d).startsWith(norm(m[2]) + ' ') && norm(c.d).endsWith(last(m[1])));
    if ((m = t.match(/^Judge (.+) of the (.+?) (Associate County Court|County Court|County)$/))) return gen.find(c => c.office === (/Associate/.test(m[3]) ? 'ASSOCIATE COUNTY COURT' : 'COUNTY COURT') && c.jur === m[2] && norm(c.d).endsWith(last(m[1])));
    if ((m = t.match(/^(Amendment|Proposition) (\w+) \(/))) return gen.find(c => c.o === 'b' && !c.jur && c.d === `${m[1]} ${m[2]}`);
    if ((m = t.match(/^(.+ Ballot Issue \w+) \(/))) { const k = key26(m[1]); return gen.find(c => c.office === k.office && c.jur === k.jur && c.d === k.d); }
    const k = key26(t); return gen.find(c => c.o === k.o && c.office === k.office && (c.d || null) === (k.d || null) && !c.jur === !k.jur);
  });
  // 2026 primary
  const pri = C.filter(c => c.y === 2026 && c.el === '2026 State Primary Election');
  scan(2026, '2026 State Primary Election statewide abstract of votes cast (2026PrimaryStateAbstractofResultsCast.pdf)', '2026 primary abstract', T('2026PrimaryStateAbstractofResultsCast.csv'), r => {
    const k = key26(r.contest), p = r.ballot.split(' ')[0];
    return pri.find(c => c.primary === p && c.office === k.office && (c.d || null) === (k.d || null));
  });
  // 2025 coordinated (county rows + Total row per measure)
  const R25 = T('2025CoordinatedCertifiedResults.csv'), m25 = new Map();
  for (const r of R25) (m25.get(r.contest) || m25.set(r.contest, []).get(r.contest)).push(r);
  for (const [t, rs] of m25) {
    const tot = rs.find(r => r.county === 'Total'), cs = rs.filter(r => r !== tot), at = `2025 coordinated abstract p. ${tot.page}`;
    const c = C.find(c => c.y === 2025 && c.d === t);
    if (!c) throw new Error('2025 scanned ' + t + ': no contest in the shipped files');
    for (const [col, ch] of [['yes', 'YES'], ['no', 'NO']]) {
      checks.push({ what: `2025 ${t} ${ch}: county rows = printed Total (${at})`, ours: cs.reduce((a, r) => a + num(r[col]), 0), official: num(tot[col]) });
      checks.push({ what: `2025 ${t} ${ch}: shipped vs ${at}`, ours: c.c.find(e => e[0] === ch)[2], official: num(tot[col]) });
    }
    for (const r of rs) checks.push({ what: `2025 ${t} ${r.county}: Yes + No = printed Total (${at})`, ours: num(r.yes) + num(r.no), official: num(r.total) });
  }
  notes.push({ y: 2025, text: 'Read from the scanned 2025 Coordinated Election statewide abstract of votes cast (2025CoordinatedCertifiedResults.pdf) and checked against the results shown.' });
}

write(ST, { authority: 'Colorado Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
