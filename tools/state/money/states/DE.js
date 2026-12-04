'use strict';
// Delaware — Department of Elections, Campaign Finance Reporting System (CFRS), cfrs.elections.delaware.gov.
//  * "View Contributions" search + CSV export: every itemized receipt with the receiving committee's CF_ID and the
//    filing period (report) it was reported on.
//  * "View Filed Reports": each committee's filed reports; the filed report PDF's "Statement of Account Balance" states
//    the period's beginning balance, Schedule A receipts, in-kind, loans, subtotal receipts, expenditures and ending balance.
// Period: Jan 1, 2025 through the latest filed report (Delaware defines no single cycle; reports run per calendar year
// and per election). raised/spent = sum of the stated per-report receipt / expenditure subtotals; cash = latest ending balance.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'DE';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/DE.json';
const SITE = 'https://cfrs.elections.delaware.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST);
const FROM = '2025-01-01';
const cj = path.join(os.tmpdir(), 'votedash-de-cookies.txt');

const cents = v => Math.round(L.num(String(v).replace(/[$]/g, '')) * 100);
const usd = c => c / 100;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(d).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const tokens = s => String(s).trim().split(/\s+/).sort().join(' ');
fs.mkdirSync(DIR, { recursive: true });

const curl = args => execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-c', cj, '-b', cj, ...args], { maxBuffer: 1 << 30, windowsHide: true });
const post = (page, body) => curl(['-e', `${SITE}/Public/${page}?theme=vista`, '-H', `Origin: ${SITE}`, '--data', body, `${SITE}/Public/${page}?theme=vista`]);
function cached(name, fetch) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, fetch()); return f;
}

// ---- itemized contributions (all committees), contribution dates 01/01/2024 – today
function contributions() {
  const f = cached('contributions-2024-2026.csv', () => {
    if (fs.existsSync(cj)) fs.unlinkSync(cj);
    curl([`${SITE}/Public/ViewReceipts?theme=vista`]);
    post('ViewReceipts', 'hdnTP=&txtContributorName=&txtFirstName=&txtStreet=&txtTown=&MemberId=&FilingYear=&FilingPeriodName=&ContributorType=&ContributionType=&ddlState=&txtZipCode=&txtZipExt=&dtStartDate=01%2F01%2F2024&dtEndDate=12%2F03%2F2026&txtAmountRangeFrom=&txtAmountRangeTo=&ddlOffice=&ddlCounty=&ddlOfficeSought=&ddljurisdiction=&txtReceivingRegistrant=&ddlEmployerOccupation=&hdnFixedAssets=&hdnddlOffice=&hdnddlCounty=&hdnddlOfficeSought=&hdnddljurisdiction=&btnSearch=Search');
    return curl([`${SITE}/Public/ExportCSVNew?page=1&orderBy=~&filter=~`]);
  });
  // the export is never quoted (commas inside values are written as double spaces), and stray " characters occur in
  // names, so rows are split on commas; every row has the header's 17 fields
  const lines = L.text(f).split(/\r?\n/).filter(Boolean).map(l => l.split(','));
  const h = lines[0].map(s => s.trim()); if (h[h.length - 1] === '') h.pop(); // header ends with a comma, rows do not
  const ix = k => { const i = h.indexOf(k); if (i < 0) throw new Error('no column ' + k); return i; };
  const bad = lines.slice(1).filter(x => x.length !== h.length); if (bad.length) throw new Error(bad.length + ' contribution rows with an unexpected field count');
  const C = { date: ix('Contribution Date'), name: ix('Contributor Name'), ctype: ix('Contributor Type'), type: ix('Contribution Type'), amt: ix('Contribution Amount'), id: ix('CF_ID'), com: ix('Receiving Committee'), per: ix('Filing Period'), office: ix('Office') };
  return lines.slice(1).map(x => ({ date: iso(x[C.date]), name: x[C.name].replace(/\s+/g, ' ').trim(), ctype: x[C.ctype].replace(/\s+/g, ' ').trim(), type: x[C.type].trim(), a: cents(x[C.amt]), id: x[C.id], com: x[C.com].replace(/\s+/g, ' ').trim(), per: tokens(x[C.per]), office: x[C.office].trim() }));
}

