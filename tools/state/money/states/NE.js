'use strict';
// Nebraska — Nebraska Accountability and Disclosure Commission (NADC), FirstTuesday campaign finance system (nadc-e.nebraska.gov).
// Every candidate committee for a State-jurisdiction office, one record per committee per election year (NADC statements run
// by calendar year: Line 1/10 "election year to date"), 2016 on.
//  - 2021 on (FirstTuesday): totals from each Campaign Statement (NADC Form B-1) PDF the public site renders; contributors and
//    payees from the NADC bulk "Contributions and Loans" / "Expenditures" extracts (by filing year 2021-2026), by transaction date.
//  - 2016-2020 (the previous NADC system): the NADC bulk data download nadc_data.zip (last loaded 2022-07-11): FORMB1
//    statement summaries, FORMB1AB contributions, FORMB1D expenditures, FORMA1CAND offices.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'NE';
const B = 'https://nadc-e.nebraska.gov';
const PS = B + '/PublicSite';
const DIR = path.join(L.RAW, ST);
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster/NE.json');
const CAND_SEARCH = PS + '/SearchPages/Search.aspx?SearchTypeCodeHook=1F26BA5E-71EA-48E4-8D50-C1013E9FE0A7';
const CS = 'ctl00$Content$1f26ba5e-71ea-48e4-8d50-c1013e9fe0a7$Candidate_SearchManager$';

const cents = v => { const s = String(v).trim(); const neg = /^\(.*\)$/.test(s) || s.startsWith('-'); const n = Math.round(Number(s.replace(/[()$,\s-]/g, '')) * 100); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return neg ? -n : n; };
const $ = c => c / 100;
const iso = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(s || '').trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = s => norm(s).split(' ').filter(w => w && !SUFFIX.test(w));
const html2text = h => String(h).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

