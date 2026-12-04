'use strict';
// Montana — Commissioner of Political Practices (COPP), Campaign Electronic Reporting System (CERS), public search.
// Each candidate campaign is registered for an election year; the 2026 campaign files C-5 Candidate Campaign Finance
// Reports, each stating, for the primary and general columns, the cash balance from the previous report, receipts,
// expenditures and the ending balance, and itemizing every contribution of $50 or more (smaller ones as a stated total).
// Period: the candidate's whole 2026 election campaign as COPP records it (first C-5 period start through the latest C-5
// period end). raised/spent = sums of the C-5 reports' stated receipts/expenditures (primary + general);
// cash = the latest C-5's stated ending balances (primary + general). A primary→general carry-over (filed as a primary
// expenditure and a general receipt of the same amount to the same payee in one report) is taken out of raised and spent.
// top = individual, committee and candidate-personal contributions itemized on those reports, summed by name as filed.
// Checks per filer, for every C-5 and both columns: (b) beginning + receipts − expenditures = ending, and each beginning =
// the previous report's ending (all as stated on the reports).
// CERS is a session-based web app (no bulk file); every response used is cached in RAW/MT/.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'MT';
const B = 'https://cers-ext.mt.gov/CampaignTracker';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MT.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SESSIONS = 4;

const cents = v => { const s = String(v).trim(), neg = /^\(.*\)$/.test(s); const c = Math.round(Number(s.replace(/[$,()]/g, '')) * 100); return neg ? -c : c; };
const $ = c => c / 100;
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

// a CERS browser session: cookies kept, form posts and DataTables list calls
function session() {
  const jar = new Map();
  async function req(p, body) {
    for (let a = 0; ; a++) {
      try {
        const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        const r = await fetch(B + p, { method: body == null ? 'GET' : 'POST', redirect: 'manual', headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', 'X-Requested-With': 'XMLHttpRequest', ...(cookie ? { Cookie: cookie } : {}), ...(body != null ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: body ?? undefined });
        for (const c of r.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); }
        if (r.status >= 300 && r.status < 400) return req(r.headers.get('location').replace('/CampaignTracker', ''));
        if (!r.ok) throw new Error(r.status + ' ' + p);
        return await r.text();
      } catch (e) { if (a >= 3) throw e; await new Promise(f => setTimeout(f, 2000 * (a + 1))); }
    }
  }
  const dt = (p, cols) => { let q = `sEcho=1&iColumns=${cols.length}&sColumns=&iDisplayStart=0&iDisplayLength=2000`; cols.forEach((c, i) => q += `&mDataProp_${i}=${c}&sSearch_${i}=&bRegex_${i}=false&bSearchable_${i}=true&bSortable_${i}=true`); return req(p + '?' + q + '&sSearch=&bRegex=false&iSortCol_0=1&sSortDir_0=asc&iSortingCols=1').then(JSON.parse); };
  return { req, dt };
}
const cache = (name, fn) => { const f = path.join(DIR, name); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); return fn().then(v => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); return v; }); };

