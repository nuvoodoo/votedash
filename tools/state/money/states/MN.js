'use strict';
// Minnesota — Campaign Finance and Public Disclosure Board (cfb.mn.gov). Only the Board's own published data.
// EVERY filer the Board publishes: candidate committees (viewer "candidates", search list "candidate"), political committees
// and funds incl. independent expenditure committees (viewer "political-committee-fund", list "pcf") and party units incl.
// local and caucus committees (viewer "party-unit", list "party"), each segment since 2015-2016. Itemized contributions,
// expenditures and independent expenditures come from the Board's "All entities" data downloads (all-contributions.csv,
// all-expenditures.csv, all-independent.csv). Local-office candidates the Board holds (offices other than the legislature,
// statewide offices and the courts) carry local: true. Candidates' 2026 figures: see the Reports paragraph below.
// Candidate committees:
//  * candidate committee list: the Board's candidate search list (cfb.mn.gov/reports/api/searchbox "candidate"): every
//    registration number the candidate viewer knows. Registration numbers under 10000 are candidates who filed for office
//    or an affidavit without registering a committee (no reports); they ship only if the bulk files hold receipts for them.
//  * per committee (candidate viewer, cfb.mn.gov/reports-and-data/viewers/campaign-finance/candidates/{reg}/{year}/):
//    the two-year segments the Board lists (its cycle: "2025 - 2026 Segment"), the "Candidate information" tab (party,
//    office, district for that segment) and the "Financial summary" tab (the Board's per-calendar-year totals: beginning
//    cash, receipts by source, total receipts, expenditures, total expenditures, ending cash, report-through date).
//  * the current year (2026), which the Board's financial summary does not carry yet: the committee's latest 2026
//    Report of Receipts and Expenditures (the Board's PDF, cfb.mn.gov/rptViewer). MN reports are cumulative from Jan 1,
//    so its line 10 (total receipts), line 19 (total expenditures and disbursements) and line 20 (ending cash) are
//    year-to-date figures. The Board's yearly totals equal a year-end report's line 10 cash column and line 19 cash +
//    unpaid-bills columns (in-kind excluded; e.g. Walz 2025: $5,959,506.81 and $3,127,357.04 + $601,025.57), so the
//    same columns are used for the current year.
//  * contributors / payees: the Board's data downloads "Contributions received by all candidates - 2015 to present" and
//    "Expenditures, including contributions made, by all candidates - 2015 to present" (itemized over $200), by the
//    calendar year the Board gives each row.
// One filer record per committee per segment, 2015-2016 on. raised / spent = sum of the Board's total receipts / total
// expenditures for the segment's years (plus the 2026 report's year-to-date lines); cash = the last stated ending cash.
// Checks (per record): each year's beginning cash + total receipts − total expenditures = ending cash; each year's
// ending cash = the next year's beginning cash; the receipt lines by source add up to total receipts; for the 2026
// report: its beginning cash = the Board's 2025 ending cash, and line 1 + line 10 − line 19 = line 20.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const L = require('../lib');

const ST = 'MN';
const B = 'https://cfb.mn.gov';
const VB = B + '/reports-and-data/viewers/campaign-finance/';
// the Board's three viewers by entity type (the bulk files' type codes): candidate committees, political committees / funds, party units
const ENT = { PCC: 'candidates/', PCF: 'political-committee-fund/', PTU: 'party-unit/' };
const V = VB + ENT.PCC;
const vurl = ty => VB + ENT[ty || 'PCC'];
const DL = B + '/reports-and-data/self-help/data-downloads/campaign-finance/';
const DIR = path.join(L.RAW, ST);
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster/MN.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FIRST_SEG = 2016; // segment 2015-2016 and later
const CUR = 2026;      // the current year, not yet in the Board's financial summary

