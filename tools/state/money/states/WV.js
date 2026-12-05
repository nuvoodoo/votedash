'use strict';
// West Virginia: Secretary of State, Campaign Finance Reporting System (CFRS, https://cfrs.wvsos.gov), Data Download page
// (https://cfrs.wvsos.gov/public/accessreports?tab=datadownload). The page lists one CSV per record type and year; each file
// is read through the page's own list and link endpoints (see RAW/WV/urls.txt) and cached in RAW/WV/{type}_{year}.csv:
//   registrations_{year}   every committee registered that year (candidate, pre-candidate, PAC, party, caucus,
//                          independent expenditure and electioneering communication committees);
//   contributions_{year}   every itemized contribution (monetary, in-kind, other income, transfers of excess funds, returns);
//   expenditures_{year}    every itemized expenditure (and disbursements of excess funds, returns);
//   loans_{year}, debts_{year}  loans, loan payments / forgiveness, debts and debt payments;
//   filed_reports_{year}   every filed report (name, period, due and filed dates, original or amended).
// The files are not valid CSV: fields holding commas (names, addresses, committee names) are mostly unquoted, and some rows
// open a quote that never closes. Lines are therefore split on CRLF and fields on commas, a field is quoted only when it both
// opens and closes with a quote, and a line with too many fields is re-assembled from its anchors (date + amount; the address
// ends in two spaces), keeping every row.
// Filers: EVERY registration in the agency's registration files from 2006 on that has activity (or a registration) in a cycle
// from 2015-16 on, one record per committee per two-year cycle (odd year + election year, by transaction date; a committee
// with no activity is placed in the cycle of its registration). The agency's data carries no cycle, office, district or party
// field and states no totals, so there are no agency totals to check against; raised / spent are summed from the itemized rows.
// Officeholders are linked on name and the office + district the same person ran for in the state's certified election results.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'WV';
const PAGE = 'https://cfrs.wvsos.gov/public/accessreports?tab=datadownload';
const DIR = path.join(L.RAW, ST);
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const ELECT = path.join(__dirname, '../../certified/data', ST + '.json');
const DASH = String.fromCharCode(0x2013);
const cyc = y => { const e = y % 2 ? y + 1 : y; return `${e - 1}${DASH}${String(e).slice(2)}`; };
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;
const fold = s => String(s || '').normalize('NFD').replace(new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g'), '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/, AMT = /^-?\d*\.?\d+$/;

// one line -> fields; a field is quoted only when it opens AND closes with a quote before a comma / the line end
function fields(line) {
  const out = []; let i = 0;
  for (;;) {
    if (line[i] === '"') { const m = /^"((?:[^"]|"")*)"(?=,|$)/.exec(line.slice(i)); if (m) { out.push(m[1].replace(/""/g, '"')); i += m[0].length; if (i >= line.length) break; i++; continue; } }
    const j = line.indexOf(',', i);
    if (j < 0) { out.push(line.slice(i)); break; }
    out.push(line.slice(i, j)); i = j + 1;
  }
  return out;
}
const lines = f => fs.readFileSync(f, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
const ADDREND = /\S\s{2}$/;
const ADDRSTART = /^\s*(\d|P\.?\s*O\.?\b|box\b|rt\b|route\b|rr\b|hc\b|suite\b|ste\b|apt\b|unit\b|#)/i;
// the trailing fields [name, address, (employer)] of a row whose commas were not escaped
function tail(body, n) {
  if (body.length === n) return body.map(clean);
  if (body.length < n) return body.concat(Array(n - body.length).fill('')).map(clean);
  let end = -1;
  for (let k = 1; k <= body.length - (n - 1) - 0 && k < body.length; k++) if (ADDREND.test(body[k]) && body[k].trim()) { end = k; break; }
  if (end < 0) { // no address-looking field: the address (and employer) are empty
    return n === 3 ? [clean(body.slice(0, body.length - 2).join(',')), clean(body[body.length - 2]), clean(body[body.length - 1])] : [clean(body.slice(0, body.length - 1).join(',')), clean(body[body.length - 1])];
  }
  let st = end; for (let k = 1; k <= end; k++) if (ADDRSTART.test(body[k])) { st = k; break; }
  const name = body.slice(0, st).filter(x => x !== '').join(','), addr = body.slice(st, end + 1).join(','), rest = body.slice(end + 1).join(',');
  return n === 3 ? [clean(name), clean(addr), clean(rest)] : [clean(name), clean(addr)];
}
// read a transaction file: [{ id, committee, cand, cat, kind, sub, date, amt, type, name, addr, emp, filed }]
// layout: id, committee, candidate, TransactionType, category, [purpose], date, amount, party type, name, address, [employer], filed
function read(type, y) {
  const f = path.join(DIR, `${type}_${y}.csv`); if (!fs.existsSync(f)) return [];
  const ls = lines(f); ls.shift();
  const dateAt = { contributions: 5, expenditures: 6, loans: 5, debts: 6 }[type];
  const out = [];
  for (const line of ls) {
    let f0 = fields(line);
    let i = -1; for (let k = 3; k < f0.length - 1; k++) if (DATE.test(f0[k]) && AMT.test(f0[k + 1])) { i = k; break; }
    if (i < 0) { out.push({ bad: line }); continue; }
    const shift = i - dateAt; // commas inside the committee / candidate name
    if (shift > 0) f0 = [f0[0], f0.slice(1, 2 + shift).join(','), ...f0.slice(2 + shift)];
    else if (shift < 0) { out.push({ bad: line }); continue; }
    const filed = f0[f0.length - 1], body = f0.slice(dateAt + 3, f0.length - 1), ptype = f0[dateAt + 2];
    const r = { id: f0[0], committee: clean(f0[1]), cand: clean(f0[2]), cat: f0[4], purpose: type === 'expenditures' || type === 'debts' ? clean(f0[5]) : '', date: f0[dateAt], amt: cents(f0[dateAt + 1]), ptype: clean(ptype), filed };
    if (type === 'contributions') [r.name, r.addr, r.emp] = tail(body, 3); else [r.name, r.addr] = tail(body, 2);
    out.push(r);
  }
  return out;
}
const place = a => { const p = clean(a).split(/\s{2,}/); const t = clean(a) ? clean(a).replace(/\s+/g, ' ') : ''; if (!t) return null; const m = /([A-Za-z.' -]+?)[ ,]+([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/.exec(t); return m ? `${m[1].trim()}, ${m[2]}` : t; };

// ---------- registrations
const REG = new Map(); // id -> { id, committee, cand, ctype, sub, date, status }
const regRows = [];
for (let y = 2006; y <= 2026; y++) {
  const f = path.join(DIR, `registrations_${y}.csv`); if (!fs.existsSync(f)) continue;
  const ls = lines(f); ls.shift();
  for (const line of ls) {
    const a = fields(line); if (a.length < 7) { console.log('registration row?', line); continue; }
    // committee / candidate names with commas: the last 4 fields are type, subtype, date, status
    const n = a.length, st = a[n - 1], date = a[n - 2], sub = a[n - 3], ct = a[n - 4], mid = a.slice(1, n - 4);
    const rec = { id: a[0], committee: clean(mid[0]), cand: clean(mid.slice(1).join(',')), ctype: clean(ct), sub: clean(sub), date, status: clean(st), y };
    if (mid.length > 2 || !DATE.test(date)) rec.odd = line;
    regRows.push(rec); REG.set(rec.id, rec); // the latest registration row of an id names it
  }
}

// ---------- accumulate per committee per cycle
const acc = new Map(); // id|cycle -> accumulator
const get = (id, c) => { const k = id + '|' + c; let e = acc.get(k); if (!e) acc.set(k, e = { id, cycle: c, recv: 0, ret: 0, inkind: 0, spent: 0, sret: 0, loaned: 0, don: new Map(), ink: new Map(), pay: new Map(), loans: new Map(), debts: new Map(), kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 }, lo: null, hi: null, last: null, n: 0, rows: { contributions: 0, expenditures: 0, loans: 0, debts: 0 }, retN: 0, sretN: 0, payN: 0, dpayN: 0, cents: { con: 0, exp: 0, loan: 0, debt: 0 } }); return e; };
const seen = (e, d) => { if (!e.lo || d < e.lo) e.lo = d; if (!e.hi || d > e.hi) e.hi = d; e.n++; };
const bump = (m, key, rec, a) => { let e = m.get(key); if (!e) m.set(key, e = { ...rec, c: 0, n: 0, x: new Set() }); e.c += a; e.n++; return e; };
const names = new Map(); // id -> latest transaction committee / candidate name (for ids missing from the registration files)
const KIND = { Individual: 'individual', 'Political Action Committee': 'committee', 'Independent Expenditure Committee': 'committee', 'Political Party Committee / Caucus Campaign Committee': 'party', Self: 'self' };
const stats = { rows: 0, bad: 0, byType: {}, dup: 0 };
const dupSeen = new Set();
for (const type of ['contributions', 'expenditures', 'loans', 'debts']) {
  for (let y = 2015; y <= 2026; y++) {
    for (const r of read(type, y)) {
      if (r.bad) { stats.bad++; console.log('unparsed row', type, y, r.bad.slice(0, 160)); continue; }
      stats.rows++; stats.byType[type] = (stats.byType[type] || 0) + 1;
      const dk = type + '|' + y + '|' + JSON.stringify(r); if (dupSeen.has(dk)) stats.dup++; else dupSeen.add(dk);
      const d = DATE.test(r.date) ? r.date : (DATE.test(r.filed) ? r.filed : `${y}-01-01`);
      const e = get(r.id, cyc(+d.slice(0, 4))); seen(e, d); e.rows[type]++; e.cents[{ contributions: 'con', expenditures: 'exp', loans: 'loan', debts: 'debt' }[type]] += r.amt;
      if (!names.has(r.id) || d > names.get(r.id).d) names.set(r.id, { d, committee: r.committee, cand: r.cand });
      const pl = place(r.addr), key = fold(r.name) + '|' + fold(pl);
      if (type === 'contributions') {
        if (r.cat === 'In-Kind') { e.inkind += r.amt; bump(e.ink, key, { name: r.name, pl, emp: r.emp }, r.amt); continue; }
        const sign = r.cat === 'Return' ? -1 : 1; // a Return is money handed back to the contributor
        if (sign < 0) e.ret += r.amt; e.recv += sign * r.amt;
        const k = KIND[r.ptype] || 'other'; e.kinds[k] += sign * r.amt;
        const x = bump(e.don, key, { name: r.name, pl, emp: r.emp }, sign * r.amt); if (sign < 0) { x.n--; e.retN++; } if (!x.emp && r.emp) x.emp = r.emp;
      } else if (type === 'expenditures') {
        const sign = r.cat === 'Return' ? -1 : 1; // a Return is money handed back by the payee
        e.spent += sign * r.amt; if (sign < 0) e.sret += r.amt;
        const x = bump(e.pay, fold(r.name), { name: r.name }, sign * r.amt); if (sign < 0) { x.n--; e.sretN++; } if (r.purpose) x.x.add(r.purpose);
      } else if (type === 'loans') {
        const x = bump(e.loans, key, { name: r.name, pl, paid: 0, forgiven: 0 }, r.cat === 'Loans' ? r.amt : 0);
        if (r.cat === 'Loans') e.loaned += r.amt; else { x.n--; e.payN++; if (r.cat === 'Loan Payment') x.paid += r.amt; else x.forgiven += r.amt; }
      } else {
        const x = bump(e.debts, key, { name: r.name, pl, paid: 0 }, r.cat === 'Debts' ? r.amt : 0);
        if (r.cat !== 'Debts') { x.n--; e.dpayN++; x.paid += r.amt; } else if (r.purpose) x.x.add(r.purpose);
      }
    }
  }
}
// registrations place a committee in its registration cycle even when it has no itemized activity
for (const r of regRows) { const d = DATE.test(r.date) ? r.date : `${r.y}-01-01`; if (+d.slice(0, 4) >= 2015) { const e = get(r.id, cyc(+d.slice(0, 4))); e.reg = r; } }
// filed reports: period covered per committee and cycle
const reps = new Map();
for (let y = 2014; y <= 2026; y++) {
  const f = path.join(DIR, `filed_reports_${y}.csv`); if (!fs.existsSync(f)) continue;
  const ls = lines(f); ls.shift();
  for (const line of ls) {
    const a = fields(line); const n = a.length; if (n < 10 || !a[0]) continue;
    const s = a[n - 5], en = a[n - 4]; if (!DATE.test(en)) continue;
    const e = acc.get(a[0] + '|' + cyc(+en.slice(0, 4))); if (!e) continue;
    if (!e.rs || s < e.rs) e.rs = s; if (!e.re || en > e.re) e.re = en; e.reports = (e.reports || 0) + 1;
  }
}

// ---------- officeholder links: roster name + the office / district the same person ran for in the certified results
const roster = fs.existsSync(ROSTER) ? JSON.parse(fs.readFileSync(ROSTER, 'utf8')) : [];
const NICK = { TOM: 'THOMAS', MIKE: 'MICHAEL', BILL: 'WILLIAM', BOB: 'ROBERT', JIM: 'JAMES', DAVE: 'DAVID', JOE: 'JOSEPH', DAN: 'DANIEL', DON: 'DONALD', DOUG: 'DOUGLAS', RICK: 'RICHARD', DICK: 'RICHARD', TONY: 'ANTHONY', CHRIS: 'CHRISTOPHER', STEVE: 'STEPHEN', KEN: 'KENNETH', PAT: 'PATRICK', TIM: 'TIMOTHY', ED: 'EDWARD', JEFF: 'JEFFREY', MATT: 'MATTHEW', ANDY: 'ANDREW', CHUCK: 'CHARLES', CHARLIE: 'CHARLES', BEN: 'BENJAMIN', SAM: 'SAMUEL', LARRY: 'LAWRENCE', JERRY: 'GERALD', GREG: 'GREGORY', RON: 'RONALD', DEBBIE: 'DEBORAH', KATE: 'KATHERINE', BECKY: 'REBECCA', MIKEY: 'MICHAEL' };
const toks = s => fold(String(s).replace(/,\s*(JR|SR|II|III|IV)\b.*$/i, '').replace(/[()"'`\u2018\u2019\u201c\u201d]/g, ' ')).split(' ').filter(w => w && !/^(JR|SR|II|III|IV|MR|DR|HON)$/.test(w));
const nameKey = s => { const t = toks(s); const last = t[t.length - 1] || '', pre = t.slice(0, -1); const init = []; for (const w of pre) { if (w.length === 1) init.push(w); else break; } const set = new Set(pre); if (init.length > 1) set.add(init.join('')); return { first: pre[0] || '', last, set: [...set], all: t }; };
const firstOk = (a, b) => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) || NICK[a] === b || NICK[b] === a || (NICK[a] && NICK[a] === NICK[b]);
const sameName = (a, b) => { const x = nameKey(a), y = nameKey(b); return !!x.last && x.last === y.last && x.set.some(p => p.length > 1 && y.set.some(q => q.length > 1 && firstOk(p, q))); };const OFF = { upper: ['u', 'STATE SENATE'], lower: ['l', 'HOUSE OF DELEGATES'], Governor: ['x', 'GOVERNOR'], 'Secretary of State': ['x', 'SECRETARY OF STATE'], 'State Treasurer': ['x', 'TREASURER'], 'State Auditor': ['x', 'AUDITOR'], 'Attorney General': ['x', 'ATTORNEY GENERAL'], 'Commissioner of Agriculture': ['x', 'COMMISSIONER OF AGRICULTURE'] };
const ranFor = new Map(); // "o|office|d" -> candidate names
if (fs.existsSync(ELECT)) for (const c of JSON.parse(fs.readFileSync(ELECT, 'utf8')).contests) { const k = [c.o, c.office, c.d == null ? '' : c.d].join('|'); (ranFor.get(k) || ranFor.set(k, []).get(k)).push(...c.c.map(x => x[0])); }
const candRegs = [...REG.values()].filter(r => r.cand && /Candidate/.test(r.ctype));
const linkOf = new Map(), linkNotes = [];
roster.forEach((p, i) => {
  const o = OFF[p.office]; if (!o) { linkNotes.push(`${p.name}: office ${p.office} not recognized`); return; }
  const ran = (ranFor.get([o[0], o[1], o[0] === 'x' ? '' : p.district].join('|')) || []).filter(n => sameName(n, p.name));
  if (!ran.length) { linkNotes.push(`${p.name} (${p.office}${p.district ? ' ' + p.district : ''}): not on the 2016-2026 ballot for that seat in the certified results`); return; }
  if (roster.some((q, j) => j !== i && sameName(q.name, p.name))) { linkNotes.push(`${p.name}: another roster member shares the name`); return; }
  const hits = candRegs.filter(r => sameName(r.cand, p.name) || ran.some(n => sameName(r.cand, n)));
  if (!hits.length) { linkNotes.push(`${p.name}: no candidate committee under that name`); return; }
  for (const h of hits) { if (linkOf.has(h.id) && linkOf.get(h.id) !== p) linkNotes.push(`${h.cand} (${h.id}) matches ${p.name} and ${linkOf.get(h.id).name}: left unlinked`), linkOf.set(h.id, null); else if (!linkOf.has(h.id)) linkOf.set(h.id, p); }
});

// ---------- filer records
const filers = [];
let nCon = 0, nPay = 0, nInk = 0;
for (const e of [...acc.values()].sort((a, b) => a.id.localeCompare(b.id) || a.cycle.localeCompare(b.cycle))) {
  const reg = REG.get(e.id), nm = names.get(e.id) || {};
  const committeeName = clean(reg ? reg.committee : nm.committee) || e.id, cand = clean(reg ? reg.cand : nm.cand);
  const isCand = reg ? /Candidate/.test(reg.ctype) : !!cand;
  const typ = reg ? [reg.ctype, reg.sub].filter(Boolean).join(' - ') : (isCand ? 'State Candidate' : null);
  const p = linkOf.get(e.id) || null;
  const donors = [...e.don.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, x.pl, x.emp || null]);
  const ink = [...e.ink.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, x.pl, x.emp || null]);
  const pay = [...e.pay.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, [...x.x].slice(0, 6).join('; ') || null]);
  const loans = [...e.loans.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, x.pl, [x.paid ? `repaid $${money(x.paid).toFixed(2)}` : '', x.forgiven ? `forgiven $${money(x.forgiven).toFixed(2)}` : ''].filter(Boolean).join('; ') || null]);
  const debts = [...e.debts.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, [...x.x].slice(0, 4).join('; ') || null, x.paid ? `paid $${money(x.paid).toFixed(2)}` : null]);
  nCon += donors.length; nPay += pay.length; nInk += ink.length;
  const label = `${isCand ? cand : committeeName}`;
  filers.push({
    rec: `${e.id}|${e.cycle}`, name: isCand ? cand : committeeName, office: reg ? reg.ctype : null, district: null, party: null,
    ...(typ && !isCand ? { type: typ } : {}), committee: `${committeeName} (${typ || 'committee'}, ${e.cycle})`, id: p ? p.id : null, cycle: e.cycle,
    from: e.rs || e.lo || null, to: e.re && (!e.hi || e.re > e.hi) ? e.re : (e.hi || e.re || null),
    raised: money(e.recv), spent: money(e.spent), cash: null,
    inkindTotal: e.inkind ? money(e.inkind) : undefined, loaned: e.loaned ? money(e.loaned) : undefined, returned: e.ret ? money(e.ret) : undefined,
    kinds: Object.fromEntries(Object.entries(e.kinds).map(([k, v]) => [k, money(v)])),
    top: donors.slice(0, 10).map(x => [x[0], x[1]]), contributors: donors, payees: pay, inkind: ink.length ? ink : undefined, loans: loans.length ? loans : undefined, debts: debts.length ? debts : undefined,
    regId: e.id,
    src: { url: PAGE, label: `West Virginia Secretary of State, Campaign Finance Reporting System data download: ${label} (${committeeName}, ${e.cycle})` },
  });
}

// reconciliation: every parsed row is in exactly one itemized entry (or counted as a return / loan payment / debt payment against one)
const checks = [], sum = (it, f) => { let s = 0; for (const x of it) s += f(x); return s; };
const T = { contributions: [0, 0], expenditures: [0, 0], loans: [0, 0], debts: [0, 0] }, R = { contributions: [0, 0], expenditures: [0, 0], loans: [0, 0], debts: [0, 0] };
for (const e of acc.values()) {
  const v = a => [...a.values()];
  T.contributions[0] += e.rows.contributions; T.contributions[1] += e.cents.con; R.contributions[0] += sum(v(e.don), x => x.n) + sum(v(e.ink), x => x.n) + e.retN; R.contributions[1] += e.recv + 2 * e.ret + e.inkind;
  T.expenditures[0] += e.rows.expenditures; T.expenditures[1] += e.cents.exp; R.expenditures[0] += sum(v(e.pay), x => x.n) + e.sretN; R.expenditures[1] += e.spent + 2 * e.sret;
  T.loans[0] += e.rows.loans; T.loans[1] += e.cents.loan; R.loans[0] += sum(v(e.loans), x => x.n) + e.payN; R.loans[1] += e.loaned + sum(v(e.loans), x => x.paid + x.forgiven);
  T.debts[0] += e.rows.debts; T.debts[1] += e.cents.debt; R.debts[0] += sum(v(e.debts), x => x.n) + e.dpayN; R.debts[1] += sum(v(e.debts), x => x.c + x.paid);
}
for (const k of Object.keys(T)) {
  checks.push({ who: 'WV all filers', what: `every ${k} row parsed from the files is in one itemized entry of a filer record (rows)`, ours: R[k][0], official: stats.byType[k] });
  checks.push({ who: 'WV all filers', what: `every ${k} row parsed from the files is in one itemized entry of a filer record (dollars)`, ours: money(R[k][1]), official: money(T[k][1]) });
}
console.log('reconciliation', JSON.stringify({ parsedRows: stats.byType, inEntriesRows: Object.fromEntries(Object.entries(R).map(([k, v]) => [k, v[0]])), dollars: Object.fromEntries(Object.entries(R).map(([k, v]) => [k, money(v[1])])) }));const notes = [
  'Source: the Data Download files of the West Virginia Secretary of State\'s Campaign Finance Reporting System (registrations, contributions, expenditures, loans, debts and filed reports, one file per year, 2006 to 2026). Every row of every file ships.',
  'The agency\'s files carry no cycle, office, district or party field and state no totals, so cycles are two-year periods (odd year + election year) assigned by transaction date, and raised / spent are summed from the itemized rows. A committee with no itemized activity appears in the cycle it registered in.',
  'raised = contributions of every kind except in-kind (monetary, other income, transfers of excess funds) less returned contributions; in-kind contributions, loans and debts are listed separately; spent = every itemized expenditure and disbursement of excess funds less returns from payees.',
  'Contributors, payees, lenders and debts are listed as the agency files them, summed per name and place; the agency files no employer for expenditures.',
  `Rows filed more than once with identical content (${stats.dup} of ${stats.rows}) are kept as filed.`,
  'Officeholders are linked on name and on the seat the same person ran for in the state\'s certified election results; every other committee ships with no link.',
];
if (linkNotes.length) console.log('not linked:', linkNotes.join('; '));
console.log('rows', stats.rows, stats.byType, 'unparsed', stats.bad, 'dup rows', stats.dup, '; registrations', REG.size, '; linked committees', [...linkOf.values()].filter(Boolean).length, 'officeholders', new Set([...linkOf.values()].filter(Boolean).map(p => p.id)).size, '/', roster.length, '; contributor rows', nCon, 'payee rows', nPay, 'in-kind rows', nInk);
const regIds = new Set(regRows.map(r => r.id)), missing = new Set(); for (const e of acc.values()) if (!regIds.has(e.id)) missing.add(e.id);
console.log('committees with activity but no registration row:', missing.size);
for (const f of filers) delete f.regId;
L.write(ST, {
  authority: 'West Virginia Secretary of State, Campaign Finance Reporting System', cycle: `Two-year cycles 2015${DASH}16 through 2025${DASH}26 (odd year + election year, by transaction date)`,
  sources: [
    { label: 'West Virginia Campaign Finance Reporting System, public Data Download (registrations, contributions, expenditures, loans, debts, filed reports)', url: PAGE },
    { label: 'West Virginia Campaign Finance Reporting System, Data Download file list service', url: 'https://cfrs.wvsos.gov/api/Public-Service/AccessReport/getDataDownloadDataList' },
  ],
  filers, checks, notes,
});
