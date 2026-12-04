'use strict';
// Maryland — State Board of Elections, Campaign Finance (campaignfinance.maryland.gov). The public site is an app over
// a public JSON API (api-campaignfinance.maryland.gov/api); every call here is one the public pages make, no login.
// Period: the board's own 2023–2026 election cycle (electionCycleId 12023), through the latest report filed.
// raised/spent/cash = the board's cycle financial summary for the committee (PublicFilerDetails/GetFinancialSummaryDetails:
// total contributions cumulative, total expenditures cumulative, ending balance of the last filed report).
// top = contributions in the cycle summed by contributor name as filed (PublicGrid/GetContributionList), net of
// contributions the committee returned.
// Checks per filer (c): monetary and in-kind contribution records in the cycle = the board's stated cumulative
// monetary and in-kind contribution totals.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'MD';
const API = 'https://api-campaignfinance.maryland.gov/api/';
const SITE = 'https://campaignfinance.maryland.gov';
const CYCLE = 12023;
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MD.json');
const CACHE = path.join(L.RAW, ST, 'api');

// POST a public API call once and keep the response in RAW/MD/api/
function post(ep, body) {
  const json = JSON.stringify(body);
  const f = path.join(CACHE, ep.replace(/\//g, '_') + '-' + crypto.createHash('sha1').update(json).digest('hex').slice(0, 16) + '.json');
  if (fs.existsSync(f)) return Promise.resolve(JSON.parse(fs.readFileSync(f, 'utf8')));
  fs.mkdirSync(CACHE, { recursive: true });
  return new Promise((res, rej) => {
    const p = execFile('curl.exe', ['-s', '-f', '--max-time', '120', '-A', 'Mozilla/5.0', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'Origin: ' + SITE, '--data-binary', '@-', API + ep], { maxBuffer: 1 << 28, windowsHide: true }, (e, out) => {
      if (e) return rej(new Error(ep + ' ' + json + ' ' + e.message));
      const j = JSON.parse(out);
      if (!j.succeeded && j.error && j.error.code === 990) return res({ data: null }); // "resource not found": nothing filed
      if (!j.succeeded) return rej(new Error(ep + ' ' + json + ' ' + out.slice(0, 300)));
      fs.writeFileSync(f, out); res(j);
    });
    p.stdin.end(json);
  });
}
async function pages(ep, body) { // all pages (the API serves at most 100 rows a page)
  const out = []; for (let n = 1; ; n++) { const j = await post(ep, { ...body, pageNumber: n, pageSize: 100 }); out.push(...j.data.items); if (out.length >= j.data.totalItems || !j.data.items.length) return out; }
}
// the search index serves only the first 10,000 rows of a query: split larger ones by transaction date
const day = s => new Date(s + 'T00:00:00Z'), iso = d => d.toISOString().slice(0, 10);
async function rows(ep, body, from = '2018-01-01', to = iso(new Date())) {
  const head = await post(ep, { ...body, fromDate: from, toDate: to, pageNumber: 1, pageSize: 1 });
  if (head.data.totalItems <= 9900) return pages(ep, { ...body, fromDate: from, toDate: to });
  if (from === to) throw new Error(`${ep}: more than 9,900 rows on ${from}`);
  const mid = iso(new Date(day(from).getTime() + Math.floor((day(to) - day(from)) / 864e5 / 2) * 864e5));
  const next = iso(new Date(day(mid).getTime() + 864e5));
  return [...await rows(ep, body, from, mid), ...await rows(ep, body, next, to)];
}
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

const cents = v => Math.round(Number(v) * 100);
const $ = c => c / 100;
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ,'-]/g, ' ');
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const words = s => norm(s).replace(/[,.]/g, ' ').split(/\s+/).filter(w => w && !SUFFIX.has(w));
// committee candidate names are "LAST, FIRST MIDDLE"
function candParts(n) { const [last, rest = ''] = String(n || '').split(','); return { last: words(last).join(' '), first: words(rest)[0] || '' }; }
const NICK = [['william', 'bill', 'will', 'billy'], ['michael', 'mike'], ['james', 'jim', 'jimmy'], ['joseph', 'joe'], ['robert', 'bob', 'rob'], ['thomas', 'tom'], ['nicholas', 'nick'], ['christopher', 'chris'], ['john', 'jack', 'jon'], ['pamela', 'pam'], ['katherine', 'kathy', 'kate', 'katie', 'kathleen'], ['stephen', 'steve', 'steven'], ['matthew', 'matt'], ['joshua', 'josh'], ['jennifer', 'jen'], ['samuel', 'sam', 'sandy'], ['sandra', 'sandy'], ['gregory', 'greg'], ['alexander', 'alex'], ['benjamin', 'ben'], ['david', 'dave'], ['richard', 'rick', 'dick'], ['edward', 'ed', 'eddie'], ['daniel', 'dan'], ['anthony', 'tony'], ['catherine', 'cathi', 'cathy'], ['jacqueline', 'jackie'], ['kristin', 'kris'], ['jeffrey', 'jeff'], ['timothy', 'tim'], ['charles', 'chuck', 'charlie'], ['nicole', 'nikki'], ['elizabeth', 'liz', 'beth'], ['deborah', 'debbie', 'deb'], ['susan', 'sue'], ['patricia', 'pat'], ['ronald', 'ron'], ['donald', 'don'], ['kenneth', 'ken'], ['lawrence', 'larry']];
const nickOk = (a, b) => NICK.some(g => g.includes(a) && g.includes(b));
const OFFICE = { lower: ['House of Delegates'], upper: ['State Senator'], Governor: ['Governor', 'Governor/Lieutenant Governor'], 'Lieutenant Governor': ['Lieutenant Governor', 'Governor/Lieutenant Governor'], 'Attorney General': ['Attorney General'], Comptroller: ['Comptroller'] };
const LEG = ['House of Delegates', 'State Senator'];
function kindOf(t) { t = String(t || ''); return t === 'Self' ? 'self' : /^(Individual|Spouse)/.test(t) ? 'individual' : /party/i.test(t) ? 'party' : /committee|PAC|slate/i.test(t) ? 'committee' : 'other'; }

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // every active candidate committee in the 2023-2026 cycle seeking a state office (or with no office on file)
  const STATE = new Set([].concat(...Object.values(OFFICE)));
  const comms = (await pages('PublicGrid/GetCommitteeList', { sortBy: 'CommitteeName', sortType: 'asc', committeeType: 'CC' }))
    .filter(c => c.accountStatusCode !== 'TERMN' && String(c.electionCycleID || '').split(',').includes(String(CYCLE)) && (c.officeSought == null || STATE.has(c.officeSought)));
  const match = [], unmatched = [];
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1];
    // surname: a part of the officeholder's (possibly hyphenated) last name is a part of the committee's candidate
    // surname or is in the committee's own title ("LEWIS YOUNG" for Karen Young, "Henson (Johnson), Shaneka")
    const parts = s => words(s).flatMap(x => x.split('-')).filter(Boolean);
    const lastOk = c => { const have = new Set([...parts(candParts(c.candidateName).last), ...parts(c.committeeName)]); return last.split('-').some(x => x.length >= 2 && have.has(x)); };
    // first name: the candidate's first or middle name, or a name in the committee's own title, is the officeholder's
    // first name, a longer form of it, or a common nickname of it
    const f0 = first.replace(/-/g, '');
    const firstOk = c => {
      const [, rest = ''] = String(c.candidateName || '').split(',');
      const names = new Set([...words(rest), ...words(c.committeeName)].map(x => x.replace(/-/g, '')));
      return [...names].some(f => f === f0 || (f.length >= 3 && f0.length >= 3 && (f0.startsWith(f) || f.startsWith(f0))) || nickOk(f, f0));
    };
    const offs = OFFICE[p.office] || [];
    let hits = comms.filter(c => (offs.includes(c.officeSought) || c.officeSought == null) && lastOk(c) && firstOk(c));
    // a legislator whose committee now seeks the other chamber
    if (!hits.length && LEG.includes(offs[0])) hits = comms.filter(c => LEG.includes(c.officeSought) && lastOk(c) && firstOk(c));
    if (hits.length === 1) match.push({ p, c: hits[0] });
    else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length})`);
  }
  // one committee per officeholder, one officeholder per committee
  const seen = new Map(); for (const m of match) seen.set(m.c.filerRegistrationGuid, (seen.get(m.c.filerRegistrationGuid) || 0) + 1);
  const uniq = match.filter(m => seen.get(m.c.filerRegistrationGuid) === 1);
  for (const m of match) if (seen.get(m.c.filerRegistrationGuid) > 1) unmatched.push(`${m.p.name} (shares committee ${m.c.committeeName})`);

  const filers = [], checks = [], skipped = [];
  await pool(uniq, 6, async ({ p, c }) => {
    const g = c.filerRegistrationGuid;
    const sum = (await post('PublicFilerDetails/GetFinancialSummaryDetails', { filerRegistrationGuid: g })).data;
    if (!sum || sum.electionCycleId !== CYCLE) { skipped.push(`${p.name}: no ${CYCLE} cycle summary`); return; }
    const reps = (await pages('PublicGrid/GetFilingReportList', { sortType: 'desc', filerName: c.committeeName }))
      .filter(r => r.filerRegistrationGuid === g && r.reportingCycleId === CYCLE);
    const tx = (await rows('PublicGrid/GetContributionList', { sortBy: 'TransactionDate', sortType: 'desc', filerRegistrationGuid: g }))
      .filter(t => t.electionCycleId === CYCLE && t.filerRegistrationGuid === g);
    // returned contributions (the board's own "Return State: Yes" filter) are listed with positive amounts; they reduce the totals
    const ret = new Set((await rows('PublicGrid/GetContributionList', { sortBy: 'TransactionDate', sortType: 'desc', isReturn: true, filerRegistrationGuid: g })).map(t => t.transactionId));
    let mon = 0, ink = 0; const tot = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    for (const t of tx) {
      const a = (ret.has(t.transactionId) ? -1 : 1) * cents(t.transactionAmount);
      if (t.contributionTypeCode === 'CINKIND') ink += a; else mon += a;
      tot.set(t.contributorName, (tot.get(t.contributorName) || 0) + a);
      kinds[kindOf(t.contributorType)] += a;
    }
    checks.push({ who: p.id, what: `${CYCLE} cycle monetary contribution records (${tx.length} records) = board's cumulative monetary contributions`, ours: $(mon), official: $(cents(sum.monetaryContributionsCumulative)) });
    checks.push({ who: p.id, what: `${CYCLE} cycle in-kind contribution records = board's cumulative in-kind contributions`, ours: $(ink), official: $(cents(sum.inKindContributionsCumulative || 0)) });
    const last = reps.find(r => r.reportGuid === sum.lastFiledReportGuid);
    const from = reps.length ? reps.map(r => r.startDate).sort()[0].slice(0, 10) : null;
    filers.push({
      name: c.candidateName, office: p.office, district: p.district, party: c.partyAffiliation || p.party, committee: c.committeeName, id: p.id,
      from, to: last ? last.endDate.slice(0, 10) : null,
      raised: $(cents(sum.totalContributionsCumulative)), spent: $(cents(sum.totalExpendituresCumulative)), cash: $(cents(sum.endBalance)),
      top: [...tot].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, a]) => [n, $(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: `${SITE}/public/cf/candidateprofile?guid=${g}`, label: `Maryland SBE committee ${c.filingEntityId}` },
    });
  });
  if (unmatched.length) console.log('unmatched roster:', unmatched.length, unmatched.join('; '));
  if (skipped.length) console.log('skipped:', skipped.join('; '));
  L.write(ST, {
    authority: 'Maryland State Board of Elections, Campaign Finance', cycle: '2023–26',
    sources: [{ label: 'Maryland campaign finance public search (committees, financial summaries, contributions)', url: SITE + '/' }, { label: 'Public API used by that site', url: API }],
    filers, checks,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
