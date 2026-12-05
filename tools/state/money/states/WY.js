'use strict';
// Wyoming: Secretary of State, Campaign Finance Information System (WYCFIS, https://www.wycampaignfinance.gov), public
// pages, no login. Everything is read through the site's own public forms (ASP.NET postbacks with a session cookie):
// - Search Contributions / Search Expenditures, "Candidate and Candidate Committees", one Election Year Cycle at a time,
//   with the page's own Export button (every itemized row: contributor or payee, city/state/zip, date, type, amount,
//   filing status FILED / AMEND - ADD / AMEND - DELETE).
// - Search Filed Reports (Official filings) and each report's Filing Summary (the PDF the "View" link opens): account,
//   office sought, report period, and the REPORT SUMMARY (carried forward from last report, contributions, expenditures,
//   amended contributions/expenditures, total carried forward).
// - Research Tools & Reports: "Candidates who Received the Largest Total Contributions" (every candidate with
//   contributions in the cycle: name, party, contest, total), "Who Spent the Most?" (top 25), and the Candidate Campaign
//   Committee roster (candidate behind each committee).
// Cycle: the agency's "Election Year Cycle" = the even election year and the odd year before it (2015–16 … 2025–26).
// Filers: every state-office candidate account (candidate filing personally, or candidate committee) with a filed
// Official report or itemized activity in the cycle; state office = the office sought on its filed reports, or its
// listing in the agency's cycle summaries (governor, statewide offices, senate, house). County accounts are left out.
// Checks: our itemized contributions (FILED + AMEND-ADD − AMEND-DELETE) = the agency's cycle total for that candidate;
// expenditures likewise for the "Who Spent the Most" list; per report, carried forward from last report + contributions −
// expenditures + amendments = total carried forward; and each report's "carried forward from last report" = the previous
// report's total carried forward.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'WY';
const SITE = 'https://www.wycampaignfinance.gov/WYCFWebApplication/';
const SC = SITE + 'GSF_SystemConfiguration/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const RAWD = path.join(L.RAW, ST);
const CYCLES = [2016, 2018, 2020, 2022, 2024, 2026];
const CONCURRENCY = Number(process.env.WY_SESSIONS || 3);

