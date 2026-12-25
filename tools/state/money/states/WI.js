'use strict';
// Wisconsin: Ethics Commission "Sunshine" campaign finance system (https://campaignfinance.wi.gov), read through the
// public API and the CSV downloads its Browse Data pages use (no login).
// Every registrant type the Commission lists, every cycle from 2015–16 on:
// - Registrants: getCommittees (no type filter) = State Candidate, Political Party, Legislative Campaign Committee, PAC,
//   Independent Expenditure Committee, Referendum, Recall, Conduit and Unregistered Express Advocacy registrants, the same
//   list as the Browse Data > Committees download (which also carries each registrant's subtype, registration date and
//   number of reports submitted). Sponsoring Organizations are not on that list; they appear as the registrant of reports
//   and transactions and are published from there. A segregated fund (the Commission's own flag on a party or legislative
//   campaign committee) is its own account with its own Segregated Fund Reports and is published as its own filer.
// - Reports: getReports (no type filter) with every submission's stated beginning/ending cash balance; period start/end
//   from the Reports CSV download.
// - Transactions: the Transactions CSV download, all registrant types. The download stops at 99,999 rows, so it is
//   fetched in date slices sized from getTransactionsTotalCount and each slice's row count is verified.
// Cycles: the Sunshine data carries no cycle field; records are two-year cycles by report period end (odd year +
// even election year, e.g. "2025–26"), from 2015–16 on.
// Reports: latest submission of each report. Committee types that file committee reports (candidates, parties, legislative
// campaign committees, PACs, independent expenditure, referendum, recall): balance-bearing types CF-2 (committee report),
// CF-TERM (termination report), CF-50 / EB50 (segregated fund report), CF-2A / EB2A / CF-50A (no activity). 72-hour reports
// (CF-3, EB3, CF-7, EB7, EB7S) and legacy 24-hour reports (EB24) are re-reported on the next committee report and skipped.
// Conduits, Sponsoring Organizations and Unregistered Express Advocacy filers: every report they file is their own report
// (they state no balances). A transaction is tagged to every report whose period covers it; each one is counted once, on
// the earliest (by period end) balance-bearing report listing it.
// Checks per report: stated beginning balance + cash receipts − cash disbursements = stated ending balance; and each
// report's stated beginning balance = the previous report's stated ending balance (per account: committee account and
// segregated fund account separately); per registrant: the Commission's "Reports submitted" count = reports in its Reports
// list; per registrant type: registrants in the API list = registrants in the Committees download.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'WI';
const SITE = 'https://campaignfinance.wi.gov';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST_CYCLE_END = 2016;            // cycles 2015–16 onward
const TX_FROM = '2014-01-01';            // transaction slices start here (covers late-dated items on 2015+ reports)
const CAP = 99999;                       // Sunshine public download row limit
const PASSES = Number(process.env.WI_PASSES) || 8;   // the transaction files are read once per pass, each pass keeping 1/PASSES of the accounts in memory
const PART = 120e6;                      // output shard size (characters of JSON before gzip)
const STATED = new Set(['CF-2', 'CF-TERM', 'CF-50', 'EB50']);                   // report types that state beginning/ending balances
const BAL = new Set([...STATED, 'CF-2A', 'EB2A', 'CF-50A']);                    // reports that define a committee's own periods
const SEG = new Set(['CF-50', 'CF-50A', 'EB50']);                               // reports of a segregated fund account
const OWN = new Set([8, 10, 13]);                                               // Conduit, Sponsoring Organization, Unregistered Express Advocacy: every report is their own
// Transaction categories that do not move the bank balance. Derived from the agency's own arithmetic: with exactly this
// set, receipts − disbursements per report equals Sunshine's calculatedEndBalance − calculatedStartBalance on 1,754 of
// 1,772 reports filed in the current system. (Sunshine counts "Contribution to Committee (In-Kind)" as cash out.)
const NONCASH = new Set(['In-Kind', 'Non-Monetary', 'Recount In-kind', 'Recall In-kind', 'Loan Forgiven', 'Incurred Obligation', 'Incurred Obligation Forgiven', 'Incurred Independent Expenditure Forgiven', 'Contribution to Committee (Non-Monetary)']);
const ROSTER_OFFICE = { upper: 'State Senate', lower: 'State Assembly', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'State Superintendent of Public Instruction': 'Superintendent of Public Instruction' };
const LOCAL_OFFICE = new Set(['Municipal Judge']);                               // offices the Commission lists that are municipal

