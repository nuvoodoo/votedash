'use strict';
// Kentucky — Kentucky Registry of Election Finance (KREF) public search, https://secure.kentucky.gov/kref/publicsearch/
// KREF keeps one campaign account per candidate per election (a primary, general, special or unexpired-term election on a
// date). Every account for a state office (General Assembly, statewide executive incl. the Governor/Lt. Governor slate,
// Supreme Court, Court of Appeals, Circuit and District judges) in every KREF election from 2016 on ships as one filer
// record; the cycle label is KREF's own election ("11/3/2026 General").
// Sources (all KREF's own public, no-login pages and CSV exports):
//   - election dates / types / offices: GetAllElectionDates, BallotSearch/GetElectionTypeByDate, GetOfficeByDate_Type
//   - accounts: CandidateSearch (HTML: account id, location, receipts, expenses; one search per party gives the party)
//     and ExportSearch (CSV of the same search)
//   - per account: CandidateSearch/CandidateReports/{id} (each report: beginning balance, total receipts, total
//     expenditures, ending balance) and CandidateSearch/ContributorDetails/{reportId} (the report's receipts breakdown:
//     total monetary receipts, total in-kind contributions, expenditures)
//   - every contribution (itemized, unitemized, anonymous, cash, in-kind, loans, transfers) per election + office:
//     ExportContributors CSV; every expenditure per election + office: Export CSV (GetExpenditure search)
// Checks per report: beginning + receipts − expenditures = ending; ending = next report's beginning; Σ exported
// contributions for the report = stated monetary receipts + stated in-kind contributions; Σ exported expenditures
// (excluding in-kind given) = stated expenditures. Per account: Σ report receipts / expenditures = the account's campaign
// totals in the candidate search.
const fs = require('fs');
const path = require('path');
const { RAW, get, csv, num, write } = require('../lib');
const DATA = path.join(__dirname, '..', 'data');   // where lib write() puts {XX}.json

const ST = 'KY';
const B = 'https://secure.kentucky.gov/kref/publicsearch';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/KY.json');
const FIRST_YEAR = 2016;
const OFFICES = new Set(['STATE REPRESENTATIVE', 'STATE SENATOR (EVEN)', 'STATE SENATOR (ODD)', 'GOVERNOR', 'SLATE',
  'ATTORNEY GENERAL', 'SECRETARY OF STATE', 'AUDITOR OF PUBLIC ACCOUNTS', 'STATE TREASURER', 'COMMISSIONER OF AGRICULTURE',
  'SUPREME COURT JUDGE', 'SUPREME COURT JUSTICE', 'COURT OF APPEALS JUDGE', 'CIRCUIT JUDGE', 'DISTRICT COURT JUDGE']);
