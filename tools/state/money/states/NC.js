'use strict';
// North Carolina - State Board of Elections (NCSBE) campaign finance (cf.ncsbe.gov/CFOrgLkup): the committee list, each
// committee's documents, and each Disclosure Report's data exports (Cover, Detailed Summary, Receipts, Expenditures);
// plus the NCSBE candidate listings 2016-2026 (dl.ncsbe.gov), which give the office a candidate filed for.
// Filers: every state-level committee (SBoE id STA-...) whose report cover gives the committee type "Candidate Committee"
// and that filed a Disclosure Report with data for a period starting Jan 1, 2016 or later.
// Each Detailed Summary states every line for the period and for the election to date ("Total this Election"). A
// committee's reports are grouped into election cycles where the election-to-date figures run on from one report to the
// next; a report whose election-to-date figures equal its own period figures (and do not continue the previous report)
// starts a new cycle. One record per committee per cycle; cycle = the years the cycle's reports cover.
// raised/spent = the cycle's last report's election-to-date Total Receipts / Total Expenditures (as stated); cash = its
// Cash on Hand at End of Reporting Period. contributors = itemized receipts of the contribution types in the cycle
// (prior-period items counted once), summed per contributor; payees = itemized expenditures, summed per payee.
// Checks per report: beginning + receipts - expenditures = ending; beginning = the previous report's ending; itemized
// receipt lines = Total Receipts - Loan Proceeds; itemized expenditure lines = Total Expenditures - In-Kind
// Contributions - Loan Repayments; per cycle, the reports' period totals = the last report's election-to-date totals.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'NC';
const B = 'https://cf.ncsbe.gov';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/NC.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const LISTING = y => `https://s3.amazonaws.com/dl.ncsbe.gov/Elections/${y}/Candidate%20Filing/Candidate_Listing_${y}.csv`;
const LYEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const CONC = 4;

const cents = v => { const n = L.num(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const $ = c => c / 100;
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = s => norm(s).split(' ').filter(w => w && !SUFFIX.test(w));
const candName = s => { const nicks = [...String(s).matchAll(/\(([^)]*)\)|"([^"]*)"/g)].flatMap(m => words(m[1] || m[2])); const w = words(String(s).replace(/\([^)]*\)|"[^"]*"/g, ' ')); return { first: w[0], mid: w.slice(1, -1), last: w[w.length - 1], nicks }; };
const rowsOf = t => { const r = L.csv(t).filter(x => x.length > 1); const h = r.shift(); return r.map(x => Object.fromEntries(h.map((k, i) => [k, x[i]]))); };
const STATEWIDE = { Governor: 'NC GOVERNOR', 'Lieutenant Governor': 'NC LIEUTENANT GOVERNOR', 'Attorney General': 'NC ATTORNEY GENERAL', 'Secretary of State': 'NC SECRETARY OF STATE', 'State Treasurer': 'NC TREASURER', 'State Auditor': 'NC AUDITOR', 'Superintendent of Public Instruction': 'NC SUPERINTENDENT OF PUBLIC INSTRUCTION', 'Commissioner of Agriculture': 'NC COMMISSIONER OF AGRICULTURE', 'Commissioner of Insurance': 'NC COMMISSIONER OF INSURANCE', 'Commissioner of Labor': 'NC COMMISSIONER OF LABOR' };
const KIND = { 'Individual Contribution': 'individual', 'Party Contribution': 'party', 'Other Political Committee Contribution': 'committee', 'Candidate/Family Contribution': 'self' };

// cached GET with retries (cf.ncsbe.gov now and then answers 504)
async function get(url, name) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      const t = await r.text();
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return t;
    } catch (e) { if (i >= 5) throw e; await new Promise(z => setTimeout(z, 3000 * (i + 1))); }
  }
}
async function pool(items, n, fn) { let i = 0, done = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); if (++done % 500 === 0) console.log('  ', done, 'of', items.length); } })); }

