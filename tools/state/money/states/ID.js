'use strict';
// Idaho — Idaho Secretary of State, Sunshine campaign finance portal (sunshine.voteidaho.gov, public API, no login).
// Totals: the portal's candidate registry states each 2026-cycle registration's total raised, total spent and balance of
// funds; each filed disclosure report (PDF) states its summary and detailed-summary lines and cycle-to-date totals.
// Itemized contributions: the portal's public bulk export ("Contributions and Loans", TCON) by filing year.
// Period: the Secretary of State's "2026 Candidate Filing Cycle" (each registration's first report start .. last report end).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, pdf, write } = require('../lib');

const ST = 'ID';
const API = 'https://api-sunshine.voteidaho.gov/api/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ID.json');

// POST to the portal's public API once, cached in RAW/ID/{name}
function post(name, route, body, json = true) {
  const f = path.join(RAW, ST, name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '900', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify(body), '-o', f, API + route], { windowsHide: true });
  }
  return json ? JSON.parse(fs.readFileSync(f, 'utf8')) : f;
}
// The portal's export writes a few unquoted fields containing a bare double quote (e.g. an address `Couer D"Alene River Rd`).
// A quote therefore opens a quoted field only at the start of a field; elsewhere it is a literal character.
function csvLenient(s) {
  const rows = []; let row = [], f = '', q = false, start = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    // inside a quoted field, a quote closes it only before a delimiter (some descriptions hold bare, undoubled quotes)
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else if (i + 1 >= s.length || /[,\r\n]/.test(s[i + 1])) q = false; else f += ch; } else f += ch; continue; }
    if (ch === '"' && start) { q = true; start = false; continue; }
    if (ch === ',') { row.push(f); f = ''; start = true; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; start = true; continue; }
    f += ch; start = false;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// each filed report's PDF (portal download), cached in RAW/ID/rep/; its summary (page "SECTION 4") and detailed summary