const LISTS = ['candidate', 'loan', 'fundraisers', 'refunds', 'committee', 'individual'];
async function report(S, cid, rid) {
  return cache(`reports/${rid}.json`, async () => {
    const h = await S.req('/public/viewFinanceReport/retrieveReport', `reportId=${rid}&candidateId=${cid}&committeeId=&searchPage=public`);
    const t = h.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const g = re => { const m = re.exec(t); if (!m) { fs.writeFileSync(path.join(DIR, `bad-${rid}.txt`), t); throw new Error(`report ${rid}: no ${re}`); } return [m[1], m[2]]; };
    const u = /Primary Contributions &lt; \$50:&nbsp;&nbsp;(\(?\$[\d,.]+\)?)\)";\s*headerTxt \+= "&nbsp;&nbsp;&nbsp;\(General Contributions &lt; \$50:&nbsp;&nbsp;(\(?\$[\d,.]+\)?)\)"/.exec(h);
    if (!u) { fs.writeFileSync(path.join(DIR, `bad-${rid}.html`), h); throw new Error(`report ${rid}: no < $50 totals`); }
    const out = {
      rid, head: (/Office Sought: [^:]*?(?= \(\d{3}\)| Political Party)/.exec(t) || [''])[0],
      beg: g(/1\. Cash in Bank - Balance from previous report (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      rec: g(/2\. Receipts - Total Received and deposited this period \+ (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      exp: g(/3\. Expenditures - Total paid out this period - (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      end: g(/4\. Cash in Bank - Ending Balance this report (\(?-?\$[\d,.]+\)?) (\(?-?\$[\d,.]+\)?)/),
      u50: [u[1], u[2]], lists: {},
    };
    for (const ln of LISTS) out.lists[ln] = JSON.parse(await S.req('/public/viewFinanceReport/financeRepDetailList', 'listName=' + ln)).map(x => ({ col: x.amountTypeDescr, kind: x.lineItemCompositeDescr, name: x.entityName, cash: x.cashAmt, ink: x.inKindAmt, total: x.totalAmt }));
    return out;
  });
}

const NICK = { ed: 'edward', russ: 'russel', curt: 'curtis', steve: 'steven', tom: 'thomas', ken: 'kenneth', sj: 's j' };
function firstOk(rosterFirst, c) {
  const a = norm(rosterFirst).replace(/ /g, ''), f = norm(c.personDTO.firstName), paren = (/\(([^)]+)\)/.exec(c.personDTO.firstName || '') || [])[1];
  const b = f.replace(/ /g, '');
  if (a === b || f.split(' ')[0] === a || (paren && norm(paren) === norm(rosterFirst))) return true;
  if (NICK[a] && NICK[a].replace(/ /g, '') === b) return true;
  return false;
}

async function main() {
  const S0 = session();
  await S0.req('/public/search');
  const cands = await cache('candidates-2026-state-district.json', async () => {
    await S0.req('/public/searchResults/searchCandidates', 'lastName=&firstName=&middleInitial=&electionYear=2026&candidateTypeCode=SD&officeCode=&countyCode=&partyCode=');
    return (await S0.dt('/public/searchResults/listCandidateResults', ['checked', 'candidateName', 'electionYear', 'candidateStatusDescr', 'c3FiledInd', 'candidateAddress', 'candidateTypeDescr', 'officeTitle', 'resCountyDescr'])).aaData
      .map(c => ({ candidateId: c.candidateId, candidateName: c.candidateName, electionYear: c.electionYear, status: c.candidateStatusDescr, officeTitle: c.officeTitle, party: c.partyDescr, personDTO: { firstName: c.personDTO.firstName, lastName: c.personDTO.lastName } }));
  });
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const matched = [], unmatched = [];
  for (const p of roster) {
    const want = p.office === 'lower' ? 'House' : p.office === 'upper' ? 'Senate' : null;
    if (!want) { unmatched.push(`${p.name} (${p.office}: no 2026 state-district campaign; statewide offices are next elected in 2028)`); continue; }
    const words = norm(p.name).split(' '), last = words[words.length - 1];
    const hits = cands.filter(c => { const m = /^(House|Senate) District No\. 0*(\d+)$/.exec(c.officeTitle); return m && m[1] === want && m[2] === String(p.district); })
      .filter(c => norm(c.personDTO.lastName).split(' ').includes(last) && firstOk(p.name.split(' ')[0], c));
    if (!hits.length) unmatched.push(`${p.name} (${want} ${p.district}: no 2026 campaign under this name for this seat)`);
    else matched.push({ p, hits });
  }

  // reports of the matched campaigns, fetched over a few parallel sessions
  const queue = matched.flatMap(m => m.hits.map(c => ({ m, c })));
  const reps = new Map();
  await Promise.all(Array.from({ length: SESSIONS }, async () => {
    const S = session(); await S.req('/public/search');
    for (let q; (q = queue.shift());) {
      const list = await cache(`reportlists/${q.c.candidateId}.json`, async () => {
        await S.req('/public/publicReportList/retrieveCampaignReports', `candidateId=${q.c.candidateId}&searchType=&searchPage=public`);
        return (await S.dt('/public/publicReportList/listFinanceReports', ['checked', 'formTypeCode', 'formTypeDescr', 'fromDateStr', 'toDateStr', 'statusDescr'])).aaData
          .map(r => ({ reportId: r.reportId, formTypeCode: r.formTypeCode, filingTypeCode: r.filingTypeCode, reportTypeDescr: r.reportTypeDescr, from: iso(r.fromDateStr), to: iso(r.toDateStr), status: r.statusDescr }));
      });
      const c5 = list.filter(r => r.formTypeCode === 'C5').sort((a, b) => a.from.localeCompare(b.from));
      if (c5.some(r => !fs.existsSync(path.join(DIR, `reports/${r.reportId}.json`)))) await S.req('/public/publicReportList/retrieveCampaignReports', `candidateId=${q.c.candidateId}&searchType=&searchPage=public`);
      for (const r of c5) r.data = await report(S, q.c.candidateId, r.reportId);
      // primary expenditures of reports that show a general-column miscellaneous receipt (where a primary→general
      // carry-over appears), to find those internal transfers
      for (const r of c5.filter(r => r.data.lists.refunds.some(x => x.col === 'General'))) {
        r.exp = await cache(`reports/${r.reportId}-expend.json`, async () => {
          await S.req('/public/publicReportList/retrieveCampaignReports', `candidateId=${q.c.candidateId}&searchType=&searchPage=public`);
          await S.req('/public/viewFinanceReport/retrieveReport', `reportId=${r.reportId}&candidateId=${q.c.candidateId}&committeeId=&searchPage=public`);
          return JSON.parse(await S.req('/public/viewFinanceReport/financeRepDetailList', 'listName=expendOther')).map(x => ({ col: x.amountTypeDescr, name: x.entityName, purpose: x.purposeDescr, cash: x.cashAmt }));
        });
      }
      reps.set(q.c.candidateId, c5);
    }
  }));

  const filers = [], checks = [], noReports = [], info = { n: 0, off: 0 }, xfer = { n: 0, unmatched: [] };
  const KIND = { 'Individual Contributions': 'individual', 'Independent Committee Contributions': 'committee', 'Political Party Committee Contributions': 'party', 'Candidates Personal Contributions': 'self' };
  for (const { p, hits } of matched) {
    const withReps = hits.filter(c => reps.get(c.candidateId).length);
    if (withReps.length !== 1) { (withReps.length ? unmatched : noReports).push(`${p.name} (${withReps.length ? withReps.length + ' 2026 campaigns with reports' : 'no C-5 reports filed for ' + hits.map(c => c.candidateName.replace(/\s+/g, ' ') + ' [' + c.status + ']').join(', ')})`); continue; }
    const c = withReps[0], rs = reps.get(c.candidateId);
    let raised = 0, spent = 0;
    const tot = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    rs.forEach((r, i) => {
      const d = r.data;
      [0, 1].forEach(k => {
        const col = k ? 'General' : 'Primary';
        raised += cents(d.rec[k]); spent += cents(d.exp[k]);
        checks.push({ who: p.id, what: `C-5 ${r.reportId} (${r.from}..${r.to}) ${col}: beginning + receipts − expenditures = ending`, ours: $(cents(d.beg[k]) + cents(d.rec[k]) - cents(d.exp[k])), official: $(cents(d.end[k])) });
        if (i) checks.push({ who: p.id, what: `C-5 ${r.reportId} ${col} beginning = C-5 ${rs[i - 1].reportId} ending`, ours: $(cents(d.beg[k])), official: $(cents(rs[i - 1].data.end[k])) });
        // Not a release check: the report page's "< $50 contributions" figure is computed by CERS and does not always
        // equal the unitemized remainder (e.g. C-5 75078 shows $105.00 under $50 with $0.00 receipts), so itemized
        // lines + that figure match the stated receipts on most reports but not all. Counted for the log only.
        const itm = LISTS.reduce((s, ln) => s + d.lists[ln].filter(x => x.col === col).reduce((a, x) => a + cents(x.cash), 0), 0);
        info.n++; if (itm + cents(d.u50[k]) !== cents(d.rec[k])) info.off++;
      });
      // a primary→general carry-over is filed as a primary expenditure and a general miscellaneous receipt of the same
      // amount to the same payee (the campaign's bank); it is the campaign moving its own money, so it is taken out of
      // both raised and spent
      const outs = (r.exp || []).filter(x => x.col === 'Primary');
      for (const x of d.lists.refunds.filter(x => x.col === 'General')) {
        const j = outs.findIndex(o => cents(o.cash) === cents(x.cash) && norm(o.name) === norm(x.name));
        if (j < 0) { xfer.unmatched.push(`${r.reportId} ${x.name} ${x.cash}`); continue; }
        xfer.n++; raised -= cents(x.cash); spent -= cents(x.cash); outs.splice(j, 1);
      }
      for (const ln of ['individual', 'committee', 'candidate']) for (const x of d.lists[ln]) {
        const a = cents(x.total); const n = String(x.name || '').replace(/\s+/g, ' ').trim();
        kinds[KIND[x.kind] || 'other'] += a;
        if (n) tot.set(n, (tot.get(n) || 0) + a);
      }
    });
    const last = rs[rs.length - 1].data;
    filers.push({
      name: `${c.personDTO.firstName} ${c.personDTO.lastName}`.replace(/\s+/g, ' ').trim(), office: p.office, district: p.district, party: c.party || p.party, committee: null, id: p.id,
      from: rs[0].from, to: rs[rs.length - 1].to,
      raised: $(raised), spent: $(spent), cash: $(cents(last.end[0]) + cents(last.end[1])),
      top: [...tot].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, a]) => [n, $(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: `${B}/public/search`, label: `COPP CERS candidate search: ${c.candidateName.replace(/\s+/g, ' ').trim()}, ${c.officeTitle}, 2026 (candidate id ${c.candidateId})` },
    });
  }
  if (unmatched.length) console.log('not matched:', unmatched.length, unmatched.join('; '));
  if (noReports.length) console.log('no C-5 reports:', noReports.length, noReports.join('; '));
  console.log(`primary→general transfers netted out: ${xfer.n}; general miscellaneous receipts with no matching primary expenditure (kept as receipts): ${xfer.unmatched.length}`, xfer.unmatched.join('; '));
  console.log(`info: itemized lines + CERS "< $50" figure = stated receipts on ${info.n - info.off} of ${info.n} report columns`);
  L.write(ST, { authority: 'Montana Commissioner of Political Practices (COPP)', cycle: '2026 election (2025–26)', sources: [{ label: 'COPP Campaign Electronic Reporting System (CERS) — candidate search and C-5 reports', url: `${B}/public/search` }], filers, checks });
}
main().catch(e => { console.error(e); process.exit(1); });
