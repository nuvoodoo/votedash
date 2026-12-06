'use strict';
// Washington: Public Disclosure Commission (PDC) open data on data.wa.gov (Socrata, no login):
//   3h9x-7bvm Campaign Finance Summary: one row per filer per election year, for every filer type the PDC lists:
//             CA candidate campaigns (every office: legislative, statewide, judicial, county, city, school and special-district),
//             CO political committees (continuing committees of every kind, party committees at every level, legislative caucus
//             committees, single-election committees, statewide and local ballot measure committees, "other" committees) and
//             OS out-of-state political committees. Totals as the PDC states them: contributions, carry-forward, expenditures.
//   7qr9-q2c9 Campaign Finance Reporting History: every C4 report with its cover-sheet sums (receipts, expenses, cash on hand);
//   kv7h-kjye Contributions to Candidates and Political Committees: every itemized contribution (C3 cash, in-kind, ...);
//   tijg-9zyp Expenditures by Candidates and Political Committees: every expenditure line of the C4 schedules;
//   qdtg-6yir Contributions to out-of-state political committees; mzg4-pm9n Expenditures by out-of-state political committees;
//   9kcu-2bem / ti55-mvy5 Candidate Surplus Funds Reports and Surplus Funds Expenditures;
//   67cp-h962 Independent Campaign Expenditures and Electioneering Communications (C6 sponsors that are not in the summary).
// Filers: every filer in the summary for election years 2016 on (no upper bound: the PDC lists campaigns up to 2030); one record
// per filer per election year; cycle = the PDC's election year (continuing committees are summarized by the PDC per calendar
// year). Records are keyed by committee_id + election year. Contributors and payees are summed with SoQL aggregation, one
// election year at a time.
// raised = summary contributions; spent = summary expenditures; cash = cash on hand of the latest (unamended) C4.
// Checks: contributions dataset summed for the filer-year = the summary's total contributions; expenditures dataset summed
// = the summary's total expenditures; each C4's cash on hand = its campaign receipts - campaign expenses; each C4's
// previous receipts / expenditures = the prior C4's campaign totals. Failures are published as discrepancies.
// The C3 lump lines (SMALL CONTRIBUTIONS, MISCELLANEOUS RECEIPTS, ANONYMOUS CONTRIBUTIONS) count in raised but are not
// contributors; the "EXPENSES OF $50 OR LESS" / non-itemized lines count in spent but are not payees.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'WA';
const API = 'https://data.wa.gov/resource/';
const SCRATCH = path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad');
const ROSTER = process.env.MONEY_ROSTER || path.join(SCRATCH, 'money/roster', ST + '.json');
const BLOCKED = path.join(SCRATCH, 'money/blocked', ST + '.json');
const FROM_YEAR = 2016;
const ONLY_YEAR = process.env.WA_ONLY_YEAR ? Number(process.env.WA_ONLY_YEAR) : null; // testing: one election year, nothing is written
const OFFICES = ['STATE REPRESENTATIVE', 'STATE SENATOR', 'GOVERNOR', 'LIEUTENANT GOVERNOR', 'SECRETARY OF STATE', 'STATE TREASURER', 'STATE AUDITOR', 'ATTORNEY GENERAL',
  'SUPERINTENDENT OF PUBLIC INSTRUCTION', 'PUBLIC LANDS COMMISSIONER', 'INSURANCE COMMISSIONER', 'STATE SUPREME COURT JUSTICE', 'APPEALS COURT JUDGE', 'SUPERIOR COURT JUDGE'];
