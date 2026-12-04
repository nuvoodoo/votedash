'use strict';
// Kansas — Kansas Public Disclosure Commission (KPDC); reports filed with and published by the Kansas Secretary of State.
// Sources (both the agencies' own public pages, no login):
//  - KPDC "View Submitted Forms & Reports" index pages, one per office and KPDC-defined election cycle
//    (https://kpdc.kansas.gov/campaign-finance/view-submitted-forms-and-reports/): which candidates filed in which cycle.
//  - Kansas SOS Campaign Finance Viewer (https://sos.ks.gov/elections/cfr_viewer/), "Candidate Campaign Filings":
//    every Receipts & Expenditures Report as filed. E-filed reports are HTML: summary (exp_report_main.aspx: lines 1-7 and
//    the period covered), Schedule A (schedule_a_report.aspx: every itemized receipt + the stated itemized / unitemized /
//    total lines), Schedule C (itemized expenditures). Paper filings are scanned PDFs (srvimages/CampaignFinance/...);
//    their cover-page totals were transcribed by hand from the rendered scan (ks-paper.json, each marked as read from the
//    scan).
// Modes:
//   node KS.js fetch <office> <districts>   crawl the viewer into RAW/KS/viewer/ (office 7 House 1-125, 6 Senate 1-40,
//                                           1 Governor, 2 SoS, 3 AG, 4 Insurance, 5 Treasurer; e.g. "7 1-30")
//   node KS.js                              build data/KS.json from the cached pages
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { RAW, num, write } = require('../lib');

const ST = 'KS';
const DIR = path.join(RAW, ST);
const VB = 'https://sos.ks.gov/elections/cfr_viewer/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const OFFICES = { 7: 'State Representative', 6: 'State Senator', 1: 'Governor', 2: 'Secretary of State', 3: 'Attorney General', 4: 'Insurance Commissioner', 5: 'State Treasurer' };
const START = { 7: '01/01/2015', 6: '01/01/2013' };   // filed-date floor for the search (statewide: 01/01/2015)

