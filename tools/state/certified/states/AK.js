'use strict';
// Alaska Division of Elections: official general-election results by precinct.
// Candidate figures are first-choice votes as printed in the precinct files; from 2022 contests are ranked-choice and
// each contest also carries its official final round (contest.rcv) from the Division's RCV Detailed Reports (see below).
// Checks, per year, against the Division's own stated totals:
//   2016, 2018  statewide results summary (results.txt), every candidate and write-in line
//   2020        Election Summary Report XML (OFFICIAL RESULTS), every candidate line (the precinct file has no write-in
//               rows; write-ins are taken from the XML's Write-in line)
//   2022        the precinct report's own "Total" row per contest, and the Election Summary Report XML
//   2024, 2026  Election Summary Report PDF (OFFICIAL RESULTS), every candidate line and the contest's Total Votes
// Recounted contests take the Division's official recount results instead of the canvass figures, checked against the
// recount document's own Total Votes.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { get, text, csv, num, builder, write } = require('../lib');
const st = 'AK';
const b = builder(st), checks = [], sources = {};
const pdfRaw = f => execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const nk = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, ''); // name key for matching across files

// race title -> { o, office, d } or null
function classify(race) {
  const r = clean(race).replace(/\s*\(Vote for \d+\)$/i, '').toUpperCase();
  if (/^GOVERNOR ?\/ ?(LT\.|LIEUTENANT) GOVERNOR$/.test(r)) return { o: 'x', office: 'GOVERNOR', d: null };
  let m = r.match(/^SENATE DISTRICT ([A-T])$/); if (m) return { o: 'u', office: 'STATE SENATE', d: m[1] };
  m = r.match(/^HOUSE DISTRICT (\d+)$/); if (m) return { o: 'l', office: 'STATE HOUSE', d: m[1] };
  return null;
}
const ck = c => `${c.o}|${c.d || c.office}`;
const isWrite = n => /^write-?in/i.test(clean(n));
const isStat = n => /^(Number of Precincts|Registered Voters|Times Counted|Times Cast|Total Votes)/i.test(clean(n));
const PARTY = { NA: 'NO PARTY', NON: 'NO PARTY', N: 'NO PARTY', UN: 'NO PARTY', UND: 'NO PARTY', U: 'NO PARTY', GRE: 'GREEN', GRN: 'GREEN' };
const party = p => PARTY[clean(p).toUpperCase()] || clean(p);

// per-year accumulation: contest key -> { c, cand: Map(nameKey -> { name, party, v }), w }
function acc() {
  const m = new Map();
  return {
    m,
    add(c, name, p, v, w) {
      const e = m.get(ck(c)) || { c, cand: new Map(), w: 0 }; m.set(ck(c), e);
      if (w) { e.w += v; return; }
      const k = nk(name), x = e.cand.get(k) || { name: clean(name), party: p, v: 0 }; x.v += v; e.cand.set(k, x);
    },
  };
}
// official totals: contest key -> { cand: Map(nameKey -> v), w, total? }
function offAdd(o, c, name, v, w) { const e = o[ck(c)] ||= { cand: new Map(), w: 0 }; if (w) e.w += v; else e.cand.set(nk(name), (e.cand.get(nk(name)) || 0) + v); }

function compare(y, ours, off, label, { writeins = true, total = false } = {}) {
  for (const [k, e] of ours.m) {
    const o = off[k];
    if (!o) { checks.push({ what: `${y} ${k} present in ${label}`, ours: 1, official: 0 }); continue; }
    for (const [n, x] of e.cand) checks.push({ what: `${y} ${k} ${x.name} vs ${label}`, ours: x.v, official: o.cand.has(n) ? o.cand.get(n) : null });
    for (const n of o.cand.keys()) if (!e.cand.has(n)) checks.push({ what: `${y} ${k} ${n} only in ${label}`, ours: null, official: o.cand.get(n) });
    if (writeins) checks.push({ what: `${y} ${k} write-in vs ${label}`, ours: e.w, official: o.w });
    if (total) checks.push({ what: `${y} ${k} Total Votes vs ${label}`, ours: [...e.cand.values()].reduce((a, x) => a + x.v, 0) + e.w, official: o.total });
  }
}

