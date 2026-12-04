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
  const s = new Session();
  let r = await s.req(page);
  let html = (await s.post(page, r.text, { 'ctl00$BodyContent$txtElectionYear': String(cy), 'ctl00$BodyContent$chkOfficial': 'on', 'ctl00$BodyContent$btnSearch': 'Search' })).text;
  const sh = showing(html); if (!sh) throw new Error(`reports ${cy}: no result count`);
  const list = [];
  for (let pg = 1; ; pg++) {
    const at = showing(html); if (!at || at.from !== (pg - 1) * 25 + 1) throw new Error(`reports ${cy}: expected page ${pg}, got ${JSON.stringify(at)}`);
    const rows = gridRows(html);
    if (rows.length !== at.to - at.from + 1) throw new Error(`reports ${cy} page ${pg}: ${rows.length} rows, expected ${at.to - at.from + 1}`);
    for (const row of rows) {
      const n = list.length + 1, file = `${n}.pdf`, f = path.join(dir, file);
      if (!fs.existsSync(f)) {
        html = (await s.post(page, html, { __EVENTTARGET: 'ctl00$BodyContent$gvFilingSearchResult', __EVENTARGUMENT: 'select$' + row.i })).text;
        const p = await s.req(SITE + 'Reports/FilingSummaryViewer.aspx');
        if (!/pdf/i.test(p.ct)) throw new Error(`reports ${cy} #${n}: not a PDF`);
        save(f, p.buf);
        // the PDF must be the report of this grid row (same account)
        const head = pdfText(f, '-raw', 1, 1);
        if (!head.includes(row.account)) { fs.unlinkSync(f); throw new Error(`reports ${cy} #${n}: PDF is not ${row.account}`); }
      }
      list.push({ n, file, ...row, i: undefined });
    }
    if (list.length >= sh.n) break;
    html = (await s.post(page, html, { __EVENTTARGET: 'ctl00$BodyContent$gvFilingSearchResult', __EVENTARGUMENT: 'Page$' + (pg + 1) })).text;
    if (pg % 4 === 0) console.log(`  reports ${cy}: ${list.length}/${sh.n}`);
  }
  if (list.length !== sh.n) throw new Error(`reports ${cy}: ${list.length} of ${sh.n}`);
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

async function main() {
  await download();
  if (process.env.WY_DOWNLOAD_ONLY) return;
  build();
}
main().catch(e => { console.error(e); process.exit(1); });
