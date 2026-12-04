'use strict';
// District of Columbia — Office of Campaign Finance (OCF). Two official filing systems:
//  * Fair Elections Program (publicly financed candidates), fairelections.ocf.dc.gov: public JSON API behind the site's
//    "Filer Reports" pages — list of filed reports, each report's summary (beginning/closing cash, total receipts and
//    expenditures, per-schedule totals and counts) and each schedule's itemized receipts.
//  * Traditional e-filing (efiling.ocf.dc.gov): "Financial Reports Search" (report list + the filed report as PDF, whose
//    summary pages state each period's receipts, expenditures and cash) and "Download Data" (itemized contributions CSV).
// Cycle: committees registered for the 2025 and 2026 elections (Ward 8 special 2025, at-large special 2026, primary and
// general 2026). raised/spent = sum of the stated per-report totals; cash = the latest report's stated closing cash.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'DC';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/DC.json';
const FEP = 'https://fairelections.ocf.dc.gov/app/api';
const FEP_SITE = 'https://fairelections.ocf.dc.gov';
const OCF = 'https://efiling.ocf.dc.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST);
const CYCLE_ELECTIONS = new Set([8, 9, 10, 11]); // FEP election ids: Primary 2026, General 2026, Ward 8 Special 2025, At-Large Special 2026

const cents = v => Math.round(Number(v) * 100);
const usd = c => c / 100;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
fs.mkdirSync(DIR, { recursive: true });

// cached request: the file is the cache; delete it to refresh
function cached(name, fetch) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const b = fetch(); fs.writeFileSync(f, b); return b;
}
const curl = (args, cj) => execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, ...(cj ? ['-c', cj, '-b', cj] : []), ...args], { maxBuffer: 1 << 30, windowsHide: true });
const bodyFile = path.join(DIR, '_body.json');
const fepGet = (p, name) => JSON.parse(cached(name, () => curl([FEP + p])).toString());
const fepPost = (p, body, name) => JSON.parse(cached(name, () => { fs.writeFileSync(bodyFile, JSON.stringify(body)); return curl(['-H', 'Content-Type: application/json', '--data-binary', '@' + bodyFile, FEP + p]); }).toString());

// roster office → office code used in both systems' committee ids (FEP{code}…, PCC{code}…)
const officeCode = p => p.office === 'Mayor' ? 'MYR' : p.office === 'Attorney General' ? 'ATG' : p.district === 'Chairman' ? 'CCC' : p.district === 'At-Large' ? 'CCL' : (/^Ward (\d)$/.exec(p.district || '') || [])[1] ? 'CC' + /^Ward (\d)$/.exec(p.district)[1] : null;
// same surname, and first names equal or one a short form of the other (Matt / Matthew)
const nameMatch = (p, first, last) => { const n = norm(p.name).split(' '), f = norm(first).split(' ')[0]; return norm(last).split(' ').includes(n[n.length - 1]) && !!f && (f.startsWith(n[0]) || n[0].startsWith(f)); };

