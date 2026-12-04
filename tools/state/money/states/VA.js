'use strict';
// Virginia: Department of Elections campaign finance bulk CSVs (COMET filings), one folder per month filed:
// https://apps.elections.virginia.gov/SBE_CSV/CF/{YYYY_MM}/ with Report.csv (cover), ScheduleA.csv (itemized cash
// contributions over $100), ScheduleB.csv (itemized in-kind), ScheduleG.csv (statement of funds: stated Schedule A/B
// totals) and ScheduleH.csv (summary: beginning balance, receipts, payments, ending balance).
// Period: Jan 1, 2025 through the latest filed report (regular reports only; large-contribution 24/48-hour reports are
// re-reported on the next regular report). Amended reports replace the original for the same period.
// Checks per report: sum of Schedule A rows = Schedule G "Schedule A total"; sum of Schedule B rows = Schedule G
// "Schedule B total"; beginning balance + receipts − payments = ending balance (Schedule H); and each report's beginning
// balance = the previous report's ending balance.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'VA';
const BASE = 'https://apps.elections.virginia.gov/SBE_CSV/CF/';
const SEARCH = 'https://cfreports.elections.virginia.gov/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FROM = '2025-01-01';

const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(L.num(v || 0) * 100);
const money = c => c / 100;
const day = s => String(s || '').slice(0, 10);