const cents = s => { s = String(s).trim(); const neg = /^\(.*\)$|^-/.test(s); const n = Math.round(Number(s.replace(/[()$,\s-]/g, '')) * 100); if (!Number.isFinite(n)) throw new Error('bad amount ' + s); return neg ? -n : n; };
const $ = c => c == null ? null : Math.round(c) / 100;
const iso = s => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const dec = s => String(s || '').replace(/&amp;/g, '&').replace(/&#39;|&#039;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&#37;/g, '%').trim();
const segOf = y => (y % 2 ? y + 1 : y);                 // a calendar year's segment, named by its end year
const cycleOf = e => `${e - 1}–${e}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- the candidate viewer: one PHP session, page GETs and tab POSTs, cached in RAW/MN -----------------------------
let cookie = '';
async function http(url, opt = {}, tries = 5) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { ...opt, headers: { 'User-Agent': UA, 'Accept-Language': 'en-US', ...(cookie ? { Cookie: cookie } : {}), ...(opt.headers || {}) } });
      const sc = r.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => /^PHPSESSID=/.test(c));
      if (sc.length) cookie = sc[0];
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${url}`);
      return { url: r.url, text: await r.text() };
    } catch (e) { if (i >= tries - 1) throw e; await sleep(1500 * (i + 1)); }
  }
}
const cacheFile = (name, make) => async () => {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  const s = await make(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return s;
};
// segments the viewer lists for a committee: [{ end, label }]
const segments = (id, ty) => cacheFile(`viewer/${id}.json`, async () => {
  const p = await http(`${vurl(ty)}${id}/`);
  const segs = [...p.text.matchAll(/<option[^>]*value="(\d{4})"[^>]*>\s*(\d{4}) - (\d{4}) Segment/g)].map(m => ({ end: +m[1], label: `${m[2]} - ${m[3]} Segment` }));
  return JSON.stringify({ url: p.url, segs });
})().then(JSON.parse);
async function tab(id, end, name, ty) {
  const V = vurl(ty);
  return cacheFile(`tabs/${id}-${end}-${name}.html`, async () => {
    for (let i = 0; i < 4; i++) {
      if (!cookie) await http(`${V}${id}/`);
      const body = new URLSearchParams({ id: String(id), year: String(end), 'year_data[ElectionSegmentEndDate]': String(end), 'year_data[ElectionSegmentStartDate]': String(end - 1), tabname: name });
      const r = await http(`${V}api`, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', Referer: `${V}${id}/${end}/` } });
      let j = null; try { j = JSON.parse(r.text); } catch (e) { /* not JSON: session lost */ }
      if (j && typeof j.tabcontent === 'string') return j.tabcontent;
      cookie = ''; await sleep(1000);
    }
    throw new Error(`no tab content for ${id} ${end} ${name}`);
  })();
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0, done = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); if (++done % 250 === 0) console.log('  ', done, '/', items.length); } }));
  return out;
}

