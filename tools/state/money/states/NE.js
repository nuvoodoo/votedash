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
  const t = html.slice(html.indexOf('id="ctl00_Content_dgdFilingHistory"'));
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

module.exports = { req, fields, postback, search, statements, statement, cached, DIR, PS, B, html2text, cents, iso, words, norm };
if (require.main === module) (async () => {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  for (const p of roster.slice(0, +process.argv[2] || 3)) {
    const w = words(p.name); const rows = (await search(w[w.length - 1])).filter(r => words(r.cand).includes(w[w.length - 1]));
    console.log(p.name, p.office, p.district, rows.map(r => r.org + ' ' + r.office + ' ' + r.district).join('; '));
    for (const r of rows.filter(r => r.office === 'STATE LEGISLATURE' && r.district === String(p.district))) for (const s of await statements(r.org)) console.log('  ', s.desc, s.begin, s.end, s.filingID, s.version, JSON.stringify(s.v), s.pdfBegin, s.pdfEnd, s.pdfCandidate);
  }
})().catch(e => { console.error(e); process.exit(1); });
