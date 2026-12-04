'use strict';
// Washington: Public Disclosure Commission (PDC) open data on data.wa.gov (Socrata, no login):
//   3h9x-7bvm Campaign Finance Summary — one row per candidate campaign (election year): total contributions,
//             carry-forward, expenditures, as the PDC states them;
//   7qr9-q2c9 Campaign Finance Reporting History — every C4 report with its cover-sheet sums (receipts, expenses,
//             cash on hand) and amendment links;
//   kv7h-kjye Contributions to Candidates and Political Committees — every itemized contribution (C3 cash, in-kind, ...);
//   tijg-9zyp Expenditures by Candidates and Political Committees — every expenditure line of the C4 schedules.
// Filers: every candidate campaign (filer_type CA) for a state office — legislature, statewide executive, and the state
// courts (Supreme Court, Court of Appeals, Superior Court) — for election years 2016 through 2028; one record per campaign
// (committee_id), cycle = the PDC's election year. Everything is keyed by committee_id (one filer can have two campaigns
// in a year). Contributors and payees are summed with SoQL aggregation, in batches of committees.
// raised = summary contributions; spent = summary expenditures; cash = cash on hand of the latest (unamended) C4.
// Checks: contributions dataset summed for the campaign = the summary's total contributions; expenditures dataset summed
// = the summary's total expenditures; each C4's cash on hand = its campaign receipts − campaign expenses; each C4's
// previous receipts / expenditures = the prior C4's campaign totals. Failures are published as discrepancies.
// The C3 lump lines (SMALL CONTRIBUTIONS, MISCELLANEOUS RECEIPTS, ANONYMOUS CONTRIBUTIONS) count in raised but are not
// contributors; the "EXPENSES OF $50 OR LESS" / non-itemized lines count in spent but are not payees.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'WA';
const API = 'https://data.wa.gov/resource/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const YEARS = [2016, 2028];
const OFFICES = ['STATE REPRESENTATIVE', 'STATE SENATOR', 'GOVERNOR', 'LIEUTENANT GOVERNOR', 'SECRETARY OF STATE', 'STATE TREASURER', 'STATE AUDITOR', 'ATTORNEY GENERAL',
  'SUPERINTENDENT OF PUBLIC INSTRUCTION', 'PUBLIC LANDS COMMISSIONER', 'INSURANCE COMMISSIONER', 'STATE SUPREME COURT JUSTICE', 'APPEALS COURT JUDGE', 'SUPERIOR COURT JUDGE'];
