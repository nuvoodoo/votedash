'use strict';
// District of Columbia — Office of Campaign Finance (OCF). Two official filing systems:
//  * Fair Elections Program (publicly financed candidates), fairelections.ocf.dc.gov: public JSON API behind the site's
//    "Filer Reports" pages — every filed report, each report's summary (beginning/closing cash, total receipts and
//    expenditures, per-schedule totals and counts), each schedule's itemized receipts and expenditures, and the
//    program's office table (office code -> office name).
//  * Traditional e-filing (efiling.ocf.dc.gov), Principal Campaign Committees: "Financial Reports Search" (every filed
//    report + the report as PDF, whose summary pages state the period's receipts, expenditures and cash) and
//    "Download Data" (itemized contributions and expenditures, CSV).
// Offices: the offices in the Fair Elections office table (Mayor, Attorney General, Council Chairman, Council At-Large,
// Council Wards 1-8, State Board of Education at-large and Wards 1-8), in both systems (committee ids carry the code).
// Cycle: Fair Elections — the election a committee registered for ("Primary Election 2026" ...); e-filing — two-year
// cycles by the date each report's period ends (2015–2016 ... 2025–2026), every one from 2016 on.
// raised/spent = sum of the stated per-report totals; cash = the cycle's latest stated closing cash.
const fs = require('fs');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const L = require('../lib');

const ST = 'DC';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/DC.json';
const FEP = 'https://fairelections.ocf.dc.gov/app/api';
const FEP_SITE = 'https://fairelections.ocf.dc.gov';
const OCF = 'https://efiling.ocf.dc.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST);
const YEARS = [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const FIRST = '2015-01-01';

const cents = v => Math.round(Number(v) * 100);
const usd = c => Math.round(c) / 100;
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const mdy = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(sp(s)); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const cycleOf = d => { const y = +d.slice(0, 4); const e = y % 2 ? y + 1 : y; return `${e - 1}–${e}`; };
fs.mkdirSync(DIR, { recursive: true });

// cached request: the file is the cache; delete it to refresh
function cached(name, fetch) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const b = fetch(); fs.writeFileSync(f, b); return b;
}
const curl = (args, cj) => execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '600', '-A', UA, ...(cj ? ['-c', cj, '-b', cj] : []), ...args], { maxBuffer: 1 << 30, windowsHide: true });
const bodyFile = path.join(DIR, '_body.json');
const jparse = b => JSON.parse(b.toString().replace(/^\uFEFF/, ''));
const fepGet = (p, name) => jparse(cached(name, () => curl([FEP + p])));
const fepPost = (p, body, name) => jparse(cached(name, () => { fs.writeFileSync(bodyFile, JSON.stringify(body)); return curl(['-H', 'Content-Type: application/json', '--data-binary', '@' + bodyFile, FEP + p]); }));
// many files at once (report PDFs)
function fetchMany(jobs, conc = 4) {
  return new Promise((resolve, reject) => {
    let i = 0, live = 0, done = 0;
    const next = () => {
      if (done === jobs.length) return resolve();
      while (live < conc && i < jobs.length) {
        const { url, file } = jobs[i++]; live++;
        const run = a => execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-o', file + '.part', url], { windowsHide: true }, err => {
          if (err || !fs.existsSync(file + '.part') || fs.statSync(file + '.part').size < 500) { if (a >= 4) return reject(new Error('failed ' + url)); return setTimeout(() => run(a + 1), 20000 * a); }
          fs.renameSync(file + '.part', file); live--; done++; if (done % 250 === 0) console.log('report PDFs fetched', done, 'of', jobs.length); next();
        });
        run(1);
      }
    };
    next();
  });
}