// Election Summary Report (Dominion) PDF, -raw text: blocks "Candidate Party Total" ... "Total Votes N" then the contest title
function summaryPdf(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean), out = {};
  for (let i = 0; i < L.length; i++) {
    if (L[i] !== 'Candidate Party Total') continue;
    const rows = []; let j = i + 1, total = null, held = '';
    for (; j < L.length; j++) {
      const t = L[j].match(/^Total Votes ([\d,]+)$/); if (t) { total = num(t[1]); break; }
      const line = clean(held + ' ' + L[j]);
      const m = line.match(/^(.*?) ([\d,]+) [\d.]+%$/);
      if (!m) { if (held.length > 120) throw new Error(`${f}: unparsed line "${line}"`); held = line; continue; } // long name wrapped onto the next line
      held = '';
      const pm = m[1].match(/^(.*) ([A-Z]{2,4}(?:\/[A-Z]{2,4})?)$/); // party, or a ticket's two parties "DEM/NON"
      rows.push({ name: pm && !isWrite(m[1]) ? pm[1] : m[1], v: num(m[2]) });
    }
    // contest title: first line after the next "Precincts Reported:" line
    let k = j; while (k < L.length && !/^Precincts Reported:/.test(L[k])) k++;
    const c = classify(L[k + 1]); if (!c) continue;
    const e = out[ck(c)] = { cand: new Map(), w: 0, total, rows };
    for (const r of rows) if (isWrite(r.name)) e.w += r.v; else e.cand.set(nk(r.name), r.v);
  }
  return out;
}

// Statement of Votes Cast (recount) PDF, -raw text: candidate column headers between "Precinct" and "State", the
// jurisdiction total on the "State of Alaska - Total" line (percent columns dropped)
function sovcTotals(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean), names = [], vals = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i] !== 'Precinct') continue;
    const hdr = []; let j = i + 1; for (; j < L.length && L[j] !== 'State'; j++) hdr.push(L[j]);
    if (hdr.some(h => /Registered|Times Cast|Cards Cast|Undervotes/.test(h))) continue;
    const cols = [];
    for (const h of hdr) {
      if (/^\(.*\)$/.test(h)) cols[cols.length - 1].party = h.slice(1, -1);
      else if (/^"/.test(h) && cols.length) cols[cols.length - 1].name += ' ' + h; // nickname wrapped onto its own line
      else cols.push({ name: h });
    }
    let k = j; while (k < L.length && !/^State of Alaska - Total /.test(L[k])) k++;
    const nums = L[k].replace('State of Alaska - Total ', '').split(' ').filter(x => !/%$/.test(x)).map(num);
    if (nums.length !== cols.length) throw new Error(`${f}: ${cols.length} columns, ${nums.length} totals`);
    cols.forEach((c, i2) => { names.push(c); vals.push(nums[i2]); });
  }
  const out = { cand: [], w: 0, total: null };
  names.forEach((c, i) => { if (/^Total Votes$/i.test(c.name)) out.total = vals[i]; else if (isWrite(c.name)) out.w += vals[i]; else out.cand.push({ name: c.name, party: c.party || '', v: vals[i] }); });
  return out;
}
// "Official Recount Results" summary (2018 layout): "Name PARTY votes pct%", "Write-in Votes n pct%", "Total Votes n"
function recount2018(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean), out = { cand: [], w: 0, total: null };
  for (const l of L) {
    let m = l.match(/^Total Votes (\d+)$/); if (m) { out.total = +m[1]; continue; }
    m = l.match(/^Write-in Votes (\d+) [\d.]+%$/); if (m) { out.w = +m[1]; continue; }
    m = l.match(/^(.+, .+?) ([A-Z]{2,4}) (\d+) [\d.]+%$/); if (m) out.cand.push({ name: m[1], party: m[2], v: +m[3] });
  }
  return out;
}
function summaryRecount(f) { const s = Object.values(summaryPdf(f)); if (s.length !== 1) throw new Error(f + ': expected one contest'); return { cand: s[0].rows.filter(r => !isWrite(r.name)).map(r => ({ name: r.name, party: '', v: r.v })), w: s[0].w, total: s[0].total }; }

