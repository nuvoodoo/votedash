'use strict';
// North Carolina — State Board of Elections (NCSBE) campaign finance (cf.ncsbe.gov/CFOrgLkup): the committee list, each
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
// Checks per report: beginning + receipts − expenditures = ending; beginning = the previous report's ending; itemized
// receipt lines = Total Receipts − Loan Proceeds; itemized expenditure lines = Total Expenditures − In-Kind
// Contributions − Loan Repayments; per cycle, the reports' period totals = the last report's election-to-date totals.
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
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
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

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const all = await committeeList();
  const sta = all.filter(c => /^STA-/.test(c.SBoEID || '') && c.CandName);
  console.log('committees', all.length, 'state-level with a candidate name', sta.length);

  // 1. documents of each: Disclosure Reports with data for periods from 2016 (one filing per period: the amendment
  //    with the higher data id replaces the earlier one)
  const reps = new Map();
  await pool(sta, CONC, async c => {
    const t = await get(`${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID}&ogid=${c.OrgGroupID}`, `docs/${c.SBoEID}.html`);
    const m = /"data":(\{"Data":\[[\s\S]*?\],"Total":\d+\})/.exec(t);
    if (!m) { if (/Results Returned: 0\b/.test(t)) return; throw new Error('no document list for ' + c.SBoEID); }
    const ds = JSON.parse(m[1]).Data.filter(d => d.DocumentType === 'Disclosure Report' && d.ReportType !== '48-Hour Notice' && d.DataLink && iso(d.PeriodStartDate) >= '2015-01-01' /* the cycle running in 2016 */);
    const per = new Map();
    for (const d of ds) { const k = d.PeriodStartDate + '|' + d.PeriodEndDate; if (!per.has(k) || +d.DataLink > +per.get(k).DataLink) per.set(k, d); }
    const list = [...per.values()].sort((a, b) => iso(a.PeriodStartDate).localeCompare(iso(b.PeriodStartDate)) || iso(a.PeriodEndDate).localeCompare(iso(b.PeriodEndDate)));
    if (list.length) reps.set(c.SBoEID, list);
  });
  const active = sta.filter(c => reps.has(c.SBoEID));
  console.log('with report data from 2016:', active.length);

  // 2. committee type from the latest report's cover
  const cand = [];
  await pool(active, CONC, async c => {
    const r = reps.get(c.SBoEID).slice(-1)[0];
    const t = await get(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${r.DataLink}&TP=CVR&sid=&cn=`, `reports/${r.DataLink}-cvr.csv`);
    const cov = rowsOf(t.slice(t.indexOf('\n') + 1).split(/\r?\n\r?\n/)[0])[0];
    if (!cov || !cov['Committee Type']) throw new Error('no cover for ' + r.DataLink);
    if (cov['Committee Type'] === 'Candidate Committee') cand.push(c);
  });
  console.log('candidate committees:', cand.length);

  // 3. report data
  const jobs = cand.flatMap(c => reps.get(c.SBoEID).flatMap(r => ['SUM', 'REC', 'EXP'].map(tp => ({ r, tp }))));
  await pool(jobs, CONC, ({ r, tp }) => get(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${r.DataLink}&TP=${tp}&sid=&cn=`, `reports/${r.DataLink}-${tp.toLowerCase()}.csv`));
  const data = rid => {
    const s = Object.fromEntries(rowsOf(fs.readFileSync(path.join(DIR, `reports/${rid}-sum.csv`), 'utf8')).map(r => [r.Section, { p: cents(r.Period), c: cents(r.Cycle) }]));
    return { s, rec: rowsOf(fs.readFileSync(path.join(DIR, `reports/${rid}-rec.csv`), 'utf8')), exp: rowsOf(fs.readFileSync(path.join(DIR, `reports/${rid}-exp.csv`), 'utf8')) };
  };

  // 4. candidate listings: state contests (NC ... and district attorney), one entry per person and contest
  const listing = [];
  for (const y of LYEARS) {
    const t = await get(LISTING(y), `Candidate_Listing_${y}.csv`);
    const rows = rowsOf(t.replace(/^﻿/, ''));
    if (!rows.length || !('contest_name' in rows[0]) || !('last_name' in rows[0])) throw new Error(`listing ${y}: unexpected columns ${Object.keys(rows[0] || {})}`);
    const seen = new Set();
    for (const r of rows) {
      if (!/^NC (?!.*PRESIDENT)|^DISTRICT ATTORNEY/.test(r.contest_name) || /^US /.test(r.contest_name)) continue;
      const k = `${r.contest_name}|${norm(r.first_name)}|${norm(r.last_name)}`; if (seen.has(k)) continue; seen.add(k);
      listing.push({ ...r, y });
    }
  }
  const byLast = new Map(); for (const r of listing) { const k = words(r.last_name).pop(); if (!byLast.has(k)) byLast.set(k, []); byLast.get(k).push(r); }

  const filers = [], checks = [], notes = [];
  let unplaced = 0;
  for (const c of cand) {
    const n = candName(c.CandName);
    const m = /\(([^,()]+),\s*([^()]*)\)\s*$/.exec(c.OrgName); if (m && words(m[1]).pop() === n.last) n.alt = words(m[2].replace(/"/g, ' ')).slice(0, 1);
    const names = new Set([n.first, ...n.nicks, ...(n.alt || [])].filter(Boolean));
    const lst = (byLast.get(n.last) || []).filter(r => [r.first_name, r.nick_name, (r.name_on_ballot || '').replace(/^(MRS?|MS|DR)\.?\s+/i, ''), (/\(([^)]+)\)/.exec(r.name_on_ballot || '') || [])[1]].filter(Boolean).some(x => names.has(words(x)[0])));
    const rs = reps.get(c.SBoEID).map(r => ({ r, ...data(r.DataLink) }));
    // cycles
    const groups = []; let g = null;
    for (const x of rs) {
      const tr = x.s['Total Receipts'], te = x.s['Total Expenditures'];
      if (!tr || !te || !x.s['Cash on Hand at Beginning'] || !x.s['Cash on Hand at End of Reporting Period']) throw new Error(`report ${x.r.DataLink}: summary lines missing`);
      const prev = g && g[g.length - 1];
      const runsOn = prev && tr.c === prev.s['Total Receipts'].c + tr.p && te.c === prev.s['Total Expenditures'].c + te.p;
      const fresh = tr.c === tr.p && te.c === te.p;
      if (!g || (!runsOn && fresh)) { g = []; groups.push(g); }
      g.push(x);
    }
    let prevEnd = null;
    for (const grp of groups) {
      if (iso(grp[grp.length - 1].r.PeriodEndDate) < '2016-01-01') { prevEnd = { id: grp[grp.length - 1].r.DataLink, end: grp[grp.length - 1].s['Cash on Hand at End of Reporting Period'].p }; continue; }
      const fresh0 = grp[0].s['Total Receipts'].c === grp[0].s['Total Receipts'].p && grp[0].s['Total Expenditures'].c === grp[0].s['Total Expenditures'].p;
      const from = iso(grp[0].r.PeriodStartDate), to = iso(grp[grp.length - 1].r.PeriodEndDate);
      const cycle = from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from.slice(0, 4)}-${to.slice(0, 4)}`;
      // office: the candidate's listing entry for an election within the cycle (the latest), when it is one person
      const inCycle = lst.filter(r => r.y >= +from.slice(0, 4) && r.y <= +to.slice(0, 4));
      const people = new Set(inCycle.map(r => `${norm(r.first_name)}|${norm(r.last_name)}`));
      const lr = people.size === 1 ? inCycle.sort((a, b) => b.y - a.y)[0] : null;
      if (!lr) unplaced++;
      const contest = lr ? lr.contest_name : null;
      const hd = contest && /^NC HOUSE OF REPRESENTATIVES DISTRICT 0*(\d+)$/.exec(contest), sd = contest && /^NC STATE SENATE DISTRICT 0*(\d+)$/.exec(contest);
      // officeholder: the roster member holding the seat the listing names, with the same last and first name
      const p = lr ? roster.find(q => {
        const seat = q.office === 'lower' ? hd && hd[1] === String(q.district) : q.office === 'upper' ? sd && sd[1] === String(q.district) : contest === STATEWIDE[q.office];
        if (!seat) return false;
        const qw = words(q.name.replace(/"[^"]*"|\([^)]*\)/g, ' ')), qn = (/"([^"]+)"/.exec(q.name) || [])[1];
        const firsts = [lr.first_name, lr.middle_name, lr.nick_name, (lr.name_on_ballot || '').replace(/^(MRS?|MS|DR)\.?\s+/i, '')].filter(Boolean).map(x => words(x)[0]);
        return words(lr.last_name).includes(qw[qw.length - 1]) && (firsts.includes(qw[0]) || (qn && firsts.includes(words(qn)[0])) || (qw[0].length >= 3 && words(lr.first_name)[0].startsWith(qw[0])));
      }) : null;
      const name = lr ? `${lr.first_name} ${lr.last_name}`.replace(/\s+/g, ' ') : c.CandName.replace(/\s+/g, ' ').trim();
      const who = p ? p.id : name;
      const tot = new Map(), pay = new Map(), seen = new Set(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
      let sR = 0, sE = 0;
      for (const x of grp) {
        const s = x.s, beg = s['Cash on Hand at Beginning'].p, tr = s['Total Receipts'].p, te = s['Total Expenditures'].p, end = s['Cash on Hand at End of Reporting Period'].p;
        const tag = `${c.SBoEID} ${x.r.ReportYear} ${x.r.ReportType} (data ${x.r.DataLink}, ${iso(x.r.PeriodStartDate)}..${iso(x.r.PeriodEndDate)})`;
        checks.push({ who, what: `${tag}: beginning cash + total receipts − total expenditures = ending cash`, ours: $(beg + tr - te), official: $(end) });
        if (prevEnd) checks.push({ who, what: `${tag}: beginning cash = previous report ${prevEnd.id} ending cash`, ours: $(beg), official: $(prevEnd.end) });
        // "Is Prior" = X: an earlier contribution now itemized because the donor crossed the threshold; loan proceeds
        // are a separate schedule; "Contribution to be Reimbursed" is outside Total Receipts
        const cur = x.rec.filter(y => !String(y['Is Prior'] || '').trim() && y['Receipt Type Desc'] !== 'Contribution to be Reimbursed');
        checks.push({ who, what: `${tag}: itemized receipt lines (excluding prior-period items and contributions to be refunded) = stated Total Receipts − Loan Proceeds`, ours: $(sum(cur, y => cents(y.Amount))), official: $(tr - ((s['Loan Proceeds'] || {}).p || 0)) });
        // in-kind contributions are itemized with receipts and loan repayments are a separate schedule
        checks.push({ who, what: `${tag}: itemized expenditure lines = stated Total Expenditures − In-Kind Contributions − Loan Repayments`, ours: $(sum(x.exp, y => cents(y.Amount1))), official: $(te - ((s['In-Kind Contributions'] || {}).p || 0) - ((s['Loan Repayments'] || {}).p || 0)) });
        for (const y of x.rec) {
          const k3 = `${y.Name}|${y.Date}|${y.Amount}`;
          if (String(y['Is Prior'] || '').trim()) { if (iso(y.Date) < from || seen.has(k3)) continue; }
          seen.add(k3);
          const k = KIND[y['Receipt Type Desc']]; if (!k && !/Contribution/i.test(y['Receipt Type Desc']) || /to be Reimbursed/i.test(y['Receipt Type Desc'])) continue;
          const a = cents(y.Amount); kinds[k || 'other'] += a;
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
      const ls = grp[grp.length - 1].s;
      // only for a cycle whose first report starts it (a cycle already running in January 2015 has earlier reports)
      if (fresh0) checks.push({ who, what: `${c.SBoEID} cycle ${cycle}: sum of ${grp.length} reports' period Total Receipts = report ${grp[grp.length - 1].r.DataLink} election-to-date Total Receipts`, ours: $(sR), official: $(ls['Total Receipts'].c) });
      if (fresh0) checks.push({ who, what: `${c.SBoEID} cycle ${cycle}: sum of ${grp.length} reports' period Total Expenditures = report ${grp[grp.length - 1].r.DataLink} election-to-date Total Expenditures`, ours: $(sE), official: $(ls['Total Expenditures'].c) });
      const contributors = [...tot].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.where].join('; ') || null, [...e.emp].join('; ') || null]);
      filers.push({
        name, office: contest, district: hd ? hd[1] : sd ? sd[1] : null, party: lr ? lr.party_candidate || null : null, committee: c.OrgName.replace(/\s*\([^)]*\)\s*$/, ''), id: p ? p.id : null,
        cycle, from, to,
        raised: $(ls['Total Receipts'].c), spent: $(ls['Total Expenditures'].c), cash: $(ls['Cash on Hand at End of Reporting Period'].p),
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors,
        payees: [...pay].sort((a, b) => b[1].a - a[1].a).map(([k, e]) => [k, $(e.a), e.n, [...e.p].sort((a, b) => b[1] - a[1]).map(q => q[0]).join('; ') || null]),
        kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
        src: { url: `${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID}&ogid=${c.OrgGroupID}`, label: `NCSBE committee documents: ${c.OrgName} [${c.SBoEID}]` },
      });
    }
  }
  if (unplaced) notes.push(`${unplaced} committee cycles could not be tied to one candidate in the NCSBE candidate listings (no filing in that cycle, or several people of that name); they ship with the committee's candidate name and no office.`);
  const linked = new Set(filers.filter(f => f.id).map(f => f.id));
  const un = roster.filter(p => !linked.has(p.id)).map(p => `${p.name} (${p.office}${p.district ? ' ' + p.district : ''})`);
  if (un.length) notes.push(`Officeholders with no linked committee record: ${un.join('; ')}.`);
  console.log('linked officeholders', linked.size, 'of', roster.length);
  L.write(ST, {
    authority: 'North Carolina State Board of Elections (NCSBE)', cycle: 'election cycles with reports from 2016 on',
    sources: [
      { label: 'NCSBE Campaign Finance: committee list, committee documents and report data exports (cover, summary, receipts, expenditures)', url: `${B}/CFOrgLkup/` },
      { label: 'NCSBE candidate listings 2016-2026', url: 'https://dl.ncsbe.gov/?prefix=Elections/' },
    ],
    filers, checks, notes,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
