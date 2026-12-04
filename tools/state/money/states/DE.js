'use strict';
// Delaware — Department of Elections, Campaign Finance Reporting System (CFRS), cfrs.elections.delaware.gov.
//  * "View Filed Reports" (candidate committees, State Office): every filed report since 2015 with its PDF; the PDF's
//    "Statement of Account Balance" states the period's beginning balance, Schedule A receipts, in-kind, loans,
//    reimbursements, receipt subtotal, expenditures and ending balance.
//  * "View Contributions" and "View Expenditures" searches + CSV export: itemized receipts (with the filing period they
//    were reported on) and itemized expenditures.
// Cycle: Delaware reports by reporting year; a filer record covers one two-year election cycle (the odd and even
// reporting years ending in the election year), 2016 on. raised/spent = sum of the stated per-report receipt and
// expenditure subtotals; cash = the cycle's last stated ending balance.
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
const FIRST_YEAR = 2015, LAST_YEAR = 2026, TODAY = '12/03/2026';
const cj = path.join(os.tmpdir(), 'votedash-de-cookies.txt');

const cents = v => Math.round(L.num(String(v).replace(/[$]/g, '')) * 100);
const usd = c => c / 100;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(d).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const tokens = s => String(s).trim().split(/\s+/).sort().join(' ');
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();
fs.mkdirSync(DIR, { recursive: true });

const curl = args => execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '900', '-A', UA, '-c', cj, '-b', cj, ...args], { maxBuffer: 1 << 30, windowsHide: true });
const post = (page, body, ref = page) => curl(['-e', `${SITE}/Public/${ref}?theme=vista`, '-H', `Origin: ${SITE}`, '--data', body, `${SITE}/Public/${page}?theme=vista`]);
function cached(name, fetch) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, fetch()); return f;
}
const fresh = () => { if (fs.existsSync(cj)) fs.unlinkSync(cj); };
const range = y => [`01%2F01%2F${y}`, y === LAST_YEAR ? encodeURIComponent(TODAY) : `12%2F31%2F${y}`];

// The CSV exports are never quoted (commas inside values are written as double spaces) and names carry stray "
// characters, so rows are split on commas; the header ends with a comma the rows do not have.
function table(f) {
  const lines = L.text(f).split(/\r?\n/).filter(Boolean).map(l => l.split(','));
  const h = lines[0].map(s => s.trim()); if (h[h.length - 1] === '') h.pop();
  const rows = []; let bad = 0;
  for (const x of lines.slice(1)) { if (x[x.length - 1] === '' && x.length === h.length + 1) x.pop(); if (x.length !== h.length) { bad++; continue; } rows.push(Object.fromEntries(h.map((k, i) => [k, x[i]]))); }
  if (bad) throw new Error(`${bad} rows with an unexpected field count in ${f}`);
  return rows;
}

// ---- itemized contributions and expenditures of candidate committees, one export per calendar year
function contributions(y) {
  const [a, b] = range(y);
  return table(cached(`contributions/${y}.csv`, () => {
    fresh(); curl([`${SITE}/Public/ViewReceipts?theme=vista`]);
    post('ViewReceipts', `hdnTP=&txtContributorName=&txtFirstName=&txtStreet=&txtTown=&MemberId=&FilingYear=&FilingPeriodName=&ContributorType=&ContributionType=&ddlState=&txtZipCode=&txtZipExt=&dtStartDate=${a}&dtEndDate=${b}&txtAmountRangeFrom=&txtAmountRangeTo=&ddlOffice=&ddlCounty=&ddlOfficeSought=&ddljurisdiction=&txtReceivingRegistrant=&ddlEmployerOccupation=&hdnFixedAssets=&hdnddlOffice=&hdnddlCounty=&hdnddlOfficeSought=&hdnddljurisdiction=&btnSearch=Search`);
    return curl([`${SITE}/Public/ExportCSVNew?page=1&orderBy=~&filter=~`]);
  }));
}
function expenditures(y) {
  const [a, b] = range(y);
  return table(cached(`expenditures/${y}.csv`, () => {
    fresh(); curl([`${SITE}/Public/ViewExpenses?theme=vista`]);
    post('OtherSearch', `hdnTP=&ddlPayeeType=&txtPayeeLastName=&txtPayeeFirstName=&txtStreet=&txtTown=&ddlState=&txtZipCode=&txtZipExt=&txtCommitteeID=&ddlExpenCategory=&ddlExpensePurpose=&MemberId=&txtRegistrant=&CommitteeType=01&dtStartDate=${a}&dtEndDate=${b}&txtAmountfrom=&txtAmountto=&hdnFixedAssets=&FilingYear=&FilingPeriodName=&Submit=Search`, 'ViewExpenses');
    return curl([`${SITE}/Public/ExportExpensestoCsv?page=1&orderBy=~&filter=~&theme=vista`]);
  }));
}

