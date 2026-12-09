'use strict';
// Maryland: State Board of Elections, Campaign Finance (campaignfinance.maryland.gov), the board's public site over its public
// JSON API (api-campaignfinance.maryland.gov/api); every call here is one the public pages make, no login.
// Filers: EVERY committee on the board's committee list (candidate committees for state and local offices, slates, PACs,
// party central committees, ballot issue, independent expenditure, political party, legislative caucus, other committees),
// one record per committee per election cycle in which it has filed records or an account. Cycles are the board's own
// (electionCycleId on every record: 12019 = 2019-2022, 12023 = 2023-2026, plus the legacy ids on older records).
// Contributions and expenditures: every record the board's grids serve (md-fetch.js reads them all into RAW/MD/c and RAW/MD/e),
// grouped by the record's own electionCycleId. Contributors are summed per contributor (monetary, net of contributions the
// committee returned); in-kind contributions are a separate list; payees are summed per payee.
// raised/spent/cash = the board's cycle financial summary for the committee (PublicFilerDetails/GetFinancialSummaryDetails),
// which the board serves for the current cycle only; for an ended cycle raised/spent are the sums of that cycle's itemized records.
// Checks per filer (current cycle): monetary and in-kind contribution records and monetary and in-kind expenditure records =
// the board's stated cumulative totals. A failing check is published on the filer as a discrepancy.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'MD';
const API = 'https://api-campaignfinance.maryland.gov/api/';
const SITE = 'https://campaignfinance.maryland.gov';
const CUR = 12023;
// 22023 is the board's report cycle "2023" (reportingCycle on those reports); 10000 is the id on reports tied to no election cycle
const CYCLE = { 12023: '2023–26', 12019: '2019–22', 12011: '2011–14', 12015: '2015–18', 22023: '2023', 10000: 'No election cycle' };
// a committee with no records and no cycle on file is placed in the cycle of its registration year
const regCycle = y => !y ? null : y >= 2023 ? '2023–26' : y >= 2019 ? '2019–22' : y >= 2015 ? '2015–18' : y >= 2011 ? '2011–14' : 'Registered ' + y;
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MD.json');
const CACHE = path.join(L.RAW, ST, 'api');

