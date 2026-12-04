'use strict';
// Wisconsin: Ethics Commission "Sunshine" campaign finance system (https://campaignfinance.wi.gov), read through the
// public API its Browse Data pages use (no login): committees (registrants) with their candidate and ballot office,
// reports with the beginning and ending cash balances the filer states on each report (CF-2 cover), and every
// transaction tagged with the report it was filed on.
// Period: reports whose filing period starts on or after Jan 1, 2025 (Wisconsin's July 2025 Continuing report onward)
// through the latest filed report.
// Checks per report: stated beginning balance + incoming transactions − outgoing transactions = stated ending balance;
// and each report's beginning balance = the previous report's ending balance.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'WI';
const SITE = 'https://campaignfinance.wi.gov';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FROM = '2025-01-01';
const OFFICE = { upper: 'State Senate', lower: 'State Assembly', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'State Superintendent of Public Instruction': 'Superintendent of Public Instruction' };
// balance-bearing reports: CF-2 committee report, CF-2A / EB2A no-activity report. 72-hour reports (CF-3, EB3) are
// re-reported on the next CF-2 and are skipped.
const REPORT_TYPES = new Set(['CF-2', 'CF-2A', 'EB2A']);

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;

// one tRPC query (GET, superjson envelope), cached in RAW/WI/
function trpc(proc, input, name) {
  // superjson: a cursor carrying a date must be declared as a Date in the envelope's meta
  const meta = input.cursor && input.cursor.date ? { meta: { values: { 'cursor.date': ['Date'] } } } : {};
  const u = `${SITE}/api/trpc/publicFrontendApi.${proc}?input=${encodeURIComponent(JSON.stringify({ json: input, ...meta }))}`;
  const j = JSON.parse(L.text(L.get(ST, u, name)));
  if (!j.result) throw new Error(`${proc} ${JSON.stringify(input)}: ${JSON.stringify(j).slice(0, 300)}`);
  return j.result.data.json;
}
function all(proc, input, base) {
  const out = []; let cursor, page = 0;
  do {
    const d = trpc(proc, { ...input, take: 500, ...(cursor ? { cursor } : {}) }, `${base}_${page++}.json`);
    out.push(...d.results); cursor = d.results.length === 500 ? d.nextCursor : null;
  } while (cursor);
  return out;
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // reporting periods (Browse Data > Reports download)
  const repCsv = L.csv(L.text(L.get(ST, `${SITE}/api/data-download/reports?queryParams=${encodeURIComponent('{}')}`, 'reports.csv')));
  const H = Object.fromEntries(repCsv[0].map((k, i) => [k.replace(/^﻿/, ''), i]));
  const period = new Map(repCsv.slice(1).filter(r => r.length > 5).map(r => [r[H.ID], { start: r[H['Period start']], end: r[H['Period end']], name: r[H['Report name']] }]));
  const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };

  const cmtes = all('getCommittees', { committeeTypeId: [1] }, 'committees_state_candidate');
  const filers = [], checks = [], left = [];
  for (const p of roster) {
    const words = fold(p.name.replace(/,.*$/, '').replace(/"[^"]*"/g, '')).split(' '), last = words[words.length - 1], first = words[0];
    const office = OFFICE[p.office];
    let hits = cmtes.filter(c => (c.eventConnections || []).some(e => e.office && e.office.name === office && (!/^State (Senate|Assembly)$/.test(office) || new RegExp(`District No\\. 0*${Number(p.district)}$`).test((e.district || {}).name || '')))
      && (c.entityConnections || []).some(e => e.connectionType.isCandidate && fold(e.entity.name).split(' ').includes(last)));
    if (hits.length > 1) { const f = hits.filter(c => c.entityConnections.some(e => e.connectionType.isCandidate && fold(e.entity.name).split(' ').includes(first))); if (f.length) hits = f; }
    if (hits.length > 1) { const f = hits.filter(c => c.committeeStatus.name !== 'Terminated'); if (f.length) hits = f; }
    if (hits.length !== 1) { left.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length} committees)`); continue; }
    const c = hits[0], eid = c.entity.id;

    const reps = all('getReports', { committeeEntityId: [eid] }, `reports_${eid}`)
      .map(r => { const per = period.get(String(r.id)) || {}; const subs = [...r.reportSubmissions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); return { id: r.id, name: r.name, start: iso(per.start), end: iso(per.end), sub: subs[0] }; })
      .filter(r => r.start && r.start >= FROM && r.sub && REPORT_TYPES.has(r.sub.reportType.code))
      .sort((a, b) => a.end.localeCompare(b.end) || a.start.localeCompare(b.start));
    if (!reps.length) { left.push(`${p.name} (no report since ${FROM})`); continue; }

    // Report templates overlap (e.g. Fall Pre-Primary 7/1–7/27 and September Report 7/1–9/23 both start July 1) and the
    // system tags a transaction to every report whose period covers it. Each transaction is counted once, on the earliest
    // report (by period end) that lists it — the report on which it was first disclosed.
    const txOf = new Map(reps.map(r => [r.id, []])), seen = new Set();
    for (const r of reps) {
      if (r.sub.reportType.isNoActivity) continue;
      for (const t of all('getTransactions', { reportId: [r.id] }, `tx_${eid}_${r.id}`)) { if (seen.has(t.id)) continue; seen.add(t.id); txOf.get(r.id).push(t); }
    }
    let raised = 0, spent = 0, prev = null, lastEnd = null; const donors = new Map();
    for (const r of reps) {
      lastEnd = r.end;
      // a no-activity report certifies the balance is unchanged and states none of its own
      if (r.sub.reportType.isNoActivity) continue;
      const tx = txOf.get(r.id);
      let inc = 0, out = 0;
      for (const t of tx) {
        const a = cents(t.amount);
        // in-kind items are reported but never pass through the account, so they do not move the cash balance
        const cash = !/In-Kind|Non-Monetary/i.test((t.transactionCategory || {}).label || '');
        if (t.transactionType.direction === 'INCOMING') {
          if (cash) inc += a;
          if (t.transactionType.name === 'Contribution') {
            raised += a;
            const nm = (t.from_entity || {}).name || ''; const k = nm.toUpperCase(); const e = donors.get(k) || { name: nm, c: 0 }; e.c += a; donors.set(k, e);
          }
        } else if (t.transactionType.direction === 'OUTGOING' && cash) { out += a; spent += a; }
      }
      checks.push({ who: p.id, what: `report ${r.id} ${r.name} (${r.start}–${r.end}): stated beginning balance + receipts − disbursements = stated ending balance`, ours: money(cents(r.sub.startBalance) + inc - out), official: money(cents(r.sub.endBalance)) });
      if (prev) checks.push({ who: p.id, what: `report ${r.id} beginning balance = report ${prev.id} ending balance`, ours: money(cents(prev.sub.endBalance)), official: money(cents(r.sub.startBalance)) });
      prev = r;
    }
    if (!prev) { left.push(`${p.name} (only no-activity reports since ${FROM})`); continue; }
    const cand = c.entityConnections.find(e => e.connectionType.isCandidate).entity.name;
    filers.push({ name: cand, office: p.office, district: p.district || null, party: p.party, committee: `${c.entity.name} (${c.assignedCommitteeId})`, id: p.id,
      from: reps.reduce((m, r) => (r.start < m ? r.start : m), reps[0].start), to: lastEnd, raised: money(raised), spent: money(spent), cash: money(cents(prev.sub.endBalance)),
      top: [...donors.values()].sort((a, b) => b.c - a.c).slice(0, 10).map(e => [e.name, money(e.c)]),
      src: { url: `${SITE}/browse-data/reports`, label: `Wisconsin Ethics Commission Sunshine, ${c.entity.name} (registrant ${c.assignedCommitteeId})` } });
  }
  if (left.length) console.log('left out:', left.join('; '));
  L.write(ST, { authority: 'Wisconsin Ethics Commission', cycle: '2025–26',
    sources: [{ label: 'Wisconsin Ethics Commission, Sunshine campaign finance: Browse Data (reports, transactions, registrants)', url: `${SITE}/browse-data` }],
    filers, checks });
}
main();
