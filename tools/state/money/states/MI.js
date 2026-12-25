'use strict';
// Michigan — Department of State, Bureau of Elections, Michigan Transparency Network (MiTN) campaign finance.
// Sources (public, no login):
//  - the annual all-transaction exports (contributions, other receipts, expenditures), 2015 through 2026, from the MiTN
//    "CFR export download" page: every itemized transaction of every committee, with its statement year and sequence number
//  - the MiTN committee search: the committee list (type and status filters), the filings search (every committee with a
//    campaign statement in a statement year), each committee's filed statements (coverage period, opening and closing
//    balance) and each statement's Report Summary (the summary page as filed)
// Filers: every committee the MiTN lists with a campaign statement (or itemized transactions) in a statement year 2015–2026:
// Candidate committees (legislature, statewide offices, judges, the statewide education boards), Political, Independent,
// Independent Expenditure, Ballot Question and Caucus committees, and State, County and District Political Party committees,
// one record per committee per two-year cycle (odd year + election year, by the statement year), 2015–16 on.
// Contributors: every itemized direct and in-kind contribution, summed per contributor name + city/state as filed.
// Payees: every itemized expenditure (the exports' SUPP rows are sub-detail of another expenditure and are not re-counted).
// raised / spent:
//  - committees linked to a current officeholder, and committees with campaign statements but no itemized transactions:
//    the Report Summary of each campaign statement in the cycle, "Total Contributions and Other Receipts" + "In-Kind
//    Contributions" and "Total Expenditures"; cash = the cycle's last statement's "Ending Balance". Checks per statement:
//    beginning balance = previous ending balance, beginning + received - expended = ending, ending = the filing list's closing
//    balance, and the export's itemized records (the statement and its amendments) = the summary's itemized lines.
//    A cycle with an amended statement takes the itemized sums instead (amended summary pages are not all restatements).
//  - every other committee: the sum of its itemized receipts (contributions, in-kind, other receipts) and itemized
//    expenditures in the exports; non-candidate committees carry the closing balance of the cycle's last campaign statement
//    (filing list) as cash, and each statement's opening balance is checked against the previous statement's closing balance.
// Network work is cached in RAW/MI/search and RAW/MI/summary and paced; set MI_BUDGET_MS to stop a run after that many
// milliseconds (exit code 3) and run the same command again to continue from the cache.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'MI';
const partyName = c => ({ D: 'Democratic', R: 'Republican', I: 'Independent' })[c] || c;
const ETK = 'https://mi-boe.entellitrak.com/etk-mi-boe-prod/page.request.do?page=';
const SEARCH = ETK + 'page.miboeCommitteePublicSearch';
const EXPORT_PAGE = ETK + 'gov.mi.boe.component.cfrexport.page.cfrexportdownload';
const SCR = process.env.MI_SCRATCH || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/committees/MI');
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MI.json');
const BLOCKED = path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/blocked/MI.json');
const CACHE = path.join(L.RAW, ST, 'search');
const S1 = path.join(SCR, 'stage1');
const YEARS = [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const KINDS = ['contributions', 'receipts', 'expenditures'];
const STAGE1_V = 2;
const GAP = 250;                                   // ms between requests to the MiTN host (4 per second)
const BUDGET = +process.env.MI_BUDGET_MS || 0, T0 = Date.now();

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stop = why => { console.log('MI: ' + why + '; everything fetched so far is cached, run the same command again to continue'); process.exit(3); };
let slot = 0;
async function pace() {
  if (BUDGET && Date.now() - T0 > BUDGET) stop('time budget for this run reached');
  const now = Date.now(), at = Math.max(now, slot); slot = at + GAP; if (at > now) await sleep(at - now);
}
function blocked(url, body, code) {
  let cur = []; try { cur = JSON.parse(fs.readFileSync(BLOCKED, 'utf8')); } catch (e) { /* none yet */ }
  cur.push({ url, body, status: code }); fs.mkdirSync(path.dirname(BLOCKED), { recursive: true }); fs.writeFileSync(BLOCKED, JSON.stringify(cur, null, 1));
}

// an htmx POST of the committee search, cached in RAW/MI/search/
async function post(action, form) {
  const body = Object.entries(form).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  const f = path.join(CACHE, action + '-' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 16) + '.txt');
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(CACHE, { recursive: true });
  const url = SEARCH + '&action=' + action;
  for (let t = 0; ; t++) {
    await pace();
    let out;
    try {
      out = await new Promise((res, rej) => {
        const p = execFile('curl.exe', ['-s', '--compressed', '--max-time', '180', '-A', 'Mozilla/5.0', '-H', 'HX-Request: true', '-X', 'POST', '--data-binary', '@-', '-H', 'Content-Type: application/x-www-form-urlencoded', '-w', '\n__HTTP__%{http_code}', url], { maxBuffer: 1 << 28, windowsHide: true }, (e, o) => e ? rej(e) : res(o));
        p.stdin.end(body);
      });
    } catch (e) { if (t < 3) { await sleep(3000 * (t + 1)); continue; } throw new Error(action + ' ' + body + ' ' + e.message); }
    const m = /\n__HTTP__(\d+)\s*$/.exec(out), code = m ? +m[1] : 0, text = m ? out.slice(0, m.index) : out;
    if (code === 403 || code === 429) { blocked(url, body, code); console.error('MI: ' + code + ' from the MiTN search; recorded in ' + BLOCKED); process.exit(4); }
    if (code !== 200 || !text) { if (t < 3) { await sleep(3000 * (t + 1)); continue; } throw new Error(`${action} ${body} HTTP ${code}`); }
    if (/System Exception|not allowed/.test(text.slice(0, 5000))) throw new Error(action + ' ' + body + ' refused');
    fs.writeFileSync(f, text); return text;
  }
}
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