// pages, in cents: line[n] = detailed-summary line n this period; beg/end cash; cycle-to-date contributions/expenditures
function summary(r) {
  // an amended report listed without a document: its filed versions are listed separately; use the latest one with a PDF
  if (!r.filePath && r.hasChild) {
    const v = post(`versions-${r.filerReportGuid}.json`, 'PublicFilerDetails/GetPublicFilerProfileChildFilingDetails', { filerReportGuid: r.filerReportGuid }).data.items
      .filter(x => x.filePath).sort((a, b) => b.filerReportVersionID - a.filerReportVersionID)[0];
    if (!v) return null;
    r = v;
  }
  if (!r.filePath) return null; // the portal publishes no document for this report
  const f = path.join(RAW, ST, 'rep', r.filerReportGuid + '.pdf');
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '300', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify({ filerReportGuid: r.filerReportGuid, fileName: 'report' }), '-o', f, API + 'PublicFiledReportAndDownload/DownloadDocument'], { windowsHide: true });
  }
  const pages = pdf(f, 1, 4).split('\f');
  const p2 = pages.find(p => /SECTION 4: Summary Page/.test(p)), p3 = pages.find(p => /DETAILED SUMMARY/.test(p));
  if (!p2 || !p3) return null;
  const AMT = /\(?-?\$[\d,]+\.\d\d\)?/g;
  const line = {};
  for (const l of p3.split('\n')) { const m = /^\s*(\d+)\.\s/.exec(l); const a = l.match(AMT); if (m && a) line[+m[1]] = cents(a[a.length - 1]); }
  if ([1, 7, 14, 17, 19].some(n => line[n] == null)) return null;
  const body = p2.slice(p2.indexOf('LINE 1'), p2.indexOf('Note:'));
  const seq = (body.match(AMT) || []).map(cents); // beg, C, C-cycle, L, L-cycle, IE, IE-cycle, E, E-cycle, end, debt
  if (seq.length !== 11 || seq[1] !== line[7] || seq[3] !== line[19] || seq[5] !== line[17] || seq[7] !== line[14]) return null;
  return { line, beg: seq[0], end: seq[9], cycleContrib: seq[2], cycleExp: seq[8] };
}
const cents = v => { const s = String(v).trim(); const n = Math.abs(Number(s.replace(/[$,()\-]/g, ''))); return Math.round((/^\(|^-/.test(s) ? -n : n) * 100); };
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const lastOf = n => { const w = norm(n).split(' ').filter(x => !SUFFIX.test(x)); return w[w.length - 1]; };

const OFFICE = { upper: 'State Senator', lower: 'State Representative', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Secretary of State': 'Secretary of State', 'Attorney General': 'Attorney General', 'State Controller': 'State Controller', 'State Treasurer': 'State Treasurer', 'Superintendent of Public Instruction': 'Superintendent of Public Instruction' };

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // candidate registry (all registrations, every cycle)
  const cands = [];
  for (let p = 1; ; p++) {
    const r = post(`candidates-p${p}.json`, 'PublicFilerDetails/GetCandidateDetails', { pageNumber: p, pageSize: 2000 });
    cands.push(...r.data.items); if (cands.length >= r.data.totalItems || !r.data.items.length) break;
  }
  const c26 = cands.filter(c => c.electionYear === '2026');
  const filers = [], checks = [], notes = [], picked = [];
  for (const o of roster) {
    const off = OFFICE[o.office]; if (!off) { notes.push(`${o.name}: office ${o.office} not mapped`); continue; }
    const m = /^(\d+)([AB])?$/.exec(String(o.district || ''));
    const hits = c26.filter(c => c.office === off && lastOf(`${c.firstName} ${c.lastName}`) === lastOf(o.name)
      && (!m || (c.cityDistrict === `Legislative District ${m[1]}` && (!m[2] || c.seatZone === m[2]))));
    if (!hits.length) { notes.push(`${o.name} (${o.office} ${o.district || ''}): no 2026-cycle registration`); continue; }
    if (hits.length > 1) { notes.push(`${o.name}: ${hits.length} 2026 registrations — left out`); continue; }
    const c = hits[0];
    if (norm(c.firstName).split(' ')[0] !== norm(o.name).split(' ')[0]) notes.push(`${o.name}: registered as "${c.firstName} ${c.lastName}" (matched on last name + office + district)`);
    picked.push({ o, c });
  }
  // itemized contributions (bulk export), keyed by filing entity
  const want = new Set(picked.map(x => String(x.c.filerEntityID)));
  const tx = new Map();
  for (const y of ['2024', '2025', '2026']) {
    const f = post(`TCON-${y}.csv`, 'ExportData/GetExportPublicDownloadData', { transactionTypeCode: 'TCON', type: 'CSV', filingYear: y }, false);
    const rows = csvLenient(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); const h = rows[0].map(s => s.trim()); const I = k => h.indexOf(k);
    // a few records carry a bare line break inside an unquoted field (e.g. an address "... Dr \nSte 200"): rejoin them
    for (let i = 1; i < rows.length - 1; i++) {
      while (rows[i].length < h.length && i + 1 < rows.length && rows[i].length + rows[i + 1].length - 1 <= h.length) {
        const nx = rows.splice(i + 1, 1)[0]; rows[i][rows[i].length - 1] += ' ' + nx[0]; rows[i].push(...nx.slice(1));
      }
    }
    // and a few carry a bare comma inside the unquoted address city (e.g. "Coeur d,ÄôAlene"): the 11 leading and 12 trailing
    // columns are intact (Transaction Date is 12th from the end), so re-split the address block around them
    const DI = h.indexOf('Transaction Date'), TAIL = h.length - DI;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]; if (r.length <= h.length || !/^\d\d\/\d\d\/\d{4}$/.test(r[r.length - TAIL])) continue;
      const mid = r.slice(11, r.length - TAIL);
      rows[i] = [...r.slice(0, 11), ...mid.slice(0, 2), mid.slice(2, mid.length - 2).join(','), ...mid.slice(-2), ...r.slice(r.length - TAIL)];
    }
    const odd = rows.slice(1).filter(r => r.length !== h.length && !(r.length === 1 && r[0] === ''));
    // any record still malformed must not belong to an officeholder we report on, and must not have swallowed other records
    const bad = odd.filter(r => want.has(r[0]) || r.some(x => x.includes('\n')));
    if (bad.length) throw new Error(`TCON-${y}: ${bad.length} unparseable rows, e.g. ${bad[0].join('|').slice(0, 200)}`);
    if (odd.length) notes.push(`TCON-${y}: ${odd.length} malformed export rows of other filers skipped (entities ${[...new Set(odd.map(r => r[0]))].join(', ')})`);
    for (const r of rows.slice(1)) {
      if (!want.has(r[0])) continue;
      tx.set(r[I('Transaction Id')], { ent: r[0], type: r[I('Transaction Type')], sub: r[I('Transaction Sub Type')], ctype: r[I('Contributor Type')], last: r[I('Contributor Last Name')].trim(), first: r[I('Contributor First Name')].trim(), co: r[I('Contributor Company Name')].trim(), d: mdy(r[I('Transaction Date')]), amt: cents(r[I('Transaction Amount')]), ey: r[I('Election Year')], rep: r[I('Report Name')] });
    }
  }
  for (const { o, c } of picked) {
    const reps = post(`reports-${c.guid}.json`, 'PublicFilerDetails/GetPublicFilerProfileFiling', { filerRegistrationGuid: c.guid, pageNumber: 1, pageSize: 500, sortBy: '', sortType: '' }).data.items;
    if (!reps.length) { notes.push(`${o.name}: no filed reports`); continue; }
    // the cycle's disclosure reports (the portal lists the current version of each), oldest first, each read from its filed PDF
    const cfd = reps.filter(r => r.reportType === 'Campaign Finance Disclosure Report').sort((a, b) => a.startDate < b.startDate ? -1 : 1);
    if (!cfd.length) { notes.push(`${o.name}: no campaign finance disclosure reports`); continue; }
    const parsed = []; let unreadable = null;
    for (const r of cfd) { const s = summary(r); if (!s) { unreadable = r.reportName; break; } parsed.push({ r, s }); }
    if (unreadable) { notes.push(`${o.name}: no readable report document for "${unreadable}" on the portal — left out`); continue; }
    const from = cfd[0].startDate.slice(0, 10), to = cfd[cfd.length - 1].endDate.slice(0, 10);
    const names = new Set(cfd.map(r => r.reportName));
    const mine = [...tx.values()].filter(t => t.ent === String(c.filerEntityID) && names.has(t.rep) && (t.ey === '2026' || t.ey === '') && t.type === 'Contribution');
    const tag = r => `${r.reportName} (${r.startDate.slice(0, 10)}..${r.endDate.slice(0, 10)})`;
    parsed.forEach(({ r, s }, i) => {
      const item = mine.filter(t => t.rep === r.reportName && t.sub === 'Itemized').reduce((a, t) => a + t.amt, 0);
      checks.push({ who: o.id, what: `${tag(r)}: itemized contributions in the bulk export = report line 1 (Schedule A total)`, ours: item, official: s.line[1] });
      checks.push({ who: o.id, what: `${tag(r)}: beginning cash + contributions + loans - IE/EC - expenditures = stated ending cash`, ours: s.beg + s.line[7] + s.line[19] - s.line[17] - s.line[14], official: s.end });
      if (i) checks.push({ who: o.id, what: `${tag(r)}: beginning cash = prior report's ending cash`, ours: s.beg, official: parsed[i - 1].s.end });
    });
    const last = parsed[parsed.length - 1].s;
    checks.push({ who: o.id, what: `latest report's cycle-to-date contributions = portal's Total Raised`, ours: last.cycleContrib, official: Math.round(c.totalRaised * 100) });
    checks.push({ who: o.id, what: `latest report's cycle-to-date expenditures = portal's Total Spent`, ours: last.cycleExp, official: Math.round(c.totalSpent * 100) });
    checks.push({ who: o.id, what: `latest report's ending cash = portal's Balance of Funds`, ours: last.end, official: Math.round(c.balanceOfFunds * 100) });
    const tot = {};
    for (const t of mine) {
      if (t.sub === 'Unitemized' || t.sub === 'Interest' || t.sub === 'Anonymous' || t.amt <= 0) continue;
      const n = t.co || [t.first, t.last].filter(Boolean).join(' '); if (!n) continue;
      const k = n.toUpperCase().replace(/\s+/g, ' '); (tot[k] = tot[k] || [n.replace(/\s+/g, ' '), 0])[1] += t.amt;
    }
    const kinds = {};
    const KIND = { Individual: 'individual', Company: 'other', Committee: 'committee', 'Political Party': 'party', Candidate: 'self', Self: 'self' };
    for (const t of mine) if (t.sub !== 'Unitemized' && t.sub !== 'Interest' && t.ctype) { const k = KIND[t.ctype] || 'other'; kinds[k] = (kinds[k] || 0) + t.amt; }
    filers.push({
      name: o.name, office: o.office, district: o.district || null, party: o.party, committee: (c.committeeName || c.filerName || '').trim(), id: o.id, from, to,
      raised: c.totalRaised, spent: c.totalSpent, cash: c.balanceOfFunds,
      top: Object.values(tot).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, v]) => [n, v / 100]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v / 100])),
      src: { url: `https://sunshine.voteidaho.gov/public/cf/candidateprofile?guid=${c.guid}&tabName=Candidate`, label: `Idaho Sunshine portal — ${(c.committeeName || c.filerName || '').trim()}, 2026 Candidate Filing Cycle` },
    });
  }
  for (const n of notes) console.log('  note:', n);
  write(ST, {
    authority: 'Idaho Secretary of State (Sunshine campaign finance portal)',
    cycle: '2026 Candidate Filing Cycle',
    sources: [
      { label: 'Idaho Sunshine portal — candidate registry and filed campaign finance disclosure reports (PDF)', url: 'https://sunshine.voteidaho.gov/' },
      { label: 'Idaho Sunshine portal — public data download (Contributions and Loans)', url: 'https://sunshine.voteidaho.gov/' },
    ],
    filers, checks,
  });
}
main();