// roster office -> PDC office
const OFFICE = { upper: 'STATE SENATOR', lower: 'STATE REPRESENTATIVE', 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LIEUTENANT GOVERNOR', 'Attorney General': 'ATTORNEY GENERAL', 'Secretary of State': 'SECRETARY OF STATE', 'State Treasurer': 'STATE TREASURER', 'State Auditor': 'STATE AUDITOR', 'Commissioner of Public Lands': 'PUBLIC LANDS COMMISSIONER', 'Superintendent of Public Instruction': 'SUPERINTENDENT OF PUBLIC INSTRUCTION', 'Insurance Commissioner': 'INSURANCE COMMISSIONER' };
const LUMP_IN = ['SMALL CONTRIBUTIONS', 'MISCELLANEOUS RECEIPTS', 'ANONYMOUS CONTRIBUTIONS'];
const LUMP_OUT = /^EXPENSES OF \$[\d,.]+ OR LESS$/i;
const BATCH = 150, PAGE = 50000;

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(L.num(v || 0) * 100);
const money = c => c / 100;
const sq = s => String(s).replace(/'/g, "''");
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

function query(ds, params, name) {
  const u = API + ds + '.json?' + new URLSearchParams({ $limit: String(PAGE), ...params }).toString();
  const f = L.get(ST, u, name);
  try { return JSON.parse(L.text(f)); } catch (e) { fs.unlinkSync(f); throw new Error('bad JSON from ' + u); }
}
// every page of a query (params must carry a total $order)
function all(ds, params, name) {
  const out = [];
  for (let p = 0; ; p++) {
    const rows = query(ds, { ...params, $offset: String(p * PAGE) }, `${name}_p${p}.json`);
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const summ = all('3h9x-7bvm', { $where: `filer_type='CA' AND election_year between ${YEARS[0]} and ${YEARS[1]} AND office in (${OFFICES.map(o => `'${o}'`).join(',')})`, $order: 'id' }, `v2_summary_${YEARS[0]}_${YEARS[1]}`);
  const cids = [...new Set(summ.map(s => s.committee_id).filter(Boolean).map(String))].sort((a, b) => a - b);
  console.log(summ.length, 'campaigns,', cids.length, 'committees');

  // ---- aggregated pulls, per batch of committees
  const con = new Map(), exp = new Map(), c4s = new Map(), ctot = new Map(), etot = new Map();
  for (let b = 0; b * BATCH < cids.length; b++) {
    const ids = cids.slice(b * BATCH, (b + 1) * BATCH), inl = ids.map(c => `'${sq(c)}'`).join(',');
    const g1 = 'committee_id, contributor_name, contributor_city, contributor_state, contributor_employer_name, contributor_occupation';
    for (const r of all('kv7h-kjye', { $select: `${g1}, sum(amount) as total, count(*) as n, max(receipt_date) as last`, $where: `committee_id in (${inl})`, $group: g1, $order: g1 }, `v2_contrib_b${b}`)) {
      const c = String(r.committee_id), amt = cents(r.total), k = Number(r.n);
      const t = ctot.get(c) || { amt: 0, n: 0 }; t.amt += amt; t.n += k; ctot.set(c, t);
      const nm = clean(r.contributor_name);
      if (LUMP_IN.includes(nm.toUpperCase())) continue;
      const m = con.get(c) || new Map(); con.set(c, m);
      const e = m.get(nm) || { nm, amt: 0, n: 0, last: '', place: '', job: '' }; m.set(nm, e);
      e.amt += amt; e.n += k;
      // city/state and employer/occupation as filed on the contributor's latest receipt
      if ((r.last || '') >= e.last) { e.last = r.last || ''; e.place = [clean(r.contributor_city), clean(r.contributor_state)].filter(Boolean).join(', '); e.job = [clean(r.contributor_employer_name), clean(r.contributor_occupation)].filter(Boolean).join(' / '); }
    }
    const g2 = 'committee_id, recipient_name, code, itemized_or_non_itemized';
    for (const r of all('tijg-9zyp', { $select: `${g2}, sum(amount) as total, count(*) as n, max(description) as d`, $where: `committee_id in (${inl})`, $group: g2, $order: g2 }, `v2_exp_b${b}`)) {
      const c = String(r.committee_id), amt = cents(r.total), k = Number(r.n);
      etot.set(c, (etot.get(c) || 0) + amt);
      const nm = clean(r.recipient_name);
      if (r.itemized_or_non_itemized === 'Non-itemized' || LUMP_OUT.test(nm)) continue;
      const m = exp.get(c) || new Map(); exp.set(c, m);
      const e = m.get(nm) || { nm, amt: 0, n: 0, purpose: new Set() }; m.set(nm, e);
      e.amt += amt; e.n += k; e.purpose.add(clean(r.code) || clean(r.d));
    }
    for (const r of all('7qr9-q2c9', { $select: 'committee_id, report_number, report_from, report_through, metadata, url', $where: `committee_id in (${inl}) AND origin='C4' AND amended_by_report IS NULL`, $order: 'committee_id, report_number' }, `v2_c4_b${b}`)) {
      // reports without cover-sheet sums in the dataset stay in the sequence (they break the previous-totals chain and
      // date the campaign), but carry no figures
      let m = (JSON.parse(r.metadata || '{}').sums) || {};
      if (!m.receipts || !m.cash_summary) m = null;
      const c = String(r.committee_id), a = c4s.get(c) || []; c4s.set(c, a);
      a.push({ no: r.report_number, from: (r.report_from || '').slice(0, 10), to: (r.report_through || '').slice(0, 10), m });
    }
    console.log('batch', b + 1, 'of', Math.ceil(cids.length / BATCH));
  }

  // ---- link officeholders: name + office/district; one PDC filer id per roster person
  const link = new Map(), claims = new Map(), left = [];
  for (const p of roster) {
    const words = fold(p.name).split(' ').filter(w => !['JR', 'SR', 'II', 'III', 'IV'].includes(w)), first = words[0], last = words[words.length - 1];
    const seat = summ.filter(s => s.office === OFFICE[p.office] && (!/STATE (SENATOR|REPRESENTATIVE)/.test(s.office) || String(Number(s.legislative_district)) === String(p.district)));
    let hits = seat.filter(s => fold(s.filer_name).split(' ').includes(last));
    // the PDC's person_id is one person across filer ids (a filer id can change between campaigns)
    const pid = s => s.person_id || s.filer_id;
    let fids = [...new Set(hits.map(pid))];
    if (fids.length > 1) { const h = hits.filter(s => fold(s.filer_name).split(' ').includes(first)); if (h.length) { hits = h; fids = [...new Set(hits.map(pid))]; } }
    // still more than one person of that name for the seat: the one running for it in 2026/2028 is the officeholder
    if (fids.length > 1) { const cur = [...new Set(hits.filter(s => Number(s.election_year) >= 2026).map(pid))]; if (cur.length === 1) { hits = hits.filter(s => pid(s) === cur[0]); fids = cur; } }
    if (fids.length !== 1) { left.push(`${p.name} (${p.office} ${p.district || ''}: ${fids.length} PDC persons)`); continue; }
    for (const s of hits) { const k = s.id; (claims.get(k) || claims.set(k, []).get(k)).push(p); }
  }
  for (const [k, ps] of claims) if (ps.length === 1) link.set(k, ps[0]); else left.push(`${ps.map(p => p.name).join(' / ')}: same PDC campaign ${k}, left unlinked`);

  // ---- filer records + checks
  const filers = [], checks = [];
  for (const s of summ) {
    const p = link.get(s.id) || null, y = String(s.election_year), cid = s.committee_id ? String(s.committee_id) : null;
    const tag = `${y} campaign${cid ? ` (PDC committee ${cid})` : ''}`, committee = `${clean(s.filer_name)} (${tag}, PDC filer ${clean(s.filer_id)})`;
    // checks are tied to this one filer record (person + cycle + committee), not to every campaign of the same person
    const who = p ? p.id : clean(s.filer_name), chk = c => checks.push({ who, cycle: y, committee, ...c });
    const leg = /STATE (SENATOR|REPRESENTATIVE)/.test(s.office), judicial = /JUDGE|JUSTICE/.test(s.office);
    const c4 = (cid && c4s.get(cid) || []).sort((a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from) || a.no.localeCompare(b.no));
    if (cid) {
      const ct = ctot.get(cid) || { amt: 0, n: 0 };
      if (s.contributions_amount != null || ct.n) chk({ what: `${tag}: itemized contributions (C3 + in-kind) = PDC summary total contributions`, ours: money(ct.amt), official: money(cents(s.contributions_amount)) });
      if (s.expenditures_amount != null || etot.has(cid)) chk({ what: `${tag}: expenditure lines summed = PDC summary total expenditures`, ours: money(etot.get(cid) || 0), official: money(cents(s.expenditures_amount)) });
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
    const contributors = [...((cid && con.get(cid)) || new Map()).values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => [e.nm, money(e.amt), e.n, e.place, e.job]);
    const payees = [...((cid && exp.get(cid)) || new Map()).values()].sort((a, b) => b.amt - a.amt || a.nm.localeCompare(b.nm)).map(e => [e.nm, money(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]);
    const district = leg ? String(Number(s.legislative_district)) : judicial ? [clean(s.jurisdiction), s.position ? `Pos. ${clean(s.position)}` : ''].filter(Boolean).join(' ') : null;
    filers.push({ name: clean(s.filer_name), office: s.office, district, party: clean(s.party) || null,
      committee, id: p ? p.id : null, cycle: y,
      from: c4.length ? c4[0].from : null, to: lastC4 ? lastC4.to : null,
      raised: s.contributions_amount != null ? money(cents(s.contributions_amount)) : null,
      spent: s.expenditures_amount != null ? money(cents(s.expenditures_amount)) : null,
      cash: lastC4 && lastC4.m && lastC4.m.cash_summary.cash_on_hand ? money(cents(lastC4.m.cash_summary.cash_on_hand.amount)) : null,
      top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      src: { url: (s.url || {}).url || 'https://www.pdc.wa.gov/political-disclosure-reporting-data', label: `Washington PDC, ${clean(s.filer_name)} ${y} campaign` } });
  }
  if (left.length) console.log('roster not linked:', left.join('; '));
  console.log('linked filer records:', filers.filter(f => f.id).length, '(', new Set(filers.filter(f => f.id).map(f => f.id)).size, 'officeholders ); contributor rows:', filers.reduce((a, f) => a + f.contributors.length, 0), 'payee rows:', filers.reduce((a, f) => a + f.payees.length, 0));
  L.write(ST, { authority: 'Washington Public Disclosure Commission', cycle: `Election years ${YEARS[0]}–${YEARS[1]} (one record per campaign, PDC election year)`,
    sources: [{ label: 'PDC Campaign Finance Summary (data.wa.gov 3h9x-7bvm)', url: 'https://data.wa.gov/d/3h9x-7bvm' },
      { label: 'PDC Campaign Finance Reporting History (data.wa.gov 7qr9-q2c9)', url: 'https://data.wa.gov/d/7qr9-q2c9' },
      { label: 'PDC Contributions to Candidates and Political Committees (data.wa.gov kv7h-kjye)', url: 'https://data.wa.gov/d/kv7h-kjye' },
      { label: 'PDC Expenditures by Candidates and Political Committees (data.wa.gov tijg-9zyp)', url: 'https://data.wa.gov/d/tijg-9zyp' }],
    filers, checks,
    notes: ['raised = PDC summary total contributions; spent = PDC summary total expenditures; cash = cash on hand on the latest unamended C4.',
      'SMALL CONTRIBUTIONS, MISCELLANEOUS RECEIPTS and ANONYMOUS CONTRIBUTIONS are C3 lump lines: counted in raised, not listed as contributors.',
      'Expenses of $50 (later $200) or less and non-itemized expense lines are counted in spent, not listed as payees.'] });
}
main();
