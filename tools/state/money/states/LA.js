'use strict';
// Louisiana — Board of Ethics / Ethics Administration Program, campaign finance (www.ethics.la.gov/CampaignFinanceSearch).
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

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ent = s => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(d).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const cents = v => { const s = String(v).replace(/[$,\s"]/g, ''); const neg = /^\(.*\)$/.test(s) || s.startsWith('-'); const n = Math.round(Number(s.replace(/[()\-]/g, '')) * 100); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return neg ? -n : n; };
const usd = c => c / 100;

// ---------- HTTP (curl, one request at a time, retried; the site is a plain ASP.NET WebForms app)
const JAR = path.join(DIR, 'cookies.txt');
function curl(args, enc = 'latin1') {
  for (let a = 0; ; a++) {
    try { return execFileSync('curl.exe', ['-s', '-f', '--max-time', '180', '-c', JAR, '-b', JAR, '-A', UA, ...args], { encoding: enc, maxBuffer: 1 << 29, windowsHide: true }); }
    catch (e) { if (a >= 4) throw e; sleep(5000 * (a + 1)); }
  }
}
const hidden = h => { const o = {}; for (const m of h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)) o[m[1]] = m[2]; return o; };
const BODY = path.join(DIR, 'post-body.txt');
function post(url, page, extra, more = []) {
  fs.writeFileSync(BODY, Object.entries({ ...hidden(page), ...extra }).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'));
  return curl([...more, '--data-binary', '@' + BODY, url]);
}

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
function crawlRows() {
  const f = path.join(DIR, 'adv-rows.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  if (fs.existsSync(JAR)) fs.unlinkSync(JAR);
  const s = curl([SITE + 'SearchByNameAdv.aspx']);
  let r = post(SITE + 'SearchByNameAdv.aspx', s, { __EVENTTARGET: 'ctl00$ContentPlaceHolder1$SearchLinkButton', __EVENTARGUMENT: '', 'ctl00$ContentPlaceHolder1$NameTextBox': '', 'ctl00$ContentPlaceHolder1$OfficeTextBox': '', 'ctl00$ContentPlaceHolder1$YearTextBox': '' }, ['-L']);
  const pages = +((/CurrentPageLabel">of (\d+)</.exec(r) || [, '0'])[1]);
  if (!pages) throw new Error('page count not read on the results page');
  // the agency's list of every e-filer ("Last, First" -> filer id, from the contributions search page). A search row's name
  // ("First Last") that matches exactly one list entry takes that id; any other row is resolved by posting back its name
  // link (the site redirects to ViewEFiler.aspx?FilerID=...). main() verifies each id against the filer's own reports.
  const lf = L.get(ST, SITE + 'SearchEfilingContributors.aspx', 'filer-list.html');
  const lh = fs.readFileSync(lf, 'latin1');
  const names = [...lh.matchAll(/<li class="rcbItem">([^<]*)<\/li>/g)].map(m => ent(m[1]));
  const lids = JSON.parse(/"itemData":(\[[^\]]*\])/.exec(lh)[1]).map(x => x.value);
  if (names.length !== lids.length) throw new Error('filer list names/ids differ');
  const byName = new Map();
  names.forEach((n, i) => { const parts = n.split(', '); for (let k = 1; k < parts.length; k++) { const full = (parts.slice(k).join(', ') + ' ' + parts.slice(0, k).join(', ')).replace(/\s+/g, ' ').trim().toLowerCase(); const s = byName.get(full) || new Set(); s.add(lids[i]); byName.set(full, s); } });
  const rows = []; let page = 0, posted = 0;
  for (;;) {
    page++;
    const re = /id="(ctl00_ContentPlaceHolder1_ResultsGridView_ctl\d+)_FullNameLinkButton"[^>]*>([^<]*)<\/a>\s*<\/td><td[^>]*>\s*<span[^>]*>([^<]*)<\/span>\s*<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td>/g;
    const got = [...r.matchAll(re)];
    if (!got.length) throw new Error('no rows on results page ' + page);
    for (const m of got) {
      const row = { name: ent(m[2]), type: ent(m[3]), el: ent(m[4]), office: ent(m[5]), id: null };
      const hit = byName.get(row.name.toLowerCase());
      if (row.type === 'Candidate' && classify(row.office).cls !== 'local' && hit && hit.size === 1) { row.id = [...hit][0]; row.idBy = 'list'; }
      else if (row.type === 'Candidate' && classify(row.office).cls !== 'local') {
        posted++;
        const target = m[1].replace(/_/g, '$') + '$FullNameLinkButton';
        const hdr = path.join(DIR, 'post-hdr.txt');
        post(SITE + 'SearchResultsAdv.aspx', r, { __EVENTTARGET: target, __EVENTARGUMENT: '' }, ['-D', hdr]);
        const loc = /Location: \S*FilerID=([A-Z0-9]+)/i.exec(fs.readFileSync(hdr, 'latin1'));
        if (!loc) throw new Error('no filer id for ' + row.name + ' on page ' + page);
        row.id = loc[1];
      }
      rows.push(row);
    }
    if (page % 25 === 0) console.log('search page', page, 'of', pages, rows.length, 'rows,', posted, 'ids by postback');
    if (/NextLinkButton[^>]*disabled/.test(r) || !/NextLinkButton/.test(r)) break;
    r = post(SITE + 'SearchResultsAdv.aspx', r, { __EVENTTARGET: '', __EVENTARGUMENT: '', 'ctl00$ContentPlaceHolder1$ResultsGridView$ctl01$NextLinkButton': 'Next' });
  }
  if (page !== pages) throw new Error(`read ${page} result pages, the site states ${pages}`);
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
    const go = a => execFile('curl.exe', ['-s', '-f', '--max-time', '300', '-A', UA, '-o', tmp, j.url], { windowsHide: true }, err => {
      if (!err && fs.existsSync(tmp) && fs.statSync(tmp).size > 0 && (!j.check || j.check(tmp))) { fs.renameSync(tmp, j.file); return res(); }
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

// ---------- stage 4: itemized rows of the downloadable files (quoted CSV, fields may hold line breaks)
async function streamCsv(file, onRow) {
  const s = fs.createReadStream(file, { encoding: 'latin1', highWaterMark: 1 << 20 });
  let head = null, row = [], cur = '', q = 0, prev = '';
  const end = () => { row.push(cur); cur = ''; if (!head) head = row.map(x => x.replace(/^ï»¿/, '').trim()); else if (row.length > 1 || row[0] !== '') onRow(Object.fromEntries(head.map((k, i) => [k, row[i] == null ? '' : row[i]]))); row = []; };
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
if (require.main === module && process.argv[2] === 'crawl') console.log(crawlRows().length, 'rows');
else if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });

// ---------- build
async function main() {
  const rows = crawlRows();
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
    if (e.cls.some(c => c.cls === 'local')) return { cls: 'local' };
    return { cls: 'ambiguous', filed: e.texts[0] };
  };
  const ids = [...fe.keys()].filter(id => [...fe.get(id).values()].some(e => decide(e).cls !== 'local'));
  console.log(rows.length, 'search rows;', ids.length, 'filers with a state (or undetermined) office');

  // filer pages
  let failed = await fetchMany(ids.map(id => ({ url: filerUrl(id), file: filerFile(id), check: f => /Electronically Filed Reports for/.test(fs.readFileSync(f, 'latin1')) })));
  if (failed.length) throw new Error('filer pages not downloaded: ' + failed.map(j => j.url).join(' '));
  const filers = ids.map(parseFiler);
  // an id taken from the filer list by name is kept for an election only when that filer's own page lists a report
  // for that election date
  for (const F of filers) {
    const els = new Set(F.reports.map(r => r.el));
    for (const r of rows) if (r.id === F.id && r.idBy === 'list' && /^\d{4}-/.test(iso(r.el) || '') && !els.has(iso(r.el))) {
      const m = fe.get(F.id); const e = m && m.get(iso(r.el));
      if (e) { m.delete(iso(r.el)); notes.push(`Not included: search row "${r.name}" (${r.el}, ${r.office}) matched filer ${F.id} by name, but that filer's page has no report for ${r.el}`); }
    }
  }

  // reports in scope: Form 102, not superseded, election 2016 or later (or Annual with a period from 2016 on), state office
  const scope = [];
  const ambiguous = [];
  for (const F of filers) {
    const els = fe.get(F.id);
    const dated = [...els.values()].filter(e => /^\d{4}-/.test(e.el)).sort((a, b) => a.el.localeCompare(b.el));
    for (const r of F.reports) {
      if (r.form !== 'F102' || r.sup) continue;
      let cyc, d;
      if (/^\d{4}-\d\d-\d\d$/.test(r.el)) {
        if (r.el < FROM) continue;
        const e = els.get(r.el); d = e ? decide(e) : null; cyc = 'Election of ' + r.el;
        if (!e) { ambiguous.push(`${F.name} (${F.id}) report LA-${r.n}: election ${r.el} has no office row in the filer search`); continue; }
      } else {
        if (!r.from || r.from < FROM) continue;
        // a report the agency files under "Annual": the office of the filer's latest election on or before the period end
        const prior = dated.filter(e => e.el <= r.to); const e = prior[prior.length - 1];
        if (!e) { ambiguous.push(`${F.name} (${F.id}) annual report LA-${r.n}: no earlier election in the filer search`); continue; }
        d = decide(e); cyc = 'Annual ' + r.to.slice(0, 4); r.officeFrom = e.el;
      }
      if (d.cls === 'local') continue;
      if (d.cls === 'ambiguous') { ambiguous.push(`${F.name} (${F.id}) LA-${r.n}: office as filed "${d.filed}" does not say which court`); continue; }
      scope.push({ F, r, cyc, d });
    }
  }
  console.log(scope.length, 'Form 102 reports in scope');
  failed = await fetchMany(scope.map(s => ({ url: pdfUrl(s.r.n), file: pdfFile(+s.r.n), check: isPdf })), 4);
  for (const j of failed) notes.push(`Report pdf not served by the agency: ${j.url}`);
  const sumFile = path.join(DIR, 'summaries.json');
  const sums = fs.existsSync(sumFile) ? JSON.parse(fs.readFileSync(sumFile, 'utf8')) : {};
  let parsed = 0;
  for (const s of scope) { if (sums[s.r.n] && !sums[s.r.n].err) continue; if (!fs.existsSync(pdfFile(+s.r.n))) continue; sums[s.r.n] = parseSummary(+s.r.n); if (++parsed % 500 === 0) { console.log('parsed', parsed); fs.writeFileSync(sumFile, JSON.stringify(sums)); } }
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
    const reps = g.list.map(s => ({ ...s.r, S: sums[s.r.n] || { err: 'pdf not available' } })).sort((a, b) => (a.from || '').localeCompare(b.from || '') || a.n - b.n);
    let raised = 0, spent = 0, contrib = 0, ok = 0, cash = null;
    for (const r of reps) {
      const S = r.S, tag = `${cyc} LA-${r.n} (${r.type} ${r.from}..${r.to})`;
      if (S.err) { notes.push(`${F.name} ${tag}: summary page not read (${S.err})`); continue; }
      ok++; raised += S.l8; spent += S.l13; contrib += S.l4; cash = S.l18;
      const it = items.get('LA-' + r.n) || { con: [], exp: [], loan: [] };
      const sum = (a, f) => a.filter(f).reduce((t, x) => t + cents(x.ContributionAmt || x.ExpenditureAmt || x.LoanAmt), 0);
      checks.push({ who, what: `${tag}: line 4 total contributions = lines 1+2+3`, ours: usd(S.l1 + S.l2 + S.l3), official: usd(S.l4) });
      checks.push({ who, what: `${tag}: line 8 total receipts = lines 4+5+6+7`, ours: usd(S.l4 + S.l5 + S.l6 + S.l7), official: usd(S.l8) });
      checks.push({ who, what: `${tag}: line 13 total disbursements = lines 9+10+11+12`, ours: usd(S.l9 + S.l10 + S.l11 + S.l12), official: usd(S.l13) });
      checks.push({ who, what: `${tag}: funds at close = beginning + receipts - disbursements - in-kind (line 18)`, ours: usd(S.l14 + S.l15 - S.l16 - S.l17), official: usd(S.l18) });
      checks.push({ who, what: `${tag}: itemized Schedule A-1 contributions = line 1`, ours: usd(sum(it.con, x => x.ContributionType === 'CONTRIB')), official: usd(S.l1) });
      checks.push({ who, what: `${tag}: itemized Schedule A-2 in-kind = line 2`, ours: usd(sum(it.con, x => x.ContributionType === 'IN-KIND')), official: usd(S.l2) });
      checks.push({ who, what: `${tag}: itemized Schedule A-3 other receipts = line 5`, ours: usd(sum(it.con, x => x.ContributionType === 'OTHER')), official: usd(S.l5) });
      checks.push({ who, what: `${tag}: itemized Schedule E-1 expenditures = line 9`, ours: usd(sum(it.exp, x => x.Schedule === 'E-1')), official: usd(S.l9) });
      checks.push({ who, what: `${tag}: itemized Schedule E-2 other disbursements = line 10`, ours: usd(sum(it.exp, x => x.Schedule === 'E-2')), official: usd(S.l10) });
    }
    // every contributor (Schedules A-1 and A-2) and payee (E-1 and E-2) of the cycle's reports, as filed
    const cm = new Map(), pm = new Map();
    for (const r of reps) {
      if (r.S.err) continue;
      const it = items.get('LA-' + r.n) || { con: [], exp: [] };
      for (const x of it.con) {
        if (x.ContributionType !== 'CONTRIB' && x.ContributionType !== 'IN-KIND') continue;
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
      name: F.name, office: d.office, officeFiled: d.filed, district: d.seat || null, party: null, committee: null, id, cycle: cyc,
      from: reps[0].from, to: reps[reps.length - 1].to,
      raised: good.length ? usd(raised) : null, spent: good.length ? usd(spent) : null, cash: good.length ? usd(cash) : null, contributions: good.length ? usd(contrib) : null,
      top: contributors.filter(x => x[1] > 0).slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
      reports: reps.map(r => 'LA-' + r.n), reportsRead: good.length,
      src: { url: filerUrl(F.id), label: `Louisiana Board of Ethics — ${F.name}, e-filed reports` },
    });
  }
  // continuity: line 14 (beginning) = the previous report's line 18 when the periods abut
  for (const [fid, list] of byFiler) {
    const reps = list.map(s => ({ ...s.r, S: sums[s.r.n] || {}, cyc: s.cyc })).filter(r => !r.S.err && r.from && r.to).sort((a, b) => a.from.localeCompare(b.from) || a.n - b.n);
    for (let i = 1; i < reps.length; i++) {
      const p = reps[i - 1], c = reps[i];
      if (nextDay(p.to) !== c.from) continue;
      checks.push({ who: link.get(fid) || list[0].F.name, what: `${c.cyc} LA-${c.n} beginning funds (line 14) = LA-${p.n} funds at close (line 18)`, ours: usd(p.S.l18), official: usd(c.S.l14) });
    }
  }
  for (const a of ambiguous) notes.push('Not included, office level not determinable: ' + a);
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
  const cand = new Map(); // roster id -> Set(filer ids)
  for (const g of groups.values()) {
    const { F, d } = g;
    for (const p of roster) {
      const officeOk = p.office === 'upper' ? d.chamber === 'upper' && d.seat === String(p.district)
        : p.office === 'lower' ? d.chamber === 'lower' && d.seat === String(p.district)
        : STATEWIDE[p.office] === d.office;
      if (!officeOk) continue;
      const a = parts(p.name), b = parts(F.name);
      if (!b.includes(a[a.length - 1])) continue;
      const first = a[0]; const raw = norm(F.name);
      if (!(b[0] === first || b[0].startsWith(first) || first.startsWith(b[0]) || raw.includes('"' + first) || raw.includes('(' + first) || b.includes(first))) continue;
      let s = cand.get(p.id); if (!s) cand.set(p.id, s = new Set()); s.add(F.id);
    }
  }
  const byFiler = new Map();
  for (const [pid, s] of cand) if (s.size === 1) { const fid = [...s][0]; byFiler.set(fid, byFiler.has(fid) ? '!' : pid); }
  const out = new Map(); for (const [fid, pid] of byFiler) if (pid !== '!') out.set(fid, pid);
  return out;
}
