'use strict';
// Montana — Commissioner of Political Practices (COPP), Campaign Electronic Reporting System (CERS), public search.
// Every candidate campaign registered for a state office (CERS campaign types State District and Statewide: legislature,
// statewide executive offices, Public Service Commission, judges) for election years 2016 on. Each campaign files C-5
// Candidate Campaign Finance Reports, each stating, for the primary and general columns, the balance from the previous
// report, receipts, expenditures and the ending balance.
// One record per campaign (cycle = the CERS election year; from/to = first C-5 period start through the latest C-5 end).
// raised/spent = sums of the C-5 reports' stated receipts/expenditures (primary + general); cash = the latest C-5's
// stated ending balances (primary + general). A primary-to-general carry-over (filed as a primary expenditure and a
// general miscellaneous receipt of the same amount to the same payee in one report) is the campaign moving its own
// money and is taken out of raised and spent.
// contributors = every contribution line in the campaign's CERS contributions download (loans excluded), summed per
// contributor; payees = every line in its expenditures download, summed per payee.
// Checks per campaign, for every C-5 and both columns: beginning + receipts − expenditures = ending; each beginning =
// the previous report's ending; the expenditures download lines in the report period = the stated expenditures.
// CERS is a session-based web app; every response used is cached in RAW/MT/.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'MT';
const B = 'https://cers-ext.mt.gov/CampaignTracker';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MT.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SESSIONS = 4;
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const TYPES = { SD: 'State District', SW: 'Statewide' };

const cents = v => { const s = String(v).trim(), neg = /^\(.*\)$/.test(s) || /^-/.test(s); const c = Math.round(Number(s.replace(/[$,()\-]/g, '')) * 100); return neg ? -c : c; };
const $ = c => c / 100;
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = d => { const [y, m, dd] = d.split('-'); return `${dd}-${MON[+m - 1]}-${y.slice(2)}`; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

function session() {
  const jar = new Map();
  async function req(p, body, raw) {
    for (let a = 0; ; a++) {
      try {
        const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        const r = await fetch(B + p, { method: body == null ? 'GET' : 'POST', redirect: 'manual', headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', 'X-Requested-With': 'XMLHttpRequest', ...(cookie ? { Cookie: cookie } : {}), ...(body != null ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: body ?? undefined });
        for (const c of r.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); }
        if (r.status >= 300 && r.status < 400) return req(r.headers.get('location').replace('/CampaignTracker', ''), null, raw);
        if (!r.ok) throw new Error(r.status + ' ' + p);
        const t = await r.text();
        return raw ? { text: t, disp: r.headers.get('content-disposition') || '' } : t;
      } catch (e) { if (a >= 3) throw e; await new Promise(f => setTimeout(f, 2000 * (a + 1))); }
    }
  }
  const dt = (p, cols) => { let q = `sEcho=1&iColumns=${cols.length}&sColumns=&iDisplayStart=0&iDisplayLength=5000`; cols.forEach((c, i) => q += `&mDataProp_${i}=${c}&sSearch_${i}=&bRegex_${i}=false&bSearchable_${i}=true&bSortable_${i}=true`); return req(p + '?' + q + '&sSearch=&bRegex=false&iSortCol_0=1&sSortDir_0=asc&iSortingCols=1').then(JSON.parse); };
  return { req, dt };
}
const cache = async (name, fn) => { const f = path.join(DIR, name); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); const v = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); return v; };

