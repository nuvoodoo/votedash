'use strict';
// South Dakota: Secretary of State (State Board of Canvassers). Sources, all the Secretary of State's own:
// - the official state canvass of every primary, primary runoff and general election (county rows + a Total row per
//   contest), and the recount canvasses certified by the State Board of Canvassers, which replace the canvass figures of
//   their contest (both figures quoted in a note);
// - 2016: the certified canvass is a scanned image; the Secretary of State's "Official Election Returns and Registration
//   Figures" booklet prints the same tables as text and is read instead;
// - scanned canvasses (2018 general, 2018/2020/2024 recounts, 2026 primary, runoff and general) were read from the page
//   images into CSVs under votedash-certified-raw/SD/transcribed/ (page numbers kept) and are imported from there;
// - county canvass abstracts with text layers (2018 general, 2020 primary, 2022 general precinct canvass): every county,
//   municipal, school and district contest and local ballot question in them;
// - 2026 local contests: the Secretary of State's election-night exports (electionresults.sd.gov, labeled "Unofficial"),
//   shipped as unofficial.
// Every candidate column is summed from its county (or precinct) rows and checked against the Total row printed with it.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, local, csv, xlsx, num, builder, write } = require('../lib');
const T = require('./SD-tables');
const ST = 'SD';
const b = builder(ST), checks = [], sources = {}, notes = [];
const A = 'https://sdsos.gov/elections-voting/assets/Archive/';
const U26 = 'https://sdsos.gov/elections-voting/upcoming-elections/general-information/2026%20Election%20Assets/';
const sq = s => String(s).replace(/\s+/g, ' ').trim();
const ns = s => s.replace(/\s+/g, '').toUpperCase();
const src = (y, url, label) => { const s = { url, label: 'South Dakota Secretary of State, ' + label }; (sources[y] = sources[y] || []).push({ label: s.label, url }); return s; };

// ---------------------------------------------------------------- contest headings
const EXEC = ['Secretary of State', 'Attorney General', 'State Auditor', 'State Treasurer', 'Commissioner of School and Public Lands', 'Public Utilities Commissioner'];
const ORD = { FIRST: '1', SECOND: '2', THIRD: '3', FOURTH: '4', FIFTH: '5', SIXTH: '6', SEVENTH: '7' };
// a state canvass heading -> { o, office, d, jur, ticket }; null = not a statewide/legislative/judicial/district contest
function classify(h) {
  const s = sq(h).replace(/^Recount - .*?\d{4} /i, '').replace(/\s*-\s*RECOUNT\b/i, '').replace(/--Returns$/i, '');
  const S = ns(s);
  let m;
  if (/^(UNITEDSTATES)?PRESIDENTIALELECTORS$/.test(S)) return { o: 'f', office: 'PRESIDENTIAL ELECTORS' };
  if (/^(PRESIDENT|PRESIDENTIALCANDIDATE)$/.test(S) || /^PRESIDENTIALDELEGATES|^DELEGATESTOSUPPORTAPRESIDENTIALCANDIDATE/.test(S)) return { o: 'f', office: 'PRESIDENT' };
  if (S === 'UNITEDSTATESSENATOR') return { o: 'f', office: 'UNITED STATES SENATOR' };
  if (S === 'UNITEDSTATESREPRESENTATIVE') return { o: 'f', office: 'UNITED STATES REPRESENTATIVE' };
  if (S === 'GOVERNORANDLIEUTENANTGOVERNOR') return { o: 'x', office: 'GOVERNOR', ticket: true };
  if (S === 'GOVERNOR') return { o: 'x', office: 'GOVERNOR' };
  const x = EXEC.find(e => ns(e) === S); if (x) return { o: 'x', office: x.toUpperCase() };
  if ((m = S.match(/^STATESENATOR(?:DISTRICT)?0*(\d+)$/))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = S.match(/^STATEREPRESENTATIVE(?:DISTRICT)?0*(\d+[AB]?)$/))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  if ((m = s.match(/^Judge of the Circuit Court,? Position (\w+),? (\w+) Circuit$/i))) return { o: 'c', office: 'CIRCUIT COURT JUDGE', d: `Circuit ${ORD[m[2].toUpperCase()] || m[2]}, Position ${m[1].toUpperCase()}` };
  if ((m = s.match(/^Supreme Court (?:Justice )?Retention\s*:?\s*(.*)$/i))) return { o: 'c', office: 'SUPREME COURT RETENTION', d: sq(m[1]).toUpperCase() };
  if ((m = s.match(/^(Constitutional Amendment|Initiated Measure|Initiated Amendment|Referred Law|Referred Measure)\s+([A-Z0-9]+)\b/i))) return { o: 'b', office: m[1].toUpperCase(), d: s.toUpperCase() };
  if ((m = s.match(/^(West Dakota|East Dakota|James River|Vermillion Basin|Oahe|Central Plains|Upper Big Sioux)\s+Water Development District\b(.*)$/i))) {
    const a = m[2].match(/(?:WDD|Area|District)\s*(\d+)\s*$/i);
    return { o: 'k', office: 'WATER DEVELOPMENT DISTRICT DIRECTOR', jur: m[1].replace(/\b\w/g, c => c.toUpperCase()).replace(/\B\w+/g, w => w.toLowerCase()) + ' Water Development District', d: a ? a[1] : null };
  }
  return null;
}
// House districts elect two members, except the single-member sub-districts 26A, 26B, 28A, 28B (the canvass lists two
// winners per House district and one per sub-district; Constitution Art. III and SDCL 2-2-35)
const magOf = k => k.o === 'l' && !/[AB]$/.test(k.d) ? 2 : 1;
const PARTY = { Republican: 'Republican', Democratic: 'Democratic', Democrat: 'Democratic', Libertarian: 'Libertarian', Constitution: 'Constitution' };

