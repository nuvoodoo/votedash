'use strict';
// Wisconsin: Ethics Commission "Sunshine" campaign finance system (https://campaignfinance.wi.gov), read through the
// public API and the CSV downloads its Browse Data pages use (no login).
// - Registrants: getCommittees {committeeTypeId:[1]} = every "State Candidate" committee (legislature, statewide
//   offices, Supreme Court / Court of Appeals / Circuit Court, District Attorney) with candidate, party and ballot events.
// - Reports: getReports {committeeTypeId:[1]} with every submission's stated beginning/ending cash balance; period
//   start/end from the Reports CSV download.
// - Transactions: the Transactions CSV download filtered to State Candidate committees. The download stops at 99,999
//   rows, so it is fetched in date slices sized from getTransactionsTotalCount and each slice's row count is verified.
// Cycles: the Sunshine data carries no cycle field; records are two-year cycles by report period end (odd year +
// even election year, e.g. "2025–26"), from 2015–16 on.
// Reports: latest submission of each report; balance-bearing types CF-2 (committee report), CF-TERM (termination
// report), CF-2A / EB2A (no activity). 72-hour reports (CF-3, EB3) and legacy 24-hour reports (EB24) are re-reported on
// the next committee report and skipped. A transaction is tagged to every report whose period covers it; each one is
// counted once, on the earliest (by period end) balance-bearing report listing it.
// Checks per report: stated beginning balance + cash receipts − cash disbursements = stated ending balance; and each
// report's stated beginning balance = the previous report's stated ending balance.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'WI';
const SITE = 'https://campaignfinance.wi.gov';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST_CYCLE_END = 2016;            // cycles 2015–16 onward
const TX_FROM = '2014-01-01';            // transaction slices start here (covers late-dated items on 2015+ reports)
const CAP = 99999;                       // Sunshine public download row limit
const BAL = new Set(['CF-2', 'CF-TERM', 'CF-2A', 'EB2A']);
// Transaction categories that do not move the bank balance. Derived from the agency's own arithmetic: with exactly this
// set, receipts − disbursements per report equals Sunshine's calculatedEndBalance − calculatedStartBalance on 1,754 of
// 1,772 reports filed in the current system. (Sunshine counts "Contribution to Committee (In-Kind)" as cash out.)
const NONCASH = new Set(['In-Kind', 'Non-Monetary', 'Recount In-kind', 'Recall In-kind', 'Loan Forgiven', 'Incurred Obligation', 'Incurred Obligation Forgiven', 'Incurred Independent Expenditure Forgiven', 'Contribution to Committee (Non-Monetary)']);
const ROSTER_OFFICE = { upper: 'State Senate', lower: 'State Assembly', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'State Superintendent of Public Instruction': 'Superintendent of Public Instruction' };

const RAWD = path.join(L.RAW, ST);
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const cycleOf = isoEnd => { const y = Number(isoEnd.slice(0, 4)); const e = y % 2 ? y + 1 : y; return { e, label: `${e - 1}–${String(e).slice(2)}` }; };

// ---------- tRPC (GET, superjson envelope) ----------
async function trpcLive(proc, input) {
  const meta = input.cursor && input.cursor.date ? { meta: { values: { 'cursor.date': ['Date'] } } } : {};
  const u = `${SITE}/api/trpc/publicFrontendApi.${proc}?input=${encodeURIComponent(JSON.stringify({ json: input, ...meta }))}`;
  for (let a = 0; ; a++) {
    try { const r = await fetch(u); const t = await r.text(); const j = JSON.parse(t); if (!j.result) throw new Error(t.slice(0, 300)); return { t, d: j.result.data.json }; }
    catch (e) { if (a >= 4) throw new Error(`${proc} ${JSON.stringify(input)}: ${e.message}`); await new Promise(r => setTimeout(r, 3000 * (a + 1))); }
  }
}
// paged list, cached page by page in RAW/WI/{dir}/{base}_{n}.json
async function all(proc, input, dir, base) {
  fs.mkdirSync(path.join(RAWD, dir), { recursive: true });
  const out = []; let cursor, page = 0;
  do {
    const f = path.join(RAWD, dir, `${base}_${page++}.json`);
    let d;
    if (fs.existsSync(f) && fs.statSync(f).size) d = JSON.parse(fs.readFileSync(f, 'utf8')).result.data.json;
    else { const r = await trpcLive(proc, { ...input, take: 500, ...(cursor ? { cursor } : {}) }); fs.writeFileSync(f, r.t); d = r.d; }
    out.push(...d.results); cursor = d.results.length === 500 ? d.nextCursor : null;
  } while (cursor);
  return out;
}

