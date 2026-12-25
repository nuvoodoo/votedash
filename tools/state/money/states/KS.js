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
        sleep(+process.env.KS_PACE || 1200);   // one sequential client, paced (the SOS site refuses faster clients with 403)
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
    if (!r.latest || fs.existsSync(f)) continue;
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
    const main = res;
    for (const [sch, btn] of process.env.KS_SCHED_C ? [['a', 'lnkbtnScheduleAView'], ['c', 'lnkbtnScheduleCView']] : [['a', 'lnkbtnScheduleAView']]) {
      const x = S.req(main.url, { ...hid(main.body), __EVENTTARGET: btn, __EVENTARGUMENT: '' });
      fs.writeFileSync(path.join(D, `${r.key}-${sch}.html`), x.body);
    }
    fs.writeFileSync(f, res.body);
  }
  fs.writeFileSync(doneF, JSON.stringify({ rows: all, fetched: new Date().toISOString() }));
  console.log(key, since, all.length, 'rows');
}

if (process.argv[2] === 'fetch') {
  // node KS.js fetch <office> <districts|-> <filed since mm/dd/yyyy>
  const office = +process.argv[3];
  const ds = [];
  for (const part of (process.argv[4] || '').split(',').filter(x => x && x !== '-')) { const [a, b] = part.split('-').map(Number); for (let d = a; d <= (b || a); d++) ds.push(d); }
  const since = process.argv[5] || START[office] || '01/01/2015';
  for (const d of ds.length ? ds : [null]) {
    try { fetchViewer(office, d, since); } catch (e) { console.log('FAIL', office, d, e.message); if (e.fatal) process.exit(2); }
  }
  process.exit(0);
}
if (process.argv[2] === 'crawl') {
  // one polite sequential pass: current cycles first (phase 1), then every earlier cycle from 2016 on (phase 2)
  const phase = process.argv[3] || '1';
  const plan = [];
  const legis = since => { for (let d = 1; d <= 125; d++) plan.push([7, d, since[7]]); for (let d = 1; d <= 40; d++) plan.push([6, d, since[6]]); };
  if (phase === '1') { legis({ 7: '01/01/2025', 6: '01/01/2025' }); for (const o of [1, 2, 3, 4, 5]) plan.push([o, null, '01/01/2023']); }
  else { for (const o of [1, 2, 3, 4, 5]) plan.push([o, null, '01/01/2015']); legis({ 7: '01/01/2015', 6: '01/01/2013' }); if (phase === '2r') plan.reverse(); }
  let waits = 0;
  for (let i = 0; i < plan.length; i++) {
    const [o, d, s] = plan[i];
    try { fetchViewer(o, d, s); } catch (e) {
      console.log('FAIL', o, d, e.message, new Date().toISOString());
      if (!e.fatal) continue;
      // refused (403): stop sending, check every 5 minutes until the site serves us again, then resume this search
      for (;;) {
        if (++waits > 40) process.exit(2);
        sleep(300000);
        const c = execFileSync('curl.exe', ['-s', '-o', 'NUL', '-w', '%{http_code}', '-A', UA, VB + 'cfr_examiner_entry.aspx'], { encoding: 'utf8', windowsHide: true });
        if (c === '200') { console.log('resumed', new Date().toISOString()); break; }
      }
      i--;
    }
  }
  console.log('crawl phase', phase, 'done');
  process.exit(0);
}

