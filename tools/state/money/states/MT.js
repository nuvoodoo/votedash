'use strict';
// Montana â€” Commissioner of Political Practices (COPP), Campaign Electronic Reporting System (CERS), public search.
// EVERY registered filer, election years 2016 on:
//   candidate campaigns of every CERS campaign type (Statewide, State District, County, City, School; the local types are
//   local: true), each filing C-5 Candidate Campaign Finance Reports (primary and general columns: balance from the
//   previous report, receipts, expenditures, ending balance);
//   every committee of every CERS committee type (Independent, Political Party, Ballot Issue, Incidental, Incidental -
//   Local Government, Joint Fundraising, Federal Action, Federal Party, Minor Party Qualification, Disbanded Montana PAC,
//   Disbanded Montana Party, Undetermined), each filing C-6 Political Committee Finance Reports (one column).
// One record per candidate campaign (cycle = the CERS election year) and one record per committee per election cycle
// (cycle = the even year ending the two-year cycle that a report's end date falls in: a report ending in 2015 or 2016 is
// cycle 2016). from/to = first report start through last report end in the record. raised/spent = the sums of the reports'
// stated receipts/expenditures; cash = the last report's stated ending balance. For a candidate, a primary-to-general
// carry-over (a primary expenditure and a general miscellaneous receipt of the same amount to the same payee in one report)
// is the campaign moving its own money and is taken out of raised and spent.
// contributors = every contribution line in the filer's CERS contributions download (loans excluded), summed per
// contributor; payees = every line in its expenditures download, summed per payee. A committee's download covers all its
// years; each line goes to the cycle its "Reporting Date Range" ends in.
// Checks per report: beginning + receipts \u2212 expenditures = ending; each beginning = the previous report's ending; the
// expenditures download lines in the report period = the stated expenditures. Each check is tied to its one filer record
// (rec) so a failing check is published on that record.
// CERS is a session-based web app; every response used is cached in RAW/MT/. The run is resumable: it stops after BUDGET_MIN
// minutes (default 9) and the next run continues from the cache.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'MT';
const B = 'https://cers-ext.mt.gov/CampaignTracker';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MT.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SESSIONS = +process.env.SESSIONS || 6;
const STOP = Date.now() + (+process.env.BUDGET_MIN || 9) * 60000;
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const TYPES = { SD: 'State District', SW: 'Statewide', CT: 'City', CN: 'County', SC: 'School' };
const LOCAL = new Set(['CT', 'CN', 'SC']);
const CTYPES = ['BI', 'DB', 'DP', 'FA', 'FP', 'IN', 'IL', 'PA', 'JF', 'MP', 'PP', 'UN'];
const BLOCKED = process.env.BLOCKED || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/blocked/MT.json');
const SINCE = '2015-01-01';   // reports ending on or after this date belong to cycles 2016 on

const cents = v => { const s = String(v).trim(), neg = /^\(.*\)$/.test(s) || /^-/.test(s); const c = Math.round(Number(s.replace(/[^\d.]/g, '')) * 100); return neg ? -c : c; };
const $ = c => c / 100;
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = d => { const [y, m, dd] = d.split('-'); return `${dd}-${MON[+m - 1]}-${y.slice(2)}`; };
const fromDmy = s => { const m = /^(\d\d)-([A-Za-z]{3})-(\d\d)$/.exec(s); return m ? `20${m[3]}-${String(MON.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1]}` : null; };
const cycleOf = to => { const y = +to.slice(0, 4); return String(y % 2 ? y + 1 : y); };
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();