// ---------- quote-aware CSV rows of one file (files here are ≤ ~50 MB, one at a time) ----------
function* csvRows(f) {
  const s = fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
  let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cur); yield row; row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); yield row; }
}

// ---------- transaction slices ----------
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
async function txCount(from, to) { return (await trpcLive('getTransactionsTotalCount', { committeeTypeId: [1], dateFrom: from, dateTo: to })).d; }
async function plan(from, to) {
  const n = await txCount(from, to);
  if (n <= CAP - 1000 || from === to) { if (n > CAP) throw new Error(`${from}: ${n} rows on one day exceeds the download limit`); return [{ from, to, n }]; }
  const mid = addDays(from, Math.floor(dayDiff(from, to) / 2));
  return [...await plan(from, mid), ...await plan(addDays(mid, 1), to)];
}
function curl(url, out) { return new Promise((res, rej) => execFile('curl.exe', ['-s', '-f', '--compressed', '--max-time', '900', '-o', out, url], { windowsHide: true }, e => e ? rej(e) : res())); }
function records(f) { let n = -1, stop = false; for (const r of csvRows(f)) { if (r.length < 10) continue; n++; if (/Further download stopped/.test(r[3] || '')) stop = true; } return { n, stop }; }
async function slices() {
  const dir = path.join(RAWD, 'txchunks'); fs.mkdirSync(dir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const months = [];
  for (let d = TX_FROM; d <= today;) { const n = new Date(d + 'T00:00:00Z'); n.setUTCMonth(n.getUTCMonth() + 1); const e = addDays(n.toISOString().slice(0, 10), -1); months.push([d, e]); d = addDays(e, 1); }
  const parts = [];
  for (const [a, b] of months) parts.push(...await plan(a, b));
  let i = 0; const files = [];
  const work = async () => {
    while (i < parts.length) {
      const p = parts[i++]; const f = path.join(dir, `tx_${p.from}_${p.to}.csv`); files.push({ f, ...p });
      if (fs.existsSync(f) && fs.statSync(f).size) continue;
      const q = encodeURIComponent(JSON.stringify({ committeeTypeId: [1], dateFrom: p.from, dateTo: p.to }));
      await curl(`${SITE}/api/data-download/transactions?queryParams=${q}`, f + '.part'); fs.renameSync(f + '.part', f);
    }
  };
  await Promise.all([work(), work(), work()]);
  files.sort((a, b) => a.from.localeCompare(b.from));
  const notes = [];
  for (const s of files) { const r = records(s.f); if (r.stop) throw new Error(`${s.f} hit the download limit`); if (r.n !== s.n) notes.push(`transactions ${s.from}–${s.to}: file has ${r.n} rows, count endpoint now says ${s.n}`); }
  return { files: files.map(s => s.f), notes };
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // reporting periods (Browse Data > Reports download)
  const repCsv = [...csvRows(L.get(ST, `${SITE}/api/data-download/reports?queryParams=${encodeURIComponent('{}')}`, 'reports.csv'))];
  const H = Object.fromEntries(repCsv[0].map((k, i) => [k, i]));
  const period = new Map(repCsv.slice(1).filter(r => r.length > 5).map(r => [Number(r[H.ID]), { start: iso(r[H['Period start']]), end: iso(r[H['Period end']]) }]));

  const cmtes = await all('getCommittees', { committeeTypeId: [1] }, '.', 'committees_state_candidate');
  const byAssigned = new Map(cmtes.map(c => [c.assignedCommitteeId, c]));
  const reports = await all('getReports', { committeeTypeId: [1], sortBy: 'latestSubmissionAt', sortDirection: 'desc' }, 'allreports', 'reports_cand');

  // selected reports per committee
  const rep = new Map(); const byCmte = new Map(); let noPeriod = 0;
  for (const r of reports) {
    const sub = [...r.reportSubmissions].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!sub || !BAL.has(sub.reportType.code)) continue;
    const per = period.get(r.id); if (!per || !per.end || !per.start) { noPeriod++; continue; }
    // termination reports carry an open-ended template period (to 12/31/2099): they end when filed
    const filed = sub.createdAt.slice(0, 10), end = per.end > filed ? filed : per.end;
    const cy = cycleOf(end); if (cy.e < FIRST_CYCLE_END) continue;
    const ac = r.committee.assignedCommitteeId;
    const o = { id: r.id, name: r.name, ac, start: per.start, end, cycle: cy.label, sub, noAct: sub.reportType.isNoActivity, inc: 0, out: 0 };
    rep.set(r.id, o); if (!byCmte.has(ac)) byCmte.set(ac, []); byCmte.get(ac).push(o);
  }
  for (const a of byCmte.values()) a.sort((x, y) => x.end.localeCompare(y.end) || x.start.localeCompare(y.start) || x.id - y.id);

  // filer-cycle accumulators
  const fc = new Map();
  const acc = (ac, cycle) => { const k = ac + '|' + cycle; let e = fc.get(k); if (!e) fc.set(k, e = { ac, cycle, raised: 0, spent: 0, donors: new Map(), payees: new Map(), kinds: {}, lo: null, hi: null, loose: 0 }); return e; };

  const { files, notes } = await slices();
  let txRows = 0, used = 0, unmatched = 0, loose = 0, preScope = 0, otherReg = 0; const why = {};
  const anyRep = new Map(reports.map(r => { const s = [...r.reportSubmissions].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]; const p = period.get(r.id); const end = p && p.end ? (s && p.end > s.createdAt.slice(0, 10) ? s.createdAt.slice(0, 10) : p.end) : null; return [r.id, { code: s ? s.reportType.code : 'none', y: end ? Number(end.slice(0, 4)) : 0, end }]; }));
  const seen = new Set();
  for (const f of files) {
    let T = null;
    for (const r of csvRows(f)) {
      if (!T) { T = Object.fromEntries(r.map((k, i) => [k, i])); continue; }
      if (r.length < 50) continue; txRows++;
      const id = r[T.ID]; if (seen.has(id)) continue; seen.add(id);
      const ac = r[T['Registrant ID']]; if (!byAssigned.has(ac)) { otherReg++; continue; }
      const ids = [...String(r[T.Reports]).matchAll(/\(ID: (\d+)\)/g)].map(m => rep.get(Number(m[1]))).filter(x => x && x.ac === ac && !x.noAct);
      let R = null, cyLabel;
      if (!ids.length) {
        unmatched++;
        const tags = [...String(r[T.Reports]).matchAll(/\(ID: (\d+)\)/g)].map(m => anyRep.get(Number(m[1]))).filter(Boolean);
        const k = !tags.length ? 'no report in Sunshine reports list' : tags.some(x => x.y < 2015) ? 'reports ending before 2015' : tags.map(x => x.code).sort().join('+');
        why[k] = (why[k] || 0) + 1;
        // not on a balance-bearing report (72-hour report only, a no-activity report, or no report at all): still published,
        // in the cycle of its earliest report's period end, else of its own date; it takes no part in the balance checks
        const ends = tags.map(x => x.end).filter(Boolean).sort();
        const when = ends[0] || iso(r[T.Date]);
        if (!when || cycleOf(when).e < FIRST_CYCLE_END) { preScope++; continue; }
        cyLabel = cycleOf(when).label; loose++;
      } else {
        R = ids.reduce((m, x) => (x.end < m.end || (x.end === m.end && x.start < m.start) ? x : m));
        used++; cyLabel = R.cycle;
      }
      const a = cents(r[T.Amount]); const type = r[T['Transaction Type']]; const cat = r[T['Transaction Category']];
      const cash = !NONCASH.has(cat);
      if (cash && R) { if (type === 'Contribution') R.inc += a; else R.out += a; }
      const e = acc(ac, cyLabel);
      const td = iso(r[T.Date]); if (td) { if (!e.lo || td < e.lo) e.lo = td; if (!e.hi || td > e.hi) e.hi = td; }
      if (!R) e.loose++;
      if (type === 'Contribution') {
        e.raised += a;
        const et = r[T['Contributor Entity Type']];
        e.kinds[et] = (e.kinds[et] || 0) + a;
        if (cat === 'Unitemized' || et === 'Anonymous') continue;   // lump / unidentified lines: counted in raised, not listed
        const nm = r[T['Contributor Name (-> Related Payer Name if applicable)']].trim();
        const place = [r[T['Contributor City']].trim(), r[T['Contributor State']].trim()].filter(Boolean).join(', ');
        const k = fold(nm) + '|' + fold(place);
        let d = e.donors.get(k); if (!d) e.donors.set(k, d = { name: nm, c: 0, n: 0, place, occ: new Map() });
        d.c += a; d.n++; const oc = r[T['Contributor Occupation']].trim(); if (oc) d.occ.set(oc, (d.occ.get(oc) || 0) + 1);
      } else if (type === 'Disbursement') {
        if (!cash) continue;
        e.spent += a;
        if (cat === 'Unitemized') continue;   // lump line: counted in spent, not listed
        const nm = r[T['Payee Name']].trim(); const k = fold(nm);
        let p = e.payees.get(k); if (!p) e.payees.set(k, p = { name: nm, c: 0, n: 0, pur: new Map() });
        p.c += a; p.n++; const pu = (r[T['Transaction Purpose']] || r[T['Transaction Category']]).trim(); if (pu) p.pur.set(pu, (p.pur.get(pu) || 0) + a);
      } else throw new Error('unknown transaction type ' + type);
    }
  }

  // roster links: candidate name (first + last) and a ballot event for the roster office/district
  const link = new Map(); const rosterLeft = [], nameOnly = [];
  for (const p of roster) {
    const words = fold(p.name.replace(/,.*$/, '').replace(/"[^"]*"/g, '')).split(' ').filter(w => !/^(JR|SR|II|III|IV)$/.test(w)), last = words[words.length - 1], first = words[0];
    const office = ROSTER_OFFICE[p.office];
    const seat = c => (c.eventConnections || []).some(e => e.office && e.office.name === office && (!/^State (Senate|Assembly)$/.test(office) || new RegExp(`District No\\. 0*${Number(p.district)}$`).test((e.district || {}).name || '')));
    const candWords = c => (c.entityConnections || []).filter(e => e.connectionType.isCandidate).map(e => fold(e.entity.name).split(' '));
    const lastHit = cmtes.filter(c => seat(c) && candWords(c).some(w => w.includes(last)));
    // certain: same office/district, same last name, and the same first name (or one a short form of the other, e.g.
    // Chris / Christopher, Dan / Daniel); otherwise (nicknames such as Chuck / Charles) only when exactly one candidate of
    // that last name holds a committee whose ballot event for this seat is 2020 or later
    let hits = lastHit.filter(c => candWords(c).some(w => w.includes(last) && w.some(x => x !== last && (x.startsWith(first) || first.startsWith(x)) && Math.min(x.length, first.length) >= 3)));
    if (!hits.length) {
      const recent = lastHit.filter(c => (c.eventConnections || []).some(e => e.event && e.event.date >= '2020'));
      if (new Set(lastHit.map(c => candWords(c).map(w => w.join(' ')).join('|'))).size === 1 && recent.length) hits = lastHit;
    }
    if (!hits.length) {
      // Sunshine keeps only a committee's latest ballot event, so an officeholder now running for another office (or a
      // redrawn district) has no committee registered for the seat held. Linked when exactly one candidate in the whole
      // State Candidate registry carries this first + last name and has a ballot event in 2020 or later.
      const byName = cmtes.filter(c => candWords(c).some(w => w[0] === first && w[w.length - 1] === last));
      const persons = new Set(byName.map(c => candWords(c).filter(w => w[0] === first && w[w.length - 1] === last).map(w => w.join(' ')).join('|')));
      if (persons.size === 1 && byName.some(c => (c.eventConnections || []).some(e => e.event && e.event.date >= '2020'))) {
        hits = byName;
        nameOnly.push(`${p.name} (${office}${p.district ? ' ' + p.district : ''}) → ${byName.map(c => `${c.entity.name.trim()} (${c.assignedCommitteeId}), registered for ${(c.eventConnections || []).map(e => [e.office && e.office.name, e.district && e.district.name !== (e.office && e.office.name) ? e.district.name : null].filter(Boolean).join(', ')).filter(Boolean).join('; ')}`).join('; ')}`);
      }
    }
    if (!hits.length) { rosterLeft.push(`${p.name} (${office}${p.district ? ' ' + p.district : ''})`); continue; }
    for (const c of hits) { if (link.has(c.assignedCommitteeId) && link.get(c.assignedCommitteeId).id !== p.id) throw new Error('committee linked twice ' + c.assignedCommitteeId); link.set(c.assignedCommitteeId, p); }
  }

  // office/district for a committee in a cycle: its ballot event in that cycle (latest), else the next one after, else the last before
  const eventFor = (c, e) => {
    const ev = (c.eventConnections || []).filter(x => x.office && x.event && x.event.date).map(x => ({ ...x, y: Number(x.event.date.slice(0, 4)) })).sort((a, b) => a.event.date.localeCompare(b.event.date));
    return ev.filter(x => x.y >= e - 1 && x.y <= e).pop() || ev.find(x => x.y > e) || ev.filter(x => x.y < e - 1).pop() || null;
  };

  const filers = [], checks = [];
  let contribRows = 0, payeeRows = 0, looseFilers = 0;
  const allAc = new Set([...byCmte.keys(), ...[...fc.values()].map(e => e.ac)]);
  for (const ac of allAc) {
    const reps = byCmte.get(ac) || [];
    const c = byAssigned.get(ac);
    if (!c) { notes.push(`reports for registrant ${ac} with no State Candidate registrant record`); continue; }
    const candE = (c.entityConnections || []).find(e => e.connectionType.isCandidate);
    const cand = candE ? candE.entity.name.trim() : c.entity.name.trim();
    const p = link.get(ac);
    const who = p ? p.id : cand;
    // checks across the committee's whole report history
    // no-activity reports state 0/0 placeholders, not balances: they take no part in the balance checks or cash
    const stating = reps.filter(r => !r.noAct);
    // Report templates overlap (Fall Pre-Primary 7/1–7/27 and September Report 7/1–9/23 both start July 1) but filers
    // report sequentially: each report's beginning balance continues the immediately preceding report (verified on the
    // data: 560 of 604 overlapping current-system reports, against 10 of 585 for the report ending before July 1).
    stating.forEach((r, i) => {
      const tag = `${r.cycle} · ${c.entity.name.trim()} (${ac}) report ${r.id} ${r.name} (${r.start}–${r.end})`;
      const committee = `${c.entity.name.trim()} (${ac})`;
      checks.push({ who, cycle: r.cycle, committee, what: `${tag}: stated beginning balance + cash receipts − cash disbursements = stated ending balance`, ours: money(cents(r.sub.startBalance) + r.inc - r.out), official: money(cents(r.sub.endBalance)) });
      const prev = stating[i - 1];
      if (prev) checks.push({ who, cycle: r.cycle, committee, what: `${tag}: beginning balance = ending balance of report ${prev.id} ${prev.name} (${prev.end})`, ours: money(cents(prev.sub.endBalance)), official: money(cents(r.sub.startBalance)) });
    });
    const cycles = [...new Set([...reps.map(r => r.cycle), ...[...fc.values()].filter(e => e.ac === ac).map(e => e.cycle)])].sort();
    for (const cy of cycles) {
      const rs = reps.filter(r => r.cycle === cy);
      const e = fc.get(ac + '|' + cy) || { raised: 0, spent: 0, donors: new Map(), payees: new Map(), kinds: {}, lo: null, hi: null, loose: 0 };
      // cash on hand: the last stated ending balance as of the cycle's last report (carried from an earlier report when
      // the committee filed only no-activity reports since)
      const lastBal = rs.length ? stating.filter(r => r.end <= rs[rs.length - 1].end).pop() : null;
      const ev = eventFor(c, Number(cy.slice(0, 4)) + 1);
      const office = ev ? ev.office.name : null;
      const dm = ev && ev.district ? /District No\. 0*(\d+)$/.exec(ev.district.name) : null;
      const district = ev && ev.district ? (dm ? dm[1] : (ev.branch && ev.branch.name) || ev.district.name) : null;
      const contributors = [...e.donors.values()].sort((a, b) => b.c - a.c).map(d => [d.name, money(d.c), d.n, d.place, [...d.occ.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 1).join('') || '']);
      const payees = [...e.payees.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, [...x.pur.entries()].sort((a, b) => b[1] - a[1]).map(y => y[0])[0] || '']);
      contribRows += contributors.length; payeeRows += payees.length;
      if (e.loose) looseFilers++;
      filers.push({ name: cand, office, district, party: (c.party && c.party.name) || (p ? p.party : null),
        committee: `${c.entity.name.trim()} (${ac})`, id: p ? p.id : null, cycle: cy,
        from: rs.length ? rs.reduce((m, r) => (r.start < m ? r.start : m), rs[0].start) : e.lo, to: rs.length ? rs[rs.length - 1].end : e.hi,
        raised: money(e.raised), spent: money(e.spent), cash: lastBal ? money(cents(lastBal.sub.endBalance)) : null,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
        kinds: Object.fromEntries(Object.entries(e.kinds).map(([k, v]) => [k, money(v)])),
        src: { url: `${SITE}/browse-data/registrant/${c.entity.id}`, label: `Wisconsin Ethics Commission Sunshine, ${c.entity.name.trim()} (registrant ${ac})` } });
    }
  }
  notes.push(`${txRows} State Candidate transaction rows dated ${TX_FROM} on (${seen.size} distinct); ${used} counted on a balance-bearing report; ${unmatched} not on any balance-bearing 2015+ report of their committee (${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ')}), of which ${loose} fall in the 2015–16 cycle or later and are published in their cycle's totals and contributor/payee lists (on ${looseFilers} filer records; they take no part in the balance checks) and ${preScope} belong to periods before 2015–16; ${otherReg} for registrants missing from the State Candidate registrant list`);
  if (noPeriod) notes.push(`${noPeriod} reports missing from the Reports CSV period list (skipped)`);
  const silent = cmtes.filter(c => !allAc.has(c.assignedCommitteeId) && (c.eventConnections || []).some(e => e.event && e.event.date >= '2015'));
  if (silent.length) notes.push(`${silent.length} State Candidate registrants with a 2015-or-later ballot event have filed no report or transaction in Sunshine: ${silent.map(c => `${c.entity.name.trim()} (${c.assignedCommitteeId})`).join('; ')}`);
  if (nameOnly.length) notes.push('officeholders linked by their unique name in the State Candidate registry (committee registered for another office or district): ' + nameOnly.join('; '));
  if (rosterLeft.length) notes.push('officeholders with no committee tied to their current office/district: ' + rosterLeft.join('; '));
  console.log(notes.join('\n'));
  console.log('contributor rows', contribRows, 'payee rows', payeeRows, 'linked filer records', filers.filter(f => f.id).length, 'linked officeholders', new Set(filers.filter(f => f.id).map(f => f.id)).size, '/', roster.length);
  L.write(ST, { authority: 'Wisconsin Ethics Commission', cycle: `2015–16 to ${cycleOf(new Date().toISOString().slice(0, 10)).label}`,
    sources: [
      { label: 'Wisconsin Ethics Commission, Sunshine campaign finance: Browse Data (registrants, reports, transactions)', url: `${SITE}/browse-data` },
      { label: 'Sunshine Reports download (period start/end)', url: `${SITE}/browse-data/reports` },
      { label: 'Sunshine Transactions download, State Candidate committees', url: `${SITE}/browse-data/transactions` }],
    filers, checks, notes });
}
main().catch(e => { console.error(e); process.exit(1); });