const STATE_OFFICE = new Set([...OFFICES, 'STATE BOARD/COMMISSION MEMBER']);
// roster office -> PDC office
const OFFICE = { upper: 'STATE SENATOR', lower: 'STATE REPRESENTATIVE', 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LIEUTENANT GOVERNOR', 'Attorney General': 'ATTORNEY GENERAL', 'Secretary of State': 'SECRETARY OF STATE', 'State Treasurer': 'STATE TREASURER', 'State Auditor': 'STATE AUDITOR', 'Commissioner of Public Lands': 'PUBLIC LANDS COMMISSIONER', 'Superintendent of Public Instruction': 'SUPERINTENDENT OF PUBLIC INSTRUCTION', 'Insurance Commissioner': 'INSURANCE COMMISSIONER' };
// committee jurisdictions the PDC classifies as county, city, school or another local district
const LOCAL_JUR = new Set(['County', 'City', 'School District', 'Fire District', 'Hospital District', 'Port', 'Park and Rec District', 'Public Utility District']);
const LUMP_IN = ['SMALL CONTRIBUTIONS', 'MISCELLANEOUS RECEIPTS', 'ANONYMOUS CONTRIBUTIONS'];
const LUMP_OUT = /^EXPENSES OF \$[\d,.]+ OR LESS$/i;
const PAGE = 50000, C4PAGE = 5000, PART = 120e6;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(L.num(v || 0) * 100);
const money = c => c / 100;
const sq = s => String(s).replace(/'/g, "''");
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const day = s => (s || '').slice(0, 10);

// ---- downloads: cached in RAW/WA/, retried; a 403/429 (throttle or challenge) is listed in the blocked file
const blocked = [];
function fetchJson(url, name) {
  const f = path.join(L.RAW, ST, name);
  if (!(fs.existsSync(f) && fs.statSync(f).size)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    let code = '';
    for (let a = 1; a <= 5; a++) {
      try { code = execFileSync('curl.exe', ['-s', '-L', '--compressed', '--max-time', '900', '-A', UA, '-o', f + '.tmp', '-w', '%{http_code}', url], { windowsHide: true, maxBuffer: 1 << 20 }).toString().trim(); } catch (e) { code = 'curl-' + (e.status || ''); }
      if (code === '200') { fs.renameSync(f + '.tmp', f); break; }
      if (code === '403' || code === '429') {
        blocked.push({ url, status: code }); fs.mkdirSync(path.dirname(BLOCKED), { recursive: true }); fs.writeFileSync(BLOCKED, JSON.stringify(blocked, null, 1));
        throw new Error(code + ' from ' + url);
      }
      sleep(4000 * a);
    }
    if (code !== '200') throw new Error('HTTP ' + code + ' from ' + url);
    sleep(250);
  }
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { fs.unlinkSync(f); throw new Error('bad JSON from ' + url); }
}
const query = (ds, params, name, limit = PAGE) => fetchJson(API + ds + '.json?' + new URLSearchParams({ $limit: String(limit), ...params }).toString(), name);
// every page of a query (params must carry a total $order)
function all(ds, params, name, limit = PAGE) {
  const out = [];
  for (let p = 0; ; p++) {
    const rows = query(ds, { ...params, $offset: String(p * limit) }, `${name}_p${p}.json`, limit);
    out.push(...rows);
    if (rows.length < limit) return out;
  }
}

// ---- one election year of aggregated contributions, expenditures and C4 reports
function pullYear(y) {
  const con = new Map(), ctot = new Map(), kinds = new Map(), cdate = new Map(), exp = new Map(), etot = new Map(), edate = new Map(), c4s = new Map();
  const g1 = 'committee_id, contributor_name, contributor_city, contributor_state, contributor_employer_name, contributor_occupation, contributor_category';
  for (const r of all('kv7h-kjye', { $select: `${g1}, sum(amount) as total, count(*) as n, min(receipt_date) as first, max(receipt_date) as last`, $where: `election_year=${y}`, $group: g1, $order: g1 }, `v3_contrib_${y}`)) {
    const c = String(r.committee_id), amt = cents(r.total), k = Number(r.n);
    const t = ctot.get(c) || { amt: 0, n: 0 }; t.amt += amt; t.n += k; ctot.set(c, t);
    const d = cdate.get(c) || { from: '', to: '' }; cdate.set(c, d);
    if (r.first && (!d.from || day(r.first) < d.from)) d.from = day(r.first);
    if (r.last && day(r.last) > d.to) d.to = day(r.last);
    const nm = clean(r.contributor_name);
    if (LUMP_IN.includes(nm.toUpperCase())) continue;
    const kd = clean(r.contributor_category).toLowerCase();
    if (kd) { const o = kinds.get(c) || {}; o[kd] = (o[kd] || 0) + amt; kinds.set(c, o); }
    const m = con.get(c) || new Map(); con.set(c, m);
    const e = m.get(nm) || { nm, amt: 0, n: 0, last: '', place: '', job: '' }; m.set(nm, e);
    e.amt += amt; e.n += k;
    // city/state and employer/occupation as filed on the contributor's latest receipt
    if ((r.last || '') >= e.last) { e.last = r.last || ''; e.place = [clean(r.contributor_city), clean(r.contributor_state)].filter(Boolean).join(', '); e.job = [clean(r.contributor_employer_name), clean(r.contributor_occupation)].filter(Boolean).join(' / '); }
  }
  const g2 = 'committee_id, recipient_name, code, itemized_or_non_itemized';
  for (const r of all('tijg-9zyp', { $select: `${g2}, sum(amount) as total, count(*) as n, max(description) as d, min(expenditure_date) as first, max(expenditure_date) as last`, $where: `election_year=${y}`, $group: g2, $order: g2 }, `v3_exp_${y}`)) {
    const c = String(r.committee_id), amt = cents(r.total), k = Number(r.n);
    etot.set(c, (etot.get(c) || 0) + amt);
    const d = edate.get(c) || { from: '', to: '' }; edate.set(c, d);
    if (r.first && (!d.from || day(r.first) < d.from)) d.from = day(r.first);
    if (r.last && day(r.last) > d.to) d.to = day(r.last);
    const nm = clean(r.recipient_name);
    if (r.itemized_or_non_itemized === 'Non-itemized' || LUMP_OUT.test(nm)) continue;
    const m = exp.get(c) || new Map(); exp.set(c, m);
    const e = m.get(nm) || { nm, amt: 0, n: 0, purpose: new Set() }; m.set(nm, e);
    e.amt += amt; e.n += k; e.purpose.add(clean(r.code) || clean(r.d));
  }
  for (const r of all('7qr9-q2c9', { $select: 'committee_id, report_number, report_from, report_through, metadata, url', $where: `election_year=${y} AND origin='C4' AND amended_by_report IS NULL`, $order: 'committee_id, report_number' }, `v3_c4_${y}`, C4PAGE)) {
    // reports without cover-sheet sums in the dataset stay in the sequence (they break the previous-totals chain and
    // date the campaign), but carry no figures
    let m = (JSON.parse(r.metadata || '{}').sums) || {};
    if (!m.receipts || !m.cash_summary) m = null;
    const c = String(r.committee_id), a = c4s.get(c) || []; c4s.set(c, a);
    a.push({ no: r.report_number, from: day(r.report_from), to: day(r.report_through), m });
  }
  return { con, ctot, kinds, cdate, exp, etot, edate, c4s };
}

// ---- out-of-state committees: their contributions and expenditures are in their own datasets
function pullOutOfState() {
  const con = new Map(), ctot = new Map(), cdate = new Map(), exp = new Map(), etot = new Map(), edate = new Map();
  const key = (c, y) => c + '|' + y;
  for (const r of all('qdtg-6yir', { $order: 'id' }, 'v3_os_contrib')) {
    const k = key(r.committee_id, r.election_year), amt = cents(r.amount);
    const t = ctot.get(k) || { amt: 0, n: 0 }; t.amt += amt; t.n++; ctot.set(k, t);
    const dt = day(r.contribution_date), d = cdate.get(k) || { from: '', to: '' }; cdate.set(k, d);
    if (dt && (!d.from || dt < d.from)) d.from = dt; if (dt > d.to) d.to = dt;
    const nm = clean(r.name), m = con.get(k) || new Map(); con.set(k, m);
    const e = m.get(nm) || { nm, amt: 0, n: 0, last: '', place: '', job: '' }; m.set(nm, e);
    e.amt += amt; e.n++;
    if (dt >= e.last) { e.last = dt; e.place = [clean(r.city), clean(r.state)].filter(Boolean).join(', '); e.job = [clean(r.employer)].filter(Boolean).join(' / '); }
  }
  for (const r of all('mzg4-pm9n', { $order: 'id' }, 'v3_os_exp')) {
    const k = key(r.committee_id, r.election_year), amt = cents(r.amount);
    etot.set(k, (etot.get(k) || 0) + amt);
    const dt = day(r.expense_date), d = edate.get(k) || { from: '', to: '' }; edate.set(k, d);
    if (dt && (!d.from || dt < d.from)) d.from = dt; if (dt > d.to) d.to = dt;
    const nm = clean(r.recipient_name) || clean(r.vendor_name), m = exp.get(k) || new Map(); exp.set(k, m);
    const e = m.get(nm) || { nm, amt: 0, n: 0, purpose: new Set() }; m.set(nm, e);
    e.amt += amt; e.n++; e.purpose.add(clean(r.purpose) || clean(r.description));
  }
  return { con, ctot, cdate, exp, etot, edate };
}

// ---- output: every filer is serialized as soon as it is built and written in gzip parts (WA.json.gz = header, WA.N.json.gz = filers)
const parts = []; let cur = [], size = 0;
const flush = () => { if (cur.length) { parts.push(zlib.gzipSync('{"filers":[' + cur.join(',') + ']}', { level: 9 })); cur = []; size = 0; } };
const stat = { n: 0, failed: [], filers: 0, linked: 0, byType: {}, contribRows: 0, payeeRows: 0, cycles: {} };
const emit = (f, own) => {
  if (own.length) { f.issues = own.map(c => ({ what: c.what, ours: c.ours, official: c.official })); stat.failed.push(...own.map(c => ({ who: c.who, cycle: c.cycle, committee: c.committee, what: c.what, ours: c.ours, official: c.official }))); }
  stat.filers++; if (f.id) stat.linked++;
  const lab = f.type || 'Candidate'; stat.byType[lab] = (stat.byType[lab] || 0) + 1; stat.cycles[f.cycle] = (stat.cycles[f.cycle] || 0) + 1;
  stat.contribRows += f.contributors.length; stat.payeeRows += f.payees.length;
  const s = JSON.stringify(f); cur.push(s); size += s.length; if (size > PART) flush();
};

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // the whole summary: every filer type, every office, every election year from FROM_YEAR on
  const summ = all('3h9x-7bvm', { $where: `election_year>=${FROM_YEAR}`, $order: 'id' }, `v3_summary_${FROM_YEAR}`, 20000);
  const years = [...new Set(summ.map(s => Number(s.election_year)))].sort((a, b) => a - b);
  const byType = {}; for (const s of summ) byType[s.filer_type] = (byType[s.filer_type] || 0) + 1;
  console.log(summ.length, 'summary rows', JSON.stringify(byType), 'years', years[0] + '-' + years[years.length - 1]);

  // ---- link officeholders: name + office/district; one PDC filer id per roster person
  const link = new Map(), claims = new Map(), left = [];
  const cand = summ.filter(s => s.filer_type === 'CA' && STATE_OFFICE.has(s.office));
  for (const p of roster) {
    const words = fold(p.name).split(' ').filter(w => !['JR', 'SR', 'II', 'III', 'IV'].includes(w)), first = words[0], last = words[words.length - 1];
    const seat = cand.filter(s => s.office === OFFICE[p.office] && (!/STATE (SENATOR|REPRESENTATIVE)/.test(s.office) || String(Number(s.legislative_district)) === String(p.district)));
    let hits = seat.filter(s => fold(s.filer_name).split(' ').includes(last));
    // the PDC's person_id is one person across filer ids (a filer id can change between campaigns)
    const pid = s => s.person_id || s.filer_id;
    let fids = [...new Set(hits.map(pid))];
    if (fids.length > 1) { const h = hits.filter(s => fold(s.filer_name).split(' ').includes(first)); if (h.length) { hits = h; fids = [...new Set(hits.map(pid))]; } }
    // still more than one person of that name for the seat: the one running for it in 2026/2028 is the officeholder
    if (fids.length > 1) { const cu = [...new Set(hits.filter(s => Number(s.election_year) >= 2026).map(pid))]; if (cu.length === 1) { hits = hits.filter(s => pid(s) === cu[0]); fids = cu; } }
    if (fids.length !== 1) { left.push(`${p.name} (${p.office} ${p.district || ''}: ${fids.length} PDC persons)`); continue; }
    for (const s of hits) { const k = s.id; (claims.get(k) || claims.set(k, []).get(k)).push(p); }
  }
  for (const [k, ps] of claims) if (ps.length === 1) link.set(k, ps[0]); else left.push(`${ps.map(p => p.name).join(' / ')}: same PDC campaign ${k}, left unlinked`);

  const os = pullOutOfState();
  const seen = new Set(); // committee_id|year of every summary row
  for (const s of summ) if (s.committee_id) seen.add(s.committee_id + '|' + s.election_year);

  for (const y of years) {
    if (ONLY_YEAR && y !== ONLY_YEAR) continue;
    const D = pullYear(y);
    const rows = summ.filter(s => Number(s.election_year) === y);
    const yr = String(y);
    for (const s of rows) filer(s, yr, D, os, link);
    // itemized records of a committee-year that has no summary row: published as their own filer record
    if (!ONLY_YEAR) {
      const orph = new Set([...D.ctot.keys(), ...D.etot.keys()].filter(c => !seen.has(c + '|' + y)));
      for (const c of orph) orphan(c, yr, D);
    }
    console.log(y, rows.length, 'filers; running total', stat.filers, 'contributor rows', stat.contribRows, 'payee rows', stat.payeeRows);
  }
  if (left.length) console.log('roster not linked:', left.join('; '));
  if (ONLY_YEAR) { fs.mkdirSync(path.join(SCRATCH, 'committees', ST), { recursive: true }); fs.writeFileSync(path.join(SCRATCH, 'committees', ST, `failed_${ONLY_YEAR}.json`), JSON.stringify(stat.failed)); console.log(JSON.stringify({ filers: stat.filers, linked: stat.linked, byType: stat.byType, checks: stat.n, failed: stat.failed.length })); return; }
  extras(summ);
  finish(years);
}

// ---- one filer record for one summary row
function filer(s, y, D, os, link) {
  const p = link.get(s.id) || null, isCA = s.filer_type === 'CA', isOS = s.filer_type === 'OS';
  const cid = s.committee_id ? String(s.committee_id) : null, ok = cid + '|' + y;
  const label = clean(s.committee_category) || clean(s.political_committee_type) || (isOS ? 'Out-of-State' : 'Committee');
  const tag = isCA ? `${y} campaign${cid ? ` (PDC committee ${cid})` : ''}` : `${y} ${label}${cid ? ` (PDC committee ${cid})` : ''}`;
  const committee = `${clean(s.filer_name)} (${tag}, PDC filer ${clean(s.filer_id)})`;
  // checks are tied to this one filer record (person + cycle + committee), not to every campaign of the same person
  const who = p ? p.id : clean(s.filer_name), own = [];
  const chk = c => { stat.n++; if (c.ours !== c.official) own.push({ who, cycle: y, committee, ...c }); };
  const leg = /STATE (SENATOR|REPRESENTATIVE)/.test(s.office || ''), judicial = /JUDGE|JUSTICE/.test(s.office || '');
  const localCand = isCA && !STATE_OFFICE.has(s.office);
  const c4 = (cid && D.c4s.get(cid) || []).sort((a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from) || a.no.localeCompare(b.no));

  let ct, et, cm, pm, cd, ed, kinds = null;
  if (isOS) { ct = os.ctot.get(ok) || { amt: 0, n: 0 }; et = os.etot.get(ok) || 0; cm = os.con.get(ok); pm = os.exp.get(ok); cd = os.cdate.get(ok); ed = os.edate.get(ok); }
  else { ct = (cid && D.ctot.get(cid)) || { amt: 0, n: 0 }; et = (cid && D.etot.get(cid)) || 0; cm = cid && D.con.get(cid); pm = cid && D.exp.get(cid); cd = cid && D.cdate.get(cid); ed = cid && D.edate.get(cid); kinds = cid && D.kinds.get(cid); }
  const hasE = isOS ? os.etot.has(ok) : (cid && D.etot.has(cid));
  if (cid) {
    if (s.contributions_amount != null || ct.n) chk({ what: `${tag}: itemized contributions${isOS ? '' : ' (C3 + in-kind)'} = PDC summary total contributions`, ours: money(ct.amt), official: money(cents(s.contributions_amount)) });
    if (s.expenditures_amount != null || hasE) chk({ what: `${tag}: expenditure lines summed = PDC summary total expenditures`, ours: money(et), official: money(cents(s.expenditures_amount)) });
  }
  for (let i = 0; i < c4.length; i++) {
    const r = c4[i]; if (!r.m) continue;
    const g = (sec, k) => cents(((r.m[sec] || {})[k] || {}).amount);
    chk({ what: `${tag}: C4 ${r.no} (${r.from}–${r.to}) cash on hand = campaign receipts − campaign expenses`, ours: money(g('receipts', 'campaign_receipts') - g('expenditures', 'campaign_expenses')), official: money(g('cash_summary', 'cash_on_hand')) });
    // previous totals are checked only against the report immediately before it, and only when that report's sums are published
    const q = c4[i - 1];
    if (q && q.m) {
      const h = (sec, k) => cents(((q.m[sec] || {})[k] || {}).amount);
      chk({ what: `${tag}: C4 ${r.no} previous receipts = C4 ${q.no} campaign receipts`, ours: money(h('receipts', 'campaign_receipts')), official: money(g('receipts', 'previous_receipts')) });
      chk({ what: `${tag}: C4 ${r.no} previous expenditures = C4 ${q.no} campaign expenses`, ours: money(h('expenditures', 'campaign_expenses')), official: money(g('expenditures', 'previous_expenditures')) });
    }
  }
  const lastC4 = c4[c4.length - 1];
  const contributors = [...(cm || new Map()).values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => [e.nm, money(e.amt), e.n, e.place, e.job]);
  const payees = [...(pm || new Map()).values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => [e.nm, money(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]);
  const jur = clean(s.jurisdiction);
  const district = leg ? String(Number(s.legislative_district)) : (judicial || localCand) ? [jur, s.position ? `Pos. ${clean(s.position)}` : ''].filter(Boolean).join(' ') || null : (!isCA && !isOS && s.legislative_district ? String(Number(s.legislative_district)) : null);
  const dates = [cd && cd.from, ed && ed.from].filter(Boolean).sort(), dto = [cd && cd.to, ed && ed.to].filter(Boolean).sort();
  const f = { name: clean(s.filer_name), office: isCA ? (s.office || null) : label, district, party: clean(s.party) || null,
    committee, id: p ? p.id : null, cycle: y,
    from: c4.length ? c4[0].from : (dates[0] || null), to: lastC4 ? lastC4.to : (dto.length ? dto[dto.length - 1] : null),
    raised: s.contributions_amount != null ? money(cents(s.contributions_amount)) : null,
    spent: s.expenditures_amount != null ? money(cents(s.expenditures_amount)) : null,
    cash: lastC4 && lastC4.m && lastC4.m.cash_summary.cash_on_hand ? money(cents(lastC4.m.cash_summary.cash_on_hand.amount)) : null,
    top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]),
    kinds: kinds ? Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, money(v)])) : null,
    contributors, payees,
    src: { url: (s.url || {}).url || 'https://www.pdc.wa.gov/political-disclosure-reporting-data', label: `Washington PDC, ${clean(s.filer_name)} ${y} ${isCA ? 'campaign' : label}` } };
  if (!isCA) {
    f.type = label;
    const localC = LOCAL_JUR.has(clean(s.jurisdiction_type)) || /Local Ballot Measure/.test(label);
    f.local = localC ? true : null;
    if (jur) f.jurisdiction = jur;
    if (clean(s.ballot_number) || clean(s.ballot_title)) f.ballot = { number: clean(s.ballot_number) || null, title: clean(s.ballot_title) || null, position: clean(s.for_or_against) || null };
  } else if (localCand) f.local = true;
  emit(f, own);
}