// ---------------------------------------------------------------- Fair Elections Program --------------------------
function fepFilers(roster, filers, checks, notes) {
  const reports = fepPost('/Filing/SubmittedReports', { searchText: '', pageNum: 1, recordsPerPage: 10000, desc: true, sortField: '' }, 'fep/reports.json').confirmedReports;
  const committees = new Map();
  for (const r of reports) if (CYCLE_ELECTIONS.has(r.electionId)) (committees.get(r.registrationId) || committees.set(r.registrationId, []).get(r.registrationId)).push(r);
  const regs = [...committees.keys()].map(id => {
    // the registration record also carries bank details; keep only the candidate and election fields in the cache
    const c = JSON.parse(cached(`fep/registration-${id}.json`, () => {
      const j = JSON.parse(curl([FEP + '/Public/GetRegistrationDisclosureById/' + id]).toString());
      const k = (j.registration.candidate || [])[0] || {}, e = (k.electionOffice || {}).election || {};
      return JSON.stringify({ firstName: k.firstName, lastName: k.lastName, election: { id: e.electionId, displayName: e.displayName, electionDate: e.electionDate } });
    }).toString());
    const reps = committees.get(id);
    return { id, committeeId: reps[0].committeeId, committee: reps[0].committeeName.trim(), first: c.firstName, last: c.lastName, election: c.election, reps };
  });
  const done = new Set();
  for (const p of roster) {
    const code = officeCode(p);
    const mine = regs.filter(g => code && g.committeeId.startsWith('FEP' + code) && nameMatch(p, g.first, g.last));
    if (!mine.length) continue;
    // a candidate with committees for more than one 2025–26 election: the committee for the latest election
    mine.sort((a, b) => String(b.election.electionDate).localeCompare(String(a.election.electionDate)));
    if (mine.length > 1) notes.push(`${p.name}: ${mine.length} Fair Elections committees this cycle (${mine.map(g => `${g.committee} — ${g.election.displayName}`).join('; ')}); used ${mine[0].committee}`);
    const g = mine[0]; done.add(p.id);
    const latest = g.reps.filter(r => r.isLatestReport);
    const sums = latest.map(r => ({ r, s: fepGet('/Filing/GetReportSummary/' + r.filerReportId, `fep/summary-${r.filerReportId}.json`) }))
      .map(({ r, s }) => ({ id: r.filerReportId, name: r.reportName.replace(/\s+/g, ' ').trim(), d: s.reportSummaryData, rec: s.receiptsSummary, exp: s.expendituresSummary }))
      .sort((a, b) => a.d.coveragePeriodStartDate.localeCompare(b.d.coveragePeriodStartDate) || a.d.coveragePeriodEndDate.localeCompare(b.d.coveragePeriodEndDate));
    const tot = new Map(), kinds = { individual: 0, committee: 0, other: 0 };
    for (const x of sums) {
      const end = x.d.coveragePeriodEndDate.slice(0, 10);
      checks.push({ who: p.id, what: `${x.name} (${end}): beginning cash + receipts − expenditures = closing cash`, ours: usd(cents(x.d.beginCashOnHand) + cents(x.d.totalReceipts) - cents(x.d.totalExpenditures)), official: usd(cents(x.d.closeCashOnHand)) });
      // itemized receipts per schedule: individuals in DC (A), outside DC (A1), candidate/family (A2), Fair Elections committees (A4)
      for (const [sch, kind] of [['A', 'individual'], ['A1', 'individual'], ['A2', 'other'], ['A4', 'committee']]) {
        const stated = x.rec['schedule' + sch];
        const rows = [];
        for (let pg = 1; ; pg++) {
          const j = fepPost('/Public/GetFilerReportContributions', { filerReportId: x.id, scheduleCode: sch, sortByField: '', sortOrderDesc: true, recordsPerPage: 1000, pageNum: pg, searchText: '' }, `fep/contrib-${x.id}-${sch}-${pg}.json`);
          const g = j.gridData || []; rows.push(...g); if (rows.length >= j.totalCount || !g.length) break;
        }
        checks.push({ who: p.id, what: `${x.name} (${end}): Schedule ${sch} itemized rows sum = stated schedule total`, ours: usd(rows.reduce((s, y) => s + cents(y.amount), 0)), official: usd(cents(stated.amount)) });
        checks.push({ who: p.id, what: `${x.name} (${end}): Schedule ${sch} itemized row count = stated count`, ours: rows.length, official: stated.count });
        for (const y of rows) { const n = String(y.contributorOrganizationCommittee || '').replace(/\s+/g, ' ').trim(); const a = cents(y.amount); kinds[kind] += a; tot.set(n, (tot.get(n) || 0) + a); }
      }
    }
    for (let i = 1; i < sums.length; i++) checks.push({ who: p.id, what: `${sums[i].name}: beginning cash = prior report's closing cash`, ours: usd(cents(sums[i].d.beginCashOnHand)), official: usd(cents(sums[i - 1].d.closeCashOnHand)) });
    const last = sums[sums.length - 1];
    filers.push({
      name: [g.first, g.last].join(' ').replace(/\s+/g, ' ').trim(), office: p.office, district: p.district, party: p.party, committee: g.committee, id: p.id,
      from: sums[0].d.coveragePeriodStartDate.slice(0, 10), to: last.d.coveragePeriodEndDate.slice(0, 10),
      raised: usd(sums.reduce((s, x) => s + cents(x.d.totalReceipts), 0)), spent: usd(sums.reduce((s, x) => s + cents(x.d.totalExpenditures), 0)), cash: usd(cents(last.d.closeCashOnHand)),
      top: [...tot].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([n, a]) => [n, usd(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, usd(v)])),
      src: { url: `${FEP_SITE}/public/PublicReportSummary/${last.id}`, label: `OCF Fair Elections — ${g.committee}, ${last.name}` },
    });
  }
  return done;
}