function session() {
  const jar = new Map();
  async function req(p, body, raw) {
    for (let a = 0; ; a++) {
      try {
        const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        const r = await fetch(B + p, { signal: AbortSignal.timeout(/prepareDownloadFile|retrieveReport/.test(p) ? 90000 : 150000), method: body == null ? 'GET' : 'POST', redirect: 'manual', headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', 'X-Requested-With': 'XMLHttpRequest', ...(cookie ? { Cookie: cookie } : {}), ...(body != null ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: body ?? undefined });
        for (const c of r.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); }
        if (r.status >= 300 && r.status < 400) return req(r.headers.get('location').replace('/CampaignTracker', ''), null, raw);
        if (!r.ok) throw new Error(r.status + ' ' + p);
        const t = await r.text();
        return raw ? { text: t, disp: r.headers.get('content-disposition') || '' } : t;
      } catch (e) { if (a >= (/prepareDownloadFile/.test(p) ? 0 : /retrieveReport/.test(p) ? 1 : 4)) throw e; await new Promise(f => setTimeout(f, 2000 * (a + 1))); }
    }
  }
  const dt = (p, cols, start = 0) => { let q = `sEcho=1&iColumns=${cols.length}&sColumns=&iDisplayStart=${start}&iDisplayLength=5000`; cols.forEach((c, i) => q += `&mDataProp_${i}=${c}&sSearch_${i}=&bRegex_${i}=false&bSearchable_${i}=true&bSortable_${i}=true`); return req(p + '?' + q + '&sSearch=&bRegex=false&iSortCol_0=1&sSortDir_0=asc&iSortingCols=1').then(JSON.parse); };
  return { req, dt };
}
const cache = async (name, fn) => { const f = path.join(DIR, name); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); const v = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); return v; };
const cached = name => fs.existsSync(path.join(DIR, name));

// summary lines of a C-5 (two columns: primary, general) or C-6 (one column)
const AMT = /\(?-?[$\u00a4]\s?[\d,]+\.\d{2}\)?/g;
async function report(S, f, rid) {
  const name = `${f.kind === 'c' ? 'c5' : 'c6'}/${rid}.json`;
  return cache(name, async () => {
    const h = await S.req('/public/viewFinanceReport/retrieveReport', f.kind === 'c' ? `reportId=${rid}&candidateId=${f.id}&committeeId=&searchPage=public` : `reportId=${rid}&candidateId=&committeeId=${f.id}&searchPage=public`).catch(e => { if (/^404 /.test(e.message)) return null; if (/Timeout|TIMEOUT/.test(String(e.name + e.message + (e.cause && e.cause.code)))) return 'timeout'; throw e; });
    // CERS lists the report but its page answers 404 on every request: published as a discrepancy on the filer
    if (h === null || h === 'timeout') return { rid, unavailable: h === null ? '404' : 'no answer' };
    const t = h.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const L1 = [/1\. Cash in Bank - Balance from previous report/, /2\. Receipts - Total Received and deposited this period/, /3\. Expenditures - Total paid out this period/, /4\. Cash in Bank - Ending Balance this report/];
    const at = L1.map(re => { const m = re.exec(t); if (!m) { fs.writeFileSync(path.join(DIR, `bad-${rid}.txt`), t); throw new Error(`report ${rid}: no ${re}`); } return m; });
    const val = i => (t.slice(at[i].index + at[i][0].length, i < 3 ? at[i + 1].index : at[i].index + at[i][0].length + 200).match(AMT) || []);
    const beg = val(0), n = beg.length;
    const out = { rid, beg, rec: val(1).slice(0, n), exp: val(2).slice(0, n), end: val(3).slice(0, n) };
    if (!n || [out.rec, out.exp, out.end].some(a => a.length !== n)) { fs.writeFileSync(path.join(DIR, `bad-${rid}.txt`), t); throw new Error(`report ${rid}: summary figures ${JSON.stringify(out)}`); }
    if (f.kind === 'c') out.misc = JSON.parse(await S.req('/public/viewFinanceReport/financeRepDetailList', 'listName=refunds')).map(x => ({ col: x.amountTypeDescr, name: x.entityName, cash: x.cashAmt }));
    return out;
  });
}
// the filer's contributions (CONTR) or expenditures (EXPEND) download, pipe-delimited
async function download(S, f, ft) {
  return cache(`downloads/${f.kind === 'c' ? '' : 'm'}${f.id}-${ft}.json`, async () => {
    const T = f.typeCode, Y = f.year;
    const sc = f.kind === 'c' ? 'CANDIDATE' : 'COMMITTEE';
    const form = ft === 'CONTR'
      ? { financialSearchType: 'CONTR', contrSearchTypeCode: sc, contrCanLastName: '', contrCanFirstName: '', contrCommitteeName: '', contributorLastName: '', contributorFirstName: '', contrPartyCode: '', contrCandidateTypeCode: f.kind === 'c' ? T : '', contrOfficeCode: '', contrContributorTypeCode: '', contrAmountRangeCode: '', electionYear: f.kind === 'c' ? Y : '', contrSearchFromDate: '', contrSearchToDate: '' }
      : { financialSearchType: 'EXPEND', expendSearchTypeCode: sc, expendCanLastName: '', expendCanFirstName: '', expendCommitteeName: '', payeeLastName: '', payeeFirstName: '', expendPartyCode: '', expendCandidateTypeCode: f.kind === 'c' ? T : '', expendOfficeCode: '', expendAmountRangeCode: '', electionYear: f.kind === 'c' ? Y : '', expendSearchFromDate: '', expendSearchToDate: '', independentExpendSearch: 'false', electioneeringCommSearch: 'false' };
    const idCol = f.kind === 'c' ? 'Candidate ID' : 'Committee ID';
    for (let a = 0; ; a++) {
      try {
      await S.req('/public/searchResults/searchFinancials', new URLSearchParams(form).toString());
      const p = JSON.parse(await S.req('/public/searchResults/prepareDownloadFile', f.kind === 'c' ? `candidateId=${f.id}&committeeId=0` : `candidateId=0&committeeId=${f.id}`));
      if (p.errorMsg && /^No data found/.test(p.errorMsg)) return [];
      if (p.errorMsg) throw new Error(`download ${f.kind}${f.id} ${ft}: ${p.errorMsg}`);
      const d = await S.req('/public/searchResults/downloadFile?fileName=' + encodeURIComponent(p.fileName), null, true);
      if (!new RegExp(`_${ft}_`).test(d.disp)) throw new Error(`download ${f.kind}${f.id} ${ft}: ${d.disp}`);
      const lines = d.text.split(/\r?\n/).filter(l => l.trim()); const h = lines.shift().split('|');
      if (h[0] !== idCol) throw new Error(`download ${f.kind}${f.id} ${ft}: header ${h.slice(0, 3)}`);
      const rows = lines.map(l => Object.fromEntries(l.split('|').map((v, i) => [h[i], v.trim()])));
      // the file is written per session under a generic name; it must hold this filer only
      if (rows.every(r => r[idCol] === String(f.id))) return rows;
      if (a >= 3) return [];   // the server keeps returning another filer's last file: it has no file of its own for this filer (no lines)
      } catch (e) {
        // the server cannot build some very large downloads (prepareDownloadFile never answers, or answers with no file); that filer ships from its reports and is listed in blocked/MT.json
        const m = String(e.cause && e.cause.code || e.name + ' ' + e.message);
        if (/Timeout|TIMEOUT|filename=undefined/.test(m) && a >= 1) return { unavailable: m };
        if (a >= 3) throw e;
      }
    }
  });
}