// office table (agency's codes and names), from the Fair Elections API
function offices() {
  const m = {};
  for (let e = 1; e <= 30; e++) {
    let j; try { j = fepGet('/Public/ElectionOffices/' + e, `fep/election-offices-${e}.json`); } catch (x) { break; }
    if (!Array.isArray(j) || !j.length) break;
    for (const o of j) if (o.office) m[o.office.officeCode] = o.office.displayName;
  }
  return m;
}
const codeOf = key => { const m = /^(?:FEP|PCC)(CC[1-8]|SD[1-8]|CCL|CCC|SBL|MYR|ATG)(\d{2})/.exec(key); return m ? m[1] : null; };
// roster office -> code
const rosterCode = p => p.office === 'Mayor' ? 'MYR' : p.office === 'Attorney General' ? 'ATG' : p.district === 'Chairman' ? 'CCC' : p.district === 'At-Large' ? 'CCL' : (/^Ward (\d)$/.exec(p.district || '') || [])[1] ? 'CC' + /^Ward (\d)$/.exec(p.district)[1] : null;
// same surname, and first names equal or one a short form of the other (Matt / Matthew)
const nameMatch = (p, first, last) => { const n = norm(p.name).split(' '), f = norm(first).split(' ')[0]; return norm(last).split(' ').includes(n[n.length - 1]) && !!f && (f.startsWith(n[0]) || n[0].startsWith(f)); };
const link = (roster, code, first, last) => { const h = roster.filter(p => rosterCode(p) === code && nameMatch(p, first, last)); return h.length === 1 ? h[0].id : null; };
const officeSplit = name => { const w = /^(.*?)\s+(Ward \d|At-Large)$/.exec(name); return w ? { office: w[1], district: w[2] } : { office: name, district: null }; };
const place = addr => { const p = String(addr || '').split(',').map(sp).filter(Boolean); if (p.length < 2) return ''; const st = p[p.length - 1].replace(/\s*\d{5}(-\d{4})?$/, ''); return [p[p.length - 2], st].filter(Boolean).join(', '); };