// C-5 summary lines (and the general-column miscellaneous receipts, where a primary-to-general carry-over appears)
async function report(S, cid, rid) {
  return cache(`c5/${rid}.json`, async () => {
    const h = await S.req('/public/viewFinanceReport/retrieveReport', `reportId=${rid}&candidateId=${cid}&committeeId=&searchPage=public`);
    const t = h.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const g = re => { const m = re.exec(t); if (!m) { fs.writeFileSync(path.join(DIR, `bad-${rid}.txt`), t); throw new Error(`report ${rid}: no ${re}`); } return [m[1], m[2]]; };
    const out = {
      rid,
      beg: g(/1\. Cash in Bank - Balance from previous report (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      rec: g(/2\. Receipts - Total Received and deposited this period \+ (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      exp: g(/3\. Expenditures - Total paid out this period - (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      end: g(/4\. Cash in Bank - Ending Balance this report (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
    };
    out.misc = JSON.parse(await S.req('/public/viewFinanceReport/financeRepDetailList', 'listName=refunds')).map(x => ({ col: x.amountTypeDescr, name: x.entityName, cash: x.cashAmt }));
    return out;
  });
}
// the campaign's contributions (CONTR) or expenditures (EXPEND) download, pipe-delimited
async function download(S, c, ft) {
  return cache(`downloads/${c.candidateId}-${ft}.json`, async () => {
    const T = c.typeCode, Y = c.electionYear;
    const form = ft === 'CONTR'
      ? { financialSearchType: 'CONTR', contrSearchTypeCode: 'CANDIDATE', contrCanLastName: '', contrCanFirstName: '', contrCommitteeName: '', contributorLastName: '', contributorFirstName: '', contrPartyCode: '', contrCandidateTypeCode: T, contrOfficeCode: '', contrContributorTypeCode: '', contrAmountRangeCode: '', electionYear: Y, contrSearchFromDate: '', contrSearchToDate: '' }
      : { financialSearchType: 'EXPEND', expendSearchTypeCode: 'CANDIDATE', expendCanLastName: '', expendCanFirstName: '', expendCommitteeName: '', payeeLastName: '', payeeFirstName: '', expendPartyCode: '', expendCandidateTypeCode: T, expendOfficeCode: '', expendAmountRangeCode: '', electionYear: Y, expendSearchFromDate: '', expendSearchToDate: '', independentExpendSearch: 'false', electioneeringCommSearch: 'false' };
    for (let a = 0; ; a++) {
      await S.req('/public/searchResults/searchFinancials', new URLSearchParams(form).toString());
      const p = JSON.parse(await S.req('/public/searchResults/prepareDownloadFile', `candidateId=${c.candidateId}&committeeId=0`));
      if (p.errorMsg && /^No data found/.test(p.errorMsg)) return [];
      if (p.errorMsg) throw new Error(`download ${c.candidateId} ${ft}: ${p.errorMsg}`);
      const d = await S.req('/public/searchResults/downloadFile?fileName=' + encodeURIComponent(p.fileName), null, true);
      if (!new RegExp(`_${ft}_`).test(d.disp)) throw new Error(`download ${c.candidateId} ${ft}: ${d.disp}`);
      const lines = d.text.split(/\r?\n/).filter(l => l.trim()); const h = lines.shift().split('|');
      if (h[0] !== 'Candidate ID') throw new Error(`download ${c.candidateId} ${ft}: header ${h.slice(0, 3)}`);
      const rows = lines.map(l => Object.fromEntries(l.split('|').map((v, i) => [h[i], v.trim()])));
      // the file is written per session under a generic name; it must hold this campaign only
      if (rows.every(r => r['Candidate ID'] === String(c.candidateId))) return rows;
      if (a >= 3) throw new Error(`download ${c.candidateId} ${ft}: rows of other candidates`);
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

async function main() {
  const S0 = session();
  await S0.req('/public/search');
  const cands = [];
  for (const y of YEARS) for (const t of Object.keys(TYPES)) {
    const list = await cache(`candidates/${y}-${t}.json`, async () => {
      await S0.req('/public/searchResults/searchCandidates', `lastName=&firstName=&middleInitial=&electionYear=${y}&candidateTypeCode=${t}&officeCode=&countyCode=&partyCode=`);
      return (await S0.dt('/public/searchResults/listCandidateResults', ['checked', 'candidateName', 'electionYear', 'candidateStatusDescr', 'c3FiledInd', 'candidateAddress', 'candidateTypeDescr', 'officeTitle', 'resCountyDescr'])).aaData
        .map(c => ({ candidateId: c.candidateId, candidateName: c.candidateName, electionYear: c.electionYear, status: c.candidateStatusDescr, officeTitle: c.officeTitle, party: c.partyDescr, firstName: c.personDTO.firstName, lastName: c.personDTO.lastName }));
    });
    for (const c of list) { if (String(c.electionYear) !== String(y)) throw new Error(`candidate ${c.candidateId}: year ${c.electionYear} in ${y} list`); cands.push({ ...c, typeCode: t }); }
  }
  const ids = new Set(); const uniq = cands.filter(c => !ids.has(c.candidateId) && ids.add(c.candidateId));
  console.log('campaigns', uniq.length, Object.fromEntries(YEARS.map(y => [y, uniq.filter(c => +c.electionYear === y).length])));

  const queue = [...uniq], data = new Map();
  let done = 0;
  await Promise.all(Array.from({ length: SESSIONS }, async () => {
    const S = session(); await S.req('/public/search');
    for (let c; (c = queue.shift());) {
      const list = await cache(`reportlists/${c.candidateId}.json`, async () => {
        await S.req('/public/publicReportList/retrieveCampaignReports', `candidateId=${c.candidateId}&searchType=&searchPage=public`);
        return (await S.dt('/public/publicReportList/listFinanceReports', ['checked', 'formTypeCode', 'formTypeDescr', 'fromDateStr', 'toDateStr', 'statusDescr'])).aaData
          .map(r => ({ reportId: r.reportId, formTypeCode: r.formTypeCode, filingTypeCode: r.filingTypeCode, reportTypeDescr: r.reportTypeDescr, from: iso(r.fromDateStr), to: iso(r.toDateStr), status: r.statusDescr }));
      });
      const c5 = list.filter(r => r.formTypeCode === 'C5').sort((a, b) => a.from.localeCompare(b.from) || a.reportId - b.reportId);
      if (c5.length) {
        if (c5.some(r => !fs.existsSync(path.join(DIR, `c5/${r.reportId}.json`)))) await S.req('/public/publicReportList/retrieveCampaignReports', `candidateId=${c.candidateId}&searchType=&searchPage=public`);
        for (const r of c5) r.data = await report(S, c.candidateId, r.reportId);
        data.set(c.candidateId, { c5, contr: await download(S, c, 'CONTR'), expend: await download(S, c, 'EXPEND') });
      } else data.set(c.candidateId, { c5 });
      if (++done % 200 === 0) console.log('campaigns done', done);
    }
  }));

  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [], notes = [];
  let noReports = 0; const dupPeriods = [], xferUnmatched = [];
  const KIND = { 'Individual Contributions': 'individual', 'Independent Committee Contributions': 'committee', 'Political Party Committee Contributions': 'party', 'Candidates Personal Contributions': 'self' };
  const linkOf = c => {
    const hits = roster.filter(p => {
      if (p.office === 'lower' || p.office === 'upper') { const m = /^(House|Senate) District No\. 0*(\d+)$/.exec(c.officeTitle); return m && m[1] === (p.office === 'lower' ? 'House' : 'Senate') && m[2] === String(p.district); }
      return SW[p.office] && SW[p.office].test(c.officeTitle);
    }).filter(p => { const w = norm(p.name).split(' '); return norm(c.lastName).split(' ').includes(w[w.length - 1]) && firstOk(p.name.split(' ')[0], c); });
    return hits.length === 1 ? hits[0] : null;
  };
  for (const c of uniq) {
    const d = data.get(c.candidateId);
    if (!d.c5.length) { noReports++; continue; }
    // one report per period: where CERS lists two C-5s starting the same day, the later one is the replacement
    const byFrom = new Map(); for (const r of d.c5) { if (byFrom.has(r.from)) dupPeriods.push(`${c.candidateId}: ${byFrom.get(r.from).reportId}/${r.reportId}`); byFrom.set(r.from, r); }
    const rs = [...byFrom.values()];
    const p = linkOf(c);
    const name = `${c.firstName} ${c.lastName}`.replace(/\s+/g, ' ').trim();
    const who = p ? p.id : name;
    const tag = `${name} ${c.officeTitle} ${c.electionYear} campaign (CERS ${c.candidateId})`;
    let raised = 0, spent = 0;
    rs.forEach((r, i) => {
      const x = r.data, range = `${dmy(r.from)} to ${dmy(r.to)}`;
      [0, 1].forEach(k => {
        const col = k ? 'General' : 'Primary';
        raised += cents(x.rec[k]); spent += cents(x.exp[k]);
        checks.push({ who, what: `${tag}: C-5 ${r.reportId} (${r.from}..${r.to}) ${col}: beginning + receipts − expenditures = ending`, ours: $(cents(x.beg[k]) + cents(x.rec[k]) - cents(x.exp[k])), official: $(cents(x.end[k])) });
        if (i) checks.push({ who, what: `${tag}: C-5 ${r.reportId} ${col} beginning = C-5 ${rs[i - 1].reportId} ending`, ours: $(cents(x.beg[k])), official: $(cents(rs[i - 1].data.end[k])) });
        checks.push({ who, what: `${tag}: C-5 ${r.reportId} ${col}: expenditures download lines in the period = stated expenditures`, ours: $(sum(d.expend.filter(e => e['Reporting Date Range'] === range && e['Election Type'] === col && e['Amount Subtype'] === 'Cash'), e => cents(e.Amount))), official: $(cents(x.exp[k])) });
      });
      // primary-to-general carry-over: a general miscellaneous receipt matched by a primary expenditure of the same
      // amount to the same payee in the same report
      const outs = d.expend.filter(e => e['Reporting Date Range'] === range && e['Election Type'] === 'Primary' && e['Amount Subtype'] === 'Cash');
      for (const m of x.misc.filter(m => m.col === 'General')) {
        const j = outs.findIndex(o => cents(o.Amount) === Math.round(m.cash * 100) && norm(o['Payee Name']) === norm(m.name));
        if (j < 0) { xferUnmatched.push(`${r.reportId} ${m.name} ${m.cash}`); continue; }
        raised -= Math.round(m.cash * 100); spent -= Math.round(m.cash * 100); outs.splice(j, 1);
      }
    });
    const items = d.contr.filter(x => !/loan/i.test(x['Line Item']));
    const kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    const tot = new Map();
    for (const x of items) {
      const a = cents(x.Amount); kinds[KIND[x['Line Item']] || 'other'] += a;
      const n = x['Contributor Name'].replace(/\s+/g, ' ').trim(); if (!n) continue;
      const e = tot.get(n) || { a: 0, n: 0, where: new Set(), emp: new Set() }; e.a += a; e.n++;
      const w = /^(.*?)\s+([A-Z]{2})(?:\s+[\d-]+)?$/.exec(x['Contributor City/State/Zip']); const where = w ? `${w[1]}, ${w[2]}` : x['Contributor City/State/Zip'];
      if (where) e.where.add(where); const emp = [x.Employer, x.Occupation].filter(Boolean).join(' / '); if (emp) e.emp.add(emp);
      tot.set(n, e);
    }
    const contributors = [...tot].sort((a, b) => b[1].a - a[1].a).map(([n, e]) => [n, $(e.a), e.n, [...e.where].join('; ') || null, [...e.emp].join('; ') || null]);
    const pay = new Map();
    for (const x of d.expend) { const n = x['Payee Name'].replace(/\s+/g, ' ').trim(); if (!n) continue; const e = pay.get(n) || { a: 0, n: 0, p: new Map() }; e.a += cents(x.Amount); e.n++; if (x.Purpose) e.p.set(x.Purpose, (e.p.get(x.Purpose) || 0) + 1); pay.set(n, e); }
    const payees = [...pay].sort((a, b) => b[1].a - a[1].a).map(([n, e]) => [n, $(e.a), e.n, [...e.p].sort((a, b) => b[1] - a[1]).map(q => q[0]).join('; ') || null]);
    const last = rs[rs.length - 1].data;
    const dm = /^(House|Senate) District No\. 0*(\d+)$/.exec(c.officeTitle);
    filers.push({
      name, office: c.officeTitle, district: dm ? dm[2] : null, party: c.party || null, committee: null, id: p ? p.id : null,
      cycle: String(c.electionYear), from: rs[0].from, to: rs[rs.length - 1].to, status: c.status,
      raised: $(raised), spent: $(spent), cash: $(cents(last.end[0]) + cents(last.end[1])),
      top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: `${B}/public/search`, label: `COPP CERS candidate search: ${c.candidateName.replace(/\s+/g, ' ').trim()}, ${c.officeTitle}, ${c.electionYear} (candidate id ${c.candidateId})` },
    });
  }
  if (noReports) notes.push(`${noReports} registered state-office campaigns (2016-2026) have no C-5 report on file; they carry no figures and are not listed.`);
  if (dupPeriods.length) console.log('C-5s sharing a start date (later kept):', dupPeriods.length, dupPeriods.slice(0, 20).join('; '));
  if (xferUnmatched.length) console.log('general miscellaneous receipts with no matching primary expenditure (kept as receipts):', xferUnmatched.length);
  const linked = new Set(filers.filter(f => f.id).map(f => f.id));
  const un = roster.filter(p => !linked.has(p.id)).map(p => `${p.name} (${p.office}${p.district ? ' ' + p.district : ''})`);
  if (un.length) notes.push(`Officeholders with no linked campaign record: ${un.join('; ')}.`);
  console.log('linked officeholders', linked.size, 'of', roster.length);
  L.write(ST, { authority: 'Montana Commissioner of Political Practices (COPP)', cycle: 'election years 2016-2026', sources: [{ label: 'COPP Campaign Electronic Reporting System (CERS): candidate search, C-5 reports, contribution and expenditure downloads', url: `${B}/public/search` }], filers, checks, notes });
}
main().catch(e => { console.error(e); process.exit(1); });