// emit one year: precinct sums, except recounted contests which take the recount document's figures
function emit(y, ours, src, recounts = {}) {
  if (!ours.m.size) throw new Error(`${y}: no contests parsed`);
  for (const k of Object.keys(recounts)) if (!ours.m.has(k)) throw new Error(`${y}: recount contest ${k} not in precinct file`);
  for (const [k, e] of ours.m) {
    const rc = recounts[k];
    if (rc) {
      const r = rc.read();
      // party from the precinct file when the recount document prints none
      const pk = new Map([...e.cand.values()].map(x => [nk(x.name).slice(0, 6), x.party]));
      for (const x of r.cand) b.add({ y, o: e.c.o, office: e.c.office, d: e.c.d, name: x.name, party: party(x.party) || pk.get(nk(x.name).slice(0, 6)) || '', votes: x.v, src: rc.src });
      b.add({ y, o: e.c.o, office: e.c.office, d: e.c.d, name: 'Write-in', votes: r.w, writein: true, src: rc.src });
      checks.push({ what: `${y} ${k} recount: candidates + write-in vs recount Total Votes`, ours: r.cand.reduce((a, x) => a + x.v, 0) + r.w, official: r.total });
      checks.push({ what: `${y} ${k} recount: same candidates as canvass`, ours: r.cand.length, official: e.cand.size });
      continue;
    }
    for (const x of e.cand.values()) b.add({ y, o: e.c.o, office: e.c.office, d: e.c.d, name: x.name, party: x.party, votes: x.v, src });
    if (e.w) b.add({ y, o: e.c.o, office: e.c.office, d: e.c.d, name: 'Write-in', votes: e.w, writein: true, src });
  }
}

// ---------- 2016, 2018: comma text, one row per precinct x race x candidate ----------
for (const [y, file, sum] of [[2016, 'https://www.elections.alaska.gov/results/16GENR/data/resultsbyprct.txt', 'https://www.elections.alaska.gov/results/16GENR/data/results.txt'], [2018, 'https://www.elections.alaska.gov/results/18GENR/data/resultsbyprecinct.txt', 'https://www.elections.alaska.gov/results/18GENR/data/results.txt']]) {
  const src = { url: file, label: `Alaska Division of Elections, ${y} General Election official results by precinct` };
  sources[y] = [{ label: src.label, url: file }, { label: `Alaska Division of Elections, ${y} General Election official results summary`, url: sum }];
  const ours = acc();
  for (const r of csv(text(get(st, file, `${y}_${file.split('/').pop()}`)))) {
    if (r.length < 6) continue;
    const c = classify(r[1]); if (!c) continue;
    const n = clean(r[2]); if (isStat(n)) continue;
    ours.add(c, n, party(r[3]), num(r[5]), isWrite(n));
  }
  const off = {};
  for (const r of csv(text(get(st, sum, `${y}_results.txt`)))) {
    if (r.length < 5) continue;
    const c = classify(r[0]); if (!c) continue;
    const n = clean(r[1]); if (isStat(n)) continue;
    offAdd(off, c, n, num(r[4]), isWrite(n));
  }
  compare(y, ours, off, 'results summary');
  const recounts = y === 2018 ? { 'l|1': { src: { url: 'https://www.elections.alaska.gov/results/18GENR/data/results1rc.pdf', label: 'Alaska Division of Elections, 2018 House District 1 Official Recount Results' }, read() { return recount2018(get(st, this.src.url, '2018_results1rc.pdf')); } } } : {};
  for (const r of Object.values(recounts)) sources[y].push({ label: r.src.label, url: r.src.url });
  emit(y, ours, src, recounts);
}