// ---------------------------------------------------------------- KPDC index pages
const KPDC = 'https://kpdc.kansas.gov/campaign-finance/view-submitted-forms-and-reports/';
const IDX = [   // [key, office, cycle label, from, to, path] as listed on the KPDC page
  ['H2016', 7, '2016 Election Cycle', '2015-01-01', '2016-12-31', 'House/2016ElecCycle/HLinks2016EC.htm'],
  ['H2018', 7, '2018 Election Cycle', '2017-01-01', '2018-12-31', 'House/2018ElecCycle/HLinks2018EC.htm'],
  ['H2020', 7, '2020 Election Cycle', '2019-01-01', '2020-12-31', 'House/2020ElecCycle/HLinks2020EC.htm'],
  ['H2022', 7, '2022 Election Cycle', '2021-01-01', '2022-12-31', 'House/2022ElecCycle/HLinks2022EC.htm'],
  ['H2024', 7, '2024 Election Cycle', '2023-01-01', '2024-12-31', 'House/2024ElecCycle/HLinks2024EC.htm'],
  ['H2026', 7, '2026 Election Cycle', '2025-01-01', '2026-12-31', 'House/2026ElecCycle/HLinks2026EC.htm'],
  ['S2016', 6, '2016 Election Cycle', '2013-01-01', '2016-12-31', 'Senate/2016ElecCycle/SLinks2016EC.htm'],
  ['S2018sp', 6, '2018 Special Election', '2017-01-01', '2018-12-31', 'Senate/2018SpecialElection/SLinks2018SpecialElection.htm'],
  ['S2020', 6, '2020 Election Cycle', '2017-01-01', '2020-12-31', 'Senate/2020ElecCycle/SLinks2020EC.htm'],
  ['S2022sp', 6, '2022 Special Election', '2021-01-01', '2022-12-31', 'Senate/2022SpecialElection/SLinks2022SpecialElection.htm'],
  ['S2024', 6, '2024 Election Cycle', '2021-01-01', '2024-12-31', 'Senate/2024ElecCycle/SLinks2024EC.htm'],
  ['S2026sp', 6, '2026 Special Election', '2025-01-01', '2026-12-31', 'Senate/2026SpecialElection/SLinks2026SpecialElection.htm'],
  ['S2028', 6, '2028 Election Cycle', '2025-01-01', '2028-12-31', 'Senate/2028ElecCycle/SLinks2028EC.htm'],
  ['W2018', 0, '2018 Election Cycle', '2015-01-01', '2018-12-31', 'StWide/2018ElecCycle/SWLinks2018EC.htm'],
  ['W2022', 0, '2022 Election Cycle', '2019-01-01', '2022-12-31', 'StWide/2022ElecCycle/SWLinks2022EC.htm'],
  ['W2026', 0, '2026 Election Cycle', '2023-01-01', '2026-12-31', 'StWide/2026ElecCycle/SWLinks2026EC.htm'],
].map(([key, office, label, from, to, p]) => ({ key, office, label, from, to, url: 'http://www.kansas.gov/ethics/CFAScanned/' + p }));
const SECTION = { GUBERNATORIAL: 1, 'SECRETARY OF STATE': 2, 'ATTORNEY GENERAL': 3, 'INSURANCE COMMISSIONER': 4, 'COMMISSIONER OF INSURANCE': 4, 'STATE TREASURER': 5, TREASURER: 5 };
const clean = s => s.replace(/<a [^>]*>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim();
function indexPage(ix) {
  const f = path.join(DIR, 'index', ix.key + '.htm');
  if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync('curl.exe', ['-s', '-f', '-L', '-A', UA, '-o', f, ix.url], { windowsHide: true }); }
  const h = fs.readFileSync(f, 'latin1');
  const out = []; let sec = null;
  for (const tr of h.split(/<tr[\s>]/i).slice(1)) {
    const cells = tr.split(/<td/i).slice(1).map(c => clean(c.replace(/^[^>]*>/, '')));
    const links = [...tr.matchAll(/href="([^"]+\.pdf)"/gi)].map(m => m[1]);
    if (!cells.length) continue;
    const head = Object.keys(SECTION).find(k => cells[0].toUpperCase().startsWith(k) && /CANDIDATES/i.test(cells[0]));
    if (head) { sec = SECTION[head]; continue; }
    if (!links.length) continue;
    let office = ix.office, district = null, name;
    if (ix.office) { if (!/^\d+$/.test(cells[0])) continue; district = String(+cells[0]); name = cells[1]; }
    else { office = sec; name = cells[0]; }
    if (!name || !office) continue;
    const files = links.map(u => u.split('/').pop());
    out.push({ cycle: ix, office, district, name, files, aff: files.some(x => /_Aff/i.test(x)), url: ix.url });
  }
  return out;
}

// ---------------------------------------------------------------- report parsing
const cents = s => { if (s == null) return null; const t = String(s).replace(/[\s$,]/g, ''); if (!t) return null; const neg = /^\(.*\)$/.test(t) || /^-/.test(t); const v = Math.round(Number(t.replace(/[()-]/g, '')) * 100); if (!Number.isFinite(v)) throw new Error('bad amount ' + s); return neg ? -v : v; };
const usd = c => c == null ? null : c / 100;
const span = (h, id) => { const m = new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(h); return m ? clean(m[1]) : null; };
const iso = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
function parseMain(h) {
  return {
    cand: span(h, 'lblCandOrgName'), officeName: span(h, 'lblOfficeSoughtName'), district: span(h, 'lblDistrictNo'),
    amended: /id="chkAmended"[^>]*checked/.test(h), termination: /id="chkTermination"[^>]*checked/.test(h),
    from: iso(span(h, 'lblFileStartDate')), to: iso(span(h, 'lblFileEndDate')), filed: span(h, 'lblDate'),
    l1: cents(span(h, 'lblCashBeginning')), l2: cents(span(h, 'lblTotalContributions')), l3: cents(span(h, 'lblCashThisPeriod')),
    l4: cents(span(h, 'lblTotalExpenditures')), l5: cents(span(h, 'lblCashOnHandClose')), l6: cents(span(h, 'lblInKindContributions')), l7: cents(span(h, 'lblOtherTransactions')),
  };
}
// a schedule's item rows: the cells of each <tr> whose first cell is a date
function itemRows(h) {
  const body = h.slice(h.indexOf('Repeater2') > 0 ? h.indexOf('<tr', h.indexOf('Repeater2') - 3000) : 0);
  const out = [];
  for (const tr of h.split(/<tr[\s>]/i).slice(1)) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
    if (tds.length < 4 || !/^\s*\d\d\/\d\d\/\d\d\s*$/.test(clean(tds[0]))) continue;
    out.push(tds);
  }
  return out;
}
function nameAddr(td) {
  const [nm, rest = ''] = td.split(/<br\s*\/?>/i);
  const after = rest ? td.slice(td.indexOf('</span>', td.indexOf('lblAddress')) + 7) : '';
  const m = /<br\s*\/?>([\s\S]*?)<span/i.exec(after);
  const place = m ? clean(m[1]).replace(/\s+([A-Z]{2})$/, ', $1') : '';
  return { name: clean(nm), place };
}
function parseA(h) {
  const items = itemRows(h).map(t => { const na = nameAddr(t[1]); return { date: clean(t[0]), name: na.name, place: na.place, type: clean(t[2]), occ: clean(t[3].replace(/<br\s*\/?>/gi, ' ')), amt: cents(clean(t[t.length - 1])) }; });
  return { items, itemized: cents(span(h, 'lblTotalItemized')), unitemized: cents(span(h, 'lblTotalUnitemized')), materials: cents(span(h, 'lblPoliticalMaterials')), unknown: cents(span(h, 'lblContributorUnknown')), total: cents(span(h, 'lblTotalReceipts')) };
}
function parseC(h) {
  const items = itemRows(h).map(t => { const na = nameAddr(t[1]); return { date: clean(t[0]), name: na.name, place: na.place, purpose: clean(t[2].split(/<span/i)[0].replace(/<br\s*\/?>/gi, ' ')), amt: cents(clean(t[t.length - 1])) }; });
  return { items, itemized: cents(span(h, 'lblTotalItemizedExpenditures')), unitemized: cents(span(h, 'lblTotalUnitemized')), total: cents(span(h, 'lblTotalExpenditures')) };
}