// ---------------------------------------------------------------- viewer crawl
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const hid = h => Object.fromEntries([...h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)].map(m => [m[1], m[2].replace(/&amp;/g, '&')]));
function session(tag) {
  const jar = path.join(DIR, 'viewer', `.jar-${tag}`), tmp = jar + '.out';
  let ref = VB + 'cfr_examiner_entry.aspx';
  const reset = () => { if (fs.existsSync(jar)) fs.unlinkSync(jar); ref = VB + 'cfr_examiner_entry.aspx'; };
  function req(url, form, binary) {
    for (let t = 0; ; t++) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        const a = ['-s', '-A', UA, '-b', jar, '-c', jar, '-e', ref, '-o', tmp, '-w', '%{http_code} %{redirect_url}', '--max-time', '180', url];
        if (form) for (const [k, v] of Object.entries(form)) a.push('--data-urlencode', k + '=' + v);
        const w = execFileSync('curl.exe', a, { encoding: 'utf8', windowsHide: true });
        const [code, loc] = w.split(' ');
        ref = url;
        if (code === '302' && loc) return req(new URL(loc, url).href);
        if (code === '403') { const e = new Error('HTTP 403 ' + url); e.fatal = true; throw e; }   // refused: stop, never retry around it
        if (code !== '200') throw new Error('HTTP ' + code + ' ' + url);
        return { url, body: fs.readFileSync(tmp, binary ? null : 'utf8') };
      } catch (e) { if (e.fatal || t >= 4) throw e; sleep(3000 * (t + 1)); }
    }
  }
  return { req, reset };
}
// rows of a results page: original/amendment date, name, paper flag, postback target
function rows(h) {
  const out = [];
  for (const m of h.matchAll(/lblOriginalDate_(\d+)">([^<]*)<\/span>([\s\S]*?)lblDistrictNumber_\d+">([^<]*)</g)) {
    const blk = m[3];
    const am = /lblAmendmentDate_\d+">([^<]*)</.exec(blk);
    const e = /__doPostBack\(&#39;(grdviewCfrResults\$ctl\d+\$lnkbtnName)&#39;[^>]*>([^<]*)</.exec(blk);
    const p = /__doPostBack\(&#39;(grdviewCfrResults\$ctl\d+\$LinkButton1)&#39;[^>]*>([^<]*)</.exec(blk);
    const paper = /title="Paper Filing"/.test(blk);
    const t = paper ? p : (e && e[2].trim() ? e : p);
    out.push({ orig: m[2].trim(), amend: am ? am[1].trim() : '', name: t[2].replace(/\s+/g, ' ').trim(), paper, target: t[1], d: m[4].replace(/[\/\s]/g, '') });
  }
  return out;
}
// one search (office, district, reports filed since `since`); every row's latest amendment is opened and saved
function fetchViewer(office, dist, since) {
  const key = `${office}-${dist || 'sw'}`;
  const D = path.join(DIR, 'viewer', key);
  const doneF = path.join(D, `done-${since.replace(/\//g, '')}.json`);
  if (fs.existsSync(doneF)) return;
  fs.mkdirSync(D, { recursive: true });
  const S = session(key);
  const pages = [];
  const open = () => {
    S.reset();
    let r = S.req(VB + 'cfr_examiner_entry.aspx');
    r = S.req(VB + 'cfr_examiner_entry.aspx', { ...hid(r.body), ddlViewerOptions: 'Candidate', btnSubmit: 'Submit' });
    if (!/drpdownOffice/.test(r.body)) throw new Error('no search form');
    r = S.req(VB + 'cfr_examiner.aspx', { ...hid(r.body), txtFirstName: '', txtLastName: '', drpdownOffice: String(office), txtDistrictNo: dist ? String(dist) : '', drpdownFilingType: 'Receipts and Expenditures Report', txtStartDate: since, txtEndDate: '', btnSearch: 'Submit Search' });
    return r.body;
  };
  // walk every results page
  let page = open(), p = 1;
  if (!/grdviewCfrResults/.test(page)) { fs.writeFileSync(doneF, JSON.stringify({ rows: [], note: 'no results' })); return; }
  for (;;) {
    pages[p] = page;
    if (!new RegExp(`Page\\$${p + 1}&#39;`).test(page)) break;
    page = S.req(VB + 'cfr_examiner_search_results.aspx', { ...hid(page), __EVENTTARGET: 'grdviewCfrResults', __EVENTARGUMENT: 'Page$' + (p + 1) }).body;
    p++;
  }
  const all = [];
  for (let i = 1; i < pages.length; i++) for (const r of rows(pages[i])) all.push({ ...r, page: i });
  // stable file key per row: name|orig|amend + occurrence
  const seen = {};
  for (const r of all) { const k = [r.name, r.orig, r.amend].join('|'); seen[k] = (seen[k] || 0) + 1; r.key = crypto.createHash('md5').update(k + '|' + seen[k]).digest('hex').slice(0, 12); }
  // the latest amendment of each (name, original date) gets its schedules fetched
  const grp = {};
  const ymd = s => s ? s.replace(/(\d+)\/(\d+)\/(\d+)/, '$3$1$2') : '';
  for (const r of all) { const g = r.name.replace(/,/g, '') + '|' + r.orig; if (!grp[g] || ymd(r.amend) > ymd(grp[g].amend)) grp[g] = r; }
  for (const g of Object.values(grp)) g.latest = true;
  for (const r of all) {
    const f = path.join(D, r.key + (r.paper ? '-paper.json' : '-main.html'));
    if (fs.existsSync(f)) continue;
    const click = () => S.req(VB + 'cfr_examiner_search_results.aspx', { ...hid(pages[r.page]), __EVENTTARGET: r.target, __EVENTARGUMENT: '' });
    let res;
    for (let t = 0; ; t++) {
      res = click();
      if (r.paper ? /window\.open\('https:[^']+\.pdf/i.test(res.body) : /exp_report_main/.test(res.url) && /CASH ON HAND AT BEGINNING/.test(res.body)) break;
      if (t >= 2) throw new Error(`${key} row ${r.key} did not open: ${res.url}`);
      // session lost: search again and walk back to this page
      page = open();
      for (let q = 1; q < r.page; q++) page = S.req(VB + 'cfr_examiner_search_results.aspx', { ...hid(page), __EVENTTARGET: 'grdviewCfrResults', __EVENTARGUMENT: 'Page$' + (q + 1) }).body;
      pages[r.page] = page;
    }
    if (r.paper) { fs.writeFileSync(f, JSON.stringify({ pdf: /window\.open\('(https:[^']+\.pdf)/i.exec(res.body)[1] })); continue; }
    if (r.latest) {
      const main = res;
      for (const [sch, btn] of [['a', 'lnkbtnScheduleAView'], ['c', 'lnkbtnScheduleCView']]) {
        const x = S.req(main.url, { ...hid(main.body), __EVENTTARGET: btn, __EVENTARGUMENT: '' });
        fs.writeFileSync(path.join(D, `${r.key}-${sch}.html`), x.body);
      }
    }
    fs.writeFileSync(f, res.body);
  }
  fs.writeFileSync(path.join(D, 'done.json'), JSON.stringify({ rows: all, fetched: new Date().toISOString() }));
  console.log(key, all.length, 'rows');
}

if (process.argv[2] === 'fetch') {
  const office = +process.argv[3];
  const ds = [];
  for (const part of (process.argv[4] || '').split(',').filter(Boolean)) { const [a, b] = part.split('-').map(Number); for (let d = a; d <= (b || a); d++) ds.push(d); }
  for (const d of ds.length ? ds : [null]) {
    try { fetchViewer(office, d); }