// ---------- 2020: comma text with broken doubled quotes; names hold no commas ("Lebon  Barton S.") ----------
{
  const y = 2020, file = 'http://www.elections.alaska.gov/results/20GENR/resultsbyprecinct.txt', xml = 'http://www.elections.alaska.gov/results/20GENR/data/sovc/ElectionSummaryReportRPT24.xml';
  const src = { url: file, label: 'Alaska Division of Elections, 2020 General Election official results by precinct' };
  sources[y] = [{ label: src.label, url: file }, { label: 'Alaska Division of Elections, 2020 General Election Summary Report (OFFICIAL RESULTS, XML)', url: xml }];
  const ours = acc();
  for (const l of text(get(st, file, '2020_resultsbyprecinct.txt')).split(/\r?\n/)) {
    const f = l.replace(/"/g, '').split(','); if (f.length < 8) continue;
    const c = classify(f[1]); if (!c) continue;
    const n = clean(f[4].replace(/ {2}/g, ', ')); if (isStat(n)) continue;
    ours.add(c, n, party(f[5]), num(f[7]), isWrite(n));
  }
  // the 2020 precinct file carries no write-in rows: write-ins come from the Summary Report's Write-in line
  const off = summaryXml(get(st, xml, '2020_ElectionSummaryReportRPT24.xml'));
  for (const [k, e] of ours.m) if (off[k]) e.w = off[k].w;
  compare(y, ours, off, 'summary XML', { writeins: false });
  const recounts = { 'l|27': { src: { url: 'http://www.elections.alaska.gov/results/20GENR/data/sovc/HD27Recount.pdf', label: 'Alaska Division of Elections, 2020 House District 27 Official Recount Results (Statement of Votes Cast)' }, read() { return sovcTotals(get(st, this.src.url, '2020_HD27Recount.pdf')); } } };
  for (const r of Object.values(recounts)) sources[y].push({ label: r.src.label, url: r.src.url });
  emit(y, ours, src, recounts);
}

// Election Summary Report XML: per contest, candidate name + total (vot8)
function summaryXml(f) {
  const s = text(f), out = {};
  for (const m of s.matchAll(/<ContestIdGroup contestId="([^"]*)">([\s\S]*?)<\/ContestIdGroup>/g)) {
    const c = classify(m[1].replace(/&quot;/g, '"')); if (!c) continue;
    const e = out[ck(c)] = { cand: new Map(), w: 0 };
    for (const x of m[2].matchAll(/<candidateNameTextBox4 candidateNameTextBox4="([^"]*)">[\s\S]*?<Textbox13 vot8="(\d+)"/g)) {
      const n = x[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      if (isWrite(n)) e.w += +x[2]; else e.cand.set(nk(n), +x[2]);
    }
  }
  return out;
}

// ---------- 2022: tab-delimited "Results per Precinct" blocks with a Total row ----------
{
  const y = 2022, file = 'https://elections.alaska.gov/results/22GENR/Results_per_Precinct_2022_11_30T14_17_52_To%20Excel.txt', xml = 'https://elections.alaska.gov/results/22GENR/ElectionSummaryReportRPT.xml';
  const src = { url: file, label: 'Alaska Division of Elections, 2022 General Election results per precinct (report of 2022-11-30)' };
  sources[y] = [{ label: src.label, url: file }, { label: 'Alaska Division of Elections, 2022 General Election Summary Report (OFFICIAL RESULTS, XML)', url: xml }];
  const ours = acc(), stated = {};
  // this report is UTF-16LE
  const L = fs.readFileSync(get(st, file, '2022_Results_per_Precinct.txt'), 'utf16le').replace(/^﻿/, '').split(/\r?\n/).map(l => l.split('\t'));
  let c = null, cols = null;
  for (let i = 0; i < L.length; i++) {
    const f = L[i];
    if (/\(Vote for \d+\)$/.test(clean(f[0]))) { c = classify(f[0]); cols = null; continue; }
    if (!c) continue;
    if (f[0] === 'Precinct') {
      cols = f.slice(1).map(clean).filter(Boolean).map(h => { h = h.replace(/^"|"$/g, '').replace(/""/g, '"'); const m = h.match(/^(.*) - ([A-Z]{2,4})$/); return m ? { name: m[1], party: party(m[2]) } : { name: h, party: '' }; });
      continue;
    }
    if (!cols || !clean(f[0])) continue;
    if (f[0] === 'Total') { cols.forEach((h, j) => offAdd(stated, c, h.name, num(f[j + 1]), isWrite(h.name))); c = null; continue; }
    cols.forEach((h, j) => ours.add(c, h.name, h.party, num(f[j + 1]), isWrite(h.name)));
  }
  compare(y, ours, stated, 'report Total row');
  compare(y, ours, summaryXml(get(st, xml, '2022_ElectionSummaryReportRPT.xml')), 'summary XML');
  const recounts = {
    'u|E': { src: { url: 'https://elections.alaska.gov/results/22GENR/SENATE%20E_recount.pdf', label: 'Alaska Division of Elections, 2022 Senate District E Official Recount Results (Statement of Votes Cast)' }, read() { return sovcTotals(get(st, this.src.url, '2022_SENATE E_recount.pdf')); } },
    'l|15': { src: { url: 'https://elections.alaska.gov/results/22GENR/HD15_recount.pdf', label: 'Alaska Division of Elections, 2022 House District 15 Official Recount Results (Statement of Votes Cast)' }, read() { return sovcTotals(get(st, this.src.url, '2022_HD15_recount.pdf')); } },
  };
  for (const r of Object.values(recounts)) sources[y].push({ label: r.src.label, url: r.src.url });
  emit(y, ours, src, recounts);
}