// ---------------------------------------------------------------- traditional e-filing -----------------------------
function ocfReports(year) {
  return JSON.parse(cached(`ocf/reports-${year}.json`, () => {
    const cj = path.join(DIR, '_ocf-cookies.txt'); if (fs.existsSync(cj)) fs.unlinkSync(cj);
    curl([OCF + '/FinancialReports'], cj);
    curl(['-H', 'X-Requested-With: XMLHttpRequest', '--data', `ReportName=&FilerTypeId=2&FilingYear=${year}&FilerTypeReportId=&NameOfCommittee=&FirstName=&LastName=`, OCF + '/FinancialReports/SubmitSearch'], cj);
    const cols = ['NameOfCommittee', 'CandidateName', 'CandidateKey', 'CommitteeKey', 'ReportName', 'ReportStatus', 'Section', 'FilingYear', 'SubmittedDate'];
    const q = 'draw=1' + cols.map((c, i) => `&columns%5B${i}%5D%5Bdata%5D=${c}&columns%5B${i}%5D%5Bname%5D=&columns%5B${i}%5D%5Bsearchable%5D=true&columns%5B${i}%5D%5Borderable%5D=true&columns%5B${i}%5D%5Bsearch%5D%5Bvalue%5D=&columns%5B${i}%5D%5Bsearch%5D%5Bregex%5D=false`).join('') + '&order%5B0%5D%5Bcolumn%5D=0&order%5B0%5D%5Bdir%5D=asc&length=100&search%5Bvalue%5D=&search%5Bregex%5D=false';
    const out = [];
    for (let s = 0; ; s += 100) { const j = JSON.parse(curl(['-H', 'X-Requested-With: XMLHttpRequest', '--data', q + '&start=' + s, OCF + '/FinancialReports/Search'], cj).toString()); out.push(...j.data); if (s + 100 >= j.recordsTotal) break; }
    return JSON.stringify(out);
  }).toString());
}
const reportUrl = r => `${OCF}/FinancialReports/EntireReport/${r.ScheduleMasterId}/${encodeURIComponent(`${r.CommitteeKey}_${r.FilingYear} ${r.ReportName}_${r.ReportStatus}`)}`;
const money = s => { const t = String(s).trim(); const neg = /^\(.*\)$|^-/.test(t); return (neg ? -1 : 1) * Math.round(Number(t.replace(/[()$,\s-]/g, '')) * 100); };
function parseOcfPdf(file) {
  const t = L.pdf(file, 1, 8);
  const per = /FROM:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+TO:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
  if (per) for (const i of [1, 2, 4, 5]) per[i] = per[i].padStart(2, '0');
  const line = {}; // detailed summary page: "$ this-period $ cumulative <line code>"
  for (const m of t.matchAll(/\$\s*(\(?-?[\d,]+\.\d\d\)?)\s+\$\s*(\(?-?[\d,]+\.\d\d\)?)\s+(\d+(?:\([a-h]\))?)\s*$/gm)) line[m[3]] = [money(m[1]), money(m[2])];
  const cs = t.slice(t.indexOf('III. CASH SUMMARY'), t.indexOf('III. CASH SUMMARY') + 3000).split(/OCF FORM 16|SCHEDULE /)[0];
  const cash = [...cs.matchAll(/(\(?-?[\d,]+\.\d\d\)?)/g)].map(m => money(m[1]));
  if (!per || !line['16'] || !line['22'] || cash.length !== 5) throw new Error('unparsed OCF report ' + file);
  return { from: `${per[3]}-${per[1]}-${per[2]}`, to: `${per[6]}-${per[4]}-${per[5]}`, receipts: line['16'][0], expenditures: line['22'][0], begin: cash[0], recCash: cash[1], subtotal: cash[2], expCash: cash[3], close: cash[4] };
}
function ocfContributions() {
  const f = path.join(DIR, 'ocf/contributions-pcc-2025-2026.csv');
  cached('ocf/contributions-pcc-2025-2026.csv', () => {
    const cj = path.join(DIR, '_ocf-cookies.txt'); if (fs.existsSync(cj)) fs.unlinkSync(cj);
    curl([OCF + '/DataDownload'], cj);
    curl(['-H', 'X-Requested-With: XMLHttpRequest', '--data', 'FilerTypeId=2&SearchType=Contributions&FromDate=01%2F01%2F2025&ToDate=12%2F31%2F2026', OCF + '/DataDownload/SubmitSearch'], cj);
    return curl([OCF + '/DataDownload/Export?exportType=CSV'], cj);
  });
  const rows = L.csv(fs.readFileSync(f).toString('utf16le').replace(/^\uFEFF/, ''));
  const hi = rows.findIndex(r => r[0] === 'Committee Name');
  const h = rows[hi];
  return rows.slice(hi + 1).filter(r => r.length >= h.length).map(r => Object.fromEntries(h.map((k, i) => [k, (r[i] || '').trim()])));
}

