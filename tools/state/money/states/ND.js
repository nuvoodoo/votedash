'use strict';
// North Dakota — Secretary of State. Two official systems:
//  * Campaign Finance Archive (cf.sos.nd.gov/search): reporting years through 2024. Per year, the list of registered
//    candidate committees (office, district, committee id), and per committee its Pre-Primary / Pre-General / Year-End
//    statements, each exportable as filed: itemized contributions over $200, the total of contributions of $200 or less,
//    the total over $200, and expenditures by category (Advertising, Campaign Loan Repay, Operations, Travel,
//    Miscellaneous). The archive itemizes no expenditures and states no balance.
//  * Campaign Finance Reporting System (CFRS, cfrs.sos.nd.gov): 2025 year-end reports onward. Candidate committees,
//    filed reports, each Campaign Financial Statement as filed (PDF), and the bulk contributions and expenditures
//    downloads by year.
// ND reports by calendar year: each statement covers Jan 1 of the reporting year through its report date, and the
// Year-End statement covers the whole year. One record per candidate committee per reporting year (2016 on), built
// from the latest statement that year (Year-End, else Pre-General, else Pre-Primary; the newest amendment).
// raised = the statement's contributions (archive: $200 or less + over $200; CFRS: Total Receipts).
// spent = Year-End expenditures (statements before the Year-End carry no expenditures); cash = CFRS ending balance
// where stated. contributors = itemized contributions on that statement (archive) / in the bulk download dated in the
// statement period (CFRS), summed per contributor. payees = CFRS itemized expenditures in the period.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'ND';
const API = 'https://cfrs.sos.nd.gov/api/Public-Service';
const DOC = 'https://cfrs.sos.nd.gov/api/Common-Service/Document/retrieveDocument/';
const ARCH = 'https://cf.sos.nd.gov/search/';
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024];
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ND.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const HDR = { 'User-Agent': UA };

const cents = v => { const s = String(v).trim(), neg = /^\(.*\)$/.test(s) || /^-/.test(s); const n = L.num(s.replace(/[$()\-]/g, '')); return Number.isFinite(n) ? (neg ? -1 : 1) * Math.round(n * 100) : NaN; };
const $ = c => c / 100;
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^(mr|mrs|ms|dr|hon)\.? /, '').replace(/[^a-z ,]/g, ' ').replace(/\s+/g, ' ').trim();
const ent = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const html2text = s => ent(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const cached = async (name, fn) => { const f = path.join(DIR, name); if (fs.existsSync(f) && fs.statSync(f).size) return f; const b = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return f; };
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
    } catch (e) { if (e.errorPage || i >= 3) throw e; await new Promise(r => setTimeout(r, 3000 * (i + 1))); }
  }
}
const fields = html => { const f = {}; for (const m of html.matchAll(/<input[^>]*>/g)) { const n = /name="([^"]+)"/.exec(m[0]), v = /value="([^"]*)"/.exec(m[0]), t = /type="([^"]+)"/.exec(m[0]); if (n && (!t || !/button|submit|checkbox|radio|image/.test(t[1]))) f[n[1]] = v ? ent(v[1]) : ''; } return f; };

// every candidate committee registered for a reporting year (Filers > Candidates search, one 1000-row page)
async function archCandidates(y) {
  const f = await cached(`archive/candidates-${y}.html`, async () => {
    const jar = {}, U = ARCH + 'cfsearch.aspx', Y = String(y);
    const base = { 'ctl00$MainContent$rcbxOnlyYear': Y, ctl00_MainContent_rcbxOnlyYear_ClientState: JSON.stringify({ logEntries: [], value: Y, text: Y, enabled: true, checkedIndices: [], checkedItemsTextOverflows: false }) };
    let r = await areq(U, null, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$searchButton', __EVENTARGUMENT: '' }, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$radio3', __EVENTARGUMENT: '', 'ctl00$MainContent$searchCriteria': 'radio3' }, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$searchButton', __EVENTARGUMENT: '', 'ctl00$MainContent$searchCriteria': 'radio3' }, jar);
    r = await areq(U, { ...fields(r.buf.toString()), ...base, __EVENTTARGET: 'ctl00$MainContent$RadGrid3', __EVENTARGUMENT: 'FireCommand:ctl00$MainContent$RadGrid3$ctl00;PageSize;1000', 'ctl00$MainContent$searchCriteria': 'radio3' }, jar);
    return r.buf;
  });
  const html = fs.readFileSync(f, 'utf8');
  const n = +(/Matching Records: (\d+)/.exec(html) || [])[1];
  const rows = [...html.matchAll(/<tr class="rg(?:Alt)?Row" id="ctl00_MainContent_RadGrid3_ctl00__\d+">([\s\S]*?)<\/tr>/g)].map(m => {
    const td = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => html2text(x[1]));
    return { cand: td[0], committee: td[1], type: td[3], office: td[4], district: td[5], year: td[6], cid: td[7] };
  });
  if (!n || rows.length !== n) throw new Error(`archive ${y}: ${rows.length} rows parsed, page says ${n}`);
  for (const r of rows) if (r.year !== String(y) || !/^\d+$/.test(r.cid)) throw new Error(`archive ${y}: bad row ${JSON.stringify(r)}`);
  return rows;
}

