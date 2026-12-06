'use strict';
// Louisiana - Board of Ethics / Ethics Administration Program, campaign finance (www.ethics.la.gov/CampaignFinanceSearch).
//  * Advanced Search of Campaign Finance E-Filers (SearchByNameAdv.aspx -> SearchResultsAdv.aspx): every electronic filer,
//    one row per filer, election date and office as filed. Clicking a name posts back and redirects to the filer's page
//    (ViewEFiler.aspx?FilerID=...), which lists every report: form, report type, Election Date (the agency's grouping of
//    reports: a primary date such as 10/12/2019, or "Annual"), report number, period, filed date, "Superseded by".
//  * Each e-filed report as the agency renders it (ShowEFormPDF.aspx?Save=PDF&ReportID=n): cover page (office sought,
//    date of primary, period) and the Summary Page (lines 1-18: contributions, in-kind, other receipts, loans, total
//    receipts, expenditures, other disbursements, loan repayments, total disbursements, funds on hand at beginning/close).
//  * Downloadable e-filed data (ShowPremadereports.aspx): Contributions_/Expenditures_/Loans_{range}.csv, itemized rows of
//    every e-filed report keyed by report number.
// Filers: every candidate for a state office (Legislature, statewide executive offices, Public Service Commission, BESE,
// Supreme Court, courts of appeal, district/criminal/civil/family/juvenile courts). Cycle = the agency's Election Date of
// the report ("Election of 10/12/2019"); reports the agency files under "Annual" (no election) are one cycle per year.
// Only Form 102 candidate reports carry a Summary Page; Form 103 special reports and Form 104 election-day reports repeat
// itemized activity reported again on the next Form 102, so totals and contributors come from Form 102 reports only.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'LA';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/LA.json';
const SITE = 'https://www.ethics.la.gov/CampaignFinanceSearch/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST);
const FROM = '2016-01-01';
fs.mkdirSync(DIR, { recursive: true });

const ent = s => String(s ?? '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(d).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const cents = v => { const s = String(v).replace(/[$,\s"]/g, ''); const neg = /^\(.*\)$/.test(s) || s.startsWith('-'); const n = Math.round(Number(s.replace(/[()\-]/g, '')) * 100); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return neg ? -n : n; };
const usd = c => c / 100;

// ---------- HTTP: curl with a cookie jar per session (the site is a plain ASP.NET WebForms app); form posts carry the
// page's hidden fields
const hidden = h => { const o = {}; for (const m of h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)) o[m[1]] = m[2]; return o; };