// ---- a committee's filed reports (grid pages of "View Filed Reports")
function filedReports(cfid) {
  const p1 = path.join(DIR, 'reports', cfid + '-1.html');
  const pages = [];
  const read = n => { const f = path.join(DIR, 'reports', `${cfid}-${n}.html`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
  const total = h => +(/total:(\d+)/.exec(h) || [])[1];
  let h = read(1), need = !h || Array.from({ length: Math.ceil(total(h) / 15) }, (_, i) => i + 1).some(n => !read(n));
  if (need) {
    fs.mkdirSync(path.dirname(p1), { recursive: true });
    if (fs.existsSync(cj)) fs.unlinkSync(cj);
    curl([`${SITE}/Public/ViewFiledReports?theme=vista`]);
    h = post('ViewFiledReports', `hdnIsAdmin=&hdnViewCurrent=&hdnFilingPeriodName=&hdnTP=&txtCommitteeID=${cfid}&MemberId=0&txtCommitteeName=&hdnCommitteeName=&hdnReportName=&FilingPeriodName=&ReportName=&dtStartDate=&dtEndDate=&dtCloseStartDate=&dtCloseEndDate=&ddlElectiontype=&ddljurisdiction=&CommitteeType=&ddlOffice=&ddlCounty=&ddlOfficeSought=&hdnddlOffice=&hdnddlCounty=&hdnddlOfficeSought=&hdnddljurisdiction=&btnSearch=Search`).toString();
    fs.writeFileSync(p1, h);
    for (let n = 2; n <= Math.ceil(total(h) / 15); n++) fs.writeFileSync(path.join(DIR, 'reports', `${cfid}-${n}.html`), curl([`${SITE}/Public/_ViewFiledReports?Grid-page=${n}&theme=vista`]));
  }
  for (let n = 1; n <= Math.ceil(total(read(1)) / 15); n++) pages.push(read(n));
  const out = [];
  for (const pg of pages) {
    const body = pg.slice(pg.indexOf('<tbody>'), pg.indexOf('</tbody>'));
    for (const tr of body.split('</tr>')) {
      const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
      if (td.length < 9) continue;
      const dl = /downloadReport\(&#39;([^&]+)&#39;,&#39;(\d+)&#39;,&#39;(\d+)&#39;\)/.exec(td[1]);
      const clean = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
      out.push({ period: clean(td[0]), method: clean(td[1]), cfid: clean(td[2]), committee: clean(td[3]), filed: iso(clean(td[5])), year: clean(td[6]), office: clean(td[7]), file: dl && dl[1], member: dl && dl[2], cal: dl && dl[3] });
    }
  }
  if (out.length !== total(read(1))) throw new Error(`${cfid}: grid rows ${out.length} vs total ${total(read(1))}`);
  return out;
}

const reportUrl = r => `${SITE}/Public/FiledReports?FileName=${r.file}&CommitteeID=${r.member}&FilingCalendarID=${r.cal}`;
function readReport(r) {
  const f = cached(path.join('pdf', r.file), () => curl([reportUrl(r)]));
  const t = L.pdf(f, 1, 4);
  const per = /REPORTING PERIOD START\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s+REPORTING PERIOD END\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/.exec(t.replace(/\s+/g, ' '));
  const i = t.indexOf('STATEMENT OF ACCOUNT BALANCE');
  if (!per || i < 0) throw new Error('unreadable report ' + f);
  const seg = t.slice(i, t.indexOf('Page ', i));
  const amt = [...seg.matchAll(/\$\s?(-?[\d,]+\.\d\d)|\(\$?([\d,]+\.\d\d)\)/g)].map(m => m[1] != null ? cents(m[1]) : -cents(m[2]));
  if (amt.length < 12) throw new Error(`statement has ${amt.length} amounts in ${f}`);
  const [begin, A, B, C, D, E, F, G, H, I, J, end] = amt;
  const lines = t.split(/\r?\n/);
  const k = lines.findIndex(l => /CANDIDATE SIGNATURE/.test(l));
  let cand = ''; for (let j = k - 1; j >= 0 && !cand; j--) if (lines[j].trim()) cand = lines[j].trim();
  if (/SIGNATURE/.test(cand)) cand = ''; // no candidate name printed on the report
  const printed = (/Printed on (\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d\d:\d\d [AP]M)/.exec(t) || [])[1] || '';
  return { from: iso(per[1]), to: iso(per[2]), begin, A, B, C, D, E, F, G, H, I, J, end, cand, printed: printed ? Date.parse(printed) : 0, pdf: reportUrl(r) };
}

// ---- roster ↔ committee
const OFFICE = { lower: d => `District ${String(d).padStart(2, '0')} (State Representative)`, upper: d => `District ${String(d).padStart(2, '0')} (State Senator)` };
const officeLabel = p => OFFICE[p.office] ? OFFICE[p.office](p.district) : `(${p.office})`;

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const rows = contributions();
  const coms = new Map();
  for (const r of rows) if (r.id.startsWith('01')) { const e = coms.get(r.id) || { id: r.id, name: r.com, offices: new Set() }; if (r.office) e.offices.add(r.office); coms.set(r.id, e); }
  const filers = [], checks = [], notes = [];
  for (const p of roster) {
    const surname = norm(p.name).split(' ').pop();
    const want = officeLabel(p);
    const hits = [...coms.values()].filter(c => c.offices.has(want) && norm(c.name).split(' ').includes(surname));
    if (hits.length !== 1) { notes.push(`${p.name} (${p.office} ${p.district || ''}): ${hits.length ? 'several committees: ' + hits.map(h => h.name).join(', ') : 'no candidate committee with itemized receipts for this office since Jan 1, 2025'}`); continue; }
    const com = hits[0];
    const grid = filedReports(com.id).filter(r => r.file && +r.year >= +FROM.slice(0, 4));
    // latest filing per report (FilingCalendarID): the most recent filed date; same-day refilings by the PDF's print time
    const byCal = new Map(); for (const r of grid) { const a = byCal.get(r.cal) || []; a.push(r); byCal.set(r.cal, a); }
    const reps = [];
    for (const [, a] of byCal) {
      const maxd = a.map(r => r.filed).sort().pop();
      let cand; try { cand = a.filter(r => r.filed === maxd).map(r => ({ r, s: readReport(r) })).sort((x, y) => y.s.printed - x.s.printed); } catch (e) { reps.bad = e.message; break; }
      reps.push({ ...cand[0].r, ...cand[0].s, versions: cand.length });
    }
    if (reps.bad) { notes.push(`: : `); continue; }
    const inPeriod = reps.filter(r => r.to >= FROM).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    if (!inPeriod.length) { notes.push(`${p.name}: ${com.name} has no report ending on or after ${FROM}`); continue; }
    const candName = inPeriod[inPeriod.length - 1].cand;
    if (candName && !norm(p.name).split(' ').slice(1).some(w => norm(candName).split(' ').includes(w))) { notes.push(`${p.name}: ${com.name} report names candidate "${candName}"`); continue; }
    const who = p.id;
    const tot = new Map(); const kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    let prev = null;
    for (const r of inPeriod) {
      const tag = `${r.period} (${r.from}..${r.to})`;
      checks.push({ who, what: `${tag}: beginning + receipts − expenditures = ending balance`, ours: usd(r.begin + r.E - r.J), official: usd(r.end) });
      checks.push({ who, what: `${tag}: receipts subtotal = A+B+C+D`, ours: usd(r.A + r.B + r.C + r.D), official: usd(r.E) });
      checks.push({ who, what: `${tag}: expenditures subtotal = F+G+H+I`, ours: usd(r.F + r.G + r.H + r.I), official: usd(r.J) });
      if (prev) checks.push({ who, what: `${tag}: beginning balance = prior report's ending balance (${prev.period})`, ours: usd(r.begin), official: usd(prev.end) });
      const items = rows.filter(x => x.id === com.id && x.per === tokens(r.period));
      const sA = items.filter(x => SCHED_A(x)).reduce((s, x) => s + x.a, 0);
      const sB = items.filter(x => x.type === 'In-Kind').reduce((s, x) => s + x.a, 0);
      // an "Expense Reimbursement" row is filed on Schedule A by some committees and Schedule E by others, and the CSV
      // does not say which; reports with such rows get no itemized Schedule A check
      if (!items.some(x => x.type === 'Expense Reimbursement')) checks.push({ who, what: `${tag}: itemized Schedule A receipts = Schedule A total`, ours: usd(sA), official: usd(r.A) });
      checks.push({ who, what: `${tag}: itemized in-kind receipts = Schedule C-1 total`, ours: usd(sB), official: usd(r.B) });
      for (const x of items) {
        // contributions only: interest and refunds ("Other Income", "Refund/Rebate") are receipts, not contributors
        if (!(SCHED_A(x) || x.type === 'In-Kind') || x.type === 'Other Income' || x.type === 'Refund/Rebate') continue;
        kinds[KIND(x.ctype)] += x.a;
        if (x.ctype === 'Total of Contributions not exceeding $100') continue;
        tot.set(x.name, (tot.get(x.name) || 0) + x.a);
      }
      prev = r;
    }
    const first = inPeriod[0], lastR = inPeriod[inPeriod.length - 1];
    filers.push({
      name: p.name, office: p.office, district: p.district, party: p.party, committee: com.name, id: who,
      from: first.from, to: lastR.to, cycle: `${first.from.slice(0, 4)}–${lastR.to.slice(0, 4)} reports`,
      raised: usd(inPeriod.reduce((s, r) => s + r.E, 0)), spent: usd(inPeriod.reduce((s, r) => s + r.J, 0)), cash: usd(lastR.end),
      top: [...tot].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([n, a]) => [n, usd(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, usd(v)])),
      src: { url: lastR.pdf, label: `Delaware CFRS — ${com.name} (${lastR.period}, ${lastR.to})` },
      reports: inPeriod.length,
    });
  }
  for (const n of notes) console.log('left out:', n);
  L.write(ST, {
    authority: 'Delaware Department of Elections — Campaign Finance Reporting System (CFRS)',
    cycle: 'Jan 1, 2025 – latest report',
    sources: [
      { label: 'CFRS View Contributions (CSV export)', url: `${SITE}/Public/ViewReceipts` },
      { label: 'CFRS View Filed Reports', url: `${SITE}/Public/ViewFiledReports` },
    ],
    filers, checks,
  });
}

// Schedule A (receipts) vs other schedules, by the CFRS contribution type: in-kind is Schedule C-1, loans are D-1;
// expense reimbursements are left out of Schedule A sums and of top contributors (see the check above)
const NOT_A = new Set(['In-Kind', 'Candidate Loan', 'Non Candidate Loan', 'Forgiven', 'Expense Reimbursement']);
const SCHED_A = x => !NOT_A.has(x.type);
const KIND = t => t === 'Individual' ? 'individual' : t === 'Self (Candidate)' ? 'self' : /Committee|Political/.test(t) && !/Dem or Rep/.test(t) ? 'committee' : /Dem or Rep/.test(t) ? 'party' : 'other';

main();
