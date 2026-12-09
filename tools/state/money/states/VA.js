'use strict';
// Virginia: Department of Elections campaign finance bulk CSVs (COMET filings), one folder per month submitted:
// https://apps.elections.virginia.gov/SBE_CSV/CF/{YYYY_MM}/ with Report.csv (cover), ScheduleA.csv (itemized cash
// contributions over $100), ScheduleB.csv (itemized in-kind), ScheduleD.csv (itemized expenditures), ScheduleG.csv
// (statement of funds: stated Schedule A/B/D totals) and ScheduleH.csv (summary: beginning balance, receipts, payments,
// ending balance). The monthly folders use one layout from 2012_03 on; this reads 2014_01 to the latest month.
// Filers: every Candidate Campaign Committee for a state office (House of Delegates, Senate of Virginia, Governor,
// Lieutenant Governor, Attorney General), from the office the committee states on its reports. Regular reports only
// (large-contribution 24/48-hour reports are re-reported on the next regular report). For each committee + report
// period the current version is the highest AmendmentCount, then the latest SubmittedDate.
// Cycle: the office's regular election cycle on the Jan 1 – Dec 31 pattern the agency stamps on reports (House: two
// years ending in an odd year; Senate: four years ending 2019, 2023, 2027; statewide: four years ending 2017, 2021, 2025,
// 2029). The ElectionCycle stamped on each report is the cycle the committee registered for and is not updated when the
// committee keeps filing (CC-22-00004's 2024–26 reports are stamped 2020–23), so it is not used for grouping.
// Cycles ending 2016 or later are published.
// raised = sum of Schedule H "contributions received"; spent = sum of Schedule H "total payments made"; cash = the last
// report's Schedule H "expendable funds balance".
// Checks per report: sum of Schedule A rows = Schedule G "Schedule A total"; Schedule B rows = Schedule G "Schedule B
// total"; Schedule D rows = Schedule G "Schedule D total"; beginning + receipts − payments = ending (Schedule H); and,
// per committee, each report starts the day after the previous report ends and its beginning balance = the previous
// report's ending balance. Failures are published as discrepancies on the filer.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'VA';
const BASE = 'https://apps.elections.virginia.gov/SBE_CSV/CF/';
const SEARCH = 'https://cfreports.elections.virginia.gov/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST = [2014, 1]; // statewide cycles ending 2017 start Jan 1, 2014
const MIN_CYCLE_END = 2016;
const LINK_FROM = 2023; // current House and Senate districts were first elected in 2023

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(L.num(v || 0) * 100);
const money = c => c / 100;
const day = s => String(s || '').slice(0, 10);
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// plain request with an honest client name (the CDN refuses curl's default agent string); cached in RAW/VA/{month}/
function get(m, name) {
  const f = path.join(L.RAW, ST, m, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '900', '-A', 'votedash-money-importer', '-o', f + '.part', BASE + m + '/' + name], { windowsHide: true });
  fs.renameSync(f + '.part', f);
  return f;
}
function months() {
  const out = []; const now = new Date();
  for (let [y, m] = FIRST; y < now.getFullYear() || (y === now.getFullYear() && m <= now.getMonth() + 1); m === 12 ? (y++, m = 1) : m++) out.push(`${y}_${String(m).padStart(2, '0')}`);
  return out;
}
// The CSVs quote every field but do not escape quotes inside fields (e.g. nicknames), so a generic CSV parser loses
// rows. Every field is quoted, so a record is "f1","f2",…,"fn": split on "," and join physical lines until n fields.
function* rows(f) {
  const lines = L.text(f).split(/\r?\n/);
  const split = s => s.slice(1, -1).split('","').map(x => x.replace(/""/g, '"'));
  const head = split(lines[0].trim()); const n = head.length; const h = Object.fromEntries(head.map((k, i) => [k, i]));
  let buf = null;
  for (let i = 1; i < lines.length; i++) {
    buf = buf == null ? lines[i] : buf + '\n' + lines[i];
    if (!buf) { buf = null; continue; }
    if (!(buf.startsWith('"') && buf.endsWith('"') && buf.length > 1)) continue;
    const x = split(buf);
    if (x.length < n) continue;
    if (x.length > n) throw new Error(`${f}: record with ${x.length} fields (expected ${n}) at line ${i + 1}`);
    yield new Proxy(x, { get: (t, k) => (k in h ? t[h[k]] : t[k]) }); buf = null;
  }
  if (buf) throw new Error(`${f}: unterminated record at end`);
}
function officeOf(r) {
  // filers type these fields freely ("Member, House Of Delegates" / "HD" / "State House"; district "034", "79", or
  // "House Of Delegates - 49th District"; sometimes the two fields are swapped)
  const o = fold(r.OfficeSought), d = fold(r.District), s = o + ' | ' + d;
  const n = (/(?:^|[ |])(\d{1,3})(?:ST|ND|RD|TH)?(?= DISTRICT|$| \|)/.exec(d) || /(?:^|[ |])(\d{1,3})(?:ST|ND|RD|TH)?(?= DISTRICT|$| \|)/.exec(o) || [])[1];
  if (/\bHD\b|DEL[A-Z]{0,2}ATE|HOUSE OF DEL|STATE HOUSE/.test(s)) return ['lower', n ? String(Number(n)) : null];
  if (/\bSD\b|SENAT/.test(s)) return ['upper', n ? String(Number(n)) : null];
  if (/LIEUTENANT|\bLT GOV|^LG$/.test(o) || (/^LG$/.test(d) && /^(N ?A)?$/.test(o))) return ['Lieutenant Governor', null];
  if (/GOVERNOR/.test(o)) return ['Governor', null];
  if (/ATTORNEY GENERAL|^AG$/.test(o)) return ['Attorney General', null];
  return [null, null];
}
const STATEWIDE = { Governor: 1, 'Lieutenant Governor': 1, 'Attorney General': 1 };
// the office's next regular cycle containing date s (Jan 1 – Dec 31 pattern the agency stamps on its cycles)
function regularCycle(office, s) {
  const y = Number(s.slice(0, 4));
  let len, anchor;
  if (office === 'lower' || /^General Assembly/.test(office)) { len = 2; anchor = 2019; } else if (office === 'upper') { len = 4; anchor = 2019; } else if (office in STATEWIDE || /^Statewide/.test(office)) { len = 4; anchor = 2017; } else return null;
  let end = y; while (((end - anchor) % len + len) % len) end++;
  return { start: `${end - len + 1}-01-01`, end: `${end}-12-31` };
}
const label = c => { const a = c.start.slice(0, 4), b = c.end.slice(0, 4); return a === b ? a : `${a}–${b.slice(2)}`; };
const personName = (x) => clean(x.IsIndividual === 'True' ? [x.FirstName, x.MiddleName, x.LastOrCompanyName, x.Suffix].filter(Boolean).join(' ') : x.LastOrCompanyName);

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const ms = months(), folders = [];
  // ---- pass 1: report covers
  const reps = new Map(), unread = [];
  for (const m of ms) {
    let f; try { f = get(m, 'Report.csv'); } catch (e) { console.log('no folder', m); continue; }
    folders.push(m);
    for (const r of rows(f)) {
      if (r.FilingType !== 'Report') continue;
      const isCC = r.CommitteeType === 'Candidate Campaign Committee';
      let office = isCC ? officeOf(r) : [null, null];
      if (isCC && !office[0]) {
        // office left blank or unreadable: the committee name states it ("Friends of X for Delegate", "X for Lt. Governor")
        // (only when the office field names no office at all: blank, "0.00", "N/A")
        const c = fold(r.CommitteeName), sw = r.IsStateWide === 'True', ga = r.IsGeneralAssembly === 'True', blank = !/[A-Z]{3}/.test(fold(r.OfficeSought));
        const dn = (/^\d{1,3}$/.exec(clean(r.District)) || [])[0] ? String(Number(clean(r.District))) : null;
        if (blank) office = /DEL[A-Z]{0,2}ATE|HOUSE OF DEL/.test(c) || (ga && /\bHOUSE\b/.test(c)) ? ['lower', dn] : /SENAT/.test(c) ? ['upper', dn]
          : /LIEUTENANT|\bLT GOV/.test(c) || (sw && /\bLG\b/.test(c)) ? ['Lieutenant Governor', null] : /ATTORNEY GENERAL/.test(c) || (sw && /\bAG\b/.test(c)) ? ['Attorney General', null] : /GOVERNOR/.test(c) ? ['Governor', null] : office;
        // still unreadable: resolved below from the same committee's other reports, else from the agency's own
        // General Assembly / statewide flag
        if (!office[0] && (sw || ga || blank)) office = [sw ? '?sw' : ga ? '?ga' : '?', dn, clean(r.OfficeSought)];
      }
      const prev = reps.get(r.ReportId);
      if (prev && prev.submitted >= r.SubmittedDate) continue;
      reps.set(r.ReportId, { id: r.ReportId, code: r.CommitteeCode, committee: clean(r.CommitteeName), cand: clean(r.CandidateName), office, party: clean(r.Party), start: day(r.StartDate), end: day(r.EndDate),
        ctype: clean(r.CommitteeType), local: r.IsLocal === 'True', ofRaw: clean(r.OfficeSought), distRaw: clean(r.District),
        amend: Number(r.AmendmentCount || 0), submitted: r.SubmittedDate, noact: r.NoActivity === 'True',
        account: String(r.AccountId || '').replace(/[{}]/g, '').toLowerCase() });
    }
  }
  // reports whose office could not be read take the chamber / office the same committee states on its other reports
  const known = new Map();
  for (const r of reps.values()) if (r.office[0] && !r.office[0].startsWith('?')) { const s = known.get(r.code) || new Set(); s.add(r.office[0]); known.set(r.code, s); }
  for (const [id, r] of reps) {
    if (!r.office[0] || !r.office[0].startsWith('?')) continue;
    const s = known.get(r.code);
    if (s && s.size === 1) r.office = [[...s][0], [...s][0] in STATEWIDE ? null : r.office[1]];
    // the office field names some other office (Commonwealth's Attorney, Clerk of Court, U.S. House): shipped as filed, outside the state-office cycles
    else if (/[A-Z]{3}/.test(fold(r.office[2]))) { unread.push(`${r.code} ${r.committee} "${r.office[2]}"`); r.office = [null, null]; }
    // no office stated and no state-office flag: shipped as filed
    else if (r.office[0] === '?') r.office = [null, null];
    // office left blank / "0.00" on every report: the agency's own General Assembly / statewide flag is all that is stated
    else r.office = [r.office[0] === '?ga' ? 'General Assembly (chamber not stated)' : 'Statewide (office not stated)', r.office[0] === '?ga' ? r.office[1] : null];
  }
  if (unread.length) console.log('flagged state office but the report names another office (shipped as filed):', [...new Set(unread)].join(' ; '));
  // current version of each report period per committee
  const byCmte = new Map();
  for (const r of reps.values()) {
    const m = byCmte.get(r.code) || new Map(); byCmte.set(r.code, m);
    const k = r.start + '|' + r.end, cur = m.get(k);
    if (!cur || r.amend > cur.amend || (r.amend === cur.amend && r.submitted > cur.submitted)) m.set(k, r);
  }
  // cycle of each current report; keep cycles ending MIN_CYCLE_END or later
  const sel = new Map(), groups = new Map(), unplaced = [];
  for (const [code, m] of byCmte) {
    for (const r of m.values()) {
      // state-office candidate committees: the office's regular cycle; every other filer (local-office candidates, other
      // offices, PACs, party, referendum, inaugural, out-of-state committees): the calendar year of the report
      const c = r.office[0] ? regularCycle(r.office[0], r.end) : { start: r.end.slice(0, 4) + '-01-01', end: r.end.slice(0, 4) + '-12-31' };
      if (!c) { unplaced.push(`${r.id} ${r.code} ${r.office}`); continue; }
      if (Number(c.end.slice(0, 4)) < MIN_CYCLE_END) continue;
      r.cycle = c; r.gk = code + '|' + c.start + '|' + c.end; sel.set(r.id, r);
      const g = groups.get(r.gk) || { code, cycle: c, list: [], donors: new Map(), payees: new Map(), loans: [], debts: [] }; g.list.push(r); groups.set(r.gk, g);
    }
  }
  console.log('reports', reps.size, 'current versions in cycles >=', MIN_CYCLE_END, sel.size, 'groups', groups.size, 'unplaced', unplaced.length, unplaced.slice(0, 20).join('; '));
  // ---- pass 2: schedules (a report's schedules may sit in any month's folder; rows dedupe by their schedule id)
  const sumA = new Map(), sumB = new Map(), sumD = new Map(), sumC = new Map(), sumI = new Map(), sumEr = new Map(), sumEp = new Map(), sumF = new Map(), G = new Map(), H = new Map(), seen = new Set();
  const add = (map, id, c) => map.set(id, (map.get(id) || 0) + c);
  const contrib = (r, sid, sums, kind) => {
    const rep = sel.get(r.ReportId); if (!rep) return;
    if (seen.has(sid)) return; seen.add(sid);
    const c = cents(r.Amount); add(sums, r.ReportId, c);
    const g = groups.get(rep.gk), nm = personName(r);
    const loc = [clean(r.City), clean(r.StateCode)].filter(Boolean).join(', '), emp = [clean(r.NameOfEmployer), clean(r.OccupationOrTypeOfBusiness)].filter(Boolean).join(' / ');
    const k = fold(nm) + '|' + fold(loc) + '|' + kind;
    const e = g.donors.get(k) || { name: nm, c: 0, n: 0, loc, emp, last: '', kind }; e.c += c; e.n++;
    if (rep.end >= e.last) { e.last = rep.end; if (emp) e.emp = emp; }
    g.donors.set(k, e);
  };
  for (const m of folders) {
    for (const r of rows(get(m, 'ScheduleA.csv'))) contrib(r, 'A' + r.ScheduleAId, sumA, 'cash');
    for (const r of rows(get(m, 'ScheduleB.csv'))) contrib(r, 'B' + r.ScheduleBId, sumB, 'in-kind');
    for (const r of rows(get(m, 'ScheduleC.csv'))) contrib(r, 'C' + r.ScheduleCId, sumC, 'other receipt: ' + (clean(r.ReceiptType) || 'type not stated'));
    for (const r of rows(get(m, 'ScheduleD.csv'))) {
      const rep = sel.get(r.ReportId); if (!rep) continue;
      const sid = 'D' + r.ScheduleDId; if (seen.has(sid)) continue; seen.add(sid);
      const c = cents(r.Amount); add(sumD, r.ReportId, c);
      const g = groups.get(rep.gk), nm = personName(r), k = fold(nm) + '|expenditure';
      const e = g.payees.get(k) || { name: nm, c: 0, n: 0, why: new Map(), kind: 'expenditure' }; e.c += c; e.n++;
      const w = clean(r.ItemOrService); if (w) e.why.set(w, (e.why.get(w) || 0) + 1);
      g.payees.set(k, e);
    }
    for (const r of rows(get(m, 'ScheduleI.csv'))) {
      const rep = sel.get(r.ReportId); if (!rep) continue;
      const sid = 'I' + r.ScheduleIId; if (seen.has(sid)) continue; seen.add(sid);
      const c = cents(r.Amount); add(sumI, r.ReportId, c);
      const g = groups.get(rep.gk), nm = personName(r), k = fold(nm) + '|other disbursement';
      const e = g.payees.get(k) || { name: nm, c: 0, n: 0, why: new Map(), kind: 'other disbursement' }; e.c += c; e.n++;
      const w = clean(r.TypeOfDisposition); if (w) e.why.set(w, (e.why.get(w) || 0) + 1);
      g.payees.set(k, e);
    }
    for (const r of rows(get(m, 'ScheduleE.csv'))) {
      const rep = sel.get(r.ReportId); if (!rep) continue;
      const sid = 'E' + r.ScheduleEId; if (seen.has(sid)) continue; seen.add(sid);
      const c = cents(r.Amount), g = groups.get(rep.gk), rcv = r.TransactionType === 'R';
      add(rcv ? sumEr : sumEp, r.ReportId, c);
      const lender = clean(r.LenderIsIndividual === 'True' ? [r.LenderFirstName, r.LenderMiddleName, r.LenderLastOrCompanyName, r.LenderSuffix].filter(Boolean).join(' ') : r.LenderLastOrCompanyName);
      const co = clean(r.CoBorrowerIsIndividual === 'True' ? [r.CoBorrowerFirstName, r.CoBorrowerMiddleName, r.CoBorrowerLastOrCompanyName, r.CoBorrowerSuffix].filter(Boolean).join(' ') : r.CoBorrowerLastOrCompanyName);
      g.loans.push([lender, day(r.TransactionDate) || clean(r.TransactionDate), money(c), rcv ? 'received' : r.TransactionType === 'P' ? 'repaid' : clean(r.TransactionType), money(cents(r.LoanBalance)), [clean(r.LenderCity), clean(r.LenderState)].filter(Boolean).join(', '), co]);
    }
    for (const r of rows(get(m, 'ScheduleF.csv'))) {
      const rep = sel.get(r.ReportId); if (!rep) continue;
      const sid = 'F' + r.ScheduleFId; if (seen.has(sid)) continue; seen.add(sid);
      const c = cents(r.Amount), g = groups.get(rep.gk);
      add(sumF, r.ReportId, c);
      g.debts.push([personName(r), day(r.TransactionDate) || clean(r.TransactionDate), money(c), clean(r.PurposeOfObligation), [clean(r.City), clean(r.StateCode)].filter(Boolean).join(', ')]);
    }
    for (const r of rows(get(m, 'ScheduleG.csv'))) if (sel.has(r.ReportId)) G.set(r.ReportId, { a: cents(r.ScheduleATotal), b: cents(r.ScheduleBTotal), d: cents(r.ScheduleDTotal) });
    for (const r of rows(get(m, 'ScheduleH.csv'))) if (sel.has(r.ReportId)) H.set(r.ReportId, { beg: cents(r.BeginningBalance), rec: cents(r.ContributionsReceived), recAll: cents(r.ContributionsAndReceiptsReceived), pay: cents(r.TotalPaymentsMade), end: cents(r.ExpendableFundsBalance), c: cents(r.ScheduleCTotal), lr: cents(r.LoansReceivedTotal), lp: cents(r.LoansPaidTotal), i: cents(r.ScheduleITotal), debt: cents(r.TotalUnPaidDebts) });
    console.log('schedules', m);
  }

  // ---- officeholder links: a committee is linked when one of its reports in a cycle from LINK_FROM on names the
  // roster member's seat and surname; every cycle of that committee is then the same person
  const link = new Map(), left = [];
  for (const p of roster) {
    const words = fold(p.name.replace(/,.*$/, '').replace(/"[^"]*"/g, '')).split(' '), last = words[words.length - 1], first = words[0];
    const cand = new Map();
    for (const r of reps.values()) { // every version: an amendment sometimes drops the office text the original stated
      const c = regularCycle(r.office[0], r.end);
      if (!c || Number(c.end.slice(0, 4)) < LINK_FROM) continue;
      if (r.office[0] !== p.office) continue;
      if (p.office === 'upper' || p.office === 'lower') { if (r.office[1] !== String(p.district)) continue; }
      if (!fold(r.cand).split(' ').includes(last)) continue;
      cand.set(r.code, (cand.get(r.code) || []).concat(r));
    }
    let codes = [...cand.keys()];
    // same surname, same seat: keep the committees whose candidate first name matches (e.g. Gretchen vs David Bulova)
    if (codes.length > 1) { const f = codes.filter(c => cand.get(c).some(r => fold(r.cand).split(' ').includes(first))); if (f.length) codes = f; }
    // districts left blank on every report since LINK_FROM: link only on chamber + first and last name, and only when exactly one committee fits
    if (!codes.length && (p.office === 'upper' || p.office === 'lower')) {
      const alt = new Map();
      for (const r of reps.values()) {
        const c = regularCycle(r.office[0], r.end);
        if (!c || Number(c.end.slice(0, 4)) < LINK_FROM || r.office[0] !== p.office || r.office[1]) continue;
        const w = fold(r.cand).split(' '); if (!w.includes(last) || !w.includes(first)) continue;
        alt.set(r.code, true);
      }
      if (alt.size === 1) codes = [...alt.keys()];
    }
    if (!codes.length) { left.push(`${p.name} (${p.office} ${p.district || ''}): no committee`); continue; }
    for (const c of codes) { if (link.has(c) && link.get(c) !== p.id) throw new Error('committee linked twice ' + c); link.set(c, p.id); }
  }

  // ---- filer records and checks
  const filers = [], checks = [], allByCode = new Map();
  for (const r of reps.values()) allByCode.set(r.code, (allByCode.get(r.code) || []).concat(r));
  for (const a of allByCode.values()) a.sort((x, y) => y.end.localeCompare(x.end) || y.submitted.localeCompare(x.submitted));
  const ordered = [...groups.values()].sort((a, b) => a.code.localeCompare(b.code) || a.cycle.start.localeCompare(b.cycle.start));
  let missing = 0;
  for (const g of ordered) {
    const list = g.list.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    const latest = list[list.length - 1];
    const id = link.get(g.code) || null;
    // office/district/party/name as filed on the cycle's latest report that states them
    // (any version of the committee's reports in the cycle: amendments sometimes drop the district the original stated)
    const versions = (allByCode.get(g.code) || []).filter(r => r.end >= g.cycle.start && r.end <= g.cycle.end && r.office[0] === latest.office[0]);
    const withSeat = [...list].reverse().find(r => r.office[0] in STATEWIDE || r.office[1]) || versions.find(r => r.office[1]) || latest;
    const party = ([...list].reverse().find(r => r.party) || {}).party || null;
    const state = !!latest.office[0], isCC = latest.ctype === 'Candidate Campaign Committee';
    const f = { name: isCC && latest.cand ? latest.cand : latest.committee, office: state ? withSeat.office[0] : (isCC ? (latest.ofRaw || null) : latest.ctype), district: state ? withSeat.office[1] : (isCC ? (latest.distRaw || null) : null), party, type: latest.ctype, local: latest.local || undefined, committee: `${latest.committee} (${g.code})`, id, cycle: label(g.cycle),
      from: list[0].start, to: latest.end, raised: 0, spent: 0, cash: null, top: [], contributors: [], payees: [],
      src: { url: latest.account ? SEARCH + 'Committee/Index/' + latest.account : SEARCH, label: `Virginia Department of Elections campaign finance reports, committee ${g.code}` } };
    const who = id || f.name, tag = `${g.code} cycle ${f.cycle}`; f.rec = tag;
    let raised = 0, spent = 0, cash = null;
    for (const r of list) {
      const gg = G.get(r.id), h = H.get(r.id);
      if (!h) {
        missing++;
        checks.push({ who, rec: tag, what: `${tag}: report ${r.id} (${r.start}–${r.end}) has a Schedule H summary in the bulk data`, ours: 'no', official: 'yes' });
      } else {
        raised += h.rec; spent += h.pay; cash = h.end;
        checks.push({ who, rec: tag, what: `${tag}: report ${r.id} (${r.start}–${r.end}) beginning + receipts − payments = ending balance`, ours: money(h.beg + h.recAll - h.pay), official: money(h.end) });
      }
      if (h) {
        checks.push({ who, rec: tag, what: `: report  Schedule C rows = Schedule H Schedule C total`, ours: money(sumC.get(r.id) || 0), official: money(h.c) });
        checks.push({ who, rec: tag, what: `: report  Schedule E loans received = Schedule H loans received total`, ours: money(sumEr.get(r.id) || 0), official: money(h.lr) });
        checks.push({ who, rec: tag, what: `: report  Schedule E loans paid = Schedule H loans paid total`, ours: money(sumEp.get(r.id) || 0), official: money(h.lp) });
        checks.push({ who, rec: tag, what: `: report  Schedule F debts = Schedule H total unpaid debts`, ours: money(sumF.get(r.id) || 0), official: money(h.debt) });
        checks.push({ who, rec: tag, what: `: report  Schedule I rows = Schedule H Schedule I total`, ours: money(sumI.get(r.id) || 0), official: money(h.i) });
      }
      if (gg) {
        checks.push({ who, rec: tag, what: `${tag}: report ${r.id} (${r.start}–${r.end}) Schedule A rows = Schedule G Schedule A total`, ours: money(sumA.get(r.id) || 0), official: money(gg.a) });
        checks.push({ who, rec: tag, what: `${tag}: report ${r.id} Schedule B rows = Schedule G Schedule B total`, ours: money(sumB.get(r.id) || 0), official: money(gg.b) });
        checks.push({ who, rec: tag, what: `${tag}: report ${r.id} Schedule D rows = Schedule G Schedule D total`, ours: money(sumD.get(r.id) || 0), official: money(gg.d) });
      } else if (!r.noact) {
        checks.push({ who, rec: tag, what: `${tag}: report ${r.id} (${r.start}–${r.end}) has a Schedule G statement in the bulk data`, ours: 'no', official: 'yes' });
      }
    }
    g.who = who; g.tag = tag;
    f.raised = money(raised); f.spent = money(spent); f.cash = cash == null ? null : money(cash);
    // a lump line filed as a contributor named only "Unitemized" stays in the totals but is not a contributor
    const donors = [...g.donors.values()].filter(e => !/^(unitemized\s*)+$/i.test(e.name)).sort((a, b) => b.c - a.c || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
    f.contributors = donors.map(e => [e.name, money(e.c), e.n, e.loc, e.emp, e.kind]);
    // top = the largest contributors (Schedule A cash + Schedule B in-kind, summed per contributor); other receipts are not contributions
    const tm = new Map(); for (const e of donors) if (e.kind === 'cash' || e.kind === 'in-kind') { const k = fold(e.name) + '|' + fold(e.loc), x = tm.get(k) || [e.name, 0]; x[1] += e.c; tm.set(k, x); }
    f.top = [...tm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(x => [x[0], money(x[1])]);
    f.payees = [...g.payees.values()].sort((a, b) => b.c - a.c || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind)).map(e => [e.name, money(e.c), e.n, [...e.why.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '', e.kind]);
    // loans (Schedule E: [lender, date, amount, received|repaid, loan balance, city/state, co-borrower]) and debts (Schedule F: [creditor, date, amount, purpose, city/state])
    if (g.loans.length) f.loans = g.loans.sort((a, b) => a[1].localeCompare(b[1]));
    if (g.debts.length) f.debts = g.debts.sort((a, b) => a[1].localeCompare(b[1]));
    filers.push(f);
  }
  // carry-forward checks run over each committee's reports in date order (across its cycles)
  const byCode = new Map();
  for (const r of sel.values()) byCode.set(r.code, (byCode.get(r.code) || []).concat(r));
  for (const list of byCode.values()) {
    list.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    for (let i = 1; i < list.length; i++) {
      const pv = list[i - 1], r = list[i], g = groups.get(r.gk), h = H.get(r.id), ph = H.get(pv.id);
      checks.push({ who: g.who, rec: g.tag, what: `${g.tag}: report ${r.id} starts the day after report ${pv.id} ends`, ours: new Date(Date.parse(pv.end) + 864e5).toISOString().slice(0, 10), official: r.start });
      if (ph && h) checks.push({ who: g.who, rec: g.tag, what: `${g.tag}: report ${r.id} beginning balance = report ${pv.id} ending balance`, ours: money(ph.end), official: money(h.beg) });
    }
  }
  if (left.length) console.log('not linked:', left.join('; '));
  console.log('reports without Schedule H:', missing);
  const linkedIds = new Set(filers.filter(f => f.id).map(f => f.id));
  const notes = [
    'Every committee type the agency publishes ships: candidate campaign committees (state offices; local offices and any other office as filed, marked local where the agency flags them), political action committees, political party committees, referendum committees, inaugural committees and out-of-state political committees. The itemized lists are Schedule A (cash contributions), Schedule B (in-kind) and Schedule D (expenditures); Schedule C other receipts (interest, refunds, transfers) are listed with the contributors and Schedule I other disbursements with the payees, each row carrying its kind (cash, in-kind, other receipt: type; expenditure, other disbursement); Schedule E loans and Schedule F debts are the loans and debts lists on each filer. Each is checked against the Schedule H total.',
    'Cycle: state-office candidate committees use the regular election cycle of the office (below); every other filer is one record per calendar year of its reports.',
    'Regular reports only; large-contribution (24/48-hour) reports are re-reported on the next regular report. Amended reports replace the original for the same period.',
    "Cycle = the office's regular election cycle on the agency's Jan 1 – Dec 31 cycle pattern (House: 2 years ending in an odd year; Senate: 4 years ending 2019/2023/2027; statewide: 4 years ending 2017/2021/2025/2029). The ElectionCycle stamped on each report is the cycle the committee registered for and is not updated when a committee keeps filing (e.g. CC-22-00004 reports for 2024–26 are stamped 2020–23), so it is not used to group reports.",
    'raised = Schedule H contributions received (itemized + unitemized + in-kind as the agency totals them); the agency committee page\'s "Contributions Received" column also includes Schedule C other receipts.',
    `${roster.length - linkedIds.size} of ${roster.length} officeholders not linked: ${left.join('; ')}`,
  ];
  // every filer type ships; the output is written one filer at a time as gzip members (the full contributor lists are too
  // large for a single JSON.stringify)
  const bad = checks.filter(c => c.ours !== c.official);
  const badBy = new Map(); for (const c of bad) (badBy.get(c.rec) || badBy.set(c.rec, []).get(c.rec)).push(c);
  for (const f of filers) { if (f.rec != null) { const mine = badBy.get(f.rec); if (mine) f.issues = mine.map(c => ({ what: c.what, ours: c.ours, official: c.official })); else delete f.issues; } }
  for (const f of filers) delete f.rec;
  const head = { state: ST, authority: 'Virginia Department of Elections', cycle: '2016\u20132026', built: new Date().toISOString().slice(0, 10),
    sources: [{ label: 'Virginia Department of Elections campaign finance bulk data (CSV), months submitted ' + folders[0] + ' to ' + folders[folders.length - 1], url: BASE },
      { label: 'Virginia Department of Elections campaign finance reports (committee pages)', url: SEARCH }],
    checks: { n: checks.length, failed: bad.map(c => ({ who: c.who, what: c.what, ours: c.ours, official: c.official })) }, notes };
  // parts: VA.json.gz = header; VA.N.json.gz = the filers, one part per ~120 MB of JSON (keeps every file under GitHub's 100 MB and every JSON.parse small)
  const DIRD = path.join(__dirname, '../data'); fs.mkdirSync(DIRD, { recursive: true });
  for (const p of fs.readdirSync(DIRD)) if (p.startsWith(ST + '.') && /\.json(\.gz)?(\.part)?$/.test(p)) fs.rmSync(path.join(DIRD, p), { force: true });
  const zl = require('zlib'); let size = 0;
  const writeGz = (file, strings) => { const fd = fs.openSync(file, 'w'); let buf = [], bl = 0; const flush = () => { if (!bl) return; const s = Buffer.from(buf.join(''), 'utf8'); size += s.length; fs.writeSync(fd, zl.gzipSync(s, { level: 6 })); buf = []; bl = 0; };
    for (const s of strings) { buf.push(s); bl += s.length; if (bl > 16e6) flush(); } flush(); fs.closeSync(fd); };
  writeGz(path.join(DIRD, ST + '.json.gz'), [JSON.stringify(head).slice(0, -1) + ',"filers":[],"dropped":[]}']);
  let pn = 0, cur = [], cl = 0;
  const closePart = () => { if (!cur.length) return; pn++; writeGz(path.join(DIRD, `${ST}.${pn}.json.gz`), ['{"filers":[', ...cur.map((s, i) => (i ? ',' : '') + s), ']}']); cur = []; cl = 0; };
  for (const f of filers) { const s = JSON.stringify(f); cur.push(s); cl += s.length; if (cl > 120e6) closePart(); }
  closePart();  console.log(ST, filers.length, 'filers;', checks.length, 'checks,', bad.length, 'failed; parts', pn, 'uncompressed bytes', size);  console.log('filers', filers.length, 'linked records', filers.filter(f => f.id).length, 'officeholders linked', linkedIds.size, '/', roster.length,
    'contributor rows', filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', filers.reduce((s, f) => s + f.payees.length, 0));
}
main();