function months() {
  const out = []; const now = new Date();
  for (let y = 2025, m = 1; y < now.getFullYear() || (y === now.getFullYear() && m <= now.getMonth() + 1); m === 12 ? (y++, m = 1) : m++) out.push(`${y}_${String(m).padStart(2, '0')}`);
  return out;
}
// The CSVs quote every field but do not escape quotes inside fields (e.g. nicknames), so a generic CSV parser loses
// rows. Every field is quoted, so a record is "f1","f2",…,"fn": split on "," and join physical lines until n fields.
function rows(f) {
  const lines = L.text(f).split(/\r?\n/);
  const split = s => s.slice(1, -1).split('","').map(x => x.replace(/""/g, '"'));
  const head = split(lines[0].trim()); const n = head.length; const h = Object.fromEntries(head.map((k, i) => [k, i]));
  const out = []; let buf = null;
  for (let i = 1; i < lines.length; i++) {
    buf = buf == null ? lines[i] : buf + '\n' + lines[i];
    if (!buf) { buf = null; continue; }
    if (!(buf.startsWith('"') && buf.endsWith('"') && buf.length > 1)) continue;
    const x = split(buf);
    if (x.length < n) continue;
    if (x.length > n) throw new Error(`${f}: record with ${x.length} fields (expected ${n}) at line ${i + 1}`);
    out.push(new Proxy(x, { get: (t, k) => (k in h ? t[h[k]] : t[k]) })); buf = null;
  }
  if (buf) throw new Error(`${f}: unterminated record at end`);
  return out;
}
function officeOf(r) {
  // filers type these fields freely ("Member, House Of Delegates" / "HD" / "State House"; district "034", "79", or
  // "House Of Delegates - 49th District"; sometimes the two fields are swapped)
  const o = fold(r.OfficeSought), d = fold(r.District), s = o + ' | ' + d;
  const n = (/(?:^|[ |])(\d{1,3})(?:ST|ND|RD|TH)?(?= DISTRICT|$| \|)/.exec(d) || /(?:^|[ |])(\d{1,3})(?:ST|ND|RD|TH)?(?= DISTRICT|$| \|)/.exec(o) || [])[1];
  if (/\bHD\b|DELEGATE|STATE HOUSE/.test(s)) return ['lower', n ? String(Number(n)) : null];
  if (/\bSD\b|SENAT/.test(s)) return ['upper', n ? String(Number(n)) : null];
  if (/LIEUTENANT GOVERNOR|LT GOVERNOR/.test(o)) return ['Lieutenant Governor', null];
  if (/GOVERNOR/.test(o)) return ['Governor', null];
  if (/ATTORNEY GENERAL/.test(o)) return ['Attorney General', null];
  return [o, null];
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const reps = new Map(), A = new Map(), B = new Map(), G = new Map(), H = new Map(), sources = [];
  for (const m of months()) {
    let f;
    try { f = L.get(ST, BASE + m + '/Report.csv', m + '/Report.csv'); } catch (e) { console.log('no folder yet', m); continue; }
    sources.push(m);
    for (const r of rows(f)) {
      if (r.CommitteeType !== 'Candidate Campaign Committee' || r.FilingType !== 'Report' || !(day(r.EndDate) >= FROM)) continue;
      reps.set(r.ReportId, { id: r.ReportId, code: r.CommitteeCode, committee: r.CommitteeName, cand: r.CandidateName, office: officeOf(r), start: day(r.StartDate), end: day(r.EndDate),
        amend: Number(r.AmendmentCount || 0), submitted: r.SubmittedDate, cycle: r.ElectionCycle, month: m, account: String(r.AccountId || '').replace(/[{}]/g, '').toLowerCase() });
    }
  }
  // schedules (kept only for the reports above; a report's schedules may sit in any month's folder)
  const keep = (map, r) => { if (!reps.has(r.ReportId)) return; const a = map.get(r.ReportId) || []; a.push({ Amount: r.Amount, IsIndividual: r.IsIndividual, FirstName: r.FirstName, MiddleName: r.MiddleName, LastOrCompanyName: r.LastOrCompanyName, Suffix: r.Suffix }); map.set(r.ReportId, a); };
  const pick = (r, ks) => Object.fromEntries(ks.map(k => [k, r[k]]));
  for (const m of sources) {
    for (const r of rows(L.get(ST, BASE + m + '/ScheduleA.csv', m + '/ScheduleA.csv'))) keep(A, r);
    for (const r of rows(L.get(ST, BASE + m + '/ScheduleB.csv', m + '/ScheduleB.csv'))) keep(B, r);
    for (const r of rows(L.get(ST, BASE + m + '/ScheduleG.csv', m + '/ScheduleG.csv'))) if (reps.has(r.ReportId)) G.set(r.ReportId, pick(r, ['ScheduleATotal', 'ScheduleBTotal', 'AllContributionsTotal']));
    for (const r of rows(L.get(ST, BASE + m + '/ScheduleH.csv', m + '/ScheduleH.csv'))) if (reps.has(r.ReportId)) H.set(r.ReportId, pick(r, ['BeginningBalance', 'ContributionsReceived', 'ContributionsAndReceiptsReceived', 'TotalPaymentsMade', 'ExpendableFundsBalance', 'TotalInKindAndExpenditures']));
  }

  // current version of each report period per committee (highest amendment count, then latest submission)
  const byCmte = new Map();
  for (const r of reps.values()) {
    if (!(r.end >= FROM)) continue;
    const m = byCmte.get(r.code) || new Map(); byCmte.set(r.code, m);
    const k = r.start + '|' + r.end, cur = m.get(k);
    if (!cur || r.amend > cur.amend || (r.amend === cur.amend && r.submitted > cur.submitted)) m.set(k, r);
  }

  const filers = [], checks = [], left = [];
  for (const p of roster) {
    const words = fold(p.name.replace(/,.*$/, '').replace(/"[^"]*"/g, '')).split(' '), last = words[words.length - 1], first = words[0];
    let codes = [...byCmte.entries()].filter(([, m]) => [...m.values()].some(r => r.office[0] === p.office && (r.office[1] == null || r.office[1] === String(p.district)) && (p.office in { upper: 1, lower: 1 } ? r.office[1] != null : true) && fold(r.cand).split(' ').includes(last)));
    // same surname, same seat: keep the one whose first name matches (e.g. Gretchen vs David Bulova)
    if (codes.length > 1) { const f = codes.filter(([, m]) => [...m.values()].some(r => fold(r.cand).split(' ').includes(first))); if (f.length) codes = f; }
    // the same person with a closed and a new committee for the same seat: use the committee that filed most recently
    if (codes.length > 1) {
      const latest = ([, m]) => [...m.values()].reduce((a, r) => (r.end > a ? r.end : a), '');
      codes.sort((a, b) => latest(b).localeCompare(latest(a)));
      left.push(`${p.name}: ${codes.length} committees for this seat (${codes.map(c => c[0]).join(', ')}); only the most recent, ${codes[0][0]}, is used`);
      codes = [codes[0]];
    }
    if (codes.length !== 1) { left.push(`${p.name} (${p.office} ${p.district || ''}: ${codes.length} committees)`); continue; }
    const [code, m] = codes[0];
    const list = [...m.values()].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    let prev = null; const donors = new Map();
    let raised = 0, spent = 0;
    for (const r of list) {
      const g = G.get(r.id), h = H.get(r.id);
      if (!g || !h) { checks.push({ who: p.id, what: `report ${r.id} has Schedules G and H`, ours: 0, official: 1 }); continue; }
      const sa = A.get(r.id) || [], sb = B.get(r.id) || [];
      checks.push({ who: p.id, what: `report ${r.id} (${r.start}–${r.end}) Schedule A rows = Schedule G Schedule A total`, ours: money(sa.reduce((s, x) => s + cents(x.Amount), 0)), official: money(cents(g.ScheduleATotal)) });
      checks.push({ who: p.id, what: `report ${r.id} Schedule B rows = Schedule G Schedule B total`, ours: money(sb.reduce((s, x) => s + cents(x.Amount), 0)), official: money(cents(g.ScheduleBTotal)) });
      checks.push({ who: p.id, what: `report ${r.id} beginning + receipts − payments = ending balance`, ours: money(cents(h.BeginningBalance) + cents(h.ContributionsAndReceiptsReceived) - cents(h.TotalPaymentsMade)), official: money(cents(h.ExpendableFundsBalance)) });
      if (prev) {
        checks.push({ who: p.id, what: `report ${r.id} starts the day after report ${prev.r.id} ends`, ours: new Date(Date.parse(prev.r.end) + 864e5).toISOString().slice(0, 10), official: r.start });
        checks.push({ who: p.id, what: `report ${r.id} beginning balance = report ${prev.r.id} ending balance`, ours: money(cents(prev.h.ExpendableFundsBalance)), official: money(cents(h.BeginningBalance)) });
      }
      raised += cents(h.ContributionsReceived); spent += cents(h.TotalPaymentsMade);
      for (const x of [...sa, ...sb]) {
        const nm = (x.IsIndividual === 'True' ? [x.FirstName, x.MiddleName, x.LastOrCompanyName, x.Suffix].filter(Boolean).join(' ') : x.LastOrCompanyName).replace(/\s+/g, ' ').trim();
        const k = nm.toUpperCase(); const e = donors.get(k) || { name: nm, c: 0 }; e.c += cents(x.Amount); donors.set(k, e);
      }
      prev = { r, h };
    }
    if (!prev) { left.push(`${p.name} (no complete report in period)`); continue; }
    const firstRep = list[0];
    filers.push({ name: prev.r.cand.replace(/\s+/g, ' ').trim(), office: p.office, district: p.district || null, party: p.party, committee: `${prev.r.committee} (${code})`, id: p.id,
      from: firstRep.start, to: prev.r.end, raised: money(raised), spent: money(spent), cash: money(cents(prev.h.ExpendableFundsBalance)),
      top: [...donors.values()].sort((a, b) => b.c - a.c).slice(0, 10).map(e => [e.name, money(e.c)]),
      src: { url: prev.r.account ? SEARCH + 'Committee/Index/' + prev.r.account : SEARCH, label: `Virginia Department of Elections campaign finance reports, committee ${code}` } });
  }
  if (left.length) console.log('left out:', left.join('; '));
  L.write(ST, { authority: 'Virginia Department of Elections', cycle: '2025–26',
    sources: [{ label: 'Virginia Department of Elections campaign finance bulk data (CSV), months filed ' + sources[0] + ' to ' + sources[sources.length - 1], url: BASE }],
    filers, checks });
}
main();