const PARTIES = ['Republican', 'Democratic', 'Libertarian', 'Independent', 'Other', 'NotApplicable'];
const PHASE = process.argv[2] || 'all';   // 'index' = searches + exports only; 'crawl' = + account/report pages; 'all' = + build

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let fetched = 0;
// a KREF page/export, downloaded once (sequential, with a pause and retries) and cached in RAW/KY/{name}
function fetch(url, name) {
  const f = path.join(RAW, ST, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
  for (let a = 1; ; a++) {
    try { get(ST, url, name); sleep(250); fetched++; if (fetched % 200 === 0) console.log('fetched', fetched); return fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); }
    catch (e) { try { fs.unlinkSync(f); } catch (_) {} if (a >= 5) throw new Error('fetch failed ' + url); console.log('retry', a, url); sleep(3000 * a); }
  }
}
const json = (url, name) => JSON.parse(fetch(url, name));
const safe = s => s.replace(/[^A-Za-z0-9]+/g, '_');
const enc = encodeURIComponent;
const cents = v => { const s = String(v).replace(/[$,\s]/g, ''); const neg = /^\(.*\)$/.test(s); const n = num(s.replace(/[()]/g, '')); if (!Number.isFinite(n)) return null; return Math.round(n * 100) * (neg ? -1 : 1); };
const usd = c => c == null ? null : Math.round(c) / 100;
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const dec = s => sp(s).replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const pad = d => { const [m, dd, y] = d.split('/'); return `${m.padStart(2, '0')}/${dd.padStart(2, '0')}/${y}`; };
const nkey = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const title = s => String(s).toLowerCase().replace(/(^|[\s(\-/])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const rows = text => { const r = csv(text); const h = r.shift() || []; return r.filter(x => x.length > 1).map(x => Object.fromEntries(h.map((k, i) => [k, x[i] == null ? '' : x[i]]))); };

// ---- 1. elections and offices -------------------------------------------------------------------------------------
const dates = json(B + '/GetAllElectionDates', 'idx/dates.json').filter(d => +d.split('/')[2] >= FIRST_YEAR);
const races = [];   // { date, type, office }
for (const d of dates) {
  for (const t of json(`${B}/BallotSearch/GetElectionTypeByDate?electionDate=${enc(d)}`, `idx/types_${safe(d)}.json`))
    for (const o of json(`${B}/GetOfficeByDate_Type?electionDate=${enc(d)}&electionType=${enc(t)}`, `idx/offices_${safe(d)}_${safe(t)}.json`))
      if (OFFICES.has(o)) races.push({ date: d, type: t, office: o });
}
console.log(races.length, 'election/office combinations');

// ---- 2. accounts per race (HTML search, per-party searches, CSV export), contributions + expenditures exports --------
const searchUrl = (r, party = '') => `${B}/CandidateSearch?ElectionDate=${enc(r.date)}&ElectionType=${enc(r.type)}&OfficeSought=${enc(r.office)}&ExemptionStatus=All&PoliticalParty=${party}&pageIndex=0&pageSize=5000`;
function parseSearch(h) {
  const out = []; const re = /CandidateReports\/(\d+)">([^<]*)<\/a><\/td>([\s\S]*?)<\/tr>/g; let m;
  while ((m = re.exec(h))) {
    const td = [...m[3].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(x => dec(x[1]));
    out.push({ acct: m[1], name: dec(m[2]), office: td[0], active: td[1], location: td[2], date: td[3], election: td[4], receipts: cents(td[5]), expenses: cents(td[6]), signed: td[7], approved: td[8] });
  }
  const tot = /totalRecord=(\d+)/.exec(h); return { list: out, total: tot ? +tot[1] : null };
}
const accounts = [];
const rk = r => `${safe(r.date)}_${safe(r.type)}_${safe(r.office)}`;
for (const r of races) {
  const s = parseSearch(fetch(searchUrl(r), `search/${rk(r)}.html`));
  if (s.total != null && s.total > s.list.length) throw new Error('search truncated ' + rk(r));
  const party = {};
  for (const p of PARTIES) for (const a of parseSearch(fetch(searchUrl(r, p), `search/${rk(r)}_${p}.html`)).list) party[a.acct] = p;
  const ex = rows(fetch(`${B}/ExportSearch?ElectionDate=${enc(pad(r.date) + ' 00:00:00')}&ExemptionStatus=All&ElectionType=${enc(r.type)}&OfficeSought=${enc(r.office)}`, `export/${rk(r)}_accounts.csv`));
  if (ex.length !== s.list.length) console.log('NOTE account export rows', ex.length, 'vs search rows', s.list.length, rk(r));
  // first/last name as KREF exports them, matched by name + location + totals
  for (const a of s.list) {
    const e = ex.filter(x => nkey(x['First Name'] + x['Last Name']) === nkey(a.name) && x.Location.toUpperCase() === a.location.toUpperCase());
    a.first = e.length === 1 ? e[0]['First Name'] : null; a.last = e.length === 1 ? e[0]['Last Name'] : null;
    a.exempt = e.length === 1 ? e[0]['Exemption Status'] : null;
    a.party = party[a.acct] === 'NotApplicable' ? null : (party[a.acct] || null);
    a.race = r; accounts.push(a);
  }
}
console.log(accounts.length, 'accounts');

// ---- 3. reports per account ----------------------------------------------------------------------------------------
function parseReports(h) {
  const out = [];
  const cards = h.split('<div class="card">').slice(1);
  for (const c of cards) {
    const hd = /card-header">\s*<p>([\s\S]*?)<\/p>/.exec(c); if (!hd || !/Report Details/.test(hd[1])) continue;
    const item = l => { const m = new RegExp('<div class="item">' + l + ':\\s*([^<]*)</div>').exec(c); return m ? cents(m[1]) : null; };
    const rec = /(\w[\w ]*?) report received on ([^<]*?)\.\s*</.exec(c) || /(Amended) started on[^<]*?\.\s*<[^]*?Received on ([^<]*?)\.\s*</.exec(c);
    out.push({ name: dec(hd[1].replace(/Report Details/, '')), id: (/ContributorDetails\/(\d+)/.exec(c) || [])[1] || null,
      received: rec ? dec(rec[2]) : null, how: rec ? rec[1] : null, due: (/(?:The report|It) was due ([^<]*?)\.\s*</.exec(c) || [])[1] || null,
      beg: item('Beginning Balance'), rec: item('Total Receipts'), exp: item('Total Expenditures'), end: item('Ending Balance') });
  }
  return out;
}
// receipts breakdown page of a report: [this period, campaign total] after each label, read in order
function parseDetails(h) {
  const i = h.indexOf('Reports Overview'); if (i < 0) return null;
  const t = h.slice(i).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '\n').split('\n').map(sp).filter(Boolean);
  const after = (label, n, from = 0) => { const k = t.indexOf(label, from); if (k < 0) return null; const v = []; for (let j = k + 1; j < t.length && v.length < n; j++) { if (/^\$|^\(\$|^-?\$/.test(t[j])) v.push(cents(t[j])); else if (/^\d+$/.test(t[j])) continue; else break; } return v; };
  const ex = t.indexOf('Expenditures', t.indexOf('Total In-Kind Contributions'));
  return { monetary: after('Total Monetary Receipts', 2), inkind: after('Total In-Kind Contributions', 2), exp: after('Expenditures', 2, ex + 1), inkindGiven: after('In-Kind Given', 2) };
}
for (const a of accounts) {
  a.reports = parseReports(fetch(`${B}/CandidateSearch/CandidateReports/${a.acct}`, `acct/${a.acct}.html`));
  if (PHASE === 'index') continue;
  // the receipts breakdown of the latest report only (its campaign-total column covers the whole account)
  const lastRep = a.reports.slice().sort((x, y) => (mdy(y.due) || '').localeCompare(mdy(x.due) || '') || new Date(y.received) - new Date(x.received))[0];
  for (const r of lastRep ? [lastRep] : []) if (r.id) r.details = parseDetails(fetch(`${B}/CandidateSearch/ContributorDetails/${r.id}?candidateId=${a.acct}`, `report/${r.id}.html`));
}
if (PHASE === 'index' || PHASE === 'crawl') { console.log('phase', PHASE, 'done; fetched', fetched); process.exit(0); }

// ---- 4. contributions and expenditures per account -----------------------------------------------------------------
const byRace = new Map(); for (const a of accounts) { const k = rk(a.race); if (!byRace.has(k)) byRace.set(k, []); byRace.get(k).push(a); }
const unRows = { con: [], exps: [] };
const unmatched = { contributions: 0, expenditures: 0, ambiguous: [] };
for (const r of races) {
  const accts = byRace.get(rk(r)) || []; if (!accts.length) continue;
  const q = `ElectionDate=${enc(pad(r.date) + ' 00:00:00')}&ElectionType=${enc(r.type)}&OfficeSought=${enc(r.office)}`;
  for (const a of accts) { a.con = []; a.exps = []; }
  const nameKey = a => nkey(a.first != null ? a.first + a.last : a.name);
  const con = rows(fetch(`${B}/ExportContributors?${q}&ContributionSearchType=All`, `export/${rk(r)}_contributions.csv`));
  const amb = new Map();   // rows whose name + location fit more than one account (the same candidate holds two accounts in one race)
  for (const x of con) {
    const k = nkey(x['Recipient First Name'] + x['Recipient Last Name']);
    const m = accts.filter(a => nameKey(a) === k && a.location.toUpperCase() === x.Location.toUpperCase());
    if (m.length === 1) m[0].con.push(x);
    else if (m.length > 1) { const kk = m.map(a => a.acct).join(','); if (!amb.has(kk)) amb.set(kk, { m, rs: [] }); amb.get(kk).rs.push(x); }
    else { unmatched.contributions++; unRows.con.push({ x, r }); }
  }
  // such rows go to the one account whose own candidate-search receipts equal their total; otherwise they stay unmatched (shipped, not dropped)
  for (const { m, rs } of amb.values()) {
    const tot = f => rs.filter(f).reduce((s, x) => s + (cents(x.Amount) || 0), 0);
    const t1 = tot(x => x['Contribution Type'] !== 'BALANCE_CARRYFORWARD'), t2 = tot(x => !sp(x['In kind Description']) && x['Contribution Type'] !== 'BALANCE_CARRYFORWARD');
    const hit = m.filter(a => a.receipts === t1 || a.receipts === t2);
    if (hit.length === 1) for (const x of rs) hit[0].con.push(x); else for (const x of rs) { unmatched.contributions++; unRows.con.push({ x, r }); }
  }
  // the expenditure export has no location: a name shared by two accounts in the same race is re-read per location
  const exp = rows(fetch(`${B}/Export?${q}`, `export/${rk(r)}_expenditures.csv`));
  const dup = new Set(); const cnt = {}; for (const a of accts) { const k = nameKey(a); cnt[k] = (cnt[k] || 0) + 1; if (cnt[k] > 1) dup.add(k); }
  for (const x of exp) {
    const k = nkey(x['From Candidate First Name'] + x['From Candidate Last Name']);
    if (dup.has(k)) continue;
    const m = accts.filter(a => nameKey(a) === k);
    if (m.length === 1) m[0].exps.push(x); else { unmatched.expenditures++; unRows.exps.push({ x, r }); }
  }
  for (const k of dup) for (const a of accts.filter(a => nameKey(a) === k)) {
    const e = rows(fetch(`${B}/Export?${q}&Location=${enc(a.location)}`, `export/${rk(r)}_expenditures_${safe(a.location)}.csv`));
    a.exps = e.filter(x => nkey(x['From Candidate First Name'] + x['From Candidate Last Name']) === k);
    unmatched.ambiguous.push(`${a.name} ${a.office} ${a.location} ${r.date}`);
  }
}

// ---- 5. filers + checks ----------------------------------------------------------------------------------------------
const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const rosterOffice = { 'STATE REPRESENTATIVE': 'lower', 'STATE SENATOR (EVEN)': 'upper', 'STATE SENATOR (ODD)': 'upper', GOVERNOR: 'Governor', SLATE: 'Governor',
  'ATTORNEY GENERAL': 'Attorney General', 'SECRETARY OF STATE': 'Secretary of State', 'AUDITOR OF PUBLIC ACCOUNTS': 'Auditor of Public Accounts',
  'STATE TREASURER': 'State Treasurer', 'COMMISSIONER OF AGRICULTURE': 'Commissioner of Agriculture' };
const distOf = (office, loc) => /^STATE (REPRESENTATIVE|SENATOR)/.test(office) ? ((/^(\d+)(ST|ND|RD|TH) DISTRICT$/i.exec(loc) || [])[1] || null) : null;
function link(a) {
  const ro = rosterOffice[a.race.office]; if (!ro) return null;
  const d = distOf(a.race.office, a.location);
  const first = nkey(a.first), last = nkey(a.last); if (!last) return null;
  const c = roster.filter(p => p.office === ro && (ro === 'upper' || ro === 'lower' ? String(p.district) === d : true)).filter(p => {
    const parts = String(p.name).split(/\s+/); const pl = nkey(parts[parts.length - 1]), pf = nkey(parts[0]);
    return pl === last && first && (pf === first || pf.startsWith(first) || first.startsWith(pf)) && pf.length >= 2 && first.length >= 2;
  });
  return c.length === 1 ? c[0].id : null;
}
const sumC = (xs, f) => xs.reduce((s, x) => s + (cents(f(x)) || 0), 0);
// the contributions export lists each report's opening balance as a BALANCE_CARRYFORWARD row; that is not money received in the period
const isReceipt = x => !sp(x['In kind Description']) && x['Contribution Type'] !== 'BALANCE_CARRYFORWARD';
const filers = [], checks = [];
for (const a of accounts) {
  const r = a.race, cyc = `${r.date} ${title(r.type)}`;
  const id = link(a);
  const who = id || a.name;
  const tag = `[KREF account ${a.acct}, ${cyc}]`;
  const ck = (what, ours, official) => { if (ours == null || official == null) return; checks.push({ who, what: `${tag} ${what}`, ours: usd(ours), official: usd(official) }); };
  // reports oldest first (due date, then received)
  const allReps = a.reports.slice().sort((x, y) => (mdy(x.due) || '').localeCompare(mdy(y.due) || '') || new Date(x.received) - new Date(y.received));
  // KREF lists an original report and each amendment of it side by side (same report name and due date); the amendment
  // supersedes the original, so the latest-received report of each name + due date is the one whose figures count
  // (an amendment always outranks an original, even one KREF received later: the state's own account totals and exports follow the amendment)
  const latest = new Map(); for (const p of allReps) { const k = p.name + '|' + mdy(p.due), c = latest.get(k); if (!c || p.how === 'Amended' || c.how !== 'Amended') latest.set(k, p); }
  const reps = allReps.filter(p => latest.get(p.name + '|' + mdy(p.due)) === p);
  for (const p of allReps) if (!reps.includes(p)) p.superseded = true;
  for (let i = 0; i < reps.length; i++) {
    const p = reps[i];
    if ([p.beg, p.rec, p.exp, p.end].every(v => v != null)) ck(`${p.name}: beginning + receipts − expenditures = ending`, p.beg + p.rec - p.exp, p.end);
    if (i > 0 && reps[i - 1].end != null && p.beg != null) ck(`${p.name}: beginning balance = ${reps[i - 1].name} ending balance`, reps[i - 1].end, p.beg);
  }
  for (const p of allReps) if (p.superseded && [p.beg, p.rec, p.exp, p.end].every(v => v != null)) ck(`${p.name} (superseded original of ${mdy(p.due)}): beginning + receipts − expenditures = ending`, p.beg + p.rec - p.exp, p.end);
  // exported rows per report name (KREF's "Statement Type"); a name used by more than one report is checked as a group
  // (the export's Statement Type is one word for the four quarterly reports: "QUARTERLY")
  const stmt = n => /^QUARTERLY/i.test(n) ? 'QUARTERLY' : n.toUpperCase();
  const groups = new Map(); for (const p of reps) { const k = stmt(p.name); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  for (const [k, ps0] of groups) {
    // KREF carries the exported rows of every filing: an original filed twice (same figures, same due date) exports its rows twice
    const dups = p => p.how !== 'Original' ? [] : allReps.filter(q => q.superseded && q.how === 'Original' && q.name === p.name && mdy(q.due) === mdy(p.due) && q.beg === p.beg && q.rec === p.rec && q.exp === p.exp && q.end === p.end);
    const ps = ps0.flatMap(p => [p, ...dups(p)]);
    const lbl = (ps0.length > 1 ? `${k === 'QUARTERLY' ? 'Quarterly' : ps0[0].name} (${ps0.length} reports)` : ps0[0].name) + (ps.length > ps0.length ? ` incl. ${ps.length - ps0.length} identical duplicate filing(s)` : '');
    const cs = a.con.filter(x => sp(x['Statement Type']).toUpperCase() === k);
    // KREF's export has no monetary/in-kind flag; in-kind rows carry an "In kind Description"
    if (ps.every(p => p.rec != null))
      ck(`${lbl}: Σ exported contributions without an in-kind description = stated total receipts`, sumC(cs.filter(isReceipt), x => x.Amount), ps.reduce((s, p) => s + p.rec, 0));
    const es = a.exps.filter(x => sp(x['Statement Type']).toUpperCase() === k && x['Disbursement Code'] !== 'INKIND');
    if (ps.every(p => p.exp != null)) ck(`${lbl}: Σ exported expenditures (excluding in-kind given) = stated total expenditures`, sumC(es, x => x['Disbursement Amount']), ps.reduce((s, p) => s + p.exp, 0));
    if (process.env.KYDBG) { const al = allReps.filter(p => stmt(p.name) === k); (global.DBG = global.DBG || []).push({ acct: a.acct, k, n: ps.length, nall: al.length, rowsC: sumC(cs.filter(isReceipt), x => x.Amount), rowsCall: sumC(cs, x => x.Amount), effC: ps.reduce((s, p) => s + (p.rec || 0), 0), allC: al.reduce((s, p) => s + (p.rec || 0), 0), rowsE: sumC(es, x => x['Disbursement Amount']), effE: ps.reduce((s, p) => s + (p.exp || 0), 0), allE: al.reduce((s, p) => s + (p.exp || 0), 0), nrowsC: cs.length }); }
  }
  if (reps.length) {
    if (reps.every(p => p.rec != null)) ck('Σ report receipts = account total receipts (candidate search)', reps.reduce((s, p) => s + p.rec, 0), a.receipts);
    if (reps.every(p => p.exp != null)) ck('Σ report expenditures = account total expenditures (candidate search)', reps.reduce((s, p) => s + p.exp, 0), a.expenses);
    const d = (reps[reps.length - 1].details) || null;
    if (d && d.monetary && d.inkind) ck('Σ all exported contributions (excluding balance carried forward) = campaign total monetary receipts + campaign total in-kind contributions (latest report details)', sumC(a.con.filter(x => x['Contribution Type'] !== 'BALANCE_CARRYFORWARD'), x => x.Amount), d.monetary[1] + d.inkind[1]);
  }
  // contributors summed per contributor as filed (rows without a name are grouped under KREF's own category)
  const cat = { UNITEMIZED: 'Unitemized contributions', ANONYMOUS: 'Anonymous contributions', CASH: 'Cash contributions', BALANCE_CARRYFORWARD: 'Balance carried forward' };
  const cm = new Map();
  for (const x of a.con) {
    const nm = sp(x['From Organization Name']) || sp([x['Contributor First Name'], x['Contributor Last Name']].join(' ')) || cat[x['Contribution Type']] || sp(x['Contribution Type']);
    const place = [sp(x.City), sp(x.State)].filter(Boolean).join(', ');
    const occ = [sp(x.Employer), sp(x.Occupation === 'OTHER' || !x.Occupation ? x['Other Occupation'] || x.Occupation : x.Occupation)].filter(Boolean).join(' / ');
    const k = nkey(nm) + '|' + nkey(place);
    const e = cm.get(k) || { nm, c: 0, n: 0, place, occ }; e.c += cents(x.Amount) || 0; e.n++; if (!e.occ && occ) e.occ = occ; cm.set(k, e);
  }
  const contributors = [...cm.values()].sort((x, y) => y.c - x.c).map(e => [e.nm, usd(e.c), e.n, e.place, e.occ]);
  const pm = new Map();
  for (const x of a.exps) {
    const nm = sp(x['Organization Name']) || sp([x['Recipient First Name'], x['Recipient Last Name']].join(' ')) || '(no payee name filed)';
    const k = nkey(nm); const e = pm.get(k) || { nm, c: 0, n: 0, pur: {} }; e.c += cents(x['Disbursement Amount']) || 0; e.n++;
    const pu = sp(x.Purpose); if (pu) e.pur[pu] = (e.pur[pu] || 0) + 1; pm.set(k, e);
  }
  const payees = [...pm.values()].sort((x, y) => y.c - x.c).map(e => [e.nm, usd(e.c), e.n, Object.entries(e.pur).sort((x, y) => y[1] - x[1]).map(z => z[0])[0] || '']);
  const dts = [...a.con.map(x => mdy(x['Receipt Date'])), ...a.exps.map(x => mdy(x['Disbursement Date']))].filter(Boolean).sort();
  const last = reps[reps.length - 1];
  filers.push({
    name: a.first != null ? sp(`${a.first} ${a.last}`) : a.name, office: title(r.office), district: distOf(r.office, a.location) || a.location || null,
    location: a.location, party: a.party, committee: null, id, acct: a.acct, cycle: cyc, election: { date: mdy(r.date), type: r.type },
    active: a.active, exempt: a.exempt === 'True' ? true : a.exempt === 'False' ? false : null,
    from: dts[0] || null, to: last ? mdy(last.due) : null,
    raised: usd(a.receipts), spent: usd(a.expenses), cash: last && last.end != null ? usd(last.end) : null,
    reports: allReps.map(p => ({ superseded: p.superseded || undefined, kind: p.how || undefined, name: p.name, due: mdy(p.due), received: p.received, beg: usd(p.beg), receipts: usd(p.rec), spent: usd(p.exp), end: usd(p.end), inkind: p.details && p.details.inkind ? usd(p.details.inkind[0]) : null })),
    top: contributors.filter(c => c[0] !== 'Balance carried forward').slice(0, 10).map(c => [c[0], c[1]]), contributors, payees,
    src: { url: `${B}/CandidateSearch/CandidateReports/${a.acct}`, label: `KREF: ${a.name}, ${title(r.office)} ${a.location}, ${cyc}` },
  });
}
if (process.env.KYDBG) fs.writeFileSync(process.env.KYDBG, JSON.stringify(global.DBG));
// ---- 6. committees: every KREF organization type (PACs, permanent committees, party executive committees, caucus committees,
// independent expenditure and inaugural committees, issues committees, contributing organizations, building funds, and the
// campaign committees of offices outside the state-office accounts above, flagged local) ----
const ORG_TYPES = ['CampaignCommittee', 'CaucusCampaignCommittee', 'ContributingOrganization', 'ExecutiveCommittee', 'InauguralCommittee', 'IssuesCommittee', 'UnauthorizedCampaignCommittee', 'ExecutiveCommBuildingFund', 'StatePac'];
const ORG_ROWS_FROM = 2005;
const orgStats = { orgs: 0, local: 0, skippedCandidate: 0, noActivity: 0, rowsMatched: 0, conUnmatched: [], expUnmatched: [] };
{
  const orgs = [];
  for (const t of ORG_TYPES) {
    const h = fetch(`${B}/Home/OrganizationSearch?OrganizationName=&OrganizationType=${t}&IsActiveFlag=&pageIndex=0&pageSize=5000`, `org/list_${t}.html`);
    for (const row of h.split('<tr>').slice(1)) {
      const m = /OrganizationalReports\/(\d+)"[^>]*>([^<]*)<\/a>/.exec(row); if (!m) continue;
      const tds = [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map(x => x[1]);
      const det = { cand: [] }; let cf = null;
      for (const s of [...(tds[3] || '').matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map(x => dec(x[1]))) {
        const i = s.indexOf(' : '); if (i < 0) continue; const k = s.slice(0, i), v = s.slice(i + 3).trim();
        if (k === 'Candidate First Name') cf = v; else if (k === 'Candidate Last Name') { det.cand.push(sp(`${cf || ''} ${v}`)); cf = null; } else det[k] = v;
      }
      orgs.push({ id: m[1], name: dec(m[2]), kind: dec(tds[1] || ''), active: dec(tds[2] || ''), det, ot: t });
    }
  }
  // a campaign committee whose candidate, office, location and election are one of the state-office accounts above is that account
  const acctKey = new Set(accounts.map(a => [nkey(a.first != null ? a.first + a.last : a.name), mdy(a.race.date), nkey(a.race.office), nkey(a.location)].join('|')));
  const stmt2 = n => /^QUARTERLY/i.test(n) ? 'QUARTERLY' : n.toUpperCase();
  const fin = h => ({ rec: cents((/Total Receipts:\s*([^<\s]+)/.exec(h) || [])[1]), exp: cents((/Total Disburse:\s*([^<\s]+)/.exec(h) || [])[1]) });
  const onk = s => nkey(String(s || '').replace(/,?\s*(UCC|PIC|PAC|IEC)\s*,?\s*$/i, ''));   // rows name a committee with its KREF suffix (, UCC / , PIC)
  const keyOf = o => [onk(o.name), ...o.det.cand.map(nkey)];
  // exported rows of every organization type, every year held: contributions are keyed by "To Organization", expenditures by the filer
  const conRows = [], expRows = [];
  for (const t of ORG_TYPES) for (let y = ORG_ROWS_FROM; y <= Math.max(...dates.map(d => +d.split('/')[2])); y++) {
    const fc = path.join(RAW, ST, `orgexport/${t}_${y}_contributions.csv`), fe = path.join(RAW, ST, `orgexport/${t}_${y}_expenditures.csv`);
    if (fs.existsSync(fc)) for (const x of rows(fs.readFileSync(fc, 'utf8').replace(/^﻿/, ''))) conRows.push(x);
    // KREF's expenditure export ignores OrganizationType (every type's file for a year is the same file): read each year once
    if (t === ORG_TYPES[0] && fs.existsSync(fe)) for (const x of rows(fs.readFileSync(fe, 'utf8').replace(/^﻿/, ''))) expRows.push(x);
  }
  const byKey = new Map();
  for (const o of orgs) {
    const pg = path.join(RAW, ST, `org/${o.id}.html`);
    const h = fs.existsSync(pg) ? fs.readFileSync(pg, 'utf8') : fetch(`${B}/OrganizationalSearch/OrganizationalReports/${o.id}`, `org/${o.id}.html`);
    o.reports = parseReports(h).filter(p => !mdy(p.due) || mdy(p.due) >= `${FIRST_YEAR}-01-01`).map(p => ({ ...p, name: p.name.replace(/^(.+?) -\s?\1$/, '$1') })); o.fin = fin(h); o.con = []; o.exps = [];
    o.skip = o.ot === 'CampaignCommittee' && o.det.cand.length === 1 && acctKey.has([nkey(o.det.cand[0]), mdy(o.det['Election Date']), nkey(o.det['Office Sought']), nkey(o.det.Location)].join('|'));
    for (const k of new Set(keyOf(o).filter(Boolean))) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(o); }
  }
  const pick = (keys, stmtType, dateStr) => {
    const c = [...new Set(keys.filter(Boolean).flatMap(k => byKey.get(k) || []))]; if (c.length <= 1) return c[0] || null;
    const y = +(String(dateStr).split('/')[2] || 0), s = stmt2(stmtType);
    const f = c.filter(o => o.reports.some(p => stmt2(p.name) === s && [y, y + 1].includes(+(mdy(p.due) || '').slice(0, 4)))); return f.length === 1 ? f[0] : null;
  };
  // rows of the state-office accounts are already placed (or kept as unmatched) from their own per-race exports
  const acctNames = new Set(accounts.map(a => nkey(a.first != null ? a.first + a.last : a.name)));
  for (const x of conRows) { const o = pick([onk(x['To Organization'])], x['Statement Type'], x['Receipt Date']); if (o) { o.con.push(x); orgStats.rowsMatched++; } else if ((mdy(x['Receipt Date']) || '') >= `${FIRST_YEAR}-01-01` && (!acctNames.has(nkey(x['Recipient First Name'] + x['Recipient Last Name'])) || !x['Recipient Last Name'])) orgStats.conUnmatched.push(x); }
  for (const x of expRows) { const o = pick([onk(x['From Organization Name']), nkey(x['From Candidate First Name'] + x['From Candidate Last Name'])], x['Statement Type'], x['Disbursement Date']); if (o) { o.exps.push(x); orgStats.rowsMatched++; } else if ((mdy(x['Disbursement Date']) || '') >= `${FIRST_YEAR}-01-01` && (!acctNames.has(nkey(x['From Candidate First Name'] + x['From Candidate Last Name'])) || !x['From Candidate Last Name'])) orgStats.expUnmatched.push(x); }
  const cat3 = { UNITEMIZED: 'Unitemized contributions', ANONYMOUS: 'Anonymous contributions', CASH: 'Cash contributions', BALANCE_CARRYFORWARD: 'Balance carried forward' };
  for (const o of orgs) {
    orgStats.orgs++;
    if (o.skip) { orgStats.skippedCandidate++; continue; }
    const from16 = x => (mdy(x) || '') >= `${FIRST_YEAR}-01-01`;
    const inScope = from16(o.det['Election Date']) || o.active === 'Active' || o.reports.some(p => from16(p.due)) || o.con.some(x => from16(x['Receipt Date'])) || o.exps.some(x => from16(x['Disbursement Date']));
    if (!inScope) { orgStats.noActivity++; continue; }
    const rec = `KREF organization ${o.id}`, tag = `[${rec}]`;
    const ck = (what, ours, official) => { if (ours == null || official == null) return; checks.push({ rec, who: o.name, what: `${tag} ${what}`, ours: usd(ours), official: usd(official) }); };
    const allReps = o.reports.slice().sort((x, y) => (mdy(x.due) || '').localeCompare(mdy(y.due) || '') || new Date(x.received) - new Date(y.received));
    const latest = new Map(); for (const p of allReps) { const k = p.name + '|' + mdy(p.due), c = latest.get(k); if (!c || p.how === 'Amended' || c.how !== 'Amended') latest.set(k, p); }
    const reps = allReps.filter(p => latest.get(p.name + '|' + mdy(p.due)) === p);
    for (const p of allReps) if (!reps.includes(p)) p.superseded = true;
    for (let i = 0; i < reps.length; i++) {
      const p = reps[i];
      if ([p.beg, p.rec, p.exp, p.end].every(v => v != null)) ck(`${p.name}: beginning + receipts − expenditures = ending`, p.beg + p.rec - p.exp, p.end);
      if (i > 0 && reps[i - 1].end != null && p.beg != null) ck(`${p.name}: beginning balance = ${reps[i - 1].name} ending balance`, reps[i - 1].end, p.beg);
    }
    // rows against reports: only reports and rows inside the years the exports cover
    const covered = p => (mdy(p.due) || '') >= `${ORG_ROWS_FROM + 2}-01-01`;
    const groups = new Map(); for (const p of reps.filter(covered)) { const k = stmt2(p.name); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
    for (const [k, ps0] of groups) {
      const dups = p => p.how !== 'Original' ? [] : allReps.filter(q => q.superseded && q.how === 'Original' && covered(q) && q.name === p.name && mdy(q.due) === mdy(p.due) && q.beg === p.beg && q.rec === p.rec && q.exp === p.exp && q.end === p.end);
      const ps = ps0.flatMap(p => [p, ...dups(p)]);
      const lbl = (ps0.length > 1 ? `${k === 'QUARTERLY' ? 'Quarterly' : ps0[0].name} (${ps0.length} reports)` : ps0[0].name) + (ps.length > ps0.length ? ` incl. ${ps.length - ps0.length} identical duplicate filing(s)` : '');
      const cs = o.con.filter(x => sp(x['Statement Type']).toUpperCase() === k && (mdy(x['Receipt Date']) || '') >= `${ORG_ROWS_FROM + 1}-01-01`);
      if (ps.every(p => p.rec != null)) ck(`${lbl}: Σ exported contributions without an in-kind description = stated total receipts`, sumC(cs.filter(isReceipt), x => x.Amount), ps.reduce((s, p) => s + p.rec, 0));
      const es = o.exps.filter(x => sp(x['Statement Type']).toUpperCase() === k && x['Disbursement Code'] !== 'INKIND' && (mdy(x['Disbursement Date']) || '') >= `${ORG_ROWS_FROM + 1}-01-01`);
      if (ps.every(p => p.exp != null)) ck(`${lbl}: Σ exported expenditures (excluding in-kind given) = stated total expenditures`, sumC(es, x => x['Disbursement Amount']), ps.reduce((s, p) => s + p.exp, 0));
    }
    if (reps.length && o.fin.rec != null && reps.every(p => p.rec != null)) ck('Σ report receipts = total receipts (organization financial summary)', reps.reduce((s, p) => s + p.rec, 0), o.fin.rec);
    if (reps.length && o.fin.exp != null && reps.every(p => p.exp != null)) ck('Σ report expenditures = total disbursements (organization financial summary)', reps.reduce((s, p) => s + p.exp, 0), o.fin.exp);
    // published rows: dated from the first year on
    const con = o.con.filter(x => from16(x['Receipt Date'])), exps = o.exps.filter(x => from16(x['Disbursement Date']));
    const cm = new Map();
    for (const x of con) {
      const nm = sp(x['From Organization Name']) || sp([x['Contributor First Name'], x['Contributor Last Name']].join(' ')) || cat3[x['Contribution Type']] || sp(x['Contribution Type']);
      const place = [sp(x.City), sp(x.State)].filter(Boolean).join(', ');
      const occ = [sp(x.Employer), sp(x.Occupation === 'OTHER' || !x.Occupation ? x['Other Occupation'] || x.Occupation : x.Occupation)].filter(Boolean).join(' / ');
      const k = nkey(nm) + '|' + nkey(place); const e = cm.get(k) || { nm, c: 0, n: 0, place, occ }; e.c += cents(x.Amount) || 0; e.n++; if (!e.occ && occ) e.occ = occ; cm.set(k, e);
    }
    const contributors = [...cm.values()].sort((x, y) => y.c - x.c).map(e => [e.nm, usd(e.c), e.n, e.place, e.occ]);
    const pm = new Map();
    for (const x of exps) {
      const nm = sp(x['Organization Name']) || sp([x['Recipient First Name'], x['Recipient Last Name']].join(' ')) || '(no payee name filed)';
      const k = nkey(nm); const e = pm.get(k) || { nm, c: 0, n: 0, pur: {} }; e.c += cents(x['Disbursement Amount']) || 0; e.n++;
      const pu = sp(x.Purpose); if (pu) e.pur[pu] = (e.pur[pu] || 0) + 1; pm.set(k, e);
    }
    const payees = [...pm.values()].sort((x, y) => y.c - x.c).map(e => [e.nm, usd(e.c), e.n, Object.entries(e.pur).sort((x, y) => y[1] - x[1]).map(z => z[0])[0] || '']);
    const dts = [...con.map(x => mdy(x['Receipt Date'])), ...exps.map(x => mdy(x['Disbursement Date']))].filter(Boolean).sort();
    const last = reps[reps.length - 1];
    const isLocalCand = o.ot === 'CampaignCommittee';
    if (isLocalCand) orgStats.local++;
    const ed = o.det['Election Date'] || null, et = o.det['Election Type'] || null;
    const years = reps.map(p => (mdy(p.due) || '').slice(0, 4)).filter(y => y >= String(FIRST_YEAR)).sort();
    filers.push({
      name: isLocalCand && o.det.cand.length === 1 ? o.det.cand[0] : o.name,
      office: isLocalCand ? title(o.det['Office Sought'] || o.kind) : o.kind, type: o.kind, committee: o.name, district: isLocalCand ? o.det.Location || null : null, location: o.det.Location || null,
      party: null, id: null, acct: null, org: o.id, local: isLocalCand ? true : undefined,
      cycle: ed ? `${ed} ${et || ''}`.trim() : (years.length ? (years[0] === years[years.length - 1] ? years[0] : `${years[0]}–${years[years.length - 1]}`) : 'KREF committee record'),
      election: ed ? { date: mdy(ed), type: et } : null, ballot: o.det['Ballot Measure'] ? { measure: o.det['Ballot Measure'], view: o.det['Political View'] || null } : undefined,
      candidates: !isLocalCand && o.det.cand.length ? o.det.cand : undefined, active: o.active,
      from: dts[0] || null, to: last ? mdy(last.due) : (dts[dts.length - 1] || null),
      raised: o.fin.rec != null ? usd(o.fin.rec) : null, spent: o.fin.exp != null ? usd(o.fin.exp) : null, cash: last && last.end != null ? usd(last.end) : null,
      reports: allReps.map(p => ({ superseded: p.superseded || undefined, kind: p.how || undefined, name: p.name, due: mdy(p.due), received: p.received, beg: usd(p.beg), receipts: usd(p.rec), spent: usd(p.exp), end: usd(p.end) })),
      top: contributors.filter(c => c[0] !== 'Balance carried forward').slice(0, 10).map(c => [c[0], c[1]]), contributors, payees,
      rec, src: { url: `${B}/OrganizationalSearch/OrganizationalReports/${o.id}`, label: `KREF: ${o.name}, ${o.kind}` },
    });
  }
}
// ---- 7. contribution/expenditure rows that matched no candidate account or organization: shipped on filer records keyed by what the row carries ----
{
  const groups = new Map();
  for (const x of orgStats.conUnmatched) unRows.con.push({ x });
  for (const x of orgStats.expUnmatched) unRows.exps.push({ x });
  unmatched.contributions += orgStats.conUnmatched.length; unmatched.expenditures += orgStats.expUnmatched.length;
  const g = (name, office, loc, date, type, stmt) => { const k = [nkey(name), mdy(date), nkey(office), nkey(type)].join('|'); let e = groups.get(k); if (!e) groups.set(k, e = { name, office, loc, date, type, con: [], exps: [], stmts: new Set() }); if (!e.loc && loc) e.loc = loc; if (stmt) e.stmts.add(stmt); return e; };
  for (const { x } of unRows.con) g(sp([x['Recipient First Name'], x['Recipient Last Name']].join(' ')) || sp(x['To Organization']) || '(no recipient name filed)', x['Office Sought'], x.Location, x['Election Date'], x['Election Type'], x['Statement Type']).con.push(x);
  for (const { x } of unRows.exps) g(sp([x['From Candidate First Name'], x['From Candidate Last Name']].join(' ')) || sp(x['From Organization Name']) || '(no filer name filed)', x['Office Sought'], '', x['Election Date'], x['Election Type'], x['Statement Type']).exps.push(x);
  const cat2 = { UNITEMIZED: 'Unitemized contributions', ANONYMOUS: 'Anonymous contributions', CASH: 'Cash contributions' };
  for (const e of groups.values()) {
    const cm = new Map();
    for (const x of e.con) { const nm = sp(x['From Organization Name']) || sp([x['Contributor First Name'], x['Contributor Last Name']].join(' ')) || cat2[x['Contribution Type']] || sp(x['Contribution Type']); const place = [sp(x.City), sp(x.State)].filter(Boolean).join(', '); const k = nkey(nm) + '|' + nkey(place); const q = cm.get(k) || { nm, c: 0, n: 0, place }; q.c += cents(x.Amount) || 0; q.n++; cm.set(k, q); }
    const contributors = [...cm.values()].sort((a, b) => b.c - a.c).map(q => [q.nm, usd(q.c), q.n, q.place, '']);
    const pm = new Map();
    for (const x of e.exps) { const nm = sp(x['Organization Name']) || sp([x['Recipient First Name'], x['Recipient Last Name']].join(' ')) || '(no payee name filed)'; const q = pm.get(nkey(nm)) || { nm, c: 0, n: 0 }; q.c += cents(x['Disbursement Amount']) || 0; q.n++; pm.set(nkey(nm), q); }
    const payees = [...pm.values()].sort((a, b) => b.c - a.c).map(q => [q.nm, usd(q.c), q.n, '']);
    const dts = [...e.con.map(x => mdy(x['Receipt Date'])), ...e.exps.map(x => mdy(x['Disbursement Date']))].filter(Boolean).sort();
    filers.push({ name: e.name, office: title(e.office || ''), district: e.loc || null, location: e.loc || null, party: null, committee: null, id: null, acct: null, unmatched: true,
      cycle: [e.date && mdy(e.date) ? e.date.replace(/ 00:00:00$/, '') : '', title(e.type || '')].filter(Boolean).join(' ') || 'Unmatched rows', election: { date: mdy(e.date), type: e.type },
      from: dts[0] || null, to: dts[dts.length - 1] || null, raised: usd(sumC(e.con.filter(x => !sp(x['In kind Description'])), x => x.Amount)), spent: usd(sumC(e.exps.filter(x => x['Disbursement Code'] !== 'INKIND'), x => x['Disbursement Amount'])), cash: null,
      reports: [], top: contributors.slice(0, 10).map(c => [c[0], c[1]]), contributors, payees,
      src: { url: B + '/AllContributors', label: 'KREF contribution/expenditure exports: rows whose recipient or filer matches no candidate account' } });
  }
  var unmatchedFilers = groups.size;
}
const out = write(ST, {
  authority: 'Kentucky Registry of Election Finance (KREF)',
  cycle: `KREF election accounts, ${dates[dates.length - 1]} – ${dates[0]}`,
  sources: [
    { label: 'KREF Candidate Search (accounts, reports, report details)', url: B + '/CandidateSearch' },
    { label: 'KREF All Contributors search (CSV export per election + office)', url: B + '/AllContributors' },
    { label: 'KREF Expenditure Search (CSV export per election + office)', url: B + '/GetExpenditure' },
  ],
  filers, checks,
  notes: [`${unmatched.contributions} exported contribution rows and ${unmatched.expenditures} exported expenditure rows matched no candidate account or organization (their name or location differs from the account and organization lists); they ship on ${unmatchedFilers} filer records marked unmatched, keyed by the recipient or filer name, office, location and election the row itself carries; names shared by two accounts in one race (expenditures re-read per location): ${unmatched.ambiguous.length}`,
    `${orgStats.orgs} KREF organizations (campaign committees, caucus campaign committees, contributing organizations, executive committees, executive committee building funds, inaugural committees, issues committees, independent expenditure-only committees, state PACs): ${orgStats.orgs - orgStats.skippedCandidate - orgStats.noActivity} ship as filer records with the committee type as the office, ${orgStats.local} of them campaign committees of offices outside the state-office accounts (local: true); ${orgStats.skippedCandidate} campaign committees are the state-office accounts already shipped; ${orgStats.noActivity} have no report, exported row or election from ${FIRST_YEAR} on`],
});
// write() keys issues by id || name, which is shared by one person's accounts in different elections (and by namesakes):
// keep on each filer only the issues tagged with its own KREF account
for (const f of out.filers) if (f.issues) { f.issues = f.issues.filter(i => f.org ? i.what.startsWith(`[KREF organization ${f.org}]`) : i.what.startsWith(`[KREF account ${f.acct},`)); if (!f.issues.length) delete f.issues; }
fs.writeFileSync(path.join(DATA, ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
console.log('linked', filers.filter(f => f.id).length, 'of', filers.length, '; contributor rows', filers.reduce((s, f) => s + f.contributors.length, 0), '; payee rows', filers.reduce((s, f) => s + f.payees.length, 0));
console.log(out.notes.join('\n'));