// ---------- 2024, 2026: CSV with header, one row per precinct x contest x candidate (no write-in rows) ----------
for (const [y, file, sum, rcs] of [
  [2024, 'https://www.elections.alaska.gov/results/24GENR/ENRbyPrecinct.csv', 'https://www.elections.alaska.gov/results/24GENR/ElectionSummaryReport.pdf', { 'l|28': ['https://www.elections.alaska.gov/results/24GENR/ElectionSummaryReport-Recount-Result.pdf', 'House District 28'] }],
  [2026, 'https://www.elections.alaska.gov/enr/26GENR/results/GA_ENR_Precinct_State_of_Alaska.csv', 'https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT.pdf', { 'l|6': ['https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT%20HD6%20Recount.pdf', 'House District 6'], 'l|29': ['https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT%20HD29%20Recount.pdf', 'House District 29'], 'l|30': ['https://www.elections.alaska.gov/enr/26GENR/results/ElectionSummaryReportRPT%20HD30%20Recount.pdf', 'House District 30'] }],
]) {
  const src = { url: file, label: `Alaska Division of Elections, ${y} General Election official results by precinct (CSV)` };
  sources[y] = [{ label: src.label, url: file }, { label: `Alaska Division of Elections, ${y} General Election Summary Report (OFFICIAL RESULTS)`, url: sum }];
  const ours = acc();
  const rows = csv(text(get(st, file, `${y}_${decodeURIComponent(file.split('/').pop())}`))), h = rows[0], I = k => h.indexOf(k);
  for (const r of rows.slice(1)) {
    if (r.length < h.length - 1) continue;
    const c = classify(r[I('Contest_title')]); if (!c) continue;
    const n = clean(r[I('candidate_name')]);
    ours.add(c, n, party(r[I('Party_Code')]), num(r[I('total_votes')]), isWrite(n));
  }
  const off = summaryPdf(get(st, sum, `${y}_${decodeURIComponent(sum.split('/').pop())}`));
  // the precinct CSV carries no write-in rows: write-ins come from the Summary Report's Write-in line
  for (const [k, e] of ours.m) if (off[k]) e.w = off[k].w;
  compare(y, ours, off, 'Summary Report', { writeins: false, total: true });
  const recounts = {};
  for (const [k, [url, name]] of Object.entries(rcs)) {
    recounts[k] = { src: { url, label: `Alaska Division of Elections, ${y} ${name} Official Recount Results` }, read() { return summaryRecount(get(st, url, `${y}_${decodeURIComponent(url.split('/').pop())}`)); } };
    sources[y].push({ label: recounts[k].src.label, url });
  }
  emit(y, ours, src, recounts);
}