const strip = s => String(s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&ndash;/g, '-').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cents = s => { s = String(s).trim(); const neg = /^\(|^-/.test(s); const v = Math.round(Number(s.replace(/[()$,\s-]/g, '')) * 100); if (!/\d/.test(s) || Number.isNaN(v)) throw new Error('bad amount ' + s); return neg ? -v : v; };
const centsOrNull = s => /\d/.test(String(s || '')) ? cents(s) : null;
const $ = c => c / 100;
const iso = s => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const cycleOf = y => { const e = y % 2 ? y + 1 : y; return `${e - 1}–${String(e).slice(2)}`; };
const endOf = y => y % 2 ? y + 1 : y;
const n0 = s => String(s).replace(/^0+/, '');
const top1 = m => { let k = '', v = -Infinity; for (const [a, b] of m) if (b > v) { k = a; v = b; } return k; };
const bump = (m, k, v = 1) => { if (k) m.set(k, (m.get(k) || 0) + v); };
// the most frequent / largest-total value, kept as one string until a second value appears (same result as top1 over a Map)
class Top {
  constructor() { this.k = ''; this.v = 0; this.m = null; }
  add(k, v = 1) { if (!k) return; if (this.m) { this.m.set(k, (this.m.get(k) || 0) + v); return; } if (!this.k) { this.k = k; this.v = v; return; } if (k === this.k) { this.v += v; return; } this.m = new Map([[this.k, this.v], [k, v]]); }
  top() { return this.m ? top1(this.m) : this.k; }
}
// the result list items (dt/dd pairs) of a search or section fragment
function items(h) {
  const i = h.indexOf('<ul class="block sm:hidden">'); if (i < 0) return [];
  const j = h.indexOf('</ul>', i);
  return h.slice(i, j).split(/<li\b/).slice(1).map(li => { const o = { _html: li }; for (const m of li.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) o[strip(m[1])] = m[2]; return o; });
}
const pairs = h => { const o = {}; for (const m of h.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) { const v = strip(m[2]).replace(/^(&mdash;|—)$/, ''); o[strip(m[1])] = v; } return o; };
const pageOf = h => { const m = /(\d+) of (\d+)/.exec(h); return m ? +m[2] : 1; };
const midOfItem = r => +((/id&quot; : (\d+)/.exec(r._html) || /id: (\d+)/.exec(r._html) || [])[1] || 0);

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ');
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const words = s => norm(s).split(/\s+/).filter(w => w && !SUFFIX.has(w));
const NICK = [['william', 'bill', 'will', 'billy'], ['michael', 'mike'], ['james', 'jim', 'jimmy'], ['joseph', 'joe'], ['robert', 'bob', 'rob', 'bobby'], ['thomas', 'tom', 'tommy'], ['nicholas', 'nick'], ['christopher', 'chris'], ['john', 'jack', 'jon'], ['pamela', 'pam'], ['katherine', 'kathy', 'kate', 'katie', 'kathleen'], ['stephen', 'steve', 'steven'], ['matthew', 'matt'], ['joshua', 'josh'], ['jennifer', 'jen', 'jenny'], ['samuel', 'sam'], ['gregory', 'greg'], ['alexander', 'alex'], ['benjamin', 'ben'], ['david', 'dave'], ['richard', 'rick', 'dick', 'rich'], ['edward', 'ed', 'eddie'], ['daniel', 'dan'], ['anthony', 'tony'], ['jeffrey', 'jeff'], ['timothy', 'tim', 'timmy'], ['charles', 'chuck', 'charlie'], ['elizabeth', 'liz', 'beth', 'betsy'], ['deborah', 'debbie', 'deb'], ['susan', 'sue'], ['patricia', 'pat'], ['ronald', 'ron'], ['donald', 'don'], ['kenneth', 'ken'], ['lawrence', 'larry'], ['margaret', 'peggy', 'meg', 'maggie'], ['rebecca', 'becky'], ['nathan', 'nate'], ['randall', 'randy'], ['gerald', 'jerry'], ['frederick', 'fred'], ['raymond', 'ray'], ['andrew', 'andy', 'drew'], ['douglas', 'doug'], ['jonathan', 'jon'], ['abraham', 'abe'], ['phillip', 'phil'], ['philip', 'phil'], ['bradley', 'brad'], ['kimberly', 'kim'], ['jacob', 'jake'], ['theodore', 'ted'], ['zachary', 'zach'], ['jeremy', 'jerry'], ['vincent', 'vince'], ['emily', 'em'], ['dorothy', 'dot'], ['samantha', 'sam']];
const nickOk = (a, b) => NICK.some(g => g.includes(a) && g.includes(b));
const firstOk = (f, first) => f === first || (f.length >= 3 && first.length >= 3 && (f.startsWith(first) || first.startsWith(f))) || nickOk(f, first);
const OFFICE = { lower: 'Representative in State Legislature', upper: 'State Senator', Governor: 'Governor', 'Lieutenant Governor': 'Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State' };
const distNum = s => { const m = /(\d+)/.exec(s || ''); return m ? String(+m[1]) : ''; };
const isLeg = o => /State Senator|State Legislature/.test(o || '');

// ---- stage 1: the exports, one two-year cycle at a time ----------------------------------------------------------------
// Every committee's aggregates for the cycle are written to S1/{E}.meta.ndjson (scalars) and S1/{E}.rec.ndjson (contributor
// and payee lists, same line order); S1/{E}.seq.json holds the per-statement sums for the Report Summary checks.
function exportSig(E) { return [E - 1, E].flatMap(y => KINDS.map(k => fs.statSync(L.local(ST, `${y}_mi_cfr_${k}.zip`)).size)).join(',') + '|v' + STAGE1_V; }
async function stage1(E) {
  const tag = path.join(S1, String(E)), sig = exportSig(E);
  try { if (JSON.parse(fs.readFileSync(tag + '.info.json', 'utf8')).sig === sig) return; } catch (e) { /* not built yet */ }
  if (BUDGET && Date.now() - T0 > BUDGET) stop('time budget for this run reached before cycle ' + cycleOf(E));
  fs.mkdirSync(S1, { recursive: true });
  const cyc = cycleOf(E), A = new Map(), bySeq = new Map(), rows = {}; let supp = 0;
  const seqAcc = (k, seq) => { const key = k + '|' + seq; let s = bySeq.get(key); if (!s) bySeq.set(key, s = [0, 0, 0]); return s; };   // contrib, inkind, direct
  for (const y of [E - 1, E]) for (const kind of KINDS) {
    const name = `${y}_mi_cfr_${kind}`;
    const dir = path.join(L.RAW, ST, name);
    if (!fs.existsSync(dir)) L.unzip(L.local(ST, name + '.zip'), name);
    for (const fn of fs.readdirSync(dir).filter(f => /\.txt$/.test(f)).sort()) {
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, fn), 'latin1'), crlfDelay: Infinity });
      let head = null;
      for await (const line of rl) {
        const c = line.split('\t');
        if (!head) { head = Object.fromEntries(c.map((k, i) => [k.trim(), i])); continue; }
        const g = k => sp(c[head[k]]);
        const type = g('com_type'); rows[type] = (rows[type] || 0) + 1;
        const cid = g('cfr_com_id'), sy = +g('doc_stmnt_year') || y;
        if (cycleOf(sy) !== cyc) throw new Error(`${name}/${fn}: statement year ${sy} is outside cycle ${cyc}`);
        const k0 = n0(cid);
        let a = A.get(k0);
        if (!a) A.set(k0, a = { cid, type, names: new Map(), cand: new Map(), seats: new Map(), party: new Map(), raised: 0, spent: 0, kinds: {}, donors: new Map(), payees: new Map(), lo: null, hi: null });
        bump(a.names, g('com_legal_name'));
        if (type === 'Candidate') {
          bump(a.cand, [g('can_first_name'), g('can_last_name')].filter(Boolean).join(' '));
          if (g('can_office_sought')) bump(a.seats, g('can_office_sought') + '|' + g('can_district_sought'));
          bump(a.party, g('can_political_party'));
        }
        const amt = cents(g('amount') || '0');
        const d = iso(g(kind === 'expenditures' ? 'exp_date' : 'received_date'));
        if (d && d >= '2000' && d <= '2027') { if (!a.lo || d < a.lo) a.lo = d; if (!a.hi || d > a.hi) a.hi = d; }
        const S = seqAcc(k0, g('doc_seq_no'));
        if (kind === 'expenditures') {
          const et = g('expenditure_type');
          if (et === 'SUPP') { supp++; continue; }   // sub-detail of another expenditure line
          if (/^Direct Expenditures/.test(et)) S[2] += amt;
          if (!/^In-Kind/.test(et)) a.spent += amt;
          const who = [g('payee_f_name'), g('payee_l_name_or_org')].filter(Boolean).join(' ');
          const k = fold(who);
          let p = a.payees.get(k); if (!p) a.payees.set(k, p = { name: who, c: 0, n: 0, pur: new Top() });
          p.c += amt; p.n++; p.pur.add(g('purpose') || g('exp_desc') || et, amt);
        } else {
          const ct = g('contribtype');
          a.raised += amt; a.kinds[ct] = (a.kinds[ct] || 0) + amt;
          const inkind = kind === 'receipts' && /^In-Kind/.test(ct);
          if (kind === 'contributions') S[0] += amt;
          if (inkind) S[1] += amt;
          if (kind === 'receipts' && !inkind) continue;  // interest, refunds and other non-contribution receipts: in raised only
          const P = kind === 'contributions' ? 'contributor_' : 'payer_';
          const who = [g(P + 'f_name'), g(P + 'l_name_or_org')].filter(Boolean).join(' ');
          const place = [g(P + 'city'), g(P + 'state')].filter(Boolean).join(', ');
          const k = fold(who) + '|' + fold(place);
          let o = a.donors.get(k); if (!o) a.donors.set(k, o = { name: who, c: 0, n: 0, place, occ: new Top() });
          o.c += amt; o.n++; o.occ.add([g(P + 'occupation'), g(P + 'employer')].filter(Boolean).join(', '));
        }
      }
    }
  }
  const mw = fs.openSync(tag + '.meta.tmp', 'w'), rw = fs.openSync(tag + '.rec.tmp', 'w');
  for (const [k0, a] of A) {
    const contributors = [...a.donors.values()].sort((x, y) => y.c - x.c).map(d => [d.name, $(d.c), d.n, d.place, d.occ.top()]);
    const payees = [...a.payees.values()].sort((x, y) => y.c - x.c).map(x => [x.name, $(x.c), x.n, x.pur.top()]);
    fs.writeSync(mw, JSON.stringify({ k: k0, cid: a.cid, type: a.type, cycle: cyc, end: E, cname: top1(a.names), cand: top1(a.cand), candNames: [...a.cand.keys()], seats: [...a.seats.keys()], seat: top1(a.seats), party: top1(a.party), raised: a.raised, spent: a.spent, kinds: a.kinds, lo: a.lo, hi: a.hi }) + '\n');
    fs.writeSync(rw, JSON.stringify({ c: contributors, p: payees }) + '\n');
  }
  fs.closeSync(mw); fs.closeSync(rw);
  fs.writeFileSync(tag + '.seq.json', JSON.stringify([...bySeq]));
  fs.renameSync(tag + '.meta.tmp', tag + '.meta.ndjson'); fs.renameSync(tag + '.rec.tmp', tag + '.rec.ndjson');
  fs.writeFileSync(tag + '.info.json', JSON.stringify({ sig, rows, supp, committees: A.size }));
  console.log(`stage 1 cycle ${cyc}: ${A.size} committees, ${Object.values(rows).reduce((x, y) => x + y, 0)} rows`);
}
const readLines = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);