async function committeeList() {
  const f = path.join(DIR, 'committees-all.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const jar = new Map();
  const go = async body => { const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; '); const r = await fetch(B + '/CFOrgLkup/', { method: body ? 'POST' : 'GET', headers: { 'User-Agent': UA, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body }); for (const c of r.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); } if (!r.ok) throw new Error('committee list ' + r.status); return r.text(); };
  const tok = /name="__RequestVerificationToken" type="hidden" value="([^"]+)"/.exec(await go())[1];
  // "%" matches every committee name
  const h = await go(`Filter.UseOrgName=true&Filter.UseCandName=true&Filter.UseInHouseName=true&Filter.UseAcronym=true&Filter.Name=%25&__RequestVerificationToken=${encodeURIComponent(tok)}`);
  const j = JSON.parse(/"data":(\{"Data":\[[\s\S]*?\],"Total":\d+\})/.exec(h)[1]);
  if (j.Data.length !== j.Total) throw new Error('committee list incomplete');
  fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(j.Data));
  return j.Data;
}

const key = c => c.SBoEID || 'OG' + c.OrgGroupID;
async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const all = await committeeList();
  console.log('committees', all.length);

  // 1. documents of every committee (state, local, federal-registered, parties, PACs, every type): Disclosure Reports with
  //    data for periods from 2015 (the cycle running in 2016); one filing per period: the amendment with the higher data id
  //    replaces the earlier one
  const reps = new Map(), imageOnly = [], other = {}, infoRaw = [];
  await pool(all, 8, async c => {
    const t = await get(`${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID || ''}&ogid=${c.OrgGroupID}`, `docs/${key(c)}.html`);
    const m = /"data":(\{"Data":\[[\s\S]*?\],"Total":\d+\})/.exec(t);
    if (!m) { if (/Results Returned: 0\b/.test(t)) return; throw new Error('no document list for ' + key(c)); }
    const all = JSON.parse(m[1]).Data;
    for (const d of all) if (d.DataLink && d.DocumentType !== 'Disclosure Report') other[d.DocumentType + '|' + d.ReportType] = (other[d.DocumentType + '|' + d.ReportType] || 0) + 1;
    // informational reports with data exports (independent expenditure, 48-hour, electioneering, judicial qualifying...) from 2016
    for (const d of all) if (d.DataLink && d.DataLink !== '0' && (d.DocumentType !== 'Disclosure Report' || d.ReportType === '48-Hour Notice') && (iso(d.PeriodEndDate) || iso(d.ImageReceiptDate) || d.ReportYear + '-') >= '2016') infoRaw.push({ c, d });
    const dr = all.filter(d => d.DocumentType === 'Disclosure Report' && d.ReportType !== '48-Hour Notice');
    for (const d of dr) if (!d.DataLink && (iso(d.PeriodEndDate) || '9') >= '2016-01-01') imageOnly.push({ id: key(c), name: c.OrgName, d: d.ReportYear + ' ' + d.ReportType, end: d.PeriodEndDate, img: d.ImageLink });
    const ds = dr.filter(d => d.DataLink && iso(d.PeriodStartDate) >= '2015-01-01');
    const per = new Map();
    for (const d of ds) { const k = d.PeriodStartDate + '|' + d.PeriodEndDate; if (!per.has(k) || +d.DataLink > +per.get(k).DataLink) per.set(k, d); }
    const list = [...per.values()].sort((a, b) => iso(a.PeriodStartDate).localeCompare(iso(b.PeriodStartDate)) || iso(a.PeriodEndDate).localeCompare(iso(b.PeriodEndDate)));
    if (list.length) reps.set(key(c), list);
  });
  const cand0 = all.filter(c => reps.has(key(c)));
  console.log('committees with report data from 2015:', cand0.length, 'reports', [...reps.values()].reduce((a, l) => a + l.length, 0), 'image-only disclosure reports from 2016:', imageOnly.length, 'other doc types with data:', JSON.stringify(other));
  fs.writeFileSync(path.join(DIR, 'image-only-reports.json'), JSON.stringify(imageOnly));
  if (process.env.STOP === 'docs') return;

  // 2. committee type, candidate and address from the latest report's cover
  const cov = new Map();
  await pool(cand0, 16, async c => {
    const r = reps.get(key(c)).slice(-1)[0];
    const t = await get(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${r.DataLink}&TP=CVR&sid=&cn=`, `reports/${r.DataLink}-cvr.csv`);
    const blocks = t.split(/\r?\n\r?\n/);
    const cv = rowsOf(blocks[0].slice(blocks[0].indexOf('\n') + 1))[0];
    if (!cv) { cov.set(key(c), { type: null, cand: null }); return; }
    const off = rowsOf((blocks.find(b => /^"?OFFICERS"?/.test(b.trim())) || '').replace(/^[^\n]*\n/, ''));
    cov.set(key(c), { type: cv['Committee Type'] || null, cand: (off.find(o => o.Type === 'Candidate') || {}).Name || null });
  });
  const types = {}; for (const v of cov.values()) types[v.type] = (types[v.type] || 0) + 1;
  console.log('committee types:', JSON.stringify(types));
  const cand = cand0;

  // 3. report data
  const jobs = cand.flatMap(c => reps.get(key(c)).flatMap(r => ['SUM', 'REC', 'EXP'].map(tp => ({ r, tp }))));
  console.log('report exports to fetch:', jobs.length);
  await pool(jobs, 24, ({ r, tp }) => get(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${r.DataLink}&TP=${tp}&sid=&cn=`, `reports/${r.DataLink}-${tp.toLowerCase()}.csv`));
  if (process.env.STOP === 'reports') return;
  console.log('informational reports with data from 2016:', infoRaw.length);
  await pool(infoRaw.flatMap(x => ['CVR', 'SUM', 'REC', 'EXP'].map(tp => ({ r: x.d, tp }))), 16, ({ r, tp }) => get(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${r.DataLink}&TP=${tp}&sid=&cn=`, `reports/${r.DataLink}-${tp.toLowerCase()}.csv`));

  const rd = f => { const p = path.join(DIR, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
  const data = rid => {
    const s = Object.fromEntries(rowsOf(rd(`reports/${rid}-sum.csv`)).map(r => [r.Section, { p: cents(r.Period), c: cents(r.Cycle) }]));
    return { s, rec: rowsOf(rd(`reports/${rid}-rec.csv`)), exp: rowsOf(rd(`reports/${rid}-exp.csv`)) };
  };
  const ZERO = { p: 0, c: 0 };
  const sec = (s, name, re) => s[name] || s[Object.keys(s).find(k => re.test(k))] || ZERO;
  const TR = s => sec(s, 'Total Receipts', /^Total Receipts/i), TE = s => sec(s, 'Total Expenditures', /^Total Expenditures/i);
  const BEG = s => sec(s, 'Cash on Hand at Beginning', /^Cash on Hand at Beginning/i), END = s => sec(s, 'Cash on Hand at End of Reporting Period', /^Cash on Hand at End/i);
  // receipts that are not contributions from a contributor: loan proceeds (separate schedule), interest, refunds, reimbursements, sales
  const NONCONTRIB = /^(Loan|Interest|Refund|Reimburs|Outside Source|Exempt|Sale)|to be Reimbursed/i;

  // 4. candidate listings 2016-2026: every contest, one entry per person, contest and county (statewide contests once)
  const STATE_CONTEST = /^NC (?!.*PRESIDENT)|^DISTRICT ATTORNEY/;
  const listing = [];
  for (const y of LYEARS) {
    const t = await get(LISTING(y), `Candidate_Listing_${y}.csv`);
    const rows = rowsOf(t.replace(/^\uFEFF/, ''));
    if (!rows.length || !('contest_name' in rows[0]) || !('last_name' in rows[0])) throw new Error(`listing ${y}: unexpected columns ${Object.keys(rows[0] || {})}`);
    const seen = new Set();
    for (const r of rows) {
      if (/^US |PRESIDENT/.test(r.contest_name)) continue;
      const st = STATE_CONTEST.test(r.contest_name);
      const k = `${r.contest_name}|${st ? '' : r.county_name}|${norm(r.first_name)}|${norm(r.last_name)}`; if (seen.has(k)) continue; seen.add(k);
      listing.push({ ...r, y, st });
    }
  }
  const byLast = new Map(); for (const r of listing) { const k = words(r.last_name).pop(); if (!byLast.has(k)) byLast.set(k, []); byLast.get(k).push(r); }

  const filers = [], checks = [], notes = [];
  let unplaced = 0, nrec = 0;
  const ctypes = {};
  for (const c of cand) {
    const id = key(c), cv = cov.get(id), sta = /^STA-/.test(c.SBoEID || ''), fed = /^FED-/.test(c.SBoEID || '');
    const isCand = (cv.type === 'Candidate Committee') || (!cv.type && !!c.CandName);
    const cname = String(cv.cand || c.CandName || '').trim();
    let lst = [];
    if (isCand && cname) {
      const n = candName(cname);
      const m = /\(([^,()]+),\s*([^()]*)\)\)?\s*$/.exec(c.OrgName); if (m && words(m[1]).pop() === n.last) n.alt = words(m[2].replace(/"/g, ' ').replace(/\([^)]*\)?/g, ' ')).slice(0, 1);
      const names = new Set([n.first, ...n.nicks, ...(n.alt || [])].filter(Boolean));
      const county = ((/\(([^()]+)\)\)\s*$/.exec(c.OrgName) || [])[1] || '').trim().toUpperCase();
      lst = (byLast.get(n.last) || []).filter(r => (sta ? r.st : !r.st && (!county || r.county_name.toUpperCase() === county)) && [r.first_name, r.nick_name, (r.name_on_ballot || '').replace(/^(MRS?|MS|DR)\.?\s+/i, ''), (/\(([^)]+)\)/.exec(r.name_on_ballot || '') || [])[1]].filter(Boolean).some(x => names.has(words(x)[0])));
    }
    const rs = reps.get(id).map(r => ({ r, ...data(r.DataLink) }));
    // cycles
    const groups = []; let g = null;
    for (const x of rs) {
      const tr = TR(x.s), te = TE(x.s);
      const prev = g && g[g.length - 1];
      const runsOn = prev && tr.c === TR(prev.s).c + tr.p && te.c === TE(prev.s).c + te.p;
      const fresh = tr.c === tr.p && te.c === te.p;
      if (!g || (!runsOn && fresh)) { g = []; groups.push(g); }
      g.push(x);
    }
    let prevEnd = null;
    for (const grp of groups) {
      const last = grp[grp.length - 1];
      if (iso(last.r.PeriodEndDate) < '2016-01-01') { prevEnd = { id: last.r.DataLink, end: END(last.s).p }; continue; }
      const fresh0 = TR(grp[0].s).c === TR(grp[0].s).p && TE(grp[0].s).c === TE(grp[0].s).p;
      const from = iso(grp[0].r.PeriodStartDate), to = iso(last.r.PeriodEndDate);
      const cycle = from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from.slice(0, 4)}-${to.slice(0, 4)}`;
      // office: the candidate's listing entry for an election within the cycle (the latest), when it is one person
      const inCycle = lst.filter(r => r.y >= +from.slice(0, 4) && r.y <= +to.slice(0, 4));
      const people = new Set(inCycle.map(r => `${norm(r.first_name)}|${norm(r.last_name)}`));
      const lr = people.size === 1 ? inCycle.sort((a, b) => b.y - a.y)[0] : null;
      if (isCand && !lr) unplaced++;
      const contest = lr ? lr.contest_name : null;
      const hd = contest && /^NC HOUSE OF REPRESENTATIVES DISTRICT 0*(\d+)$/.exec(contest), sd = contest && /^NC STATE SENATE DISTRICT 0*(\d+)$/.exec(contest);
      // officeholder: the roster member holding the seat the listing names, with the same last and first name
      const p = lr && sta ? roster.find(q => {
        const seat = q.office === 'lower' ? hd && hd[1] === String(q.district) : q.office === 'upper' ? sd && sd[1] === String(q.district) : contest === STATEWIDE[q.office];
        if (!seat) return false;
        const qw = words(q.name.replace(/"[^"]*"|\([^)]*\)/g, ' ')), qn = (/"([^"]+)"/.exec(q.name) || [])[1];
        const firsts = [lr.first_name, lr.middle_name, lr.nick_name, (lr.name_on_ballot || '').replace(/^(MRS?|MS|DR)\.?\s+/i, '')].filter(Boolean).map(x => words(x)[0]);
        return words(lr.last_name).includes(qw[qw.length - 1]) && (firsts.includes(qw[0]) || (qn && firsts.includes(words(qn)[0])) || (qw[0].length >= 3 && words(lr.first_name)[0].startsWith(qw[0])));
      }) : null;
      const comm = c.OrgName.replace(/\s*\([^)]*\)\)?\s*$/, '').replace(/\s+/g, ' ').trim();
      const name = isCand ? (lr ? `${lr.first_name} ${lr.last_name}`.replace(/\s+/g, ' ') : cname || comm) : comm;
      const who = p ? p.id : name, rec = nrec++;
      const tot = new Map(), pay = new Map(), seen = new Set(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
      let sR = 0, sE = 0;
      for (const x of grp) {
        const s = x.s, beg = BEG(s).p, tr = TR(s).p, te = TE(s).p, end = END(s).p;
        const tag = `${id} ${x.r.ReportYear} ${x.r.ReportType} (data ${x.r.DataLink}, ${iso(x.r.PeriodStartDate)}..${iso(x.r.PeriodEndDate)})`;
        const ck = (what, ours, official) => checks.push({ who, rec, what: `${tag}: ${what}`, ours, official });
        ck('beginning cash + total receipts - total expenditures = ending cash', $(beg + tr - te), $(end));
        if (prevEnd) ck(`beginning cash = previous report ${prevEnd.id} ending cash`, $(beg), $(prevEnd.end));
        // "Is Prior" = X: an earlier contribution now itemized because the donor crossed the threshold; loan proceeds
        // are a separate schedule; "Contribution to be Reimbursed" is outside Total Receipts
        const cur = x.rec.filter(y => !String(y['Is Prior'] || '').trim() && y['Receipt Type Desc'] !== 'Contribution to be Reimbursed');
        ck('itemized receipt lines (excluding prior-period items and contributions to be refunded) = stated Total Receipts - Loan Proceeds', $(sum(cur, y => cents(y.Amount))), $(tr - sec(s, 'Loan Proceeds', /^Loan Proceeds/i).p));
        // in-kind contributions are itemized with receipts and loan repayments are a separate schedule
        ck('itemized expenditure lines = stated Total Expenditures - In-Kind Contributions - Loan Repayments', $(sum(x.exp, y => cents(y.Amount1))), $(te - sec(s, 'In-Kind Contributions', /^In-Kind/i).p - sec(s, 'Loan Repayments', /^Loan Repayments/i).p));
        for (const y of x.rec) {
          const k3 = `${y.Name}|${y.Date}|${y.Amount}`;
          if (String(y['Is Prior'] || '').trim()) { if (iso(y.Date) < from || seen.has(k3)) continue; }
          seen.add(k3);
          const rt = String(y['Receipt Type Desc'] || ''); if (NONCONTRIB.test(rt)) continue;
          const k = KIND[rt] || 'other';
          const a = cents(y.Amount); kinds[k] += a;
          const nm = String(y.Name || '').replace(/\s+/g, ' ').trim(); if (!nm || /^Aggregated /i.test(nm)) continue;
          const e = tot.get(nm) || { a: 0, n: 0, where: new Set(), emp: new Set() }; e.a += a; e.n++;
          const w = [y.City, y.State].map(v => String(v || '').trim()).filter(Boolean).join(', '); if (w) e.where.add(w);
          const emp = [y['Employers Name'], y.Profession].map(v => String(v || '').trim()).filter(Boolean).join(' / '); if (emp) e.emp.add(emp);
          tot.set(nm, e);
        }
        for (const y of x.exp) {
          const nm = String(y.Name || '').replace(/\s+/g, ' ').trim(); if (!nm || /^Aggregated /i.test(nm)) continue;
          const e = pay.get(nm) || { a: 0, n: 0, p: new Map() }; e.a += cents(y.Amount1); e.n++; const pu = String(y.Purpose || '').trim(); if (pu) e.p.set(pu, (e.p.get(pu) || 0) + 1); pay.set(nm, e);
        }
        sR += tr; sE += te; prevEnd = { id: x.r.DataLink, end };
      }
      const ls = last.s;
      // only for a cycle whose first report starts it (a cycle already running in January 2015 has earlier reports)
      if (fresh0) checks.push({ who, rec, what: `${id} cycle ${cycle}: sum of ${grp.length} reports' period Total Receipts = report ${last.r.DataLink} election-to-date Total Receipts`, ours: $(sR), official: $(TR(ls).c) });
      if (fresh0) checks.push({ who, rec, what: `${id} cycle ${cycle}: sum of ${grp.length} reports' period Total Expenditures = report ${last.r.DataLink} election-to-date Total Expenditures`, ours: $(sE), official: $(TE(ls).c) });
      const contributors = [...tot].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.where].join('; ') || null, [...e.emp].join('; ') || null]);
      ctypes[cv.type || '(none)'] = (ctypes[cv.type || '(none)'] || 0) + 1;
      filers.push({
        rec, name, office: contest, district: hd ? hd[1] : sd ? sd[1] : null, party: lr ? lr.party_candidate || null : null, committee: comm, id: p ? p.id : null,
        type: cv.type, status: c.StatusDesc || null, sboe: c.SBoEID || null, local: (!sta && !fed) || (lr && !lr.st) ? true : null,
        cycle, from, to,
        raised: $(TR(ls).c), spent: $(TE(ls).c), cash: $(END(ls).p),
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors,
        payees: [...pay].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.p].sort((a, b) => b[1] - a[1]).map(q => q[0]).join('; ') || null]),
        kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
        src: { url: `${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID || ''}&ogid=${c.OrgGroupID}`, label: `NCSBE committee documents: ${c.OrgName} [${id}]` },
      });
    }
  }
  // informational reports (independent expenditure, 48-hour, electioneering communication...): one record per committee and
  // year, attached to its filer by SBoE id / org group. Checks only where the report states a figure. An amended report
  // (IsAmendment Y) replaces the earlier ones for the same report type and period.
  const byId = new Map(all.map(c => [key(c), c]));
  const infoBy = new Map(); for (const x of infoRaw) { const k = key(x.c); if (!infoBy.has(k)) infoBy.set(k, []); infoBy.get(k).push(x.d); }
  let nInfo = 0, nInfoRecs = 0; const infoTypes = {};
  for (const [id, ds0] of infoBy) {
    const c = byId.get(id), sta = /^STA-/.test(c.SBoEID || ''), fed = /^FED-/.test(c.SBoEID || '');
    const gk = new Map(); for (const d of ds0) { const k = `${d.ReportType}|${d.PeriodStartDate}|${d.PeriodEndDate}`; if (!gk.has(k)) gk.set(k, []); gk.get(k).push(d); }
    const ds = [...gk.values()].flatMap(l => l.some(d => d.IsAmendment === 'Y') ? [l.reduce((a, d) => +d.DataLink > +a.DataLink ? d : a)] : l);
    const byYear = new Map(); for (const d of ds) { const y = (iso(d.PeriodEndDate) || iso(d.ImageReceiptDate) || '').slice(0, 4) || String(d.ReportYear); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(d); }
    for (const [yr, list] of byYear) {
      list.sort((a, b) => (iso(a.PeriodStartDate) || iso(a.ImageReceiptDate)).localeCompare(iso(b.PeriodStartDate) || iso(b.ImageReceiptDate)) || +a.DataLink - +b.DataLink);
      const rec = nrec++, tot = new Map(), pay = new Map(), reports = [], summary = [], dates = [];
      let cvName = null, cvType = null, cvCand = null, raised = null, spent = null;
      const comm = c.OrgName.replace(/\s*\([^)]*\)\)?\s*$/, '').replace(/\s+/g, ' ').trim();
      const who = comm;
      for (const d of list) {
        const t = rd(`reports/${d.DataLink}-cvr.csv`), blocks = t.split(/\r?\n\r?\n/);
        const cv = t ? rowsOf(blocks[0].slice(blocks[0].indexOf('\n') + 1))[0] : null;
        if (cv) { cvName = cvName || cv['Committee Name'] || null; cvType = cv['Committee Type'] || cvType; const off = rowsOf((blocks.find(b => /^"?OFFICERS"?/.test(b.trim())) || '').replace(/^[^\n]*\n/, '')); cvCand = cvCand || (off.find(o => o.Type === 'Candidate') || {}).Name || null; }
        const x = { r: d, ...data(d.DataLink) };
        const s = x.s, has = k => k in s;
        const start = iso(d.PeriodStartDate) || iso(d.ImageReceiptDate), end = iso(d.PeriodEndDate) || iso(d.ImageReceiptDate);
        if (start) dates.push(start); if (end) dates.push(end);
        const label = `${d.DocumentType}: ${d.ReportType}`;
        const tag = `${id} ${d.ReportYear} ${label} (data ${d.DataLink}, ${start}..${end})`;
        const ck = (what, ours, official) => checks.push({ who, rec, what: `${tag}: ${what}`, ours, official });
        infoTypes[label] = (infoTypes[label] || 0) + 1; nInfo++;
        if (has('Total Receipts')) raised = (raised || 0) + s['Total Receipts'].p;
        if (has('Total Expenditures')) spent = (spent || 0) + s['Total Expenditures'].p;
        if (has('Cash on Hand at Beginning') && has('Total Receipts') && has('Total Expenditures') && has('Cash on Hand at End of Reporting Period')) ck('beginning cash + total receipts - total expenditures = ending cash', $(BEG(s).p + TR(s).p - TE(s).p), $(END(s).p));
        const cur = x.rec.filter(y => !String(y['Is Prior'] || '').trim() && y['Receipt Type Desc'] !== 'Contribution to be Reimbursed');
        if (has('Total Receipts')) ck('itemized receipt lines (excluding prior-period items and contributions to be refunded) = stated Total Receipts - Loan Proceeds', $(sum(cur, y => cents(y.Amount))), $(TR(s).p - sec(s, 'Loan Proceeds', /^Loan Proceeds/i).p));
        if (has('Total Expenditures')) ck('itemized expenditure lines = stated Total Expenditures - In-Kind Contributions - Loan Repayments', $(sum(x.exp, y => cents(y.Amount1))), $(TE(s).p - sec(s, 'In-Kind Contributions', /^In-Kind/i).p - sec(s, 'Loan Repayments', /^Loan Repayments/i).p));
        for (const [k, v] of Object.entries(s)) if (v.p || v.c) summary.push([`${d.ReportType} ${start}..${end}`, k, $(v.p), $(v.c)]);
        reports.push([label, start, end, d.DataLink, d.IsAmendment === 'Y' ? 'amended' : null]);
        for (const y of x.rec) {
          if (String(y['Is Prior'] || '').trim()) continue;
          const rt = String(y['Receipt Type Desc'] || ''); if (NONCONTRIB.test(rt)) continue;
          const nm = String(y.Name || '').replace(/\s+/g, ' ').trim(); if (!nm || /^Aggregated /i.test(nm)) continue;
          const e = tot.get(nm) || { a: 0, n: 0, where: new Set(), emp: new Set() }; e.a += cents(y.Amount); e.n++;
          const w = [y.City, y.State].map(v => String(v || '').trim()).filter(Boolean).join(', '); if (w) e.where.add(w);
          const emp = [y['Employers Name'], y.Profession].map(v => String(v || '').trim()).filter(Boolean).join(' / '); if (emp) e.emp.add(emp);
          tot.set(nm, e);
        }
        for (const y of x.exp) {
          const nm = String(y.Name || '').replace(/\s+/g, ' ').trim(); if (!nm || /^Aggregated /i.test(nm)) continue;
          const e = pay.get(nm) || { a: 0, n: 0, p: new Map() }; e.a += cents(y.Amount1); e.n++;
          const pu = [String(y.Purpose || '').trim(), [y.Declaration, y.Candidate, y['Office Sought'] && `(${y['Office Sought']})`].map(v => String(v || '').trim()).filter(Boolean).join(' ')].filter(Boolean).join(' - '); if (pu) e.p.set(pu, (e.p.get(pu) || 0) + 1); pay.set(nm, e);
        }
      }
      dates.sort();
      const contributors = [...tot].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.where].join('; ') || null, [...e.emp].join('; ') || null]);
      filers.push({
        rec, name: cvName ? String(cvName).replace(/\s+/g, ' ').trim() : comm, office: null, district: null, party: null, committee: comm, id: null,
        type: cvType || ((cov.get(id) || {}).type) || null, status: c.StatusDesc || null, sboe: c.SBoEID || null, local: !sta && !fed ? true : null,
        cycle: `${yr} informational reports`, from: dates[0] || null, to: dates[dates.length - 1] || null,
        raised: raised == null ? null : $(raised), spent: spent == null ? null : $(spent), cash: null,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors,
        payees: [...pay].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.p].sort((a, b) => b[1] - a[1]).map(q => q[0]).join('; ') || null]),
        reports, summary,
        src: { url: `${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID || ''}&ogid=${c.OrgGroupID}`, label: `NCSBE committee documents: ${c.OrgName} [${id}]` },
      });
      nInfoRecs++;
    }
  }
  notes.push(`${nInfo} informational reports with data exports (independent expenditure reports, 48-hour notices, electioneering communication reports and correspondence-filed summaries; ${nInfoRecs} committee-year records, cycle "YYYY informational reports") are attached to their committees. The NCSBE's judicial qualifying contribution, voter-owned election and non-participating candidate reports with data exports are all dated before 2016.`);
  console.log('informational reports', nInfo, 'records', nInfoRecs, JSON.stringify(infoTypes));
  // committees whose disclosure reports from 2016 on exist only as scanned images: one record each listing the scans
  const imgBy = new Map(); for (const r of imageOnly) { if (!imgBy.has(r.id)) imgBy.set(r.id, []); imgBy.get(r.id).push(r); }
  let imgFilers = 0;
  for (const [id, list] of imgBy) {
    const c = byId.get(id), sta = /^STA-/.test(c.SBoEID || ''), fed = /^FED-/.test(c.SBoEID || '');
    const ends = list.map(r => iso(r.end)).filter(Boolean).sort();
    filers.push({
      name: String(c.CandName || '').trim() || c.OrgName.replace(/\s*\([^)]*\)\)?\s*$/, '').replace(/\s+/g, ' ').trim(), office: null, district: null, party: null, committee: c.OrgName.replace(/\s*\([^)]*\)\)?\s*$/, '').replace(/\s+/g, ' ').trim(), id: null,
      type: (cov.get(id) || {}).type || null, status: c.StatusDesc || null, sboe: c.SBoEID || null, local: !sta && !fed ? true : null,
      cycle: 'scanned reports', from: ends[0] || null, to: ends[ends.length - 1] || null, raised: null, spent: null, cash: null,
      images: list.map(r => [r.d, r.end, r.img ? `${B}/CFOrgLkup/${r.img}` : null]),
      src: { url: `${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID || ''}&ogid=${c.OrgGroupID}`, label: `NCSBE committee documents: ${c.OrgName} [${id}]` },
    });
    imgFilers++;
  }
  if (unplaced) notes.push(`${unplaced} candidate committee cycles could not be tied to one candidacy in the NCSBE candidate listings (no filing in that cycle, or several people of that name); they ship with the candidate's name and no office.`);
  if (imageOnly.length) notes.push(`${imageOnly.length} Disclosure Reports from 2016 on (${imgFilers} committees) were filed on paper and the NCSBE publishes them only as scanned images (no data export); each committee's record lists its scans with links.`);
  const linked = new Set(filers.filter(f => f.id).map(f => f.id));
  const un = roster.filter(p => !linked.has(p.id)).map(p => `${p.name} (${p.office}${p.district ? ' ' + p.district : ''})`);
  if (un.length) notes.push(`Officeholders with no linked committee record: ${un.join('; ')}.`);
  console.log('linked officeholders', linked.size, 'of', roster.length, 'committee types by record', JSON.stringify(ctypes), 'image-only records', imgFilers);
  L.write(ST, {
    authority: 'North Carolina State Board of Elections (NCSBE)', cycle: 'every election cycle with reports from 2016 on',
    sources: [
      { label: 'NCSBE Campaign Finance: committee list, committee documents and report data exports (cover, summary, receipts, expenditures)', url: `${B}/CFOrgLkup/` },
      { label: 'NCSBE candidate listings 2016-2026', url: 'https://dl.ncsbe.gov/?prefix=Elections/' },
    ],
    filers, checks, notes,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