// ---- a committee-year in the itemized datasets with no summary row: totals are the sums of its itemized records
function orphan(c, y, D) {
  const head = query('kv7h-kjye', { $where: `committee_id='${sq(c)}' AND election_year=${y}` }, `v3_orph_c_${c}_${y}.json`, 1)[0]
    || query('tijg-9zyp', { $where: `committee_id='${sq(c)}' AND election_year=${y}` }, `v3_orph_e_${c}_${y}.json`, 1)[0];
  if (!head) return;
  const ct = D.ctot.get(c), et = D.etot.get(c);
  const contributors = [...(D.con.get(c) || new Map()).values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => [e.nm, money(e.amt), e.n, e.place, e.job]);
  const payees = [...(D.exp.get(c) || new Map()).values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => [e.nm, money(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]);
  const cd = D.cdate.get(c), ed = D.edate.get(c), dates = [cd && cd.from, ed && ed.from].filter(Boolean).sort(), dto = [cd && cd.to, ed && ed.to].filter(Boolean).sort();
  const kinds = D.kinds.get(c), label = head.office || clean(head.type) || 'Committee';
  const f = { name: clean(head.filer_name), office: label, district: /LEG DISTRICT (\d+)/i.test(head.jurisdiction || '') ? String(Number(RegExp.$1)) : (clean(head.jurisdiction) || null), party: clean(head.party) || null,
    committee: `${clean(head.filer_name)} (${y} ${label} itemized records (PDC committee ${c}), PDC filer ${clean(head.filer_id)})`, id: null, cycle: y,
    from: dates[0] || null, to: dto.length ? dto[dto.length - 1] : null,
    raised: ct ? money(ct.amt) : null, spent: et != null ? money(et) : null, cash: null, basis: 'itemized records',
    top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]),
    kinds: kinds ? Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, money(v)])) : null,
    contributors, payees,
    src: { url: 'https://www.pdc.wa.gov/political-disclosure-reporting-data', label: `Washington PDC, ${clean(head.filer_name)} ${y} itemized records` } };
  if (!head.office) f.type = clean(head.type);
  emit(f, []);
}