// ---- agency lists ------------------------------------------------------------------------------------------------------
const sform = { option: 'committee', sortColumn: 'committeeId', sortDirection: 'asc', perPage: '100' };
for (const k of ['committeeId', 'committeeType', 'committeeStatus', 'committeeName', 'committeeAcronym']) sform['form.' + k] = '';
function lookups() {
  const html = fs.readFileSync(L.get(ST, SEARCH, 'search-page.html'), 'utf8');
  const arr = key => { const m = new RegExp('"' + key + '":\\[(.*?)\\]', 's').exec(html); if (!m) throw new Error('search page has no ' + key); return [...m[1].matchAll(/\{[^}]*"value":"(\d+)","display":"([^"]*)"/g)].map(x => ({ value: x[1], display: x[2] })); };
  return { types: arr('committeeTypes'), statuses: arr('committeeStatuses'), years: arr('calendarYears'), docs: arr('committeeDocumentTypes'), swl: arr('statewideOrLocal') };
}
// the committee list: every type x status the MiTN committee search offers
async function listAgency(LK) {
  const m = new Map();
  for (const t of LK.types) for (const s of LK.statuses) {
    for (let pg = 1, pages = 1; pg <= pages; pg++) {
      const h = await post('search', { ...sform, 'form.committeeType': t.value, 'form.committeeStatus': s.value, currentPage: String(pg) });
      pages = pageOf(h);
      for (const r of items(h)) { const cid = strip(r['Committee ID'] || ''); m.set(n0(cid), { cid, mid: midOfItem(r), type: strip(r['Committee Type'] || ''), name: strip(r['Committee Name'] || ''), status: strip(r['Status'] || '') }); }
    }
  }
  return m;
}
// every committee with a campaign statement (original or amended) in each statement year
async function filedYears(LK) {
  const docs = LK.docs.filter(d => /^(Amended )?Campaign Statements$/.test(d.display));
  if (docs.length !== 2) throw new Error('campaign statement document types not found in the search lookups');
  const by = new Map();   // n0 cid -> { cid, mid, type, name, status, cycles:Set }
  const perYear = {};
  for (const y of YEARS) {
    const ids = LK.years.filter(x => +x.display === y);
    if (!ids.length) throw new Error('no statement year lookup for ' + y);
    const seen = new Set();
    for (const yid of ids) for (const d of docs) {
      for (let pg = 1, pages = 1; pg <= pages; pg++) {
        const h = await post('search', { option: 'filings', sortColumn: 'committeeId', sortDirection: 'asc', perPage: '100', currentPage: String(pg), 'form.documentType': d.value, 'form.statementYear': yid.value });
        pages = pageOf(h);
        for (const r of items(h)) {
          const cid = strip(r['Committee ID'] || ''), k = n0(cid); seen.add(k);
          let e = by.get(k); if (!e) by.set(k, e = { cid, mid: midOfItem(r), type: strip(r['Committee Type'] || ''), name: strip(r['Committee Name'] || ''), status: strip(r['Status'] || ''), cycles: new Set() });
          e.cycles.add(cycleOf(y));
        }
      }
    }
    perYear[y] = seen.size;
  }
  return { by, perYear };
}
// committees the MiTN lists as local ballot question committees
async function localBallot(LK) {
  const loc = LK.swl.find(x => /local/i.test(x.display)); if (!loc) throw new Error('no Local value in the search lookups');
  const out = new Set();
  for (let pg = 1, pages = 1; pg <= pages; pg++) {
    const h = await post('search', { option: 'ballotQuestions', sortColumn: 'createdOn', sortDirection: 'desc', perPage: '100', currentPage: String(pg), 'form.statewideOrLocal': loc.value });
    pages = pageOf(h);
    for (const r of items(h)) out.add(n0(strip(r['Committee ID'] || '')));
  }
  return out;
}
async function details(mid) { return pairs(await post('showCommitteeDetails', { section: 'committee', parameters: JSON.stringify({ id: mid }) })); }

// all of a committee's filings (every page) and, from them, its campaign statements (amended statements replace the ones they refer to)
async function filings(mid) {
  const rows = [], seen = new Set();
  for (let pg = 1, pages = 1; pg <= pages; pg++) {
    const h = await post('showCommitteeSection', { section: 'filings', parameters: JSON.stringify({ id: mid }), perPage: '100', currentPage: String(pg) });
    pages = pageOf(h);
    for (const r of items(h)) { const key = strip(r['Document Type'] || '') + '|' + strip(r['Sequence Number'] || '') + '|' + strip(r['Date Received'] || '') + '|' + strip(r['Document Name'] || ''); if (seen.has(key)) continue; seen.add(key); rows.push(r); }
  }
  return rows;
}
function campaignStatements(rows) {
  const keep = rows.filter(r => /^(Amended )?Campaign Statements$/.test(strip(r['Document Type'] || '')));
  const all = keep.map(r => {
    const per = strip(r['Coverge Period'] || r['Coverage Period'] || ''); const d = per.split(' - ').map(iso);
    return { year: +strip(r['Statement Year'] || ''), name: strip(r['Statement Year'] || '') + ' ' + strip(r['Document Name'] || ''), from: d[0] >= '1990' ? d[0] : '', to: d[1], open: centsOrNull(strip(r['Opening Balance'] || '')), close: centsOrNull(strip(r['Closing Balance'] || '')), seq: strip(r['Sequence Number'] || ''), sid: +((/data-filing-summary-report-download="(\d+)"/.exec(r._html) || [])[1] || 0), seqKey: strip(r['Sequence Number'] || ''), refers: strip(r['Refers to Seq No'] || ''), received: iso(strip(r['Date Received'] || '')) || '' };
  });
  // one statement per filing chain: every amendment of a statement refers to it (or to an earlier amendment), and the same
  // statement name and coverage period filed again is the same statement; the last one received is the period's figures
  const up = new Map(), find = x => { while (up.has(x)) x = up.get(x); return x; };
  const join = (a, b) => { const x = find(a), y = find(b); if (x !== y) up.set(x, y); };
  for (const s of all) { if (s.refers) join(s.seq, s.refers); if (s.from && s.to) join(s.seq, `${s.name}|${s.from}|${s.to}`); }
  const num = x => Number(x.replace(/\D/g, '')), later = (a, b) => a.received.localeCompare(b.received) || num(a.seq) - num(b.seq);
  const last = new Map(); for (const s of all) { const k = find(s.seq), o = last.get(k); if (!o || later(o, s) < 0) last.set(k, s); }
  const chain = new Map(); for (const s of all) { const k = find(s.seq); if (!chain.has(k)) chain.set(k, []); chain.get(k).push(s.seq); }
  for (const [k, s] of last) s.chain = chain.get(k);
  return [...last.values()].filter(s => s.to && s.year >= YEARS[0]).sort((a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from));
}

// a statement's Report Summary (summary page) as filed
async function summary(committee, id) {
  const f = path.join(L.RAW, ST, 'summary', id + '.pdf');
  if (!fs.existsSync(f)) {
    const b64 = await post('showFilingSummaryReport', { parameters: JSON.stringify({ committee, id }) });
    if (!/^JVBER/.test(b64.trim())) throw new Error('summary report ' + id + ' not a PDF');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(b64.trim(), 'base64'));
  }
  const raw = require('child_process').execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const pages = raw.split('\f'); const spg = pages.find(p => /^\s*Summary Page/m.test(p));
  if (!spg) throw new Error('no summary page in ' + id);
  const o = {};
  for (const line of spg.split('\n')) { const m = /^([A-Za-z][A-Za-z ()$.,'\/-]*?[A-Za-z)])\s+(-?\(?[\d,]*\.\d\d\)?)(?:\s+(-?\(?[\d,]*\.\d\d\)?))?\s*$/.exec(line.trim()); if (m) o[m[1]] = cents(m[2]); }
  for (const k of ['Total Contributions and Other Receipts', 'Total Expenditures', 'Ending Balance', 'Ending Balance of Last Report Filed', 'Amount Received During Reporting Period', 'Amount Expended During Reporting Period']) if (o[k] == null) throw new Error(`summary ${id}: no "${k}" line`);
  return o;
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const notes = [], log = [];
  const CYCLES = YEARS.filter(y => y % 2 === 0);
  for (const E of CYCLES) await stage1(E);
  const info = CYCLES.map(E => JSON.parse(fs.readFileSync(path.join(S1, E + '.info.json'), 'utf8')));
  const rowsByType = {}, supp = info.reduce((a, i) => a + i.supp, 0);
  for (const i of info) for (const [t, n] of Object.entries(i.rows)) rowsByType[t] = (rowsByType[t] || 0) + n;
  const bySeq = new Map(); for (const E of CYCLES) for (const [k, v] of JSON.parse(fs.readFileSync(path.join(S1, E + '.seq.json'), 'utf8'))) bySeq.set(k, v);
  const metas = CYCLES.flatMap(E => readLines(path.join(S1, E + '.meta.ndjson')).map(l => JSON.parse(l)));
  const total = Object.values(rowsByType).reduce((a, b) => a + b, 0);
  console.log(`exports: ${total} itemized rows`, JSON.stringify(rowsByType), `· ${metas.length} committee-cycles with transactions`);

  // agency universe
  const LK = lookups();
  const agency = await listAgency(LK);
  const byType = {}; for (const e of agency.values()) byType[e.type] = (byType[e.type] || 0) + 1;
  console.log('MiTN committee list:', agency.size, 'committees', JSON.stringify(byType));
  const { by: filed, perYear } = await filedYears(LK);
  console.log('committees with campaign statements by statement year:', JSON.stringify(perYear), '·', filed.size, 'distinct committees');
  const localBQ = await localBallot(LK);

  // committee-cycles: itemized transactions, or a campaign statement, in the cycle
  const have = new Map(metas.map(m => [m.k + '|' + m.cycle, m]));
  const agencyOnly = new Map();   // k -> [cycle]
  for (const [k, e] of filed) for (const cy of e.cycles) if (!have.has(k + '|' + cy)) { if (!agencyOnly.has(k)) agencyOnly.set(k, []); agencyOnly.get(k).push(cy); }
  const typeOf = new Map(); for (const m of metas) typeOf.set(m.k, m.type); for (const [k, e] of filed) if (!typeOf.has(k)) typeOf.set(k, e.type);
  const midOf = k => (agency.get(k) || filed.get(k) || {}).mid || 0;
  const nameOf = k => (agency.get(k) || filed.get(k) || {}).name || '';
  const cidOf = k => (agency.get(k) || filed.get(k) || {}).cid || k;
  let aoRecords = 0; for (const l of agencyOnly.values()) aoRecords += l.length;
  console.log(`committee-cycles with a campaign statement and no itemized transactions: ${aoRecords} (${agencyOnly.size} committees)`);

  // candidate committees with statements but no itemized transactions: the committee's own detail page (candidate, office, party)
  const aoCand = [...agencyOnly.keys()].filter(k => typeOf.get(k) === 'Candidate');
  const det = new Map();
  await pool(aoCand, 4, async k => { const mid = midOf(k); if (!mid) throw new Error('no MiTN id for committee ' + k); det.set(k, await details(mid)); });
  for (const k of aoCand) {
    const d = det.get(k), first = d['Candidate First Name'] || '', last = d['Candidate Last Name'] || '';
    const seat = d['Office Sought'] ? d['Office Sought'] + '|' + (d['Office Sought District'] || '') : '';
    for (const cy of agencyOnly.get(k)) {
      const E = endOf(+cy.slice(0, 4) + 1);
      const m = { k, cid: cidOf(k), type: 'Candidate', cycle: cy, end: E, cname: nameOf(k), cand: [first, last].filter(Boolean).join(' '), candNames: [[first, last].filter(Boolean).join(' ')].filter(Boolean), seats: seat ? [seat] : [], seat, party: d['Party'] || '', raised: null, spent: null, kinds: {}, lo: null, hi: null, ao: true };
      have.set(k + '|' + cy, m);
    }
  }
  for (const [k, cys] of agencyOnly) if (typeOf.get(k) !== 'Candidate') for (const cy of cys) have.set(k + '|' + cy, { k, cid: cidOf(k), type: typeOf.get(k), cycle: cy, end: endOf(+cy.slice(0, 4) + 1), cname: nameOf(k), cand: '', candNames: [], seats: [], seat: '', party: '', raised: null, spent: null, kinds: {}, lo: null, hi: null, ao: true });

  // roster links: candidate name and a filed office/district matching the officeholder's current seat (any cycle);
  // else, if exactly one committee of that name sought one of the roster offices, that one
  const poolOf = list => { const P = new Map(); for (const m of list) { if (m.type !== 'Candidate') continue; let c = P.get(m.k); if (!c) P.set(m.k, c = { cid: m.k, offices: new Set(), firsts: new Set(), lasts: new Set(), recent: new Set(), names: new Set() }); for (const sk of m.seats) { const [o, d] = sk.split('|'); offices_add(c, o, d, m.end); } for (const n of m.candNames) { c.names.add(n); const w = words(n); if (w.length) { c.firsts.add(w[0]); c.lasts.add(w[w.length - 1]); for (const x of w.slice(1)) c.lasts.add(x); if (w.length > 2) c.lasts.add(w[w.length - 2] + w[w.length - 1]); } } } return [...P.values()]; };   // "DE BOER" = DeBoer
  const offices_add = (c, o, d, end) => { c.offices.add(o + '|' + distNum(d)); if (end >= 2024) c.recent.add(o + '|' + (isLeg(o) ? distNum(d) : '')); };
  const cand = poolOf(metas), candAo = poolOf([...have.values()].filter(m => m.ao));
  const link = new Map(), unmatched = [], lastOnly = [];
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1];
    const off = OFFICE[p.office];
    const nameOk = c => c.lasts.has(last) && [...c.firsts].some(f => firstOk(f, first));
    const seat = c => [...c.offices].some(x => { const [o, d] = x.split('|'); return o === off && (p.office !== 'lower' && p.office !== 'upper' || d === String(+p.district)); });
    let hits = cand.filter(c => nameOk(c) && seat(c));
    // first name filed differently (e.g. "RACHELLLE", "KARROLL", "JASPER" for Jaz): same last name and the same seat in
    // the current or previous cycle, when exactly one committee fits
    if (!hits.length) { const h3 = cand.filter(c => c.lasts.has(last) && c.recent.has(off + '|' + (p.office === 'lower' || p.office === 'upper' ? String(+p.district) : ''))); if (h3.length === 1) { hits = h3; lastOnly.push(`${p.name} → committee ${h3[0].cid} (${[...h3[0].names].join(', ')})`); } }
    if (!hits.length) { const h2 = cand.filter(c => nameOk(c) && [...c.offices].some(x => Object.values(OFFICE).includes(x.split('|')[0]))); if (h2.length === 1) hits = h2; else { unmatched.push(`${p.name} (${p.office} ${p.district || ''}): ${h2.length ? h2.length + ' committees of that name for other offices' : 'no candidate committee of that name'}`); continue; } }
    for (const c of hits) { if (link.has(c.cid) && link.get(c.cid).id !== p.id) { unmatched.push(`${p.name}: committee ${c.cid} also matches ${link.get(c.cid).name}`); link.delete(c.cid); continue; } link.set(c.cid, p); }
  }
  // committees with statements but no itemized transactions that are an officeholder's committee (name and seat)
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1], off = OFFICE[p.office];
    const nameOk = c => c.lasts.has(last) && [...c.firsts].some(f => firstOk(f, first));
    const seat = c => [...c.offices].some(x => { const [o, d] = x.split('|'); return o === off && (p.office !== 'lower' && p.office !== 'upper' || d === String(+p.district)); });
    for (const c of candAo.filter(c => nameOk(c) && seat(c))) { if (link.has(c.cid) && link.get(c.cid).id !== p.id) continue; link.set(c.cid, p); }
  }
  console.log(link.size, 'committees linked to', new Set([...link.values()].map(p => p.id)).size, 'officeholders;', unmatched.length, 'officeholders not linked');
  for (const u of unmatched) console.log('  ' + u);

  // filing lists: every non-candidate committee, every committee without itemized transactions, every linked committee
  const need = new Set([...link.keys(), ...agencyOnly.keys()]);
  for (const [k, t] of typeOf) if (t !== 'Candidate') need.add(k);
  const stmts = new Map(), errors = [];
  console.log('reading filing lists of', need.size, 'committees');
  await pool([...need], 4, async k => {
    try { const mid = midOf(k); if (!mid) throw new Error('no MiTN id'); stmts.set(k, campaignStatements(await filings(mid))); }
    catch (e) { errors.push(`committee ${k}: ${e.message}`); }
  });
  for (const e of errors) console.log('  filing list not read: ' + e);
  // district party committees: the congressional district the MiTN gives
  const distOf = new Map();
  await pool([...typeOf].filter(([, t]) => t === 'District Political Party').map(([k]) => k), 4, async k => { const mid = midOf(k); if (mid) { const d = await details(mid); const n = distNum(d['Congressional District']); if (n) distOf.set(k, n); } });

  // Report Summaries: the committees of current officeholders (every statement) and the committee-cycles with no itemized transactions
  const official = new Map(), R = new Map(), stat = { n: 0, failed: [] }, partial = [];
  const label = (k, cy) => { const m = have.get(k + '|' + cy); return `${m ? m.cname : nameOf(k)} (${m ? m.cid : cidOf(k)})`; };
  const checker = (k, cy, who) => (what, ours, off) => { stat.n++; if (ours !== off) { const row = { what, ours: $(ours), official: $(off) }; const key = k + '|' + cy; if (!R.has(key)) R.set(key, []); R.get(key).push(row); stat.failed.push({ who, cycle: cy, committee: label(k, cy), ...row }); } };
  const sumKeys = [...new Set([...link.keys(), ...agencyOnly.keys()])].filter(k => stmts.has(k));
  let pdfJobs = 0;
  for (const k of sumKeys) { const ao = new Set(agencyOnly.get(k) || []); for (const s of stmts.get(k)) if (s.sid && (link.has(k) || ao.has(cycleOf(s.year)))) { const f = path.join(L.RAW, ST, 'summary', s.sid + '.pdf'); if (!fs.existsSync(f)) pdfJobs++; } }
  console.log('Report Summaries to fetch:', pdfJobs);
  await pool(sumKeys, 4, async k => {
    const p = link.get(k) || null, who = p ? p.id : `${nameOf(k)} (${cidOf(k)})`, ao = new Set(agencyOnly.get(k) || []);
    try {
      let prevEnd = null; const per = new Map(), mid = midOf(k);
      for (const s of stmts.get(k)) {
        const cy = cycleOf(s.year);
        if (!p && !ao.has(cy)) continue;
        let o = per.get(cy); if (!o) per.set(cy, o = { raised: 0, spent: 0, cash: null, from: s.from, to: s.to, ok: true, why: '' });
        if (!s.sid) { o.ok = false; o.why = 'no Report Summary listed for ' + s.name; continue; }
        let S; try { S = await summary(mid, s.sid); } catch (e) { o.ok = false; o.why = e.message; continue; }
        // the export files an amendment's added transactions under the amendment's own number: a statement's are its whole chain's
        const T = s.chain.reduce((a, q) => (bySeq.get(k + '|' + q) || [0, 0, 0]).map((v, i) => v + a[i]), [0, 0, 0]);
        // an amended statement's summary page may restate the whole period or only the change, so it gives no cycle total
        if (s.chain.length > 1 && !ao.has(cy)) { o.ok = false; o.why = 'amended statement ' + s.name; }
        const nm = `${cy} · committee ${cidOf(k)} ${s.name} (${s.seq})`;
        const chk0 = checker(k, cy, who);
        const chk = (what, ours, off) => chk0(nm + ': ' + what, ours, off);
        const begin = S['Ending Balance of Last Report Filed'], end = S['Ending Balance'];
        if (prevEnd != null) chk('beginning balance = previous statement ending balance', begin, prevEnd);
        chk('beginning + received − expended = ending balance', begin + S['Amount Received During Reporting Period'] - S['Amount Expended During Reporting Period'], end);
        if (s.close != null) chk('ending balance = filing list closing balance', end, s.close);
        chk('itemized contribution records in the export = summary itemized contributions', T[0], S['Itemized Contributions'] || 0);
        chk('in-kind contribution records in the export = summary in-kind contributions', T[1], S['In-Kind Contributions'] || 0);
        chk('direct expenditure records in the export = summary itemized expenditure', T[2], S['Itemized Expenditure'] || 0);
        prevEnd = end;
        o.raised += S['Total Contributions and Other Receipts'] + (S['In-Kind Contributions'] || 0); o.spent += S['Total Expenditures'];
        o.cash = end; if (s.from && (!o.from || s.from < o.from)) o.from = s.from; o.to = s.to;
      }
      official.set(k, per);
    } catch (e) { errors.push(`committee ${k}: ${e.message}`); }
  });
  // committees without a Report Summary path: each statement's opening balance against the previous statement's closing balance (filing list)
  for (const [k, st] of stmts) {
    if (official.has(k)) continue;
    const who = `${nameOf(k)} (${cidOf(k)})`;
    for (let i = 1; i < st.length; i++) if (st[i].open != null && st[i - 1].close != null) { const cy = cycleOf(st[i].year); checker(k, cy, who)(`${cy} · committee ${cidOf(k)} ${st[i].name} (${st[i].seq}): opening balance = previous statement closing balance`, st[i].open, st[i - 1].close); }
  }
  for (const e of errors) console.log('  statements not read: ' + e);

  // ---- output: every filer is serialized as it is built and written in gzip parts: MI.json.gz holds the checks, sources and
  // notes; MI.1.json.gz, MI.2.json.gz ... hold the filers
  const now = new Date().toISOString().slice(0, 10);
  const PART = 120e6; let cur = [], size = 0; const parts = [];
  const flush = () => { if (cur.length) { parts.push(zlib.gzipSync('{"filers":[' + cur.join(',') + ']}', { level: 9 })); cur = []; size = 0; } };
  const out = { n: 0, cand: 0, nonCand: 0, linked: 0, fromSummary: 0, contribRows: 0, payeeRows: 0, byType: {}, cycles: {}, keys: [] };
  const emit = (f, k, cy) => {
    const issues = R.get(k + '|' + cy); if (issues) f.issues = issues;
    const s = JSON.stringify(f); cur.push(s); size += s.length; if (size > PART) flush();
    out.n++; if (f.id) out.linked++; out.byType[f.type || 'Candidate'] = (out.byType[f.type || 'Candidate'] || 0) + 1; out.cycles[f.cycle] = (out.cycles[f.cycle] || 0) + 1;
    out.contribRows += (f.contributors || []).length; out.payeeRows += (f.payees || []).length; out.keys.push(k + '|' + cy);
  };
  const bounds = (end, hi, lo) => { const a = `${end - 1}-01-01`, b = end >= +now.slice(0, 4) ? (hi && hi < now ? hi : now) : `${end}-12-31`; return [lo && b < a ? lo : a, b]; };
  const src = m => ({ url: SEARCH, label: `Michigan Transparency Network: ${m.cname} (committee ID ${m.cid})` });
  const build = (m, rec) => {
    const k = m.k, cy = m.cycle, p = link.get(k) || null;
    const O = official.get(k) ? official.get(k).get(cy) : null;
    if (O && !O.ok && p) partial.push(`${p.name} ${cy}: ${O.why}`);
    const use = !!(O && O.ok); if (use) out.fromSummary++;
    const contributors = rec ? rec.c : [], payees = rec ? rec.p : [];
    const kinds = Object.fromEntries(Object.entries(m.kinds).map(([a, v]) => [a, $(v)]));
    const top = contributors.slice(0, 10).map(x => [x[0], x[1]]);
    const [b0, b1] = bounds(m.end, m.hi, m.lo);
    // the committee's campaign statements of the cycle (filing list); the last one's closing balance is the cash on hand
    // where not every statement of the cycle has a Report Summary
    const st = (stmts.get(k) || []).filter(s => cycleOf(s.year) === cy);
    const lastSt = st.length ? st[st.length - 1] : null;
    const closing = lastSt && lastSt.close != null ? $(lastSt.close) : null;
    if (m.type === 'Candidate') {
      const [off, dist] = m.seat ? m.seat.split('|') : [null, null];
      out.cand++;
      return {
        name: m.cand || m.cname, office: p ? p.office : off || null, district: p ? (p.district || null) : (dist ? (isLeg(off) ? distNum(dist) : dist) : null),
        party: p ? partyName(p.party) : m.party || null, committee: `${m.cname} (${m.cid})`, id: p ? p.id : null, cycle: cy,
        from: use ? O.from : b0, to: use ? O.to : b1,
        raised: use ? $(O.raised) : (m.ao ? null : $(m.raised)), spent: use ? $(O.spent) : (m.ao ? null : $(m.spent)), cash: use ? $(O.cash) : closing,
        top, contributors, payees, kinds, src: src(m),
      };
    }
    // every other committee type: as the MiTN names it
    out.nonCand++;
    const f = {
      name: m.cname, office: m.type, type: m.type, district: m.type === 'District Political Party' ? (distOf.get(k) || null) : null, party: null, committee: `${m.cname} (${m.cid})`, id: null,
      local: m.type === 'County Political Party' || (m.type === 'Ballot Question' && localBQ.has(k)) ? true : null, cycle: cy,
      from: use ? O.from : (st.length ? st.reduce((a, s) => s.from && s.from < a ? s.from : a, st[0].from || b0) : b0), to: use ? O.to : (st.length ? st.reduce((a, s) => s.to > a ? s.to : a, st[0].to) : b1),
      raised: use ? $(O.raised) : (m.ao ? null : $(m.raised)), spent: use ? $(O.spent) : (m.ao ? null : $(m.spent)),
      cash: use ? $(O.cash) : closing,
      top, contributors, payees, kinds, src: src(m),
    };
    if (use) f.basis = 'report summaries'; else if (!m.ao) f.basis = 'itemized records';
    return f;
  };
  for (const E of CYCLES) {
    const cyc = cycleOf(E), ms = readLines(path.join(S1, E + '.meta.ndjson')), rl = readline.createInterface({ input: fs.createReadStream(path.join(S1, E + '.rec.ndjson'), 'utf8'), crlfDelay: Infinity });
    let i = 0;
    for await (const line of rl) { if (!line) continue; const m = JSON.parse(ms[i++]); emit(build(m, JSON.parse(line)), m.k, m.cycle); }
    for (const m of have.values()) if (m.ao && m.cycle === cyc) emit(build(m, null), m.k, m.cycle);
  }
  flush();

  notes.push(`${total} itemized transaction rows in the 2015–2026 exports (${Object.entries(rowsByType).map(([t, n]) => `${t}: ${n}`).join('; ')}); ${supp} expenditure SUPP rows (sub-detail of another listed expenditure) not counted again`);
  notes.push('Every committee the Michigan Transparency Network lists with a campaign statement or itemized transactions in a statement year from 2015 on is published, one record per committee per two-year cycle: candidate committees, and Political, Independent, Independent Expenditure, Ballot Question, Caucus, State Political Party, County Political Party and District Political Party committees. For non-candidate committees the office and type are the committee type the MiTN lists.');
  notes.push('Totals for committees of current officeholders, and for committees with campaign statements but no itemized transactions, are the filed Report Summaries for each cycle in which every campaign statement has one and was filed once; for every other committee and cycle, raised and spent are the sums of the itemized transactions in the MiTN exports (contributions of $50 or less need not be itemized), and cash is the closing balance of the cycle\'s last campaign statement.');
  if (partial.length) console.log('Report Summaries not read (itemized sums used for that cycle): ' + partial.join('; '));
  if (lastOnly.length) console.log('Linked by last name and the same seat (first name filed differently): ' + lastOnly.join('; '));
  console.log(`filer records ${out.n} (candidate ${out.cand}, other ${out.nonCand}) · from summaries ${out.fromSummary} · contributor rows ${out.contribRows} · payee rows ${out.payeeRows} · linked ${out.linked} · checks ${stat.n}, failed ${stat.failed.length}`);
  console.log('by type', JSON.stringify(out.byType), 'by cycle', JSON.stringify(out.cycles));

  const dd = path.join(__dirname, '../data');
  fs.mkdirSync(dd, { recursive: true });
  for (const f of fs.readdirSync(dd)) if (/^MI(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `MI.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, 'MI.json.gz'), zlib.gzipSync(JSON.stringify({
    state: ST, authority: 'Michigan Department of State, Bureau of Elections (Michigan Transparency Network)',
    cycle: `2015–16 to ${cycleOf(+now.slice(0, 4))}`, built: now,
    sources: [{ url: EXPORT_PAGE, label: 'MiTN campaign finance exports: contributions, other receipts and expenditures, 2015–2026' }, { url: SEARCH, label: 'MiTN committee search: committee list, filings, filed campaign statements and report summaries' }],
    checks: { n: stat.n, failed: stat.failed }, notes, filers: [], dropped: [],
  }), { level: 9 }));
  fs.writeFileSync(path.join(SCR, 'MI.keys.json'), JSON.stringify(out.keys));
  console.log(`MI ${out.n} filers; ${stat.n} checks, ${stat.failed.length} failed; ${parts.length} parts`);
}
main().catch(e => { console.error(e); process.exit(1); });
