'use strict';
// Maine — Commission on Governmental Ethics and Election Practices, Maine Campaign Finance Disclosure
// (mainecampaignfinancedisclosure.com, public pages, no login). Period: each candidate's 2026 election candidacy,
// from the first campaign finance report's period start through the end of the latest report filed.
// raised/spent = the Commission's "Total Money Received" / "Total Disbursements" for the 2026 candidacy (All Registered
// Candidates, election year 2026); cash = the filer's "Current Cash Balance".
// top = itemized monetary contributions (Schedule A) and in-kind contributions (Schedule B) of the latest version of
// every campaign finance report, summed by contributor name as filed, net of returned contributions.
// Checks per filer:
//  (a) per report, itemized Schedule A rows of each receipt type = the report's own subtotal line for that type
//  (b) reports chain (each beginning balance = the previous ending balance) and each report's beginning balance +
//      Schedule A total - Schedule C total = its ending balance
//  (c) sum of the reports' receipts = the Commission's Total Money Received, sum of expenditures = Total
//      Disbursements, last ending balance = the filer's Current Cash Balance
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'ME';
const SITE = 'https://www.mainecampaignfinancedisclosure.com';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ME.json');
const CACHE = path.join(L.RAW, ST, 'pages');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

// fetch a public page once and keep it in RAW/ME/pages/
let gate = Promise.resolve();
const GAP = Number(process.env.GAP || 1500);
async function page(url) {
  const f = path.join(CACHE, crypto.createHash('sha1').update(url).digest('hex').slice(0, 20) + '.html');
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(CACHE, { recursive: true });
  for (let n = 0; ; n++) {
    // the site rate-limits (HTTP 429): one request at a time, spaced out, long pause after a refusal
    const turn = gate; let free; gate = new Promise(r => { free = r; }); await turn;
    setTimeout(free, GAP);
    try {
      const out = await new Promise((res, rej) => execFile('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '120', '-A', UA, url], { maxBuffer: 1 << 28, windowsHide: true }, (e, o) => e ? rej(e) : res(o)));
      if (!/Maine Ethics Commission/.test(out)) throw new Error('unexpected page');
      fs.writeFileSync(f, out); return out;
    } catch (e) { if (n >= 5) throw new Error(url + ' ' + e.message); await new Promise(r => setTimeout(r, 60000 * (n + 1))); }
  }
}
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

const strip = s => String(s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cents = s => { if (s == null) throw new Error('missing amount'); s = strip(s); const neg = /^\(|^-/.test(s); const v = Math.round(Number(s.replace(/[()$,\s-]/g, '')) * 100); if (!/\d/.test(s) || Number.isNaN(v)) throw new Error('bad amount ' + s); return neg ? -v : v; };
const $ = c => c / 100;
// table rows of a fragment: [{label: text}]
function rowsOf(html) {
  return [...html.matchAll(/<tr class="TableRow"[\s\S]*?<\/tr>/g)].map(m => {
    const r = {}; for (const c of m[0].matchAll(/<td[^>]*data-label="([^"]+)"[^>]*>([\s\S]*?)<\/td>/g)) r[c[1]] = c[2]; r._html = m[0]; return r;
  });
}
// description-list pairs of a fragment: {term: value}
function dl(html) { const o = {}; for (const m of html.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) o[strip(m[1])] = strip(m[2]); return o; }
// the part of a page under an <h2> heading, up to the next <h2>
function section(html, title) {
  const hs = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)];
  const i = hs.findIndex(h => strip(h[1]) === title); if (i < 0) return null;
  return html.slice(hs[i].index, i + 1 < hs.length ? hs[i + 1].index : html.length);
}
// subtotal rows at the foot of a schedule table: "Label | $amount"
function subtotals(html) { const o = {}; for (const m of html.matchAll(/<tr class="TableSummaryRow">([\s\S]*?)<\/tr>/g)) { const l = /TableSummaryRow-label[^>]*>([\s\S]*?)<\/th>/.exec(m[1]), v = /TableSummaryRow-value[^>]*>([\s\S]*?)<\/td>/.exec(m[1]); if (l && v) o[strip(l[1])] = cents(v[1]); } return o; }

const NOTE = s => console.log('  ' + s);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ');
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const words = s => norm(s).replace(/^\s*dr\.?\s+/, '').split(/\s+/).filter(w => w && !SUFFIX.has(w));
const NICK = [['william', 'bill', 'will', 'billy'], ['michael', 'mike'], ['james', 'jim', 'jimmy'], ['joseph', 'joe'], ['robert', 'bob', 'rob', 'bobby'], ['thomas', 'tom'], ['nicholas', 'nick'], ['christopher', 'chris'], ['john', 'jack', 'jon'], ['pamela', 'pam'], ['katherine', 'kathy', 'kate', 'katie', 'kathleen'], ['stephen', 'steve', 'steven'], ['matthew', 'matt'], ['joshua', 'josh'], ['jennifer', 'jen', 'jenny'], ['samuel', 'sam'], ['gregory', 'greg'], ['alexander', 'alex'], ['benjamin', 'ben'], ['david', 'dave'], ['richard', 'rick', 'dick', 'rich'], ['edward', 'ed', 'eddie'], ['daniel', 'dan'], ['anthony', 'tony'], ['jeffrey', 'jeff'], ['timothy', 'tim'], ['charles', 'chuck', 'charlie'], ['elizabeth', 'liz', 'beth', 'betsy'], ['deborah', 'debbie', 'deb'], ['susan', 'sue'], ['patricia', 'pat', 'trish'], ['ronald', 'ron'], ['donald', 'don'], ['kenneth', 'ken'], ['lawrence', 'larry'], ['margaret', 'peggy', 'meg', 'maggie'], ['rebecca', 'becky'], ['victoria', 'vicki', 'tori'], ['nathan', 'nate'], ['randall', 'randy'], ['gerald', 'gerry', 'jerry'], ['frederick', 'fred'], ['raymond', 'ray'], ['walter', 'walt'], ['abigail', 'abby'], ['zachary', 'zach', 'zack'], ['andrew', 'andy', 'drew'], ['douglas', 'doug'], ['jessica', 'jess'], ['cynthia', 'cindy'], ['allison', 'ali'], ['theodore', 'ted'], ['amanda', 'mandy'], ['eleanor', 'ellie'], ['sophia', 'sophie'], ['kimberly', 'kim'], ['suzanne', 'sue']];
const nickOk = (a, b) => NICK.some(g => g.includes(a) && g.includes(b));
const OFFICE = { lower: 'Representative', upper: 'Senator', Governor: 'Governor' };

// a candidate's filings: the latest version of each campaign finance report
async function filings(url) {
  const out = [];
  for (let n = 1; ; n++) {
    const h = await page(url + '?limit=50&page=' + n);
    const sec = section(h, 'Filings') || '';
    const rs = rowsOf(sec);
    for (const r of rs) {
      const a = /href="([^"]*\/filings\/d_[^"?]+)/.exec(r._html);
      const vals = Object.entries(r).filter(([k]) => k !== '_html').map(([k, v]) => [k, strip(v)]);
      out.push({ name: strip(r['Filing Name'] || ''), filed: strip(r['Date Filed'] || ''), version: Number(strip(r['Version'] || '0')), url: a && a[1], vals });
    }
    const m = /Displaying items \d+\s*-\s*(\d+) of (\d+)/.exec(strip(sec));
    if (!m || +m[1] >= +m[2] || !rs.length) break;
  }
  return out;
}
async function filing(url) {
  const h = await page(url);
  const info = dl(section(h, 'Filing Information') || '');
  const sum = dl(section(h, 'Filing Summary') || '');
  const A = section(h, 'Schedule A - Monetary Receipts') || '', B = section(h, 'Schedule B - In-Kind Contributions') || '', C = section(h, 'Schedule C - Expenditures') || '';
  const rec = html => rowsOf(html).filter(r => r['Amount']).map(r => ({ date: strip(r['Date']), type: strip(r['Transaction Type']), who: strip(r['Source or Contributor'] || r['Payee'] || ''), amount: cents(r['Amount']) }));
  return { url, info, sum, A: rec(A), Asub: subtotals(A), B: rec(B), Bsub: subtotals(B), C: rec(C), Csub: subtotals(C), h };
}
const mdy = s => { const m = /(\w+) (\d+), (\d{4})/.exec(s); if (!m) return null; const d = new Date(m[0] + ' UTC'); return d.toISOString().slice(0, 10); };

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // every 2026 candidacy (the Commission's All Registered Candidates list, election year 2026)
  const cands = [];
  for (let n = 1; ; n++) {
    const h = await page(`${SITE}/public/candidates?q%5Belection_year_eq%5D=2026&limit=50&page=${n}`);
    const rs = rowsOf(h); if (!rs.length) break;
    for (const r of rs) {
      const a = /href="([^"]*\/public\/filers\/f_[^"?#]+)/.exec(r['Candidate Name']);
      cands.push({ name: strip(r['Candidate Name']), office: strip(r['Office']), district: strip(r['District']), party: strip(r['Party']), status: strip(r['Candidate Status']), financing: strip(r['Financing Type']), received: cents(r['Total Money Received']), disbursed: cents(r['Total Disbursements']), url: a && a[1] });
    }
    const m = /Returned (\d+) records/.exec(strip(h)); if (m && cands.length >= +m[1]) break;
  }
  console.log(cands.length, '2026 candidacies');

  const match = [], unmatched = [];
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1];
    const ok = c => { const cw = words(c.name); const cl = cw[cw.length - 1]; if (cl !== last && !(last.includes('-') && last.split('-').includes(cl)) && !(cl.includes('-') && cl.split('-').includes(last))) return false; const f = cw[0]; return f === first || (f.length >= 3 && first.length >= 3 && (f.startsWith(first) || first.startsWith(f))) || nickOk(f, first); };
    const off = OFFICE[p.office];
    let hits = cands.filter(c => c.office === off && (p.office === 'Governor' || c.district === String(p.district)) && ok(c));
    let how = 'same';
    // a legislator whose 2026 candidacy is for the other chamber or another district: same first and last name, only one
    if (!hits.length && p.office !== 'Governor') { how = 'moved'; hits = cands.filter(c => (c.office === 'Representative' || c.office === 'Senator') && ok(c)); }
    // the same seat and surname, the candidate filing under a formal first name ("Glenn Curry" for Chip Curry): only one
    if (!hits.length && p.office !== 'Governor') { how = 'seat'; hits = cands.filter(c => c.office === off && c.district === String(p.district) && words(c.name).pop() === last && words(c.name).some(x => x.slice(0, 3) === first.slice(0, 3) || nickOk(x, first))); }
    if (hits.length > 1) { const act = hits.filter(c => c.status === 'Active'); if (act.length === 1) hits = act; }
    if (hits.length === 1) match.push({ p, c: hits[0], how });
    else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length ? hits.map(c => c.name + ' ' + c.office + ' ' + c.district).join('; ') : 'no 2026 candidacy; seat: ' + cands.filter(c => c.office === off && c.district === String(p.district)).map(c => c.name).join(', ')})`);
  }
  const seen = new Map(); for (const m of match) seen.set(m.c.url, (seen.get(m.c.url) || 0) + 1);
  const uniq = match.filter(m => seen.get(m.c.url) === 1);
  for (const m of match.filter(m => seen.get(m.c.url) > 1)) unmatched.push(`${m.p.name}: candidacy shared with another officeholder`);
  console.log(uniq.length, 'matched;', unmatched.length, 'not matched');
  for (const u of unmatched) NOTE(u);
  for (const m of uniq.filter(m => m.how !== 'same')) NOTE(`${m.how} ${m.p.name} (${m.p.office} ${m.p.district}) -> ${m.c.name}, ${m.c.office} ${m.c.district} ${m.c.status}`);

  const only = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null;
  const filers = [], checks = [];
  const errors = [];
  await pool(uniq.filter(m => !only || only.test(m.p.name)), 4, async m => { try { await one(m); } catch (e) { errors.push(`${m.p.name} ${m.c.url}: ${e.message}`); } });
  async function one({ p, c }) {
    const who = p.id, mine = [];
    const chk = (what, ours, official) => mine.push({ who, what, ours: $(ours), official: $(official) });
    const fh = await page(c.url + '?limit=50&page=1');
    const fsum = dl(section(fh, 'Summary of Financial Information') || '');
    const list = await filings(c.url);
    const fin = list.filter(f => f.url && !/Personal Financial Disclosure/i.test(f.name) && /Report/i.test(f.name));
    // the latest version of each report
    const by = new Map(); for (const f of fin) { const k = f.name; if (!by.has(k) || f.version > by.get(k).version) by.set(k, f); }
    const reps = await Promise.all([...by.values()].map(f => filing(f.url.startsWith('http') ? f.url : SITE + f.url)));
    for (const r of reps) {
      const per = (r.info['Reporting Period'] || '').split(' - '); r.from = mdy(per[0] || ''); r.to = mdy(per[1] || '');
      // an "Unbounded" start (a first report): the earliest transaction it lists
      if (!r.from) r.from = [...r.A, ...r.B, ...r.C].map(x => x.date.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')).filter(d => /^\d{4}-/.test(d)).sort()[0] || null;
    }
    reps.sort((a, b) => (a.to || '').localeCompare(b.to || '') || (a.from || '').localeCompare(b.from || ''));
    if (process.env.DEBUG) { console.log(p.name, c.url, fsum, list.map(f => [f.name, f.filed, f.version])); for (const r of reps) console.log(r.from, r.to, r.info['Report Name'], r.sum, r.Asub, r.Bsub, r.Csub, [...new Set(r.A.map(x => x.type))], [...new Set(r.B.map(x => x.type))], [...new Set(r.C.map(x => x.type))]); }
    if (!reps.length) return;
    const fil = { name: c.name, office: p.office, district: p.district, party: c.party, committee: c.name, id: p.id, from: reps[0].from, to: reps[reps.length - 1].to, raised: $(c.received), spent: $(c.disbursed), cash: $(cents(fsum['Current Cash Balance'])), top: [], src: { url: c.url, label: 'Maine Ethics Commission: ' + c.name + ' (' + c.office + ' ' + c.district + ', 2026)' } };
    const tally = new Map();
    let prevEnd = null, rec = 0, exp = 0;
    for (const r of reps) {
      const begin = cents(r.sum['Balance at the Beginning of the Period']), end = cents(r.sum['Balance at the End of the Period']);
      const name = r.info['Report Name'] + ' ' + r.from + '..' + r.to;
      if (prevEnd != null) chk('chain ' + name, begin, prevEnd);
      prevEnd = end;
      const aTot = r.Asub['Total'] || 0, cTot = r.Csub['Total'] || 0;
      chk('begin+receipts-expenditures=end ' + name, begin + aTot - cTot, end);
      rec += aTot; exp += cTot;
      // (a) itemized rows by type = the report's subtotal for that type
      const sumType = (rs, t) => rs.filter(x => x.type === t).reduce((s, x) => s + x.amount, 0);
      for (const [label, t] of [['Monetary Contributions - Itemized', 'Monetary Contribution'], ['Returned Monetary Contributions - Itemized', 'Returned Monetary Contribution'], ['MCEA Payments', 'MCEA Payment']]) if (label in r.Asub) chk(label + ' ' + name, sumType(r.A, t), r.Asub[label]);
      for (const x of r.A) { if (x.type === 'Monetary Contribution') tally.set(x.who, (tally.get(x.who) || 0) + x.amount); if (x.type === 'Returned Monetary Contribution') tally.set(x.who, (tally.get(x.who) || 0) - Math.abs(x.amount)); }
      for (const x of r.B) if (/In-Kind Contribution$/i.test(x.type)) tally.set(x.who, (tally.get(x.who) || 0) + x.amount);
    }
    chk('receipts = Total Money Received', rec, c.received);
    chk('expenditures = Total Disbursements', exp, c.disbursed);
    chk('last ending balance = Current Cash Balance', prevEnd, cents(fsum['Current Cash Balance']));
    fil.top = [...tally].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => [k, $(v)]);
    filers.push(fil); checks.push(...mine);
  }
  for (const e of errors) NOTE('not read: ' + e);
  const order = new Map(roster.map((p, i) => [p.id, i])); filers.sort((a, b) => order.get(a.id) - order.get(b.id));
  if (process.env.DEBUG) { for (const c of checks.filter(c => c.ours !== c.official)) console.log('FAIL', roster.find(p => p.id === c.who).name, c.what, c.ours, c.official); return; }
  const out = L.write(ST, {
    authority: 'Maine Commission on Governmental Ethics and Election Practices',
    cycle: '2026',
    sources: [{ url: SITE + '/public/candidates?q%5Belection_year_eq%5D=2026', label: 'All Registered Candidates, election year 2026' }, { url: SITE + '/public/filers', label: 'Filer profiles and filed campaign finance reports' }],
    filers, checks,
  });
  for (const d of out.dropped) NOTE('dropped ' + d.name + ': ' + d.why);
  for (const c of out.checks.failed) NOTE('FAIL ' + roster.find(p => p.id === c.who).name + ' ' + c.what + ': ours ' + c.ours + ' vs ' + c.official);
}
main().catch(e => { console.error(e); process.exit(1); });
