'use strict';
// Vermont: Secretary of State, Elections Division campaign finance system (https://campaignfinance.vermont.gov), read
// through the public API its own public pages call (no login, no captcha):
//   PublicFilerDetails/GetCandidateDetails          every candidate registration with office and election cycle;
//   PublicFilerDetails/GetFinancialSummaryDetails   the registration's financial summary as of its latest filed report
//                                                   (beginning/ending balance, period and cycle-to-date contributions);
//   PublicFilerDetails/GetPublicFilerProfileFiling  the registration's filed reports (periods);
//   PublicTransactionDetails/GetContributionsDetails every itemized contribution, in-kind and loan on those reports.
// The agency's bulk Data Download stops at filing year 2025, so 2026 comes from the same public search.
// Period: the candidate's registration for the 2026 general election cycle (Vermont's two-year cycle), first report
// through the latest report filed.
// Checks: monetary contributions summed from the transactions = the agency's cycle-to-date monetary contributions;
// in-kind contributions summed = cycle-to-date in-kind contributions; latest report: beginning balance + monetary
// contributions − monetary expenditures = ending balance as stated.
// Matching: the agency publishes no district for a candidate, so a roster member is matched on office plus surname and
// first name among the 2026-cycle registrations for that office; anything not unique is left out.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'VT';
const API = 'https://api.campaignfinance.vermont.gov/api/';
const SITE = 'https://campaignfinance.vermont.gov';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const OFFICE = { upper: 'State Senator', lower: 'State Representative', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'Auditor of Accounts': 'Auditor of Accounts' };
// itemized names that are the report's lump of small, unnamed contributions rather than a contributor
const NOT_A_DONOR = /^Under Threshold/i;

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;

// one public API POST, cached in RAW/VT/
function post(ep, body, name) {
  const f = path.join(L.RAW, ST, name);
  if (!fs.existsSync(f)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl', ['-s', '-f', '--max-time', '300', '-X', 'POST', '-H', 'Content-Type: application/json', '-d', JSON.stringify(body), '-o', f, API + ep]);
  }
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!j.succeeded) throw new Error(`${ep} ${JSON.stringify(body)}: ${JSON.stringify(j).slice(0, 300)}`);
  return j.data;
}
function pages(ep, body, base) {
  const out = []; let page = 1, total;
  do {
    const d = post(ep, { ...body, pageNumber: page, pageSize: 2000 }, `${base}_${page}.json`);
    out.push(...d.items); total = d.totalItems; page++;
  } while (out.length < total);
  return out;
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const regs = pages('PublicFilerDetails/GetCandidateDetails', {}, 'candidates').filter(c => /^2026 Nov 03 - General Election/.test(c.electionCycle));

  const filers = [], checks = [], left = [];
  for (const p of roster) {
    const words = fold(p.name.replace(/,.*$/, '').replace(/"[^"]*"/g, '').replace(/\b[A-Z]\.\s*/g, '')).split(' '), last = words[words.length - 1], first = words[0];
    const inOffice = regs.filter(c => c.office === OFFICE[p.office] && fold(c.lastName).split(' ').includes(last));
    const hits = inOffice.filter(c => fold(c.firstName).split(' ')[0] === first);
    if (hits.length !== 1) { left.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length} 2026 registrations, ${inOffice.length} by surname)`); continue; }
    const c = hits[0], g = c.registrationGuid;

    const sum = post('PublicFilerDetails/GetFinancialSummaryDetails', { filerRegistrationGuid: g, filingStatusCode: 'Filed' }, `summary_${g}.json`);
    const reps = pages('PublicFilerDetails/GetPublicFilerProfileFiling', { filerRegistrationGuid: g }, `filings_${g}`).filter(r => r.reportType === 'Campaign Finance Disclosure Report');
    if (!reps.length || !sum.filerReportGuid) { left.push(`${p.name} (no disclosure report filed for the 2026 cycle)`); continue; }
    const latest = reps.find(r => r.filerReportGuid === sum.filerReportGuid);
    const tx = pages('PublicTransactionDetails/GetContributionsDetails', { transactionTypeCode: 'TCON', filerRegistrationGuid: g }, `contribs_${g}`);

    let mon = 0, inkind = 0; const donors = new Map();
    for (const t of tx) {
      const a = cents(t.transactionAmount), sub = t.transactionSubTypeCode;
      if (/^(ITNMY|NITNM|INKIND)$/.test(sub)) inkind += a; else mon += a;
      if (sub === 'TLOAN' || NOT_A_DONOR.test(t.sourceName || '')) continue;
      const k = fold(t.sourceName); const e = donors.get(k) || { name: t.sourceName, c: 0 }; e.c += a; donors.set(k, e);
    }
    checks.push({ who: p.id, what: `${c.filerName} 2026 cycle: monetary contributions and loans summed from itemized transactions = stated cycle-to-date monetary contributions`, ours: money(mon), official: money(cents(sum.monetaryContributionCumulative)) });
    checks.push({ who: p.id, what: `${c.filerName} 2026 cycle: in-kind contributions summed = stated cycle-to-date in-kind contributions`, ours: money(inkind), official: money(cents(sum.inKindContributionCumulative)) });
    checks.push({ who: p.id, what: `${c.filerName}: total raised on the candidate list = cycle-to-date monetary + in-kind contributions`, ours: money(cents(sum.monetaryContributionCumulative) + cents(sum.inKindContributionCumulative)), official: money(cents(c.totalRaised)) });
    checks.push({ who: p.id, what: `${c.filerName}: total spent on the candidate list = cycle-to-date monetary + in-kind expenditures`, ours: money(cents(sum.monetaryExpenditureCumulative) + cents(sum.inKindExpenditureCumulative)), official: money(cents(c.totalSpent)) });
    checks.push({ who: p.id, what: `${c.filerName} latest report${latest ? ' ' + latest.reportName : ''}: beginning balance + monetary contributions − monetary expenditures = stated ending balance`, ours: money(cents(sum.startBalance) + cents(sum.monetaryContribution) - cents(sum.monetaryExpenditure)), official: money(cents(sum.endBalance)) });

    filers.push({ name: c.filerName, office: p.office, district: p.district || null, party: p.party, committee: `${c.filerName} (candidate, ${c.electionCycle.trim()})`, id: p.id,
      from: reps.map(r => r.startDate.slice(0, 10)).sort()[0], to: (latest || reps[0]).endDate.slice(0, 10),
      raised: money(cents(c.totalRaised)), spent: money(cents(c.totalSpent)), cash: money(cents(sum.endBalance)),
      top: [...donors.values()].sort((a, b) => b.c - a.c).slice(0, 10).map(e => [e.name, money(e.c)]),
      src: { url: `${SITE}/public/cf/candidateprofile?guid=${g}`, label: `Vermont Secretary of State campaign finance, ${c.filerName} (${c.office}, 2026 cycle)` } });
  }
  if (left.length) console.log('left out:', left.join('; '));
  L.write(ST, { authority: 'Vermont Secretary of State, Elections Division', cycle: '2026 general election cycle (2025–26)',
    sources: [{ label: 'Vermont campaign finance system: candidates, filed reports, contributions (public search)', url: SITE }],
    filers, checks });
}
main();
