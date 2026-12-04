'use strict';
// California: Secretary of State.
// - Statewide elections 2016-2026: the Statement of Vote (SOV) page of each election lists its files. The SOV candidate
//   and ballot-measure exports (one row per county x contest x candidate/measure) are summed to contest totals; every
//   contest in them ships (President, U.S. Senate, U.S. House, statewide offices incl. Lt. Governor, Board of
//   Equalization by district, Superintendent of Public Instruction, legislature, propositions, the 2021 recall).
//   Checks: the exports' own "State Totals" rows (2016/2018 files carry them) and the totals printed in the SOV's
//   formatted per-office workbooks ("District Totals" / "State Totals").
// - Legislative and congressional special elections: the "Final Official Election Results" canvass workbook linked from
//   each special election's page (sos.ca.gov/elections/prior-elections/special-elections). County rows are summed and
//   checked against the canvass's "Total Votes Cast" row.
// - 2026 General Election (November 3, 2026): not certified yet (the SOV is due Dec 11, 2026), so the Secretary of
//   State's own live results service (api.sos.ca.gov/returns, the feed behind electionresults.sos.ca.gov) ships with
//   status 'unofficial'; statewide offices are checked against the sum of that service's county results.
// Primaries: since Prop. 14 (2010) every contest except President is a top-two "voter-nominated" primary with all
// candidates on one ballot, so those contests carry primary 'nonpartisan'; the presidential primary is by party.
// The SOV files contain no judicial contests.
const { get, text, csv, xlsx, num, builder, write } = require('../lib');
const ST = 'CA';
const SOS = 'https://www.sos.ca.gov/elections/prior-elections/';
const API = 'https://api.sos.ca.gov/returns/';
// the state's election pages; el = the election's name as the SOS index lists it
const ELECTIONS = [
  ['presidential-primary-election-june-7-2016', 'Presidential Primary Election - June 7, 2016', true],
  ['general-election-november-8-2016', 'General Election - November 8, 2016'],
  ['statewide-direct-primary-june-5-2018', 'Statewide Direct Primary Election - June 5, 2018', true],
  ['general-election-november-6-2018', 'General Election - November 6, 2018'],
  ['presidential-primary-election-march-3-2020', 'Presidential Primary Election - March 3, 2020', true],
  ['general-election-november-3-2020', 'General Election - November 3, 2020'],
  ['2021-ca-gov-recall', 'California Gubernatorial Recall Election - September 14, 2021'],
  ['primary-election-june-7-2022', 'Primary Election - June 7, 2022', true],
  ['general-election-nov-8-2022', 'General Election - November 8, 2022'],
  ['pres-prim-march-2024', 'Presidential Primary Election - March 5, 2024', true],
  ['general-election-nov-5-2024', 'General Election - November 5, 2024'],
  ['statewide-special-nov-4-2025', 'Statewide Special Election - November 4, 2025'],
  ['primary-election-june-2-2026', 'Primary Election - June 2, 2026', true],
];
const EXEC = ['Governor', 'Lieutenant Governor', 'Secretary of State', 'Controller', 'Treasurer', 'Attorney General', 'Insurance Commissioner', 'Superintendent of Public Instruction'];
const PARTY = { DEM: 'Democratic', REP: 'Republican', AI: 'American Independent', AIP: 'American Independent', GRN: 'Green', LIB: 'Libertarian', PF: 'Peace and Freedom', 'P&F': 'Peace and Freedom', NPP: 'No Party Preference', NON: 'Nonpartisan' };
const PRES_PARTY = { Democratic: 'Democratic', Republican: 'Republican', 'American Independent': 'American Independent', Green: 'Green', Libertarian: 'Libertarian', 'P and F': 'Peace and Freedom' };
// some exports carry UTF-8 names read as Latin-1 ("LimÃ³n"): re-decode those
const fix = s => /[ÃÂ][\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s;
const nm = s => String(s).replace(/\*/g, '').replace(/\(W\/I\)/gi, '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]+/g, '');
const mnorm = s => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, '');
const cdnName = u => u.replace(/^https?:\/\/[^/]+\//, '').replace(/\/+/g, '_');
const party = p => { const s = String(p || '').replace(/\(W\/I\)/i, '').trim(); return PARTY[s.toUpperCase()] || s; };
const ord = n => n + ([, 'st', 'nd', 'rd'][n % 100 >> 3 ^ 1 && n % 10] || 'th');

const b = builder(ST), checks = [], notes = [], sources = {};
const src = (y, label, url) => { (sources[y] = sources[y] || []).some(s => s.url === url) || sources[y].push({ label, url }); return { label, url }; };
// our own sums, for the checks: contest key -> Map(normalized candidate name -> votes)
const sums = new Map();
const ckey = k => [k.el, k.o, k.office, k.d, !!k.sp, k.primary || ''].join('|');
const label = k => `${k.y} ${k.el}: ${k.office}${k.d ? ' ' + k.d : ''}${k.primary && k.primary !== 'nonpartisan' ? ` (${k.primary} primary)` : ''}${k.sp ? ' (special/unexpired term)' : ''}`;
function add(k, name, p, votes, writein, s) {
  b.add({ ...k, name, party: p, votes, writein, src: s });
  const key = ckey(k); if (!sums.has(key)) sums.set(key, new Map());
  const m = sums.get(key), n = nm(name); m.set(n, (m.get(n) || 0) + num(votes));
}
const check = (k, what, ours, official) => checks.push({ what: `${label(k)} ${what}`, ours, official });

// ---- contest of an SOV export row -------------------------------------------------------------------------------
function contestOf(name, e) {
  const base = { y: e.y, el: e.el, status: 'official' }, np = e.primary ? 'nonpartisan' : null;
  let m;
  if (name === 'President') return { ...base, o: 'f', office: 'PRESIDENT' };
  if ((m = name.match(/^President (Democratic|Republican|American Independent|Green|Libertarian|P and F)$/))) return { ...base, o: 'f', office: 'PRESIDENT', primary: PRES_PARTY[m[1]] };
  // presidential primary results by congressional district (the basis of district delegate allocation)
  if ((m = name.match(/^President - (Democratic|Republican) CD-(\d+)$/))) return { ...base, o: 'f', office: 'PRESIDENT (BY CONGRESSIONAL DISTRICT)', d: String(+m[2]), primary: m[1] };
  if (/^President \S.*\s(Democratic|Republican|AI|Green|Libertarian|PF)$/.test(name)) return 'dup';
  if ((m = name.match(/^US Senate - \d( Partial\/Unexpired Term)?$/))) return { ...base, o: 'f', office: 'U.S. SENATE', sp: !!m[1], primary: np };
  if ((m = name.match(/^United States Representative District (\d+)$/))) return { ...base, o: 'f', office: 'U.S. HOUSE', d: m[1], primary: np };
  if ((m = name.match(/^State Senate District (\d+)$/))) return { ...base, o: 'u', office: 'STATE SENATE', d: m[1], primary: np };
  if ((m = name.match(/^State Assembly Member District (\d+)$/))) return { ...base, o: 'l', office: 'STATE ASSEMBLY', d: m[1], primary: np };
  if ((m = name.match(/^Board of Equalization Member District (\d+)$/))) return { ...base, o: 'x', office: 'BOARD OF EQUALIZATION', d: m[1], primary: np };
  // 2021 recall: the replacement contest fills the remainder of the governor's term
  if (name === 'Governor' && e.recall) return { ...base, o: 'x', office: 'GOVERNOR', sp: true };
  if (EXEC.includes(name)) return { ...base, o: 'x', office: name.toUpperCase(), primary: np };
  if (/^Shall .* Recalled/.test(name)) return 'question';
  throw new Error(`${e.el}: unknown contest "${name}"`);
}

// ---- statewide elections: SOV exports ----------------------------------------------------------------------------
const measureSums = new Map(); // el|measure -> contest
const measureCounty = new Map(); // el|measure|county -> export figures
const shifted = new Set();
for (const [slug, el, primary] of ELECTIONS) {
  const page = `${SOS}statewide-election-results/${slug}/statement-vote`;
  const y = +el.match(/(\d{4})$/)[1], e = { y, el, primary, recall: /Recall/.test(el) };
  const links = [...new Set([...text(get(ST, page, `page_${slug}.html`)).matchAll(/href="(https:\/\/elections\.cdn\.sos\.ca\.gov\/sov\/[^"]+\.(?:xlsx?|csv))"/g)].map(m => m[1]))];
  const exportsC = links.filter(u => /\/csv-[^/]*(candidates|nominated)/.test(u)), exportsM = links.filter(u => /\/csv-[^/]*(measure|question)/.test(u));
  const stated = new Map(); // "State Totals" rows of the exports: contest key -> Map(name -> votes)
  const dups = new Map();
  for (const url of exportsC) {
    const s = src(y, `California Secretary of State, Statement of Vote, ${el}: candidate results by county (${url.split('/').pop()})`, url);
    const f = get(ST, url, cdnName(url));
    const rows = /\.csv$/.test(f) ? csv(text(f)) : Object.values(xlsx(f))[0];
    const h = rows[0].map(x => String(x).toUpperCase().replace(/[^A-Z]/g, ''));
    const ix = k => h.indexOf(k);
    const CN = ix('COUNTYNAME'), C = ix('CONTESTNAME'), N = ix('CANDIDATENAME'), W = ix('WRITEINFLAG'), P = ix('PARTYNAME'), V = ix('VOTETOTAL');
    for (const r of rows.slice(1)) {
      const cn = String(r[C]).trim(); if (!cn) continue;
      const k = contestOf(cn, e); if (k === 'question') continue;
      const name = fix(String(r[N]).trim()), wi = String(r[W]).trim().toUpperCase() === 'Y', county = String(r[CN]).trim();
      if (k === 'dup') { if (county === 'State Totals') { if (!dups.has(cn)) dups.set(cn, []); dups.get(cn).push(`${name} ${num(r[V]).toLocaleString('en-US')}`); } continue; }
      if (county === 'State Totals') { const key = ckey(k); if (!stated.has(key)) stated.set(key, { k, m: new Map() }); const sm = stated.get(key).m; sm.set(nm(name), (sm.get(nm(name)) || 0) + num(r[V])); continue; }
      add(k, name, String(r[P]).trim(), r[V], wi, s);
    }
  }
  for (const { k, m } of stated.values()) for (const [n, v] of m) check(k, `${n} (export "State Totals" row)`, (sums.get(ckey(k)) || new Map()).get(n) ?? null, v);
  for (const [cn, list] of dups) notes.push({ y, text: `${el}: the SOV candidate export also carries a "${cn}" tally (State Totals: ${list.join(', ')}) that the printed Statement of Vote does not show and that is not a separate contest on the ballot; it is not imported as a contest.` });
  for (const url of exportsM) {
    const s = src(y, `California Secretary of State, Statement of Vote, ${el}: ${/question/.test(url) ? 'recall question' : 'ballot measure'} results by county`, url);
    const f = get(ST, url, cdnName(url));
    const rows = /\.csv$/.test(f) ? csv(text(f)) : Object.values(xlsx(f))[0];
    const h = rows[0].map(x => String(x).toUpperCase().replace(/[^A-Z]/g, ''));
    const ix = re => h.findIndex(x => re.test(x));
    const CN = ix(/COUNTYNAME/), MN = ix(/MEASURENAME|CONTESTNAME/), MT = ix(/MEASURETITLE/), YES = ix(/^YES/), NO = ix(/^NO/);
    const stat = new Map();
    for (const r of rows.slice(1)) {
      const mn = String(r[MN]).trim(); if (!mn) continue;
      const title = MT >= 0 ? String(r[MT]).trim() : '';
      const k = /^Shall/.test(mn) ? { y, el, o: 'b', office: 'RECALL OF GOVERNOR', d: mn } : { y, el, o: 'b', office: 'STATE BALLOT MEASURE', d: title ? `${mn} - ${title}` : mn };
      if (String(r[CN]).trim() === 'State Totals') { stat.set(mn, { k, YES: num(r[YES]), NO: num(r[NO]) }); continue; }
      add(k, 'YES', '', r[YES], false, s); add(k, 'NO', '', r[NO], false, s);
      measureSums.set(`${el}|${mnorm(mn)}`, k);
      measureCounty.set(`${el}|${mnorm(mn)}|${String(r[CN]).trim()}`, { YES: num(r[YES]), NO: num(r[NO]), file: url.split('/').pop() });
    }
    for (const [, { k, YES: yv, NO: nv }] of stat) { const m = sums.get(ckey(k)); check(k, 'YES (export "State Totals" row)', m.get('YES'), yv); check(k, 'NO (export "State Totals" row)', m.get('NO'), nv); }
  }

  // ---- checks against the formatted SOV workbooks --------------------------------------------------------------
  const formatted = links.filter(u => !/\/csv-|canvass|summary|ssov|district|-\d+\.xlsx?$|cd-\d+/.test(u));
  for (const url of formatted) {
    const file = url.split('/').pop();
    src(y, `California Secretary of State, Statement of Vote, ${el}: ${file} (formatted)`, url);
    const rows = Object.values(xlsx(get(ST, url, cdnName(url))))[0];
    const cell = (r, i) => String(r[i] ?? '').replace(/\s+/g, ' ').trim();
    if (/measure|props|question/.test(file)) { // measures: header row of measure names, a Yes/No row, a "State Totals" row
      const hi = rows.findIndex(r => r.slice(1).some(x => /^(Proposition|Shall)/.test(cell([x], 0))));
      const yn = rows.findIndex((r, i) => i > hi && r.slice(1).some(x => cell([x], 0) === 'Yes'));
      const tr = rows.find(r => cell(r, 0) === 'State Totals');
      let cur = null; const byCol = [];
      rows[hi].forEach((x, i) => { if (i && cell(rows[hi], i)) cur = cell(rows[hi], i); byCol[i] = cur; });
      rows[yn].forEach((x, i) => {
        const ch = cell(rows[yn], i); if (!/^(Yes|No)$/.test(ch) || !byCol[i]) return;
        const k = measureSums.get(`${el}|${mnorm(byCol[i])}`);
        if (!k) { checks.push({ what: `${y} ${el}: ${byCol[i]} in the SOV exports`, ours: null, official: num(tr[i]) }); return; }
        check(k, `${ch.toUpperCase()} (formatted SOV ${file})`, sums.get(ckey(k)).get(ch.toUpperCase()), num(tr[i]));
        // the two SOV documents disagree on a county: say which, with both figures (the export's figures ship)
        for (const r of rows) {
          const c = cell(r, 0), e = measureCounty.get(`${el}|${mnorm(byCol[i])}|${c}`);
          if (e && typeof r[i] === 'number' && r[i] !== e[ch.toUpperCase()]) notes.push({ y, text: `${el}, ${byCol[i]}, ${c} County, ${ch.toUpperCase()}: the Statement of Vote export ${e.file} gives ${e[ch.toUpperCase()].toLocaleString('en-US')}, the formatted Statement of Vote ${file} gives ${r[i].toLocaleString('en-US')}. The export's figure is used.` });
        }
      });
      continue;
    }
    // candidate files: [district title] names row, party row, county rows, "District Totals" / "State Totals"
    const statewide = !rows.some(r => /District$/.test(cell(r, 0)));
    let office = null, sp = false;
    if (statewide) {
      if (/pres/.test(file)) office = 'PRESIDENT';
      else if (/replacement/.test(file)) { office = 'GOVERNOR'; sp = true; }
      else if (/lieutenant|lt-gov/.test(file)) office = 'LIEUTENANT GOVERNOR';
      else if (/gov/.test(file)) office = 'GOVERNOR';
      else if (/secretary|sos/.test(file)) office = 'SECRETARY OF STATE';
      else if (/controller|sco/.test(file)) office = 'CONTROLLER';
      else if (/treasurer/.test(file)) office = 'TREASURER';
      else if (/attorney|-ag\./.test(file)) office = 'ATTORNEY GENERAL';
      else if (/commissioner|-ic\./.test(file)) office = 'INSURANCE COMMISSIONER';
      else if (/superintendent|spi/.test(file)) office = 'SUPERINTENDENT OF PUBLIC INSTRUCTION';
      else if (/us-sen|uss/.test(file)) { office = 'U.S. SENATE'; sp = /-pt\./.test(file); }
      else throw new Error(`${el}: unknown formatted file ${file}`);
    }
    const presCd = /pres-(dem|rep)-cd/.exec(file);
    let k = null, names = null, parties = null;
    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri], c0 = cell(r, 0); let m;
      if ((m = c0.match(/^(\d+)(?:st|nd|rd|th) (Congressional|State Senate|Assembly|Board of Equalization) District$/))) {
        const d = m[1];
        if (presCd) k = { y, el, o: 'f', office: 'PRESIDENT (BY CONGRESSIONAL DISTRICT)', d, primary: presCd[1] === 'dem' ? 'Democratic' : 'Republican' };
        else if (m[2] === 'Congressional') k = { y, el, o: 'f', office: 'U.S. HOUSE', d };
        else if (m[2] === 'State Senate') k = { y, el, o: 'u', office: 'STATE SENATE', d };
        else if (m[2] === 'Assembly') k = { y, el, o: 'l', office: 'STATE ASSEMBLY', d };
        else k = { y, el, o: 'x', office: 'BOARD OF EQUALIZATION', d };
        if (primary && !presCd) k.primary = 'nonpartisan';
        names = null; continue;
      }
      if (statewide && !k) { k = { y, el, o: office === 'PRESIDENT' ? 'f' : office === 'U.S. SENATE' ? 'f' : 'x', office, sp }; if (primary && office !== 'PRESIDENT') k.primary = 'nonpartisan'; }
      if (!k) continue;
      if (!names && !c0 && r.slice(1).some(x => cell([x], 0) && isNaN(num(x)))) { names = r.map((x, i) => i ? cell(r, i) : ''); parties = null; continue; }
      if (names && !parties && !c0) { parties = r.map((x, i) => cell(r, i)); continue; }
      if (names && /^(District|State) Totals$/.test(c0)) {
        names.forEach((n, i) => {
          if (!n) return;
          let kk = k;
          if (office === 'PRESIDENT' && primary) kk = { ...k, primary: PARTY[(parties[i] || '').replace(/\(W\/I\)/, '').trim()] };
          const m2 = sums.get(ckey(kk)), ours = m2 && m2.has(nm(n)) ? m2.get(nm(n)) : null;
          check(kk, `${n} (formatted SOV ${file})`, ours, num(r[i]));
          // a block whose row labels slipped one line: the "Totals" row holds a county's figures, the totals sit below it
          if (ours !== num(r[i]) && [rows[ri - 1], rows[ri + 1]].some(a => a && num(a[i]) === ours) && !shifted.has(file + label(kk))) {
            shifted.add(file + label(kk));
            notes.push({ y, text: `${label(kk)}: in the formatted Statement of Vote ${file} the row labels of the candidate block for ${names.filter(Boolean).join(', ')} are shifted one line: the row labelled "${c0}" does not hold the totals; the totals appear on the adjacent line, where they match the Statement of Vote export. The export's figures are used.` });
          }
        });
        names = null;
      }
    }
  }
}

// ---- legislative and congressional special elections ---------------------------------------------------------------
const PAGE = `${SOS}special-elections`;
const specialPages = [...new Set([...text(get(ST, PAGE, 'page_special-elections.html')).matchAll(/href="https?:\/\/www\.sos\.ca\.gov\/elections\/prior-elections\/special-elections\/([^"/]+)\/?"/g)].map(m => m[1]))];
const canvassFiles = new Set();
for (const slug of specialPages) {
  if (!/^20(1[5-9]|2\d)-|-special-election$/.test(slug)) continue; // older pages hold pre-2016 elections; canvasses are also filtered by date below
  const h = text(get(ST, `${PAGE}/${slug}`, `page_special_${slug}.html`));
  for (const m of h.matchAll(/href="(https?:\/\/www\.sos\.ca\.gov\/elections\/prior-elections\/special-elections\/[^"]+\/[^"/]*(?:canvass|results)[^"/]*)"/g)) {
    const sub = m[1], hh = text(get(ST, sub, `page_special_${sub.split('special-elections/')[1].replace(/\//g, '_')}.html`));
    const x = hh.match(/href="(https?:\/\/elections\.cdn\.sos\.ca\.gov\/+special-elections\/[^"]+-canvass\.xlsx?)"/);
    if (x) canvassFiles.add(x[1].replace(/(\.gov)\/+/, '$1/'));
  }
}
for (const url of [...canvassFiles].sort()) {
  const rows = Object.values(xlsx(get(ST, url, cdnName(url))))[0].map(r => r.map(x => typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : x));
  const head = rows.slice(0, 8).map(r => String(r[0] || ''));
  const elRow = head.find(t => /Election, \w+ \d+, \d{4}$/.test(t)), offRow = head.find(t => /Senat|Assembly|Congress|United States Representative/i.test(t)), dRow = head.find(t => /^\d+(st|nd|rd|th)\b/.test(t));
  if (!elRow || !offRow || !dRow) throw new Error('unrecognized canvass ' + url);
  const y = +elRow.match(/(\d{4})$/)[1]; if (y < 2016) continue;
  const d = dRow.match(/^(\d+)/)[1];
  const base = /Senat/i.test(offRow) ? { o: 'u', office: 'STATE SENATE' } : /Assembly/i.test(offRow) ? { o: 'l', office: 'STATE ASSEMBLY' } : { o: 'f', office: 'U.S. HOUSE' };
  // special elections fill a vacancy for the rest of the term; special primaries are top-two like regular ones
  const cont = { y, el: elRow, ...base, d, sp: true, primary: /Primary/.test(elRow) ? 'nonpartisan' : null };
  const s = src(y, `California Secretary of State, Final Official Election Results (Official Canvass), ${ord(+d)} ${base.office === 'U.S. HOUSE' ? 'Congressional' : base.office === 'STATE SENATE' ? 'Senate' : 'Assembly'} District, ${elRow}`, url);
  let k = cont, hdr = [], counties = [], skipping = false;
  const isNum = x => typeof x === 'number' || (/^[\d,]+$/.test(String(x)) && String(x) !== '');
  for (let i = head.indexOf(elRow) + 1; i < rows.length; i++) {
    const r = rows[i], c0 = String(r[0] || '');
    if (/^Shall /.test(c0)) { k = { y, el: elRow, o: 'b', office: `RECALL OF ${base.office === 'STATE SENATE' ? 'STATE SENATOR' : base.office}`, d: c0 }; skipping = false; hdr = []; continue; }
    if (/^Candidates to Succeed/.test(c0)) { k = cont; skipping = false; hdr = []; continue; }
    if (/^County\*/.test(c0)) { skipping = true; continue; }
    if (skipping || /^Percent/.test(c0)) continue;
    const cols = r.map((x, j) => j && x !== '' && x != null ? j : 0).filter(Boolean);
    if (!cols.length) continue;
    if (!cols.some(j => isNum(r[j]))) { hdr.push(r); continue; }
    if (!hdr.length) continue;
    const names = [], pts = hdr[hdr.length - 1], nameRows = hdr.length > 1 ? hdr.slice(0, -1) : hdr;
    for (let j = 1; j < r.length; j++) { const n = nameRows.map(h => String(h[j] || '')).filter(Boolean).join(' '); if (n) names.push([j, n, hdr.length > 1 ? String(pts[j] || '') : '']); }
    if (/Total|Votes Cast/.test(c0)) {
      const single = !counties.length;
      for (const [j, n, p] of names) {
        const yn = k.o === 'b';
        const name = yn ? n.toUpperCase() : n, wi = /W\/I|write/i.test(p);
        if (single) add(k, name, yn ? '' : party(p), r[j], wi, s);
        else { let t = 0; for (const cr of counties) { add(k, name, yn ? '' : party(p), cr[j] === '' ? 0 : cr[j], wi, s); t += num(cr[j] === '' ? 0 : cr[j]); } check(k, `${name} (sum of county rows vs "${c0}" row)`, t, num(r[j])); }
      }
      hdr = []; counties = [];
    } else counties.push(r);
  }
}

// ---- 2026 General Election: Secretary of State live results (unofficial until the Dec 11, 2026 SOV) -------------------
{
  const y = 2026, el = 'General Election - November 3, 2026';
  const COUNTIES = ['Alameda', 'Alpine', 'Amador', 'Butte', 'Calaveras', 'Colusa', 'Contra Costa', 'Del Norte', 'El Dorado', 'Fresno', 'Glenn', 'Humboldt', 'Imperial', 'Inyo', 'Kern', 'Kings', 'Lake', 'Lassen', 'Los Angeles', 'Madera', 'Marin', 'Mariposa', 'Mendocino', 'Merced', 'Modoc', 'Mono', 'Monterey', 'Napa', 'Nevada', 'Orange', 'Placer', 'Plumas', 'Riverside', 'Sacramento', 'San Benito', 'San Bernardino', 'San Diego', 'San Francisco', 'San Joaquin', 'San Luis Obispo', 'San Mateo', 'Santa Barbara', 'Santa Clara', 'Santa Cruz', 'Shasta', 'Sierra', 'Siskiyou', 'Solano', 'Sonoma', 'Stanislaus', 'Sutter', 'Tehama', 'Trinity', 'Tulare', 'Tuolumne', 'Ventura', 'Yolo', 'Yuba'];
  // a district with no contest this year answers with an HTTP error
  const fetch = path => { let f; try { f = get(ST, API + path, `api2026_${path.replace(/\//g, '_')}.json`); } catch { return null; } const t = text(f).trim(); return t ? JSON.parse(t) : null; };
  const race = (path, k) => {
    const j = fetch(path); if (!j || !j.candidates || !j.candidates.length) return null;
    const s = src(y, `California Secretary of State, election results service (unofficial, ${j.ReportingTime}): ${j.raceTitle}`, API + path);
    for (const c of j.candidates) add(k, c.Name, party(c.Party), c.Votes, false, s);
    return j;
  };
  const base = { y, el, status: 'unofficial' };
  const STATEWIDE = { governor: 'GOVERNOR', 'lieutenant-governor': 'LIEUTENANT GOVERNOR', 'secretary-of-state': 'SECRETARY OF STATE', controller: 'CONTROLLER', treasurer: 'TREASURER', 'attorney-general': 'ATTORNEY GENERAL', 'insurance-commissioner': 'INSURANCE COMMISSIONER', 'superintendent-of-public-instruction': 'SUPERINTENDENT OF PUBLIC INSTRUCTION' };
  for (const [p, office] of Object.entries(STATEWIDE)) {
    const k = { ...base, o: 'x', office }, j = race(p, k); if (!j) continue;
    const tot = new Map();
    for (const c of COUNTIES) { const cj = fetch(`${p}/county/${c.toLowerCase().replace(/ /g, '-')}`); for (const x of (cj && cj[0] ? cj[0].candidates : [])) tot.set(nm(x.Name), (tot.get(nm(x.Name)) || 0) + num(x.Votes)); }
    for (const c of j.candidates) check(k, `${c.Name} (sum of the service's 58 county results vs its statewide result)`, tot.get(nm(c.Name)) ?? null, num(c.Votes));
  }
  for (let d = 1; d <= 4; d++) race(`board-of-equalization/district/${d}`, { ...base, o: 'x', office: 'BOARD OF EQUALIZATION', d: String(d) });
  for (let d = 1; d <= 52; d++) race(`us-rep/district/${d}`, { ...base, o: 'f', office: 'U.S. HOUSE', d: String(d) });
  for (let d = 1; d <= 40; d++) race(`state-senate/district/${d}`, { ...base, o: 'u', office: 'STATE SENATE', d: String(d) });
  for (let d = 1; d <= 80; d++) race(`state-assembly/district/${d}`, { ...base, o: 'l', office: 'STATE ASSEMBLY', d: String(d) });
  const bm = fetch('ballot-measures');
  if (bm) {
    const s = src(y, `California Secretary of State, election results service (unofficial, ${bm.ReportingTime}): ${bm.raceTitle}`, API + 'ballot-measures');
    for (const m of bm['ballot-measures']) { const k = { ...base, o: 'b', office: 'STATE BALLOT MEASURE', d: `Proposition ${+m.Number} - ${m.Name}` }; add(k, 'YES', '', m.yesVotes, false, s); add(k, 'NO', '', m.noVotes, false, s); }
  }
  notes.push({ y, text: `${el}: not yet certified (the Secretary of State's Statement of Vote is due December 11, 2026); results are the Secretary of State's own unofficial returns as published by its election results service.` });
}

write(ST, { authority: 'California Secretary of State (Statement of Vote; special election official canvasses; election results service)', sources, contests: b.contests(), checks, notes });