const RAWD = path.join(L.RAW, ST);
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
// contributor/payee grouping key: keeps digits, so "Local 200" and "Local 344" stay two entries
const nkey = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const cycleOf = isoEnd => { const y = Number(isoEnd.slice(0, 4)); const e = y % 2 ? y + 1 : y; return { e, label: `${e - 1}–${String(e).slice(2)}` }; };
const grpOf = ac => Number(String(ac).replace(/\D/g, '') || 0) % PASSES;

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
    else { const r = await trpcLive(proc, { ...input, take: 500, ...(cursor ? { cursor } : {}) }); fs.writeFileSync(f, r.t); d = r.d; await new Promise(r => setTimeout(r, 250)); }
    out.push(...d.results); cursor = d.results.length === 500 ? d.nextCursor : null;
  } while (cursor);
  return out;
}

// ---------- quote-aware CSV rows of one file (files here are ≤ ~50 MB, one at a time) ----------
function* csvRows(f) {
  let s = fs.readFileSync(f, 'utf8'); if (s.charCodeAt(0) === 65279) s = s.slice(1);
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
async function txCount(from, to) { return (await trpcLive('getTransactionsTotalCount', { dateFrom: from, dateTo: to })).d; }
async function plan(from, to) {
  const n = await txCount(from, to);
  if (n <= CAP - 1000 || from === to) { if (n > CAP) throw new Error(`${from}: ${n} rows on one day exceeds the download limit`); return [{ from, to, n }]; }
  const mid = addDays(from, Math.floor(dayDiff(from, to) / 2));
  return [...await plan(from, mid), ...await plan(addDays(mid, 1), to)];
}
function curl(url, out) { return new Promise((res, rej) => execFile('curl.exe', ['-s', '-f', '--compressed', '--max-time', '900', '-o', out, url], { windowsHide: true }, e => e ? rej(e) : res())); }
function records(f) { let n = -1, stop = false; for (const r of csvRows(f)) { if (r.length < 10) continue; n++; if (/Further download stopped/.test(r[3] || '')) stop = true; } return { n, stop }; }
async function slices() {
  const dir = path.join(RAWD, 'txall'); fs.mkdirSync(dir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const months = [];
  for (let d = TX_FROM; d <= today;) { const n = new Date(d + 'T00:00:00Z'); n.setUTCMonth(n.getUTCMonth() + 1); const e = addDays(n.toISOString().slice(0, 10), -1); months.push([d, e]); d = addDays(e, 1); }
  const parts = [];
  for (const [a, b] of months) { parts.push(...await plan(a, b)); await new Promise(r => setTimeout(r, 150)); }
  let i = 0; const files = [];
  const work = async () => {
    while (i < parts.length) {
      const p = parts[i++]; const f = path.join(dir, `tx_${p.from}_${p.to}.csv`); files.push({ f, ...p });
      if (fs.existsSync(f) && fs.statSync(f).size) continue;
      const q = encodeURIComponent(JSON.stringify({ dateFrom: p.from, dateTo: p.to }));
      await curl(`${SITE}/api/data-download/transactions?queryParams=${q}`, f + '.part'); fs.renameSync(f + '.part', f);
    }
  };
  await Promise.all([work(), work(), work()]);
  files.sort((a, b) => a.from.localeCompare(b.from));
  const notes = [];
  for (const s of files) { const r = records(s.f); if (r.stop) throw new Error(`${s.f} hit the download limit`); if (r.n !== s.n) notes.push(`transactions ${s.from}–${s.to}: file has ${r.n} rows, count endpoint now says ${s.n}`); }
  return { files: files.map(s => s.f), notes };
}

// ---------- output: every filer is serialized as soon as it is built and written in gzip parts ----------
const stat = { n: 0, failed: [], filers: 0 };
const W = (() => {
  const parts = []; let cur = [], size = 0;
  const flush = () => { if (cur.length) { parts.push(zlib.gzipSync('{"filers":[' + cur.join(',') + ']}', { level: 9 })); cur = []; size = 0; } };
  return { add(s) { cur.push(s); size += s.length; if (size > PART) flush(); }, done() { flush(); return parts; } };
})();

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // reporting periods (Browse Data > Reports download)
  const repCsv = [...csvRows(L.get(ST, `${SITE}/api/data-download/reports?queryParams=${encodeURIComponent('{}')}`, 'reports.csv'))];
  const H = Object.fromEntries(repCsv[0].map((k, i) => [k, i]));
  const period = new Map(repCsv.slice(1).filter(r => r.length > 5).map(r => [Number(r[H.ID]), { start: iso(r[H['Period start']]), end: iso(r[H['Period end']]) }]));

  // registrants: the API list and the Committees download (subtype, registration date, reports submitted)
  const regList = await all('getCommittees', {}, 'allcommittees', 'committees_all');
  const cmtes = regList.filter(c => c.committeeType.id === 1);
  const byAssigned = new Map();   // filled below with the (possibly disambiguated) registrant key
  const ccsv = [...csvRows(L.get(ST, `${SITE}/api/data-download/committees?queryParams=${encodeURIComponent('{}')}`, 'committees_all.csv'))];
  const CH = Object.fromEntries(ccsv[0].map((k, i) => [k, i]));
  const csvReg = new Map(ccsv.slice(1).filter(r => r.length > 5).map(r => [r[CH['Registrant ID']], r]));
  const reports = await all('getReports', { sortBy: 'latestSubmissionAt', sortDirection: 'desc' }, 'allreports', 'reports_everyone');

  // registry of every registrant (ac = Commission registrant number)
  const reg = new Map();
  // a registrant number the Commission has given to two registrants: the second is kept apart as `{number}~{name}`
  const dups = new Map();
  const resolve = (ac, name) => { const m = dups.get(ac); return m ? (m.get(fold(name)) || ac) : ac; };
  { const first = new Map(); for (const c of regList) { const a = c.assignedCommitteeId; if (!first.has(a)) first.set(a, c); else { if (!dups.has(a)) dups.set(a, new Map([[fold(first.get(a).entity.name), a]])); dups.get(a).set(fold(c.entity.name), a + '~' + fold(c.entity.name)); } } }
  for (const c of regList) {
    const a0 = c.assignedCommitteeId; const aid = resolve(a0, c.entity.name);
    const row = dups.has(a0) ? null : csvReg.get(a0);
    const full = row ? row[CH['Registrant Type']].replace(/\s+/g, ' ').replace(/ ->$/, '').trim() : c.committeeType.name;
    const [base, sub] = full.split(' -> ');
    reg.set(aid, { ac: aid, eid: c.entity.id, name: c.entity.name.trim(), typeId: c.committeeType.id, base: base.trim(), full, sub: sub ? sub.trim() : null,
      party: (c.party && c.party.name) || null, c, regDate: row ? iso(row[CH['Registrant Registration date']]) : null, submitted: row ? Number(row[CH['Reports submitted']]) : null,
      seg: (c.entityConnections || []).filter(e => e.connectionType.isSegregatedFund).map(e => e.entity.name.trim()),
      addr: ((c.entity.entityContactProfiles || []).find(p => p.isPrimary) || (c.entity.entityContactProfiles || [])[0] || {}).address1 || '' });
  }
  const listedN = reg.size;
  for (const c of cmtes) byAssigned.set(resolve(c.assignedCommitteeId, c.entity.name), c);
  const repCount = new Map();
  for (const r of reports) {
    const ac = resolve(r.committee.assignedCommitteeId, r.committee.entity.name); repCount.set(ac, (repCount.get(ac) || 0) + 1);
    if (!reg.has(ac)) reg.set(ac, { ac, eid: r.committee.entity.id, name: r.committee.entity.name.trim(), typeId: r.committee.committeeType.id, base: r.committee.committeeType.name, full: r.committee.committeeType.name, sub: null,
      party: (r.committee.party && r.committee.party.name) || null, c: null, regDate: null, submitted: null, seg: [], addr: '', fromReports: true });
  }
  const segByName = new Map();
  for (const R of reg.values()) for (const n of R.seg) { const k = fold(n); if (!segByName.has(k)) segByName.set(k, []); segByName.get(k).push(R); }

  // selected reports per account (committee account `ac`, segregated fund account `ac#S`)
  const rep = new Map(); const byCmte = new Map(); let noPeriod = 0;
  const anyRep = new Map();
  for (const r of reports) {
    const sub = [...r.reportSubmissions].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)[0];
    const ac = resolve(r.committee.assignedCommitteeId, r.committee.entity.name), ty = r.committee.committeeType.id;
    const p = period.get(r.id);
    const code = sub ? sub.reportType.code : 'none';
    const end0 = p && p.end ? (sub && p.end > sub.createdAt.slice(0, 10) ? sub.createdAt.slice(0, 10) : p.end) : null;
    anyRep.set(r.id, { code, y: end0 ? Number(end0.slice(0, 4)) : 0, end: end0, ac });
    if (!sub || !(OWN.has(ty) || BAL.has(code))) continue;
    const per = p; if (!per || !per.end || !per.start) { noPeriod++; continue; }
    // termination reports carry an open-ended template period (to 12/31/2099): they end when filed
    const filed = sub.createdAt.slice(0, 10), end = per.end > filed ? filed : per.end;
    const cy = cycleOf(end); if (cy.e < FIRST_CYCLE_END) continue;
    const key = ac + (SEG.has(code) ? '#S' : '');
    const o = { id: r.id, name: r.name, ac, key, start: per.start, end, cycle: cy.label, sub, noAct: sub.reportType.isNoActivity, stated: STATED.has(code) && !sub.reportType.isNoActivity, inc: 0, out: 0,
      // older reports: two submissions of a report can carry the same date-only timestamp; the balances settle which is read
      tied: r.reportSubmissions.filter(s => s.createdAt === sub.createdAt && s.reportType.code === code) };
    rep.set(r.id, o); if (!byCmte.has(key)) byCmte.set(key, []); byCmte.get(key).push(o);
  }
  for (const a of byCmte.values()) a.sort((x, y) => x.end.localeCompare(y.end) || x.start.localeCompare(y.start) || x.id - y.id);

  const { files, notes } = await slices();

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
  const officeDistrict = (c, cy) => {
    const ev = eventFor(c, Number(cy.slice(0, 4)) + 1);
    const office = ev ? ev.office.name : null;
    const dm = ev && ev.district ? /District No\. 0*(\d+)$/.exec(ev.district.name) : null;
    const district = ev && ev.district ? (dm ? dm[1] : (ev.branch && ev.branch.name) || ev.district.name) : null;
    // statewide offices: the Commission's branch name repeats the office name, which is not a district
    return { office, district: district === office ? null : district };
  };

  // ---------- registry checks (the Commission's own figures) ----------
  const regIssues = new Map();   // ac -> failed checks, attached to the registrant's latest record
  const regCheck = (who, committee, what, ours, official) => { stat.n++; if (ours !== official) { const c = { who, committee, what, ours, official }; stat.failed.push(c); if (committee) { if (!regIssues.has(committee)) regIssues.set(committee, []); regIssues.get(committee).push(c); } } };
  const apiTypes = {}, csvTypes = {};
  for (const c of regList) apiTypes[c.committeeType.name] = (apiTypes[c.committeeType.name] || 0) + 1;
  for (const r of ccsv.slice(1).filter(r => r.length > 5)) { const b = r[CH['Registrant Type']].split('->')[0].trim(); csvTypes[b] = (csvTypes[b] || 0) + 1; }
  for (const t of [...new Set([...Object.keys(apiTypes), ...Object.keys(csvTypes)])].sort()) regCheck('registry', null, `${t} registrants: Sunshine registrant list = Browse Data > Committees download`, apiTypes[t] || 0, csvTypes[t] || 0);
  for (const R of reg.values()) if (R.submitted != null) regCheck(R.name, R.ac, `${R.name} (${R.ac}): Committees download "Reports submitted" = reports in the Sunshine Reports list`, repCount.get(R.ac) || 0, R.submitted);

  // ---------- accumulators and the transaction passes ----------
  const st = { txRows: 0, distinct: 0, used: 0, unmatched: 0, loose: 0, preScope: 0, otherReg: 0, virtual: 0, segRows: 0 };
  const why = {}; let contribRows = 0, payeeRows = 0, looseFilers = 0, linkedRecs = 0;
  const emitted = new Set();     // registrants (committee account) with at least one record
  const segName = new Map();     // account key -> the segregated fund's own name as filed on its transactions
  const virt = new Map();
  const tagsOf = s => [...String(s).matchAll(/\(ID: (\d+)\)/g)].map(m => Number(m[1]));

  async function pass(g) {
    const fc = new Map(); const seen = new Set();
    const acc = (key, cycle) => { const k = key + '|' + cycle; let e = fc.get(k); if (!e) fc.set(k, e = { key, cycle, raised: 0, spent: 0, donors: new Map(), payees: new Map(), kinds: {}, lo: null, hi: null, loose: 0 }); return e; };
    for (const f of files) {
      let T = null;
      for (const r of csvRows(f)) {
        if (!T) { T = Object.fromEntries(r.map((k, i) => [k, i])); continue; }
        if (r.length < 50) continue; if (g === 0) st.txRows++;
        const regId0 = r[T['Registrant ID']];
        const regId = regId0 && dups.has(regId0) ? resolve(regId0, r[T['Registrant Name']]) : regId0;
        let ac, seg = false, tagIds = null;
        if (regId) { if (grpOf(regId) !== g) continue; ac = regId; }
        else {
          // a segregated fund account: the Commission leaves the registrant number blank and files the row on the parent's Segregated Fund Report
          tagIds = tagsOf(r[T.Reports]);
          const acs = [...new Set(tagIds.map(i => anyRep.get(i)).filter(Boolean).map(x => x.ac))];
          if (acs.length === 1) ac = acs[0];
          else {
            const nm = fold(r[T['Registrant Name']]), ad = fold(r[T['Registrant Address']]);
            let cands = segByName.get(nm) || [];
            if (cands.length > 1) cands = cands.filter(R => fold(R.addr) && ad.includes(fold(R.addr)));
            if (cands.length === 1) ac = cands[0].ac;
            else { ac = 'U:' + nm + '|' + ad; if (!virt.has(ac)) { virt.set(ac, { ac, eid: null, name: r[T['Registrant Name']].trim(), typeId: null, base: null, full: null, sub: null, party: null, c: null, regDate: null, submitted: null, seg: [], addr: '', virtual: true }); st.virtual++; } }
          }
          if (grpOf(ac) !== g) continue;
          seg = !ac.startsWith('U:');
        }
        const idn = Number(r[T.ID]); if (seen.has(idn)) continue; seen.add(idn); st.distinct++; if (seg) st.segRows++;
        if (!reg.has(ac) && !virt.has(ac)) { virt.set(ac, { ac, eid: null, name: r[T['Registrant Name']].trim(), typeId: null, base: r[T['Registrant Type']].trim() || null, full: r[T['Registrant Type']].trim() || null, sub: null, party: null, c: null, regDate: null, submitted: null, seg: [], addr: '', virtual: true }); st.otherReg++; }
        const key = seg ? ac + '#S' : ac;
        if (seg && !segName.has(key)) segName.set(key, r[T['Registrant Name']].trim());
        if (!tagIds) tagIds = tagsOf(r[T.Reports]);
        const ids = tagIds.map(i => rep.get(i)).filter(x => x && x.key === key && !x.noAct);
        let R = null, cyLabel;
        if (!ids.length) {
          st.unmatched++;
          const tags = tagIds.map(i => anyRep.get(i)).filter(Boolean);
          const k = !tags.length ? 'no report in Sunshine reports list' : tags.some(x => x.y < 2015) ? 'reports ending before 2015' : tags.map(x => x.code).sort().join('+');
          why[k] = (why[k] || 0) + 1;
          // not on a balance-bearing report (72-hour report only, a no-activity report, or no report at all): still published,
          // in the cycle of its earliest report's period end, else of its own date; it takes no part in the balance checks
          const ends = tags.map(x => x.end).filter(Boolean).sort();
          const when = ends[0] || iso(r[T.Date]);
          if (!when || cycleOf(when).e < FIRST_CYCLE_END) { st.preScope++; continue; }
          cyLabel = cycleOf(when).label; st.loose++;
        } else {
          R = ids.reduce((m, x) => (x.end < m.end || (x.end === m.end && x.start < m.start) ? x : m));
          st.used++; cyLabel = R.cycle;
        }
        const a = cents(r[T.Amount]); const type = r[T['Transaction Type']]; const cat = r[T['Transaction Category']];
        const cash = !NONCASH.has(cat);
        // an incurred (unpaid) independent expenditure moves no money: left out of the balance check only, still listed
        if (cash && cat !== 'Incurred Independent Expenditure' && R && R.stated) { if (type === 'Contribution') R.inc += a; else if (type === 'Disbursement') R.out += a; }
        const e = acc(key, cyLabel);
        const td = iso(r[T.Date]); if (td) { if (!e.lo || td < e.lo) e.lo = td; if (!e.hi || td > e.hi) e.hi = td; }
        if (!R) e.loose++;
        const donor = (nm, place, et, oc) => {
          const k = nkey(nm) + '|' + fold(place);
          let d = e.donors.get(k); if (!d) e.donors.set(k, d = { name: nm, c: 0, n: 0, place, o1: null, o1n: 0, occ: null });
          d.c += a; d.n++;
          if (oc) { if (d.occ) d.occ.set(oc, (d.occ.get(oc) || 0) + 1); else if (d.o1 === null || d.o1 === oc) { d.o1 = oc; d.o1n++; } else { d.occ = new Map([[d.o1, d.o1n], [oc, 1]]); } }
        };
        if (type === 'Contribution') {
          e.raised += a;
          const et = r[T['Contributor Entity Type']];
          e.kinds[et] = (e.kinds[et] || 0) + a;
          if (cat === 'Unitemized' || et === 'Anonymous') continue;   // lump / unidentified lines: counted in raised, not listed
          donor(r[T['Contributor Name (-> Related Payer Name if applicable)']].trim(), [r[T['Contributor City']].trim(), r[T['Contributor State']].trim()].filter(Boolean).join(', '), et, r[T['Contributor Occupation']].trim());
        } else if (type === 'Conduit Contribution') {
          // a conduit's row: the individual named in the Payee Name column (the recipient's own row lists that person as the
          // contributor, with the conduit as related entity) gives through the conduit to the Final Recipient
          e.raised += a; e.spent += a;
          const et = r[T['Payee Entity Type']];
          e.kinds[et] = (e.kinds[et] || 0) + a;
          if (et !== 'Anonymous') donor(r[T['Payee Name']].trim(), [r[T['Payee City']].trim(), r[T['Payee State']].trim()].filter(Boolean).join(', '), et, '');
          const nm = r[T['Final Recipient']].trim(); const k = nkey(nm);
          let p = e.payees.get(k); if (!p) e.payees.set(k, p = { name: nm, c: 0, n: 0, pur: new Map() });
          p.c += a; p.n++; if (cat) p.pur.set(cat, (p.pur.get(cat) || 0) + a);
        } else if (type === 'Disbursement') {
          if (!cash) continue;
          e.spent += a;
          if (cat === 'Unitemized') continue;   // lump line: counted in spent, not listed
          const nm = r[T['Payee Name']].trim(); const k = nkey(nm);
          let p = e.payees.get(k); if (!p) e.payees.set(k, p = { name: nm, c: 0, n: 0, pur: new Map() });
          p.c += a; p.n++; const pu = (r[T['Transaction Purpose']] || r[T['Transaction Category']]).trim(); if (pu) p.pur.set(pu, (p.pur.get(pu) || 0) + a);
        } else throw new Error('unknown transaction type ' + type);
      }
    }

    // ---------- build this pass's accounts ----------
    const keys = new Set([...byCmte.keys()].filter(k => grpOf(k.replace(/#S$/, '')) === g));
    for (const e of fc.values()) keys.add(e.key);
    for (const key of keys) {
      const seg = key.endsWith('#S'); const ac = seg ? key.slice(0, -2) : key;
      const reps = byCmte.get(key) || [];
      const R0 = reg.get(ac) || virt.get(ac);
      if (!R0) { notes.push(`reports for registrant ${ac} with no registrant record`); continue; }
      const isCand = R0.typeId === 1 && !seg;
      const c = isCand ? byAssigned.get(ac) : null;
      const candE = c ? (c.entityConnections || []).find(e => e.connectionType.isCandidate) : null;
      let name, office, typeLabel, localAcct;
      if (isCand) name = candE ? candE.entity.name.trim() : c.entity.name.trim();
      else if (seg) { name = segName.get(key) || (R0.seg.length === 1 ? R0.seg[0] : null) || R0.name; office = typeLabel = 'Segregated Fund'; }
      else { name = R0.name; office = R0.base; typeLabel = R0.full; }
      localAcct = !isCand && R0.sub === 'County';
      const committee = isCand ? `${c.entity.name.trim()} (${ac})` : seg ? `${name} (${ac}, segregated fund)` : ac.startsWith('U:') ? name : `${name} (${ac})`;
      const p = isCand ? link.get(ac) : null;
      const who = p ? p.id : name;
      // checks across the account's whole report history
      // no-activity reports state 0/0 placeholders, not balances: they take no part in the balance checks or cash
      const stating = reps.filter(r => r.stated);
      const own = [];
      // Report templates overlap (Fall Pre-Primary 7/1–7/27 and September Report 7/1–9/23 both start July 1) but filers
      // report sequentially: each report's beginning balance continues the immediately preceding report (verified on the
      // data: 560 of 604 overlapping current-system reports, against 10 of 585 for the report ending before July 1).
      for (const r of stating) r.sub = r.tied.find(s => cents(s.startBalance) + r.inc - r.out === cents(s.endBalance)) || r.sub;
      stating.forEach((r, i) => {
        const tag = `${r.cycle} · ${committee} report ${r.id} ${r.name} (${r.start}–${r.end})`;
        own.push({ who, cycle: r.cycle, committee, what: `${tag}: stated beginning balance + cash receipts − cash disbursements = stated ending balance`, ours: money(cents(r.sub.startBalance) + r.inc - r.out), official: money(cents(r.sub.endBalance)) });
        const prev = stating[i - 1];
        if (prev) own.push({ who, cycle: r.cycle, committee, what: `${tag}: beginning balance = ending balance of report ${prev.id} ${prev.name} (${prev.end})`, ours: money(cents(prev.sub.endBalance)), official: money(cents(r.sub.startBalance)) });
      });
      stat.n += own.length; for (const o of own) if (o.ours !== o.official) stat.failed.push(o);
      const cycles = [...new Set([...reps.map(r => r.cycle), ...[...fc.values()].filter(e => e.key === key).map(e => e.cycle)])].sort();
      cycles.forEach((cy, ci) => {
        const rs = reps.filter(r => r.cycle === cy);
        const e = fc.get(key + '|' + cy) || { raised: 0, spent: 0, donors: new Map(), payees: new Map(), kinds: {}, lo: null, hi: null, loose: 0 };
        // cash on hand: the last stated ending balance as of the cycle's last report (carried from an earlier report when
        // the committee filed only no-activity reports since)
        const lastBal = rs.length ? stating.filter(r => r.end <= rs[rs.length - 1].end).pop() : null;
        const contributors = [...e.donors.values()].sort((a, b) => b.c - a.c).map(d => [d.name, money(d.c), d.n, d.place, (d.occ ? [...d.occ.entries()].sort((x, y) => y[1] - x[1])[0][0] : d.o1) || '']);
        const payees = [...e.payees.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, [...x.pur.entries()].sort((a, b) => b[1] - a[1]).map(y => y[0])[0] || '']);
        contribRows += contributors.length; payeeRows += payees.length;
        if (e.loose) looseFilers++;
        const issues = [...own.filter(o => o.cycle === cy && o.ours !== o.official), ...(!seg && ci === cycles.length - 1 ? regIssues.get(ac) || [] : [])].map(o => ({ what: o.what, ours: o.ours, official: o.official }));
        const f = {
          name, office: null, district: null, party: null, committee, id: null, cycle: cy,
          from: rs.length ? rs.reduce((m, r) => (r.start < m ? r.start : m), rs[0].start) : e.lo, to: rs.length ? rs[rs.length - 1].end : e.hi,
          raised: money(e.raised), spent: money(e.spent), cash: lastBal ? money(cents(lastBal.sub.endBalance)) : null,
          top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
          kinds: Object.fromEntries(Object.entries(e.kinds).map(([k, v]) => [k, money(v)])),
          src: R0.eid ? { url: `${SITE}/browse-data/registrant/${R0.eid}`, label: `Wisconsin Ethics Commission Sunshine, ${seg ? name : R0.name} (registrant ${ac})` } : null };
        if (isCand) {
          const od = officeDistrict(c, cy);
          Object.assign(f, { office: od.office, district: od.district, party: (c.party && c.party.name) || (p ? p.party : null), id: p ? p.id : null });
          if (LOCAL_OFFICE.has(od.office)) f.local = true;
          if (p) linkedRecs++;
        } else Object.assign(f, { office, district: null, party: R0.party, type: typeLabel, local: localAcct ? true : null, basis: 'itemized records' });
        if (issues.length) f.issues = issues;
        stat.filers++; if (!seg) emitted.add(ac);
        W.add(JSON.stringify(f));
      });
    }
  }
  for (let g = 0; g < PASSES; g++) { const t0 = Date.now(); await pass(g); console.log(`pass ${g + 1}/${PASSES}: ${stat.filers} filer records so far, ${Math.round((Date.now() - t0) / 1000)}s`); }

  // ---------- registrants the Commission lists with no report or transaction in the cycles ----------
  // one record in the cycle of the registration (registrants registered earlier take the cycle of their latest ballot event on or before today)
  const today = new Date().toISOString().slice(0, 10); let silentN = 0, outside = 0; const outsideByType = {};
  for (const R of reg.values()) {
    if (emitted.has(R.ac) || R.fromReports) continue;
    const c = R.typeId === 1 ? byAssigned.get(R.ac) : null;
    let when = R.regDate && cycleOf(R.regDate).e >= FIRST_CYCLE_END ? R.regDate : null;
    if (!when && c) { const ev = (c.eventConnections || []).map(x => x.event && x.event.date && x.event.date.slice(0, 10)).filter(d => d && d >= '2015-01-01' && d <= today).sort().pop(); if (ev) when = ev; }
    if (!when) { outside++; outsideByType[R.base] = (outsideByType[R.base] || 0) + 1; continue; }
    const cy = cycleOf(when).label; silentN++;
    const issues = (regIssues.get(R.ac) || []).map(o => ({ what: o.what, ours: o.ours, official: o.official }));
    const src = { url: `${SITE}/browse-data/registrant/${R.eid}`, label: `Wisconsin Ethics Commission Sunshine, ${R.name} (registrant ${R.ac})` };
    let f;
    if (c) {
      const candE = (c.entityConnections || []).find(e => e.connectionType.isCandidate); const p = link.get(R.ac); const od = officeDistrict(c, cy);
      f = { name: candE ? candE.entity.name.trim() : R.name, office: od.office, district: od.district, party: R.party || (p ? p.party : null), committee: `${R.name} (${R.ac})`, id: p ? p.id : null, cycle: cy, from: null, to: null, raised: null, spent: null, cash: null, src };
      if (LOCAL_OFFICE.has(od.office)) f.local = true;
      if (p) linkedRecs++;
    } else f = { name: R.name, office: R.base, district: null, party: R.party, committee: `${R.name} (${R.ac})`, id: null, type: R.full, local: R.sub === 'County' ? true : null, cycle: cy, from: null, to: null, raised: null, spent: null, cash: null, basis: 'itemized records', src };
    if (issues.length) f.issues = issues;
    stat.filers++; W.add(JSON.stringify(f));
  }

  const byTypeOut = {};
  notes.push(`${listedN} registrants on the Sunshine registrant list (${Object.entries(apiTypes).sort().map(([k, v]) => `${k}: ${v}`).join(', ')}); ${reg.size - listedN} Sponsoring Organization registrants appear as the registrant of reports and transactions`);
  notes.push(`${st.txRows} transaction rows dated ${TX_FROM} on, all registrant types (${st.distinct} distinct rows read; ${st.segRows} on a segregated fund account); ${st.used} counted on a balance-bearing report; ${st.unmatched} not on any balance-bearing 2015+ report of their account (${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ')}), of which ${st.loose} fall in the 2015–16 cycle or later and are published in their cycle's totals and contributor/payee lists (on ${looseFilers} filer records; they take no part in the balance checks) and ${st.preScope} belong to periods before 2015–16`);
  if (virt.size) notes.push(`${virt.size} registrants named on transaction rows are on no Sunshine registrant or report list (${[...virt.values()].map(v => v.name).filter((v, i, a) => a.indexOf(v) === i).join('; ')}); each is published as its own filer`);
  if (noPeriod) notes.push(`${noPeriod} reports missing from the Reports CSV period list (skipped)`);
  notes.push(`${silentN} registrants with no report or transaction in the cycles are published in the cycle of their registration; ${outside} registrants registered before 2015 with no report or transaction from 2015 on have no cycle record${Object.keys(outsideByType).length ? ' (' + Object.entries(outsideByType).sort().map(([k, v]) => `${k}: ${v}`).join(', ') + ')' : ''}`);
  if (nameOnly.length) notes.push('officeholders linked by their unique name in the State Candidate registry (committee registered for another office or district): ' + nameOnly.join('; '));
  if (rosterLeft.length) notes.push('officeholders with no committee tied to their current office/district: ' + rosterLeft.join('; '));
  console.log(notes.join('\n'));
  console.log('contributor rows', contribRows, 'payee rows', payeeRows, 'linked filer records', linkedRecs, 'silent', silentN, 'outside cycles', outside);

  // ---------- write: data/WI.json.gz = checks, sources, notes; data/WI.1.json.gz ... = the filers ----------
  const out = { state: ST, authority: 'Wisconsin Ethics Commission', cycle: `2015–16 to ${cycleOf(today).label}`, built: today,
    sources: [
      { label: 'Wisconsin Ethics Commission, Sunshine campaign finance: Browse Data (registrants, reports, transactions)', url: `${SITE}/browse-data` },
      { label: 'Sunshine Committees download (registrant type, registration date, reports submitted)', url: `${SITE}/browse-data/committees` },
      { label: 'Sunshine Reports download (period start/end)', url: `${SITE}/browse-data/reports` },
      { label: 'Sunshine Transactions download, all registrant types', url: `${SITE}/browse-data/transactions` }],
    checks: { n: stat.n, failed: stat.failed }, notes, filers: [], dropped: [] };
  const dd = path.join(__dirname, '../data');
  fs.mkdirSync(dd, { recursive: true });
  const parts = W.done();
  for (const f of fs.readdirSync(dd)) if (/^WI(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `WI.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, 'WI.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(`WI ${stat.filers} filers (${linkedRecs} linked records); ${stat.n} checks, ${stat.failed.length} failed; ${parts.length} parts`);
}
main().catch(e => { console.error(e); process.exit(1); });