// ---------- ASP.NET session client ----------
class Session {
  constructor() { this.cookie = ''; }
  async req(url, body) {
    for (let a = 0; ; a++) {
      try {
        const r = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(300000),
          headers: { cookie: this.cookie, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body });
        for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0], k = kv.split('=')[0]; this.cookie = this.cookie.split('; ').filter(x => x && !x.startsWith(k + '=')).concat(kv).join('; '); }
        const buf = Buffer.from(await r.arrayBuffer());
        if (r.status !== 200) throw new Error(`HTTP ${r.status} ${r.headers.get('location') || ''} for ${url}`);
        return { ct: r.headers.get('content-type') || '', buf, text: buf.toString('utf8') };
      } catch (e) { if (a >= 3) throw e; await new Promise(z => setTimeout(z, 3000 * (a + 1))); }
    }
  }
  // post the form of the page `html` back to `page` with field overrides
  post(page, html, set) {
    const f = formFields(html);
    for (const k of Object.keys(f)) if (/\$(bntSearch|btnSearch|btnExport|btnClear|btnPrint|btnRunReport)$/.test(k)) delete f[k];
    Object.assign(f, { __EVENTTARGET: '', __EVENTARGUMENT: '' }, set);
    return this.req(page, new URLSearchParams(f).toString());
  }
}
const unent = s => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
function formFields(html) {
  const f = {};
  for (const m of html.matchAll(/<input[^>]*>/g)) {
    const t = m[0], n = (t.match(/name="([^"]+)"/) || [])[1]; if (!n) continue;
    const ty = (t.match(/type="([^"]+)"/) || [])[1];
    if ((ty === 'radio' || ty === 'checkbox') && !/checked/.test(t)) continue;
    if (ty === 'submit' || ty === 'image' || ty === 'button') continue;
    f[n] = unent((t.match(/value="([^"]*)"/) || [])[1] || '');
  }
  for (const m of html.matchAll(/<select[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const sel = (m[2].match(/<option[^>]*selected="selected"[^>]*value="([^"]*)"/) || m[2].match(/<option[^>]*value="([^"]*)"/) || [])[1];
    if (sel != null) f[m[1]] = unent(sel);
  }
  return f;
}
const showing = html => { const m = /Showing (\d+)-(\d+) of (\d+) Records/.exec(html); return m ? { from: +m[1], to: +m[2], n: +m[3] } : null; };
const noRecords = html => /No records were found matching your criteria/.test(html);
const save = (f, buf) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.part', buf); fs.renameSync(f + '.part', f); return f; };
const pdfText = (f, mode = '-raw', first, last) => execFileSync('pdftotext', [mode, ...(first ? ['-f', String(first)] : []), ...(last ? ['-l', String(last)] : []), f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

// The export is one record per line, every field in double quotes, but quotes inside a field are not escaped
// (e.g. "LEGEND COMMUNICATIONS OF W"Y"), so a record is split on the "," between fields; every record must have the
// header's field count.
function exportRows(s) {
  const lines = s.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  const rows = lines.map(l => { if (!/^".*"$/.test(l)) throw new Error('export line not quoted: ' + l); return l.slice(1, -1).split('","').map(v => v.trim()); });
  for (const r of rows) if (r.length !== rows[0].length) throw new Error(`export line has ${r.length} fields, header ${rows[0].length}: ${r.join('|')}`);
  return rows;
}

// ---------- downloads (each cached in votedash-money-raw/WY/) ----------
// itemized contributions or expenditures of every candidate account for one cycle, via the search page's Export button
async function exportCycle(kind, cy) {
  const f = path.join(RAWD, `${kind}_${cy}.csv`);
  if (fs.existsSync(f)) return f;
  const page = SC + (kind === 'contrib' ? 'SearchContributions.aspx' : 'SearchExpenditures.aspx');
  const s = new Session();
  let r = await s.req(page);
  r = await s.post(page, r.text, { 'ctl00$BodyContent$txtElectionYearCC': String(cy), 'ctl00$BodyContent$bntSearch': 'Search' });
  const sh = showing(r.text); if (!sh) throw new Error(`${kind} ${cy}: no result count`);
  const x = await s.post(page, r.text, { 'ctl00$BodyContent$btnExport': 'Export' });
  if (!/text/.test(x.ct) || !x.text.startsWith('"')) throw new Error(`${kind} ${cy}: export is not a text file (${x.ct})`);
  const rows = exportRows(x.text);
  if (rows.length - 1 !== sh.n) throw new Error(`${kind} ${cy}: export has ${rows.length - 1} rows, search shows ${sh.n}`);
  console.log(`  ${kind} ${cy}: ${sh.n} rows`);
  return save(f, x.buf);
}
// a Research Tools report (PDF) for one cycle (or the roster)
async function research(link, set, name) {
  const f = path.join(RAWD, name);
  if (fs.existsSync(f)) return f;
  const page = SITE + 'Reports/ResearchToolsAndLists.aspx';
  const s = new Session();
  let r = await s.req(page);
  r = await s.post(page, r.text, { __EVENTTARGET: 'ctl00$BodyContent$' + link });
  r = await s.post(page, r.text, { ...set, 'ctl00$BodyContent$btnRunReport': 'Run Report' });
  if (!/ShowReports\.aspx/.test(r.text)) throw new Error(`${name}: report did not open`);
  const p = await s.req(SITE + 'Reports/ShowReports.aspx');
  if (!/pdf/i.test(p.ct)) throw new Error(`${name}: not a PDF (${p.ct})`);
  return save(f, p.buf);
}
// every Official filed report of candidate accounts in one cycle: the grid row and the Filing Summary PDF behind "View"
function gridRows(html) {
  const t = html.slice(html.indexOf('id="ctl00_BodyContent_gvFilingSearchResult"'));
  const out = [];
  for (const tr of t.matchAll(/<tr[^>]*>((?:(?!<tr)[\s\S])*?)<\/tr>/g)) {
    const sel = /gvFilingSearchResult&#39;,&#39;select\$(\d+)/.exec(tr[1]); if (!sel) continue;
    const td = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => unent(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim());
    out.push({ i: +sel[1], account: td[0], type: td[1], filing: td[2], period: td[3] });
  }
  return out;
}
async function crawlReports(cy) {
  const dir = path.join(RAWD, 'reports', String(cy)), idxf = path.join(dir, 'index.json');
  if (fs.existsSync(idxf)) return JSON.parse(fs.readFileSync(idxf, 'utf8'));
  const page = SC + 'SearchFilingPublic.aspx';
  // one search (optionally limited to a date range), paged through; visit(row, fetch) per grid row, where fetch(f) saves
  // that row's Filing Summary PDF to f
  async function walk(range, visit) {
    const s = new Session();
    let r = await s.req(page);
    let html = (await s.post(page, r.text, { 'ctl00$BodyContent$txtElectionYear': String(cy), 'ctl00$BodyContent$chkOfficial': 'on', 'ctl00$BodyContent$btnSearch': 'Search',
      ...(range ? { 'ctl00$BodyContent$txtDateFrom': range[0], 'ctl00$BodyContent$txtDateTo': range[1] } : {}) })).text;
    if (noRecords(html)) return 0;
    const sh = showing(html); if (!sh) throw new Error(`reports ${cy} ${range || ''}: no result count`);
    let seen = 0;
    for (let pg = 1; ; pg++) {
      const at = showing(html); if (!at || at.from !== (pg - 1) * 25 + 1) throw new Error(`reports ${cy}: expected page ${pg}, got ${JSON.stringify(at)}`);
      const rows = gridRows(html);
      if (rows.length !== at.to - at.from + 1) throw new Error(`reports ${cy} page ${pg}: ${rows.length} rows, expected ${at.to - at.from + 1}`);
      for (const row of rows) {
        seen++;
        await visit(row, async f => {
          html = (await s.post(page, html, { __EVENTTARGET: 'ctl00$BodyContent$gvFilingSearchResult', __EVENTARGUMENT: 'select$' + row.i })).text;
          const p = await s.req(SITE + 'Reports/FilingSummaryViewer.aspx');
          if (!/pdf/i.test(p.ct)) throw new Error(`reports ${cy} ${f}: not a PDF`);
          save(f, p.buf);
          // the PDF must be the report of this grid row (same account)
          const head = pdfText(f, '-raw', 1, 1);
          if (!fold(head).replace(/ /g, '').includes(fold(row.account).replace(/ /g, '').replace(/[^\x00-\x7f]/g, ''))) { fs.unlinkSync(f); throw new Error(`reports ${cy} ${f}: PDF is not ${row.account}`); }
        });
      }
      if (seen >= sh.n) break;
      try { html = (await s.post(page, html, { __EVENTTARGET: 'ctl00$BodyContent$gvFilingSearchResult', __EVENTARGUMENT: 'Page$' + (pg + 1) })).text; }
      catch (e) { const err = new Error(`reports ${cy}: paging to ${pg + 1} after ${seen} of ${sh.n} rows: ${e.message}`); err.paging = true; err.total = sh.n; throw err; }
      if (pg % 4 === 0) console.log(`  reports ${cy}${range ? ' ' + range.join('-') : ''}: ${seen}/${sh.n}`);
    }
    return sh.n;
  }
  const list = [];
  const add = async (row, fetch) => {
    const n = list.length + 1, file = `${n}.pdf`, f = path.join(dir, file);
    if (!fs.existsSync(f)) await fetch(f);
    list.push({ n, file, ...row, i: undefined });
  };
  let total;
  try { total = await walk(null, add); }
  catch (e) {
    if (!e.paging) throw e;
    // the site's error page answers one page of this cycle's full result list (2016: the last page, rows 776-780); the
    // same reports are reached through the search limited to date ranges, which together give the whole list: every
    // report not already read from the full list is taken from there
    console.log('  ' + e.message + '; reading the rest through date-range searches');
    total = e.total;
    const key = r => [r.account, r.type, r.filing, r.period].join('|');
    const have = new Map(); for (const r of list) have.set(key(r), (have.get(key(r)) || 0) + 1);
    let split = 0;
    for (const range of [['01/01/1990', `06/30/${cy}`], [`07/01/${cy}`, `12/31/${cy}`], [`01/01/${cy + 1}`, '12/31/2099']]) {
      split += await walk(range, async (row, fetch) => { const k = key(row); if (have.get(k)) have.set(k, have.get(k) - 1); else await add(row, fetch); });
    }
    if (split !== total) throw new Error(`reports ${cy}: date-range searches total ${split}, full search ${total}`);
  }
  if (list.length !== total) throw new Error(`reports ${cy}: ${list.length} of ${total}`);
  save(idxf, Buffer.from(JSON.stringify(list)));
  console.log(`  reports ${cy}: ${list.length} official reports`);
  return list;
}

async function pool(tasks, n) {
  const out = []; let k = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < tasks.length) { const j = k++; out[j] = await tasks[j](); } }));
  return out;
}
async function download() {
  const tasks = [() => research('lnkRosterCampaignCommittee', { 'ctl00$BodyContent$ContestType': '0', 'ctl00$BodyContent$ddlRosterFilters': '2' }, 'roster_committees.pdf')];
  for (const cy of CYCLES) {
    tasks.push(() => exportCycle('contrib', cy), () => exportCycle('expend', cy));
    tasks.push(() => research('lnkSummaryWhoReceivedtheMost', { 'ctl00$BodyContent$txtElectionYear': String(cy), 'ctl00$BodyContent$ContestType': '0' }, `received_most_${cy}.pdf`));
    tasks.push(() => research('lnkSummaryWhoSpendtheMost', { 'ctl00$BodyContent$txtElectionYear': String(cy), 'ctl00$BodyContent$ContestType': '0' }, `spent_most_${cy}.pdf`));
  }
  await pool(tasks, CONCURRENCY);
  await pool(CYCLES.map(cy => () => crawlReports(cy)), CONCURRENCY);
}

// ---------- parsing ----------
const STATEWIDE = ['GOVERNOR', 'SECRETARY OF STATE', 'STATE AUDITOR', 'STATE TREASURER', 'SUPERINTENDENT OF PUBLIC INSTRUCTION'];
const isStateOffice = o => STATEWIDE.includes(o) || /^(SENATE|HOUSE) DISTRICT \d+$/.test(o);
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[’']/g, '').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const money = c => c / 100;
// "$1,234.56", "($1,234.56)", "-$294.24", "$.00" -> { c: signed cents (a minus sign or parentheses = negative), paren }
function amt(s) {
  const m = /^(\()?(-)?\$(-)?([\d,]*(?:\.\d+)?)\)?$/.exec(String(s).trim());
  if (!m) throw new Error('not an amount: ' + s);
  const v = Math.round(parseFloat(m[4].replace(/,/g, '') || '0') * 100);
  return { c: (m[2] || m[3] ? -1 : 1) * (m[1] ? -1 : 1) * v, paren: !!m[1] };
}
const isoDate = d => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(d || '').trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
// "LAST, FIRST MIDDLE" (candidate accounts on reports) -> "FIRST MIDDLE LAST" (as the itemized exports name them)
const flip = n => { const i = n.indexOf(','); return i < 0 ? clean(n) : clean(n.slice(i + 1) + ' ' + n.slice(0, i)); };

// the Filing Summary PDF of an Official report: header fields and the REPORT SUMMARY lines
function parseReport(f) {
  // header on page 1; the REPORT SUMMARY can run onto page 2 (read up to its last line, Total Carried Forward)
  const all = pdfText(f, '-simple2', 1, 3).replace(/^Office Sought: SUPERINTENDENT OF PUBLIC\s*\r?\nINSTRUCTION\s*$/m, 'Office Sought: SUPERINTENDENT OF PUBLIC INSTRUCTION');
  const end = all.search(/^Total Carried Forward:.*$/m);
  const t = end < 0 ? all.slice(0, all.search(/Page 1 of \d+/)) : all.slice(0, all.indexOf('\n', end) + 1);
  const g = re => { const m = re.exec(t); return m ? clean(m[1]) : null; };
  const line = label => { const m = new RegExp('^' + label + ':\\s*(\\S.*)$', 'm').exec(t); return m ? amt(m[1].trim().split(/\s+/).pop()) : null; };
  const type = g(/^Account Type:\s*(.+)$/m);
  const name = type === 'CANDIDATE' ? g(/^Candidate Name:\s*(.+)$/m) : g(/^Account Name:\s*(.+)$/m);
  const r = {
    period: g(/^Reporting Period:\s*(.+)$/m), filed: isoDate(g(/^Date Filed:\s*(\S+)/m)),
    cFrom: isoDate(g(/^Contributions From:\s*(\S+)/m)), cTo: isoDate(g(/^Contributions From:\s*\S+\s+To:\s*(\S+)/m)),
    eFrom: isoDate(g(/^Expenditures From:\s*(\S+)/m)), eTo: isoDate(g(/^Expenditures From:\s*\S+\s+To:\s*(\S+)/m)),
    type, name, office: g(/^Office Sought:\s*(.+)$/m),
    cfLast: line('Total Carried Forward from Last Report'), contrib: line('Total of all Contributions'), inkind: line('Total In-Kind Contributions'),
    exp: line('Total Expenditures'), total: line('Report Total'), amC: line('Total Amended Contributions'), amE: line('Total Amended Expenditure'),
    amTotal: line('Amendment Total'), cf: line('Total Carried Forward'),
  };
  if (!r.type || !r.name || !r.period) throw new Error('report header not read: ' + f);
  // expenditures are printed in parentheses as outflows: ($289.10) = $289.10 spent
  for (const k of ['exp', 'amE']) if (r[k]) r[k] = { c: -r[k].c, paren: r[k].paren };
  return r;
}
// Research Tools summaries: "NAME (P) CONTEST $AMOUNT" per line
function parseRanking(f) {
  const out = [];
  // the one contest name long enough to wrap: "SUPERINTENDENT OF PUBLIC" / "INSTRUCTION" / "$amount"
  const t = pdfText(f, '-raw').replace(/SUPERINTENDENT OF PUBLIC\s*\r?\n\s*INSTRUCTION\s*\r?\n\s*\$/g, 'SUPERINTENDENT OF PUBLIC INSTRUCTION $');
  const amounts = (t.match(/\$[\d,]*\.\d\d\s*$/gm) || []).length;
  for (const l of t.split(/\r?\n/)) {
    const m = /^(.+) \(([A-Z]*)\) ((?:SENATE|HOUSE) DISTRICT \d+|GOVERNOR|SECRETARY OF STATE|STATE AUDITOR|STATE TREASURER|SUPERINTENDENT OF PUBLIC INSTRUCTION) (\$[\d,]*\.\d\d)$/.exec(l.trim());
    if (m) out.push({ name: clean(m[1]), party: m[2], contest: clean(m[3]), c: amt(m[4]).c });
  }
  if (out.length !== amounts) throw new Error(`${f}: ${out.length} candidates read, ${amounts} amounts listed`);
  return out;
}
// Candidate Campaign Committee roster: committee name -> candidate name (and party) as registered
function parseRoster(f) {
  const lines = pdfText(f, '-raw').split(/\r?\n/).map(clean);
  const skip = l => !l || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(l) || /^[A-Z ]+ (N\/A|\d{1,2}\/\d{1,2}\/\d{4})$/.test(l) || isStateOffice(l)
    || /^(Wyoming Candidate Committee Information|Office Sought Committee Information|Wyoming Election Division|HERSCHLER BUILDING|Cheyenne, WY 82002|Ph\. 307|Email: Elections@wyo\.gov|\* Committee filing on behalf|\d+( \d+)?$)/.test(l)
    || /^[A-Z][a-z]+day, [A-Z][a-z]+ \d+, \d{4} Page of$/.test(l);
  const out = []; let seek = true, party = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (seek) {
      const p = /^([A-Z ]+) (N\/A|\d{1,2}\/\d{1,2}\/\d{4})$/.exec(l); if (p) { party = p[1]; continue; }
      if (skip(l)) continue;
      out.push({ candidate: clean(l.replace(/\s*\*$/, '')), committee: lines[i + 1], party }); i++; seek = false; party = null;
    } else if (/^Website:/.test(l)) seek = true;
  }
  return out;
}

function build() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const committees = parseRoster(path.join(RAWD, 'roster_committees.pdf'));
  const nChair = (pdfText(path.join(RAWD, 'roster_committees.pdf'), '-raw').match(/^Chairman:/gm) || []).length;
  if (committees.length !== nChair) throw new Error(`roster: ${committees.length} committees read, ${nChair} listed`);
  const byCommittee = new Map();
  for (const c of committees) { const k = fold(c.committee); if (!byCommittee.has(k)) byCommittee.set(k, []); byCommittee.get(k).push(c); }

  const filers = [], checks = [], notes = [];
  const left = { county: 0, unknown: [] };
  const lastReport = new Map(); // account key -> its latest Official report in an earlier cycle
  for (const cy of CYCLES) {
    const label = `${cy - 1}–${String(cy).slice(2)}`;
    const accounts = new Map();
    const acct = (type, name) => {
      const k = type + '|' + fold(name);
      let a = accounts.get(k);
      if (!a) accounts.set(k, a = { k, type, name: clean(name), reports: [], contrib: [], expend: [] });
      return a;
    };
    // Official reports
    const rdir = path.join(RAWD, 'reports', String(cy));
    const idx = process.env.WY_DEV && !fs.existsSync(path.join(rdir, 'index.json'))
      ? fs.readdirSync(rdir).filter(f => /^\d+\.pdf$/.test(f)).map(file => ({ file, n: parseInt(file), account: '', type: null }))
      : JSON.parse(fs.readFileSync(path.join(rdir, 'index.json'), 'utf8'));
    for (const e of idx) {
      if (/TEST COMMITTEE/.test(e.account)) continue;
      const r = parseReport(path.join(rdir, e.file));
      if (/TEST COMMITTEE/.test(r.name)) continue;
      if (e.type && r.type !== e.type) throw new Error(`report ${cy}/${e.file}: type ${r.type} vs grid ${e.type}`);
      r.n = e.n; r.file = e.file;
      acct(r.type, r.type === 'CANDIDATE' ? flip(r.name) : r.name).reports.push(r);
    }
    // itemized rows
    const sign = s => s === 'FILED' || s === 'AMEND - ADD' || s === 'PUBLISHED' ? 1 : s === 'AMEND - DELETE' ? -1 : (() => { throw new Error('filing status ' + s); })();
    const cr = exportRows(fs.readFileSync(path.join(RAWD, `contrib_${cy}.csv`), 'utf8'));
    if (cr[0].join('|') !== 'Contributor Name|Recipient Name|Recipient Type|Contribution Type|Date|Filing Status|Amount|City State Zip') throw new Error('contrib header ' + cr[0]);
    for (const [who, to, type, kind, date, status, amount, csz] of cr.slice(1))
      acct(type, to).contrib.push({ who, kind, date: isoDate(date), s: sign(status), status, c: Math.round(L.num(amount) * 100), csz });
    const er = exportRows(fs.readFileSync(path.join(RAWD, `expend_${cy}.csv`), 'utf8'));
    if (er[0].join('|') !== 'Filer Type|Filer Name|Payee|Purpose|Date|City State Zip|Filing Status|Amount') throw new Error('expend header ' + er[0]);
    for (const [type, from, payee, purpose, date, csz, status, amount] of er.slice(1))
      acct(type, from).expend.push({ payee, purpose, date: isoDate(date), s: sign(status), c: Math.round(L.num(amount) * 100), csz });

    // the agency's cycle rankings
    const recv = parseRanking(path.join(RAWD, `received_most_${cy}.pdf`));
    const spent = parseRanking(path.join(RAWD, `spent_most_${cy}.pdf`));

    // candidate, office, party of each account
    for (const a of accounts.values()) {
      a.reports.sort((x, y) => (x.cTo || '').localeCompare(y.cTo || '') || (x.cFrom || '').localeCompare(y.cFrom || '') || (x.filed || '').localeCompare(y.filed || ''));
      const last = a.reports[a.reports.length - 1];
      a.office = last ? last.office : null;
      if (a.type === 'CANDIDATE') a.candidate = a.name;
      else { const c = byCommittee.get(fold(a.name)) || []; const names = [...new Set(c.map(x => fold(x.candidate)))]; if (names.length === 1) { a.candidate = c[0].candidate; a.rosterParty = c[0].party; } }
    }
    const findAccts = e => [...accounts.values()].filter(a => a.candidate && fold(a.candidate) === fold(e.name) && (a.office === e.contest || (!a.office && !a.reports.length)));
    for (const e of [...recv, ...spent]) for (const a of findAccts(e)) { if (!a.office) a.office = e.contest; if (!a.party) a.party = e.party; }

    for (const a of accounts.values()) {
      const netC = a.contrib.reduce((s, r) => s + r.s * r.c, 0), netE = a.expend.reduce((s, r) => s + r.s * r.c, 0);
      // every account ships: state offices, county/municipal offices as filed, and accounts whose office the agency's data
      // does not state (office null)
      if (!a.office) left.unknown.push(`${label} ${a.type} ${a.name}`);
      else if (!isStateOffice(a.office)) left.county++;
      const m = /^(SENATE|HOUSE) DISTRICT (\d+)$/.exec(a.office || '');
      const office = m ? (m[1] === 'SENATE' ? 'State Senate' : 'State House') : a.office || null;
      const district = m ? String(Number(m[2])) : null;
      // link to the officeholder roster: same office/district, same first and last name
      let id = null;
      const want = m ? (m[1] === 'SENATE' ? 'upper' : 'lower') : null;
      const cand = fold(a.candidate || '').split(' ').filter(w => !/^(JR|SR|II|III|IV)$/.test(w));
      const hits = roster.filter(p => {
        if (m ? !(p.office === want && String(p.district) === district) : fold(p.office) !== a.office) return false;
        const pn = fold(p.name).split(' ').filter(w => !/^(JR|SR|II|III|IV)$/.test(w));
        if (!cand.length || pn[pn.length - 1] !== cand[cand.length - 1]) return false;
        const f1 = pn[0], f2 = cand[0];
        return f1 === f2 || (f1.length >= 3 && f2.length >= 3 && (f1.startsWith(f2) || f2.startsWith(f1)));
      });
      if (hits.length === 1) id = hits[0].id;
      const name = a.candidate || a.name;
      const tag = `${label} ${a.name}`;
      const W = id || name;

      // contributors (itemized, net of amendment deletions); unitemized / anonymous lines carry no contributor
      const cm = new Map();
      for (const r of a.contrib) {
        if (!r.who) continue;
        const cs = /^(.*?),\s*([A-Z]{2})\b/.exec(r.csz || '');
        const city = cs ? `${clean(cs[1])}, ${cs[2]}` : clean((r.csz || '').replace(/\s*\d{5}(-\d{4})?$/, ''));
        const pm = /^(.*?)\s*\(([^()]*)\)$/.exec(r.who);
        const nm = pm && cs && fold(pm[2]) === fold(cs[1]) ? clean(pm[1]) : clean(r.who);
        const k = nm + '|' + city;
        const e = cm.get(k) || { nm, city, c: 0, n: 0 }; e.c += r.s * r.c; e.n += r.s; cm.set(k, e);
      }
      const contributors = [...cm.values()].filter(e => e.c || e.n > 0).sort((x, y) => y.c - x.c || x.nm.localeCompare(y.nm)).map(e => [e.nm, money(e.c), e.n, e.city, '']);
      const pmap = new Map();
      for (const r of a.expend) {
        const k = clean(r.payee) || '(no payee named)';
        const e = pmap.get(k) || { c: 0, n: 0, why: new Map() }; e.c += r.s * r.c; e.n += r.s;
        const w = clean(r.purpose); if (w) e.why.set(w, (e.why.get(w) || 0) + r.s * r.c);
        pmap.set(k, e);
      }
      const payees = [...pmap.entries()].filter(([, e]) => e.c || e.n > 0).sort((x, y) => y[1].c - x[1].c || x[0].localeCompare(y[0]))
        .map(([k, e]) => [k, money(e.c), e.n, [...e.why.entries()].sort((x, y) => y[1] - x[1]).map(x => x[0]).join('; ')]);

      // agency-stated totals from the cycle's Official reports
      const R = a.reports;
      const sum = f => R.reduce((s, r) => s + (r[f] ? r[f].c : 0), 0);
      const lastR = R[R.length - 1];
      const ds = [...R.flatMap(r => [r.cFrom, r.eFrom]), ...a.contrib.map(r => r.date), ...a.expend.map(r => r.date)].filter(Boolean).sort();
      const de = [...R.flatMap(r => [r.cTo, r.eTo]), ...a.contrib.map(r => r.date), ...a.expend.map(r => r.date)].filter(Boolean).sort();
      const rc = recv.filter(e => fold(e.name) === fold(a.candidate || '') && e.contest === a.office);
      const sp = spent.filter(e => fold(e.name) === fold(a.candidate || '') && e.contest === a.office);
      const party = a.rosterParty || (rc[0] || sp[0] || {}).party || null;
      const raisedReports = R.length ? sum('contrib') + sum('amC') : null;
      const f = {
        name, office, district, party, committee: a.type === 'CANDIDATE' ? null : a.name, id, cycle: label,
        from: ds[0] || null, to: de[de.length - 1] || null,
        raised: rc.length === 1 ? money(rc[0].c) : raisedReports == null ? null : money(raisedReports),
        spent: R.length ? money(sum('exp') + sum('amE')) : null,
        cash: lastR && lastR.cf ? money(lastR.cf.c) : null,
        top: contributors.slice(0, 10).map(c => [c[0], c[1]]), contributors, payees, reports: R.length,
        src: { url: SC + 'SearchFilingPublic.aspx', label: `Wyoming Secretary of State campaign finance (WYCFIS), ${a.name}, ${cy} election year cycle` },
      };
      f.rec = filers.length; filers.push(f);

      // checks
      if (rc.length === 1) {
        checks.push({ who: W, rec: f.rec, what: `${tag}: itemized contributions (filed + amendment adds − amendment deletes) = SOS "Candidates who Received the Largest Total Contributions" ${cy} cycle`, ours: money(netC), official: money(rc[0].c) });
        if (R.length) checks.push({ who: W, rec: f.rec, what: `${tag}: Σ Official reports' Total of all Contributions + Total Amended Contributions = SOS cycle total contributions`, ours: money(raisedReports), official: money(rc[0].c) });
      }
      if (sp.length === 1) {
        checks.push({ who: W, rec: f.rec, what: `${tag}: itemized expenditures (filed + amendment adds − amendment deletes) = SOS "Who Spent the Most?" ${cy} cycle`, ours: money(netE), official: money(sp[0].c) });
        if (R.length) checks.push({ who: W, rec: f.rec, what: `${tag}: Σ Official reports' Total Expenditures + Total Amended Expenditure = SOS "Who Spent the Most?"`, ours: money(sum('exp') + sum('amE')), official: money(sp[0].c) });
      }
      for (let i = 0; i < R.length; i++) {
        const r = R[i];
        if (r.cf && r.cfLast) {
          const v = r.cfLast.c + (r.total ? r.total.c : 0) + (r.amTotal ? r.amTotal.c : 0);
          checks.push({ who: W, rec: f.rec, what: `${tag}: ${r.period} (filed ${r.filed}) carried forward from last report + report total + amendment total = total carried forward`, ours: money(v), official: money(r.cf.c) });
        }
        const prev = i ? R[i - 1] : lastReport.get(a.k);
        if (prev && r.cfLast && prev.cf) checks.push({ who: W, rec: f.rec, what: `${tag}: ${r.period} carried forward from last report = ${prev.period} total carried forward`, ours: money(prev.cf.c), official: money(r.cfLast.c) });
      }
      if (!checks.some(c => c.who === W && c.what.startsWith(tag))) notes.push(`${tag}: no agency-stated figure to check against`);
    }
    for (const a of accounts.values()) if (a.reports.length) lastReport.set(a.k, a.reports[a.reports.length - 1]);
  }
  notes.push(`${left.county} filer records are county or municipal candidate accounts (office as filed on their reports).`);
  if (left.unknown.length) notes.push(`${left.unknown.length} filer records have itemized activity but no filed Official report and no listing in the SOS cycle summaries, so the agency's data states no office for them: ${left.unknown.join('; ')}`);
  console.log(notes.join('\n'));
  L.write(ST, {
    authority: 'Wyoming Secretary of State, Election Division (Campaign Finance Information System)',
    cycle: 'Election Year Cycles 2016–2026 (each = the even election year and the odd year before it)',
    sources: [
      { label: 'WYCFIS Search Contributions (Candidate and Candidate Committees), Export', url: SC + 'SearchContributions.aspx' },
      { label: 'WYCFIS Search Expenditures (Candidate and Candidate Committees), Export', url: SC + 'SearchExpenditures.aspx' },
      { label: 'WYCFIS Search Filed Reports (Official), Filing Summary of each report', url: SC + 'SearchFilingPublic.aspx' },
      { label: 'WYCFIS Research Tools & Reports: Candidates who Received the Largest Total Contributions; Who Spent the Most?; Candidate Campaign Committee roster', url: SITE + 'Reports/ResearchToolsAndLists.aspx' },
    ],
    filers, checks, notes,
  });
}

async function main() {
  await download();
  if (process.env.WY_DOWNLOAD_ONLY) return;
  build();
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { parseRoster, parseRanking, parseReport, exportRows, build };