// ---- every filed report of a State Office candidate committee filed since 2015 (grid pages of 500)
function filedReports() {
  const read = n => { const f = path.join(DIR, 'reports', `so-${n}.html`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
  const total = h => +(/total:(\d+)/.exec(h) || [])[1];
  const pagesOf = h => Math.ceil(total(h) / 500);
  let h = read(0);
  if (!h || Array.from({ length: pagesOf(h) }, (_, i) => i + 1).some(n => !read(n))) {
    fs.mkdirSync(path.join(DIR, 'reports'), { recursive: true });
    fresh(); curl([`${SITE}/Public/ViewFiledReports?theme=vista`]);
    h = post('ViewFiledReports', `hdnIsAdmin=&hdnViewCurrent=&hdnFilingPeriodName=&hdnTP=&txtCommitteeID=&MemberId=0&txtCommitteeName=&hdnCommitteeName=&hdnReportName=&FilingPeriodName=&ReportName=&dtStartDate=01%2F01%2F${FIRST_YEAR}&dtEndDate=${encodeURIComponent(TODAY)}&dtCloseStartDate=&dtCloseEndDate=&ddlElectiontype=&ddljurisdiction=&CommitteeType=01&ddlOffice=SO&ddlCounty=&ddlOfficeSought=&hdnddlOffice=SO&hdnddlCounty=&hdnddlOfficeSought=&hdnddljurisdiction=&btnSearch=Search`).toString();
    fs.writeFileSync(path.join(DIR, 'reports', 'so-0.html'), h);
    for (let n = 1; n <= pagesOf(h); n++) fs.writeFileSync(path.join(DIR, 'reports', `so-${n}.html`), curl([`${SITE}/Public/_ViewFiledReports?Grid-page=${n}&Grid-size=500&theme=vista`]));
  }
  const out = [];
  for (let n = 1; n <= pagesOf(h); n++) {
    const pg = read(n), body = pg.slice(pg.indexOf('<tbody>'), pg.indexOf('</tbody>'));
    for (const tr of body.split('</tr>')) {
      const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
      if (td.length < 9) continue;
      const dl = /downloadReport\(&#39;([^&]+)&#39;,&#39;(\d+)&#39;,&#39;(\d+)&#39;\)/.exec(td[1]);
      const clean = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
      out.push({ period: clean(td[0]), method: clean(td[1]), cfid: clean(td[2]), committee: clean(td[3]), filed: iso(clean(td[5])), year: +clean(td[6]), office: clean(td[7]), status: clean(td[8]), file: dl && dl[1], member: dl && dl[2], cal: dl && dl[3] });
    }
  }
  if (out.length !== total(h)) throw new Error(`filed reports grid rows ${out.length} vs total ${total(h)}`);
  return out;
}

const reportUrl = r => `${SITE}/Public/FiledReports?FileName=${encodeURIComponent(r.file)}&CommitteeID=${r.member}&FilingCalendarID=${r.cal}`;
function readReport(r) {
  let f;
  try { f = cached(path.join('pdf', r.file), () => curl([reportUrl(r)])); } catch (e) { return { bad: 'report file could not be downloaded' }; }
  let t; try { t = L.pdf(f, 1, 4); } catch (e) { return { bad: 'report file is not a readable PDF' }; }
  const per = /REPORTING PERIOD START\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s+REPORTING PERIOD END\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/.exec(t.replace(/\s+/g, ' '));
  const i = t.indexOf('STATEMENT OF ACCOUNT BALANCE');
  if (!per || i < 0) return { bad: 'report has no machine-readable statement of account balance (scanned or different form)' };
  const seg = t.slice(i, t.indexOf('Page ', i));
  const amt = [...seg.matchAll(/\$\s?(-?[\d,]+\.\d\d)|\(\$?([\d,]+\.\d\d)\)/g)].map(m => m[1] != null ? cents(m[1]) : -cents(m[2]));
  if (amt.length < 12) return { bad: `statement of account balance has ${amt.length} amounts` };
  const [begin, A, B, C, D, E, F, G, H, I, J, end] = amt;
  const lines = t.split(/\r?\n/);
  const k = lines.findIndex(l => /CANDIDATE SIGNATURE/.test(l));
  let cand = ''; for (let j = k - 1; j >= 0 && !cand; j--) if (lines[j].trim()) cand = lines[j].trim();
  if (/SIGNATURE/.test(cand)) cand = ''; // no candidate name printed on the report
  const printed = (/Printed on (\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d\d:\d\d [AP]M)/.exec(t) || [])[1] || '';
  return { from: iso(per[1]), to: iso(per[2]), begin, A, B, C, D, E, F, G, H, I, J, end, cand, printed: printed ? Date.parse(printed) : 0, pdf: reportUrl(r) };
}

// ---- roster ↔ committee: same office and district, surname in the committee or candidate name
const ROSTER_OFFICE = { lower: 'State Representative', upper: 'State Senator' };
function linker(roster) {
  return (office, district, names) => {
    const words = new Set(names.flatMap(n => norm(n).split(' ')));
    const hits = roster.filter(p => (ROSTER_OFFICE[p.office] || p.office) === office && String(p.district || '') === String(district || '') && words.has(norm(p.name).split(' ').pop()));
    return hits.length === 1 ? hits[0].id : null;
  };
}

// Schedule A (receipts) vs other schedules, by the CFRS contribution type: in-kind is Schedule C-1, loans are D-1. An
// "Expense Reimbursement" row is filed on Schedule A by some committees and Schedule E by others and the CSV does not say
// which, so reports with such rows get no itemized Schedule A check.
const NOT_A = new Set(['In-Kind', 'Candidate Loan', 'Non Candidate Loan', 'Forgiven', 'Expense Reimbursement']);
const KIND = t => t === 'Individual' ? 'individual' : t === 'Self (Candidate)' ? 'self' : /Dem or Rep/.test(t) ? 'party' : /Committee|Political/.test(t) ? 'committee' : 'other';
const cycleOf = y => y % 2 ? y + 1 : y;

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const link = linker(roster);
  const grid = filedReports().filter(r => r.year >= FIRST_YEAR);
  console.log(grid.length, 'filed reports');
  // latest filing per committee + report (FilingCalendarID): most recent filed date; same-day refilings by print time
  const byKey = new Map(); for (const r of grid) { if (!r.file) continue; const k = r.cfid + '|' + r.cal; const a = byKey.get(k) || []; a.push(r); byKey.set(k, a); }
  const reps = [];
  let n = 0;
  for (const [, a] of byKey) {
    const maxd = a.map(r => r.filed).sort().pop();
    const cands = a.filter(r => r.filed === maxd).map(r => ({ r, s: readReport(r) }));
    const good = cands.filter(c => !c.s.bad).sort((x, y) => y.s.printed - x.s.printed);
    const pick = good[0] || cands[0];
    reps.push({ ...pick.r, ...pick.s });
    if (++n % 500 === 0) console.log('reports read', n);
  }
  const noFile = grid.filter(r => !r.file);

  // itemized rows
  const con = new Map(), exp = new Map();
  for (let y = FIRST_YEAR; y <= LAST_YEAR; y++) {
    for (const x of contributions(y)) { if (!x.CF_ID.startsWith('01')) continue; const a = con.get(x.CF_ID) || []; a.push(x); con.set(x.CF_ID, a); }
    for (const x of expenditures(y)) { const id = x['CF ID']; const a = exp.get(id) || []; a.push(x); exp.set(id, a); }
  }

  // one filer record per committee per election cycle
  const groups = new Map();
  for (const r of reps) { const k = r.cfid + '|' + cycleOf(r.year); const g = groups.get(k) || []; g.push(r); groups.set(k, g); }
  for (const r of noFile) { const k = r.cfid + '|' + cycleOf(r.year); if (!groups.has(k)) groups.set(k, []); }
  const filers = [], checks = [], notes = [];
  for (const [k, g] of groups) {
    const [cfid, cyc] = k.split('|');
    const any = g[0] || noFile.find(r => r.cfid === cfid && String(cycleOf(r.year)) === cyc);
    const m = /State Office - (.+?)(?: - District (\d+))?$/.exec(any.office) || [];
    const office = m[1] || any.office, district = m[2] ? String(+m[2]) : null;
    const read = g.filter(r => !r.bad).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    const unread = g.filter(r => r.bad);
    const cand = (read.find(r => r.cand) || {}).cand || '';
    const name = cand || any.committee;
    const id = link(office, district, [any.committee, cand]);
    const who = id || name;
    const label = `${cyc} cycle`;
    for (const r of unread) notes.push(`${any.committee} (${cfid}), ${r.period}: ${r.bad}; ${reportUrl(r)}`);
    let prev = null;
    for (const r of read) {
      const tag = `${label}, ${r.period} (${r.from}..${r.to})`;
      checks.push({ who, what: `${tag}: beginning + receipts − expenditures = ending balance`, ours: usd(r.begin + r.E - r.J), official: usd(r.end) });
      checks.push({ who, what: `${tag}: receipts subtotal = A+B+C+D`, ours: usd(r.A + r.B + r.C + r.D), official: usd(r.E) });
      checks.push({ who, what: `${tag}: expenditures subtotal = F+G+H+I`, ours: usd(r.F + r.G + r.H + r.I), official: usd(r.J) });
      if (prev) checks.push({ who, what: `${tag}: beginning balance = prior report's ending balance (${prev.period})`, ours: usd(r.begin), official: usd(prev.end) });
      const items = (con.get(cfid) || []).filter(x => tokens(x['Filing Period']) === tokens(r.period));
      if (!items.some(x => x['Contribution Type'] === 'Expense Reimbursement')) checks.push({ who, what: `${tag}: itemized Schedule A receipts = Schedule A total`, ours: usd(items.filter(x => !NOT_A.has(x['Contribution Type'])).reduce((s, x) => s + cents(x['Contribution Amount']), 0)), official: usd(r.A) });
      checks.push({ who, what: `${tag}: itemized in-kind receipts = Schedule C-1 total`, ours: usd(items.filter(x => x['Contribution Type'] === 'In-Kind').reduce((s, x) => s + cents(x['Contribution Amount']), 0)), official: usd(r.B) });
      prev = r;
    }
    // contributors: every itemized receipt reported on this cycle's reports (by filing period), as filed
    const periods = new Set(g.map(r => tokens(r.period)));
    const items = (con.get(cfid) || []).filter(x => periods.has(tokens(x['Filing Period'])));
    const cm = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    for (const x of items) {
      const nm = sp(x['Contributor Name']), place = [sp(x['Contributor City']), sp(x['Contributor State'])].filter(Boolean).join(', ');
      const e = cm.get(nm + '|' + place) || [nm, 0, 0, place, '']; e[1] += cents(x['Contribution Amount']); e[2]++;
      const eo = [sp(x['Employer Name']), sp(x['Employer Occupation'])].filter(Boolean).join(' / '); if (eo) e[4] = eo;
      cm.set(nm + '|' + place, e);
      kinds[KIND(sp(x['Contributor Type']))] += cents(x['Contribution Amount']);
    }
    const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
    // payees: itemized expenditures dated within this cycle's reporting periods (the expenditure export names filing
    // periods differently from the report list, so dates place them)
    const lo = read.length ? read[0].from : `${+cyc - 1}-01-01`, hi = read.length ? read[read.length - 1].to : `${cyc}-12-31`;
    const pm = new Map();
    for (const x of exp.get(cfid) || []) {
      const d = iso(x['Expenditure Date']); if (!d || d < lo || d > hi) continue;
      const nm = sp(x['Payee Name']) || sp(x['Payee Type']);
      const e = pm.get(nm) || [nm, 0, 0, sp(x['Expense Purpose'])]; e[1] += cents(x['Amount($)']); e[2]++; pm.set(nm, e);
    }
    const payees = [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3]]);
    const complete = read.length && !unread.length;
    const last = read[read.length - 1];
    filers.push({
      name, office, district, party: null, committee: any.committee, cfid, id, cycle: label,
      from: read.length ? read[0].from : null, to: last ? last.to : null,
      raised: complete ? usd(read.reduce((s, r) => s + r.E, 0)) : null, spent: complete ? usd(read.reduce((s, r) => s + r.J, 0)) : null, cash: last && complete ? usd(last.end) : null,
      reports: g.length, unreadable: unread.length || undefined,
      top: contributors.filter(e => e[0] !== 'Total of Contributions not exceeding $100').slice(0, 10).map(e => [e[0], e[1]]),
      contributors, payees,
      kinds: Object.fromEntries(Object.entries(kinds).map(([k2, v]) => [k2, usd(v)])),
      src: { url: last ? last.pdf : `${SITE}/Public/ViewFiledReports`, label: `Delaware CFRS — ${any.committee} (${cfid}), ${label}` },
    });
  }
  console.log(notes.length, 'unreadable reports;', noFile.length, 'grid rows without a report file');
  L.write(ST, {
    authority: 'Delaware Department of Elections — Campaign Finance Reporting System (CFRS)',
    cycle: 'Two-year election cycles 2016–2026 (reporting years 2015–2026), every State Office candidate committee',
    sources: [
      { label: 'CFRS View Filed Reports (State Office candidate committees)', url: `${SITE}/Public/ViewFiledReports` },
      { label: 'CFRS View Contributions (CSV export)', url: `${SITE}/Public/ViewReceipts` },
      { label: 'CFRS View Expenditures (CSV export)', url: `${SITE}/Public/ViewExpenses` },
    ],
    filers, checks, notes,
  });
}

main();