const NICK = { ed: 'edward', russ: 'russel', curt: 'curtis', steve: 'steven', tom: 'thomas', ken: 'kenneth', sj: 's j', mike: 'michael', greg: 'gregory', jim: 'james', bob: 'robert', dan: 'daniel', dave: 'david', bill: 'william', matt: 'matthew', chris: 'christopher' };
function firstOk(rosterFirst, c) {
  const a = norm(rosterFirst).replace(/ /g, ''), f = norm(c.firstName), paren = (/\(([^)]+)\)/.exec(c.firstName || '') || [])[1];
  const b = f.replace(/ /g, '');
  if (a === b || f.split(' ')[0] === a || (paren && norm(paren) === norm(rosterFirst))) return true;
  if (NICK[a] && NICK[a].replace(/ /g, '') === b) return true;
  return false;
}
const SW = { Governor: /^Governor/, 'Attorney General': /^Attorney General/, 'Secretary of State': /^Secretary of State/, 'Superintendent of Public Instruction': /^Superintendent of Public Instruction/, 'State Auditor (Commissioner of Securities and Insurance)': /^State Auditor/, 'Lieutenant Governor': /^Lieutenant Governor/ };
const budgetLeft = () => Date.now() < STOP;

async function main() {
  const S0 = session();
  await S0.req('/public/search');
  // ---- every candidate campaign and every committee ----
  const filers = [];
  for (const y of YEARS) for (const t of Object.keys(TYPES)) {
    const list = await cache(`candidates/${y}-${t}.json`, async () => {
      await S0.req('/public/searchResults/searchCandidates', `lastName=&firstName=&middleInitial=&electionYear=${y}&candidateTypeCode=${t}&officeCode=&countyCode=&partyCode=`);
      const j = await S0.dt('/public/searchResults/listCandidateResults', ['checked', 'candidateName', 'electionYear', 'candidateStatusDescr', 'c3FiledInd', 'candidateAddress', 'candidateTypeDescr', 'officeTitle', 'resCountyDescr']);
      if (j.aaData.length !== j.iTotalRecords) throw new Error(`candidates ${y} ${t}: ${j.aaData.length} of ${j.iTotalRecords}`);
      return j.aaData.map(c => ({ candidateId: c.candidateId, candidateName: c.candidateName, electionYear: c.electionYear, status: c.candidateStatusDescr, officeTitle: c.officeTitle, party: c.partyDescr, county: c.resCountyDescr || c.countyDescr || null, firstName: c.personDTO.firstName, lastName: c.personDTO.lastName }));
    });
    for (const c of list) { if (String(c.electionYear) !== String(y)) throw new Error(`candidate ${c.candidateId}: year ${c.electionYear} in ${y} list`); filers.push({ kind: 'c', id: c.candidateId, typeCode: t, year: String(y), cand: c }); }
  }
  for (const t of CTYPES) {
    const list = await cache(`committees/${t}.json`, async () => {
      await S0.req('/public/searchResults/searchCommittees', `committeeName=&electionYear=&committeeTypeCode=${t}`);
      const cols = ['checked', 'committeeName', 'electionYear', 'committeeStatusDescr', 'committeeAddress', 'committeeTypeDescr'];
      const j = await S0.dt('/public/searchResults/listCommitteeResults', cols);
      // more than one page of 5000: page on, and the union must be every record exactly once
      for (let at = j.aaData.length; at < j.iTotalRecords; at += 5000) j.aaData.push(...(await S0.dt('/public/searchResults/listCommitteeResults', cols, at)).aaData);
      if (new Set(j.aaData.map(c => c.committeeId)).size !== j.iTotalRecords) throw new Error(`committees ${t}: ${new Set(j.aaData.map(c => c.committeeId)).size} distinct of ${j.iTotalRecords}`);
      return j.aaData.map(c => ({ committeeId: c.committeeId, name: c.committeeName, year: c.electionYear, status: c.committeeStatusDescr, address: c.committeeAddress, typeCode: c.committeeTypeCode, typeDescr: c.committeeTypeDescr, county: c.countyDescr || null }));
    });
    for (const c of list) filers.push({ kind: 'm', id: c.committeeId, typeCode: t, year: c.year, comm: c });
  }
  const ids = new Set(); const uniq = filers.filter(f => { const k = f.kind + f.id; return !ids.has(k) && ids.add(k); });
  console.log('candidate campaigns', uniq.filter(f => f.kind === 'c').length, 'committees', uniq.filter(f => f.kind === 'm').length);

  // ---- phase 1: every filer's report list; phase 2: every in-scope report, contributions and expenditures downloads ----
  const lists = new Map(), data = new Map();
  let pending = 0;
  const listName = f => `reportlists/${f.kind === 'c' ? '' : 'm'}${f.id}.json`;
  async function phase(items, fn, label) {
    const queue = [...items]; let done = 0;
    await Promise.all(Array.from({ length: SESSIONS }, async () => {
      let S = session(); await S.req('/public/search').catch(() => {});
      for (let f; budgetLeft() && (f = queue.shift());) {
        for (let a = 0; ; a++) {
          try { await fn(S, f); break; }
          catch (e) {
            if (a >= 4) { console.log(label, 'FAILED', f.kind + f.id, String(e.cause && e.cause.code || e.message)); pending++; break; }
            await new Promise(r => setTimeout(r, 5000 * (a + 1))); S = session(); await S.req('/public/search').catch(() => {});
          }
        }
        if (++done % 250 === 0) console.log(label, done, 'of', items.length);
      }
    }));
    pending += queue.length;
    if (queue.length) console.log(label, 'stopped for the time budget;', queue.length, 'left');
  }
  // CERS answers the report-list request with another filer's list now and then under load; a report belongs to one filer
  // only, so any report id that turns up in two filers' lists marks those lists as suspect: they are fetched again
  const dupFilers = () => {
    const owner = new Map(), bad = new Set();
    for (const f of uniq) if (cached(listName(f))) for (const r of JSON.parse(fs.readFileSync(path.join(DIR, listName(f)), 'utf8'))) {
      const o = owner.get(r.reportId); if (o && o !== f) { bad.add(o); bad.add(f); } else owner.set(r.reportId, f);
    }
    return bad;
  };
  for (let round = 0; ; round++) {
    const bad = dupFilers();
    if (round > 8 && bad.size) throw new Error(`${bad.size} filers keep getting another filer's report list`);
    for (const f of bad) fs.rmSync(path.join(DIR, listName(f)), { force: true });
    if (bad.size) console.log('report lists fetched again after a duplicate was seen:', bad.size);
    const todo = uniq.filter(f => !cached(listName(f)));
    if (!todo.length) break;
    await phase(todo, async (S, f) => {
    await cache(listName(f), async () => {
      await S.req(f.kind === 'c' ? '/public/publicReportList/retrieveCampaignReports' : '/public/publicReportList/retrieveCommitteeReports', f.kind === 'c' ? `candidateId=${f.id}&searchType=&searchPage=public` : `committeeId=${f.id}&searchType=&searchPage=public`);
      return (await S.dt('/public/publicReportList/listFinanceReports', ['checked', 'formTypeCode', 'formTypeDescr', 'fromDateStr', 'toDateStr', 'statusDescr'])).aaData
        .map(r => ({ reportId: r.reportId, formTypeCode: r.formTypeCode, filingTypeCode: r.filingTypeCode, reportTypeDescr: r.reportTypeDescr, from: iso(r.fromDateStr), to: iso(r.toDateStr), status: r.statusDescr }));
    });
    }, 'report lists');
    if (pending) { console.log('INCOMPLETE: run again'); process.exit(2); }
  }
  const forms = {};
  for (const f of uniq) {
    const all = JSON.parse(fs.readFileSync(path.join(DIR, listName(f)), 'utf8'));
    for (const r of all) forms[f.kind + r.formTypeCode] = (forms[f.kind + r.formTypeCode] || 0) + 1;
    // candidates file C-5; committees file C-6 (Political Committee) or C-4 (Incidental Committee), the same summary
    const want = f.kind === 'c' ? ['C5'] : ['C6', 'C4'];
    f.reports = all.filter(r => want.includes(r.formTypeCode) && r.to && r.to >= SINCE).sort((a, b) => a.from.localeCompare(b.from) || a.reportId - b.reportId);
    f.other = all.filter(r => !want.includes(r.formTypeCode) && r.formTypeCode !== 'C7' && r.formTypeCode !== 'C7E').map(r => r.formTypeCode);
  }
  console.log('report forms listed', JSON.stringify(forms));
  const odd = uniq.filter(f => f.other.length); if (odd.length) console.log('filers with other form types', odd.length, JSON.stringify([...new Set(odd.flatMap(f => f.other))]));
  const work = uniq.filter(f => f.reports.length);
  await phase(work, async (S, f) => {
    const need = f.reports.some(r => !cached(`${f.kind === 'c' ? 'c5' : 'c6'}/${r.reportId}.json`));
    if (need) await S.req(f.kind === 'c' ? '/public/publicReportList/retrieveCampaignReports' : '/public/publicReportList/retrieveCommitteeReports', f.kind === 'c' ? `candidateId=${f.id}&searchType=&searchPage=public` : `committeeId=${f.id}&searchType=&searchPage=public`);
    for (let i = 0; i < f.reports.length; i += 12) await Promise.all(f.reports.slice(i, i + 12).map(async r => { r.data = await report(S, f, r.reportId); }));
    const contr = await download(S, f, 'CONTR'), expend = await download(S, f, 'EXPEND'), miss = !Array.isArray(contr) || !Array.isArray(expend);
    data.set(f.kind + f.id, { contr: miss ? [] : contr, expend: miss ? [] : expend, miss });
  }, 'filers');
  if (pending) { console.log('INCOMPLETE: run again'); process.exit(2); }

  // ---- build the records ----
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const out = [], checks = [], notes = [];
  const dupPeriods = [], xferUnmatched = [], blocked = [];
  const KIND = { 'Individual Contributions': 'individual', 'Independent Committee Contributions': 'committee', 'Political Party Committee Contributions': 'party', 'Candidates Personal Contributions': 'self' };
  const linkOf = c => {
    const hits = roster.filter(p => {
      if (p.office === 'lower' || p.office === 'upper') { const m = /^(House|Senate) District No\. 0*(\d+)$/.exec(c.officeTitle); return m && m[1] === (p.office === 'lower' ? 'House' : 'Senate') && m[2] === String(p.district); }
      return SW[p.office] && SW[p.office].test(c.officeTitle);
    }).filter(p => { const w = norm(p.name).split(' '); return norm(c.lastName).split(' ').includes(w[w.length - 1]) && firstOk(p.name.split(' ')[0], c); });
    return hits.length === 1 ? hits[0] : null;
  };
  // contributor / payee lists from download lines
  function lists2(contrRows, expRows) {
    const items = contrRows.filter(x => !/loan/i.test(x['Line Item']));
    const kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    const tot = new Map();
    for (const x of items) {
      const a = cents(x.Amount); kinds[KIND[x['Line Item']] || 'other'] += a;
      const n = sp(x['Contributor Name']); if (!n) continue;
      const e = tot.get(n) || { a: 0, n: 0, where: new Set(), emp: new Set() }; e.a += a; e.n++;
      const w = /^(.*?)\s+([A-Z]{2})(?:\s+[\d-]+)?$/.exec(x['Contributor City/State/Zip']); const where = w ? `${w[1]}, ${w[2]}` : x['Contributor City/State/Zip'];
      if (where) e.where.add(where); const emp = [x.Employer, x.Occupation].filter(Boolean).join(' / '); if (emp) e.emp.add(emp);
      tot.set(n, e);
    }
    const contributors = [...tot].sort((a, b) => b[1].a - a[1].a).map(([n, e]) => [n, $(e.a), e.n, [...e.where].join('; ') || null, [...e.emp].join('; ') || null]);
    const pay = new Map();
    for (const x of expRows) { const n = sp(x['Payee Name']); if (!n) continue; const e = pay.get(n) || { a: 0, n: 0, p: new Map() }; e.a += cents(x.Amount); e.n++; if (x.Purpose) e.p.set(x.Purpose, (e.p.get(x.Purpose) || 0) + 1); pay.set(n, e); }
    const payees = [...pay].sort((a, b) => b[1].a - a[1].a).map(([n, e]) => [n, $(e.a), e.n, [...e.p].sort((a, b) => b[1] - a[1]).map(q => q[0]).join('; ') || null]);
    return { contributors, payees, kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])) };
  }
  const rangeTo = x => { const m = /to\s+(\d\d-[A-Za-z]{3}-\d\d)$/.exec(x['Reporting Date Range'] || ''); return m ? fromDmy(m[1]) : null; };

  for (const f of uniq) {
    for (const r of f.reports.filter(r => r.data && r.data.unavailable)) {
      const nm = f.kind === 'c' ? sp(`${f.cand.firstName} ${f.cand.lastName}`) : sp(f.comm.name);
      checks.push({ rec: f.kind === 'c' ? 'c' + f.id : `m${f.id}-${cycleOf(r.to)}`, who: nm, what: `${nm} (CERS ${f.id}): ${f.kind === 'c' ? 'C-5' : 'C-6'} ${r.reportId} (${r.from}..${r.to}) is listed by CERS; reports CERS serves for it (its page answers 404 or never answers)`, ours: 0, official: 1 });
    }
    f.reports = f.reports.filter(r => !(r.data && r.data.unavailable));
    if (f.kind === 'c') {
      const c = f.cand, d = data.get('c' + f.id);
      const name = sp(`${c.firstName} ${c.lastName}`), local = LOCAL.has(f.typeCode);
      const dm = /^(House|Senate) District No\. 0*(\d+)$/.exec(c.officeTitle);
      const p = local ? null : linkOf(c);
      const rec = 'c' + f.id, who = p ? p.id : name;
      const tag = `${name} ${c.officeTitle} ${c.electionYear} campaign (CERS ${f.id})`;
      const base = { name, office: c.officeTitle, district: dm ? dm[2] : null, party: c.party || null, committee: null, id: p ? p.id : null, type: TYPES[f.typeCode], local: local || undefined, jur: local ? c.county || null : undefined, cycle: String(c.electionYear), status: c.status, rec,
        src: { url: `${B}/public/search`, label: `COPP CERS candidate search: ${sp(c.candidateName)}, ${c.officeTitle}, ${c.electionYear} (candidate id ${f.id})` } };
      if (!f.reports.length) { out.push({ ...base, from: null, to: null, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [] }); continue; }
      // one report per period: where CERS lists two C-5s starting the same day, the later one is the replacement
      const byFrom = new Map(); for (const r of f.reports) { if (byFrom.has(r.from)) dupPeriods.push(`${f.id}: ${byFrom.get(r.from).reportId}/${r.reportId}`); byFrom.set(r.from, r); }
      const rs = [...byFrom.values()];
      let raised = 0, spent = 0;
      rs.forEach((r, i) => {
        const x = r.data, range = `${dmy(r.from)} to ${dmy(r.to)}`;
        [0, 1].forEach(k => {
          const col = k ? 'General' : 'Primary';
          raised += cents(x.rec[k]); spent += cents(x.exp[k]);
          checks.push({ rec, who, what: `${tag}: C-5 ${r.reportId} (${r.from}..${r.to}) ${col}: beginning + receipts \u2212 expenditures = ending`, ours: $(cents(x.beg[k]) + cents(x.rec[k]) - cents(x.exp[k])), official: $(cents(x.end[k])) });
          if (i) checks.push({ rec, who, what: `${tag}: C-5 ${r.reportId} ${col} beginning = C-5 ${rs[i - 1].reportId} ending`, ours: $(cents(x.beg[k])), official: $(cents(rs[i - 1].data.end[k])) });
          if (!d.miss) checks.push({ rec, who, what: `${tag}: C-5 ${r.reportId} ${col}: expenditures download lines in the period = stated expenditures`, ours: $(sum(d.expend.filter(e => e['Reporting Date Range'] === range && e['Election Type'] === col && e['Amount Subtype'] === 'Cash'), e => cents(e.Amount))), official: $(cents(x.exp[k])) });
        });
        // primary-to-general carry-over: a general miscellaneous receipt matched by a primary expenditure of the same amount to the same payee in the same report
        const outs = d.expend.filter(e => e['Reporting Date Range'] === range && e['Election Type'] === 'Primary' && e['Amount Subtype'] === 'Cash');
        for (const m of x.misc.filter(m => m.col === 'General')) {
          const j = outs.findIndex(o => cents(o.Amount) === Math.round(m.cash * 100) && norm(o['Payee Name']) === norm(m.name));
          if (j < 0) { xferUnmatched.push(`${r.reportId} ${m.name} ${m.cash}`); continue; }
          raised -= Math.round(m.cash * 100); spent -= Math.round(m.cash * 100); outs.splice(j, 1);
        }
      });
      const l = d.miss ? { contributors: null, payees: null, kinds: null } : lists2(d.contr, d.expend), last = rs[rs.length - 1].data;
      if (d.miss) blocked.push({ filer: 'candidate ' + f.id, name, office: c.officeTitle, year: c.electionYear });
      out.push({ ...base, from: rs[0].from, to: rs[rs.length - 1].to, raised: $(raised), spent: $(spent), cash: $(cents(last.end[0]) + cents(last.end[1])), top: l.contributors ? l.contributors.slice(0, 10).map(x => [x[0], x[1]]) : null, contributors: l.contributors, payees: l.payees, kinds: l.kinds });
    } else {
      const c = f.comm, d = data.get('m' + f.id);
      const loc = f.typeCode === 'IL';
      const mk = cyc => ({ name: sp(c.name), office: null, district: null, party: null, committee: sp(c.name), id: null, type: c.typeDescr, local: loc || undefined, cycle: cyc, status: c.status, rec: `m${f.id}-${cyc}`,
        src: { url: `${B}/public/search`, label: `COPP CERS committee search: ${sp(c.name)}, ${c.typeDescr} (committee id ${f.id})` } });
      if (!f.reports.length) {
        // a committee registered for an election year 2016 on that has filed no report ships as its registration
        if (+c.year >= 2016) out.push({ ...mk(String(c.year)), from: null, to: null, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [] });
        continue;
      }
      const byFrom = new Map(); for (const r of f.reports) { if (byFrom.has(r.from)) dupPeriods.push(`m${f.id}: ${byFrom.get(r.from).reportId}/${r.reportId}`); byFrom.set(r.from, r); }
      const rs = [...byFrom.values()], byCyc = new Map();
      rs.forEach((r, i) => { const cy = cycleOf(r.to); (byCyc.get(cy) || byCyc.set(cy, []).get(cy)).push([r, i]); });
      for (const [cyc, list] of [...byCyc].sort()) {
        const base = mk(cyc), rec = base.rec, who = sp(c.name), tag = `${who} ${c.typeDescr} committee (CERS ${f.id}) cycle ${cyc}`;
        let raised = 0, spent = 0;
        for (const [r, i] of list) {
          const x = r.data, range = `${dmy(r.from)} to ${dmy(r.to)}`;
          raised += cents(x.rec[0]); spent += cents(x.exp[0]);
          checks.push({ rec, who, what: `${tag}: C-6 ${r.reportId} (${r.from}..${r.to}): beginning + receipts \u2212 expenditures = ending`, ours: $(cents(x.beg[0]) + cents(x.rec[0]) - cents(x.exp[0])), official: $(cents(x.end[0])) });
          if (i) checks.push({ rec, who, what: `${tag}: C-6 ${r.reportId} beginning = C-6 ${rs[i - 1].reportId} ending`, ours: $(cents(x.beg[0])), official: $(cents(rs[i - 1].data.end[0])) });
          if (!d.miss) checks.push({ rec, who, what: `${tag}: C-6 ${r.reportId}: expenditures download lines in the period = stated expenditures`, ours: $(sum(d.expend.filter(e => e['Reporting Date Range'] === range && e['Amount Subtype'] === 'Cash'), e => cents(e.Amount))), official: $(cents(x.exp[0])) });
        }
        const inCyc = rows => rows.filter(x => { const t = rangeTo(x); return t && cycleOf(t) === cyc; });
        const l = d.miss ? { contributors: null, payees: null, kinds: null } : lists2(inCyc(d.contr), inCyc(d.expend)), last = list[list.length - 1][0].data;
        if (d.miss) blocked.push({ filer: 'committee ' + f.id, name: sp(c.name), cycle: cyc });
        out.push({ ...base, from: list[0][0].from, to: list[list.length - 1][0].to, raised: $(raised), spent: $(spent), cash: $(cents(last.end[0])), top: l.contributors ? l.contributors.slice(0, 10).map(x => [x[0], x[1]]) : null, contributors: l.contributors, payees: l.payees, kinds: l.kinds });
      }
    }
  }
  if (blocked.length) { console.log('filers whose contribution/expenditure download the server would not build:', blocked.length); fs.mkdirSync(path.dirname(BLOCKED), { recursive: true }); fs.writeFileSync(BLOCKED, JSON.stringify({ state: 'MT', why: 'CERS prepareDownloadFile never answers (or returns no file) for these filers; their report-summary figures ship, contributors/payees need the download', steps: 'CERS public search > Contributions Search (candidate) / committee search; select the filer; Download', save: 'votedash-money-raw/MT/downloads/{id}-CONTR.json and -EXPEND.json (delete the cached unavailable marker first)', filers: blocked }, null, 1)); }
  if (dupPeriods.length) console.log('reports sharing a start date (later kept):', dupPeriods.length, dupPeriods.slice(0, 20).join('; '));
  if (xferUnmatched.length) console.log('general miscellaneous receipts with no matching primary expenditure (kept as receipts):', xferUnmatched.length);
  const linked = new Set(out.filter(f => f.id).map(f => f.id));
  const un = roster.filter(p => !linked.has(p.id)).map(p => `${p.name} (${p.office}${p.district ? ' ' + p.district : ''})`);
  if (un.length) notes.push(`Officeholders with no linked campaign record: ${un.join('; ')}.`);
  console.log('linked officeholders', linked.size, 'of', roster.length);
  L.write(ST, { authority: 'Montana Commissioner of Political Practices (COPP)', cycle: 'election years 2016-2026', sources: [{ label: 'COPP Campaign Electronic Reporting System (CERS): candidate and committee search, C-5 and C-6 reports, contribution and expenditure downloads', url: `${B}/public/search` }], filers: out, checks, notes });
}
main().catch(e => { console.error(e); process.exit(1); });