// ---- parsers -------------------------------------------------------------------------------------------------------
// Financial summary tab: one table per calendar year. { year: { label: value } } (amounts in cents, dates ISO)
function financial(html) {
  const years = {};
  for (const t of html.split(/<table class="spec-spreadsheet"?>/).slice(1)) { // committee / party pages omit the closing quote
    const y = /<th colspan="2">\s*(\d{4})\s*-([^<]*)<\/th>/.exec(t); if (!y) continue;
    const v = { kind: dec(y[2]) };
    for (const m of t.matchAll(/<th>([^<]*)<\/th>\s*<td>([^<]*)<\/td>/g)) {
      const k = dec(m[1]), val = dec(m[2]);
      let b;
      if ((b = /^Beginning cash balance as of (.+)$/.exec(k))) { v.beginDate = iso(b[1]); v.begin = cents(val); }
      else if ((b = /^Ending cash balance as of (.+)$/.exec(k))) { v.endDate = iso(b[1]); v.end = cents(val); }
      else if ((b = /^Unpaid bills and loans as of/.exec(k))) v.unpaid = cents(val);
      else if (k === 'Most recent report through') v.through = iso(val);
      else v[k] = /^\(?-?\$/.test(val) ? cents(val) : val;
    }
    years[y[1]] = v;
  }
  return years;
}
function information(html) {
  const row = k => { const m = new RegExp(`<th>${k}</th>([\\s\\S]*?)</tr>`).exec(html); return m ? [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => dec(x[1].replace(/<[^>]+>/g, ''))) : []; };
  const od = row('Office, District');
  return { party: row('Party')[0] || null, office: od[0] || null, district: od[1] || null, registered: iso(row('Registration number, Registration date')[1]), terminated: iso(row('Termination date')[0]) };
}
// committee / party unit information tab: name, kind of committee, registration date, city (no office or district)
function infoEntity(html) {
  const one = re => { const m = re.exec(html); return m ? dec(m[1].replace(/<[^>]+>/g, '')) : null; };
  return { party: null, office: null, district: null, name: one(/<span class="name">([^<]*)<\/span>/), kind: one(/<span class="position">([^<]*)<\/span>/), registered: iso(one(/First registered:\s*([\d\/]+)/)), terminated: iso(one(/(?:Termination|Terminated)[^\d<]*([\d\/]+)/)), city: one(/<span class="city-state-zip">([^<]*)<\/span>/) };
}
// report PDFs listed on the Reports and Data tab: [{ yy, type, period, se, amend, label }]
function reportList(html) {
  const out = [];
  for (const row of html.split(/<\/tr>|<\/li>|<br\s*\/?>/)) {
    for (const m of row.matchAll(/viewPDF\('(\d+)','([^']*)','([^']*)','([^']*)','(\d+)',(\d+)\)"?[^>]*>([^<]*)/g)) out.push({ yy: m[1], type: m[2], period: m[3], se: m[4], reg: m[5], amend: +m[6], label: dec(m[7]) });
  }
  return out;
}
const AMT = String.raw`(\(?-?[\d,]+\.\d\d\)?)`;
// the summary page of a Report of Receipts and Expenditures (pdftotext -raw)
function report(f) {
  const raw = require('child_process').execFileSync('pdftotext', ['-raw', '-f', '1', '-l', '3', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).replace(/\r/g, '').replace(/\f/g, '\n');
  const reg = /Registration Number:\s*(\d+)/.exec(raw), per = /Period Covered:\s*(\d\d\/\d\d\/\d{4}) through (\d\d\/\d\d\/\d{4})/.exec(raw);
  const beg = new RegExp(String.raw`Beginning cash balance (\d\d\/\d\d\/\d{4})[^\n]*\n[^\n]*?\n?${AMT}\n`).exec(raw);
  // line 10: cash, in-kind, total; line 19: cash, unpaid bills, in-kind, total
  const rec = new RegExp(String.raw`\n10 Total Receipts Sum #2 to #9 ${AMT} ${AMT} ${AMT}\n`).exec(raw);
  const exp = new RegExp(String.raw`\nSum #13 to #18 ${AMT} ${AMT} ${AMT} ${AMT}\n`).exec(raw);
  const end = new RegExp(String.raw`#1 \+ #10 - #19[\s\S]{0,80}?balance on\n(\d\d\/\d\d\/\d{4})\n${AMT}\n`).exec(raw);
  if (!reg || !per || !beg || !rec || !exp || !end) return { error: 'summary page not readable' + (raw.trim() ? '' : ' (no text layer)') };
  return { reg: reg[1], from: iso(per[1]), to: iso(per[2]), beginDate: iso(beg[1]), begin: cents(beg[2]), recCash: cents(rec[1]), recTotal: cents(rec[3]), expCash: cents(exp[1]), expUnpaid: cents(exp[2]), expTotal: cents(exp[4]), endDate: iso(end[1]), end: cents(end[2]) };
}

// ---- bulk itemized files (streamed; a quoted field can span lines) -------------------------------------------------
async function stream(f, each) {
  const rl = readline.createInterface({ input: fs.createReadStream(f, 'utf8'), crlfDelay: Infinity });
  let hdr = null, bad = 0;
  const quotes = s => { let n = 0; for (let i = s.indexOf('"'); i >= 0; i = s.indexOf('"', i + 1)) n++; return n; };
  // a record is one or more lines (a quoted field can span lines). The Board writes an embedded quote as "" but in some
  // rows as \" (and in others a field ends in a backslash before its closing quote): try the text as written, then with \" read as "".
  const tryRec = s => {
    for (const t of [s, s.replace(/\\"/g, '""')]) {
      if (quotes(t) % 2) continue;
      const r = L.csv(t)[0] || [];
      if (!hdr || r.length === hdr.length || (r.length === 1 && r[0] === '')) return r;
    }
    return null;
  };
  const queue = [];
  const emit = r => {
    if (!hdr) { hdr = r.map(h => h.replace(/^﻿/, '').trim()); return; }
    if (r.length === 1 && r[0] === '') return;
    each(Object.fromEntries(hdr.map((h, i) => [h, r[i]])));
  };
  const drain = final => {
    while (queue.length) {
      let n = 1, r = null;
      for (; n <= Math.min(8, queue.length); n++) { r = tryRec(queue.slice(0, n).join('\n')); if (r) break; }
      if (r) { queue.splice(0, n); emit(r); continue; }
      if (queue.length < 8 && !final) return; // a record may still be incomplete
      bad++; fs.appendFileSync(path.join(DIR, 'unparsed-rows.txt'), path.basename(f) + ': ' + queue.shift() + '\n');
    }
  };
  for await (const line of rl) { queue.push(line); drain(false); }
  drain(true);
  return bad;
}
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const add = (m, k, a, extra) => { let e = m.get(k); if (!e) m.set(k, e = { a: 0, n: 0, ...extra }); e.a += a; e.n++; return e; };

// ---- officeholder links ------------------------------------------------------------------------------------------
const SUF = /^(jr|sr|ii|iii|iv)$/;
const toks = s => norm(s).replace(/["()]/g, ' ').replace(/[^a-z' -]/g, ' ').split(/[\s-]+/).filter(w => w && !SUF.test(w.replace(/\./g, '')));
const OFFICE_SUFFIX = /\s+(House|Senate|Gov|Lt Gov|Atty Gen|Sec of State|State Aud|Dist Court|Sup Court|App Court)\s+Committee$/;
const candName = committee => clean(committee.replace(OFFICE_SUFFIX, ''));

async function main() {
  // the Board's candidate list
  const SB = `${B}/reports/api/searchbox/${encodeURIComponent(JSON.stringify({ action: 'candidate' }))}`;
  const sb = JSON.parse(L.text(L.get(ST, SB, 'candidate-list.json')));
  const regs = new Map(sb.data.map(r => [+r[0], { id: +r[0], ty: 'PCC', committee: clean(r[1].replace(/ - \d+( \(Terminated\))?$/, '')), terminated: / \(Terminated\)$/.test(r[1]) }]));
  console.log('candidate list:', regs.size, 'registrations');
  // the Board's committee / fund and party unit search lists (same searchbox, action pcf / party)
  for (const [action, ty] of [['pcf', 'PCF'], ['party', 'PTU']]) {
    const u = `${B}/reports/api/searchbox/${encodeURIComponent(JSON.stringify({ action }))}`;
    const lst = JSON.parse(L.text(L.get(ST, u, `list-${action}.json`)));
    for (const r of lst.data) if (!regs.has(+r[0])) regs.set(+r[0], { id: +r[0], ty, committee: clean(r[1].replace(/ - \d+( \(Terminated\))?$/, '')), terminated: / \(Terminated\)$/.test(r[1]) });
    console.log(action, 'list:', lst.data.length, 'registrations');
  }
  if (process.env.MN_PREFETCH) { // MN_PREFETCH=k/n: fill the viewer cache for every n-th committee (several processes share the work)
    const [k, n] = process.env.MN_PREFETCH.split('/').map(Number);
    const mine = [...regs.keys()].filter(id => id >= 10000).sort((a, b) => b - a).filter((id, i) => i % n === k);
    await pool(mine, 8, async id => {
      try {
        const segs = (await segments(id, regs.get(id).ty)).segs.filter(s => s.end >= FIRST_SEG);
        for (const s of segs) { await tab(id, s.end, 'information', regs.get(id).ty); await tab(id, s.end, 'financial', regs.get(id).ty); }
      } catch (e) { /* the import records viewer errors */ }
    });
    return;
  }
  const tyOf = (code, reg) => (ENT[code] ? code : (regs.get(reg) || {}).ty || 'PCF');

  // bulk itemized contributions, expenditures and independent expenditures: every entity ("All" downloads)
  const conF = L.get(ST, `${DL}?download=-2113865252`, 'all-contributions.csv');
  const expF = L.get(ST, `${DL}?download=-1890073264`, 'all-expenditures.csv');
  const ieF = L.get(ST, `${DL}?download=-617535497`, 'all-independent.csv');
  const bulk = new Map(); // `${reg}|${segEnd}` -> { con: Map, pay: Map, rows }
  const slot = (reg, y) => { const k = reg + '|' + segOf(y); let s = bulk.get(k); if (!s) bulk.set(k, s = { con: new Map(), pay: new Map(), nCon: 0, nExp: 0, years: new Set() }); s.years.add(y); return s; };
  const types = { receipt: {}, exp: {} };
  let badRows = 0;
  badRows += await stream(conF, o => {
    const y = +o.Year, reg = +o['Recipient reg num']; if (!(y >= FIRST_SEG - 1)) return;
    types.receipt[o['Receipt type']] = (types.receipt[o['Receipt type']] || 0) + 1;
    const s = slot(reg, y); s.nCon++;
    if (o['Receipt type'] !== 'Contribution') return; // loans payable and miscellaneous income are not contributions
    const name = clean(o.Contributor) || '(name not filed)';
    const e = add(s.con, norm(name), cents(o.Amount), { name, zip: clean(o['Contrib zip']), job: clean(o['Contrib Employer name']), type: o['Contrib type'] });
    if (!e.zip && o['Contrib zip']) e.zip = clean(o['Contrib zip']); if (!e.job && o['Contrib Employer name']) e.job = clean(o['Contrib Employer name']);
    if (!regs.has(reg)) regs.set(reg, { id: reg, ty: tyOf(o['Recipient type'], reg), committee: clean(o.Recipient), terminated: null, fromBulk: true });
    const g = regs.get(reg); if (o['Recipient subtype'] && !g.sub) g.sub = o['Recipient subtype'];
  });
  const ieSeen = new Set(); // independent expenditures the general expenditures file already carries
  const ieKey = (reg, d, a, v) => [reg, d, cents(a), norm(v)].join('|');
  badRows += await stream(expF, o => {
    const y = +o.Year, reg = +o['Committee reg num']; if (!(y >= FIRST_SEG - 1)) return;
    types.exp[o.Type] = (types.exp[o.Type] || 0) + 1;
    const s = slot(reg, y); s.nExp++;
    const name = clean(o['Vendor name']) || clean(o['Affected committee name']) || '(name not filed)';
    const e = add(s.pay, norm(name), cents(o.Amount), { name, purpose: new Set() });
    e.purpose.add(clean(o.Purpose) || o.Type);
    if (/independent/i.test(o.Type)) ieSeen.add(ieKey(reg, o.Date, o.Amount, o['Vendor name']));
    if (!regs.has(reg)) regs.set(reg, { id: reg, ty: tyOf(o['Entity type'], reg), committee: clean(o['Committee name']), terminated: null, fromBulk: true });
    const g = regs.get(reg); if (o['Entity sub-type'] && !g.sub) g.sub = o['Entity sub-type'];
  });
  let ieAdded = 0, ieDup = 0;
  badRows += await stream(ieF, o => {
    const y = +o.Year, reg = +o['Spender Reg Num']; if (!(y >= FIRST_SEG - 1)) return;
    if (ieSeen.has(ieKey(reg, o.Date, o.Amount, o['Vendor name']))) { ieDup++; return; }
    ieAdded++;
    const s = slot(reg, y); s.nExp++;
    const name = clean(o['Vendor name']) || '(name not filed)';
    const e = add(s.pay, norm(name), cents(o.Amount), { name, purpose: new Set() });
    e.purpose.add(`Independent expenditure ${/^for/i.test(o['For /Against']) ? 'for' : 'against'} ${clean(o['Affected Comte Name'])}${clean(o.Purpose) ? ': ' + clean(o.Purpose) : ''}`);
    if (!regs.has(reg)) regs.set(reg, { id: reg, ty: tyOf(o['Spender type'], reg), committee: clean(o.Spender), terminated: null, fromBulk: true });
    const g = regs.get(reg); if (o['Spender sub-type'] && !g.sub) g.sub = o['Spender sub-type'];
  });
  console.log('independent expenditures added:', ieAdded, '; already in the general expenditures file:', ieDup);
  console.log('bulk rows skipped (field count):', badRows, 'receipt types', JSON.stringify(types.receipt), 'expenditure types', JSON.stringify(types.exp));

  // committees: every registration number 10000+ on the list, plus any number that has itemized rows from 2015 on
  const bulkRegs = new Set([...bulk.keys()].map(k => +k.split('|')[0]));
  let ids = [...regs.keys()].filter(id => id >= 10000 || bulkRegs.has(id)).sort((a, b) => a - b);
  if (process.env.MN_ONLY) ids = ids.filter(id => process.env.MN_ONLY.split(',').includes(String(id))); // testing
  console.log('committees to read:', ids.length, '(not read: registration numbers under 10000 with no itemized rows:', regs.size - ids.length, ')');
  const seg = await pool(ids, 14, async id => { try { return (await segments(id, regs.get(id).ty)).segs; } catch (e) { regs.get(id).viewerErr = e.message; return []; } });

  // segment work list
  const work = [];
  ids.forEach((id, i) => {
    const ends = new Set(seg[i].map(s => s.end).filter(e => e >= FIRST_SEG));
    for (const k of bulk.keys()) { const [r, e] = k.split('|').map(Number); if (r === id) ends.add(e); }
    for (const e of ends) work.push({ id, end: e, listed: seg[i].some(s => s.end === e) });
  });
  console.log('committee segments:', work.length);
  for (const w of work) w.ty = regs.get(w.id).ty;
  await pool(work, 14, async w => {
    try {
      const ih = await tab(w.id, w.end, 'information', w.ty);
      w.info = w.ty === 'PCC' ? information(ih) : infoEntity(ih);
      w.fin = financial(await tab(w.id, w.end, 'financial', w.ty));
    } catch (e) { w.info = w.info || { party: null, office: null, district: null }; w.fin = w.fin || {}; w.viewerErr = e.message; }
  });

  // the current year's latest report for candidate committees in the current segment that have no Board summary for it
  // (committees / funds and party units have their current-year summary in the viewer)
  const cur = work.filter(w => w.ty === 'PCC' && w.end === segOf(CUR) && !w.fin[CUR] && !w.viewerErr);
  await pool(cur, 4, async w => {
    const list = reportList(await tab(w.id, w.end, 'reports_data', w.ty)).filter(r => r.yy === String(CUR).slice(2) && r.reg === String(w.id));
    const periods = [...new Set(list.map(r => r.period))]; // the tab lists newest first
    for (const p of periods.slice(0, 3)) {
      const amend = Math.max(...list.filter(r => r.period === p).map(r => r.amend));
      const r = list.find(x => x.period === p && x.amend === 0) || list.find(x => x.period === p);
      const url = `${B}/rptViewer/Main.php?do=viewPDF&downloadpdf=false&year=${r.yy}&type=${r.type}&period=${p}&se=${r.se}&regnum=${w.id}&amend=${amend}`;
      let f; w.pdfUrl = w.pdfUrl || url;
      try { f = L.get(ST, url, `pdf/${w.id}-${r.yy}-${p}-${amend}.pdf`); } catch (e) { w.repErr = (w.repErr || []).concat(`${r.label}: download failed`); continue; }
      if (fs.readFileSync(f).subarray(0, 4).toString() !== '%PDF') { w.repErr = (w.repErr || []).concat(`${r.label}: not a PDF`); fs.unlinkSync(f); continue; }
      const s = report(f);
      if (s.error) { w.repErr = (w.repErr || []).concat(`${r.label}${amend ? ' amendment ' + amend : ''}: ${s.error}`); continue; }
      if (s.reg !== String(w.id)) { w.repErr = (w.repErr || []).concat(`${r.label}: registration number ${s.reg} on the report`); continue; }
      w.rep = { ...s, label: r.label + (amend ? ` (amendment #${amend})` : ''), url };
      break;
    }
  });
  // scanned reports (no text layer), read from the page images: raw/MN/transcribed/mn-2026-scans.csv
  const scanF = path.join(DIR, 'transcribed/mn-2026-scans.csv');
  if (fs.existsSync(scanF)) {
    const [h, ...rs] = L.csv(fs.readFileSync(scanF, 'utf8').replace(/^﻿/, ''));
    for (const r of rs) {
      const o = Object.fromEntries(h.map((k, i) => [k, r[i]]));
      const w = cur.find(x => String(x.id) === o.regnum && !x.rep); if (!w) continue;
      if (!o.line1_beginning_cash) { w.repErr = [`2026 Year-End Report: scanned ${path.basename(o.file)} is a Statement of Intent to Terminate; it states no financial figures`]; continue; }
      w.rep = { reg: o.regnum, from: o.period_from, to: o.period_to, beginDate: o.period_from, begin: cents(o.line1_beginning_cash), recCash: cents(o.line10_cash_receipts || 0), recTotal: cents(o.line10_cash_receipts || 0), expCash: cents(o.line17_cash_expenditures || 0), expUnpaid: cents(o.line17_unpaid_bills || 0), expTotal: cents(o.line17_cash_expenditures || 0), endDate: o.period_to, end: cents(o.line18_ending_cash),
        label: `2026 Year-End Report (scanned, read from the page image, page ${o.page})`, url: w.pdfUrl };
      w.repErr = null;
    }
  }

  // officeholder links: same office and district in the record's segment, and the same surname (unique)
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const OFF = { lower: 'House', upper: 'Senate' };
  const link = new Map(), loose = [], unlinked = [];
  const bySeat = new Map(); // candidate committee records by office | district
  for (const w of work) if (w.ty === 'PCC') { const k = norm(w.info.office) + '|' + String(w.info.district || '').toUpperCase(); (bySeat.get(k) || bySeat.set(k, []).get(k)).push(w); }
  const wk = new Map(work.map(w => [w.id + '|' + w.end, w]));
  for (const p of roster) {
    const off = norm(OFF[p.office] || p.office), dist = p.district == null ? '' : String(p.district).toUpperCase();
    const pt = toks(p.name), last = pt[pt.length - 1], first = pt[0];
    const hits = new Map();
    for (const w of bySeat.get(off + '|' + dist) || []) {
      const [cl, cf = ''] = candName(regs.get(w.id).committee).split(',');
      if (!toks(cl).includes(last)) continue;
      const strict = toks(cf).some(t => t[0] === first[0]);
      hits.set(w.id, strict);
    }
    const strictIds = [...hits].filter(h => h[1]).map(h => h[0]);
    const pick = strictIds.length === 1 ? strictIds[0] : (!strictIds.length && hits.size === 1 ? [...hits.keys()][0] : null);
    if (pick == null) { unlinked.push(`${p.name} (${p.office}${p.district ? ' ' + p.district : ''}): ${hits.size ? hits.size + ' committees match' : 'no committee for this office/district'}`); continue; }
    if (!strictIds.length) loose.push(`${p.name} = ${regs.get(pick).committee}`);
    link.set(pick + '|' + off + '|' + dist, p);
  }

  // filer records
  const filers = [], checks = [];
  let emptyRecs = 0, skippedIdentity = 0;
  for (const w of work.sort((a, b) => a.id - b.id || a.end - b.end)) {
    const c = regs.get(w.id), cyc = cycleOf(w.end), who = `${w.id} ${cyc}`;
    const tag = `${c.committee} (${w.id}), ${cyc}`;
    const yrs = Object.keys(w.fin).map(Number).filter(y => y >= w.end - 1 && y <= w.end).sort();
    const chk = (what, ours, official) => checks.push({ who, rec: who, what: `${tag}: ${what}`, ours: $(ours), official: $(official) });
    let raised = null, spent = null, cash = null, from = null, to = null;
    const RECEIPT_LINES = ['Individuals contributions', 'Lobbyist contributions', 'Committee/fund contributions', 'Party unit contributions', 'Other contributions', 'Public subsidy payments', 'Loans payable income', 'Miscellaneous income'];
    for (const y of yrs) {
      const v = w.fin[y];
      if (v['Total receipts'] != null) raised = (raised || 0) + v['Total receipts'];
      if (v['Total expenditures'] != null) spent = (spent || 0) + v['Total expenditures'];
      if (v.end != null) cash = v.end;
      from = from || v.beginDate; to = v.through || v.endDate || to;
      const prev = w.fin[y - 1] || (wk.get(w.id + '|' + segOf(y - 1)) || {}).fin?.[y - 1];
      // the Board's total expenditures count bills when incurred, paid or not; the cash identity holds by definition only
      // in a year that starts and ends with no unpaid bills and loans as the Board states them (none before a
      // committee's first year that starts at $0)
      const prevUnpaid = prev ? prev.unpaid : (v.begin === 0 ? 0 : null);
      if ([v.begin, v['Total receipts'], v['Total expenditures'], v.end].every(x => x != null)) {
        if (v.unpaid === 0 && prevUnpaid === 0) chk(`${y} beginning cash + total receipts − total expenditures = ending cash (Board financial summary; no unpaid bills or loans at either end of the year)`, v.begin + v['Total receipts'] - v['Total expenditures'], v.end);
        else skippedIdentity++;
      }
      if (w.ty !== 'PCC') {
        const R = ['Contributions received', 'Loans payable income', 'Miscellaneous income'];
        const X = ['General expenditures', 'Contributions to candidate', 'Approved expenditures', 'Contributions to party units', 'Contributions to committee / funds', 'Independent expenditure', 'Ballot question expenditure'];
        if (R.every(k => typeof v[k] === 'number') && v['Total receipts'] != null) chk(`${y} contributions received + loans payable income + miscellaneous income add up to total receipts`, R.reduce((s, k) => s + v[k], 0), v['Total receipts']);
        if (X.every(k => typeof v[k] === 'number') && v['Total expenditures'] != null) chk(`${y} the expenditure lines (general, to candidates, approved, to party units, to committees / funds, independent, ballot question) add up to total expenditures`, X.reduce((s, k) => s + v[k], 0), v['Total expenditures']);
      }
      if (w.ty === 'PCC' && RECEIPT_LINES.every(k => typeof v[k] === 'number') && v['Total receipts'] != null) chk(`${y} receipts by source (individuals, lobbyists, committees, party units, other, public subsidy, loans, miscellaneous) add up to total receipts`, RECEIPT_LINES.reduce((s, k) => s + v[k], 0), v['Total receipts']);
      if (prev && prev.end != null && v.begin != null) chk(`${y} beginning cash = ${y - 1} ending cash (Board financial summary)`, v.begin, prev.end);
    }
    if (w.rep) {
      const r = w.rep;
      // the Board's yearly totals are the report's cash receipts and its cash + unpaid-bill expenditures (in-kind left out)
      raised = (raised || 0) + r.recCash; spent = (spent || 0) + r.expCash + r.expUnpaid; cash = r.end; from = from || r.from; to = r.to;
      chk(`${r.label}: line 1 beginning cash + line 10 cash receipts − line 19 cash expenditures and disbursements = line 20 ending cash`, r.begin + r.recCash - r.expCash, r.end);
      const p = w.fin[CUR - 1];
      if (p && p.end != null) chk(`${r.label}: beginning cash ${r.beginDate} = the Board's ${CUR - 1} ending cash`, r.begin, p.end);
    }
    const b = bulk.get(w.id + '|' + w.end);
    const contributors = b ? [...b.con.values()].sort((x, y) => y.a - x.a || x.name.localeCompare(y.name)).map(e => [e.name, $(e.a), e.n, e.zip || null, e.job || null]) : [];
    const payees = b ? [...b.pay.values()].sort((x, y) => y.a - x.a || x.name.localeCompare(y.name)).map(e => [e.name, $(e.a), e.n, [...e.purpose].filter(Boolean).join('; ') || null]) : [];
    const empty = raised == null && !w.rep && !contributors.length && !payees.length;
    if (empty) emptyRecs++;
    const off = norm(w.info.office), dist = String(w.info.district || '').toUpperCase();
    const p = w.ty === 'PCC' ? link.get(w.id + '|' + off + '|' + dist) : null;
    // candidates for offices other than the legislature, statewide executive offices and the courts are local candidacies
    // (the Board's candidate records are all state offices; any other office the Board lists would carry local: true)
    const STATEWIDE = /^(house|senate|governor|lieutenant governor|lt governor|attorney general|secretary of state|state auditor|district court|supreme court|appellate court|court of appeals)$/;
    const kindLabel = w.ty === 'PCC' ? 'Candidate committee' : w.ty === 'PTU' ? 'Party unit' + (c.sub ? ` (${c.sub})` : '') : (w.info.kind || 'Political committee / fund') + (c.sub ? ` (${c.sub})` : '');
    const f = {
      name: w.ty === 'PCC' ? candName(c.committee).split(',').map(s => s.trim()).reverse().join(' ').trim() || c.committee : c.committee,
      office: w.info.office, district: w.info.district, party: w.info.party, committee: c.committee, regnum: w.id, id: p ? p.id : null, rec: who, type: kindLabel,
      ...(w.ty === 'PCC' && w.info.office && !STATEWIDE.test(off.replace(/\s+/g, ' ').trim()) ? { local: true } : {}),
      cycle: cyc, from, to, raised: $(raised), spent: $(spent), cash: $(cash),
      top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      src: { url: `${vurl(w.ty)}${w.id}/${w.end}/`, label: `MN Campaign Finance Board — ${c.committee} (${w.id}), ${w.end - 1} - ${w.end} segment` },
    };
    if (w.viewerErr) f.note = `the Board's viewer returned no page for this committee and segment (${w.viewerErr}); figures are the itemized records only`;
    if (w.repErr && !w.rep) f.note = `${CUR} reports not readable: ${w.repErr.join('; ')}`;
    else if (empty && !f.note) f.note = 'registered in this segment; the Board\'s financial summary shows no data and it has no itemized records for it';
    const mine = checks.filter(x => x.who === who && x.ours !== x.official);
    if (mine.length) f.issues = mine.map(x => ({ what: x.what, ours: x.ours, official: x.official }));
    filers.push(f);
  }

  const curNoRep = cur.filter(w => !w.rep);
  if (loose.length) console.log('linked by seat + surname, first initial differs (' + loose.length + '):\n  ' + loose.join('\n  '));
  if (unlinked.length) console.log('officeholders not linked (' + unlinked.length + '):\n  ' + unlinked.join('\n  '));
  console.log(`current-segment committees without a Board ${CUR} summary: ${cur.length}; latest ${CUR} report read: ${cur.length - curNoRep.length}; ${CUR} reports listed but none readable: ${curNoRep.filter(w => w.repErr).length}` + (curNoRep.filter(w => w.repErr).length ? '\n  ' + curNoRep.filter(w => w.repErr).map(w => `${w.id}: ${w.repErr.join('; ')}`).join('\n  ') : ''));
  console.log('records with no figures and no itemized rows:', emptyRecs, '; committee-years with unpaid bills or loans (cash identity not checked):', skippedIdentity);
  console.log('linked filer records:', filers.filter(f => f.id).length, '; officeholders linked:', new Set(filers.filter(f => f.id).map(f => f.id)).size, '/', roster.length,
    '; contributor rows:', filers.reduce((s, f) => s + f.contributors.length, 0), '; payee rows:', filers.reduce((s, f) => s + f.payees.length, 0));

  L.write(ST, {
    authority: 'Minnesota Campaign Finance and Public Disclosure Board',
    cycle: 'two-year segments ' + [...new Set(filers.map(f => f.cycle))].sort().join(', '),
    sources: [
      { label: 'Campaign Finance Board candidate viewer: segments, candidate information and financial summary per committee', url: V },
      { label: 'Campaign Finance Board political committee / fund viewer: segments, information and financial summary per committee', url: vurl('PCF') },
      { label: 'Campaign Finance Board party unit viewer: segments, information and financial summary per party unit', url: vurl('PTU') },
      { label: 'Campaign Finance Board candidate list (candidate viewer search)', url: SB },
      { label: 'Campaign Finance Board data download: contributions received by all entities, 2015 to present (itemized over $200)', url: `${DL}?download=-2113865252` },
      { label: 'Campaign Finance Board data download: expenditures, including contributions made, by all entities, 2015 to present (itemized over $200)', url: `${DL}?download=-1890073264` },
      { label: 'Campaign Finance Board data download: independent expenditures by all entities, 2015 to present (itemized over $200)', url: `${DL}?download=-617535497` },
      { label: `Campaign Finance Board Reports of Receipts and Expenditures (latest ${CUR} report per committee, PDF)`, url: `${B}/rptViewer/Main.php?do=viewPDF` },
    ],
    notes: [
      'Cycle = the Board\'s two-year segment (e.g. 2025 - 2026). raised / spent / cash are the Board\'s own per-calendar-year totals (financial summary), summed over the segment\'s years.',
      `Committees / funds and party units: the Board's financial summary carries ${CUR}. For a candidate committee without a ${CUR} summary, ${CUR} raised / spent / cash come from the committee's latest ${CUR} Report of Receipts and Expenditures (cumulative from Jan 1: line 10 receipts, cash column; line 19 expenditures and disbursements, cash + unpaid-bills columns; line 20 ending cash) — the same columns the Board's yearly totals use (in-kind excluded). "to" is that report's period end.`,
      'Contributors and payees are the Board\'s itemized records (contributions and expenditures over $200), so their sums are below raised / spent, which include unitemized amounts. Contributors are receipts the Board types "Contribution" (loans payable and miscellaneous income excluded). The Board publishes the contributor\'s ZIP code (in the place column) and employer; no city or occupation.',
      'The Board\'s total expenditures count bills when incurred, paid or not (its summary states the unpaid bills and loans at each year end), so beginning cash + receipts − expenditures = ending cash is checked only for years that start and end with no unpaid bills or loans.',
      'Payees include contributions the committee made to other committees (the payee is that committee) and, for committees that file them, itemized independent expenditures (purpose "Independent expenditure for/against" the affected committee).',
      'Committees 10054 and 19404 filed their 2026 termination reports as scans (no text layer); their transaction summary page was read from the page image (transcribed in votedash-money-raw/MN/transcribed/mn-2026-scans.csv). Committee 17854 filed only a Statement of Intent to Terminate, which states no figures.',
      'The Board publishes campaign finance records for state and judicial candidates, committees / funds and party units; candidates for county, city and school offices file with their local filing officers, not the Board.',
      'Registration numbers under 10000 are candidates who filed for office or an affidavit of contributions without a registered committee; the Board shows no reports or financial data for them.',
    ],
    filers, checks,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