function ocfFilers(roster, done, filers, checks, notes) {
  const reps = [...ocfReports(2025), ...ocfReports(2026)];
  const contrib = ocfContributions();
  for (const p of roster) {
    if (done.has(p.id)) continue;
    const code = officeCode(p); if (!code) continue;
    // 2025–26 committees: OCF committee keys carry the election year (…25…/…26…) after the office code
    const mine = [...new Set(reps.filter(r => r.CommitteeKey.startsWith('PCC' + code) && /^(25|26)/.test(r.CommitteeKey.slice(3 + code.length)) && nameMatch(p, r.CandidateName.split(' ')[0], r.CandidateName)).map(r => r.CommitteeKey))];
    if (!mine.length) continue;
    if (mine.length > 1) { notes.push(`${p.name}: ${mine.length} OCF committees (${mine.join(', ')}) — left out`); continue; }
    const key = mine[0];
    // latest version of each report
    const byName = new Map();
    for (const r of reps.filter(r => r.CommitteeKey === key)) { const k = r.FilingYear + '|' + r.ReportName.trim(); const o = byName.get(k); if (!o || r.SubmittedDate > o.SubmittedDate) byName.set(k, r); }
    const list = [...byName.values()].map(r => {
      const file = path.join(DIR, `ocf/report-${r.ScheduleMasterId}.pdf`);
      cached(`ocf/report-${r.ScheduleMasterId}.pdf`, () => curl([reportUrl(r)]));
      return { r, ...parseOcfPdf(file) };
    }).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    for (const x of list) {
      const nm = `${x.r.ReportName.trim()} (${x.to})`;
      checks.push({ who: p.id, what: `${nm}: beginning cash + receipts − expenditures = closing cash (cash summary)`, ours: usd(x.begin + x.recCash - x.expCash), official: usd(x.close) });
      checks.push({ who: p.id, what: `${nm}: cash-summary receipts = detailed summary line 16`, ours: usd(x.recCash), official: usd(x.receipts) });
      checks.push({ who: p.id, what: `${nm}: cash-summary expenditures = detailed summary line 22`, ours: usd(x.expCash), official: usd(x.expenditures) });
    }
    for (let i = 1; i < list.length; i++) checks.push({ who: p.id, what: `${list[i].r.ReportName.trim()} (${list[i].to}): beginning cash = prior report's closing cash`, ours: usd(list[i].begin), official: usd(list[i - 1].close) });
    const first = list[0], last = list[list.length - 1], r0 = first.r;
    const committee = r0.NameOfCommittee.trim();
    const tot = new Map();
    for (const c of contrib) {
      if (c['Committee Name'] !== committee) continue;
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(c['Receipt Date']); if (!m) continue;
      const d = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; if (d < first.from || d > last.to) continue;
      const n = (c['Contributor Organization Name'] || [c['Contributor First Name'], c['Contributor Middle Name'], c['Contributor Last Name']].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim();
      tot.set(n, (tot.get(n) || 0) + money(c['Amount']));
    }
    filers.push({
      name: r0.CandidateName.replace(/\s+/g, ' ').trim(), office: p.office, district: p.district, party: p.party, committee, id: p.id,
      from: first.from, to: last.to,
      raised: usd(list.reduce((s, x) => s + x.receipts, 0)), spent: usd(list.reduce((s, x) => s + x.expenditures, 0)), cash: usd(last.close),
      top: [...tot].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([n, a]) => [n, usd(a)]),
      src: { url: reportUrl(last.r), label: `OCF — ${committee}, ${last.r.ReportName.trim()} (${last.r.ReportStatus.trim()})` },
    });
    done.add(p.id);
  }
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [], notes = [];
  const done = fepFilers(roster, filers, checks, notes);
  ocfFilers(roster, done, filers, checks, notes);
  for (const p of roster) if (!done.has(p.id)) notes.push(`${p.name} (${p.office} ${p.district || ''}): no 2025–26 committee for this office in either OCF system`);
  if (notes.length) console.log('notes:\n  ' + notes.join('\n  '));
  L.write(ST, {
    authority: 'District of Columbia Office of Campaign Finance',
    cycle: '2025–26',
    sources: [
      { label: 'OCF Fair Elections Program — Filer Reports', url: FEP_SITE + '/public/FinancialReport' },
      { label: 'OCF e-filing — Financial Reports Search', url: OCF + '/FinancialReports' },
      { label: 'OCF e-filing — Download Data (Principal Campaign Committee contributions)', url: OCF + '/DataDownload' },
    ],
    filers, checks,
  });
}
main();
