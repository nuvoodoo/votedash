'use strict';
// Delaware Department of Elections: every result the department publishes for 2016-2026, every contest in each file.
// Elections are discovered from the department's own index pages (election_archive.html, results.html) and named as
// the archive's "Election Name" column prints them.
// - 2016, 2018 generals and primaries, 2016 presidential primary, 2016-2017 special elections: "Statewide Results By
//   Election District" (stwres.txt, semicolon report) summed per candidate; full names, parties and the office order
//   from the same election's office summary (election.txt). Checks: each candidate's summed total against the report's
//   own "Cand Tot" row and against the office summary.
// - 2020-2024 generals and primaries, 2020 presidential primary: report pages /reports/{ID}.html, "By Election District"
//   tables. Checks: candidate totals against the department's results CSV /reports/{ID}.csv.
// - 2026 general and primary: the results pages' own data files /results/enr/Election_ByElectionDistrict_ID_{ID}.json,
//   status as the data labels it ("Results Type"). Checks: against Election_StatewideResults_ID_{ID}.json and the
//   department's open-data results CSV (data.delaware.gov 4hbv-7brf).
// - 2022-2025 special elections: the department's official results PDFs (text) / a scanned PDF transcribed to CSV.
// - 2022 State Representative District 21: Board of Canvass recount order (scanned PDF, transcribed) supersedes the
//   canvass figures in the report page.
// - School board elections and school referenda: the department's school results PDFs (see the SCHOOL section).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, text, csv, num, builder, write } = require('../lib');
const st = 'DE', BASE = 'https://elections.delaware.gov';
const b = builder(st), checks = [], sources = {}, notes = [];
const clean = s => String(s == null ? '' : s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const addSrc = (y, label, url) => { const a = sources[y] ||= []; if (!a.some(s => s.url === url && s.label === label)) a.push({ label, url }); return { url, label }; };
const check = (what, ours, official) => checks.push({ what, ours, official });
// "DEMOCRATIC PARTY" / "Democratic Party" / "Democratic" -> "Democratic" (the primary's party as printed, without "Party")
const partyName = p => clean(p).replace(/\s+party$/i, '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

// ---------- election names, as the department's archive prints them ----------
const ARCH = text(get(st, BASE + '/elections/election_archive.html', 'idx/election_archive.html'));
const ARCH_ROWS = [...ARCH.matchAll(/<td data-label="Election Date">([^<]*)<\/td>\s*<td [^>]*data-label="Election Name">((?:[^<]|<br\s*\/?>)*)<\/td>\s*<td data-label="Results">([\s\S]*?)<\/td>/g)].map(m => ({ date: clean(m[1]), name: clean(m[2].replace(/<br\s*\/?>/g, ' ')), html: m[3] }));
const elOf = frag => { const r = ARCH_ROWS.find(r => r.html.includes(frag)); if (!r) throw new Error('not in election archive: ' + frag); return r.name; };

// ---------- contest classification ----------
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|INSURANCE COMMISSIONER|ATTORNEY GENERAL|STATE TREASURER|AUDITOR OF ACCOUNTS)$/;
const PREFIX = [[/^(NCC|NC|NEW CASTLE COUNTY)\s+/, 'New Castle County'], [/^(KC|KENT COUNTY)\s+/, 'Kent County'], [/^(SC|SUSSEX COUNTY)\s+/, 'Sussex County'], [/^(WILM CITY|WILMINGTON CITY|CITY OF WILMINGTON)\s+/, 'City of Wilmington']];
// Seats: the department's results page (results.html, "Undervotes" note) prints "Wilmington City Council At Large, where a
// voter may vote for up to three (3) candidates". Verified against the page below.
const RESULTS_PAGE = text(get(st, BASE + '/results/', 'idx/results.html'));
if (!/Wilmington City Council At Large, where a voter may vote for up to three \(3\) candidates/.test(RESULTS_PAGE)) throw new Error('results.html at-large seat note changed');
let EDMAP = null; // election district (2011 plan, used 2012-2020) -> county / Wilmington, built from the 2020 general report
function classify(title, eds) {
  const t = clean(title).toUpperCase(); let m;
  if (/^PRESIDENT( AND VICE PRESIDENT)?$|^(UNITED STATES SENATOR|U\.S\. SENATOR)$|^(U\.S\. )?REPRESENTATIVE IN CONGRESS$/.test(t)) return { o: 'f', office: t, d: null };
  if (EXEC.test(t)) return { o: 'x', office: t, d: null };
  if ((m = /^STATE SENATOR DISTRICT (\d+)$/.exec(t))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = /^STATE REPRESENTATIVE DISTRICT (\d+)$/.exec(t))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  // county and City of Wilmington offices (k)
  let jur = null, rest = t;
  for (const [re, j] of PREFIX) if (re.test(t)) { jur = j; rest = t.replace(re, ''); break; }
  if (jur && jur !== 'City of Wilmington' && /^(COUNCIL|EXECUTIVE)\b/.test(rest)) rest = 'COUNTY ' + rest;
  if (jur === 'City of Wilmington' && /^(COUNCIL|TREASURER)\b/.test(rest)) rest = 'CITY ' + rest;
  rest = rest.replace(/\s+(MEMBER\s+)?AT[ -]LARGE$/, ' AT-LARGE').replace(/^(\d+)(ST|ND|RD|TH) LEVY COURT DISTRICT$/, 'LEVY COURT DISTRICT $1');
  let d = null; if ((m = /^(.*) DISTRICT (\d+)$/.exec(rest))) { rest = m[1]; d = m[2]; }
  if (!jur) {
    // Levy Court is Kent County's: the department's own 2022/2024 general reports print "KC Levy Court ..." /
    // "Kent County Levy Court ..."; Mayor/City offices are the City of Wilmington's ("Wilm City ...", "City of Wilmington ...").
    if (/^LEVY COURT/.test(rest)) jur = 'Kent County';
    else if (/^(MAYOR|CITY |PRESIDENT OF CITY COUNCIL)/.test(rest)) jur = 'City of Wilmington';
    else if (eds && EDMAP) {
      // an election district missing from the 2020 report takes its representative district's county when every mapped
      // election district of that representative district lies in one county
      const byRd = e => { const s = new Set([...EDMAP.county].filter(([k]) => k.slice(0, 2) === e.slice(0, 2)).map(([, v]) => v)); return s.size === 1 ? [...s][0] : undefined; };
      const c = new Set([...eds].map(e => EDMAP.county.get(e) || byRd(e)));
      if (c.size !== 1 || c.has(undefined)) throw new Error(`${t}: election districts span ${[...c].join(',')}`);
      jur = [...c][0];
    } else throw new Error('no jurisdiction for ' + t);
  }
  if (jur === 'City of Wilmington' && eds && EDMAP && [...eds].some(e => !EDMAP.wilm.has(e))) throw new Error(`${t}: districts outside Wilmington`);
  return { o: 'k', office: rest, d, jur, mag: rest === 'CITY COUNCIL AT-LARGE' && jur === 'City of Wilmington' ? 3 : 1 };
}
const ckey = (c, primary) => [c.o, c.office, c.d, c.jur, primary].join('|');

// ---------- report pages (/reports/{ID}.html): "By Election District" tables ----------
function htmlReport(file) {
  const h = text(file);
  const a = h.indexOf('id="byelectiondist"'); if (a < 0) throw new Error('no byelectiondist in ' + file);
  const ends = ['id="bycounty"', 'id="bycountyw"', 'id="statewide"', 'id="byrepdist"'].map(x => h.indexOf(x, a + 10)).filter(x => x > a);
  const part = h.slice(a, ends.length ? Math.min(...ends) : undefined);
  const rows = []; let title = null, party = null, ed = null;
  for (const m of part.matchAll(/<h3 class="contest-title[^"]*">([^<]*)<\/h3>|<h4 class="electiondistrict-title[^"]*">([^<]*)<\/h4>|<h4 class="party-Name[^"]*">([^<]*)<\/h4>|<table[^>]*>([\s\S]*?)<\/table>/g)) {
    if (m[1] != null) { title = clean(m[1]); party = null; ed = null; continue; }
    if (m[2] != null) { ed = (/(\d\d-\d\d)/.exec(m[2]) || [])[1]; party = null; if (!ed) throw new Error('ed title ' + m[2]); continue; }
    if (m[3] != null) { party = clean(m[3]); continue; }
    const th = [...m[4].matchAll(/<th>([^<]*)<\/th>/g)].map(x => clean(x[1]));
    const iN = th.indexOf('Candidate'), iP = th.indexOf('Party'), iT = th.indexOf('Total Votes');
    if (iN < 0 || iT < 0) throw new Error(`${file}: table header ${th.join('|')}`);
    for (const r of m[4].matchAll(/<tr>\s*(<td[\s\S]*?)<\/tr>/g)) {
      const td = [...r[1].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(x => x[1]);
      rows.push({ title, ed, name: clean(td[iN]), party: iP >= 0 ? clean(td[iP]) : party, v: num(td[iT]) });
    }
  }
  return rows;
}
// the department's results CSV: office, candidatename, partyname, totalvotessum
function resultsCsv(file, electionname) {
  const rows = csv(text(file)), hd = rows[0], I = k => hd.indexOf(k);
  return rows.slice(1).filter(r => r.length >= hd.length && (!electionname || r[I('electionname')] === electionname))
    .map(r => ({ title: clean(r[I('office')]), name: clean(r[I('candidatename')]), party: clean(r[I('partyname')]), v: num(r[I('totalvotessum')]) }));
}
// sum unit rows into contests, add them, and compare with official totals (rows of { title, name, party, v })
function importUnits({ y, el, status, rows, primary, src, official, offLabel, superseded = new Set(), sp = false }) {
  const ours = new Map();
  for (const r of rows) {
    const c = classify(r.title);
    const pr = primary ? partyName(r.party) : null;
    const k = ckey(c, pr) + '|' + r.name;
    ours.set(k, (ours.get(k) || 0) + r.v);
    if (superseded.has(ckey(c, pr))) continue;
    b.add({ y, el, status, o: c.o, office: c.office, d: c.d, jur: c.jur, mag: c.mag, sp, primary: pr, name: r.name, party: r.party, votes: r.v, src });
  }
  if (!official) return ours;
  const off = new Map();
  for (const r of official) { const c = classify(r.title); const k = ckey(c, primary ? partyName(r.party) : null) + '|' + r.name; off.set(k, (off.get(k) || 0) + r.v); }
  for (const k of new Set([...ours.keys(), ...off.keys()])) check(`${y} ${el} ${k} vs ${offLabel}`, ours.has(k) ? ours.get(k) : null, off.has(k) ? off.get(k) : null);
  return ours;
}

// ---------- ED map from the 2020 general report (2011 election-district plan) ----------
{
  const rows = htmlReport(get(st, BASE + '/reports/GE2020.html'));
  const county = new Map(), wilm = new Set();
  const CW = { 'NCC CLERK OF THE PEACE': 'New Castle County', 'KC CLERK OF THE PEACE': 'Kent County', 'SC CLERK OF THE PEACE': 'Sussex County' };
  for (const r of rows) {
    const t = r.title.toUpperCase();
    if (CW[t]) { if (county.has(r.ed) && county.get(r.ed) !== CW[t]) throw new Error('ED in two counties ' + r.ed); county.set(r.ed, CW[t]); }
    if (t === 'WILM CITY MAYOR') wilm.add(r.ed);
  }
  EDMAP = { county, wilm };
}

// ---------- stwres.txt + election.txt elections (2016-2018) ----------
function txtElection({ y, dir, el, primary, sp = false }) {
  const base = `${BASE}/elections/resultsarchive/elect${String(y).slice(2)}/${dir}/data/`;
  const pre = dir.startsWith(`elect${String(y).slice(2)}_general`) ? `${y}_` : `${dir}_`;
  const src = addSrc(y, `Delaware Department of Elections, ${el}, Official Results, Statewide Results By Election District`, base + 'stwres.txt');
  addSrc(y, `Delaware Department of Elections, ${el}, Official Results by office`, base + 'election.txt');
  const sumTxt = text(get(st, base + 'election.txt', pre + 'election.txt'));
  if (!/Official Results/.test(sumTxt)) throw new Error(el + ': not labeled official');
  // office summary in printed order: [{ office, cands: [{ name, party, total }] }]
  const summary = []; let cur = null, party = '';
  for (const l of sumTxt.split(/\r?\n/)) {
    const f = l.split(';').map(s => s.trim());
    if (/Districts Reported/.test(f[1] || '')) { summary.push(cur = { office: f[0], cands: [] }); party = ''; continue; }
    if (!cur) continue;
    if (f.length >= 5 && f[1] === '' && !f[2] && /^[A-Z .'-]+$/.test(f[0])) { party = f[0]; continue; }
    if (f.length >= 5 && /^\d+$/.test(f[3])) cur.cands.push({ name: f[0], party, total: +f[3] });
  }
  // stwres: contests in order; each RD block = title line + header(s); wrapped candidate groups repeat the header
  const lines = text(get(st, base + 'stwres.txt', pre + 'stwres.txt')).split(/\r?\n/);
  if (!/Official Election Results/.test(lines.slice(0, 3).join(' '))) throw new Error(el + ': stwres not labeled official');
  const contests = []; let c = null, group = null, closed = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], f = l.split(';').map(s => s.trim());
    if (/^District;Total;/.test(l)) {
      const titled = /^[^;]+;\s*$/.test(lines[i - 1]) && !/^(RD Tot|Cand Tot)/.test(lines[i - 1]);
      if (titled) {
        const title = lines[i - 1].replace(/;\s*$/, '').trim();
        if (!c || closed || c.title !== title) { contests.push(c = { title, cands: [], eds: new Set() }); closed = false; }
      }
      const parties = lines[i + 1].split(';').map(s => s.trim());
      group = [];
      for (let k = 2; k < f.length; k += 3) {
        if (!f[k] || f[k] === 'TOTAL') continue; // presidential primary: "TOTAL" = a party's total column, not a candidate
        const id = f[k] + '|' + (parties[k] || '');
        let e = c.cands.find(x => x.id === id); if (!e) c.cands.push(e = { id, hdr: f[k], v: 0, candTot: null });
        group.push({ e, col: k + 2 });
      }
      i += 2; continue;
    }
    if (!group) continue;
    // stwres prints the election district as ED-RD ("08-41" = election district 8 of representative district 41); the
    // report pages print RD-ED ("Election District 41-08")
    if (/^\d\d-\d\d$/.test(f[0])) { c.eds.add(f[0].slice(3) + '-' + f[0].slice(0, 2)); for (const g of group) g.e.v += num(f[g.col] || 0) || 0; }
    else if (f[0] === 'Cand Tot') { for (const g of group) g.e.candTot = num(f[g.col]); closed = true; }
  }
  const seen = {};
  for (const ct of contests) {
    const n = seen[ct.title] = (seen[ct.title] || 0) + 1;
    const s = summary.filter(x => x.office === ct.title)[n - 1];
    if (!s || s.cands.length !== ct.cands.length) throw new Error(`${el} ${ct.title}#${n}: office summary has ${s ? s.cands.length : 0} candidates, report ${ct.cands.length}`);
    const cl = classify(ct.title, ct.eds);
    ct.cands.forEach((x, i) => {
      const az = t => t.toUpperCase().replace(/[^A-Z]/g, ''), sur = az(x.hdr.split(' ')[0]);
      if (!az(s.cands[i].name).includes(sur)) throw new Error(`${el} ${ct.title}: ${x.hdr} vs ${s.cands[i].name}`);
      const pr = primary ? partyName(s.cands[i].party) : null;
      b.add({ y, el, o: cl.o, office: cl.office, d: cl.d, jur: cl.jur, mag: cl.mag, sp, primary: pr, name: s.cands[i].name, party: s.cands[i].party, votes: x.v, src });
      const lab = `${y} ${el} ${ct.title}${cl.jur ? ' (' + cl.jur + ')' : ''} ${s.cands[i].name}`;
      check(`${lab} vs Cand Tot`, x.v, x.candTot);
      check(`${lab} vs office summary`, x.v, s.cands[i].total);
    });
  }
  if (contests.length !== summary.length) throw new Error(`${el}: ${contests.length} contests in report, ${summary.length} in office summary`);
}
txtElection({ y: 2016, dir: 'elect16_pres_primary', el: elOf('elect16_pres_primary/'), primary: true });
txtElection({ y: 2016, dir: 'elect16_special_ncc_cc1', el: elOf('elect16_special_ncc_cc1/'), sp: true }); // "Special Election" (archive name)
txtElection({ y: 2016, dir: 'elect16_primary', el: elOf('elect16_primary/'), primary: true });
txtElection({ y: 2016, dir: 'elect16_general', el: elOf('elect16_general/') });
txtElection({ y: 2017, dir: 'elect17_special_ncc_sd10', el: elOf('elect17_special_ncc_sd10/'), sp: true });
txtElection({ y: 2017, dir: 'elect17_special_kc_cnlevy02', el: elOf('elect17_special_kc_cnlevy02/'), sp: true });
txtElection({ y: 2018, dir: 'elect18_primary', el: elOf('elect18_primary/'), primary: true });
txtElection({ y: 2018, dir: 'elect18_general', el: elOf('elect18_general/') });

// ---------- report pages 2020-2024 ----------
const RD21 = 'l|STATE REPRESENTATIVE|21||'; // 2022 general: superseded by the Board of Canvass recount (below)
let rd21canvass = null;
for (const [y, id, primary] of [[2020, 'PP2020', true], [2020, 'PR2020', true], [2020, 'GE2020', false], [2022, 'PR2022', true], [2022, 'GE2022', false], [2024, 'PR2024', true], [2024, 'GE2024', false]]) {
  const url = `${BASE}/reports/${id}.html`, curl = `${BASE}/reports/${id}.csv`;
  const el = elOf(`/reports/${id}.html`);
  const h = text(get(st, url, id === 'GE2020' || id === 'GE2022' || id === 'GE2024' ? undefined : `pages/reports_${id}.html`));
  if (!/OFFICIAL RESULTS/.test(h)) throw new Error(id + ' not labeled official');
  const src = addSrc(y, `Delaware Department of Elections, ${el} Report (official results, by election district)`, url);
  addSrc(y, `Delaware Department of Elections, ${el} official results (CSV)`, curl);
  const rows = htmlReport(get(st, url, id.startsWith('GE') ? undefined : `pages/reports_${id}.html`));
  const ours = importUnits({ y, el, rows, primary, src, official: resultsCsv(get(st, curl)), offLabel: 'results CSV', superseded: id === 'GE2022' ? new Set([RD21]) : undefined });
  if (id === 'GE2022') rd21canvass = [...ours].filter(([k]) => k.startsWith(RD21 + '|')).map(([k, v]) => ({ name: k.slice(RD21.length + 1), v }));
}

// ---------- 2022 State Representative District 21: recount (scanned order, transcribed) ----------
{
  const doc = 'GE2022_RD21_Recount_Official_Order.pdf', url = `${BASE}/elections/resultsarchive/elect22/elect22_general/${doc}`;
  get(st, url);
  const src = addSrc(2022, 'Delaware Board of Canvass (New Castle County), Order: Recount pursuant to 15 Del. C. sec. 5702(e), State Representative District 21, November 14, 2022 (scanned; transcribed)', url);
  const T = csv(text(path.join(RAW, st, 'transcribed', doc.replace(/\.pdf$/, '.csv')))).filter(r => r.length > 4).slice(1).map(r => ({ page: r[1], figure: r[2], name: r[3], v: num(r[4]) }));
  const el = elOf('/reports/GE2022.html'), html = id => `${BASE}/reports/${id}.html`;
  const match = n => { const sur = n.toUpperCase().split(' ').pop(); const m = rd21canvass.filter(x => x.name.toUpperCase().includes(sur)); if (m.length !== 1) throw new Error('RD21 name ' + n); return m[0]; };
  const party = new Map(htmlReport(get(st, html('GE2022'))).filter(r => r.title.toUpperCase() === 'STATE REPRESENTATIVE DISTRICT 21').map(r => [r.name, r.party]));
  const rec = T.filter(t => t.figure === 'recount'), can = T.filter(t => /^canvass/.test(t.figure) && t.name !== 'TOTAL'), canTot = T.find(t => t.name === 'TOTAL');
  for (const t of rec) { const m = match(t.name); b.add({ y: 2022, el, o: 'l', office: 'STATE REPRESENTATIVE', d: '21', name: m.name, party: party.get(m.name), votes: t.v, src }); }
  for (const t of can) check(`2022 ${el} STATE REPRESENTATIVE DISTRICT 21 ${match(t.name).name}: report (canvass) vs recount order footnote 2 (canvass)`, match(t.name).v, t.v);
  check(`2022 ${el} STATE REPRESENTATIVE DISTRICT 21 canvass total: report vs recount order footnote 2`, rd21canvass.reduce((s, x) => s + x.v, 0), canTot.v);
  notes.push({ y: 2022, text: `Read from the scanned ${doc} (Board of Canvass order, State Representative District 21).` });
  notes.push({ y: 2022, text: `State Representative District 21: the ${el} report (${html('GE2022')}) and results CSV give the canvass figures ${can.map(t => `${match(t.name).name} ${rd21canvass.find(x => x === match(t.name)).v.toLocaleString('en-US')}`).join(', ')}; the Board of Canvass recount order (${url}, p. 2) gives ${rec.map(t => `${t.name} ${t.v.toLocaleString('en-US')}`).join(', ')}, and orders the certificate issued on the recount. The recount figures are shown.` });
}

// ---------- 2026: results-page data files ----------
for (const [y, id, primary] of [[2026, 'PR2026', true], [2026, 'GE2026', false]]) {
  const page = `${BASE}/results/enr/${id}.html`;
  const ju = `${BASE}/results/enr/Election_ByElectionDistrict_ID_${id}.json`, su = `${BASE}/results/enr/Election_StatewideResults_ID_${id}.json`;
  const J = JSON.parse(text(get(st, ju, `${id}_ByElectionDistrict.json`))), S = JSON.parse(text(get(st, su, `${id}_StatewideResults.json`)));
  const types = new Set([...J, ...S].map(r => r['Results Type'])); if (types.size !== 1) throw new Error(id + ' mixed result types');
  const status = [...types][0] === 'OFFICIAL RESULTS' ? 'official' : 'unofficial';
  const el = J[0]['Election Name'];
  const src = addSrc(y, `Delaware Department of Elections, ${el} results (${page}), data file by election district`, ju);
  addSrc(y, `Delaware Department of Elections, ${el} results, statewide data file`, su);
  const rows = J.map(r => ({ title: clean(r['Contest Title']), ed: (/(\d\d-\d\d)/.exec(r['Election District']) || [])[1], name: clean(r['Candidate Name']), party: clean(r['Party Name']), v: num(r['Total Votes']) }));
  if (rows.some(r => !r.ed)) throw new Error(id + ' row without election district');
  importUnits({ y, el, status, rows, primary, src, official: S.map(r => ({ title: clean(r['Contest Title']), name: clean(r['Candidate Name']), party: clean(r['Party Name']), v: num(r['Total Votes']) })), offLabel: 'statewide data file' });
  const od = `https://data.delaware.gov/resource/4hbv-7brf.csv?$limit=100000`;
  addSrc(y, 'Delaware Open Data Portal, Department of Elections "Official Election Results by Office" (4hbv-7brf)', od);
  importCheckOnly({ y, el, rows, primary, official: resultsCsv(get(st, od, 'opendata_4hbv-7brf_all.csv'), el), offLabel: 'open-data results CSV' });
}
function importCheckOnly({ y, el, rows, primary, official, offLabel }) {
  const sum =(list) => { const m = new Map(); for (const r of list) { const c = classify(r.title); const k = ckey(c, primary ? partyName(r.party) : null) + '|' + r.name; m.set(k, (m.get(k) || 0) + r.v); } return m; };
  const ours = sum(rows), off = sum(official);
  for (const k of new Set([...ours.keys(), ...off.keys()])) check(`${y} ${el} ${k} vs ${offLabel}`, ours.has(k) ? ours.get(k) : null, off.has(k) ? off.get(k) : null);
}

// ---------- special elections 2022-2025 (official results PDFs) ----------
// 2022 State Representative District 4: figures are images (scanned) -> transcribed CSV
{
  const doc = '20220305_StateRepresentativeDistrict4_SpecialElection_OfficialResults.pdf', url = `${BASE}/elections/special/xb0422/pdfs/${doc}`;
  get(st, url, 'special/' + doc);
  const el = elOf(doc);
  const src = addSrc(2022, `Delaware Department of Elections, ${el}, Official Results (scanned; transcribed)`, url);
  const T = csv(text(path.join(RAW, st, 'transcribed', doc.replace(/\.pdf$/, '.csv')))).filter(r => r.length > 5).slice(1).map(r => ({ page: r[1], table: r[2], row: r[3], col: r[4], v: num(r[5]) }));
  const units = T.filter(t => t.table === 'by election district' && /^\d\d-\d\d$/.test(t.row));
  const sums = new Map();
  for (const t of units) {
    sums.set(t.col, (sums.get(t.col) || 0) + t.v);
    if (/^Write-in/i.test(t.col)) { b.add({ y: 2022, el, o: 'l', office: 'STATE REPRESENTATIVE', d: '4', sp: true, name: 'Write-in', votes: t.v, writein: true, src }); continue; }
    const [, p, n] = /^(DEM|REP)\s+(.*)$/.exec(t.col);
    b.add({ y: 2022, el, o: 'l', office: 'STATE REPRESENTATIVE', d: '4', sp: true, name: n, party: p, votes: t.v, src });
  }
  for (const [col, v] of sums) {
    check(`2022 ${el} ${col} vs printed Totals row`, v, T.find(t => t.row === 'Totals' && t.col === col).v);
    check(`2022 ${el} ${col} vs printed summary TOTAL`, v, T.find(t => t.table === 'summary' && t.col === 'TOTAL' && t.row.toUpperCase() === col.toUpperCase()).v);
  }
  check(`2022 ${el} candidates + write-ins vs printed Total Votes Cast`, [...sums.values()].reduce((a, c) => a + c, 0), T.find(t => t.row === 'Total Votes Cast' && t.col === 'TOTAL').v);
  notes.push({ y: 2022, text: `Read from the scanned ${doc} (${el}).` });
}
// text PDFs: candidate columns, write-in columns and printed Totals row
const pdfTable = f => execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', windowsHide: true });
for (const [y, href, title] of [
  [2023, '/elections/special/20231221_rd37/2023SpecialElection_RD37.pdf', 'STATE REPRESENTATIVE DISTRICT 37'],
  [2025, '/elections/special/20250215_sd01/2025SpecialElection_SD01_OfficialResults.pdf', 'STATE SENATOR DISTRICT 1'],
  [2025, '/elections/special/20250215_sd05/2025SpecialElection_SD05_OfficialResults.pdf', 'STATE SENATOR DISTRICT 5'],
  [2025, '/elections/special/20250805_rd20/XB2025_OfficialResults.pdf', 'STATE REPRESENTATIVE DISTRICT 20'],
]) {
  const doc = href.split('/').pop(), el = elOf(href), url = BASE + href;
  const t = pdfTable(get(st, url, 'special/' + doc));
  if (!/Official Results/.test(t)) throw new Error(doc + ' not labeled official');
  if (!new RegExp(title.replace(/^STATE /, '').replace(/ /g, '\\s+'), 'i').test(t.replace(/\s+/g, ' '))) throw new Error(doc + ': contest ' + title);
  const src = addSrc(y, `Delaware Department of Elections, ${el}, Official Results`, url);
  const P = parsePrecinctPdf(t);
  const cl = classify(title);
  const sums = P.cands.map(() => 0); let wi = 0;
  for (const r of P.rows) {
    P.cands.forEach((cd, i) => { sums[i] += r.nums[i]; b.add({ y, el, o: cl.o, office: cl.office, d: cl.d, sp: true, name: cd.name, party: cd.party, votes: r.nums[i], src }); });
    const w = r.nums[P.col.writein]; wi += w; if (w) b.add({ y, el, o: cl.o, office: cl.office, d: cl.d, sp: true, name: 'Write-in', votes: w, writein: true, src });
  }
  P.cands.forEach((cd, i) => check(`${y} ${el} ${cd.name} vs printed Totals row`, sums[i], P.totals[i]));
  check(`${y} ${el} write-ins (${P.col.writeinLabel}) vs printed Totals row`, wi, P.totals[P.col.writein]);
  check(`${y} ${el} candidates + write-ins vs printed Total Votes Cast`, sums.reduce((a, c) => a + c, 0) + wi, P.totals[P.col.cast]);
  if (P.col.writeinOther != null && P.totals[P.col.writeinAll] !== P.totals[P.col.writein])
    notes.push({ y, text: `${el}: the official results print Write-in Totals ${P.totals[P.col.writeinAll]} and Write-in: Other ${P.totals[P.col.writein]}; per the document's own note, write-in votes for candidates on the ballot are added to those candidates' official totals, but the document does not say which candidates received the other ${P.totals[P.col.writeinAll] - P.totals[P.col.writein]}, and its Total Votes Cast (${P.totals[P.col.cast]}) counts only the candidates' columns plus Write-in: Other. Shown as printed: candidates' columns, write-ins = Write-in: Other.` });
}
// a precinct table from pdftotext -table: header lines (candidate names in columns) then location rows and a Totals row
function parsePrecinctPdf(t) {
  const L = t.split(/\r?\n/);
  const iTot = L.findIndex(l => /^\s*Totals\s+[\d,]/.test(l)); if (iTot < 0) throw new Error('no Totals row');
  const numsOf = l => { const toks = l.trim().split(/\s{2,}/); const n = []; for (let i = toks.length - 1; i >= 0 && /^[\d,]+$/.test(toks[i]); i--) n.unshift(num(toks[i])); return n; };
  const width = numsOf(L[iTot]).length;
  // header: the line naming the candidates' parties (first token DEM/REP/...) and following lines up to the first data row
  const iHead = L.findIndex((l, i) => i < iTot && /^\s+(DEM|REP)\b/.test(l) && /Write-?in/i.test(l));
  let iData = iHead + 1; while (numsOf(L[iData]).length !== width) iData++;
  const tok = l => [...l.matchAll(/\S+(?: \S+)*/g)].map(m => ({ s: m[0], x: m.index }));
  const head = tok(L[iHead]);
  const iW = head.findIndex(h => /Write-?ins?\b|Write-in Totals|^\*Write-in/i.test(h.s));
  const cand = head.slice(0, iW).map(h => ({ x: h.x, parts: [h.s] }));
  const others = head.slice(iW).map(h => ({ x: h.x, parts: [h.s] }));
  const all = [...cand, ...others];
  for (let i = iHead + 1; i < iData; i++) for (const k of tok(L[i])) {
    let best = null; for (const c of all) if (!best || Math.abs(c.x - k.x) < Math.abs(best.x - k.x)) best = c;
    best.parts.push(k.s);
  }
  const join = parts => parts.join(' ').replace(/- /g, '-').replace(/\s+/g, ' ').trim();
  const cands = cand.map(c => { const s = join(c.parts); const m = /^(DEM|REP|NON-PARTISAN|NON-\s?PARTISAN)\s+(.*)$/i.exec(s); if (!m) throw new Error('candidate header ' + s); return { party: m[1].replace(/-/g, ''), name: m[2].toUpperCase() }; });
  const lab = others.map(o => join(o.parts));
  const idx = re => { const i = lab.findIndex(s => re.test(s)); return i < 0 ? null : cands.length + i; };
  const writeinAll = idx(/Write-?in(s| Totals)/i), writeinOther = idx(/Write-in: Other/i), cast = idx(/Total Votes Cast/i);
  if (width !== cands.length + lab.length) throw new Error(`columns: ${width} numbers vs ${cands.length} candidates + ${lab.join('|')}`);
  const col = { writeinAll, writeinOther, writein: writeinOther != null ? writeinOther : writeinAll, writeinLabel: writeinOther != null ? 'Write-in: Other' : 'Write-in Totals', cast };
  if (col.writein == null || cast == null) throw new Error('columns ' + lab.join('|'));
  const rows = []; for (let i = iData; i < iTot; i++) { const n = numsOf(L[i]); if (n.length === width) rows.push({ label: L[i].trim().split(/\s{2,}/)[0], nums: n }); else if (L[i].trim()) throw new Error('row ' + L[i]); }
  return { cands, rows, totals: numsOf(L[iTot]), col };
}

// ---------- school board elections and school referenda (the department's school results PDFs) ----------
// Every PDF linked from the department's School Elections Results page (/school/results.html), 2016 on, is read by word
// position (DE_school.py): each contest's polling-place rows and printed Totals row. Checks: the polling-place rows summed
// against the printed Totals row; candidates' votes against "Total Votes Cast"; Total Votes Cast + overvotes + undervotes
// against "Contest Total" where those are printed. "No election" notices (14 Del. C. sec. 1075(b), a single candidate is
// declared elected and no election is held) ship as unopposed contests with 0 votes.
const SCHOOL_TODO = [];
{
  const SCH = BASE + '/school/results.html', schoolSrc = url => ({ url, label: 'Delaware Department of Elections, School Elections Results (' + SCH + ')' });
  const idxHtml = [text(get(st, SCH, 'idx/school_results.html')), text(get(st, BASE + '/school/referendum.html', 'idx/school_referendum.html'))].join('\n');
  // district names as the results page's tables print them (column header of the link's cell)
  const DISTRICT = {};
  for (const m of idxHtml.matchAll(/<td data-label="([^"]+)">([\s\S]*?)<\/td>/g)) for (const h of m[2].matchAll(/href="\/school\/\/?([a-z]+)\//g)) DISTRICT[h[1]] = DISTRICT[h[1]] || clean(m[1]);
  const hrefs = [...new Set([...idxHtml.matchAll(/href="(\/school\/[^"]+\.pdf)"/g)].map(m => clean(m[1])))];
  const files = [];
  for (const h of hrefs) {
    const rel = h.replace(/^\/school\//, ''), name = rel.replace(/\//g, '__'), parts = rel.split('/').filter(Boolean);
    const fy = parts[1] === 'pre2021results' ? +((/(?:mbr|ref)_?(\d{4})/.exec(parts[2]) || /^(\d{4})/.exec(parts[2]) || [])[1]) : +parts[2];
    if (!(fy >= 2016) || /notice_of_election|sample_?ballot/i.test(name)) continue; // notices and sample ballots carry no results
    files.push({ href: h, name, slug: parts[0], cat: parts[1], fy, path: get(st, BASE + h, 'school/' + name) });
  }
  // identical documents (the Kent County combined results are linked from several districts) are read once
  const byHash = new Map();
  for (const f of files) { const hs = require('crypto').createHash('sha1').update(fs.readFileSync(f.path)).digest('hex'); f.hash = hs; (byHash.get(hs) || byHash.set(hs, []).get(hs)).push(f); }
  const uniq = [...byHash.values()].map(a => a[0]);
  const RES = JSON.parse(execFileSync('python', ['-I', path.join(__dirname, 'DE_school.py'), ...uniq.map(f => f.path)], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }));
  const MON = /^[A-Z][a-z]+ \d{1,2}, \d{4}$/;
  for (const f of uniq) {
    const R = RES[path.basename(f.path)], head = R.head.join(' / '), district = (DISTRICT[f.slug] || f.slug).replace(/\*+$/, '');
    const D = '([A-Z][a-z]+ \\d{1,2}, \\d{4})';
    const dm = [new RegExp(D + ' (?:School Board Election|[A-Za-z ]*Referendum)', 'i'), new RegExp('Elections?\\s*-\\s*' + D), new RegExp('Referendum\\s*-\\s*' + D), new RegExp(D + '\\s*-\\s*Referendum')].map(r => r.exec(head)).find(Boolean) || [null, R.head.find(l => MON.test(l)) || (new RegExp(D).exec(head) || [])[1]];
    const date = dm[1] || null;
    const src = addSrc(f.fy, `Delaware Department of Elections, ${district} School District ${f.cat === 'referenda' ? 'referendum' : 'school board election'} official results (PDF)`, BASE + f.href);
    const isRef = /referend/i.test(f.cat + ' ' + f.name + ' ' + head);
    let any = false;
    for (const g of R.groups) {
      any = true;
      const dist = g.kind === 'kent' ? clean(g.district) : district;
      const el = isRef ? `${date || f.fy} ${district} School District Referendum` : `${date || f.fy + ' School Board Election'}${date ? ' School Board Election' : ''}`;
      let title = clean(g.title.replace(/\s*\|\s*/g, ' '));
      if (!isRef) { const sm = /((?:Nominating )?District\s*[“"]?[A-Z0-9]+[”"]?|(?:Member )?At[- ]?Large(?:\s+\d+ Year Term)?)/i.exec(title); title = sm ? clean(sm[1].replace(/[“”"]/g, '')) : title; }
      let names = g.cands.map(clean);
      const o = isRef ? 'b' : 'k', office = isRef ? 'SCHOOL REFERENDUM' : 'SCHOOL BOARD MEMBER';
      // a referendum's choices are FOR / AGAINST; one table can carry several questions (FOR, AGAINST, FOR, AGAINST ...)
      const isFA = i => /^for\b/i.test(names[i]) && /against/i.test(names[i + 1] || '');
      const subs = [];
      if (isRef && names.length >= 2 && names.length % 2 === 0 && names.every((_, i) => i % 2 ? true : isFA(i))) {
        const tparts = title.split(/(?=For authority)/i).map(clean).filter(Boolean);
        for (let i = 0; i < names.length; i += 2) subs.push({ idx: [i, i + 1], names: ['FOR', 'AGAINST'], title: names.length > 2 && tparts.length === names.length / 2 ? tparts[i / 2] : title });
      } else if (isRef && names.length === 2 && /for/i.test(names[0]) && /against/i.test(names[0] + names[1])) subs.push({ idx: [0, 1], names: ['FOR', 'AGAINST'], title });
      else subs.push({ idx: names.map((_, i) => i), names, title });
      for (const sb of subs) {
        sb.idx.forEach((gi, k) => b.add({ y: f.fy, el, o, office, d: sb.title || null, jur: dist + ' School District', mag: g.voteFor || 1, name: sb.names[k], votes: g.totals[gi], src }));
        const lab = `${f.fy} ${el} ${dist} School District ${sb.title}`;
        if (g.sums) sb.idx.forEach((gi, k) => check(`${lab} ${sb.names[k]}: absentee + polling-place columns summed vs printed VOTE COUNT`, g.sums[gi], g.totals[gi]));
        else sb.idx.forEach((gi, k) => check(`${lab} ${sb.names[k]}: polling-place rows summed vs printed Totals row`, g.rows.reduce((s, r) => s + r[1][gi], 0), g.totals[gi]));
        if (g.tvc != null && subs.length === 1) check(`${lab}: candidates' votes vs printed Total Votes Cast`, g.totals.reduce((s, v) => s + v, 0), g.tvc);
        if (g.over != null && g.ct != null && subs.length === 1) check(`${lab}: Total Votes Cast + overvotes + undervotes vs printed Contest Total`, g.tvc + g.over + g.under, g.ct);
      }
    }
    // "no election" notices: candidate declared elected
    const txt = R.lines.join('\n');
    const seats = [];
    for (const m of txt.matchAll(/([^\n]*?)\s*[-:]*\s*\n?\s*Term [Ee]xpires (?:[A-Za-z]+ \d{1,2},? \d{4})\s*\n(?:[^\n]*Withdrew[^\n]*\n)?([^\n]*?)(?: \([\d-]+\))? - Declared elected as the only candidate/g)) seats.push({ d: clean(m[1]).replace(/\s*[-:]+$/, ''), term: m[0].match(/Term [Ee]xpires ([A-Za-z]+ \d{1,2},? \d{4})/)[1], name: clean(m[2]) });
    if (/shall\s+declare the candidate elected/.test(txt)) {
      const L = R.lines; const i0 = L.findIndex(l => /certificate of election to that candidate/.test(l)) + 1;
      for (let i = i0; i + 2 < L.length; i++) if (/Term\*?,? Term Expires/i.test(L[i + 1]) && !/^Page \d/.test(L[i])) { seats.push({ d: clean(L[i]), term: (/Expires ([A-Za-z]+ \d{1,2},? \d{4})/.exec(L[i + 1]) || [])[1], unexp: /\*/.test(L[i + 1]), name: clean(L[i + 2]) }); i += 2; }
    }
    if (seats.length) {
      any = true;
      const el = date ? `${date} School Board Election` : `${f.fy} School Board Election`;
      for (const s of seats) b.add({ y: f.fy, el, o: 'k', office: 'SCHOOL BOARD MEMBER', d: clean(s.d.replace(/^(District|Nominating District)\s+[“"]?([A-Z0-9])[”"]?/, '$1 $2')), jur: district + ' School District', mag: seats.filter(x => x.d === s.d).length, sp: !!s.unexp, name: s.name.replace(/\s+Withdrew.*$/, ''), votes: 0, src });
      notes.push({ y: f.fy, text: `${district} School District ${el}: ${seats.map(s => `${s.d} (${s.name})`).join('; ')} declared elected as the only candidate, no election held (14 Del. C. sec. 1075(b)); shown with 0 votes, per ${BASE + f.href}.` });
    }
    if (!any) SCHOOL_TODO.push(f.name);
  }
  // Scanned (image-only) result pages: transcribed by reading the page images into raw/DE/transcribed/school-scans-*.txt
  // (T table header, R polling-place / absentee rows, S printed Totals row, P other printed totals). The printed Totals row is
  // what ships; the polling-place rows summed against it (and against Total Votes Cast where printed) are the checks.
  const TRD = path.join(path.dirname(path.dirname(files[0].path)), 'transcribed');
  const byName = new Map(files.map(f => [f.name, f]));
  const blocks = [];
  if (fs.existsSync(TRD)) for (const fn of fs.readdirSync(TRD).filter(x => /^school-scans-\d+\.txt$/.test(x)).sort()) {
    let cur = null;
    for (const ln of fs.readFileSync(path.join(TRD, fn), 'utf8').split(/\r?\n/)) {
      if (!ln || ln[0] === '#') continue;
      const p = ln.split('|');
      if (p[0] === 'T') blocks.push(cur = { file: p[1], page: +p[2], dist: p[3], election: p[4], seat: p[5], mag: +p[6] || 1, cands: p[7].split(';'), rows: [], tot: null, other: [] });
      else if (p[0] === 'R') cur.rows.push({ label: p[1], v: p[2].split(';').map(Number) });
      else if (p[0] === 'S') cur.tot = p[2].split(';').map(Number);
      else if (p[0] === 'P') cur.other.push({ label: p[1], v: +p[2] });
    }
  }
  const scanned = new Set();
  for (const t of blocks) {
    const f = byName.get(t.file);
    if (!f) throw new Error('transcribed file not in the school index: ' + t.file);
    scanned.add(t.file);
    const src = addSrc(f.fy, `Delaware Department of Elections, ${t.dist} School District ${f.cat === 'referenda' || /Referendum/.test(t.election) ? 'referendum' : 'school board election'} official results (PDF)`, BASE + f.href);
    const isRef = /Referendum/.test(t.election), date = (/^([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(t.election) || [])[1];
    const el = isRef ? `${date} ${t.dist} School District Referendum` : t.election;
    const o = isRef ? 'b' : 'k', office = isRef ? 'SCHOOL REFERENDUM' : 'SCHOOL BOARD MEMBER', jur = t.dist + ' School District';
    t.cands.forEach((name, k) => b.add({ y: f.fy, el, o, office, d: t.seat || null, jur, mag: t.mag, name, votes: t.tot[k], src }));
    const lab = `${f.fy} ${el} ${t.dist} School District ${t.seat}`;
    if (t.rows.length) t.cands.forEach((name, k) => check(`${lab} ${name}: polling-place rows summed vs printed Totals row`, t.rows.reduce((s, r) => s + r.v[k], 0), t.tot[k]));
    for (const q of t.other) {
      if (/^(Total Votes Cast|District Total Votes Received)$/.test(q.label)) check(`${lab}: candidates' votes vs printed ${q.label}`, t.tot.reduce((s, v) => s + v, 0), q.v);
      const mv = /Machine Votes (FOR|AGAINST)$/.exec(q.label);
      if (mv) { const k = mv[1] === 'FOR' ? 0 : 1; check(`${lab}: voting-machine rows summed vs printed ${q.label}`, t.rows.filter(r => !/absentee/i.test(r.label)).reduce((s, r) => s + r.v[k], 0), q.v); }
    }
  }
  for (let i = SCHOOL_TODO.length - 1; i >= 0; i--) if (scanned.has(SCHOOL_TODO[i])) SCHOOL_TODO.splice(i, 1);
  if (SCHOOL_TODO.length) console.log(SCHOOL_TODO.length, 'school files not yet read:\n' + SCHOOL_TODO.join('\n'));
}

write(st, { authority: 'Delaware Department of Elections', sources, contests: b.contests(), checks, notes });