// ---------- office classification (office text as filed: "office / parish-city / district")
// returns { cls: 'state' | 'local' | 'ambiguous', office, chamber, seat } ; seat = the district as filed (or its number)
const FEDERAL = /\bU\.? ?S\.?\b|UNITED STATES|CONGRESS/;
const LOCAL = /CITY COURT|CITY JUDGE|CITY CT|CITY OF .* JUDGE|PARISH COURT|MAYOR'?S COURT|JUSTICE OF THE PEACE|\bJ\.?P\.?\b|CONSTABLE|MARSHAL|CLERK|CORONER|ASSESSOR|SHERIFF|DISTRICT ATTORNEY|\bD\.?A\.?\b|TRAFFIC COURT|MUNICIPAL COURT|(1ST|2ND|FIRST|SECOND) CITY|WARD \d+ CITY|COUNCIL|MAYOR|ALDERM|POLICE JUR|SCHOOL BOARD|CENTRAL COMMITTEE|EXECUTIVE COMMITTEE|DEMOCRATIC|REPUBLICAN|PARISH PRESIDENT|LEVEE|CHIEF OF POLICE|POLICE CHIEF|SELECTMAN|COMMISSIONER OF (ELECTIONS|STREETS)|TOWN |VILLAGE /;
function classify(text) {
  const raw = ent(text); const T = raw.toUpperCase();
  const segs = raw.split(' / ').map(s => s.trim()).filter(Boolean);
  const num = () => { const last = segs.length > 1 ? segs[segs.length - 1] : ''; let m = /\b(?:DISTRICT|DIST\.?|DIS\.?)\s*#?\s*(\d{1,3})\b/i.exec(T) || /^\D*(\d{1,3})(?:ST|ND|RD|TH)?\b/i.exec(last); return m ? String(+m[1]) : null; };
  const rest = segs.slice(1).join(' / ') || null;
  if (!T) return { cls: 'ambiguous' };
  if (FEDERAL.test(T)) return { cls: 'local' };
  if (/LIEUT|\bLT\.? ?GOV/.test(T)) return { cls: 'state', office: 'Lieutenant Governor' };
  if (/GOVERN?OR|GOVERNER|GOVENOR/.test(T) && !LOCAL.test(T)) return { cls: 'state', office: 'Governor' };
  if (/ATTORNEY GENERAL|\bATTY\.? ?GEN/.test(T)) return { cls: 'state', office: 'Attorney General' };
  if (/SECRETARY OF STATE/.test(T)) return { cls: 'state', office: 'Secretary of State' };
  if (/TREASURER/.test(T) && !LOCAL.test(T)) return { cls: 'state', office: 'State Treasurer' };
  if (/AGRICULTURE/.test(T)) return { cls: 'state', office: 'Commissioner of Agriculture and Forestry' };
  if (/INSURANCE/.test(T)) return { cls: 'state', office: 'Commissioner of Insurance' };
  if (/PUBLIC SERVICE|\bPSC\b/.test(T)) return { cls: 'state', office: 'Public Service Commission', seat: num() || rest };
  if (/\bBESE\b|ELEMENTARY (AND|&) SECONDARY/.test(T)) return { cls: 'state', office: 'Board of Elementary and Secondary Education', seat: num() || rest };
  if (LOCAL.test(T)) return { cls: 'local' };
  if (/SUPREME/.test(T) || /ASSOCIATE JUSTICE|CHIEF JUSTICE/.test(T)) return { cls: 'state', office: 'Supreme Court', seat: num() || rest };
  if (/APPEAL|CIRCUIT|\bAPP\.|\bCIR\./.test(T)) return { cls: 'state', office: 'Court of Appeal', seat: rest };
  if (/DISTRICT COURT|DISTRIC?T? JUDGE|DIST\.? JUDGE|\bJDC\b|JUDICIAL DIST|\d+(ST|ND|RD|TH) JD\b|CRIMINAL DISTRICT|CRIMINI?AL COURT|\bCDC\b|CIVIL DISTRICT|FAMILY COURT|JUVENILE COURT|JUVENILE JUDGE/.test(T)) return { cls: 'state', office: 'District Court', seat: rest };
  if (/SENATE|SENATOR/.test(T)) return { cls: 'state', office: 'State Senate', chamber: 'upper', seat: num() };
  if (/HOUSE|REPRESENTATIVE|\bSTATE REP\b|\bREP\.?\b/.test(T)) return { cls: 'state', office: 'State House of Representatives', chamber: 'lower', seat: num() };
  if (/LEGISLAT/.test(T)) return { cls: 'state', office: 'Legislature', chamber: null, seat: num() };
  if (/JUDGE|JUDGESHIP|COURT|JUSTICE/.test(T)) return { cls: 'ambiguous' };
  return { cls: 'local' };
}

// ---------- stage 1: every e-filer row of the advanced search (blank criteria = all filers), with filer ids resolved for
// candidate rows whose office is (or may be) a state office. Cached as RAW/LA/adv-rows.json.
// The grid only pages forward ("Next"; its "go to page" box is ignored by the server), so the search is split by the
// form's Year box (election year) into one search per year, read by a few sessions at once, plus the rows that carry no
// election date or a date before 1800 (the full search sorted by Election Date, read until the rows dated 1800 or later begin). Every page's rows are cached
// as RAW/LA/adv/{unit}-{page}.json, so an interrupted crawl resumes; the rows read must add up to the record count the
// site states for the whole search.
async function crawlRows() {
  const f = path.join(DIR, 'adv-rows.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')).map(r => (r.id && (r.id = r.id.trim()), r)); // ids in the agency's filer list carry a trailing space
  const AD = path.join(DIR, 'adv'); fs.mkdirSync(AD, { recursive: true });
  const lf = L.get(ST, SITE + 'SearchEfilingContributors.aspx', 'filer-list.html');
  const lh = fs.readFileSync(lf, 'latin1');
  const names = [...lh.matchAll(/<li class="rcbItem">([^<]*)<\/li>/g)].map(m => ent(m[1]));
  const lids = JSON.parse(/"itemData":(\[[^\]]*\])/.exec(lh)[1]).map(x => x.value.trim());
  if (names.length !== lids.length) throw new Error('filer list names/ids differ');
  const byName = new Map();
  names.forEach((n, i) => { const parts = n.split(', '); for (let k = 1; k < parts.length; k++) { const full = (parts.slice(k).join(', ') + ' ' + parts.slice(0, k).join(', ')).replace(/\s+/g, ' ').trim().toLowerCase(); const s = byName.get(full) || new Set(); s.add(lids[i]); byName.set(full, s); } });
  const { execFile } = require('child_process');
  const YEARS = []; for (let y = 1800; y <= 3001; y++) YEARS.push(String(y)); // the box takes an exact year; the agency files undated-election rows as 1/1/3000 or 1/1/3001, and some dates carry typos
  const units = ['none', ...YEARS];
  const unitsFile = path.join(AD, 'units.json'); const done_ = fs.existsSync(unitsFile) ? JSON.parse(fs.readFileSync(unitsFile, 'utf8')) : {}; // units read completely: row count
  const W = 4; let total = done_.total == null ? null : done_.total; const count = {}; let done = 0;
  const pageFile = (u, p) => path.join(AD, `${u}-${p}.json`);
  const rowRe = /id="(ctl00_ContentPlaceHolder1_ResultsGridView_ctl\d+)_FullNameLinkButton"[^>]*>([^<]*)<\/a>\s*<\/td><td[^>]*>\s*<span[^>]*>([^<]*)<\/span>\s*<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td>/g;
  const stated = r => { const m = /([\d,]+) records? were found/.exec(r); return m ? +m[1].replace(/,/g, '') : /No records|0 records/i.test(r) ? 0 : null; };
  const worker = async w => {
    const jar = path.join(AD, `jar${w}.txt`), body = path.join(AD, `body${w}.txt`), hdr = path.join(AD, `hdr${w}.txt`);
    const c = (args) => new Promise((res, rej) => { const go = a => execFile('curl.exe', ['-s', '-f', '--max-time', '180', '-c', jar, '-b', jar, '-A', UA, ...args], { encoding: 'latin1', maxBuffer: 1 << 29, windowsHide: true }, (e, out) => e ? (a < 4 ? setTimeout(() => go(a + 1), 5000 * (a + 1)) : rej(e)) : res(out)); go(0); });
    const p = (url, page, extra, more = []) => { fs.writeFileSync(body, Object.entries({ ...hidden(page), ...extra }).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')); return c([...more, '--data-binary', '@' + body, url]); };
    for (let ui = w; ui < units.length; ui += W) {
      const u = units[ui];
      if (done_[u] != null) { count[u] = done_[u]; continue; }
      if (fs.existsSync(jar)) fs.unlinkSync(jar);
      const s = await c([SITE + 'SearchByNameAdv.aspx']);
      let r = await p(SITE + 'SearchByNameAdv.aspx', s, { __EVENTTARGET: 'ctl00$ContentPlaceHolder1$SearchLinkButton', __EVENTARGUMENT: '', 'ctl00$ContentPlaceHolder1$NameTextBox': '', 'ctl00$ContentPlaceHolder1$OfficeTextBox': '', 'ctl00$ContentPlaceHolder1$YearTextBox': u === 'none' ? '' : u }, ['-L']);
      const n = stated(r);
      if (n === null) throw new Error('record count not read for search unit ' + u);
      if (u === 'none') {
        total = done_.total = n;
        for (let t = 0; t < 2; t++) {
          r = await p(SITE + 'SearchResultsAdv.aspx', r, { __EVENTTARGET: 'ctl00$ContentPlaceHolder1$ResultsGridView', __EVENTARGUMENT: 'Sort$ElectionDate' });
          if (!ent([...r.matchAll(rowRe)][0][4])) break;
          if (t === 1) throw new Error('sorting by Election Date did not bring the undated rows first');
        }
      }
      if (!n) { count[u] = done_[u] = 0; fs.writeFileSync(unitsFile, JSON.stringify(done_)); continue; }
      const pages = +((/CurrentPageLabel">of (\d+)</.exec(r) || [, '1'])[1]);
      let got = 0;
      for (let page = 1; page <= pages; page++) {
        if (page > 1) r = await p(SITE + 'SearchResultsAdv.aspx', r, { __EVENTTARGET: '', __EVENTARGUMENT: '', 'ctl00$ContentPlaceHolder1$ResultsGridView$ctl01$NextLinkButton': 'Next' });
        const at = (/ctl01\$GotoPageTextBox" type="text" value="(\d+)"/.exec(r) || [, pages === 1 ? '1' : ''])[1];
        if (+at !== page) throw new Error(`unit ${u}: expected result page ${page}, the site returned page ${at}`);
        let rows;
        if (fs.existsSync(pageFile(u, page))) rows = JSON.parse(fs.readFileSync(pageFile(u, page), 'utf8'));
        else {
          const ms = [...r.matchAll(rowRe)];
          if (!ms.length) throw new Error(`no rows on unit ${u} page ${page}`);
          rows = [];
          for (const m of ms) {
            const row = { name: ent(m[2]), type: ent(m[3]), el: ent(m[4]), office: ent(m[5]), id: null };
            if (u === 'none' && row.el && !(+(iso(row.el) || '9999').slice(0, 4) < 1800)) continue; // 'none': undated rows and dates before 1800 (typos such as 10/4/0200), which sort first
            if (u !== 'none' && !(iso(row.el) || '').startsWith(u)) throw new Error(`unit ${u} page ${page}: row dated ${row.el}`);
            const hit = byName.get(row.name.toLowerCase());
            if (row.type === 'Candidate' && classify(row.office).cls !== 'local' && hit && hit.size === 1) { row.id = [...hit][0]; row.idBy = 'list'; }
            else if (row.type === 'Candidate' && classify(row.office).cls !== 'local') {
              const target = m[1].replace(/_/g, '$') + '$FullNameLinkButton';
              await p(SITE + 'SearchResultsAdv.aspx', r, { __EVENTTARGET: target, __EVENTARGUMENT: '' }, ['-D', hdr]);
              const loc = /Location: \S*FilerID=([A-Z0-9]+)/i.exec(fs.readFileSync(hdr, 'latin1'));
              if (!loc) throw new Error('no filer id for ' + row.name + ` on unit ${u} page ${page}`);
              row.id = loc[1];
            }
            rows.push(row);
          }
          fs.writeFileSync(pageFile(u, page), JSON.stringify(rows));
        }
        got += rows.length;
        if (u === 'none' && rows.length < 20) break; // the rows dated 1800 or later begin on this page
      }
      if (u !== 'none' && got !== n) throw new Error(`unit ${u}: read ${got} rows, the site states ${n}`);
      count[u] = done_[u] = got; fs.writeFileSync(unitsFile, JSON.stringify(done_));
      console.log('search unit', u, got, 'rows;', ++done, 'units done');
    }
  };
  await Promise.all(Array.from({ length: W }, (_, w) => worker(w)));
  const rows = [];
  for (const u of units) for (let page = 1; fs.existsSync(pageFile(u, page)); page++) rows.push(...JSON.parse(fs.readFileSync(pageFile(u, page), 'utf8')));
  if (rows.length !== total) throw new Error(`read ${rows.length} search rows, the site states ${total} records for the whole search`);
  fs.writeFileSync(f, JSON.stringify(rows));
  return rows;
}

// ---------- parallel cached downloads (a few at a time)
const { execFile } = require('child_process');
async function fetchMany(jobs, conc = 4) {
  const todo = jobs.filter(j => !(fs.existsSync(j.file) && fs.statSync(j.file).size > 0));
  let i = 0, done = 0; const failed = [];
  const one = j => new Promise(res => {
    fs.mkdirSync(path.dirname(j.file), { recursive: true });
    const tmp = j.file + '.part';
    const go = a => execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-o', tmp, j.url], { windowsHide: true }, err => {
      if (!err && fs.existsSync(tmp) && fs.statSync(tmp).size > 0 && (!j.check || j.check(tmp))) {
        // a scanner may hold the new file for a moment (EBUSY): retry the rename
        const mv = k => { try { fs.renameSync(tmp, j.file); res(); } catch (e) { if (k >= 30) { failed.push(j); return res(); } setTimeout(() => mv(k + 1), 2000); } };
        return mv(0);
      }
      if (a < 3) return setTimeout(() => go(a + 1), 4000 * (a + 1));
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp); failed.push(j); res();
    });
    go(0);
  });
  await Promise.all(Array.from({ length: conc }, async () => { while (i < todo.length) { await one(todo[i++]); if (++done % 250 === 0) console.log('downloaded', done, 'of', todo.length); } }));
  return failed;
}

// ---------- stage 2: a filer's page = every report it e-filed
const filerUrl = id => `${SITE}ViewEFiler.aspx?FilerID=${id}`;
const filerFile = id => path.join(DIR, 'filers', id + '.html');
function parseFiler(id) {
  const h = fs.readFileSync(filerFile(id), 'latin1');
  const name = ent((/FilerDetailsFormView_FullNameLabel"[^>]*>([^<]*)</.exec(h) || [, ''])[1]);
  const kind = ent((/Electronically Filed Reports for ([^:<]+):/.exec(h) || [, ''])[1]);
  const reports = [];
  for (const tr of h.split(/<\/tr>/i)) {
    const form = /_Label2">([^<]*)</.exec(tr); if (!form) continue;
    const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
    const rep = /ShowEForm\.aspx\?ReportID=(\d+)">LA-\d+</.exec(td[2] || '');
    if (!rep) throw new Error('report number not read on ' + id);
    const sup = /Superseded by LA-(\d+)/.exec(td[2]);
    const el = ent(td[1].replace(/<[^>]+>/g, ' '));
    reports.push({ form: form[1].trim(), type: ent((/_Label3">\(([^)<]*)\)/.exec(tr) || [, ''])[1]), el: iso(el) || el, n: rep[1], sup: sup ? sup[1] : null,
      from: iso(ent(td[3] || '')), to: iso(ent(td[4] || '')), filed: iso(ent(td[5] || '')) });
  }
  return { id, name, kind, reports };
}

// ---------- stage 3: a report's Summary Page as the agency renders it (pdf)
const pdfUrl = n => `${SITE}ShowEFormPDF.aspx?Save=PDF&ReportID=${n}`;
const pdfFile = n => path.join(DIR, 'pdf', Math.floor(n / 1000) + '', n + '.pdf');
const isPdf = f => { const b = Buffer.alloc(5); const fd = fs.openSync(f, 'r'); fs.readSync(fd, b, 0, 5, 0); fs.closeSync(fd); return b.toString() === '%PDF-'; };
// periodic reports with itemized schedules: F102 candidate, F202 committee, F300 proposition/recall, F305 other person;
// the special-report forms (103, 104, 203, 204, 301, 306, 307) repeat activity the next periodic report carries.
// Only F102 and F202 are read for a Summary Page; F300/F305 ship their itemized contributors and payees.
const PERIODIC = ['F102', 'F202', 'F300', 'F305'];
const SUMMARY = ['F102', 'F202'];
const LINES = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18'];
function parseSummary(n) {
  let t;
  try { t = execFileSync('pdftotext', ['-layout', '-l', '12', pdfFile(n), '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { return { err: 'pdftotext failed' }; }
  const out = { };
  const rn = /Report Number:\s*(\d+)/.exec(t); if (!rn || rn[1] !== String(n)) return { err: 'report number on pdf ' + (rn && rn[1]) };
  const per = /This report covers from\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+through\s+(\d{1,2}\/\d{1,2}\/\d{4})/.exec(t);
  if (per) { out.from = iso(per[1]); out.to = iso(per[2]); }
  const prim = /Date of Primary\s+(\d{1,2}\/\d{1,2}\/\d{4})/.exec(t); if (prim) out.primary = iso(prim[1]);
  const a = t.search(/^\s*SUMMARY PAGE\s+This Period/m); if (a < 0) return { err: 'no summary page', ...out };
  const b = t.indexOf('SUMMARY PAGE (continued)', a);
  const seg = t.slice(a, b > 0 ? b : undefined);
  const amts = [...seg.matchAll(/\$\s*(\(?-?\s*[\d,]*\.\d\d\)?)/g)].map(m => cents(m[1]));
  const split3 = /\n\s*3a\./.test(seg) && /\n\s*3b\./.test(seg);
  const want = split3 ? 19 : 18;
  if (amts.length !== want) return { err: `summary page: ${amts.length} amounts, expected ${want}`, ...out };
  const v = split3 ? [amts[0], amts[1], amts[2] + amts[3], ...amts.slice(4)] : amts; // 3 = 3a + 3b on the newer form
  LINES.forEach((k, i) => { out['l' + k] = v[i]; });
  if (split3) { out.l3a = amts[2]; out.l3b = amts[3]; }
  return out;
}

// Committee's Report (Form 202) Summary Page, lines 1-20 (3a/3b on the newer form). The page's amounts are read in the
// order the agency's pdf lays them out (pdftotext -raw): receipts 1-8, disbursements 9-16, financial summary 17-20.
function parseSummary202(n) {
  let t;
  try { t = execFileSync('pdftotext', ['-raw', '-l', '12', pdfFile(n), '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { return { err: 'pdftotext failed' }; }
  const bar = /\*(\d+)\*/.exec(t) || /Report Number:\s*(\d+)/.exec(t);
  if (!bar || bar[1] !== String(n)) return { err: 'report number on pdf ' + (bar && bar[1]) };
  const a = t.search(/SUMMARY PAGE\s*\n\s*RECEIPTS/); if (a < 0) return { err: 'no summary page' };
  const b = t.indexOf('SUMMARY PAGE (continued)', a);
  const seg = t.slice(a, b > 0 ? b : undefined);
  const amts = [...seg.matchAll(/\$\s*(\(?-?\s*[\d,]*\.\d\d\)?)/g)].map(m => cents(m[1]));
  const split3 = /\n\s*3a\./.test(seg) && /\n\s*3b\./.test(seg);
  const want = split3 ? 21 : 20;
  if (amts.length !== want) return { err: `summary page: ${amts.length} amounts, expected ${want}` };
  const v = split3 ? [amts[0], amts[1], amts[2] + amts[3], ...amts.slice(4)] : amts;
  const out = {};
  for (let i = 1; i <= 20; i++) out['l' + i] = v[i - 1];
  return out;
}

// ---------- stage 4: itemized rows of the downloadable files (quoted CSV, fields may hold line breaks)
async function streamCsv(file, onRow) {
  const s = fs.createReadStream(file, { encoding: 'latin1', highWaterMark: 1 << 20 });
  let head = null, row = [], cur = '', q = 0, prev = '';
  const end = () => { row.push(cur); cur = ''; if (!head) head = row.map(x => x.replace(/^\xEF\xBB\xBF/, '').trim()); else if (row.length > 1 || row[0] !== '') onRow(Object.fromEntries(head.map((k, i) => [k, row[i] == null ? '' : row[i]]))); row = []; };
  // q: 0 outside quotes, 1 inside, 2 just saw a quote inside quotes (closing quote or the first of a doubled one)
  for await (const chunk of s) {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (q === 2) { if (ch === '"') { cur += '"'; q = 1; continue; } q = 0; }
      if (q === 1) { if (ch === '"') q = 2; else cur += ch; continue; }
      if (ch === '"') q = 1; else if (ch === ',') { row.push(cur); cur = ''; } else if (ch === '\n') { if (prev === '\r') cur = cur.replace(/\r$/, ''); end(); } else cur += ch;
      prev = ch;
    }
  }
  if (cur || row.length) end();
}

module.exports = { classify, crawlRows, parseFiler, parseSummary, streamCsv };
if (require.main === module && process.argv[2] === 'crawl') crawlRows().then(r => console.log(r.length, 'rows'), e => { console.error(e); process.exit(1); });
else if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });

// ---------- build
async function main() {
  const rows = await crawlRows();
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8').replace(/^﻿/, ''));
  const notes = [];

  // filer -> election -> classification from the office texts filed for that election
  const fe = new Map();
  for (const r of rows) {
    if (!r.id) continue;
    const el = iso(r.el) || (r.el || '');
    const c = classify(r.office);
    let m = fe.get(r.id); if (!m) fe.set(r.id, m = new Map());
    const e = m.get(el) || { el, texts: [], cls: [] }; e.texts.push(r.office); e.cls.push(c); m.set(el, e);
  }
  const decide = e => {
    const st = e.cls.filter(c => c.cls === 'state');
    if (st.length) {
      // the most specific state classification: one naming a seat, then the longest office text
      const offices = [...new Set(st.map(c => c.office))];
      const pick = offices.length === 1 ? offices[0] : offices.find(o => o !== 'Legislature') || offices[0];
      const cs = st.filter(c => c.office === pick || (pick !== 'Legislature' && c.office === 'Legislature'));
      const seats = [...new Set(cs.map(c => c.seat).filter(Boolean))];
      const texts = e.texts.filter((t, i) => e.cls[i].cls === 'state');
      return { cls: 'state', office: pick, chamber: (st.find(c => c.chamber) || {}).chamber || null, seat: seats.length === 1 ? seats[0] : seats.length ? seats.join('; ') : null, filed: texts.sort((a, b) => b.length - a.length)[0], mixed: offices.length > 1 };
    }
    if (e.cls.some(c => c.cls === 'local')) return { cls: 'local', filed: e.texts[e.cls.findIndex(c => c.cls === 'local')] };
    return { cls: 'ambiguous', filed: e.texts[0] };
  };
  // every filer the agency lists (its e-filer list: candidates of every office, PACs, party and other committees, other
  // persons), plus any filer id a search row resolved to
  const lh = fs.readFileSync(path.join(DIR, 'filer-list.html'), 'latin1');
  const listIds = JSON.parse(/"itemData":(\[[^\]]*\])/.exec(lh)[1]).map(x => x.value.trim());
  const ids = [...new Set([...listIds, ...fe.keys()])];
  console.log(rows.length, 'search rows;', ids.length, 'filers');

  // filer pages
  let failed = await fetchMany(ids.map(id => ({ url: filerUrl(id), file: filerFile(id), check: f => /Electronically Filed Reports for/.test(fs.readFileSync(f, 'latin1')) })));
  if (failed.length) throw new Error('filer pages not downloaded: ' + failed.map(j => j.url).join(' '));
  const filers = ids.map(parseFiler);
  // an id taken from the filer list by name is kept for an election only when that filer's own page lists a report
  // for that election date
  for (const F of filers) {
    const els = new Set(F.reports.map(r => r.el));
    for (const r of rows) if (r.id === F.id && r.idBy === 'list' && /^\d{4}-/.test(iso(r.el) || '') && iso(r.el) < '3000' && !els.has(iso(r.el))) { // 1/1/3000 and 1/1/3001: the agency's rows without an election
      const m = fe.get(F.id); const e = m && m.get(iso(r.el));
      if (e) { m.delete(iso(r.el)); notes.push(`Not included: search row "${r.name}" (${r.el}, ${r.office}) matched filer ${F.id} by name, but that filer's page has no report for ${r.el}`); }
    }
  }

  // reports in scope: Form 102, not superseded, election 2016 or later (or Annual with a period from 2016 on), any office
  // the filer's search rows for local offices carry no filer id; they are found by the filer's name (rows of another
  // filer id excluded) so that a report for a local candidacy is told apart from one whose office is not on file
  const byName = new Map();
  for (const r of rows) { if (r.type !== 'Candidate') continue; const k = r.name.toLowerCase(); const a = byName.get(k) || []; a.push(r); byName.set(k, a); }
  const localEls = F => { const m = new Map(); for (const r of byName.get(F.name.toLowerCase()) || []) { if (r.id && r.id !== F.id) continue; const el = iso(r.el); if (!el || el >= '3000' || classify(r.office).cls !== 'local') continue; m.set(el, { el, local: true, filed: ent(r.office) }); } return m; };
  const unknown = { cls: 'state', office: null, chamber: null, seat: null, filed: null };
  const scope = [];
  for (const F of filers) {
    const els = fe.get(F.id) || new Map();
    const loc = localEls(F);
    const dated = [...els.values(), ...[...loc.values()].filter(e => !els.has(e.el))].filter(e => /^\d{4}-/.test(e.el)).sort((a, b) => a.el.localeCompare(b.el));
    for (const r of F.reports) {
      if (!PERIODIC.includes(r.form) || r.sup) continue;
      let cyc, d;
      if (/^\d{4}-\d\d-\d\d$/.test(r.el)) {
        if (r.el < FROM) continue;
        const e = els.get(r.el); cyc = 'Election of ' + r.el;
        // no row with this filer's id for this election: the office from a same-name local row, otherwise not on file
        d = e ? decide(e) : loc.has(r.el) ? { cls: 'local', filed: loc.get(r.el).filed } : unknown;
      } else {
        if (!r.from || r.from < FROM) continue;
        // a report the agency files under "Annual": the office of the filer's latest election on or before the period end
        const prior = dated.filter(e => e.el <= r.to); const e = prior[prior.length - 1];
        cyc = 'Annual ' + r.to.slice(0, 4);
        d = !e ? unknown : e.local ? { cls: 'local', filed: e.filed } : decide(e); if (e) r.officeFrom = e.el;
      }
      // a local candidacy ships with its office as filed
      if (d.cls === 'local') d = { cls: 'state', office: d.filed || null, chamber: null, seat: null, filed: d.filed, local: true };
      // a judicial office whose filed text does not say which court ships with the office as filed
      if (d.cls === 'ambiguous') d = { cls: 'state', office: d.filed || null, chamber: null, seat: null, filed: d.filed };
      scope.push({ F, r, cyc, d });
    }
  }
  console.log(scope.length, 'Form 102 reports in scope');
  const sscope = scope.filter(s => SUMMARY.includes(s.r.form));
  console.log(sscope.length, 'reports with a Summary Page');
  failed = await fetchMany(sscope.map(s => ({ url: pdfUrl(s.r.n), file: pdfFile(+s.r.n), check: isPdf })), 32);
  for (const j of failed) notes.push(`Report pdf not served by the agency: ${j.url}`);
  const sumFile = path.join(DIR, 'summaries.json');
  const sums = fs.existsSync(sumFile) ? JSON.parse(fs.readFileSync(sumFile, 'utf8')) : {};
  let parsed = 0;
  for (const s of sscope) { if (sums[s.r.n] && !sums[s.r.n].err) continue; if (!fs.existsSync(pdfFile(+s.r.n))) continue; sums[s.r.n] = s.r.form === 'F202' ? parseSummary202(+s.r.n) : parseSummary(+s.r.n); if (++parsed % 500 === 0) { console.log('parsed', parsed); fs.writeFileSync(sumFile, JSON.stringify(sums)); } }
  fs.writeFileSync(sumFile, JSON.stringify(sums));

  // itemized rows of the reports in scope
  const want = new Set(scope.map(s => 'LA-' + s.r.n));
  const items = new Map(); const add = (n, k, x) => { let o = items.get(n); if (!o) items.set(n, o = { con: [], exp: [], loan: [] }); o[k].push(x); };
  const rangeFiles = ['2016_to_2019', '2020_to_2023', '2024_to_2027'];
  for (const y of rangeFiles) {
    await streamCsv(L.local(ST, `Contributions_${y}.csv`), x => { if (want.has(x.ReportNumber)) add(x.ReportNumber, 'con', x); });
    await streamCsv(L.local(ST, `Expenditures_${y}.csv`), x => { if (want.has(x.ReportNumber)) add(x.ReportNumber, 'exp', x); });
    console.log('read itemized files', y);
  }

  // records: one per filer per cycle
  const checks = [];
  const groups = new Map();
  for (const s of scope) { const k = s.F.id + '|' + s.cyc; let g = groups.get(k); if (!g) groups.set(k, g = { F: s.F, cyc: s.cyc, d: s.d, list: [] }); g.list.push(s); }
  const link = linker(roster, groups);
  const out = [];
  // continuity across every Form 102 report of a filer whose periods abut
  const byFiler = new Map(); for (const s of scope) { const a = byFiler.get(s.F.id) || []; a.push(s); byFiler.set(s.F.id, a); }
  const nextDay = d => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
  for (const g of groups.values()) {
    const { F, cyc, d } = g;
    const id = link.get(F.id) || null;
    const who = id || F.name;
    const reps = g.list.map(s => ({ ...s.r, S: SUMMARY.includes(s.r.form) ? sums[s.r.n] || { err: 'pdf not available' } : { skip: true } })).sort((a, b) => (a.from || '').localeCompare(b.from || '') || a.n - b.n);
    let raised = 0, spent = 0, contrib = 0, ok = 0, cash = null;
    for (const r of reps) {
      const S = r.S, tag = `${cyc} LA-${r.n} (${r.type} ${r.from}..${r.to})`;
      if (S.skip) continue;
      if (S.err) { notes.push(`${F.name} ${tag}: summary page not read (${S.err})`); continue; }
      const is2 = r.form === 'F202';
      if (S.blank) notes.push(`${F.name} ${tag}: summary page leaves line${S.blank.length > 1 ? 's' : ''} ${S.blank.join(', ')} blank (read as $0)`);
      ok++; raised += S.l8; spent += is2 ? S.l16 : S.l13; contrib += S.l4; cash = is2 ? S.l20 : S.l18;
      const it = items.get('LA-' + r.n) || { con: [], exp: [], loan: [] };
      const sum = (a, f) => a.filter(f).reduce((t, x) => t + cents(x.ContributionAmt || x.ExpenditureAmt || x.LoanAmt), 0);
      const chk = (what, ours, official) => checks.push({ who, rec: F.id + '|' + cyc, cycle: cyc, what: `${tag}: ${what}`, ours, official });
      const T = v => String(v || '').trim();
      if (is2) {
        chk('line 4 total contributions = lines 1+2+3', usd(S.l1 + S.l2 + S.l3), usd(S.l4));
        chk('line 8 total receipts = lines 4+5+6+7', usd(S.l4 + S.l5 + S.l6 + S.l7), usd(S.l8));
        chk('line 12 total expenditures = lines 9+10+11', usd(S.l9 + S.l10 + S.l11), usd(S.l12));
        chk('line 16 total disbursements = lines 12+13+14+15', usd(S.l12 + S.l13 + S.l14 + S.l15), usd(S.l16));
        chk('line 18 receipts less in-kind = line 8 - line 2', usd(S.l8 - S.l2), usd(S.l18));
        chk('line 19 disbursements less in-kind = line 16 - line 10', usd(S.l16 - S.l10), usd(S.l19));
        chk('funds at close (line 20) = beginning + receipts - disbursements', usd(S.l17 + S.l18 - S.l19), usd(S.l20));
        chk('itemized Schedule A-1 contributions = line 1', usd(sum(it.con, x => T(x.ContributionType) === 'CONTRIB')), usd(S.l1));
        chk('itemized Schedule A-2 in-kind = line 2', usd(sum(it.con, x => T(x.ContributionType) === 'IN-KIND')), usd(S.l2));
        chk('itemized Schedule A-3 other receipts = line 5', usd(sum(it.con, x => T(x.ContributionType) === 'OTHER')), usd(S.l5));
        chk('itemized Schedule E-1 expenditures = line 9', usd(sum(it.exp, x => T(x.Schedule) === 'E-1')), usd(S.l9));
        chk('itemized Schedule E-2 in-kind expenditures = line 10', usd(sum(it.exp, x => T(x.Schedule) === 'E-2')), usd(S.l10));
        chk('itemized Schedule E-3 contributions to candidates = line 11', usd(sum(it.exp, x => T(x.Schedule) === 'E-3')), usd(S.l11));
        chk('itemized Schedule E-4 other disbursements = line 13', usd(sum(it.exp, x => T(x.Schedule) === 'E-4')), usd(S.l13));
        continue;
      }
      chk('line 4 total contributions = lines 1+2+3', usd(S.l1 + S.l2 + S.l3), usd(S.l4));
      chk('line 8 total receipts = lines 4+5+6+7', usd(S.l4 + S.l5 + S.l6 + S.l7), usd(S.l8));
      chk('line 13 total disbursements = lines 9+10+11+12', usd(S.l9 + S.l10 + S.l11 + S.l12), usd(S.l13));
      chk('funds at close = beginning + receipts - disbursements - in-kind (line 18)', usd(S.l14 + S.l15 - S.l16 - S.l17), usd(S.l18));
      chk('itemized Schedule A-1 contributions = line 1', usd(sum(it.con, x => T(x.ContributionType) === 'CONTRIB')), usd(S.l1));
      chk('itemized Schedule A-2 in-kind = line 2', usd(sum(it.con, x => T(x.ContributionType) === 'IN-KIND')), usd(S.l2));
      chk('itemized Schedule A-3 other receipts = line 5', usd(sum(it.con, x => T(x.ContributionType) === 'OTHER')), usd(S.l5));
      chk('itemized Schedule E-1 expenditures = line 9', usd(sum(it.exp, x => T(x.Schedule) === 'E-1')), usd(S.l9));
      chk('itemized Schedule E-2 other disbursements = line 10', usd(sum(it.exp, x => T(x.Schedule) === 'E-2')), usd(S.l10));
    }
    // every contributor (Schedules A-1 and A-2, anonymous included) and every itemized payee (all E schedules) of the
    // cycle's reports, as filed; a report whose summary page was not read still contributes its itemized rows
    const cm = new Map(), pm = new Map();
    for (const r of reps) {
      const it = items.get('LA-' + r.n) || { con: [], exp: [] };
      for (const x of it.con) {
        if (!['CONTRIB', 'IN-KIND', 'ANON'].includes(String(x.ContributionType).trim())) continue;
        const nm = ent(x.ContributorName); const place = [ent(x.ContributorCity), ent(x.ContributorrState || x.ContributorState)].filter(Boolean).join(', ');
        const k = nm + '|' + place; const e = cm.get(k) || [nm, 0, 0, place, '']; e[1] += cents(x.ContributionAmt); e[2]++; cm.set(k, e);
      }
      for (const x of it.exp) {
        const nm = ent(x.RecipientName); const e = pm.get(nm) || [nm, 0, 0, new Map()]; e[1] += cents(x.ExpenditureAmt); e[2]++; const p = ent(x.ExpenditureDescription); if (p) e[3].set(p, (e[3].get(p) || 0) + 1); pm.set(nm, e);
      }
    }
    const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
    const payees = [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], [...e[3].entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '']);
    const good = reps.filter(r => !r.S.err);
    out.push({
      rec: F.id + '|' + cyc, name: F.name, type: F.kind || null, office: d.office, officeFiled: d.filed, district: d.seat || null, party: null, committee: F.kind === 'Candidate' ? null : F.name, local: d.local || undefined, id, cycle: cyc,
      from: reps[0].from, to: reps[reps.length - 1].to,
      raised: good.length ? usd(raised) : null, spent: good.length ? usd(spent) : null, cash: good.length ? usd(cash) : null, contributions: good.length ? usd(contrib) : null,
      top: contributors.filter(x => x[1] > 0).slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
      reports: reps.map(r => 'LA-' + r.n), reportsRead: good.length,
      src: { url: filerUrl(F.id), label: `Louisiana Board of Ethics — ${F.name}, e-filed reports` },
    });
  }
  // continuity: line 14 (beginning) = the previous report's line 18 when the periods abut
  for (const [fid, list] of byFiler) {
    const reps = list.filter(s => SUMMARY.includes(s.r.form)).map(s => ({ ...s.r, S: sums[s.r.n] || {}, cyc: s.cyc })).filter(r => !r.S.err && r.from && r.to).sort((a, b) => a.from.localeCompare(b.from) || a.n - b.n);
    for (let i = 1; i < reps.length; i++) {
      const p = reps[i - 1], c = reps[i];
      if (nextDay(p.to) !== c.from || p.form !== c.form) continue;
      const is2 = c.form === 'F202', lb = is2 ? 17 : 14, le = is2 ? 20 : 18;
      checks.push({ who: link.get(fid) || list[0].F.name, rec: fid + '|' + c.cyc, cycle: c.cyc, what: `${c.cyc} LA-${c.n} beginning funds (line ${lb}) = LA-${p.n} funds at close (line ${le})`, ours: usd(p.S['l' + le]), official: usd(c.S['l' + lb]) });
    }
  }
  for (const n of notes.slice(0, 20)) console.log('note:', n);
  console.log(notes.length, 'notes');
  L.write(ST, {
    authority: 'Louisiana Board of Ethics (Ethics Administration Program)',
    cycle: 'Every election from 2016 on as the agency groups reports (Election Date), plus reports filed under "Annual" (one cycle per year), through the latest filed report',
    sources: [
      { label: 'Advanced Search of Campaign Finance E-Filers', url: SITE + 'SearchByNameAdv.aspx' },
      { label: 'E-filed reports per filer', url: SITE + 'ViewEFiler.aspx' },
      { label: 'E-filed report (Summary Page)', url: SITE + 'ShowEFormPDF.aspx?Save=PDF&ReportID=' },
      { label: 'Campaign Finance Downloadable Reports (contributions, expenditures, loans)', url: SITE + 'ShowPremadereports.aspx' },
    ],
    filers: out, checks, notes,
  });
}

// officeholder links: filer's state office + seat = roster office + district, same surname, compatible first name;
// exactly one filer per roster member and one roster member per filer, else no link
function linker(roster, groups) {
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z" ()]/g, ' ').replace(/\s+/g, ' ').trim();
  const SUF = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'dr', 'md']);
  const parts = n => norm(n).replace(/["()]/g, ' ').split(' ').filter(w => w && !SUF.has(w));
  const STATEWIDE = { Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'Commissioner of Agriculture and Forestry': 'Commissioner of Agriculture and Forestry', 'Commissioner of Insurance': 'Commissioner of Insurance' };
  // the roster's short first names and the full names filed with the agency
  const NICK = { chuck: 'charles', debbie: 'deborah', ed: 'edward', jeff: 'jeffrey', joe: 'joseph', mike: 'michael', nicky: 'nicholas', robby: 'robert', tony: 'anthony', liz: 'elizabeth', vinney: 'vincent' };
  const cand = new Map(); // roster id -> Set(filer ids)
  for (const g of groups.values()) {
    const { F, d } = g;
    for (const p of roster) {
      const seats = String(d.seat || '').split('; '); // a filer whose search rows give more than one seat for the election
      const officeOk = p.office === 'upper' ? d.chamber === 'upper' && seats.includes(String(p.district))
        : p.office === 'lower' ? d.chamber === 'lower' && seats.includes(String(p.district))
        : STATEWIDE[p.office] === d.office;
      if (!officeOk) continue;
      const a = parts(p.name), b = parts(F.name);
      // surname: the roster's last word, or either half of a hyphenated surname (Jackson-Andrews)
      const sur = String(p.name).trim().split(/\s+/).pop(); const surs = [a[a.length - 1], ...(/-/.test(sur) ? parts(sur.replace(/-/g, ' ')) : [])];
      if (!surs.some(s => b.includes(s))) continue;
      const first = a[0]; const raw = norm(F.name);
      if (!(b.includes(NICK[first]) || b[0] === first || b[0].startsWith(first) || first.startsWith(b[0]) || raw.includes('"' + first) || raw.includes('(' + first) || b.includes(first))) continue;
      let s = cand.get(p.id); if (!s) cand.set(p.id, s = new Set()); s.add(F.id);
    }
  }
  const byFiler = new Map();
  for (const [pid, s] of cand) if (s.size === 1) { const fid = [...s][0]; byFiler.set(fid, byFiler.has(fid) ? '!' : pid); }
  const out = new Map(); for (const [fid, pid] of byFiler) if (pid !== '!') out.set(fid, pid);
  return out;
}
