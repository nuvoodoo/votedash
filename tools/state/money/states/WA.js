'use strict';
// Washington: Public Disclosure Commission (PDC) open data on data.wa.gov (Socrata, no login):
//   3h9x-7bvm Campaign Finance Summary — per candidate campaign (election year): total contributions, carry-forward,
//             expenditures, as the PDC states them;
//   7qr9-q2c9 Campaign Finance Reporting History — every C4 report with its cover-sheet sums (receipts, expenses,
//             cash on hand) and amendment links;
//   kv7h-kjye Contributions to Candidates and Political Committees — every itemized contribution (C3 cash, in-kind).
// Period: the officeholder's campaign for the 2026 election; officeholders not on the 2026 ballot (senators elected in
// 2024, statewide officers) use their campaign for the 2028 election, which is the one raising money in 2025–26.
// Checks: the contributions dataset summed for the campaign = the summary's total contributions; each C4 report's
// previous receipts / expenditures = the prior C4's campaign totals; each C4's cash on hand = its campaign receipts −
// campaign expenses.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'WA';
const API = 'https://data.wa.gov/resource/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const OFFICE = { upper: 'STATE SENATOR', lower: 'STATE REPRESENTATIVE', 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LIEUTENANT GOVERNOR', 'Attorney General': 'ATTORNEY GENERAL', 'Secretary of State': 'SECRETARY OF STATE', 'State Treasurer': 'STATE TREASURER', 'State Auditor': 'STATE AUDITOR', 'Commissioner of Public Lands': 'COMMISSIONER OF PUBLIC LANDS', 'Superintendent of Public Instruction': 'SUPERINTENDENT OF PUBLIC INSTRUCTION', 'Insurance Commissioner': 'INSURANCE COMMISSIONER' };

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(L.num(v || 0) * 100);
const money = c => c / 100;
const sq = s => String(s).replace(/'/g, "''");
let n = 0;
function query(ds, params, name) {
  const u = API + ds + '.json?' + new URLSearchParams({ $limit: '50000', ...params }).toString();
  return JSON.parse(L.text(L.get(ST, u, name || `${ds}_${++n}.json`)));
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const offices = [...new Set(Object.values(OFFICE))].map(o => `'${o}'`).join(',');
  const summ = query('3h9x-7bvm', { $where: `filer_type='CA' AND election_year in ('2026','2028') AND office in (${offices})` }, '3h9x-7bvm_candidates_2026_2028.json');

  const filers = [], checks = [], left = [];
  for (const p of roster) {
    const words = fold(p.name).split(' '), last = words[words.length - 1];
    const cands = summ.filter(s => s.office === OFFICE[p.office] && (!/STATE (SENATOR|REPRESENTATIVE)/.test(s.office) || String(Number(s.legislative_district)) === String(p.district))
      && fold(s.filer_name).split(' ').includes(last));
    const year = ['2026', '2028'].find(y => cands.some(s => s.election_year === y));
    const hits = cands.filter(s => s.election_year === year);
    if (hits.length !== 1) { left.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length} campaigns)`); continue; }
    const s = hits[0];
    // a filer can have more than one committee in the same election year (e.g. a second campaign for another seat):
    // everything is keyed by the summary row's committee_id
    const fid = s.filer_id, cid = s.committee_id, key = 'cmte_' + cid;

    const c4 = query('7qr9-q2c9', { $where: `committee_id='${sq(cid)}' AND origin='C4' AND amended_by_report IS NULL`, $order: 'report_through' }, `c4_${key}.json`)
      .map(r => ({ no: r.report_number, from: r.report_from.slice(0, 10), to: r.report_through.slice(0, 10), m: JSON.parse(r.metadata || '{}').sums || {}, url: (r.url || {}).url }))
      .filter(r => r.m.receipts && r.m.cash_summary);
    const tot = query('kv7h-kjye', { $select: 'sum(amount) as total, count(*) as n', $where: `committee_id='${sq(cid)}'` }, `contrib_total_${key}.json`)[0] || {};
    // SMALL CONTRIBUTIONS and MISCELLANEOUS RECEIPTS are the C3's unitemized lump lines, not contributors
    const top = query('kv7h-kjye', { $select: 'contributor_name, sum(amount) as total', $where: `committee_id='${sq(cid)}' AND contributor_name not in ('SMALL CONTRIBUTIONS','MISCELLANEOUS RECEIPTS')`, $group: 'contributor_name', $order: 'total DESC', $limit: '10' }, `contrib_top2_${key}.json`);

    checks.push({ who: p.id, what: `${year} campaign: itemized contributions (C3 + in-kind) = PDC summary total contributions`, ours: money(cents(tot.total)), official: money(cents(s.contributions_amount)) });
    for (let i = 0; i < c4.length; i++) {
      const r = c4[i], g = (sec, k) => cents(((r.m[sec] || {})[k] || {}).amount);
      checks.push({ who: p.id, what: `C4 ${r.no} (${r.from}–${r.to}) cash on hand = campaign receipts − campaign expenses`, ours: money(g('receipts', 'campaign_receipts') - g('expenditures', 'campaign_expenses')), official: money(g('cash_summary', 'cash_on_hand')) });
      if (i) {
        const q = c4[i - 1], h = (sec, k) => cents(((q.m[sec] || {})[k] || {}).amount);
        checks.push({ who: p.id, what: `C4 ${r.no} previous receipts = C4 ${q.no} campaign receipts`, ours: money(h('receipts', 'campaign_receipts')), official: money(g('receipts', 'previous_receipts')) });
        checks.push({ who: p.id, what: `C4 ${r.no} previous expenditures = C4 ${q.no} campaign expenses`, ours: money(h('expenditures', 'campaign_expenses')), official: money(g('expenditures', 'previous_expenditures')) });
      }
    }
    const lastC4 = c4[c4.length - 1];
    filers.push({ name: s.filer_name, office: p.office, district: p.district || null, party: p.party, committee: `${s.filer_name} (${year} campaign, PDC filer ${fid.replace(/\s+/g, ' ')})`, id: p.id,
      from: c4.length ? c4[0].from : null, to: c4.length ? lastC4.to : null,
      raised: money(cents(s.contributions_amount)), spent: money(cents(s.expenditures_amount)),
      cash: lastC4 ? money(cents(lastC4.m.cash_summary.cash_on_hand.amount)) : null,
      top: top.map(t => [t.contributor_name, money(cents(t.total))]),
      src: { url: (s.url || {}).url || 'https://www.pdc.wa.gov/political-disclosure-reporting-data', label: `Washington PDC, ${s.filer_name} ${year} campaign` } });
  }
  if (left.length) console.log('left out:', left.join('; '));
  L.write(ST, { authority: 'Washington Public Disclosure Commission', cycle: '2026 election (2028 for officeholders not on the 2026 ballot)',
    sources: [{ label: 'PDC Campaign Finance Summary (data.wa.gov 3h9x-7bvm)', url: 'https://data.wa.gov/d/3h9x-7bvm' },
      { label: 'PDC Campaign Finance Reporting History (data.wa.gov 7qr9-q2c9)', url: 'https://data.wa.gov/d/7qr9-q2c9' },
      { label: 'PDC Contributions to Candidates and Political Committees (data.wa.gov kv7h-kjye)', url: 'https://data.wa.gov/d/kv7h-kjye' }],
    filers, checks });
}
main();