// ---------------------------------------------------------------- contests of one election, recounts replace
function election(y, el, opt = {}) {
  const E = { y, el, status: opt.status || 'official', runoff: !!opt.runoff, map: new Map() };
  E.key = k => [k.o, k.office, k.d, k.jur, k.primary].join('|');
  E.label = k => `${el} ${k.primary && k.o !== 'b' ? k.primary + ' ' : ''}${k.jur ? k.jur + ' ' : ''}${k.o === 'b' ? '' : k.office}${k.d ? ' ' + (k.d.length > 60 ? k.d.slice(0, 60) + '...' : k.d) : ''}`.replace(/ +/g, ' ');
  return E;
}
// one table: { cands: [{name, party}], rows: [{label, votes}], total } -> contest(s) of E with a check per column
function table(E, k, x, s, how = 'Total row') {
  const sums = x.cands.map((_, i) => x.rows.reduce((a, r) => a + (r.votes[i] || 0), 0));
  const figs = x.rows.length ? sums : x.total;
  if (!figs) throw new Error(`${E.label(k)}: no figures`);
  x.cands.forEach((c, i) => {
    if (!c.name) throw new Error(`${E.label(k)}: no name for column ${i + 1}`);
    if (x.rows.length && x.total) checks.push({ what: `${E.label(k)} ${c.name} (${how})`, ours: sums[i], official: x.total[i] });
  });
  const cands = x.cands.map((c, i) => ({ name: sq(c.name).replace(/(\w)- (?=\w)/g, '$1-'), party: c.party === 'NON' ? 'Nonpartisan' : c.party, votes: figs[i] }));
  if (k.ticket) {
    // joint ticket "Governor and Lieutenant Governor": the governor's contest and the lieutenant governor's, same figures
    const two = cands.map(c => { const m = c.name.match(/^(.+?) and (.+)$/); if (!m) throw new Error(`${E.label(k)}: ticket ${c.name}`); return m; });
    put(E, { ...k, ticket: undefined }, cands.map((c, i) => ({ ...c, name: two[i][1] })), s);
    put(E, { ...k, ticket: undefined, office: 'LIEUTENANT GOVERNOR' }, cands.map((c, i) => ({ ...c, name: two[i][2] })), s);
    return;
  }
  put(E, k, cands, s);
}
function put(E, k, cands, s) {
  const key = E.key(k);
  if (E.map.has(key)) {
    const old = E.map.get(key);
    if (!s.recount) throw new Error(`two tables for ${E.label(k)}`);
    const was = old.cands.map(c => `${c.name} ${c.votes.toLocaleString('en-US')}`).join(', '), now = cands.map(c => `${c.name} ${c.votes.toLocaleString('en-US')}`).join(', ');
    notes.push({ y: E.y, text: `${E.label(k)}: recount figures used (${s.label.replace('South Dakota Secretary of State, ', '')}: ${now}); the canvass had ${was} (${old.s.label.replace('South Dakota Secretary of State, ', '')}).` });
  } else if (s.recount) throw new Error(`recount without a canvass table: ${E.label(k)}`);
  E.map.set(key, { k, cands, s });
}
function flush(E) {
  for (const { k, cands, s } of E.map.values()) for (const c of cands)
    b.add({ y: E.y, el: E.el, status: E.status, o: k.o, office: k.office, d: k.d == null ? null : k.d, jur: k.jur || null, runoff: E.runoff, primary: k.primary || null, mag: k.mag || magOf(k), name: c.name, party: c.party || (k.o !== 'b' && k.primary && PARTY[k.primary] ? k.primary : ''), votes: c.votes, src: { url: s.url, label: s.label } });
}

// ---------------------------------------------------------------- state canvass PDFs with a text layer
function canvass(E, file, s, { pages } = {}) {
  let n = 0; const how = s.recount ? 'recount Total row' : 'Total row';
  for (const t of T.tables(file, { pages })) {
    const r = T.finish(t);
    for (const x of r.multi || [r]) {
      const k = classify(x.heading);
      if (!k) throw new Error(`${E.y} ${path.basename(file)} p${t.pages}: unknown heading "${x.heading}"`);
      n++;
      if (/Primary/.test(E.el) && k.o !== 'b') {
        if (!x.party) throw new Error(`${E.label(k)}: primary table without a party`);
        if (Array.isArray(x.party)) {
          // two party primaries printed in one table: one contest per party
          for (const p of [...new Set(x.party)]) {
            const ix = x.party.map((q, i) => q === p ? i : -1).filter(i => i >= 0);
            table(E, { ...k, primary: PARTY[p] || p }, { cands: ix.map(i => x.cands[i]), rows: x.rows.map(r => ({ label: r.label, votes: ix.map(i => r.votes[i]) })), total: x.total && ix.map(i => x.total[i]) }, s, how);
          }
          continue;
        }
        k.primary = PARTY[x.party] || x.party;
      }
      table(E, k, x, s, how);
    }
  }
  if (!n) throw new Error(`${E.y}: no tables in ${file}`);
}