// ---- filers the PDC lists outside the summary: candidate surplus funds accounts and independent expenditure sponsors
function extras(summ) {
  const agg = (rows, nameOf, extra) => { const m = new Map(); for (const r of rows) { const nm = clean(nameOf(r)), e = m.get(nm) || { nm, amt: 0, n: 0, last: '', place: '', job: '', purpose: new Set() }; m.set(nm, e); e.amt += cents(r.__amt); e.n++; extra(e, r); } return m; };
  const toRows = (m, pay) => [...m.values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => pay ? [e.nm, money(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')] : [e.nm, money(e.amt), e.n, e.place, e.job]);

  // surplus funds accounts: one record per account (filer id) and PDC report year. Each C4 states cumulative raised, spent and balance, so the
  // account's figures are those of its latest unamended report; payees are every expenditure line filed on the account's reports.
  const reps = all('9kcu-2bem', { $order: 'id' }, 'v3_surplus_reports');
  const exps = all('ti55-mvy5', { $order: 'id' }, 'v3_surplus_exp');
  const grp = new Map(), byRep = new Map();
  for (const r of reps) {
    const k = clean(r.filer_id) + '|' + r.year;
    const g = grp.get(k) || { filer: clean(r.filer_id), year: String(r.year), name: clean(r.filer_name), latest: null, from: '', to: '', rows: [] }; grp.set(k, g);
    byRep.set(String(r.report_number), g);
    if (r.amended_by_report) continue;
    const f = day(r.from_date), t = day(r.thru_date);
    if (f && (!g.from || f < g.from)) g.from = f; if (t > g.to) g.to = t;
    if (!g.latest || t > day(g.latest.thru_date) || (t === day(g.latest.thru_date) && Number(r.report_number) > Number(g.latest.report_number))) g.latest = r;
  }
  const lastOf = new Map(); for (const g of grp.values()) { const c = lastOf.get(g.filer); if (!c || g.year > c.year) lastOf.set(g.filer, g); }
  const orphans = new Map();
  for (const x of exps) {
    let g = byRep.get(String(x.report_number)) || lastOf.get(clean(x.filer_id));
    if (!g) { const k = clean(x.filer_id) + '|' + x.election_year; g = orphans.get(k) || { filer: clean(x.filer_id), year: String(x.election_year), name: clean(x.filer_name), latest: null, from: '', to: '', rows: [], orphan: true }; orphans.set(k, g); }
    g.rows.push(x);
  }
  for (const g of [...grp.values(), ...orphans.values()]) {
    if (Number(g.year) < FROM_YEAR || (!g.latest && !g.rows.length)) continue;
    const L0 = g.latest, label = 'Candidate Surplus Funds Account';
    const pm = agg(g.rows.filter(x => x.itemized_or_non_itemized !== 'Non-itemized' && !LUMP_OUT.test(clean(x.recipient_name))).map(x => ({ ...x, __amt: x.amount })), x => x.recipient_name, (e, x) => e.purpose.add(clean(x.code) || clean(x.description)));
    const spentItemized = g.rows.reduce((a, x) => a + cents(x.amount), 0);
    const dts = g.rows.map(x => day(x.expenditure_date)).filter(Boolean).sort();
    const committee = `${g.name} (${g.year} ${label}, PDC filer ${g.filer})`, who = g.name, own = [];
    if (L0) { stat.n++; if (spentItemized !== cents(L0.spent)) own.push({ who, cycle: g.year, committee, what: `${g.year} surplus account: expenditure lines summed = latest C4 ${L0.report_number} spent`, ours: money(spentItemized), official: money(cents(L0.spent)) }); }
    const f = { name: g.name, office: label, district: null, party: null, committee, id: null, cycle: g.year, type: label, local: null,
      from: g.from || dts[0] || null, to: g.to || dts[dts.length - 1] || null,
      raised: L0 ? money(cents(L0.raised)) : null, spent: L0 ? money(cents(L0.spent)) : money(spentItemized), cash: L0 ? money(cents(L0.balance)) : null, basis: L0 ? undefined : 'itemized records',
      top: [], kinds: null, contributors: [], payees: toRows(pm, true),
      src: { url: (L0 && L0.url || {}).url || 'https://www.pdc.wa.gov/political-disclosure-reporting-data', label: `Washington PDC, ${g.name} ${g.year} surplus funds account` } };
    if (!f.basis) delete f.basis;
    emit(f, own);
  }

  // independent expenditure and electioneering communication sponsors (C6 filers) that have no summary row for the year
  const have = new Set(); for (const s of summ) { have.add(s.person_id + '|' + s.election_year); if (s.committee_id) have.add(s.committee_id + '|' + s.election_year); }
  const sp = new Map();
  for (const r of all('67cp-h962', { $where: `election_year>=${FROM_YEAR}`, $order: 'id' }, 'v3_ie')) {
    const k = r.sponsor_entity_id + '|' + r.election_year; if (have.has(k)) continue;
    const g = sp.get(k) || { name: clean(r.sponsor_name), type: clean(r.sponsor_description), year: String(r.election_year), ent: r.sponsor_entity_id, from: '', to: '', url: null, exp: [], fund: [] }; sp.set(k, g);
    const d = day(r.report_date); if (d && (!g.from || d < g.from)) g.from = d; if (d > g.to) g.to = d;
    if (!g.url && r.url) g.url = r.url.url;
    if (/^C6\.2/.test(r.origin)) g.exp.push({ ...r, __amt: r.expenditure_amount }); else if (/^C6\.5/.test(r.origin)) g.fund.push({ ...r, __amt: r.amount });
  }
  for (const g of sp.values()) {
    const pm = agg(g.exp, x => x.vendor_name, (e, x) => e.purpose.add(clean(x.expenditure_description)));
    const cm = agg(g.fund, x => x.funders_name, (e, x) => { const d = day(x.date_received); if (d >= e.last) { e.last = d; e.place = [clean(x.funders_city), clean(x.funders_state)].filter(Boolean).join(', '); e.job = [clean(x.funders_employer), clean(x.funders_occupation)].filter(Boolean).join(' / '); } });
    const contributors = toRows(cm, false);
    const f = { name: g.name, office: g.type, district: null, party: null, committee: `${g.name} (${g.year} independent expenditure sponsor, PDC sponsor ${g.ent})`, id: null, cycle: g.year, type: g.type, local: null,
      from: g.from || null, to: g.to || null,
      raised: g.fund.length ? money(g.fund.reduce((a, x) => a + cents(x.amount), 0)) : null, spent: g.exp.length ? money(g.exp.reduce((a, x) => a + cents(x.expenditure_amount), 0)) : null, cash: null, basis: 'itemized records',
      top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]), kinds: null, contributors, payees: toRows(pm, true),
      src: { url: g.url || 'https://www.pdc.wa.gov/political-disclosure-reporting-data', label: `Washington PDC, ${g.name} ${g.year} independent expenditure reports` } };
    emit(f, []);
  }
  console.log('extras:', grp.size, 'surplus account-years read,', sp.size, 'independent expenditure sponsors outside the summary');
}

function finish(years) {
  flush();
  const out = { state: ST, authority: 'Washington Public Disclosure Commission', cycle: `Election years ${years[0]}–${years[years.length - 1]} (one record per filer per PDC election year)`, built: new Date().toISOString().slice(0, 10),
    sources: [{ label: 'PDC Campaign Finance Summary (data.wa.gov 3h9x-7bvm)', url: 'https://data.wa.gov/d/3h9x-7bvm' },
      { label: 'PDC Campaign Finance Reporting History (data.wa.gov 7qr9-q2c9)', url: 'https://data.wa.gov/d/7qr9-q2c9' },
      { label: 'PDC Contributions to Candidates and Political Committees (data.wa.gov kv7h-kjye)', url: 'https://data.wa.gov/d/kv7h-kjye' },
      { label: 'PDC Expenditures by Candidates and Political Committees (data.wa.gov tijg-9zyp)', url: 'https://data.wa.gov/d/tijg-9zyp' },
      { label: 'PDC Contributions to out-of-state political committees (data.wa.gov qdtg-6yir)', url: 'https://data.wa.gov/d/qdtg-6yir' },
      { label: 'PDC Expenditures by out-of-state political committees (data.wa.gov mzg4-pm9n)', url: 'https://data.wa.gov/d/mzg4-pm9n' },
      { label: 'PDC Candidate Surplus Funds Reports (data.wa.gov 9kcu-2bem)', url: 'https://data.wa.gov/d/9kcu-2bem' },
      { label: 'PDC Surplus Funds Expenditures (data.wa.gov ti55-mvy5)', url: 'https://data.wa.gov/d/ti55-mvy5' },
      { label: 'PDC Independent Campaign Expenditures and Electioneering Communications (data.wa.gov 67cp-h962)', url: 'https://data.wa.gov/d/67cp-h962' }],
    checks: { n: stat.n, failed: stat.failed },
    notes: ['raised = PDC summary total contributions; spent = PDC summary total expenditures; cash = cash on hand on the latest unamended C4.',
      'Continuing committees are summarized by the PDC per calendar year; candidate campaigns and single-election committees per election year.',
      'SMALL CONTRIBUTIONS, MISCELLANEOUS RECEIPTS and ANONYMOUS CONTRIBUTIONS are C3 lump lines: counted in raised, not listed as contributors.',
      'Expenses of $50 (later $200) or less and non-itemized expense lines are counted in spent, not listed as payees.'],
    filers: [], dropped: [] };
  const dd = path.join(__dirname, '../data');
  fs.mkdirSync(dd, { recursive: true });
  for (const f of fs.readdirSync(dd)) if (/^WA(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `WA.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, 'WA.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(`WA ${stat.filers} filers (${stat.linked} linked); ${stat.contribRows} contributor rows, ${stat.payeeRows} payee rows; ${stat.n} checks, ${stat.failed.length} failed; ${parts.length} parts`);
  console.log(JSON.stringify(stat.byType), JSON.stringify(stat.cycles));
}
main();