// POST a public API call once and keep the response in RAW/MD/api/
function post(ep, body) {
  const json = JSON.stringify(body);
  const f = path.join(CACHE, ep.replace(/\//g, '_') + '-' + crypto.createHash('sha1').update(json).digest('hex').slice(0, 16) + '.json');
  if (fs.existsSync(f)) return Promise.resolve(JSON.parse(fs.readFileSync(f, 'utf8')));
  fs.mkdirSync(CACHE, { recursive: true });
  const go = n => new Promise((res, rej) => {
    const p = execFile('curl.exe', ['-s', '--max-time', '120', '-A', 'Mozilla/5.0', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'Origin: ' + SITE, '--data-binary', '@-', API + ep], { maxBuffer: 1 << 28, windowsHide: true }, (e, out) => {
      let j; try { j = JSON.parse(out); } catch { j = null; }
      if (j && !j.succeeded && j.error && j.error.code === 990) return res({ data: null }); // "resource not found": nothing filed
      if (!e && j && j.succeeded) { fs.writeFileSync(f, out); return res(j); }
      if (n >= 5) return rej(new Error(ep + ' ' + json + ' ' + (e ? e.message : String(out).slice(0, 300))));
      setTimeout(() => go(n + 1).then(res, rej), 1000 * n);
    });
    p.stdin.end(json);
  });
  return go(1);
}
async function pages(ep, body) { // all pages (the API serves at most 100 rows a page)
  const out = []; for (let n = 1; ; n++) { const j = await post(ep, { ...body, pageNumber: n, pageSize: 100 }); if (!j.data) return out; out.push(...j.data.items); if (out.length >= j.data.totalItems || !j.data.items.length) return out; }
}
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }
function ndjson(dir, fn) { // every row of every page file in RAW/MD/{dir}
  const d = path.join(L.RAW, ST, dir);
  for (const f of fs.readdirSync(d).filter(f => f.endsWith('.ndjson')).sort()) for (const l of fs.readFileSync(path.join(d, f), 'utf8').split('\n')) if (l) fn(JSON.parse(l));
}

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
const KIND = { CC: 'Candidate committee', PAC: 'Political action committee', SLATE: 'Slate', PCC: 'Party central committee', PFC: 'Political fundraising committee', NFC: 'Non-federal committee', BIC: 'Ballot issue committee', IEC: 'Independent expenditure committee', SPAC: 'Super PAC', PO: 'Political organization', LCC: 'Legislative caucus committee', IC: 'Issue committee', ECC: 'Electioneering communication committee' };
// contributor type as the board codes it
const KINDOF = { TIND: 'individual', TSPDC: 'individual', TSELF: 'self', TPAC: 'committee', TFED: 'committee', TCC: 'committee', TUNFC: 'committee', TRNFC: 'committee', TPOC: 'committee', TSLATE: 'committee', TPCC: 'party', TLCC: 'party' };

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const comms = await pages('PublicGrid/GetCommitteeList', { sortBy: 'CommitteeName', sortType: 'asc' });
  const byGuid = new Map(comms.map(c => [c.filerRegistrationGuid, c]));
  const cyclesOf = c => String(c.electionCycleID || '').split(',').filter(Boolean).map(Number);

  // ---- officeholder links: a committee whose candidate is the officeholder (surname, first name or nickname, state office)
  const STATE = new Set([].concat(...Object.values(OFFICE)));
  const cands = comms.filter(c => c.committeeTypeCode === 'CC' && (c.officeSought == null || STATE.has(c.officeSought)));
  const link = new Map(); // guid -> roster person
  const unmatched = [];
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1];
    const parts = s => words(s).flatMap(x => x.split('-')).filter(Boolean);
    const lastOk = c => { const have = new Set([...parts(candParts(c.candidateName).last), ...parts(c.committeeName)]); return last.split('-').some(x => x.length >= 2 && have.has(x)); };
    const f0 = first.replace(/-/g, '');
    const firstOk = c => {
      const [, rest = ''] = String(c.candidateName || '').split(',');
      const names = new Set([...words(rest), ...words(c.committeeName)].map(x => x.replace(/-/g, '')));
      return [...names].some(f => f === f0 || (f.length >= 3 && f0.length >= 3 && (f0.startsWith(f) || f.startsWith(f0))) || nickOk(f, f0));
    };
    const offs = OFFICE[p.office] || [];
    let hits = cands.filter(c => (offs.includes(c.officeSought) || c.officeSought == null) && lastOk(c) && firstOk(c));
    if (!hits.length && LEG.includes(offs[0])) hits = cands.filter(c => LEG.includes(c.officeSought) && lastOk(c) && firstOk(c));
    // one person: every committee carrying the same candidate name; several names: the one that is current
    const groups = new Map(); for (const c of hits) { const k = norm(c.candidateName).replace(/\s+/g, ' ').trim(); (groups.get(k) || groups.set(k, []).get(k)).push(c); }
    let pick = null;
    if (groups.size === 1) pick = [...groups.values()][0];
    else if (groups.size > 1) { const cur = [...groups.values()].filter(g => g.some(c => cyclesOf(c).includes(CUR))); if (cur.length === 1) pick = cur[0]; }
    if (pick) for (const c of pick) { if (link.has(c.filerRegistrationGuid)) unmatched.push(`${p.name}: committee also claimed by ${link.get(c.filerRegistrationGuid).name}`); else link.set(c.filerRegistrationGuid, p); }
    else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length})`);
  }
  console.log('roster', roster.length, 'linked committees', link.size, 'unmatched roster:', unmatched.length, unmatched.slice(0, 40).join('; '));

  // ---- the board's current-cycle financial summaries and every committee's filed reports (periods)
  const sums = new Map();
  await pool(comms.filter(c => cyclesOf(c).includes(CUR)), 8, async c => { const s = (await post('PublicFilerDetails/GetFinancialSummaryDetails', { filerRegistrationGuid: c.filerRegistrationGuid })).data; if (s && s.electionCycleId === CUR) sums.set(c.filerRegistrationGuid, s); });
  const reps = new Map(); // guid -> cycle -> { from, to }
  await pool(comms, 8, async c => {
    const g = c.filerRegistrationGuid;
    for (const r of await pages('PublicGrid/GetFilingReportList', { sortType: 'desc', filerRegistrationGuid: g })) {
      if (r.filerRegistrationGuid !== g) continue;
      const m = reps.get(g) || reps.set(g, new Map()).get(g), o = m.get(r.reportingCycleId) || m.set(r.reportingCycleId, { from: null, to: null }).get(r.reportingCycleId);
      const a = String(r.startDate).slice(0, 10), b = String(r.endDate).slice(0, 10);
      if (!o.from || a < o.from) o.from = a; if (!o.to || b > o.to) o.to = b;
    }
  });

  // ---- every contribution and expenditure record, grouped per committee and cycle
  const recs = new Map();
  const get = (g, cy) => { const k = g + '|' + cy; let o = recs.get(k); if (!o) recs.set(k, o = { g, cy, mon: 0, ink: 0, nMon: 0, nInk: 0, con: new Map(), ik: new Map(), pay: new Map(), exM: 0, exI: 0, exIE: 0, exC: 0, kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 }, lo: null, hi: null }); return o; };
  const upd = (o, d) => { if (d && d > '1990') { if (!o.lo || d < o.lo) o.lo = d; if (!o.hi || d > o.hi) o.hi = d; } };
  // pass 1: the latest version of each transaction
  const ver = new Map();
  ndjson('c', r => { if (!(ver.get(r[0]) >= r[1])) ver.set(r[0], r[1]); });
  let nC = 0, dup = 0;
  ndjson('c', r => {
    const [id, v, g, cy, date, amt, ret, type, name, ctype, city, state, cid] = r;
    if (ver.get(id) !== v) { dup++; return; } ver.delete(id); nC++;
    const o = get(g, cy), a = (ret ? -1 : 1) * cents(amt); upd(o, date);
    const ink = type === 'CINKIND', map = ink ? o.ik : o.con;
    if (ink) { o.ink += a; o.nInk++; } else { o.mon += a; o.nMon++; }
    const key = cid != null ? 'i' + cid : 'n' + norm(name);
    const e = map.get(key); const place = [city && String(city).trim(), state].filter(Boolean).join(', ');
    if (e) { e.a += a; e.n++; } else map.set(key, { name: String(name || '').trim(), a, n: 1, place, emp: '' });
    if (!ink) o.kinds[KINDOF[ctype] || 'other'] += a;
  });
  ver.clear();
  const verE = new Map(); ndjson('e', r => { if (!(verE.get(r[0]) >= r[1])) verE.set(r[0], r[1]); });
  let nE = 0;
  ndjson('e', r => {
    const [id, v, g, cy, date, amt, , type, payee, , , , purpose] = r;
    if (verE.get(id) !== v) return; verE.delete(id); nE++;
    const o = get(g, cy), a = cents(amt); upd(o, date);
    // the board's summary counts monetary (EMONT) and reimbursed (REIMB) expenditures as monetary, EINKIND as in-kind and independent expenditures (TIEXP) on their own line
    if (type === 'EINKIND') o.exI += a; else if (type === 'TIEXP') o.exIE += a; else if (type === 'TECOM') o.exC += a; else o.exM += a;
    const key = 'n' + norm(payee), e = o.pay.get(key);
    if (e) { e.a += a; e.n++; if (a > e.big) { e.big = a; e.why = purpose || e.why; } } else o.pay.set(key, { name: String(payee || '').trim(), a, n: 1, why: purpose || '', big: a });
  });
  verE.clear();
  console.log('contribution records', nC, '(superseded versions skipped', dup + ')', 'expenditure records', nE, 'committee-cycles with records', recs.size);

  // ---- one filer record per committee per cycle
  const filers = [], checks = [], seen = new Set();
  const cycleIds = new Map(); // guid -> Set(cycle ids)
  const add = (g, cy) => (cycleIds.get(g) || cycleIds.set(g, new Set()).get(g)).add(cy);
  for (const o of recs.values()) add(o.g, o.cy);
  for (const c of comms) { for (const cy of cyclesOf(c)) add(c.filerRegistrationGuid, cy); if (sums.has(c.filerRegistrationGuid)) add(c.filerRegistrationGuid, CUR); const m = reps.get(c.filerRegistrationGuid); if (m) for (const cy of m.keys()) add(c.filerRegistrationGuid, cy); }
  let n = 0;
  for (const c of comms) {
    const g = c.filerRegistrationGuid, p = link.get(g), isCand = c.committeeTypeCode === 'CC';
    const cys = [...(cycleIds.get(g) || [])].sort((a, b) => b - a);
    if (!cys.length) cys.push(null);
    for (const cy of cys) {
      const o = recs.get(g + '|' + cy) || { mon: 0, ink: 0, con: new Map(), ik: new Map(), pay: new Map(), exM: 0, exI: 0, exIE: 0, exC: 0, kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 }, lo: null, hi: null, nMon: 0, nInk: 0 };
      const s = cy === CUR ? sums.get(g) : null, rp = reps.get(g) && reps.get(g).get(cy);
      const rows = m => [...m.values()].sort((a, b) => b.a - a.a);
      const contributors = rows(o.con).map(e => [e.name, $(e.a), e.n, e.place, e.emp]);
      const inkind = rows(o.ik).map(e => [e.name, $(e.a), e.n, e.place, e.emp]);
      const payees = rows(o.pay).map(e => [e.name, $(e.a), e.n, e.why]);
      const rec = ++n;
      const spentRec = o.exM + o.exI + o.exIE + o.exC;
      filers.push({
        rec,
        name: p ? p.name : (isCand ? String(c.candidateName || c.committeeName).trim() : c.committeeName),
        office: p ? p.office : (isCand ? c.officeSought || null : null),
        district: p ? p.district : null,
        party: p ? (c.partyAffiliation || p.party) : (c.partyAffiliation || null),
        committee: c.committeeName, id: p ? p.id : null,
        type: KIND[c.committeeTypeCode] || c.committeeType || null,
        local: isCand && c.jurisdiction && c.jurisdiction !== 'Maryland State' ? true : null,
        cycle: cy == null ? regCycle(c.registrationYear) : (CYCLE[cy] || 'Cycle ' + cy),
        from: (rp && rp.from) || o.lo, to: (rp && rp.to) || o.hi,
        raised: s ? $(cents(s.totalContributionsCumulative)) : (contributors.length || inkind.length ? $(o.mon + o.ink) : null),
        spent: s ? $(cents(s.totalExpendituresCumulative)) : (payees.length ? $(spentRec) : null),
        cash: s ? $(cents(s.endBalance)) : null,
        basis: s ? undefined : (contributors.length || inkind.length || payees.length ? "sum of the cycle's itemized records" : undefined),
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]),
        kinds: Object.fromEntries(Object.entries(o.kinds).map(([k, v]) => [k, $(v)])),
        contributors: contributors.length ? contributors : null,
        inkind: inkind.length ? inkind : null,
        payees: payees.length ? payees : null,
        src: { url: `${SITE}/public/cf/candidateprofile?guid=${g}`, label: `Maryland SBE committee ${c.filingEntityId}` },
      });
      if (s) {
        const lab = `${CYCLE[cy]} cycle`;
        checks.push({ rec, what: `${lab} monetary contribution records (${o.nMon}) = board's cumulative monetary contributions`, ours: $(o.mon), official: $(cents(s.monetaryContributionsCumulative)) });
        checks.push({ rec, what: `${lab} in-kind contribution records (${o.nInk}) = board's cumulative in-kind contributions`, ours: $(o.ink), official: $(cents(s.inKindContributionsCumulative || 0)) });
        checks.push({ rec, what: `${lab} monetary expenditure records = board's cumulative monetary expenditures`, ours: $(o.exM), official: $(cents(s.monetaryExpendituresCumulative || 0)) });
        checks.push({ rec, what: `${lab} in-kind expenditure records = board's cumulative in-kind expenditures`, ours: $(o.exI), official: $(cents(s.inKindExpendituresCumulative || 0)) });
      }
    }
  }
  L.write(ST, {
    authority: 'Maryland State Board of Elections, Campaign Finance', cycle: '2023–26',
    sources: [{ label: 'Maryland campaign finance public search (committees, financial summaries, contributions, expenditures)', url: SITE + '/' }, { label: 'Public API used by that site', url: API }],
    filers, checks,
  });
}
main().catch(e => { console.error(e); process.exit(1); });

