'use strict';
// North Dakota — Secretary of State. Every registrant, every reporting year 2016 through 2026. Two official systems:
//  * Campaign Finance Archive (cf.sos.nd.gov/search): reporting years through 2025. Per year, four registrant lists:
//    Candidates (legislative, judicial and statewide candidate committees), Committees (political action committees,
//    multicandidate, ballot measure and other committees), Independent Expenditures (filers) and Political Parties
//    (statewide and district). Per registrant its statements, each exportable as filed: Pre-Primary / Pre-General / Year-End
//    (itemized contributions over $200; for committees and parties also itemized expenditures over $200; the totals of
//    $200 or less and over $200; cash on hand where the filer reports it; candidates' expenditures by category), party
//    Convention statements, party Building Fund statements, and Independent Expenditure statements.
//  * Campaign Finance Reporting System (CFRS, cfrs.sos.nd.gov): 2025 onward. All registered committees, their filed
//    reports (Campaign Financial Statement PDFs, Independent Expenditure Statement PDFs, 48-hour reports), and the bulk
//    contributions and expenditures downloads by year.
// ND reports by calendar year: each statement covers Jan 1 of the reporting year through its report date, and the Year-End
// statement covers the whole year. One record per registrant per reporting year, built from the latest statement that
// year (Year-End, else Pre-General, else Pre-Primary; the newest amendment); party Convention and Building Fund statements
// are records of their own; an Independent Expenditure filer's record is all of its statements for the year.
// raised = the statement's contributions; spent = the statement's expenditures; cash = cash on hand where stated.
// contributors = itemized contributions on the statement, summed per contributor; payees = itemized expenditures.
// 2026: contributions of more than $500 received after the last statement's period are reported in 48-hour reports; they
// are included in raised and contributors, and the record's `to` is the date of the last one.
// ND publishes no filings by local-office candidates (those file with their city or county).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'ND';
const API = 'https://cfrs.sos.nd.gov/api/Public-Service';
const DOC = 'https://cfrs.sos.nd.gov/api/Common-Service/Document/retrieveDocument/';
const ARCH = 'https://cf.sos.nd.gov/search/';
const ARCH_YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ND.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const HDR = { 'User-Agent': UA };
// a run that has not finished by the budget stops and exits 3; everything fetched stays cached, so running again resumes
const DEADLINE = Date.now() + (+process.env.BUDGET_MS || 520000);
const tick = () => { if (Date.now() > DEADLINE) { const e = new Error('time budget used: run again'); e.outOfTime = true; throw e; } };