// ---------------------------------------------------------------- Fair Elections Program --------------------------
function fep(roster, OFF, filers, checks, notes, sources) {
  const reports = fepPost('/Filing/SubmittedReports', { searchText: '', pageNum: 1, recordsPerPage: 100000, desc: true, sortField: '' }, 'fep/reports-all.json').confirmedReports;
  sources.push({ label: 'OCF Fair Elections Program — Filer Reports', url: FEP_SITE + '/public/FinancialReport' });
  const byReg = new Map();
  for (const r of reports) (byReg.get(r.registrationId) || byReg.set(r.registrationId, []).get(r.registrationId)).push(r);
  let nrows = 0;
  for (const [rid, reps] of byReg) {
    const code = codeOf(reps[0].committeeId);
    if (!code) { notes.push(`Fair Elections committee ${reps[0].committeeName.trim()} (${reps[0].committeeId}): office code not in the program's office table`); continue; }
    // the registration record also carries contact and bank details; keep only the candidate and election fields
    const c = jparse(cached(`fep/registration-${rid}.json`, () => {
      const j = jparse(curl([FEP + '/Public/GetRegistrationDisclosureById/' + rid]));
      const k = (j.registration.candidate || [])[0] || {}, e = (k.electionOffice || {}).election || {};
      return JSON.stringify({ firstName: k.firstName, lastName: k.lastName, election: { id: e.electionId, displayName: e.displayName, electionDate: e.electionDate } });
    }));
    const latest = reps.filter(r => r.isLatestReport);
    const sums = latest.map(r => ({ r, s: fepGet('/Filing/GetReportSummary/' + r.filerReportId, `fep/summary-${r.filerReportId}.json`) }))
      .map(({ r, s }) => ({ id: r.filerReportId, name: sp(r.reportName), d: s.reportSummaryData, rec: s.receiptsSummary, exp: s.expendituresSummary }))
      .sort((a, b) => a.d.coveragePeriodStartDate.localeCompare(b.d.coveragePeriodStartDate) || a.d.coveragePeriodEndDate.localeCompare(b.d.coveragePeriodEndDate));
    if (!sums.length) continue;
    const first = sp(c.firstName), last = sp(c.lastName), name = sp(first + ' ' + last), committee = sp(reps[0].committeeName);
    const { office, district } = officeSplit(OFF[code]);
    const id = link(roster, code, first, last), who = id || name, cyc = sp(c.election.displayName) || `election ${c.election.id}`;
    const cm = new Map(), pm = new Map(), kinds = { individual: 0, self: 0, committee: 0, other: 0 };
    const KIND = { A: 'individual', A1: 'individual', A2: 'self', A4: 'committee' };
    for (const x of sums) {
      const end = x.d.coveragePeriodEndDate.slice(0, 10), at = `${cyc}, ${committee}, ${x.name} (${end})`;
      checks.push({ who, what: `${at}: beginning cash + receipts − expenditures = closing cash`, ours: usd(cents(x.d.beginCashOnHand) + cents(x.d.totalReceipts) - cents(x.d.totalExpenditures)), official: usd(cents(x.d.closeCashOnHand)) });
      for (const [grp, ep, kindOf] of [['rec', '/Public/GetFilerReportContributions', 1], ['exp', '/Public/GetFilerReportExpenditures', 0]]) {
        for (const [key, stated] of Object.entries(x[grp] || {})) {
          if (!stated || !/^schedule/.test(key) || !stated.count) continue;
          const sch = key.replace('schedule', '');
          const rows = [];
          for (let pg = 1; ; pg++) {
            const j = fepPost(ep, { filerReportId: x.id, scheduleCode: sch, sortByField: '', sortOrderDesc: true, recordsPerPage: 1000, pageNum: pg, searchText: '' }, `fep/${grp}-${x.id}-${sch}-${pg}.json`);
            const g = j.gridData || []; rows.push(...g); if (rows.length >= j.totalCount || !g.length) break;
          }
          checks.push({ who, what: `${at}: Schedule ${sch} itemized rows sum = stated schedule total`, ours: usd(rows.reduce((s, y) => s + cents(y.amount), 0)), official: usd(cents(stated.amount)) });
          checks.push({ who, what: `${at}: Schedule ${sch} itemized row count = stated count`, ours: rows.length, official: stated.count });
          for (const y of rows) {
            if (kindOf) {
              const n = sp(y.contributorOrganizationCommittee), pl = place(y.contributorAddress), k = n + '|' + pl;
              const e = cm.get(k) || [n, 0, 0, pl, '']; e[1] += cents(y.amount); e[2]++; if (sp(y.employer)) e[4] = sp(y.employer); cm.set(k, e);
              kinds[KIND[sch] || 'other'] += cents(y.amount); nrows++;
            } else {
              const n = sp(y.payee || y.organization); const e = pm.get(n) || [n, 0, 0, new Set()]; e[1] += cents(y.amount); e[2]++; if (sp(y.purposeReasonEquipment)) e[3].add(sp(y.purposeReasonEquipment)); pm.set(n, e);
            }
          }
        }
      }
    }
    for (let i = 1; i < sums.length; i++) checks.push({ who, what: `${cyc}, ${committee}, ${sums[i].name}: beginning cash = prior report's closing cash`, ours: usd(cents(sums[i].d.beginCashOnHand)), official: usd(cents(sums[i - 1].d.closeCashOnHand)) });
    const lastR = sums[sums.length - 1];
    const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
    filers.push({
      name, office, district, party: null, committee, committeeId: reps[0].committeeId, id, cycle: cyc, system: 'Fair Elections Program',
      from: sums[0].d.coveragePeriodStartDate.slice(0, 10), to: lastR.d.coveragePeriodEndDate.slice(0, 10),
      raised: usd(sums.reduce((s, x) => s + cents(x.d.totalReceipts), 0)), spent: usd(sums.reduce((s, x) => s + cents(x.d.totalExpenditures), 0)), cash: usd(cents(lastR.d.closeCashOnHand)),
      reports: sums.length,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors,
      payees: [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], [...e[3]].join('; ')]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, usd(v)])),
      src: { url: `${FEP_SITE}/public/PublicReportSummary/${lastR.id}`, label: `OCF Fair Elections — ${committee}, ${lastR.name}` },
    });
  }
  return nrows;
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
  let t; try { t = L.pdf(file, 1, 8); } catch (e) { return { bad: 'PDF text could not be extracted' }; }
  const per = /FROM:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+TO:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
  if (per) for (const i of [1, 2, 4, 5]) per[i] = per[i].padStart(2, '0');
  const line = {}; // detailed summary page: "$ this-period $ cumulative <line code>"
  for (const m of t.matchAll(/\$\s*(\(?-?[\d,]+\.\d\d\)?)\s+\$\s*(\(?-?[\d,]+\.\d\d\)?)\s+(\d+(?:\([a-h]\))?)\s*$/gm)) line[m[3]] = [money(m[1]), money(m[2])];
  const at = t.indexOf('III. CASH SUMMARY');
  const cs = at < 0 ? '' : t.slice(at, at + 3000).split(/OCF FORM 16|SCHEDULE /)[0];
  const cash = [...cs.matchAll(/(\(?-?[\d,]+\.\d\d\)?)/g)].map(m => money(m[1]));
  if (!per || !line['16'] || !line['22'] || cash.length !== 5) return { bad: `summary pages not readable (${!per ? 'no period' : !line['16'] || !line['22'] ? 'no line 16/22' : cash.length + ' cash-summary amounts'})` };
  return { from: `${per[3]}-${per[1]}-${per[2]}`, to: `${per[6]}-${per[4]}-${per[5]}`, receipts: line['16'][0], expenditures: line['22'][0], contributions: line['11(g)'] ? line['11(g)'][0] : null, begin: cash[0], recCash: cash[1], subtotal: cash[2], expCash: cash[3], close: cash[4] };
}
function ocfDownload(kind, y) {
  const name = `ocf/${kind.toLowerCase()}-pcc-${y}.csv`;
  cached(name, () => {
    const cj = path.join(DIR, '_ocf-cookies.txt'); if (fs.existsSync(cj)) fs.unlinkSync(cj);
    curl([OCF + '/DataDownload'], cj);
    curl(['-H', 'X-Requested-With: XMLHttpRequest', '--data', `FilerTypeId=2&SearchType=${kind}&FromDate=01%2F01%2F${y}&ToDate=12%2F31%2F${y}`, OCF + '/DataDownload/SubmitSearch'], cj);
    return curl([OCF + '/DataDownload/Export?exportType=CSV'], cj);
  });
  const rows = L.csv(fs.readFileSync(path.join(DIR, name)).toString('utf16le').replace(/^\uFEFF/, ''));
  const hi = rows.findIndex(r => r[0] === 'Committee Name');
  if (hi < 0) return { rows: [], bad: 0 };
  const h = rows[hi], body = rows.slice(hi + 1).filter(r => r.join('').trim());
  return { rows: body.filter(r => r.length === h.length).map(r => Object.fromEntries(h.map((k, i) => [k, (r[i] || '').trim()]))), bad: body.filter(r => r.length !== h.length).length };
}