// a committee's statements for a year, and the export of the one used
async function archCommittee(cid, y) {
  const f = await cached(`archive/committee/${y}/${cid}.html`, async () => (await areq(`${ARCH}showcommittee.aspx?cid=${cid}&yr=${y}`, null, {})).buf);
  const html = fs.readFileSync(f, 'utf8');
  const g = html.slice(html.indexOf('rgDisclosures1'), html.indexOf('rgDisclosures2'));
  const stmts = [...g.matchAll(/<a title="([^"]+)" href="ShowCommittee\.aspx\?cid=(\d+)&amp;did=(\d+)&amp;yr=(\d+)&amp;dtid=(\d+)#a"/g)].map(m => ({ title: m[1], cid: m[2], did: +m[3], yr: m[4], dtid: +m[5] }));
  const txt = html2text(html);
  const party = (/Political Party (.*?) Running for/.exec(txt) || [])[1] || null;
  const name = (/Reporting Year: \d{4} .*?Candidate\/Incumbent First Name (.*?) Middle Name (.*?) Last Name (.*?) Committee Information/.exec(txt) || []).slice(1);
  return { stmts, party, name };
}
async function archStatement(s) {
  const u = `${ARCH}ShowCommittee.aspx?cid=${s.cid}&did=${s.did}&yr=${s.yr}&dtid=${s.dtid}`;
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

// ---- CFRS --------------------------------------------------------------------------------------------------------------
function statement(f) {
  const t = execFileSync('pdftotext', ['-raw', '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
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

async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [], notes = [];
  const link = (office, district, last, first) => {
    const hits = roster.filter(p => OFFICE[p.office] === office && (!/^State (Rep|Sen)/.test(office) || +p.district === +district)).filter(p => {
      const w = norm(p.name).replace(/,/g, '').split(' '), pl = w[w.length - 1], pf = w[0];
      return last.split(' ').includes(pl) && (first === pf || NICK[pf] === first || NICK[first] === pf || (!!NICK[first] && NICK[first] === NICK[pf]));
    });
    return hits.length === 1 ? hits[0] : null;
  };

  // archive years
  let noStmt = 0;
  for (const y of YEARS) {
    const rows = (await archCandidates(y)).filter(r => /Candidate/.test(r.type));
    const done = await pool(rows, 4, async r => {
      const c = await archCommittee(r.cid, y);
      const use = c.stmts.filter(s => [1, 2, 4].includes(s.dtid)).sort((a, b) => b.dtid - a.dtid || b.did - a.did)[0];
      if (!use) return null;
      return { r, c, use, s: await archStatement(use) };
    });
    console.log('archive', y, rows.length, 'committees,', done.filter(Boolean).length, 'with statements');
    for (const d of done) {
      if (!d) { noStmt++; continue; }
      const { r, c, use, s } = d;
      const T = s.totals, small = T['Total of all contributions received of $200 or less'], big = T['Total of all contributions received greater than $200'];
      // older statements state only the total over $200 (no total of smaller ones, no expenditures)
      if (big == null) throw new Error(`statement ${use.did}: no total of contributions over $200`);
      const items = (s.sections.CONTRIBUTIONS || []).map(x => ({ name: x.Name, amt: cents(x.Amount), date: x.TransactionDate, where: [x.AddressCity, x.AddressStateID].map(v => String(v || '').trim()).filter(Boolean).join(', '), emp: [x.EmployerName, x.Occupation].map(v => String(v || '').trim()).filter(Boolean).join(' / '), kind: kindOf(x.NameType) }));
      if (!r.cand) r.cand = r.committee;
      const [last, first = ''] = norm(r.cand).split(',').map(v => v.trim());
      const p = link(r.office, r.district, last, first.split(' ')[0]);
      const who = p ? p.id : r.cand;
      const kind = { 1: 'Pre-Primary', 2: 'Pre-General', 4: 'Year-End' }[use.dtid];
      const tag = `${r.committee || r.cand} ${y} ${kind} statement (disclosure ${use.did})`;
      checks.push({ who, what: `${tag}: itemized contributions on the statement = stated total of contributions over $200`, ours: $(sum(items, x => x.amt)), official: $(big) });
      checks.push({ who, what: `${tag}: itemized contributions dated in ${y}`, ours: items.filter(x => new RegExp(`/${y}$`).test(x.date)).length, official: items.length });
      const ye = use.dtid === 4;
      const cats = ['Advertising Expenditure', 'Campaign Loan Repay Expenditure', 'Operations Expenditure', 'Travel Expenditure', 'Miscellaneous Expenditure'];
      const hasCats = cats.every(k => T[k] != null);
      if (cats.some(k => T[k] != null) && !hasCats) throw new Error(`statement ${use.did}: some expenditure categories missing`);
      const endCash = T['* Cash on hand in fund at end of reporting period'];
      const kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 }; for (const x of items) kinds[x.kind] += x.amt;
      const contributors = table(items);
      filers.push({
        name: r.cand, office: r.office, district: /^State (Rep|Sen)/.test(r.office) ? String(+r.district) : (r.district && r.district !== 'Statewide' ? r.district : null), party: c.party, committee: r.committee || null, id: p ? p.id : null,
        cycle: String(y), from: `${y}-01-01`, to: null, statement: `${kind}${use.title === 'Amended' ? ' (amended)' : ''}`,
        raised: small != null ? $(small + big) : null, over200: $(big), spent: ye && hasCats ? $(sum(cats, k => T[k])) : null, cash: endCash != null ? $(endCash) : null,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: null,
        kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
        src: { url: s.url, label: `ND SOS Campaign Finance Archive: ${r.committee || r.cand}, ${y} ${kind} statement (committee ${r.cid})` },
      });
    }
  }
  if (noStmt) notes.push(`${noStmt} candidate committee registrations in the 2016-2024 archive have no Pre-Primary, Pre-General or Year-End statement on file for that year; they carry no figures and are not listed.`);

  // CFRS 2025-26
  const committees = (await post('/Committee/getPublicCandidatesCommitteeDataList', { pageNumber: 1, pageSize: 10000 })).data;
  const reports = (await post('/AccessReport/getAllFiledReportDataListForPublic', { pageNumber: 1, pageSize: 10000 })).data;
  const downloads = (await post('/AccessReport/getDataDownloadDataList', { pageNumber: 1, pageSize: 100 })).data;
  const contrib = [], expend = [];
  for (const y of [2025, 2026]) {
    for (const x of await bulk(downloads, 'Contributions', y)) contrib.push({ reg: x.RegistrantID, cat: x.TransactionCategory, date: x.TransactionDate, amt: cents(x.TransactionAmount), type: x.ContributorPayeeType, name: x.ContributorPayeeName, where: ADDR(x.ContributorAddress), emp: String(x.EmployerName || '').trim() });
    for (const x of await bulk(downloads, 'Expenditures', y)) expend.push({ reg: x.RegistrantID, type: x.ExpenditureType, date: x.TransactionDate, amt: cents(x.TransactionAmount), name: x.RecipientName, purpose: String(x.ExpenditurePurpose || '').trim() });
  }
  const cands = committees.filter(c => /^Candidate/.test(c.orgType));
  let noCfrs = 0;
  for (const c of cands) {
    const mine = reports.filter(r => r.orgID === c.orgID && r.reportFormType === 'Campaign Financial Statement');
    const pick = re => mine.filter(r => re.test(r.reportFileName)).sort((a, b) => b.reportVersionID - a.reportVersionID || b.reportID - a.reportID)[0];
    const per = [[2025, pick(/^2025 Year End Report$/)], [2026, pick(/^2026 Year End Report$/) || pick(/^2026 Pre-General Report$/) || pick(/^2026 Pre-Primary Report$/)]].filter(x => x[1]);
    if (!per.length) { noCfrs++; continue; }
    const [lastRaw, firstRaw = ''] = norm(c.candidateName).split(',').map(v => v.trim());
    const district = c.district ? String(c.district).replace(/^District /, '') : null;
    const p = link(c.office, district, lastRaw, firstRaw.split(' ')[0]);
    const display = c.candidateName.replace(/^(Mr|Mrs|Ms|Dr|Hon)\.? /, '');
    const who = p ? p.id : display;
    for (const [y, r] of per) {
      const f = await cached(`statements/${r.documentBarCode}.pdf`, async () => { const j = await (await fetch(DOC + r.documentBarCode, { headers: HDR })).json(); if (!j.isSuccess) throw new Error('document ' + r.documentBarCode); return Buffer.from(j.responseData.base64Data, 'base64'); });
      const s = statement(f);
      const [from, to] = [r.startDate.slice(0, 10), r.endDate.slice(0, 10)];
      if (s.period[0] !== from || s.period[1] !== to) throw new Error(`${r.documentBarCode}: statement period ${s.period} vs list ${from}..${to}`);
      const ye = /Year End/.test(r.reportFileName);
      const tag = `${c.orgName || display} ${r.reportFileName} (${r.reportStatus}, ${from}..${to}, document ${r.documentBarCode})`;
      const tx = contrib.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to);
      const ex = expend.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to);
      checks.push({ who, what: `${tag}: bulk-download contributions dated in the period (itemized, lump sums, reimbursements) = stated Total Receipts`, ours: $(sum(tx.filter(x => x.cat !== 'In-Kind'), x => x.amt)), official: $(s.receipts) });
      checks.push({ who, what: `${tag}: bulk-download in-kind contributions dated in the period = stated In-Kind Contributions`, ours: $(sum(tx.filter(x => x.cat === 'In-Kind'), x => x.amt)), official: $(s.inkind) });
      checks.push({ who, what: `${tag}: Contributions + Reimbursement of Expenditure = Total Receipts`, ours: $(s.contributions + s.reimb), official: $(s.receipts) });
      if (ye) {
        if (s.expenditures == null || s.cats.some(v => v == null)) throw new Error(`${r.documentBarCode}: Year-End without expenditure lines`);
        checks.push({ who, what: `${tag}: expenditure categories = Total Expenditures`, ours: $(sum(s.cats, x => x)), official: $(s.expenditures) });
        checks.push({ who, what: `${tag}: bulk-download expenditures dated in the period = stated Total Expenditures`, ours: $(sum(ex, x => x.amt)), official: $(s.expenditures) });
        if (s.start != null && s.end != null) checks.push({ who, what: `${tag}: starting balance + receipts − expenditures = ending balance`, ours: $(s.start + s.receipts - s.expenditures), official: $(s.end) });
      }
      const items = tx.filter(x => x.cat === 'Monetary' || x.cat === 'In-Kind');
      const kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 }; for (const x of items) kinds[kindOf(x.type)] += x.amt;
      const contributors = table(items);
      const pay = ex.filter(x => /^Itemized/.test(x.type));
      filers.push({
        name: display, office: c.office, district, party: c.party || null, committee: c.orgName || null, id: p ? p.id : null,
        cycle: String(y), from, to, statement: `${r.reportFileName} (${r.reportStatus})`,
        raised: $(s.receipts), spent: ye ? $(s.expenditures) : null, cash: ye && s.end != null ? $(s.end) : null,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: ex.length ? payeeTable(pay) : null,
        kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
        src: { url: 'https://cfrs.sos.nd.gov/public/accessreports', label: `ND SOS CFRS: ${c.orgName || display} (registrant ${c.entityId}), ${r.reportFileName}` },
      });
    }
  }
  if (noCfrs) notes.push(`${noCfrs} CFRS candidate committees have no 2025 Year-End or 2026 Campaign Financial Statement on file.`);
  notes.push('2016-2024 archive statements itemize contributions over $200 only and itemize no expenditures. Depending on the statement form, they state the total of contributions over $200 (over200), the total of contributions of $200 or less (raised = both), expenditures by category (spent), and the cash on hand at the end of the period (cash); a figure the statement does not state is left empty. CFRS statements from 2025 on itemize expenditures.');
  notes.push('Statements filed before a Year-End statement report contributions only; spent is shown for Year-End statements.');
  const linked = new Set(filers.filter(f => f.id).map(f => f.id));
  const un = roster.filter(p => !linked.has(p.id)).map(p => `${p.name} (${p.office} ${p.district || ''})`.trim());
  if (un.length) notes.push(`Officeholders with no linked committee record: ${un.join('; ')}.`);
  console.log('linked officeholders', linked.size, 'of', roster.length);
  L.write(ST, {
    authority: 'North Dakota Secretary of State', cycle: 'reporting years 2016-2026 (calendar years)',
    sources: [
      { label: 'ND SOS Campaign Finance Archive (reporting years through 2024): candidate committees and statements', url: 'https://cf.sos.nd.gov/search/cfsearch.aspx' },
      { label: 'ND SOS CFRS: committees, filed reports and Campaign Financial Statements', url: 'https://cfrs.sos.nd.gov/public/home' },
      { label: 'ND SOS CFRS data download: contributions and expenditures 2025 and 2026', url: 'https://cfrs.sos.nd.gov/public/accessreports' },
    ],
    filers, checks, notes,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