// ---------------------------------------------------------------- transcribed scans (CSV: page,office,district,county,values)
function transcribed(E, name, s, { recount = false } = {}) {
  const rows = csv(fs.readFileSync(local(ST, 'transcribed/' + name), 'utf8')).filter(r => r.length > 1 && !/^#/.test(r[0]) && r[0] !== 'page');
  // a table: an optional "@party" row (primaries), an "@names" row, county rows, a "Total" row
  const tabs = new Map(); let party = '';
  for (const [page, office, d, county, ...vals] of rows) {
    if (county === '@party') { party = vals[0]; continue; }
    const key = [office, d, party].join('|');
    if (!tabs.has(key)) tabs.set(key, { office, d, primary: party, cands: null, rows: [], total: null, pages: new Set() });
    const t = tabs.get(key); t.pages.add(page);
    if (county === 'Total') party = '';
    if (county === '@names') t.cands = vals.filter(v => v !== '').map(v => { const m = v.match(/^(.*?)\s*-\s*([A-Z]{2,4})$/); return m ? { name: m[1], party: m[2] } : { name: v, party: '' }; });
    else if (county === 'Total') t.total = vals.slice(0, t.cands.length).map(num);
    else t.rows.push({ label: county, votes: vals.slice(0, t.cands.length).map(v => v === '' ? 0 : num(v)) });
  }
  for (const t of tabs.values()) {
    const k = classify(t.office.replace(/^STATE SENATOR$/, 'State Senator ' + t.d).replace(/^STATE REPRESENTATIVE$/, 'State Representative ' + t.d).replace(/^(WEST|EAST) DAKOTA WATER DEVELOPMENT DISTRICT DIRECTOR$/, `$& ${t.d}`));
    if (!k) throw new Error(`${name}: unknown office ${t.office}`);
    if (t.primary) k.primary = t.primary;
    table(E, k, t, { ...s, recount }, recount ? 'recount Total row' : 'Total row');
  }
}

// recount documents read from scans/handwriting (CSV: doc,page,table,row,figures; candidate names in the "# columns:" line):
// the rows of one of its tables and that table's Total row
function recountCsv(E, name, tab, office, s) {
  const txt = fs.readFileSync(local(ST, 'transcribed/' + name), 'utf8');
  const names = /^# columns: doc,page,table,row,(.*)$/m.exec(txt)[1].split(',').map(v => { const m = v.match(/^(.*?)\s*-\s*([A-Z]{2,4})$/); return { name: m[1], party: m[2] }; });
  const rows = csv(txt).filter(r => r[2] === tab);
  if (!rows.length) throw new Error(`${name}: no table ${tab}`);
  const tot = rows.find(r => /^Totals?$/i.test(r[3]));
  table(E, classify(office), { cands: names, rows: rows.filter(r => r !== tot).map(r => ({ label: r[3], votes: r.slice(4).map(num) })), total: tot && tot.slice(4).map(num) }, { ...s, recount: true }, 'recount Total row');
}

// ---------------------------------------------------------------- 2016: the Official Election Returns booklet
// Read in content order (pdftotext -raw), where each table comes out whole: heading, candidate name lines ending in the
// party code, county rows, Total row (two-page tables repeat the "County" and name lines halfway, which are skipped).
const PCODE = 'REP|DEM|LIB|IND|CON|NON|GRN';
function names2016(lines, n, label) {
  if (sq(lines.join(' ')).toUpperCase() === 'YES NO') return [{ name: 'Yes', party: '' }, { name: 'No', party: '' }];
  const chunks = []; let cur = [];
  for (const l of lines) {
    const pieces = [...l.matchAll(new RegExp(`(.*?)\\s*-?\\s*\\b(${PCODE})\\b`, 'g'))];
    if (!pieces.length) { cur.push(l); continue; }
    pieces.forEach(p => { if (sq(p[1].replace(/-$/, ''))) cur.push(sq(p[1].replace(/-$/, ''))); chunks.push({ lines: cur, party: p[2] }); cur = []; });
  }
  if (cur.length) chunks.push({ lines: cur, party: '' });
  const split = ch => { const out = []; for (let i = 0; i < ch.lines.length; i++) { const l = ch.lines[i]; if (/\s/.test(l) || i + 1 >= ch.lines.length || /\s/.test(ch.lines[i + 1])) out.push(l); else { out.push(l + ' ' + ch.lines[i + 1]); i++; } } return out; };
  let extra = n - chunks.length;
  const cands = [];
  for (const ch of chunks) {
    let parts = [ch.lines.join(' ')];
    const w = ch.lines.length === 1 ? ch.lines[0].split(' ') : null;
    if (extra > 0 && w && w.length % (extra + 1) === 0) {
      // several names on one line ("Roger Solum Neal Tapio"): equal numbers of words each
      const k = w.length / (extra + 1); parts = [];
      for (let i = 0; i < w.length; i += k) parts.push(w.slice(i, i + k).join(' '));
      extra = 0;
    } else if (extra > 0 && ch.lines.length > 1) {
      const L = ch.lines;
      const pairs = L.length % 2 === 0 && L.length / 2 <= extra + 1 ? L.filter((_, i) => i % 2 === 0).map((l, i) => l + ' ' + L[2 * i + 1]) : null;
      parts = pairs && pairs.length > 1 ? pairs : L.length <= extra + 1 ? L : split(ch);
      if (parts.length - 1 > extra) throw new Error(`${label}: cannot split names ${L.join(' / ')}`);
      extra -= parts.length - 1;
    }
    parts.forEach((p, i) => cands.push({ name: sq(p), party: i === parts.length - 1 ? ch.party : '' }));
  }
  if (cands.length !== n) throw new Error(`${label}: ${cands.length} names for ${n} columns (${lines.join(' / ')})`);
  return cands.map(c => ({ ...c, name: c.name.replace(/(\w)- (?=\w)/g, '$1-') }));
}
function booklet2016(file, part) {
  const L = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split(/\r?\n/).map(s => s.replace(/\f/g, '').trim());
  const out = []; let cur = null, rec = false, party = null;
  const start = L.findIndex(l => part === 'general' ? /^2016 GENERAL ELECTION--Voter Registration/.test(l) : /^2016 PRIMARY ELECTION$/.test(l));
  const end = part === 'general' ? L.length : L.findIndex(l => /^2016 GENERAL ELECTION--Voter Registration/.test(l));
  for (let i = start; i < end; i++) {
    const l = L[i]; if (!l) continue;
    if (/^(Legislative District Recount|Recounts)$/.test(l)) { rec = true; continue; }
    if (/^2016 (GENERAL|PRIMARY) ELECTION$/.test(l)) continue;
    if (/^State Senate & State House of Representatives$|State Legislative Primaries$/.test(l)) rec = false;
    let pm = l.match(/^(Democratic|Republican) State Legislative Primaries$/); if (pm) { party = pm[1]; continue; }
    if ((pm = l.match(/--(Democratic|Republican) Party$/))) party = pm[1];
    // a ballot question's table can come before its "--Returns" heading: its "--Title & Explanation" heading opens it
    let h = classify(l.replace(/--Title & Explanation$/, ''));
    if (!h && (l === 'State' || l === 'State Senator' || l === 'State Representative') && i + 1 < end) {
      // a heading wrapped over lines: "State" / "Representative" / "District 25"
      let s = l, j = i + 1;
      if (l === 'State' && /^(Senator|Representative)$/.test(L[j])) s += ' ' + L[j++];
      if (/^District \w+$/.test(L[j])) { s += ' ' + L[j++]; h = classify(s); if (h) i = j - 1; }
      else if (s !== l) { h = { ...classify(s + ' 0'), d: undefined }; i = j - 1; }
      else if (l !== 'State') h = { ...classify(l + ' 0'), d: undefined };
    }
    if (h && (h.o === 'u' || h.o === 'l') && h.d === undefined) { const m = (L[i + 1] || '').match(/^District (\w+)$/); if (m) { h = classify(`${h.office} ${m[1]}`); i++; } }
    if (!h && /^West Dakota Water Development District Director$/.test(l)) { const m = (L[i + 1] === 'County' ? L[i + 3] : L[i + 1] || '').match(/^West Dakota WDD (\d+)$/); if (m) { h = classify(`West Dakota Water Development District WDD ${m[1]}`); i += L[i + 1] === 'County' ? 3 : 1; } }
    if (h) { cur = { c: { ...h, d: h.d === undefined ? (/[ul]/.test(h.o) ? '?' : null) : h.d }, names: [], rows: [], rec: rec && /[ul]/.test(h.o), party }; if (/^Presidential|^Delegates/.test(l)) cur.c.primary = party; continue; }
    if (!cur || l === 'County' || /^West Dakota WDD \d+$/.test(l) || /^(Democratic|Republican)$/.test(l)) { if (cur && /^(Democratic|Republican)$/.test(l) && !cur.rows.length) cur.party = l; continue; }
    if (/^County /i.test(l) && !cur.rows.length) { cur.names = [l.slice(7)]; cur.ready = true; continue; }
    const m = l.match(/^(.*[A-Za-z].*?) ((?:[\d,]+ ?)+)$/);
    if (m && cur.c.o === 'b' && !cur.ready) continue; // explanation text, not a row
    if (!m) { if (!cur.rows.length) cur.names.push(l); continue; }
    const vals = m[2].trim().split(' ').map(num);
    if (m[1] !== 'Total') { cur.rows.push({ label: m[1], votes: vals }); continue; }
    cur.total = vals;
    cur.cands = names2016(cur.names, vals.length, `2016 ${part} ${cur.c.office} ${cur.c.d}`);
    for (const r of cur.rows) if (r.votes.length !== vals.length) throw new Error(`2016 ${cur.c.office} ${cur.c.d}: row ${r.label} has ${r.votes.length} values`);
    out.push(cur); cur = null;
  }
  // a Senate table printed without its district number: the district whose House table(s) cover the same counties
  const set = t => t.rows.map(r => r.label).sort().join('|'), house = new Map();
  for (const t of out) if (t.c.o === 'l' && t.c.d !== '?') { const d = t.c.d.replace(/[AB]$/i, ''); house.set(d, [...new Set([...(house.get(d) || '').split('|').filter(Boolean), ...t.rows.map(r => r.label)])].sort().join('|')); }
  for (const t of out) if (t.c.d === '?') {
    const ds = [...house].filter(([, s]) => s === set(t)).map(([d]) => d).filter(d => !out.some(x => x.c.o === t.c.o && x.c.d === d && x.party === t.party));
    if (ds.length !== 1) throw new Error(`2016 ${part}: cannot place a ${t.c.office} table without a district (${set(t)}): ${ds}`);
    t.c.d = ds[0];
  }
  return out;
}

// ================================================================= elections
// 2016 Primary Election (June 7, 2016) and General Election (Nov 8, 2016): the returns booklet
{
  const url = A + 'Prior%20to%202026/ElectionReturns2016_Web.pdf';
  const f = get(ST, url);
  const s = src(2016, url, '2016 Official Election Returns and Registration Figures');
  for (const [part, el] of [['general', '2016 General Election']]) {
    const E = election(2016, el);
    for (const t of booklet2016(f, part)) {
      const k = { ...t.c };
      if (part === 'primary' && k.o !== 'b') k.primary = t.party;
      table(E, k, { cands: t.cands, rows: t.rows, total: t.total }, t.rec ? { ...s, recount: true } : s, t.rec ? 'recount Total row' : 'Total row');
    }
    flush(E);
  }
}

// 2016 Primary Election (June 7, 2016): the certified canvass (scanned) and its recount canvass, read from the page images
{
  const E = election(2016, '2016 Primary Election');
  transcribed(E, '2016_primary_canvass.csv', src(2016, A + '2016%20Assets/2016PrimaryElectionOfficialResultsCanvas.pdf', '2016 Primary Election Official Results State Canvass (scanned; read from the page images)'));
  transcribed(E, '2016_primary_recount_canvass.csv', src(2016, A + '2016%20Assets/2016PrimaryElectionOfficalStateCanvassofLegislativeDistricts1630Recount.pdf', '2016 Primary Election Official State Canvass of Legislative Districts 16 and 30 Recounts (scanned; read from the page image)'), { recount: true });
  notes.push({ y: 2016, text: 'Read from the scanned 2016 Primary Election Official Results State Canvass and the scanned recount canvass of House Districts 16 and 30.' });
  flush(E);
}

// 2018 General Election (Nov 6, 2018): the certified state canvass is scanned; read from the page images
{
  const E = election(2018, '2018 General Election');
  transcribed(E, '2018_general_canvass.csv', src(2018, A + '2018%20Assets/2018GeneralElectionCanvassPDF.pdf', '2018 General Election Official Results State Canvass (scanned; read from the page images)'));
  // recounts of Senate 12 and House 9, 25, 27 (State Board of Canvassers recount canvass, scanned)
  transcribed(E, '2018_general_recount_canvass.csv', src(2018, A + '2018%20Assets/2018GeneralElectionStateCanvassRecountwithCertificate.pdf', '2018 General Election Official Results State Canvass - Recount (scanned; read from the page image)'), { recount: true });
  notes.push({ y: 2018, text: 'Read from the scanned 2018 General Election Official Results State Canvass and the scanned 2018 recount canvass.' });
  flush(E);
}

// text-layer state canvasses: [year, election, url, label, recount url, recount label]
const CANVASS = [
  [2018, '2018 Primary Election', A + 'Prior%20to%202026/OfficialStateCanvass2018PrimaryElection.pdf', '2018 Primary Election Official Results State Canvass'],
  [2020, '2020 Primary Election', A + '2020%20Assests/2020PrimaryStateCanvassReportandCertificate.pdf', '2020 Primary Election Official Results State Canvass'],
  [2020, '2020 General Election', A + '2020%20Assests/2020GeneralStateCanvassFinal%26Certificate.pdf', '2020 General Election Official State Canvass Results'],
  [2022, '2022 Primary Election', A + '2022%20Assets/2022PrimaryStateCanvassReport.pdf', '2022 Primary Election Official State Canvass Results',
    A + '2022%20Assets/2022PrimaryStateCanvassRecountReport.pdf', '2022 Primary Election Official State Recount Canvass Results'],
  [2022, '2022 General Election', A + '2022%20Assets/2022Generalcanvassreport.pdf', '2022 General Election Official State Canvass Results',
    A + '2022%20Assets/2022GeneralStateCanvassRecountReport.pdf', '2022 General Election Official State Recount Canvass Results'],
  [2024, '2024 Primary Election', A + '2024%20Assets/2024PrimaryStateCanvass%26Cert.pdf', '2024 Primary Election State Canvass and Certificate',
    A + '2024%20Assets/RecountCanvassPrimary/Primary2024StateRECOUNTCanvass%26Cert.pdf', '2024 Primary Election State Recount Canvass and Certificate'],
  [2024, '2024 General Election', A + '2024%20Assets/Recount-Canvass-and-Canvass-Docs-General/2024GeneralElectionCanvassWithCert.pdf', '2024 General Election Canvass and Certificate'],
];
const ELECTIONS = new Map();
for (const [y, el, url, label, rurl, rlabel] of CANVASS) {
  const E = election(y, el); ELECTIONS.set(el, E);
  canvass(E, get(ST, url), src(y, url, label));
  if (rurl) canvass(E, get(ST, rurl), { ...src(y, rurl, rlabel), recount: true });
}
// recounts printed only as scans / handwritten county certificates
transcribed(ELECTIONS.get('2020 Primary Election'), '2020_primary_recount_canvass.csv', src(2020, A + 'Prior%20to%202026/SWRecountCertificateandResultsPrimary2020.pdf', '2020 Primary Election Official Results State Canvass - Recount (scanned; read from the page image)'), { recount: true });
notes.push({ y: 2020, text: 'Primary recounts of Senate District 17 and House Districts 6, 9, 19 and 30 read from the scanned 2020 Primary Election State Canvass - Recount.' });
recountCsv(ELECTIONS.get('2020 General Election'), '2020_general_recount_hd12.csv', 'state recount', 'State Representative 12',
  src(2020, A + '2020%20Assests/2020_GenEleRecount_Dist12StateCert.pdf', '2020 General Election Official Results State Canvass - Recount, House District 12 (scanned; read from the page image)'));
notes.push({ y: 2020, text: 'House District 12 recount read from the scanned State Board of Canvassers recount canvass (2020_GenEleRecount_Dist12StateCert.pdf); it agrees with the Lincoln and Minnehaha county recount certificates.' });
recountCsv(ELECTIONS.get('2024 General Election'), '2024_general_recount_hd15.csv', 'recount',
  'State Representative 15', src(2024, A + '2024%20Assets/Recount-Canvass-and-Canvass-Docs-General/Minnehaha-Original-Recount.pdf', '2024 General Election Minnehaha County Recount, House District 15 (scanned; read from the page images)'));
sources[2024].push({ label: 'South Dakota Secretary of State, 2024 General Election State Recount Certificate', url: A + '2024%20Assets/Recount-Canvass-and-Canvass-Docs-General/Recount-Certificate.pdf' });
notes.push({ y: 2024, text: 'House District 15 recount read from the scanned Minnehaha County recount (Minnehaha-Original-Recount.pdf), certified by the State Board of Canvassers on Nov 22, 2024 (Recount-Certificate.pdf, which prints no figures).' });

for (const E of ELECTIONS.values()) flush(E);

// 2026 Primary Election (June 2, 2026): the certified state canvass is scanned
{
  const E = election(2026, '2026 Primary Election');
  transcribed(E, '2026_primary_canvass.csv', src(2026, U26 + 'Primary/State%20Canvass%20and%20Certificate.pdf', '2026 Primary Election State Canvass and Certificate (scanned; read from the page images)'));
  notes.push({ y: 2026, text: 'Primary election read from the scanned 2026 Primary Election State Canvass and Certificate.' });
  flush(E);
}
// 2026 Primary Runoff Election (July 28, 2026), Republican primary for Governor: the certified state canvass is scanned
{
  const E = election(2026, '2026 Primary Runoff Election', { runoff: true });
  transcribed(E, '2026_runoff_canvass.csv', src(2026, U26 + 'Runoff/State%20Canvass%20and%20Certificate.pdf', '2026 Run-Off State Canvass and Certificate (scanned; read from the page images)'));
  notes.push({ y: 2026, text: 'Primary runoff read from the scanned 2026 Run-Off State Canvass. A handwritten note beside Brown County reads "Canvass 3,962 + 1 provisional = 3,963" for Larry Rhoden; the printed 3,963 is used.' });
  flush(E);
}
// 2026 General Election (Nov 3, 2026): the certified state canvass is scanned
{
  const E = election(2026, '2026 General Election');
  transcribed(E, '2026_general_canvass.csv', src(2026, U26 + 'General/2026GeneralElectionStateCanvassandCertificate.pdf', '2026 General Election State Canvass and Certificate (scanned; read from the page images)'));
  notes.push({ y: 2026, text: 'General election read from the scanned 2026 General Election State Canvass and Certificate.' });
  flush(E);
}

// 2026 local contests (county, municipal, school, conservation district, party precinct offices and local questions):
// the certified county canvasses are scanned; the Secretary of State's election-night county exports (one workbook per
// county, one sheet per contest, precinct rows and a TOTALS row, labeled "Unofficial") are shipped as unofficial.
// Heading as printed: office / jurisdiction / district within it. A contest on several counties' ballots is one contest.
function enrLocal(eid, el) {
  const url = `https://electionresults.sd.gov/Default.aspx?eid=${eid}`;
  const s = src(2026, url, `${el} Unofficial Results, county exports (electionresults.sd.gov)`);
  const E = election(2026, el, { status: 'unofficial' });
  const dir = local(ST, 'enr/' + eid), tabs = new Map();
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.xlsx') && !/Export/.test(f)).sort()) {
    const county = f.replace(/\.xlsx$/, '');
    for (const [sheet, rows] of Object.entries(xlsx(path.join(dir, f)))) {
      const hi = rows.findIndex(r => r[1] === 'Precinct');
      if (hi < 0) throw new Error(`${eid}/${f} ${sheet}: no Precinct header`);
      const lines = String(rows[hi][0]).split(/\r?\n/).map(sq).filter(Boolean);
      if (classify(lines.join(' ')) || classify(lines[0]) || /^(United States|State (Senator|Representative))/.test(lines[0])) continue; // state contests: the state canvass
      const party = (sheet.match(/^(REP|DEM|LIB|NON)/) || [])[1] || '';
      const names = rows[hi].slice(2).map(v => sq(v).replace(/(\w)"(\w)/g, "$1'$2")).filter(Boolean); // the export writes O'Brien as O"Brien
      const key = [sheet.replace(/^(REP|DEM|LIB|NON)/, '').match(/^\d+/)[0], lines.join('|'), party].join('#');
      if (!tabs.has(key)) tabs.set(key, { lines, party, names, rows: [], counties: [] });
      const t = tabs.get(key);
      if (t.names.join('|') !== names.join('|')) throw new Error(`${eid} ${lines[0]}: candidates differ in ${county}`);
      const prec = rows.slice(hi + 1).filter(r => r[1] && r[1] !== 'TOTALS').map(r => ({ label: `${county}: ${sq(r[1])}`, votes: r.slice(2, 2 + names.length).map(num) }));
      const tot = rows.find(r => r[1] === 'TOTALS');
      t.rows.push(...prec); t.counties.push({ county, prec, tot: tot && tot.slice(2, 2 + names.length).map(num) });
    }
  }
  for (const t of tabs.values()) {
    const yn = t.names.every(n => /^(Yes|No|For|Against)$/i.test(n));
    const m = t.lines[0].match(/^(.*?)\s*:\s*(.*)$/);
    const k = yn ? { o: 'b', office: (m && m[1]) || 'Question', jur: t.lines[1] || null, d: t.lines[0] }
      : { o: 'k', office: t.lines[0], jur: t.lines[1] || null, d: t.lines.slice(2).join(' ') || null };
    if (t.party && t.party !== 'NON' && k.o !== 'b') k.primary = PARTY[{ REP: 'Republican', DEM: 'Democratic', LIB: 'Libertarian' }[t.party]];
    const cands = t.names.map(n => ({ name: n, party: t.party === 'NON' ? 'NON' : '' }));
    // each county's precinct rows against that county's TOTALS row
    for (const c of t.counties) if (c.tot) cands.forEach((x, i) => checks.push({ what: `${E.label(k)} ${x.name} (${c.county} County TOTALS row)`, ours: c.prec.reduce((a, r) => a + (r.votes[i] || 0), 0), official: c.tot[i] }));
    table(E, k, { cands, rows: t.rows, total: null }, s);
  }
  notes.push({ y: 2026, text: `${el}: county, municipal, school, conservation district and party precinct contests and local questions are from the Secretary of State's election-night county exports, labeled unofficial; the certified county canvasses are scanned.` });
  flush(E);
}
enrLocal(773, '2026 Primary Election');
enrLocal(774, '2026 General Election');

// county canvass abstracts with a text layer (2018 general "Combined Returns", 2020 primary county canvasses, 2022 general
// precinct canvass): each county's certified abstract prints every contest on its ballot, precinct rows and a Total row. The
// state contests come from the state canvass; every other table here (county, municipal, school, conservation district,
// party precinct offices, local questions) is a local contest. A contest on several counties' ballots is one contest, each
// county's precinct rows checked against that county's Total row. Tables whose text layer does not give one whole table
// (two contests printed side by side as one, a table continued onto another panel, a heading or names lost) are listed in
// the need file for reading from the page images.
const COUNTY_OFFICE = /^(County [A-Z][\w/ ]*?|Sheriff|States Attorney|State's Attorney|Register of Deeds|Coroner|Precinct Committee(wo)?man|Delegates to State Convention|Conservation District Supervisor)(?= |$)/i;
const OTHER_OFFICE = /^(School Board Member|School Area Board Member|City Council Member( At Large \w)?|City Commissioner|Alderman|Mayor|Trustee|Board Supervisor|Township Supervisor|Water Project District Director|Sanitary District Trustee|Road District Supervisor)(?= |$)/i;
const STATEISH = /^(United States|President|Presidential|Governor|Lieutenant|Secretary of State|Attorney General|State\b|Commissioner of School|Public Utilities|Constitutional Amendment|Initiated|Referred Law|Judge of the Circuit|Supreme Court|(West|East) Dakota Water|Delegates to (the )?(National|Support))/i;
const needCounty = [];
function countyDocs(el, files) {
  const E = election(+el.slice(0, 4), el), tabs = new Map();
  const ctx = ls => { for (const l of ls) { const m = l.s.map(s => s.t).join(' ').trim().match(/^([A-Z][A-Za-z .]+?) County$/); if (m) return { county: m[1] }; } return {}; };
  for (const [url, label] of files) {
    const file = local(ST, path.basename(decodeURIComponent(url)));
    const s = src(E.y, url, label);
    for (const t of T.tables(file, { ctx })) {
      for (const x of (r => r.multi || [r])(T.finish(t))) {
        // a hyphenated word wrapped at the hyphen ("Ward-" / "001") comes out as "Ward- 001"
        const h = sq(x.heading).replace(/(\w)- (?=\w)/g, '$1-'), names = x.cands.map(c => sq(c.name)), all = h + ' ' + names.join(' ');
        if (/Canvassers|hereby|RECEIVED|certify|Auditor South Dakota/i.test(all)) continue; // the signed certificate page
        if (!h && !names.some(Boolean)) continue; // the second panel of a table continued from the previous one
        if (classify(h) || STATEISH.test(h)) continue; // state contests: the state canvass
        const county = t.ctx.county;
        const merged = (h.match(/County Commissioner|School Board Member|Alderman|Precinct Committee|City Council/gi) || []).length > 1;
        const ok = county && h && !merged && x.total && x.total.length === names.length && x.rows.length && names.every(n => n && /[a-z]/i.test(n) && !/Precinct|Nonpartisan|Representati|Republican|Democratic/.test(n));
        if (!ok) { needCounty.push({ election: el, file: path.basename(file), page: t.pages.join(','), county: county || null, heading: h || null, columns: names.length }); continue; }
        const yn = names.every(n => /^(Yes|No|For|Against)$/i.test(n));
        const q = h.match(/^(.*?)\s*:\s*(.*)$/);
        let k;
        if (yn) k = { o: 'b', office: (q && q[1]) || 'Question', jur: county, d: h };
        else {
          const m = h.match(COUNTY_OFFICE) || h.match(OTHER_OFFICE), rest = m ? sq(h.slice(m[0].length)) : '';
          k = !m ? { o: 'k', office: h, jur: county, d: null }
            : COUNTY_OFFICE.test(h) && !/^Conservation/i.test(h) ? { o: 'k', office: m[0], jur: county, d: rest || null }
            : { o: 'k', office: m[0], jur: rest || county, d: null };
        }
        if (/Primary/.test(el) && !yn && /^(Republican|Democratic|Libertarian)$/.test(x.party)) k.primary = x.party;
        const key = E.key(k);
        if (!tabs.has(key)) tabs.set(key, { k, names, parties: x.cands.map(c => c.party), rows: [], counties: [], s });
        const T2 = tabs.get(key);
        if (T2.names.map(ns).join('|') !== names.map(ns).join('|')) { needCounty.push({ election: el, file: path.basename(file), page: t.pages.join(','), county, heading: h, columns: names.length, why: 'candidates differ from the same contest in another county' }); continue; }
        T2.rows.push(...x.rows.map(r => ({ label: `${county}: ${r.label}`, votes: r.votes })));
        T2.counties.push({ county, rows: x.rows, total: x.total });
      }
    }
  }
  for (const t of tabs.values()) {
    for (const c of t.counties) t.names.forEach((n, i) => checks.push({ what: `${E.label(t.k)} ${n} (${c.county} County Total row)`, ours: c.rows.reduce((a, r) => a + (r.votes[i] || 0), 0), official: c.total[i] }));
    table(E, t.k, { cands: t.names.map((n, i) => ({ name: n, party: t.parties[i] || '' })), rows: t.rows, total: null }, t.s);
  }
  flush(E);
}
const AS = 'https://sdsos.gov/elections-voting/assets/';
countyDocs('2018 General Election', [
  [AS + 'Archive/Archive%20County/Aurora-DavisonCombinedReturns.pdf', '2018 General Election county canvass abstracts, Aurora-Davison'],
  [AS + 'Archive/Archive%20County/Day-HutchinsonCombinedReturns.pdf', '2018 General Election county canvass abstracts, Day-Hutchinson'],
  [AS + 'Archive/Prior%20to%202026/Hyde-MinerCombinedReturns.pdf', '2018 General Election county canvass abstracts, Hyde-Miner'],
  [AS + 'CountyDocuments/Minnehaha-ZiebachCombinedReturns.pdf', '2018 General Election county canvass abstracts, Minnehaha-Ziebach'],
]);
countyDocs('2020 Primary Election', [
  [AS + 'Archive/Archive%20County/Aurora_Clark.pdf', '2020 Primary Election county canvasses, Aurora-Clark'],
  [AS + 'Archive/Archive%20County/Clay_Faulk.pdf', '2020 Primary Election county canvasses, Clay-Faulk'],
  [AS + 'Archive/Prior%20to%202026/Grant_Lyman.pdf', '2020 Primary Election county canvasses, Grant-Lyman'],
  [AS + 'CountyDocuments/Marshall_Ziebach.pdf', '2020 Primary Election county canvasses, Marshall-Ziebach'],
]);
countyDocs('2022 General Election', [[A + '2022%20Assets/2022PrecintCanvass.pdf', '2022 General Election precinct canvass (county abstracts)']]);
for (const y of [2018, 2020, 2022]) notes.push({ y, text: `Local contests (county, municipal, school, conservation district, party precinct offices and local questions) are read from the county canvass abstracts the Secretary of State publishes for this election.` });
// county canvass tables still to be read from the page images (raw folder, beside the files)
fs.writeFileSync(path.join(RAW, ST, 'county-tables-to-read.json'), JSON.stringify(needCounty, null, 1));
console.log('county canvass tables to read from the page images:', needCounty.length);

write(ST, { authority: 'South Dakota Secretary of State (State Board of Canvassers)', sources, contests: b.contests(), checks, notes });