// ---- a FirstTuesday (ASP.NET WebForms) session: cookie jar, hidden-field postbacks -------------------------------
const jar = {};
const cookie = () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
async function req(url, form, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const h = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Accept-Language': 'en-US' };
      if (cookie()) h.Cookie = cookie();
      if (form) h['Content-Type'] = 'application/x-www-form-urlencoded';
      const r = await fetch(url, { method: form ? 'POST' : 'GET', headers: h, body: form ? new URLSearchParams(form).toString() : undefined, redirect: 'manual' });
      for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0]; const j = kv.indexOf('='); jar[kv.slice(0, j)] = kv.slice(j + 1); }
      if (r.status >= 300 && r.status < 400) return req(new URL(r.headers.get('location'), url).href);
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${url}`);
      const buf = Buffer.from(await r.arrayBuffer());
      return { url, type: r.headers.get('content-type') || '', buf, text: buf.toString('utf8') };
    } catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 2000 * (i + 1))); }
  }
}
const fields = html => {
  const f = {};
  for (const m of html.matchAll(/<input[^>]*>/g)) {
    const n = /name="([^"]+)"/.exec(m[0]), v = /value="([^"]*)"/.exec(m[0]), t = /type="([^"]+)"/.exec(m[0]);
    if (n && (!t || !/button|submit|checkbox|radio|image/.test(t[1]))) f[n[1]] = v ? v[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
  }
  for (const m of html.matchAll(/<select[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) { const s = /<option[^>]*selected="selected"[^>]*value="([^"]*)"/.exec(m[2]) || /<option[^>]*value="([^"]*)"/.exec(m[2]); f[m[1]] = s ? s[1] : ''; }
  return f;
};
const postback = (page, target, extra = {}) => req(page.url, { ...fields(page.text), __EVENTTARGET: target, __EVENTARGUMENT: '', ...extra });
const unviewable = [];
const cached = async (name, make) => { const f = path.join(DIR, name); if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f); const b = await make(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return b; };

// ---- candidate search: every candidate committee registered under a last name ------------------------------------
// every candidate committee whose candidate seeks a State-jurisdiction office (Legislature, statewide offices, Public Service
// Commission, Board of Regents, State Board of Education)
async function search() {
  const html = (await cached(`search/state-jurisdiction-candidates.html`, async () => {
    const p = await req(CAND_SEARCH);
    let r = await postback(p, CS + 'Candidate_SearchButton$ctl01', { [CS + 'Candidate_SearchParams$Manager_OfficeFilter$JurisdictionTypeCodeID$ctl01']: '2' });
    const size = Object.keys(fields(r.text)).find(k => /Search_OutputPageSizeDropDown$/.test(k));
    if (size && /Page\$2/.test(r.text)) r = await postback(r, size, { [size]: '50' });
    let all = r.text;
    for (let n = 2; new RegExp(`Page\\$${n}&`).test(r.text); n++) { r = await postback(r, CS + 'Search_Export$Search_Output$ctl01', { __EVENTARGUMENT: 'Page$' + n }); all += r.text; }
    return Buffer.from(all);
  })).toString();
  const rows = [];
  for (const m of html.matchAll(/<tr>\s*<td>([\s\S]*?)<\/tr>/g)) {
    const td = [...m[1].matchAll(/(?:^|<td>)([\s\S]*?)<\/td>/g)].map(x => x[1]);
    const org = /OrganizationID=(\d+)/.exec(m[1]);
    if (org && td.length >= 7) rows.push({ cand: html2text(td[0]), org: org[1], committee: html2text(td[1]), jur: html2text(td[2]), office: html2text(td[3]), district: html2text(td[4]), election: html2text(td[5]), status: html2text(td[6]) });
  }
  return [...new Map(rows.map(r => [r.org + '|' + r.cand + '|' + r.office + '|' + r.district, r])).values()];
}

// ---- a committee's Campaign Statements (Form B-1) for periods from Jan 1, 2025 on ---------------------------------
const orgUrl = id => `${PS}/SearchPages/OrganizationDetail.aspx?OrganizationID=${id}`;
const cell = s => html2text(s);
function filingRows(html) {
  // the Filing History grid only (the "Filings Due" grid that follows it lists reports not yet filed)
  let t = html.slice(html.indexOf('id="ctl00_Content_dgdFilingHistory"'));
  const due = t.indexOf('id="ctl00_Content_dgdFilingsDue"'); if (due > 0) t = t.slice(0, due);
  return [...t.matchAll(/<tr class="Grid(?:Alternating)?Item">([\s\S]*?)<\/tr>/g)].map(m => {
    const td = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1]);
    const ctl = /dgdFilingHistory\$(ctl\d+)\$lnkFilingHist/.exec(m[1]);
    return { ctl: ctl && ctl[1], desc: cell(td[0]), form: cell(td[1]), begin: iso(cell(td[2])), end: iso(cell(td[3])), filed: iso(cell(td[5])), status: cell(td[7] || '') };
  });
}
async function statements(org) {
  const list = JSON.parse((await cached(`org/${org}-statements.json`, async () => {
    let page = await req(orgUrl(org));
    const size = Object.keys(fields(page.text)).find(k => /dgdFilingHistoryPageSizeDropDown$/.test(k));
    if (size && /dgdFilingHistory&#39;,&#39;Page\$2/.test(page.text)) page = await postback(page, size, { [size]: '50' });
    fs.mkdirSync(path.join(DIR, 'org'), { recursive: true }); fs.writeFileSync(path.join(DIR, `org/${org}.html`), page.text);
    const out = [];
    for (const r of filingRows(page.text).filter(r => /Form B-1\b/.test(r.form) && r.begin >= '2016-01-01')) {
      // a statement the public site lists without a link (status Checked In, not yet viewable) has no PDF to read: recorded in the notes
      if (!r.ctl) { unviewable.push(`org ${org} ${r.desc} ${r.begin}..${r.end} (filed ${r.filed}, status ${r.status})`); continue; }
      const hit = await postback(page, `ctl00$Content$dgdFilingHistory$${r.ctl}$lnkFilingHist`);
      const id = /FilingAmendmentSelect\.aspx\?FilingID=(\d+)/.exec(hit.url);
      if (!id) throw new Error(`org ${org} ${r.desc}: no filing id (landed on ${hit.url})`);
      out.push({ ...r, filingID: id[1] });
    }
    return Buffer.from(JSON.stringify(out));
  })).toString());
  for (const s of list) {
    const meta = JSON.parse((await cached(`filings/${s.filingID}.json`, async () => {
      const page = await req(`${PS}/SearchPages/FilingAmendmentSelect.aspx?FilingID=${s.filingID}`);
      // the newest version: the amendment (or original) with the latest filed time
      const rows = [...page.text.matchAll(/<tr class="Grid(?:Alternating)?Item">([\s\S]*?)<\/tr>/g)].map(m => ({ ctl: (/grdAmendments\$(ctl\d+)\$lnkView/.exec(m[1]) || [])[1], cells: [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => cell(x[1])) })).filter(r => r.ctl);
      const when = r => { const d = new Date(r.cells.find(c => /^[A-Z][a-z]{2} +\d{1,2} \d{4}/.test(c)).replace(/(\d)(AM|PM)$/, '$1 $2')); if (isNaN(d)) throw new Error('filed time in ' + r.cells); return d; };
      const newest = rows.sort((a, b) => when(b) - when(a))[0];
      await postback(page, `ctl00$Content$grdAmendments$${newest.ctl}$lnkView`);
      const pdf = await req(`${PS}/Reports/FetchReportToPDF.aspx`);
      if (!/pdf/i.test(pdf.type) || pdf.buf.slice(0, 4).toString() !== '%PDF') throw new Error(`filing ${s.filingID}: not a PDF`);
      fs.mkdirSync(path.join(DIR, 'filings'), { recursive: true }); fs.writeFileSync(path.join(DIR, `filings/${s.filingID}.pdf`), pdf.buf);
      return Buffer.from(JSON.stringify({ version: newest.cells.join(' | '), versions: rows.length }));
    })).toString());
    Object.assign(s, meta, statement(path.join(DIR, `filings/${s.filingID}.pdf`)));
  }
  return list.sort((a, b) => a.begin.localeCompare(b.begin));
}

// ---- the B-1 summary page: lines 1-29 in form order ---------------------------------------------------------------
const LINES = ['1', '2A', '2B', '2C', '3', '4', 'TC', '5', '6', '7A', '7B', '7C', '7T', '8A', '8B', '8C', '8T', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29'];
function statement(f) {
  const t = execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  const a = t.indexOf('SUMMARY OF RECEIPTS'), b = t.indexOf('29. TOTAL CASH AND CASH EQUIVALENTS');
  if (a < 0 || b < 0) throw new Error('no B-1 summary in ' + f);
  // each summary line is named by its number, its (A)/(B)/(C) part, or its TOTAL label; a line the filer left blank has no amount
  const v = {}; let cur = null;
  for (const l of t.slice(a, t.indexOf('\n', b) + 1).replace(/\f/g, '').split('\n')) {
    const n = /^(\d+)\.\s/.exec(l), part = /\(([ABC])\)\s/.exec(l), amt = /(\(?\$[\d,]+\.\d\d\)?)\s*$/.exec(l);
    let k = null;
    if (n) { cur = n[1]; k = part ? cur + part[1] : cur; }
    else if (part && ['2', '7', '8'].includes(cur)) k = cur + part[1];
    else if (/^TOTAL CASH RECEIVED/.test(l)) k = 'TC';
    else if (/^TOTAL IN-KIND CONTRIBUTIONS/.test(l)) k = '7T';
    else if (/^TOTAL UNPAID PLEDGES/.test(l)) k = '8T';
    if (!k) continue;
    if (k in v) throw new Error(`${f}: summary line ${k} twice`);
    v[k] = amt ? cents(amt[1]) : null;
  }
  const missing = LINES.filter(k => !(k in v)); if (missing.length) throw new Error(`${f}: summary lines missing: ${missing}`);
  const per = /Report for Period beginning (\d+\/\d+\/\d{4}) and ending (\d+\/\d+\/\d{4})/.exec(t);
  const cand = /ITEM 5 CANDIDATE COMMITTEE[\s\S]*?District\n([\s\S]*?)\nNADC Form B-1/.exec(t);
  return { v, pdfBegin: per && iso(per[1]), pdfEnd: per && iso(per[2]), pdfCandidate: cand ? cand[1].replace(/\s+/g, ' ').trim() : '' };
}

// ---- bulk extracts (quoted CSV whose fields may hold line breaks) -------------------------------------------------
function* extract(f) {
  const t = fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
  const lines = t.split('\r\n'); const head = lines[0].slice(1, -1).split('","');
  let acc = null;
  for (const l of lines.slice(1)) {
    acc = acc === null ? l : acc + '\n' + l;
    const parts = acc.startsWith('"') && acc.endsWith('"') && acc.length > 1 ? acc.slice(1, -1).split('","') : [];
    if (parts.length === head.length) { yield Object.fromEntries(head.map((h, i) => [h, parts[i]])); acc = null; }
    else if (parts.length > head.length) throw new Error(`${f}: a row has ${parts.length} fields: ${acc.slice(0, 200)}`);
  }
  if (acc && acc.trim()) throw new Error(`${f}: unterminated row at the end: ${acc.slice(0, 200)}`);
}
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const KIND = t => /^Individual$/i.test(t) ? 'individual' : /Self/i.test(t) ? 'self' : /Party/i.test(t) ? 'party' : /Committee|PAC/i.test(t) ? 'committee' : 'other';
const AGG = /WHO HAVE CONTRIBUTED|WHO WERE PAID|CALENDAR YEAR <|^OTHERS \(NON-INDIVIDUALS\)/i; // the filer's lump line for small givers/payees
const add = (map, key, amt, extra) => { const e = map.get(key) || { a: 0, n: 0, ...extra, p: new Set() }; e.a += amt; e.n++; if (extra && extra.purpose) e.p.add(extra.purpose); map.set(key, e); };
const OFFICE = { 'STATE LEGISLATURE': 'legislature', GOVERNOR: 'Governor', 'LIEUTENANT GOVERNOR': 'Lieutenant Governor', 'ATTORNEY GENERAL': 'Attorney General', 'SECRETARY OF STATE': 'Secretary of State', 'STATE TREASURER': 'State Treasurer', 'AUDITOR OF PUBLIC ACCOUNTS': 'Auditor of Public Accounts', 'PUBLIC SERVICE COMMISSION': 'Public Service Commission', 'STATE BOARD OF EDUCATION': 'State Board of Education' };
const officeOf = o => OFFICE[o] || (/^BOARD OF REGENTS/.test(o) ? 'Board of Regents' : o);
const NICK = { BOB: 'ROBERT', ROB: 'ROBERT', BEN: 'BENJAMIN', DAVE: 'DAVID', DAN: 'DANIEL', STAN: 'STANLEY', MIKE: 'MICHAEL', JIM: 'JAMES', TOM: 'THOMAS', JOE: 'JOSEPH', FRED: 'FREDERICK', BRAD: 'BRADLEY' };

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const sources = [
    { label: 'NADC FirstTuesday candidate search (State jurisdiction) and committee filing histories', url: CAND_SEARCH },
    { label: 'NADC Campaign Statements (Form B-1), as rendered by the public site', url: `${PS}/SearchPages/OrganizationDetail.aspx` },
    { label: 'NADC bulk data: Contributions and Loans / Expenditures extracts by filing year, 2021-2026', url: `${PS}/DataDownload.aspx` },
    { label: 'NADC bulk data download from the previous system (FORMB1, FORMB1AB, FORMB1D, FORMA1CAND; last loaded 2022-07-11)', url: 'https://www.nebraska.gov/nadc_data/nadc_data.zip' },
  ];
  const checks = [], recs = new Map(), notes = [];
  const rec = (key, year, base) => { const k = key + '|' + year; if (!recs.has(k)) recs.set(k, { ...base, cycle: String(year), st: [], contrib: new Map(), pay: new Map(), kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 } }); return recs.get(k); };

  // ---- 2021 on: FirstTuesday committees and statements
  const rows = await search();
  const orgs = new Map(); for (const r of rows) if (r.jur === 'NEBRASKA' && !orgs.has(r.org)) orgs.set(r.org, r);
  let n = 0;
  for (const [org, r] of orgs) {
    const base = { key: 'org' + org, name: r.cand, office: officeOf(r.office), district: r.district || null, party: null, committee: r.committee, org, src: { url: orgUrl(org), label: `NADC committee page: ${r.committee} (entity ${org})` } };
    for (const s of await statements(org)) { const y = +s.begin.slice(0, 4); if (y >= 2021) rec(base.key, y, base).st.push({ ...s, sys: 'new' }); }
    if (++n % 25 === 0) console.log('statements:', n, 'of', orgs.size, 'committees');
  }
  const bases = new Map([...recs.values()].map(r => [r.org, r]));
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) {
    const c = L.unzip(L.get(ST, `${PS}/Docs/BulkDataDownloads/${y}_ContributionLoanExtract.csv.zip`, `${y}_ContributionLoanExtract.csv.zip`))[0];
    for (const x of extract(c)) {
      const b = bases.get(x['Org ID']); if (!b || !/^(Monetary|In-Kind Contribution|Pledge|Earmarked Monetary|Earmarked In-Kind)$/.test(x['Receipt Transaction/Contribution Type'])) continue;
      // a receipt dated before 2021 on a FirstTuesday report (32 rows, mostly mistyped years) counts in the report's filing year
      let yr = +(iso(x['Receipt Date']) || '0').slice(0, 4); if (yr < 2021) yr = y;
      const r = rec(b.key, yr, b), amt = cents(x['Receipt Amount']);
      const nm = [x['Contributor or Source Name (Individual Last Name)'], [x['First Name'], x['Middle Name'], x.Suffix].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      add(r.contrib, nm, amt, { where: [x.City, x.State].filter(v => v && v !== '.').join(', '), work: [x.Employer, x.Occupation].filter(Boolean).join(' / ') });
      r.kinds[KIND(x['Contributor or Transaction Source Type'])] += amt;
    }
    const e = L.unzip(L.get(ST, `${PS}/Docs/BulkDataDownloads/${y}_ExpenditureExtract.csv.zip`, `${y}_ExpenditureExtract.csv.zip`))[0];
    for (const x of extract(e)) {
      const b = bases.get(x['Org ID']); if (!b) continue;
      let yr = +(iso(x['Expenditure Date']) || '0').slice(0, 4); if (yr < 2021) yr = y;
      const nm = [x['Payee or Recipient or In-Kind Contributor Name'], [x['First Name'], x['Middle Name'], x.Suffix].filter(Boolean).join(' ')].filter(Boolean).join(', ') || x['Expenditure Transaction Type'];
      add(rec(b.key, yr, b).pay, nm, cents(x['Expenditure Amount']), { purpose: x.Description || x['Expenditure Transaction Type'] });
    }
  }

  // ---- 2016-2020: the previous system's bulk download
  const leg = L.unzip(L.get(ST, 'https://www.nebraska.gov/nadc_data/nadc_data.zip', 'legacy/nadc_data.zip'));
  const rd = name => fs.readFileSync(leg.find(f => f.toLowerCase().endsWith('/' + name) || f.toLowerCase().endsWith('\\' + name)), 'latin1').split(/\r?\n/).filter(Boolean).map(l => l.split('|'));
  const md = s => iso(s) || '';
  const cand = new Map(); for (const r of rd('forma1cand.txt').slice(1)) { const p = cand.get(r[0]); if (!p || md(r[1]) > md(p[1])) cand.set(r[0], r); }
  const STATE_OFF = /^(LEGISLATURE|GOVERNOR|LIEUTENANT GOVERNOR|SECRETARY OF STATE|ATTORNEY GENERAL|STATE TREASURER|AUDITOR OF PUBLIC ACCOUNTS|PUBLIC SERVICE COMMISSION|BOARD OF REGENTS|STATE BOARD OF EDUCATION)$/;
  const legB1 = new Map();
  for (const r of rd('formb1.txt').slice(1)) {
    if (r[2] !== 'C') continue; const y = +md(r[16]).slice(0, 4); if (y < 2016 || y > 2020) continue;
    const k = r[6] + '|' + md(r[16]) + '|' + md(r[17]); const p = legB1.get(k);
    if (!p || md(r[9]) > md(p[9]) || (md(r[9]) === md(p[9]) && md(r[7]) > md(p[7]))) legB1.set(k, r); // an amended statement replaces the earlier one
  }
  const F = ['1', '2A', '2B', '2C', '3', '4A', '4B', '5', '6', '7A', '7B', '7C', '7D', '8A', '8B', '8C', '8D', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27'];
  const legBase = new Map(); let noOffice = 0;
  for (const r of legB1.values()) {
    const c = cand.get(r[6]); const desc = c ? c[9].trim() : '';
    // a candidate committee with no FORMA1CAND record has no office on file: it ships with office null
    if (c ? !STATE_OFF.test(desc) : false) continue;
    if (!c) noOffice++;
    const base = legBase.get(r[6]) || { key: 'leg' + r[6], name: c ? `${c[4].trim()} ${c[5].trim() ? c[5].trim() + ' ' : ''}${c[3].trim()}`.replace(/\s+/g, ' ') : r[0].trim(), office: !c ? null : desc === 'LEGISLATURE' ? 'legislature' : officeOf(desc), district: c && /^\d+$/.test(c[8].trim()) ? String(+c[8].trim()) : null, party: null, committee: r[0].trim(), legacyId: r[6], src: { url: 'https://www.nebraska.gov/nadc_data/nadc_data.zip', label: `NADC bulk data (previous system): committee ${r[6]} ${r[0].trim()}` } };
    legBase.set(r[6], base);
    const v = Object.fromEntries(F.map((f, i) => [f, Math.round(Number(r[18 + i] || 0) * 100)]));
    rec(base.key, +md(r[16]).slice(0, 4), base).st.push({ sys: 'old', desc: `statement received ${r[9]} (filing type ${r[13]}, nature ${r[14]})`, begin: md(r[16]), end: md(r[17]), v });
  }
  if (unviewable.length) notes.push('statements the NADC public site lists with no viewable report (status Checked In), so no summary figures could be read: ' + unviewable.join('; '));
  if (noOffice) notes.push(`${noOffice} statements (2016-2020) are from candidate committees with no candidate/office record (FORMA1CAND) in the NADC data; they are listed under the committee name with no office`);
  const seenAB = new Set();
  for (const r of rd('formb1ab.txt').slice(1)) {
    const b = legBase.get(r[1]); if (!b) continue; const y = +md(r[5]).slice(0, 4); if (y < 2016 || y > 2020) continue;
    const k = [r[1], r[4], r[5], r[6], r[7], r[8], r[9], r[12]].join('|'); if (seenAB.has(k)) continue; seenAB.add(k); // the same line repeated on an amended statement
    const amt = Math.round((Number(r[6]) + Number(r[7]) + Number(r[8])) * 100);
    const nm = r[12].trim() || [r[9].trim(), [r[10].trim(), r[11].trim()].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const rr = rec(b.key, y, b); add(rr.contrib, nm, amt, { where: [r[14].trim(), r[15].trim()].filter(Boolean).join(', '), work: '' });
    rr.kinds[{ I: 'individual', R: 'party', M: 'committee', P: 'committee', Q: 'committee' }[r[3]] || 'other'] += amt;
  }
  const seenD = new Set();
  for (const r of rd('formb1d.txt').slice(1)) {
    const b = legBase.get(r[1]); if (!b) continue; const y = +md(r[6]).slice(0, 4); if (y < 2016 || y > 2020) continue;
    const k = [r[1], r[3], r[5], r[6], r[7], r[8]].join('|'); if (seenD.has(k)) continue; seenD.add(k);
    add(rec(b.key, y, b).pay, r[3].trim(), Math.round((Number(r[7]) + Number(r[8])) * 100), { purpose: r[5].trim() });
  }

  // ---- records, checks, links
  const filers = [];
  const W = s => words(s);
  for (const r of recs.values()) {
    const st = r.st.sort((a, b) => a.begin.localeCompare(b.begin) || a.end.localeCompare(b.end));
    const tag = s => `${r.committee} ${r.cycle}: ${s.desc} ${s.begin}..${s.end}`;
    const who = r.key + '|' + r.cycle;
    let prev = null;
    for (const s of st) {
      const v = s.v, c = (what, ours, off) => checks.push({ who, what: `${tag(s)}: ${what}`, ours: $(ours), official: $(off) });
      if (s.sys === 'new') {
        c('Line 2(A+B+C) + 3 + 4 = total cash received', v['2A'] + v['2B'] + v['2C'] + v['3'] + v['4'], v.TC);
        c('Line 9 = Line 6 + total in-kind + total unpaid pledges', v['6'] + v['7T'] + v['8T'], v['9']);
        c('Line 10 = Line 1 + Line 9', v['1'] + v['9'], v['10']);
        c('Line 17 = Line 13 + Line 16', v['13'] + v['16'], v['17']);
        c('Line 25 = Line 20 + 21 + 22 − 24', v['20'] + v['21'] + v['22'] - v['24'], v['25']);
        c('Line 27 (cash on hand at close) = Line 25 + Line 26', v['25'] + v['26'], v['27']);
        if (prev) { c('Line 20 (cash at beginning) = previous statement Line 27', v['20'], prev.v['27']); c('Line 1 = previous statement Line 10', v['1'], prev.v['10']); }
      } else {
        c('Field 4B (total cash received) = 2A + 2B + 2C + 3 + 4A', v['2A'] + v['2B'] + v['2C'] + v['3'] + v['4A'], v['4B']);
        c('Field 9 = Field 6 + 7D + 8D', v['6'] + v['7D'] + v['8D'], v['9']);
        c('Field 10 = Field 1 + Field 9', v['1'] + v['9'], v['10']);
        c('Field 17 = Field 13 + Field 16', v['13'] + v['16'], v['17']);
        c('Field 25 (cash on hand at close) = Field 18 + 19 + 20 − 22 + 24', v['18'] + v['19'] + v['20'] - v['22'] + v['24'], v['25']);
        if (prev) { c('Field 18 (cash at beginning) = previous statement Field 25', v['18'], prev.v['25']); c('Field 1 = previous statement Field 10', v['1'], prev.v['10']); }
      }
      prev = s;
    }
    const last = st[st.length - 1];
    const sum = k => st.reduce((a, s) => a + s.v[k], 0);
    const list = [...r.contrib].sort((a, b) => b[1].a - a[1].a);
    filers.push({
      name: r.name, office: r.office, district: r.district, party: r.party, committee: r.committee, id: null, who, cycle: r.cycle,
      from: st.length ? st[0].begin : null, to: st.length ? last.end : null,
      raised: st.length ? $(sum('9')) : null, spent: st.length ? $(sum('16')) : null, cash: st.length ? $(last.sys === 'new' ? last.v['27'] : last.v['25']) : null,
      statements: st.length,
      top: list.filter(([k]) => !AGG.test(k)).slice(0, 10).map(([k, e]) => [k, $(e.a)]),
      contributors: list.map(([k, e]) => [k, $(e.a), e.n, e.where || '', e.work || '']),
      payees: [...r.pay].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.p].slice(0, 5).join('; ')]),
      kinds: Object.fromEntries(Object.entries(r.kinds).map(([k, v]) => [k, $(v)])),
      src: r.src,
    });
  }
  // officeholders: same office (and district) and the same first and last name
  const linked = new Map();
  for (const p of roster) {
    const w = W(p.name), last = w[w.length - 1], first = w[0];
    const off = p.office === 'legislature' ? 'legislature' : p.office;
    const hits = new Set(filers.filter(f => f.office === off && (off !== 'legislature' || String(f.district) === String(p.district)) && W(f.name).includes(last) && [first, NICK[first]].includes(W(f.name)[0])).map(f => f.who.split('|')[0]));
    if (hits.size >= 1) for (const f of filers) if (hits.has(f.who.split('|')[0])) { f.id = p.id; linked.set(p.id, (linked.get(p.id) || 0) + 1); }
  }
  const unlinked = roster.filter(p => !linked.has(p.id)).map(p => `${p.name} (${p.office} ${p.district || ''})`);
  if (unlinked.length) notes.push('officeholders with no committee record matched by name and office/district: ' + unlinked.join('; '));
  console.log('records', filers.length, 'linked officeholders', linked.size, 'of', roster.length, '; unlinked:', unlinked.join('; '));
  // the lib keys a filer's discrepancies by id (else name); give each record's checks that key
  const byWho = new Map(filers.map(f => [f.who, f]));
  for (const c of checks) { const f = byWho.get(c.who); c.who = f.id || f.name; c.cycle = f.cycle; c.committee = f.committee; }
  for (const f of filers) delete f.who;
  L.write(ST, { authority: 'Nebraska Accountability and Disclosure Commission (NADC)', cycle: 'election years 2016-2026 (calendar years)', sources, filers, checks, notes });
}

module.exports = { req, fields, postback, search, statements, statement, cached, DIR, PS, B, html2text, cents, iso, words, norm };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