// ---------- ranked-choice final rounds (2022-2026) ----------
// The Division tabulates ranked choices only where no candidate has a majority of first choices ("Alaska law requires
// tabulation to continue until two candidates remain, unless a candidate achieves a majority in the first round"), and
// publishes an RCV Detailed Report for each contest it tabulated. Contests without a report were decided in round 1, so
// their final round is the first-choice count (checked: the leader holds a majority of all first-choice votes).
// Recounted contests use the recount's RCV report. 2022 reports also come as a tab-separated export, which states the
// rounds a second time; the final round is checked against it there.
const RCV = {
  2022: { base: 'https://elections.alaska.gov/results/22GENR/', pdf: { 'l|11': '11', 'l|15': '15_recount_rcv', 'l|18': '18', 'l|28': '28', 'l|30': '30', 'l|31': '31', 'l|34': '34', 'u|D': 'D', 'u|E': 'E_recount_rcv', 'u|N': 'N' }, txt: ['l|11', 'l|15', 'l|18', 'l|30', 'l|31', 'l|34', 'u|D', 'u|E', 'u|N'] },
  2024: { base: 'https://www.elections.alaska.gov/results/24GENR/', pdf: { 'l|6': 'RCV-HD6', 'l|28': 'RcvDetailedReport-HD28-Recount', 'l|36': 'RCV-HD36', 'l|38': 'RCV-HD38', 'l|40': 'RCV-HD40', 'u|D': 'RCV-SenD', 'u|F': 'RCV-SenF', 'u|L': 'RCV-SenL' }, txt: [] },
  2026: { base: 'https://www.elections.alaska.gov/enr/26GENR/results/', pdf: { 'u|M': 'RCV-SenM', 'u|O': 'RCV-SenO', 'u|S': 'RCV-SenS', 'l|23': 'RCV-HD23', 'l|24': 'RCV-HD24', 'l|25': 'RCV-HD25', 'l|28': 'RCV-HD28', 'l|29': 'RCV-HD29%20Recount', 'l|30': 'HD30%20Recount', 'l|33': 'RCV-HD33', 'l|37': 'RCV-HD37', 'l|38': 'RCV-HD38', 'l|39': 'RCV-HD39' }, txt: [] },
};
// RCV Detailed Report PDF, -raw text -> { title, rounds: [Map(name -> votes)], continuing: [n],
//   eliminatedBefore: Set(nameKey) of candidates eliminated for fewest votes in a round before the last, elected: [names] }
function rcvPdf(f) {
  const L = pdfRaw(f).split(/\r?\n/).map(clean).filter(l => l && !/^\d\d\/\d\d\/\d{4} \d/.test(l) && !/^Page: \d/.test(l));
  const out = { title: null, rounds: [], continuing: [], prose: [], eliminatedBefore: new Set(), elected: [] };
  let i = 0;
  for (; i < L.length; i++) { if (/^(House|Senate) District \w+$/.test(L[i]) && !out.title) out.title = L[i]; if (/^Round \d+$/.test(L[i])) break; }
  for (; i < L.length; i++) {
    if (/^Round \d+$/.test(L[i])) {
      if (L[i + 1] !== 'Candidate Votes Percentage') throw new Error(`${f}: no candidate header after ${L[i]}`);
      const r = new Map(); let held = ''; i += 2;
      for (; i < L.length; i++) {
        const t = L[i].match(/^Continuing Ballots Total ([\d,]+)$/); if (t) { out.continuing.push(num(t[1])); break; }
        const line = clean(held + ' ' + L[i]), m = line.match(/^(.*) ([\d,]+) [\d.]+%$/);
        if (!m) { if (held.length > 150) throw new Error(`${f}: unparsed "${line}"`); held = line; continue; }
        held = ''; r.set(m[1], num(m[2]));
      }
      out.rounds.push(r); out.prose.push(''); continue;
    }
    out.prose[out.prose.length - 1] += ' ' + L[i]; // the text after a round: who is eliminated or elected, and transfers
  }
  const R = out.rounds.length, names = [...out.rounds[0].keys()];
  out.prose = out.prose.map(clean);
  for (let r = 0; r < R - 1; r++) for (const n of names) if (out.prose[r].includes(`${n} is eliminated because the candidate had the least amount of votes`)) out.eliminatedBefore.add(nk(n));
  for (const n of names) if (out.prose[R - 1].includes(`${n} is elected because`)) out.elected.push(n);
  return out;
}
// the 2022 tab-separated RCV export (UTF-16 or UTF-8): rows "<area>\tRound n\t<name>\t<votes>\t..." (first listing per round)
function rcvTxt(f) {
  const rounds = [], buf = fs.readFileSync(f);
  const s = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le').slice(1) : text(f);
  for (const r of csv(s, '\t')) {
    const m = String(r[1] || '').match(/^Round (\d+)$/); if (!m || !clean(r[2]) || !/^[\d,]+$/.test(clean(r[3]))) continue;
    const rr = rounds[+m[1] - 1] ||= new Map(); if (!rr.has(clean(r[2]))) rr.set(clean(r[2]), num(r[3]));
  }
  return rounds;
}
const NOT_CAND = /^(Blanks|Exhausted|Overvotes|Remainder Points|Write-?ins?)$/i;
function addRcv(contests) {
  for (const [y, cfg] of Object.entries(RCV)) {
    const yc = contests.filter(c => c.y === +y);
    for (const k of Object.keys(cfg.pdf)) if (!yc.some(c => ck(c) === k)) throw new Error(`${y}: RCV report for ${k} has no contest`);
    for (const c of yc) {
      const k = ck(c), lab = `${y} ${k}`, byKey = new Map(c.c.map(x => [nk(x[0]), x]));
      const name = cfg.pdf[k];
      if (!name) { // decided in round 1
        const all = c.c.reduce((a, x) => a + x[2], 0) + (c.w || 0);
        checks.push({ what: `${lab} no RCV tabulation: round-1 leader holds a majority of first choices`, ours: c.c[0][2] * 2 > all, official: true });
        c.rcv = c.c.map(x => [x[0], x[2]]);
        continue;
      }
      const url = cfg.base + name + '.pdf', rep = rcvPdf(get(st, url, `${y}_rcv_${decodeURIComponent(name)}.pdf`));
      sources[y].push({ label: `Alaska Division of Elections, ${y} General Election RCV Detailed Report, ${rep.title}`, url });
      const want = k[0] === 'l' ? `House District ${k.slice(2)}` : `Senate District ${k.slice(2)}`;
      if (rep.title !== want) throw new Error(`${url}: report is for "${rep.title}", expected ${want}`);
      const toOurs = n => byKey.get(nk(n));
      // the report's round 1 is not the first-choice count: under AS 15.15.350(e)(2) a ballot whose first ranking is
      // skipped counts its next ranking, so round-1 votes are not compared with the canvass; only the candidates are
      const r1 = rep.rounds[0];
      for (const [n] of r1) { if (NOT_CAND.test(n)) continue; checks.push({ what: `${lab} RCV report candidate ${n} is a contest candidate`, ours: !!toOurs(n), official: true }); }
      for (const x of c.c) if (![...r1.keys()].some(n => nk(n) === nk(x[0]))) checks.push({ what: `${lab} RCV round 1 ${x[0]} missing from report`, ours: x[2], official: null });
      // final round: every candidate not eliminated before it
      const last = rep.rounds[rep.rounds.length - 1], before = rep.eliminatedBefore;
      if (before.size !== rep.rounds.length - 1) throw new Error(`${lab}: ${before.size} eliminations found for ${rep.rounds.length} rounds`);
      const fin = [...last].filter(([n]) => !NOT_CAND.test(n) && !before.has(nk(n)));
      for (const [n, v] of last) if (!NOT_CAND.test(n) && before.has(nk(n))) checks.push({ what: `${lab} RCV final round: eliminated ${n} holds no votes`, ours: v, official: 0 });
      checks.push({ what: `${lab} RCV final round: finalists sum to the report's Continuing Ballots Total`, ours: fin.reduce((a, [, v]) => a + v, 0), official: rep.continuing[rep.continuing.length - 1] });
      c.rcv = fin.map(([n, v]) => { const x = toOurs(n); if (!x) throw new Error(`${lab}: finalist ${n} not a candidate`); return [x[0], v]; });
      const top = [...c.rcv].sort((a, b) => b[1] - a[1])[0];
      checks.push({ what: `${lab} RCV final-round leader is the candidate the report declares elected`, ours: nk(top[0]), official: rep.elected.length === 1 ? nk(rep.elected[0]) : `elected: ${rep.elected.join(' | ')}` });
      if (cfg.txt.includes(k)) {
        const tname = name, turl = cfg.base + tname + '.txt', tr = rcvTxt(get(st, turl, `${y}_rcv_${tname}.txt`));
        sources[y].push({ label: `Alaska Division of Elections, ${y} General Election RCV Detailed Report (text export), ${rep.title}`, url: turl });
        checks.push({ what: `${lab} RCV rounds in the text export`, ours: rep.rounds.length, official: tr.length });
        const tl = tr[tr.length - 1] || new Map();
        for (const [n, v] of fin) checks.push({ what: `${lab} RCV final round ${n} vs text export`, ours: v, official: tl.has(n) ? tl.get(n) : null });
      }
    }
  }
  return contests;
}

// Left out: 2024 House District 38. Its RCV report's round 1 is below the certified first-choice count for every
// candidate (e.g. Jimmie 1,295 vs 1,380), which a skipped first ranking cannot produce, and no official document found
// explains it.
const LEFT_OUT = ['2024 l|38'];
const kept = addRcv(b.contests()).filter(c => !LEFT_OUT.includes(`${c.y} ${ck(c)}`));
const keptChecks = checks.filter(x => !LEFT_OUT.some(p => x.what.startsWith(p + ' ')));
sources[2024] = sources[2024].filter(s => !/RCV-HD38\.pdf$/.test(s.url));
write(st, { authority: 'Alaska Division of Elections', sources, contests: kept, checks: keptChecks });