async function ocf(roster, OFF, filers, checks, notes, sources) {
  const reps = YEARS.flatMap(y => ocfReports(y)).filter(r => codeOf(r.CommitteeKey));
  sources.push({ label: 'OCF e-filing — Financial Reports Search (Principal Campaign Committees)', url: OCF + '/FinancialReports' });
  const other = new Set(YEARS.flatMap(y => ocfReports(y)).filter(r => !codeOf(r.CommitteeKey)).map(r => r.CommitteeKey.replace(/^PCC([A-Z]+\d?).*/, '$1')));
  notes.push(`e-filing committees for offices outside the Fair Elections office table (codes ${[...other].sort().join(', ')}: shadow U.S. Senator/Representative and party offices) are not state offices and are not included`);
  // latest version of each report
  const byRep = new Map();
  for (const r of reps) { const k = r.CommitteeKey + '|' + r.FilingYear + '|' + sp(r.ReportName); const o = byRep.get(k); if (!o || r.SubmittedDate > o.SubmittedDate) byRep.set(k, r); }
  const latest = [...byRep.values()];
  for (const r of latest) r.file = path.join(DIR, `ocf/report-${r.ScheduleMasterId}.pdf`);
  const todo = latest.filter(r => !(fs.existsSync(r.file) && fs.statSync(r.file).size)).map(r => ({ url: reportUrl(r), file: r.file }));
  console.log(latest.length, 'e-filing reports;', todo.length, 'PDFs to fetch');
  await fetchMany(todo);
  for (const r of latest) Object.assign(r, { p: parseOcfPdf(r.file) });
  // itemized records, matched to committees by committee name (the download carries no committee id)
  const C = [], E = [];
  for (const y of YEARS) {
    const c = ocfDownload('Contributions', y), e = ocfDownload('Expenditures', y);
    C.push(...c.rows); E.push(...e.rows);
    if (c.bad || e.bad) notes.push(`OCF data download ${y}: ${c.bad + e.bad} CSV rows with a wrong field count`);
    sources.push({ label: `OCF e-filing — Download Data, Principal Campaign Committee contributions and expenditures ${y}`, url: OCF + '/DataDownload' });
  }
  const keysByName = new Map();
  for (const r of latest) { const n = norm(r.NameOfCommittee); (keysByName.get(n) || keysByName.set(n, new Set()).get(n)).add(r.CommitteeKey); }
  const span = new Map(); // key -> [from, to] of its readable reports
  for (const r of latest) if (!r.p.bad) { const s = span.get(r.CommitteeKey) || [r.p.from, r.p.to]; if (r.p.from < s[0]) s[0] = r.p.from; if (r.p.to > s[1]) s[1] = r.p.to; span.set(r.CommitteeKey, s); }
  const keyFor = (name, d) => { const ks = [...(keysByName.get(norm(name)) || [])]; if (ks.length === 1) return ks[0]; const inSpan = ks.filter(k => span.has(k) && d >= span.get(k)[0] && d <= span.get(k)[1]); return inSpan.length === 1 ? inSpan[0] : null; };
  const items = new Map(); let unmatched = 0;
  for (const [kind, rows, dateCol] of [['c', C, 'Receipt Date'], ['e', E, 'Payment Date']]) for (const x of rows) {
    const d = mdy(x[dateCol]); if (!d) continue;
    const k = keyFor(x['Committee Name'], d);
    if (!k) { if (keysByName.has(norm(x['Committee Name']))) unmatched++; continue; }
    const id = k + '|' + cycleOf(d); const g = items.get(id) || items.set(id, { c: [], e: [] }).get(id); g[kind].push({ ...x, d });
  }
  if (unmatched) notes.push(`${unmatched} itemized e-filing records name a committee shared by more than one committee id and could not be placed`);
  // per committee per cycle
  const groups = new Map();
  for (const r of latest) {
    if (r.p.bad) { notes.push(`${sp(r.NameOfCommittee)} (${r.CommitteeKey}), ${r.FilingYear} ${sp(r.ReportName)}: ${r.p.bad}; not in the totals — ${reportUrl(r)}`); }
    // an unreadable report is placed by its filing year (a January 31st report covers the year before)
    const end = r.p.bad ? `${/^January/i.test(sp(r.ReportName)) ? r.FilingYear - 1 : r.FilingYear}-12-31` : r.p.to;
    if (end < FIRST) continue;
    const id = r.CommitteeKey + '|' + cycleOf(end); (groups.get(id) || groups.set(id, []).get(id)).push(r);
  }
  for (const k of items.keys()) if (!groups.has(k) && k.split('|')[1] >= '2015') groups.set(k, []);
  let nrows = 0;
  for (const [gid, rs] of groups) {
    const [key, cyc] = gid.split('|');
    if (+cyc.slice(-4) < 2016) continue;
    const ok = rs.filter(r => !r.p.bad).sort((a, b) => a.p.from.localeCompare(b.p.from) || a.p.to.localeCompare(b.p.to));
    const anyR = rs[0] || latest.find(r => r.CommitteeKey === key);
    const committee = sp(anyR.NameOfCommittee), cand = sp(anyR.CandidateName), code = codeOf(key);
    const { office, district } = officeSplit(OFF[code]);
    const id = link(roster, code, cand.split(' ')[0], cand), who = id || cand;
    for (const x of ok) {
      const at = `${cyc}, ${committee}, ${sp(x.ReportName)} (${x.p.to})`;
      checks.push({ who, what: `${at}: beginning cash + receipts − expenditures = closing cash (cash summary)`, ours: usd(x.p.begin + x.p.recCash - x.p.expCash), official: usd(x.p.close) });
      checks.push({ who, what: `${at}: cash-summary receipts = detailed summary line 16`, ours: usd(x.p.recCash), official: usd(x.p.receipts) });
      checks.push({ who, what: `${at}: cash-summary expenditures = detailed summary line 22`, ours: usd(x.p.expCash), official: usd(x.p.expenditures) });
    }
    for (let i = 1; i < ok.length; i++) checks.push({ who, what: `${cyc}, ${committee}, ${sp(ok[i].ReportName)} (${ok[i].p.to}): beginning cash = prior report's closing cash`, ours: usd(ok[i].p.begin), official: usd(ok[i - 1].p.close) });
    const it = items.get(gid) || { c: [], e: [] };
    const cm = new Map(), pm = new Map(), kinds = {};
    for (const x of it.c) {
      const n = sp(x['Contributor Organization Name'] || [x['Contributor First Name'], x['Contributor Middle Name'], x['Contributor Last Name']].filter(Boolean).join(' '));
      const pl = [sp(x['Contributor City']), sp(x['Contributor State'])].filter(Boolean).join(', '), k = n + '|' + pl;
      const e = cm.get(k) || [n, 0, 0, pl, '']; e[1] += money(x['Amount']); e[2]++;
      const eo = [sp(x['Employer Name']), sp(x['Occupation'])].filter(Boolean).join(' / '); if (eo) e[4] = eo; cm.set(k, e);
      const t = sp(x['Contributor Type']) || 'Not stated'; kinds[t] = (kinds[t] || 0) + money(x['Amount']);
    }
    for (const x of it.e) {
      const n = sp(x['Payee Organization Name'] || [x['Payee First Name'], x['Payee Middle Name'], x['Payee Last Name']].filter(Boolean).join(' '));
      const e = pm.get(n) || [n, 0, 0, new Set()]; e[1] += money(x['Amount']); e[2]++; if (sp(x['Purpose of Expenditure'])) e[3].add(sp(x['Purpose of Expenditure'])); pm.set(n, e);
    }
    nrows += it.c.length;
    const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
    const first = ok[0], last = ok[ok.length - 1], bad = rs.filter(r => r.p.bad);
    const dates = [...it.c, ...it.e].map(x => x.d).sort();
    filers.push({
      name: cand, office, district, party: null, committee, committeeId: key, id, cycle: cyc, system: 'e-filing',
      from: first ? first.p.from : dates[0], to: last ? last.p.to : dates[dates.length - 1],
      raised: ok.length && !bad.length ? usd(ok.reduce((s, x) => s + x.p.receipts, 0)) : null, spent: ok.length && !bad.length ? usd(ok.reduce((s, x) => s + x.p.expenditures, 0)) : null, cash: last && !bad.length ? usd(last.p.close) : null,
      reports: ok.length,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors,
      payees: [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], [...e[3]].join('; ')]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, usd(v)])),
      src: last ? { url: reportUrl(last), label: `OCF — ${committee}, ${sp(last.ReportName)} (${sp(last.ReportStatus)})` } : { url: OCF + '/FinancialReports', label: `OCF — ${committee}` },
    });
    if (!rs.length) notes.push(`${committee} (${key}), ${cyc}: itemized records but no filed report in the Financial Reports Search`);
  }
  return nrows;
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [], notes = [], sources = [];
  const OFF = offices();
  const n1 = fep(roster, OFF, filers, checks, notes, sources);
  const n2 = await ocf(roster, OFF, filers, checks, notes, sources);
  console.log('contributor rows', n1 + n2, '; filers linked', filers.filter(f => f.id).length);
  L.write(ST, {
    authority: 'District of Columbia Office of Campaign Finance',
    cycle: 'Fair Elections Program: every election the program has run; e-filing: every two-year cycle 2015–2016 through 2025–2026',
    sources, filers, checks, notes,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