const cents = v => { const s = String(v).trim(), neg = /^\(.*\)$/.test(s) || /^-/.test(s); const n = L.num(s.replace(/[$()\-]/g, '')); return Number.isFinite(n) ? (neg ? -1 : 1) * Math.round(n * 100) : NaN; };
const $ = c => c / 100;
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^(mr|mrs|ms|dr|hon)\.? /, '').replace(/[^a-z ,]/g, ' ').replace(/\s+/g, ' ').trim();
const nname = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ent = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const html2text = s => ent(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const cached = async (name, fn) => { const f = path.join(DIR, name); if (fs.existsSync(f) && fs.statSync(f).size) return f; tick(); const b = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return f; };
const post = async (p, body) => { const r = await fetch(API + p, { method: 'POST', headers: { ...HDR, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(p + ' ' + r.status); const j = await r.json(); if (!j.isSuccess) throw new Error(p + ' failed'); return j.responseData; };
const NICK = { dave: 'david', mike: 'michael', jim: 'james', bob: 'robert', dan: 'daniel', steve: 'steven', larry: 'lawrence', randy: 'randall', pat: 'patrick', chuck: 'charles', greg: 'gregory', jeff: 'jeffrey', jeffery: 'jeffrey', mitch: 'mitchell', zac: 'zachary', matt: 'matthew', tom: 'thomas', don: 'donald', doug: 'douglas', ben: 'benjamin', bill: 'william', ron: 'ronald' };
const OFFICE = { lower: 'State Representative', upper: 'State Senator', Governor: 'Governor and Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Auditor': 'State Auditor', 'State Treasurer': 'State Treasurer', 'Insurance Commissioner': 'Insurance Commissioner', 'Agriculture Commissioner': 'Agriculture Commissioner', 'Tax Commissioner': 'Tax Commissioner', 'Superintendent of Public Instruction': 'Superintendent of Public Instruction', 'Public Service Commissioner': 'Public Service Commissioner' };
const kindOf = t => /individual/i.test(t) ? 'individual' : /party/i.test(t) ? 'party' : /^(self|candidate)$/i.test(t) ? 'self' : /committee|pac/i.test(t) ? 'committee' : 'other';
const ADDR = s => { const seg = String(s || '').trim().split(/\s{2,}/).pop() || ''; const m = /^(.*?)\s+([A-Z]{2})(?:\s+[\d-]+)?$/.exec(seg.trim()); return m ? `${m[1]}, ${m[2]}` : seg.trim(); };
// one CSV line with quoted fields
const splitCsv = line => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };

// ---- archive (cf.sos.nd.gov) ----------------------------------------------------------------------------------------
async function areq(url, form, jar) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: form ? 'POST' : 'GET', redirect: 'manual', headers: { ...HDR, Cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; '), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form).toString() : undefined });
      for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0]; const j = kv.indexOf('='); jar[kv.slice(0, j)] = kv.slice(j + 1); }
      if (r.status >= 300 && r.status < 400 && /ErrorPage/i.test(r.headers.get('location'))) { const e = new Error(`server error page for ${url}`); e.errorPage = true; throw e; }
      if (r.status >= 300 && r.status < 400) return areq(new URL(r.headers.get('location'), url).href, null, jar);
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${url}`);
      return { url, type: r.headers.get('content-type') || '', disp: r.headers.get('content-disposition') || '', buf: Buffer.from(await r.arrayBuffer()) };
    } catch (e) { if (e.outOfTime || i >= 4) throw e; await new Promise(r => setTimeout(r, 3000 * (i + 1))); }
  }
}
const fields = html => { const f = {}; for (const m of html.matchAll(/<input[^>]*>/g)) { const n = /name="([^"]+)"/.exec(m[0]), v = /value="([^"]*)"/.exec(m[0]), t = /type="([^"]+)"/.exec(m[0]); if (n && (!t || !/button|submit|checkbox|radio|image/.test(t[1]))) f[n[1]] = v ? ent(v[1]) : ''; } return f; };

// the four registrant lists of a reporting year (Filers search: one 1000-row page)
const LISTS = { cand: ['radio3', 'RadGrid3'], comm: ['radio4', 'RadGrid4'], ie: ['radio5', 'RadGrid5'], party: ['radio6', 'RadGrid6'] };
async function archList(kind, y) {
  const [radio, grid] = LISTS[kind];
  const f = await cached(kind === 'cand' ? `archive/candidates-${y}.html` : `archive/list-${kind}-${y}.html`, async () => {
    const jar = {}, U = ARCH + 'cfsearch.aspx', Y = String(y);
    const base = { 'ctl00$MainContent$rcbxOnlyYear': Y, ctl00_MainContent_rcbxOnlyYear_ClientState: JSON.stringify({ logEntries: [], value: Y, text: Y, enabled: true, checkedIndices: [], checkedItemsTextOverflows: false }) };
    let r = await areq(U, null, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$searchButton', __EVENTARGUMENT: '' }, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$' + radio, __EVENTARGUMENT: '', 'ctl00$MainContent$searchCriteria': radio }, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$searchButton', __EVENTARGUMENT: '', 'ctl00$MainContent$searchCriteria': radio }, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$' + grid, __EVENTARGUMENT: `FireCommand:ctl00$MainContent$${grid}$ctl00;PageSize;1000`, 'ctl00$MainContent$searchCriteria': radio }, jar);
    return r.buf;
  });
  const html = fs.readFileSync(f, 'utf8');
  const n = +(/Matching Records: (\d+)/.exec(html) || [])[1] || 0;
  const rows = [...html.matchAll(new RegExp(`<tr class="rg(?:Alt)?Row" id="ctl00_MainContent_${grid}_ctl00__\\d+">([\\s\\S]*?)</tr>`, 'g'))].map(m => {
    const td = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => html2text(x[1]));
    const a = /href='showcommittee\.aspx\?cid=(\d+)&yr=(\d+)'/i.exec(m[1]);
    if (!a) throw new Error(`archive ${kind} ${y}: row without a committee link`);
    if (a[2] !== String(y)) throw new Error(`archive ${kind} ${y}: row for year ${a[2]}`);
    const base = { kind, cid: a[1], year: y, address: null };
    if (kind === 'cand') return { ...base, name: td[0], committee: td[1] || null, address: td[2], type: td[3], office: td[4], district: td[5] };
    if (kind === 'comm') return { ...base, name: td[1], address: td[2], type: td[4] };
    if (kind === 'ie') return { ...base, name: td[0], address: td[1], type: 'Independent Expenditure Filer' };
    return { ...base, name: td[3], address: td[4], type: 'Political Party' };
  });
  if (rows.length !== n) throw new Error(`archive ${kind} ${y}: ${rows.length} rows parsed, page says ${n}`);
  return rows;
}

// a registrant's page for a year: its statements by grid, and the page's own particulars
const GRIDS = { rgDisclosures1: 'regular', rgDisclosuresPC_YEC: 'convention', rgDisclosures3BuildingFund: 'building', rgDisclosures2: 'h48', rgIEDisclosures: 'ie' };
async function archCommittee(cid, y) {
  const f = await cached(`archive/committee/${y}/${cid}.html`, async () => (await areq(`${ARCH}showcommittee.aspx?cid=${cid}&yr=${y}`, null, {})).buf);
  const html = fs.readFileSync(f, 'utf8');
  const stmts = [];
  for (const m of html.matchAll(/<tr class="rg(?:Alt)?Row" id="ctl00_MainContent_(rg\w+?)_ctl00__\d+">([\s\S]*?)<\/tr>/g)) {
    const a = /<a title="([^"]*)" href="ShowCommittee\.aspx\?cid=(\d+)&amp;did=(\d+)&amp;yr=(\d+)(?:&amp;dtid=(\d+))?[^"]*"/.exec(m[2]);
    if (!a) continue; // a statement that was amended has no link of its own: its amendment is listed
    const td = [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => html2text(x[1]));
    stmts.push({ grid: GRIDS[m[1]] || m[1], title: a[1], cid: a[2], did: +a[3], yr: a[4], dtid: a[5] ? +a[5] : null, amts: td.filter(v => /^\(?-?\$[\d,]+\.\d\d\)?$/.test(v)).map(cents), date: td[1] });
  }
  const txt = html2text(html);
  const party = (/Political Party (.*?) Running for/.exec(txt) || [])[1] || null;
  const type = (/Reporting Year: \d{4} Type (Political Party-\S+)/.exec(txt) || /Reporting Year: \d{4} Type (.*?) (?:Committee|Party|Organization|Candidate\/Incumbent) Information/.exec(txt) || [])[1] || null;
  return { stmts, party, type };
}
async function archStatement(s) {
  const u = `${ARCH}ShowCommittee.aspx?cid=${s.cid}&did=${s.did}&yr=${s.yr}` + (s.dtid ? `&dtid=${s.dtid}` : '');
  const f = await cached(`archive/statements/${s.did}.csv`, async () => {
    // the export postback occasionally answers with the page instead of the file; a fresh session gets the file
    for (let i = 0; ; i++) {
      const jar = {}; const p = await areq(u, null, jar);
      const r = await areq(u, { ...fields(p.buf.toString()), __EVENTTARGET: 'ctl00$MainContent$btnExportDisclosure', __EVENTARGUMENT: '' }, jar);
      if (/attachment/.test(r.disp)) return r.buf;
      if (i >= 4) throw new Error(`statement ${s.did}: no export (${r.type})`);
      await new Promise(f => setTimeout(f, 3000 * (i + 1)));
    }
  });
  const lines = fs.readFileSync(f, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const sections = {}, totals = {};
  let sec = null, head = null;
  for (const l of lines) {
    if (!l.trim()) { sec = null; head = null; continue; }
    const c = splitCsv(l);
    if (/^"[A-Z ]+",$/.test(l.trim())) { sec = c[0]; sections[sec] = []; head = null; continue; }
    if (sec && !head) { head = c; continue; }
    if (sec) { sections[sec].push(Object.fromEntries(head.map((k, i) => [k, c[i]]))); continue; }
    if (c.length >= 2 && /^\$|^\(?\$/.test(c[1])) totals[c[0]] = cents(c[1]);
  }
  return { url: u, sections, totals };
}
const FAILF = path.join(DIR, 'archive', 'failed.json');
const fails = fs.existsSync(FAILF) ? JSON.parse(fs.readFileSync(FAILF, 'utf8')) : {};
// the totals the agency's page lists beside a statement (used only when the statement's export is unavailable)
const pageStatement = u => {
  const a = u.amts, T = {};
  if (a.length === 6) Object.assign(T, { '* Cash on hand in fund as of January 1': a[0], '* Cash on hand in fund at end of reporting period': a[1], 'Total of all received of $200 or less': a[2], 'Total of all expenditures made of $200 or less': a[3], 'Total of all received greater than $200': a[4], 'Total of all expenditures made greater than $200': a[5] });
  else if (a.length === 2 && u.grid === 'building') Object.assign(T, { '* Cash on hand in fund as of January 1': a[0], '* Cash on hand in fund at end of reporting period': a[1] });
  else if (a.length === 1 && u.grid === 'regular') T['Total of all received greater than $200'] = a[0];
  return { url: `${ARCH}ShowCommittee.aspx?cid=${u.cid}&did=${u.did}&yr=${u.yr}` + (u.dtid ? `&dtid=${u.dtid}` : ''), sections: {}, totals: T, fromPage: true };
};
const tot = (T, re) => { const k = Object.keys(T).find(k => re.test(k)); return k == null ? null : T[k]; };
const archItems = sec => (sec || []).map(x => ({ name: x.Name, amt: cents(x.Amount), date: x.TransactionDate, purpose: x.Purpose || null, where: [x.AddressCity, x.AddressStateID].map(v => String(v || '').trim()).filter(Boolean).join(', '), emp: [x.EmployerName, x.Occupation].map(v => String(v || '').trim()).filter(Boolean).join(' / '), kind: kindOf(x.NameType) }));

// ---- CFRS --------------------------------------------------------------------------------------------------------------
function statement(f) {
  const t = execFileSync('pdftotext', ['-raw', '-f', '1', '-l', '3', f, '-'], { encoding: 'utf8', windowsHide: true });
  const g = (re, opt) => { const m = re.exec(t); if (!m) { if (opt) return null; throw new Error(`${path.basename(f)}: no ${re}`); } return m[1] === 'Not Required' ? null : cents(m[1]); };
  return {
    period: (/This is Report Period\s+(\d\d\/\d\d\/\d{4}) - (\d\d\/\d\d\/\d{4})/.exec(t) || []).slice(1).map(d => d.replace(/(\d\d)\/(\d\d)\/(\d{4})/, '$3-$1-$2')),
    contributions: g(/^Contributions (\$[\d,.]+)$/m), reimb: g(/Reimbursement of Expenditure\s+\(Section 4\)\s+(\$[\d,.]+)/), receipts: g(/^Total Receipts (\$[\d,.]+)$/m),
    inkind: g(/^In-Kind Contributions (\$[\d,.]+)$/m), expenditures: g(/^Total Expenditures (\$[\d,.]+)$/m, true),
    cats: ['Advertising', 'Campaign Loan Repayment', 'Miscellaneous', 'Operations', 'Travel'].map(k => g(new RegExp(`^${k} (\\$[\\d,.]+)$`, 'm'), true)),
    start: g(/^Starting Balance (\(?\$[\d,.]+\)?|Not Required)$/m, true), end: g(/^Ending Balance (\(?\$[\d,.]+\)?|Not Required)$/m, true),
  };
}
async function bulk(downloads, type, y) {
  const d = downloads.find(x => x.dataType === type && x.year === String(y)); if (!d) throw new Error(`no ${type} download for ${y}`);
  const f = await cached(`cfrs/${path.basename(d.s3ReportFilePath)}`, async () => { const u = (await post('/AccessReport/getDataDownloadfile/' + d.id)).fileUrl; return Buffer.from(await (await fetch(u)).arrayBuffer()); });
  const rows = L.csv(L.text(f)).filter(r => r.length > 5); const h = rows.shift();
  return rows.map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}
const pdfOf = async barcode => cached(`statements/${barcode}.pdf`, async () => { const j = await (await fetch(DOC + barcode, { headers: HDR })).json(); if (!j.isSuccess) throw new Error('document ' + barcode); return Buffer.from(j.responseData.base64Data, 'base64'); });

// ---- contributor / payee tables ------------------------------------------------------------------------------------
function table(items) { // items: {name, amt, where, emp, kind}
  const m = new Map();
  for (const x of items) {
    const n = String(x.name || '').replace(/\s+/g, ' ').trim(); if (!n) continue;
    const e = m.get(n) || { amt: 0, n: 0, where: new Set(), emp: new Set() };
    e.amt += x.amt; e.n++; if (x.where) e.where.add(x.where); if (x.emp) e.emp.add(x.emp); m.set(n, e);
  }
  return [...m].sort((a, b) => b[1].amt - a[1].amt).map(([n, e]) => [n, $(e.amt), e.n, [...e.where].join('; ') || null, [...e.emp].join('; ') || null]);
}
function payeeTable(items) { // {name, amt, purpose}
  const m = new Map();
  for (const x of items) {
    const n = String(x.name || '').replace(/\s+/g, ' ').trim(); if (!n) continue;
    const e = m.get(n) || { amt: 0, n: 0, p: new Map() }; e.amt += x.amt; e.n++; if (x.purpose) e.p.set(x.purpose, (e.p.get(x.purpose) || 0) + 1); m.set(n, e);
  }
  return [...m].sort((a, b) => b[1].amt - a[1].amt).map(([n, e]) => [n, $(e.amt), e.n, [...e.p].sort((a, b) => b[1] - a[1]).map(p => p[0]).join('; ') || null]);
}
const kindsOf = items => { const k = { individual: 0, committee: 0, party: 0, self: 0, other: 0 }; for (const x of items) k[x.kind] += x.amt; return Object.fromEntries(Object.entries(k).map(([a, v]) => [a, $(v)])); };

async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [], notes = [];
  let seq = 0;
  const link = (office, district, last, first) => {
    const hits = roster.filter(p => OFFICE[p.office] === office && (!/^State (Rep|Sen)/.test(office) || +p.district === +district)).filter(p => {
      const w = norm(p.name).replace(/,/g, '').split(' '), pl = w[w.length - 1], pf = w[0];
      return last.split(' ').includes(pl) && (first === pf || NICK[pf] === first || NICK[first] === pf || (!!NICK[first] && NICK[first] === NICK[pf]));
    });
    return hits.length === 1 ? hits[0] : null;
  };

  // ---- CFRS, 2025 onward: every registered committee --------------------------------------------------------------
  const committees = (await post('/Committee/getPublicCandidatesCommitteeDataList', { pageNumber: 1, pageSize: 10000 })).data;
  const reports = (await post('/AccessReport/getAllFiledReportDataListForPublic', { pageNumber: 1, pageSize: 10000 })).data;
  const downloads = (await post('/AccessReport/getDataDownloadDataList', { pageNumber: 1, pageSize: 100 })).data;
  const contrib = [], expend = [];
  for (const y of [2025, 2026]) {
    for (const x of await bulk(downloads, 'Contributions', y)) contrib.push({ reg: x.RegistrantID, cat: x.TransactionCategory, date: x.TransactionDate, amt: cents(x.TransactionAmount), type: x.ContributorPayeeType, name: x.ContributorPayeeName, where: ADDR(x.ContributorAddress), emp: String(x.EmployerName || '').trim() });
    for (const x of await bulk(downloads, 'Expenditures', y)) expend.push({ reg: x.RegistrantID, type: x.ExpenditureType, date: x.TransactionDate, amt: cents(x.TransactionAmount), name: x.RecipientName, purpose: String(x.ExpenditurePurpose || '').trim() });
  }
  // Independent Expenditure Statements are PDFs only: read every one
  const iePdfs = reports.filter(r => r.reportFormType === 'Independent Expenditure Report');
  for (const r of iePdfs) await pdfOf(r.documentBarCode);
  const ieOut = path.join(DIR, 'ie-statements.json');
  if (!fs.existsSync(ieOut) || fs.statSync(ieOut).mtimeMs < Math.max(...iePdfs.map(r => fs.statSync(path.join(DIR, 'statements', r.documentBarCode + '.pdf')).mtimeMs))) {
    execFileSync('python', ['-I', path.join(__dirname, 'ND_ie.py'), ieOut, ...iePdfs.map(r => path.join(DIR, 'statements', r.documentBarCode + '.pdf'))], { windowsHide: true, stdio: 'ignore' });
  }
  const ieRows = JSON.parse(fs.readFileSync(ieOut, 'utf8'));
  const cfrsNames = new Set();
  for (const c of committees) {
    const isCand = /^Candidate/.test(c.orgType), isIE = /^Independent/.test(c.orgType);
    const display = (isCand ? c.candidateName : c.orgName).replace(/^(Mr|Mrs|Ms|Dr|Hon)\.? /, '');
    cfrsNames.add(nname(display)); cfrsNames.add(nname(c.orgName)); cfrsNames.add(nname(c.candidateName));
    const district = c.district ? String(c.district).replace(/^District /, '') : null;
    let p = null;
    if (isCand) { const [lastRaw, firstRaw = ''] = norm(c.candidateName).split(',').map(v => v.trim()); p = link(c.office, district, lastRaw, firstRaw.split(' ')[0]); }
    const who = p ? p.id : display;
    const type = [c.orgType, c.orgSubType].filter(Boolean).join(' - ');
    const mine = reports.filter(r => r.orgID === c.orgID);
    const head = { name: display, office: c.office || null, district, party: c.party || null, committee: c.orgName || null, id: p ? p.id : null, type };
    let made = 0;
    const push = f => { filers.push({ ...head, ...f }); made++; };

    if (isIE) {
      const byYear = new Map();
      for (const r of mine.filter(r => r.reportFormType === 'Independent Expenditure Report')) { const y = +r.startDate.slice(0, 4); (byYear.get(y) || byYear.set(y, []).get(y)).push(r); }
      for (const [y, rs] of [...byYear].sort()) {
        const items = [];
        for (const r of rs) for (const x of ieRows[r.documentBarCode] || []) if (!x.deleted) {
          const ls = x.lines || []; let k = ls.findIndex((l, i) => i > 0 && (/^(P\.?\s?O\.?\s|box\s|\d)/i.test(l) || /^,/.test(l) || /\b[A-Z]{2}\s+\d{5}/.test(l))); if (k < 0) k = 1;
          items.push({ name: ls.slice(0, k).join(' '), amt: x.amount, purpose: x.target || null });
        }
        const rec = 'cfrs:' + (++seq);
        push({ rec, cycle: String(y), from: rs.map(r => r.startDate.slice(0, 10)).sort()[0], to: rs.map(r => r.endDate.slice(0, 10)).sort().pop(), statement: `${rs.length} Independent Expenditure Statement${rs.length > 1 ? 's' : ''}`,
          raised: null, spent: $(sum(items, x => x.amt)), cash: null, top: [], contributors: null, payees: payeeTable(items), kinds: null,
          src: { url: 'https://cfrs.sos.nd.gov/public/accessreports', label: `ND SOS CFRS: ${c.orgName} (registrant ${c.entityId}), ${rs.length} Independent Expenditure Statements ${y}` } });
      }
    } else {
      const jobs = []; // [year, report, kind]
      for (const y of [2025, 2026]) {
        const stmts = mine.filter(r => r.reportFormType === 'Campaign Financial Statement' && r.reportFileName.startsWith(y + ' '));
        const pick = re => stmts.filter(r => re.test(r.reportFileName)).sort((a, b) => b.reportVersionID - a.reportVersionID || b.reportID - a.reportID)[0];
        const main = pick(/^\d{4} Year End Report$/) || pick(/^\d{4} Pre-General Report$/) || pick(/^\d{4} Pre-Primary Report$/);
        if (main) jobs.push([y, main, 'main']);
        for (const r of stmts) if (!/^\d{4} (Year End|Pre-General|Pre-Primary) Report$/.test(r.reportFileName) && r.reportID === (stmts.filter(x => x.reportFileName === r.reportFileName).sort((a, b) => b.reportVersionID - a.reportVersionID || b.reportID - a.reportID)[0] || {}).reportID) jobs.push([y, r, 'extra']);
      }
      // a registrant with bulk-download transactions in a year but no statement for it (e.g. only 48-hour reports)
      for (const y of [2025, 2026]) {
        if (jobs.some(j => j[0] === y && j[2] === 'main')) continue;
        const tx = contrib.filter(x => x.reg === c.entityId && x.date.slice(0, 4) === String(y)), ex = expend.filter(x => x.reg === c.entityId && x.date.slice(0, 4) === String(y));
        if (!tx.length && !ex.length) continue;
        const items = tx.filter(x => x.cat === 'Monetary' || x.cat === 'In-Kind' || x.cat === 'Reimbursement of Expenditure'), contributors = table(items), pay = ex.filter(x => /^Itemized/.test(x.type));
        push({
          rec: 'cfrs:' + (++seq), cycle: String(y), from: `${y}-01-01`, to: [...tx, ...ex].map(x => x.date).sort().pop(), statement: 'bulk-download transactions (no statement on file for the year)',
          raised: tx.length ? $(sum(tx.filter(x => x.cat !== 'In-Kind'), x => x.amt)) : null, spent: null, cash: null, unitemized: $(sum(tx.filter(x => /^Total/.test(x.cat)), x => x.amt)),
          top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: ex.length ? payeeTable(pay) : null, kinds: kindsOf(items),
          src: { url: 'https://cfrs.sos.nd.gov/public/accessreports', label: `ND SOS CFRS data download: ${c.orgName || display} (registrant ${c.entityId}), ${y} transactions` },
        });
      }
      for (const [y, r, kind] of jobs) {
        const [from, to0] = [r.startDate.slice(0, 10), r.endDate.slice(0, 10)];
        if (!r.documentBarCode) { // the filed-report list gives this report no document: its figures are the bulk-download transactions in its period
          const tx = contrib.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to0), ex = expend.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to0);
          const items = tx.filter(x => x.cat === 'Monetary' || x.cat === 'In-Kind' || x.cat === 'Reimbursement of Expenditure'), contributors = table(items);
          push({
            rec: 'cfrs:' + (++seq), cycle: String(y), from, to: to0, statement: `${r.reportFileName} (${r.reportStatus}; no statement document listed)`,
            raised: $(sum(tx.filter(x => x.cat !== 'In-Kind'), x => x.amt)), spent: null, cash: null, unitemized: $(sum(tx.filter(x => /^Total/.test(x.cat)), x => x.amt)),
            top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: ex.length ? payeeTable(ex.filter(x => /^Itemized/.test(x.type))) : null, kinds: kindsOf(items),
            src: { url: 'https://cfrs.sos.nd.gov/public/accessreports', label: `ND SOS CFRS: ${c.orgName || display} (registrant ${c.entityId}), ${r.reportFileName}` },
          });
          continue;
        }
        const s = statement(await pdfOf(r.documentBarCode));
        const rec = 'cfrs:' + (++seq);
        const ye = /Year End/.test(r.reportFileName);
        const tag = `${c.orgName || display} ${r.reportFileName} (${r.reportStatus}, ${from}..${to0}, document ${r.documentBarCode})`;
        const ck = (what, ours, official) => checks.push({ who, rec, what: `${tag}: ${what}`, ours, official });
        ck('statement period = the filed-report list period', s.period.join('..'), `${from}..${to0}`);
        const tx = contrib.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to0);
        const late = kind === 'main' && y === 2026 ? contrib.filter(x => x.reg === c.entityId && x.date > to0 && x.date.slice(0, 4) === String(y)) : [];
        const ex = expend.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to0);
        ck('bulk-download contributions dated in the period (itemized, lump sums, reimbursements) = stated Total Receipts', $(sum(tx.filter(x => x.cat !== 'In-Kind'), x => x.amt)), $(s.receipts));
        ck('bulk-download in-kind contributions dated in the period = stated In-Kind Contributions', $(sum(tx.filter(x => x.cat === 'In-Kind'), x => x.amt)), $(s.inkind));
        ck('Contributions + Reimbursement of Expenditure = Total Receipts', $(s.contributions + s.reimb), $(s.receipts));
        if (ye) {
          if (s.expenditures == null || s.cats.some(v => v == null)) { ck('Year-End statement carries expenditure lines', 'missing', 'stated'); }
          else {
            ck('expenditure categories = Total Expenditures', $(sum(s.cats, x => x)), $(s.expenditures));
            ck('bulk-download expenditures dated in the period = stated Total Expenditures', $(sum(ex, x => x.amt)), $(s.expenditures));
          }
          if (s.start != null && s.end != null && s.expenditures != null) ck('starting balance + receipts − expenditures = ending balance', $(s.start + s.receipts - s.expenditures), $(s.end));
        }
        const isItem = x => x.cat === 'Monetary' || x.cat === 'In-Kind' || x.cat === 'Reimbursement of Expenditure';
        const items = [...tx, ...late].filter(isItem);
        const contributors = table(items);
        const pay = ex.filter(x => /^Itemized/.test(x.type));
        const lateAmt = sum(late.filter(x => x.cat !== 'In-Kind'), x => x.amt), lastLate = late.map(x => x.date).sort().pop();
        push({
          rec, cycle: String(y), from, to: lastLate && lastLate > to0 ? lastLate : to0, statement: `${r.reportFileName} (${r.reportStatus})${late.length ? `; ${late.length} contributions in 48-hour reports through ${lastLate}` : ''}`,
          raised: $(s.receipts + lateAmt), spent: ye ? $(s.expenditures) : null, cash: ye && s.end != null ? $(s.end) : null,
          unitemized: $(sum([...tx, ...late].filter(x => /^Total/.test(x.cat)), x => x.amt)),
          top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: ex.length ? payeeTable(pay) : null, spentUnitemized: ex.length ? $(sum(ex.filter(x => /^Lumpsum/.test(x.type)), x => x.amt)) : null,
          kinds: kindsOf(items),
          src: { url: 'https://cfrs.sos.nd.gov/public/accessreports', label: `ND SOS CFRS: ${c.orgName || display} (registrant ${c.entityId}), ${r.reportFileName}` },
        });
      }
    }
    if (!made) push({ cycle: String(Math.max(2025, c.registrationYear)), from: null, to: null, statement: null, raised: null, spent: null, cash: null, top: [], contributors: null, payees: null, kinds: null, src: { url: 'https://cfrs.sos.nd.gov/public/home', label: `ND SOS CFRS: ${c.orgName || display} (registrant ${c.entityId}), registration` } });
  }
  console.log('CFRS', committees.length, 'registrants,', filers.length, 'records');

  // ---- archive, 2016-2025 -----------------------------------------------------------------------------------------
  let regCount = 0;
  const deferred = [];
  for (const y of ARCH_YEARS) {
    const regs = new Map();
    for (const kind of ['cand', 'comm', 'ie', 'party']) for (const r of await archList(kind, y)) if (!regs.has(r.cid)) regs.set(r.cid, r);
    // 2025 registrants already in CFRS (by name) are shown there
    const todo = [...regs.values()].filter(r => y < 2025 || !cfrsNames.has(nname(r.name)));
    let done;
    for (let pass = 0; pass < 3; pass++) {
    deferred.length = 0;
    done = await pool(todo, +process.env.CONC || 12, async r => {
      const c = await archCommittee(r.cid, y);
      const regular = c.stmts.filter(s => s.grid === 'regular' && [1, 2, 4].includes(s.dtid)).sort((a, b) => b.dtid - a.dtid || b.did - a.did);
      const conv = c.stmts.filter(s => s.grid === 'convention').sort((a, b) => b.did - a.did);
      const bld = c.stmts.filter(s => s.grid === 'building').sort((a, b) => b.did - a.did);
      const ies = c.stmts.filter(s => s.grid === 'ie').sort((a, b) => a.did - b.did);
      const out = { r, c, regular: null, conv: null, bld: null, ies: [] };
      // The agency's site cannot export some statements (its page answers with an error). A statement whose export fails twice,
      // 30 s apart (each with its own retries), is remembered in archive/failed.json as unavailable: the next statement in line
      // is used, or, if none, the totals the agency's page lists for it.
      const attempt = async cands => {
        for (const u of cands.filter(x => x.dtid === cands[0].dtid)) { // an amendment of the same statement may stand in; an earlier statement may not
          if (fails[u.did]) continue;
          try { return { use: u, s: await archStatement(u) }; } catch (e) { if (e.outOfTime) throw e; deferred.push(u); return null; }
        }
        return cands.length ? { use: cands[0], s: pageStatement(cands[0]) } : null;
      };
      out.regular = await attempt(regular); out.conv = await attempt(conv); out.bld = await attempt(bld);
      for (const u of ies) out.ies.push(await attempt([u]));
      return out;
    });
    if (!deferred.length) break;
    // exports that failed under load are tried again one at a time; any that still fail are recorded as unavailable
    for (const u of deferred) {
      let err = null;
      for (let k = 0; k < 3 && (k === 0 || err); k++) { err = null; try { await archStatement(u); } catch (e) { if (e.outOfTime) throw e; err = e; await new Promise(f => setTimeout(f, 5000)); } }
      if (err) { fails[u.did] = String(err.message).slice(0, 120); fs.writeFileSync(FAILF, JSON.stringify(fails)); }
    }
    }
    if (deferred.length) throw new Error('statement exports still failing after retries: ' + deferred.map(u => u.did).join(', '));
    console.log('archive', y, regs.size, 'registrants,', todo.length, 'read;', Object.keys(fails).length, 'statements unavailable so far');
    for (const d of done) {
      regCount++;
      const { r, c } = d;
      const isCand = r.kind === 'cand';
      let nm = r.name || r.committee, p = null;
      if (isCand) { const [last, first = ''] = norm(nm).split(',').map(v => v.trim()); p = link(r.office, r.district, last, first.split(' ')[0]); }
      const who = p ? p.id : nm;
      const head = {
        name: nm, office: isCand ? r.office : null, district: isCand ? (/^State (Rep|Sen)/.test(r.office) ? String(+r.district) : (r.district && r.district !== 'Statewide' ? r.district : null)) : null,
        party: isCand ? c.party : r.kind === 'party' ? nm : null, committee: isCand ? (r.committee || null) : nm, id: p ? p.id : null, type: r.kind === 'party' ? (c.type || r.type) : r.type,
      };
      const srcOf = (s, what) => ({ url: s.url, label: `ND SOS Campaign Finance Archive: ${head.committee || nm}, ${y} ${what} (committee ${r.cid})` });
      const lab = u => ({ 1: 'Pre-Primary', 2: 'Pre-General', 4: 'Year-End' }[u.dtid]);
      let made = 0;

      // the Pre-Primary / Pre-General / Year-End record
      const stmtRecord = (u, s, label, o) => {
        const rec = 'arch:' + (++seq);
        const T = s.totals, tag = `${head.committee || nm} ${y} ${label} statement (disclosure ${u.did})`;
        const ck = (what, ours, official) => checks.push({ who, rec, what: `${tag}: ${what}`, ours, official });
        const cSmall = tot(T, /received of \$200 or less/), cBig = tot(T, /received greater than \$200/), eSmall = tot(T, /expenditures made of \$200 or less/), eBig = tot(T, /expenditures made greater than \$200/);
        const items = archItems(s.sections.CONTRIBUTIONS || s.sections.REVENUE || s.sections.DONATIONS);
        const exItems = archItems(s.sections.EXPENDITURES);
        if (s.fromPage) ck('export of the statement is unavailable from the agency site; the totals its page lists are shown','export unavailable', 'listed totals only');
        if (cBig != null && !s.fromPage) ck(`itemized contributions on the statement = stated total of contributions over $200`, $(sum(items, x => x.amt)), $(cBig));
        if (eBig != null && !s.fromPage) ck(`itemized expenditures on the statement = stated total of expenditures over $200`, $(sum(exItems, x => x.amt)), $(eBig));
        const cats = ['Advertising Expenditure', 'Campaign Loan Repay Expenditure', 'Operations Expenditure', 'Travel Expenditure', 'Miscellaneous Expenditure'];
        const hasCats = cats.every(k => T[k] != null);
        const startCash = tot(T, /as of January 1/), endCash = tot(T, /at end of reporting period/);
        const spentStated = eBig != null ? (eSmall || 0) + eBig : null;
        const spent = spentStated != null ? spentStated : (o.ye && hasCats ? sum(cats, k => T[k]) : null);
        const raised = cBig != null ? (cSmall != null ? cSmall + cBig : null) : null;
        if (startCash != null && endCash != null && raised != null && spent != null) ck('cash on hand at start + contributions − expenditures = cash on hand at end', $(startCash + raised - spent), $(endCash));
        const contributors = table(items);
        filers.push({
          ...head, rec, cycle: String(y), from: `${y}-01-01`, to: o.ye ? `${y}-12-31` : null, statement: label + (u.title === 'Amended' ? ' (amended)' : ''),
          raised: raised != null ? $(raised) : null, over200: cBig != null ? $(cBig) : null, unitemized: cSmall != null ? $(cSmall) : null, spent: spent != null ? $(spent) : null, cash: endCash != null ? $(endCash) : null,
          top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: exItems.length ? payeeTable(exItems) : null, kinds: kindsOf(items),
          src: srcOf(s, label + ' statement'),
        });
        made++;
      };
      if (d.regular) stmtRecord(d.regular.use, d.regular.s, lab(d.regular.use), { ye: d.regular.use.dtid === 4 });
      if (d.conv) stmtRecord(d.conv.use, d.conv.s, d.conv.use.title === 'Amended' ? 'Convention (amended)' : d.conv.use.title, { ye: /Year/.test(d.conv.use.title) });
      if (d.bld) {
        // building fund: donations and a cash balance
        const { use: u, s } = d.bld, T = s.totals, rec = 'arch:' + (++seq), tag = `${head.committee || nm} ${y} Building Fund statement (disclosure ${u.did})`;
        const items = archItems(s.sections.DONATIONS), exItems = archItems(s.sections.EXPENDITURES);
        const st = tot(T, /as of January 1/), en = tot(T, /at end of reporting period/);
        if (s.fromPage) checks.push({ who, rec, what: `${tag}: export of the statement is unavailable from the agency site; the balances its page lists are shown`, ours: 'export unavailable', official: 'listed totals only' });
        else if (st != null && en != null) checks.push({ who, rec, what: `${tag}: cash at start + donations − expenditures = cash at end`, ours: $(st + sum(items, x => x.amt) - sum(exItems, x => x.amt)), official: $(en) });
        const contributors = table(items);
        filers.push({ ...head, rec, cycle: String(y), from: `${y}-01-01`, to: `${y}-12-31`, statement: 'Building Fund statement', raised: s.fromPage ? null : $(sum(items, x => x.amt)), spent: exItems.length ? $(sum(exItems, x => x.amt)) : null, cash: en != null ? $(en) : null,
          top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: exItems.length ? payeeTable(exItems) : null, kinds: kindsOf(items), src: srcOf(s, 'Building Fund statement') });
        made++;
      }
      if (d.ies.length) {
        // independent expenditure filer: every statement on its page for the year (an amended statement's original has no page of its own)
        const rec = 'arch:' + (++seq), items = [];
        for (const { use: u, s } of d.ies) {
          const ex = archItems(s.sections.EXPENDITURES); items.push(...ex);
          const what = `${head.committee || nm} ${y} Independent Expenditure statement (disclosure ${u.did})`;
          if (s.fromPage) checks.push({ who, rec, what: `${what}: export of the statement is unavailable from the agency site; its stated total ${$(u.amts[0])} is in the year's spent`, ours: 'export unavailable', official: 'listed totals only' });
          else checks.push({ who, rec, what: `${what}: itemized expenditures = stated statement total of IE made`, ours: $(sum(ex, x => x.amt)), official: $(u.amts[0]) });
        }
        const last = d.ies[d.ies.length - 1].use;
        checks.push({ who, rec, what: `${head.committee || nm} ${y}: sum of the listed Independent Expenditure statements = stated year-to-date total of IE made (disclosure ${last.did})`, ours: $(sum(d.ies, x => x.use.amts[0])), official: $(last.amts[1]) });
        filers.push({ ...head, rec, cycle: String(y), from: `${y}-01-01`, to: `${y}-12-31`, statement: `${d.ies.length} Independent Expenditure statement${d.ies.length > 1 ? 's' : ''}`, raised: null, spent: $(last.amts[1]), cash: null, top: [], contributors: null,
          payees: payeeTable(items), kinds: null, src: srcOf(d.ies[0].s, 'Independent Expenditure statements') });
        made++;
      }
      if (!made) filers.push({ ...head, rec: 'arch:' + (++seq), cycle: String(y), from: null, to: null, statement: null, raised: null, spent: null, cash: null, top: [], contributors: null, payees: null, kinds: null,
        src: { url: `${ARCH}showcommittee.aspx?cid=${r.cid}&yr=${y}`, label: `ND SOS Campaign Finance Archive: ${head.committee || nm}, ${y} registration (committee ${r.cid})` } });
    }
  }
  console.log('archive registrations read', regCount);

  notes.push('2016-2025 archive statements itemize contributions over $200. Depending on the statement form they state the total over $200 (over200), the total of $200 or less (unitemized; raised = both), expenditures by category for candidate committees (spent), itemized expenditures over $200 for committees, parties and independent expenditure filers (payees), and cash on hand at the end of the period (cash).');
  notes.push('Statements filed before a Year-End statement cover the year through their report date; a Year-End statement covers the whole year. Party Convention and Building Fund statements, and independent expenditure filers, are separate records.');
  notes.push('CFRS statements (2025 on) itemize contributions and expenditures over $200 in the bulk downloads; contributions of $200 or less are stated as lump sums (unitemized). Independent Expenditure Statements are PDFs: each line struck through in an amended filing is left out of the totals.');
  const linked = new Set(filers.filter(f => f.id).map(f => f.id));
  console.log('linked officeholders', linked.size, 'of', roster.length, '; records', filers.length);
  L.write(ST, {
    authority: 'North Dakota Secretary of State', cycle: 'reporting years 2016-2026 (calendar years)',
    sources: [
      { label: 'ND SOS Campaign Finance Archive (reporting years through 2025): candidates, committees, independent expenditure filers, political parties and their statements', url: 'https://cf.sos.nd.gov/search/cfsearch.aspx' },
      { label: 'ND SOS CFRS: committees, filed reports and Campaign Financial Statements', url: 'https://cfrs.sos.nd.gov/public/home' },
      { label: 'ND SOS CFRS data download: contributions and expenditures 2025 and 2026', url: 'https://cfrs.sos.nd.gov/public/accessreports' },
    ],
    filers, checks, notes,
  });
}
main().catch(e => { console.error(e.outOfTime ? e.message : e); process.exit(e.outOfTime ? 3 : 1); });