// ---------------------------------------------------------------- build
if (require.main === module && !process.argv[2]) build();

function build() {
  const roster = require('../../../../server/congress/data/state.json').people.filter(p => p.state === ST)
    .map(p => ({ id: p.id, name: p.name, party: p.party, district: p.district, office: p.kind === 'leg' ? p.role : p.office }));
  // transcriptions of the scanned (paper) filings: RAW/KS/transcribed/{pdf id}.json, one per PDF (cover-page Summary lines read from the rendered scan)
  const TRD = path.join(DIR, 'transcribed'), trans = {};
  for (const f of fs.existsSync(TRD) && !process.env.KS_NOTRANS ? fs.readdirSync(TRD).filter(f => f.endsWith('.json')) : []) { const j = JSON.parse(fs.readFileSync(path.join(TRD, f), 'utf8')); trans[j.id] = j; }
  const notes = [];
  const norm = s => String(s || '').toUpperCase().replace(/&QUOT;|["'.,()]/g, ' ').replace(/\b(JR|SR|II|III|IV)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const OFFNAME = { 7: 'lower', 6: 'upper', 1: 'Governor', 2: 'Secretary of State', 3: 'Attorney General', 4: 'Commissioner of Insurance', 5: 'State Treasurer' };

  // every cached report (latest amendment of each original filing)
  const reps = [];
  const VD = path.join(DIR, 'viewer');
  const covered = new Map();   // viewer search (office-district) -> earliest filed-since date crawled (ISO)
  for (const dir of fs.existsSync(VD) ? fs.readdirSync(VD).filter(d => !d.startsWith('.')) : []) {
    const D = path.join(VD, dir);
    const office = +dir.split('-')[0];
    const rowsAll = new Map();
    const dones = fs.readdirSync(D).filter(f => /^done-/.test(f));
    if (!dones.length) continue;
    covered.set(dir, dones.map(f => f.replace(/done-(\d\d)(\d\d)(\d{4})\.json/, '$3-$1-$2')).sort()[0]);
    for (const f of dones) for (const r of JSON.parse(fs.readFileSync(path.join(D, f), 'utf8')).rows) rowsAll.set(r.key, r);
    const ymd = s => s ? s.replace(/(\d+)\/(\d+)\/(\d+)/, '$3$1$2') : '';
    const grp = new Map();
    for (const r of rowsAll.values()) { const g = norm(r.name) + '|' + r.orig; const o = grp.get(g); if (!o || ymd(r.amend) > ymd(o.amend)) grp.set(g, r); }
    for (const r of grp.values()) {
      const base = { office, district: office >= 6 ? String(+r.d || +dir.split('-')[1]) : null, ckey: `${office}|${office >= 6 ? +dir.split('-')[1] : ''}|${norm(r.name)}`, listName: r.name, orig: r.orig, amend: r.amend };
      if (r.paper) {
        const pf = path.join(D, r.key + '-paper.json');
        if (!fs.existsSync(pf)) { notes.push(`not fetched: ${dir} ${r.name} filed ${r.orig} (paper)`); continue; }
        const pdf = JSON.parse(fs.readFileSync(pf, 'utf8')).pdf;
        const tr = trans[pdf.split('/').pop().replace(/\.pdf$/i, '')];
        if (tr && tr.docs.length) {
          // one report per cover page found in the scan (a PDF can hold several), figures as printed on each cover
          for (const d of tr.docs) reps.push({ ...base, paper: true, pdf, page: d.page, read: true, from: d.from, to: d.to, amended: d.amended, termination: d.termination,
            l1: cents(d.lines['1']), l2: cents(d.lines['2']), l3: cents(d.lines['3']), l4: cents(d.lines['4']), l5: cents(d.lines['5']), l6: cents(d.lines['6']), l7: cents(d.lines['7']) });
        } else reps.push({ ...base, paper: true, pdf, read: false, other: tr && tr.other.length ? tr.other.map(o => o.description).join('; ') : null });
        continue;
      }
      const mf = path.join(D, r.key + '-main.html');
      if (!fs.existsSync(mf)) { notes.push(`not fetched: ${dir} ${r.name} filed ${r.orig}`); continue; }
      const m = parseMain(fs.readFileSync(mf, 'utf8'));
      const af = path.join(D, r.key + '-a.html'), cf = path.join(D, r.key + '-c.html');
      reps.push({ ...base, ...m, read: true, A: fs.existsSync(af) ? parseA(fs.readFileSync(af, 'utf8')) : null, C: fs.existsSync(cf) ? parseC(fs.readFileSync(cf, 'utf8')) : null });
    }
  }
  // the same period filed twice under different original dates: keep the later filing
  const byPeriod = new Map();
  for (const r of reps.filter(r => r.read && r.from && r.to)) {
    const k = r.ckey + '|' + r.from + '|' + r.to, o = byPeriod.get(k);
    if (o) { const later = (new Date(r.filed || r.orig) > new Date(o.filed || o.orig)) ? r : o; const earlier = later === r ? o : r; earlier.dup = true; earlier.by = later; notes.push(`${r.listName} ${r.from}..${r.to}: filed twice (${o.orig}, ${r.orig}); kept the one filed ${later.filed || later.orig}`); byPeriod.set(k, later); }
    else byPeriod.set(k, r);
  }
  const live = reps.filter(r => !r.dup);

  // itemized rows of the paper reports: RAW/KS/transcribed/items/{pdf id}.json (Schedules A contributions, B in-kind, C expenditures,
  // D other transactions/loans, read from the rendered scan by several transcribers, so row shapes differ: objects, or arrays
  // described by "columns"). Each report counts once: rows go to the report whose cover page starts at or before the row's page.
  const shortId = u => String(u).split('/').pop().replace(/\.pdf$/i, '').replace(/^cy\d+_cm\d+_/i, '');
  const IT = {}, ITD = path.join(TRD, 'items');
  for (const f of fs.existsSync(ITD) && !process.env.KS_NOTRANS ? fs.readdirSync(ITD).filter(f => f.endsWith('.json')) : []) { const j = JSON.parse(fs.readFileSync(path.join(ITD, f), 'utf8')); IT[shortId(j.id)] = j; }
  const SCH = { A: 'scheduleA', B: 'scheduleB', C: 'scheduleC', D: 'scheduleD' };
  const placeOf = a => { if (!a) return ''; const s = String(a).replace(/\s+/g, ' ').trim(); const m = /,\s*([^,\/]+?),?\s+([A-Za-z]{2})\.?\s+\d{5}(?:-\d{4})?\s*$/.exec(s); return m ? `${m[1].trim()}, ${m[2].toUpperCase()}` : s; };
  const pcents = v => { if (typeof v === 'number') return Math.round(v * 100); if (typeof v === 'string') { const t = v.replace(/[$,\s]/g, ''); if (/^\(?-?\d+(\.\d+)?\)?$/.test(t)) return cents(t); } return null; };
  function normRow(r, cols) {
    const o = Array.isArray(r) ? Object.fromEntries(r.map((v, i) => [cols && cols[i] !== undefined ? cols[i] : 'c' + i, v])) : r;
    const key = k => Object.keys(o).find(x => x === k || x.startsWith(k + ' '));
    const g = (...ks) => { for (const k of ks) { const kk = key(k); if (kk && o[kk] != null && o[kk] !== '') return o[kk]; } return null; };
    const nm = [g('first_name'), g('last_name')].filter(Boolean).join(' '), nm2 = [g('first_name_2'), g('last_name_2')].filter(Boolean).join(' ');
    const naa = g('name_and_address');
    const name = (nm ? nm + (nm2 ? ' & ' + nm2 : '') : g('name', 'payee', 'vendor', 'n', 'paymentMadeTo')) || naa || '';
    const addr = [g('address', 'a'), g('city'), g('state'), g('zip')].filter(Boolean).join(', ');
    const raw = g('amount', 'amt', 'value', 'balance');
    let amt = pcents(raw), note = g('note');
    if (amt == null && o.amount_best != null) amt = pcents(o.amount_best);
    if (amt == null && raw != null) note = [note, `amount as printed: ${raw}`].filter(Boolean).join('; ');
    return { page: g('page', 'pg', 'pdf_page'), date: g('date', 'd', 'datePaid') || '', name: String(name).trim(), place: placeOf(addr), occ: g('occupation', 'o') || '', type: g('type', 'method', 'payment_method', 'type_of_payment', 'm', 'paymentInfo') || '',
      what: g('purpose', 'p', 'description', 'desc', 'nature', 'stationCallLetters') || '', amt, note: note || '' };
  }
  // attach rows: first live report to claim a (pdf, page) gets it; the dup (superseded) ones only for the reconcile count
  const byPdf = new Map(), claimed = new Set();
  for (const r of [...live, ...reps.filter(r => r.dup)]) { if (!r.paper || !r.pdf) continue; const id = shortId(r.pdf); if (!IT[id]) continue; if (!byPdf.has(id)) byPdf.set(id, []); byPdf.get(id).push(r); }
  for (const [id, rl] of byPdf) {
    const j = IT[id], docs = rl.filter(r => r.page != null).sort((a, b) => a.page - b.page);
    const first = rl.find(r => !r.dup) || rl[0];
    // the report that owns a given pdf page
    const owner = pg => { const c = pg == null ? null : docs.filter(r => r.page <= pg).pop(); return c || docs[0] || first; };
    const own = new Map();
    for (const r of rl) { const k = id + '|' + (r.page ?? ''); if (claimed.has(k) && !r.dup) continue; claimed.add(k); own.set(r, true); }
    for (const [s, sk] of Object.entries(SCH)) j[sk].forEach(row => {
      const n = normRow(row, (j.columns || {})[sk]); n.sch = s;
      let t = owner(n.page); if (!own.has(t)) t = [...own.keys()].find(x => !x.dup) || [...own.keys()][0];
      if (!t) return;
      (t.P ||= { id, A: [], B: [], C: [], D: [], sums: [], notes: [], unreadable: [], pages: [] })[s].push(n);
    });
    for (const [i, t] of [...own.keys()].entries()) {
      const P = t.P ||= { id, A: [], B: [], C: [], D: [], sums: [], notes: [], unreadable: [], pages: [] };
      // sums, notes, unreadable cells and page kinds belong to the report whose pages they describe (all to the only report when there is one)
      const lo = t.page ?? 0, nx = [...own.keys()].filter(x => x.page != null && x.page > lo).map(x => x.page).sort((a, b) => a - b)[0] ?? Infinity;
      const inR = pg => own.size === 1 || pg == null || (pg >= (i === 0 ? 0 : lo) && pg < nx);
      P.pages = (j.pages || []).filter(p => inR(p.page));
      P.unreadable = (j.unreadable || j.unread || []).filter(u => inR(u.page));
      if (i === 0) { P.sums = j.sums || []; P.notes = j.notes || []; }
    }
  }

  // index candidates per cycle
  const idx = IDX.flatMap(indexPage);
  const tokens = s => norm(s).split(' ').filter(Boolean);
  const idxMatch = (office, district, listName, cyc) => {
    const lt = new Set(tokens(listName));
    return idx.filter(c => c.office === office && (office < 6 || c.district === district) && (!cyc || c.cycle === cyc)).filter(c => {
      const [last, first = ''] = c.name.split(','); const lw = tokens(last), fw = tokens(first);
      return lw.length && lw.every(w => lt.has(w)) && (!fw.length || lt.has(fw[0]));
    });
  };
  // cycle of a report from its period end (KPDC cycles); Senate special-election candidates by the KPDC special pages
  const cycleOf = r => {
    const end = r.to || paperEnd(r.orig); if (!end) return null;
    const y = +end.slice(0, 4);
    if (r.office === 6) {
      const sp = IDX.find(c => c.office === 6 && /Special/.test(c.label) && end >= c.from && end <= c.to && idxMatch(6, r.district, r.listName, c).length);
      if (sp) return sp;
      return IDX.find(c => c.office === 6 && !/Special/.test(c.label) && end >= c.from && end <= c.to) || null;
    }
    const pre = r.office === 7 ? 'H' : 'W';
    return IDX.find(c => c.key.startsWith(pre) && end >= c.from && end <= c.to) || null;
  };
  // unread paper filing: period end from the filing date only to place it in a cycle (January filings cover the prior year)
  function paperEnd(orig) { const d = iso(orig); if (!d) return null; return d.slice(5, 7) === '01' ? `${+d.slice(0, 4) - 1}-12-31` : d; }

  // a cycle is complete for a viewer search when the search reached back to the cycle's first day (reports for earlier
  // periods are kept only for the cash-chain check)
  const dirOf = (office, district) => office >= 6 ? `${office}-${district}` : `${office}-sw`;
  const complete = (office, district, c) => { const s = covered.get(dirOf(office, district)); return !!s && s <= c.from; };
  const incomplete = new Set();
  // group into filer-cycles
  const fc = new Map();
  for (const r of live) {
    const c = cycleOf(r); if (!c) { if (process.env.KS_DEBUG) console.log('NOCYCLE', r.listName, r.office, r.district, r.from, r.to, r.orig, r.pdf || ''); continue; }
    if (!complete(r.office, r.district, c)) { incomplete.add(c.label + ' ' + dirOf(r.office, r.district)); continue; }
    const k = r.ckey + '|' + c.key;
    if (!fc.has(k)) fc.set(k, { c, ckey: r.ckey, office: r.office, district: r.district, listName: r.listName, reps: [] });
    fc.get(k).reps.push(r);
  }
  // superseded (earlier of the same period filed twice): kept on the filer record of the filing that replaced it, never summed
  for (const r of reps.filter(r => r.dup)) {
    let by = r.by; while (by.dup && by.by) by = by.by;
    const c = cycleOf(by); const g = c && fc.get(by.ckey + '|' + c.key);
    if (g) (g.sup ||= []).push({ r, by });
  }
  // index-only candidates (no Receipts & Expenditures report in the viewer)
  for (const ic of idx) {
    if (ic.office >= 1 && ic.office <= 5 ? !complete(ic.office, null, ic.cycle) : !complete(ic.office, ic.district, ic.cycle)) continue;
    const hit = [...fc.values()].some(g => g.c === ic.cycle && g.office === ic.office && (ic.office < 6 || g.district === ic.district) && idxMatch(ic.office, ic.district, g.listName, ic.cycle).includes(ic));
    if (!hit) fc.set('idx|' + ic.cycle.key + '|' + ic.office + '|' + ic.district + '|' + ic.name, { c: ic.cycle, ckey: null, office: ic.office, district: ic.district, listName: ic.name, idxOnly: ic, reps: [] });
  }

  const filers = [], checks = [];
  let recN = 0;
  const paperPub = { A: 0, B: 0, C: 0, D: 0 }, paperSup = { A: 0, B: 0, C: 0, D: 0 };
  const all = [...fc.values()].sort((a, b) => a.c.from.localeCompare(b.c.from));
  // every report of a candidate, in period order (for the cash chain across cycles)
  const byCand = new Map();
  for (const r of live.filter(r => r.from)) { if (!byCand.has(r.ckey)) byCand.set(r.ckey, []); byCand.get(r.ckey).push(r); }
  for (const l of byCand.values()) l.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const nextDay0 = d => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
  // A report whose stated period spans other filed reports of the same candidate (the filer typed a whole-year period on a
  // later or consolidating report): the date-adjacent report is the wrong predecessor. If its opening cash equals the closing
  // cash of the last report inside its period it continues them (its figures are additional); if it equals an earlier one
  // inside the period it repeats the later reports (its figures are not added again to the cycle totals).
  for (const l of byCand.values()) for (const r of l) {
    if (!r.read || !r.to || r.l1 == null) continue;
    if (l.some(p => p !== r && p.to && p.l5 != null && nextDay0(p.to) === r.from && p.l5 === r.l1)) continue;
    const inside = l.filter(p => p !== r && p.from >= r.from && p.to <= r.to && !(p.from === r.from && p.to === r.to) && p.l5 != null);
    if (!inside.length) continue;
    const maxTo = inside.map(p => p.to).sort().pop();
    const hitLast = inside.find(p => p.to === maxTo && p.l5 === r.l1), hitEarlier = inside.find(p => p.to < maxTo && p.l5 === r.l1);
    if (hitLast) r.inside = { rep: hitLast, repeats: false }; else if (hitEarlier) r.inside = { rep: hitEarlier, repeats: true };
  }
  const nextDay = d => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

  // officeholder link: same office (+ district), same last and first name as the agency lists the candidate (the viewer's
  // name, or the KPDC index name, which carries nicknames such as Charles "Chuck"); a link found in one cycle carries to the
  // same candidate name in the same seat in other cycles
  for (const g of all) {
    g.rs = g.reps.slice().sort((a, b) => (a.from || paperEnd(a.orig)).localeCompare(b.from || paperEnd(b.orig)));
    const efiled = g.rs.filter(r => !r.paper);
    g.disp = efiled.length ? efiled[efiled.length - 1].cand : null;
    g.im = g.idxOnly ? [g.idxOnly] : idxMatch(g.office, g.district, g.listName, g.c);
    const cands = roster.filter(o => o.office === OFFNAME[g.office] && (g.office < 6 || String(o.district) === g.district));
    const lt = new Set([...tokens(g.listName), ...g.im.flatMap(c => tokens(c.name))]);
    // first name: equal, or the officeholder's short form is the start of the filed name (Ken / Kenneth), 3+ letters
    const link = cands.filter(o => { const t = tokens(o.name); const f0 = t[0]; return lt.has(t[t.length - 1]) && (lt.has(f0) || (f0.length >= 3 && [...lt].some(w => w.startsWith(f0)))); });
    g.link = link.length === 1 ? link[0] : null;
  }
  const linkByKey = new Map();
  for (const g of all) if (g.link && g.ckey) { const s = linkByKey.get(g.ckey) || new Set(); s.add(g.link); linkByKey.set(g.ckey, s); }
  for (const g of all) if (!g.link && g.ckey && linkByKey.has(g.ckey) && linkByKey.get(g.ckey).size === 1) g.link = [...linkByKey.get(g.ckey)][0];

  for (const g of all) {
    const rs = g.rs, disp = g.disp, im = g.im;
    const idxName = im.length === 1 ? im[0].name.replace(/^([^,]+),\s*(.+)$/, '$2 $1') : null;
    const name = disp || idxName || g.listName;
    const office = OFFNAME[g.office];
    const link = g.link ? [g.link] : [];
    const id = g.link ? g.link.id : null;
    const who = id || name;
    const lab = `${g.c.label}${g.district ? ' D' + g.district : ''}`;
    const read = rs.filter(r => r.read);
    const unread = rs.filter(r => !r.read && !r.other);
    const f = {
      name, office, district: g.district, party: id ? { R: 'Republican', D: 'Democratic', I: 'Independent' }[link[0].party] || link[0].party : null, committee: null, id, cycle: g.c.label,
      from: read.length ? read.map(r => r.from).sort()[0] : null, to: read.length ? read.map(r => r.to).sort().slice(-1)[0] : null,
      raised: null, spent: null, cash: null, top: [], contributors: [],
      rec: 'KS' + (recN++),
      reports: rs.map(r => { const e = r.read ? { from: r.from, to: r.to, begin: usd(r.l1), receipts: usd(r.l2), spent: usd(r.l4), end: usd(r.l5), inkind: usd(r.l6), amended: r.amended || undefined, termination: r.termination || undefined, filed: r.paper ? r.orig || r.filed : r.filed, paper: r.paper || undefined, pdf: r.paper ? r.pdf : undefined, page: r.paper ? r.page : undefined } : { filed: r.orig, paper: true, pdf: r.pdf, unread: r.other ? undefined : true, other: r.other || undefined };
        if (r.P) { r.landed = true; e.items = { A: r.P.A.length, B: r.P.B.length, C: r.P.C.length, D: r.P.D.length }; if (r.P.pages.length) e.scanPages = r.P.pages; if (r.P.notes.length) e.notes = r.P.notes; if (r.P.unreadable.length) e.unreadable = r.P.unreadable; }
        return e; }).concat((g.sup || []).map(({ r, by }) => {
        const e = { from: r.from, to: r.to, begin: usd(r.l1), receipts: usd(r.l2), spent: usd(r.l4), end: usd(r.l5), inkind: usd(r.l6), amended: r.amended || undefined, termination: r.termination || undefined, filed: r.filed || r.orig, paper: r.paper || undefined, pdf: r.paper ? r.pdf : undefined, page: r.paper ? r.page : undefined,
          superseded: true, supersededBy: { filed: by.filed || by.orig, pdf: by.paper ? by.pdf : undefined, page: by.paper ? by.page : undefined } };
        const row = it => [it.name, usd(it.amt), it.place, it.occ || it.what || '', it.date];
        const rows = {};
        if (r.P) { r.landed = true; paperSup.A += r.P.A.length; paperSup.B += r.P.B.length; paperSup.C += r.P.C.length; paperSup.D += r.P.D.length; rows.A = r.P.A.map(row); rows.B = r.P.B.map(row); rows.C = r.P.C.map(row); rows.D = r.P.D.map(row); if (r.P.pages.length) e.scanPages = r.P.pages; if (r.P.notes.length) e.notes = r.P.notes; if (r.P.unreadable.length) e.unreadable = r.P.unreadable; }
        else { if (r.A) rows.A = r.A.items.map(it => [it.name, usd(it.amt), it.place, it.occ, it.date]); if (r.C) rows.C = r.C.items.map(it => [it.name, usd(it.amt), it.place, it.purpose, it.date]); }
        e.rows = rows; return e; })),
      src: { url: g.c.url, label: `KPDC ${g.c.label} forms & reports (${{ 7: 'House', 6: 'Senate' }[g.office] || 'Statewide'})` },
    };
    if (g.idxOnly) { f.reports = []; f.statement = g.idxOnly.aff ? 'Affidavit of exemption filed; no Receipts & Expenditures report' : 'No Receipts & Expenditures report filed'; }
    if (rs.length && !unread.length) {
      f.raised = usd(read.reduce((s, r) => s + (r.inside && r.inside.repeats ? 0 : r.l2), 0)); f.spent = usd(read.reduce((s, r) => s + (r.inside && r.inside.repeats ? 0 : r.l4), 0));
    }
    const last = rs[rs.length - 1];
    if (last && last.read) f.cash = usd(last.l5);
    if (unread.length) f.note = `${unread.length} paper-filed report(s) not transcribed; totals omitted`;
    // contributors (Schedule A itemized) and payees (Schedule C)
    const cm = new Map(), pm = new Map(), km = new Map(), loans = [];
    for (const r of rs) {
      if (r.P) {
        for (const it of r.P.A) { const k = norm(it.name) + '|' + norm(it.place); const e = cm.get(k) || [it.name, 0, 0, it.place, it.occ]; e[1] += it.amt || 0; e[2]++; if (!e[4] && it.occ) e[4] = it.occ; cm.set(k, e); paperPub.A++; }
        for (const it of r.P.B) { const k = norm(it.name) + '|' + norm(it.place); const e = km.get(k) || [it.name, 0, 0, it.place, []]; e[1] += it.amt || 0; e[2]++; if (it.what && !e[4].includes(it.what)) e[4].push(it.what); km.set(k, e); paperPub.B++; }
        for (const it of r.P.C) { const k = norm(it.name); const e = pm.get(k) || [it.name, 0, 0, it.what]; e[1] += it.amt || 0; e[2]++; if (!e[3] && it.what) e[3] = it.what; pm.set(k, e); paperPub.C++; }
        // Schedule D rows (other transactions, loans) are listed one by one: [name, amount or balance, 1, place, nature, date]
        for (const it of r.P.D) { loans.push([it.name, usd(it.amt), 1, it.place, it.what, it.date]); paperPub.D++; }
        for (const s of r.P.sums) if (s.ok === false && s.ours !== s.printed) checks.push({ rec: f.rec, who, what: `${r.read ? `${lab} ${r.from}..${r.to}` : `${lab} paper report filed ${r.orig}`} (scanned filing ${r.P.id}): ${s.what}`, ours: s.ours, official: s.printed });
      }
      for (const it of (r.A && r.A.items) || []) { const k = norm(it.name) + '|' + norm(it.place); const e = cm.get(k) || [it.name, 0, 0, it.place, it.occ]; e[1] += it.amt; e[2]++; if (!e[4] && it.occ) e[4] = it.occ; cm.set(k, e); }
      for (const it of (r.C && r.C.items) || []) { const k = norm(it.name); const e = pm.get(k) || [it.name, 0, 0, it.purpose]; e[1] += it.amt; e[2]++; pm.set(k, e); }
    }
    f.contributors = [...cm.values()].map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]).sort((a, b) => b[1] - a[1]);
    f.top = f.contributors.slice(0, 10).map(e => [e[0], e[1]]);
    if (pm.size) f.payees = [...pm.values()].map(e => [e[0], usd(e[1]), e[2], e[3]]).sort((a, b) => b[1] - a[1]);
    if (km.size) f.inkind = [...km.values()].map(e => [e[0], usd(e[1]), e[2], e[3], e[4].join('; ')]).sort((a, b) => b[1] - a[1]);
    if (loans.length) f.loans = loans;
    if (rs.some(r => r.read && !r.paper && !r.A)) f.contributorsPartial = true;
    // checks on every report
    for (const r of read) {
      const per = `${lab} ${r.from}..${r.to}`;
      if (r.l1 != null && r.l2 != null && r.l3 != null) checks.push({ who, what: `${per}: line 1 + line 2 = line 3`, ours: usd(r.l1 + r.l2), official: usd(r.l3) });
      if (r.l3 != null && r.l4 != null && r.l5 != null) checks.push({ who, what: `${per}: line 3 - line 4 = line 5`, ours: usd(r.l3 - r.l4), official: usd(r.l5) });
      if (r.A) {
        if (r.A.itemized != null) checks.push({ who, what: `${per}: Schedule A itemized rows = stated Total Itemized Receipts`, ours: usd(r.A.items.reduce((s, x) => s + x.amt, 0)), official: usd(r.A.itemized) });
        if (r.A.total != null) checks.push({ who, what: `${per}: Schedule A total receipts = summary line 2`, ours: usd(r.A.total), official: usd(r.l2) });
      }
      if (r.C) {
        if (r.C.itemized != null) checks.push({ who, what: `${per}: Schedule C itemized rows = stated Total Itemized Expenditures`, ours: usd(r.C.items.reduce((s, x) => s + x.amt, 0)), official: usd(r.C.itemized) });
        if (r.C.total != null) checks.push({ who, what: `${per}: Schedule C total = summary line 4`, ours: usd(r.C.total), official: usd(r.l4) });
      }
      // cash chain: previous consecutive report's line 5 = this report's line 1
      const seq = byCand.get(r.ckey) || [];
      const adj = seq.filter(p => p !== r && p.to && nextDay(p.to) === r.from);
      const prev = r.inside ? r.inside.rep : (adj.find(p => p.l5 === r.l1) || adj.pop());
      if (r.inside) notes.push(`${name} ${per}: the stated period spans other filed reports; its line 1 (${usd(r.l1)}) equals line 5 of the report for ${prev.from}..${prev.to}, so it is read as ${r.inside.repeats ? 'repeating the later reports (not added again to the cycle totals)' : 'continuing them'}`);
      if (prev) checks.push({ who, what: `${per}: line 1 = line 5 of the report for ${prev.from}..${prev.to}${r.inside ? " (inside this report's stated period)" : ''}`, ours: usd(prev.l5), official: usd(r.l1) });
    }
    filers.push(f);
  }
  const sources = [
    { label: 'Kansas Public Disclosure Commission — View Submitted Forms & Reports (cycle index pages)', url: KPDC },
    ...IDX.map(c => ({ label: `KPDC ${c.label} (${{ 7: 'House', 6: 'Senate', 0: 'Statewide' }[c.office]})`, url: c.url })),
    { label: 'Kansas Secretary of State — Campaign Finance Viewer (Candidate Campaign Filings; e-filed reports and Schedule A)', url: VB + 'cfr_examiner_entry.aspx' },
  ];
  const out = write(ST, { authority: 'Kansas Public Disclosure Commission; reports filed with the Kansas Secretary of State', cycle: 'KPDC election cycles 2016–2028', sources, filers, checks, notes });
  if (process.env.KS_DEBUG === '2') for (const f of filers) console.log('FILER|' + [f.name, f.office, f.district, f.cycle].join('|'));
  const unreadN = reps.filter(r => !r.read).length;
  console.log('reports', reps.length, 'e-filed', reps.filter(r => !r.paper).length, 'paper', reps.filter(r => r.paper).length, 'paper unread', unreadN,
    '| filers', filers.length, 'linked', filers.filter(f => f.id).length, 'officeholders', new Set(filers.filter(f => f.id).map(f => f.id)).size,
    '| contributor rows', filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', filers.reduce((s, f) => s + (f.payees || []).length, 0));
  // reconcile: rows in the transcribed items files vs rows that landed in the built data from paper reports
  const itemTot = { A: 0, B: 0, C: 0, D: 0 }, why = {};
  for (const [id, j] of Object.entries(IT)) {
    const rl = byPdf.get(id) || [];
    for (const s of Object.keys(SCH)) {
      const n = j[SCH[s]].length; itemTot[s] += n; if (!n) continue;
      const landed = rl.reduce((a, r) => a + (r.landed && r.P ? r.P[s].length : 0), 0);
      if (landed !== n) { const k = !rl.length ? 'no viewer listing for this pdf in the cached crawl' : rl.every(r => r.dup) ? 'superseded duplicate filing' : 'cycle not yet complete / unplaced'; why[k] = (why[k] || 0) + (n - landed); }
    }
  }
  console.log('items files', Object.keys(IT).length, '| rows in items files', JSON.stringify(itemTot), '| landed current', JSON.stringify(paperPub), '| landed superseded', JSON.stringify(paperSup), '| not landed', JSON.stringify(why));
  return out;
}
