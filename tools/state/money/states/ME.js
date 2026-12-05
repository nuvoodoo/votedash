'use strict';
// Maine - Commission on Governmental Ethics and Election Practices, Maine Campaign Finance Disclosure
// (mainecampaignfinancedisclosure.com, public pages and the site's own CSV downloads, no login).
// The system holds every candidacy from election year 2018 on (its election-year filter starts at 2018; nothing earlier
// is published there). One filer record per candidacy (candidate x election year), as the Commission's All Candidates
// list states it: name, office, district, party, Total Money Received (raised), Total Disbursements (spent).
// Transactions: the Commission's "All Transactions" CSV download of every candidate transaction (filer type
// Candidate), fetched in date windows under the site's 10,000-row download limit. Each transaction belongs to its
// filer (Filer ID) and, where the filer has more than one candidacy, to the candidacy whose election it names
// ("2024 General Election") or, with no election named, whose period its date falls in.
// contributors = every Monetary / In-Kind Contribution summed per contributor as filed, net of Returned Monetary
// Contributions; payees = every Expenditure / Debt Payment / Loan Payment summed per payee with its purposes.
// cash is not published in the downloads and is left empty.
// Checks per candidacy: the itemized receipts / disbursements in the download against the Commission's Total Money
// Received / Total Disbursements for that candidacy.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'ME';
const SITE = 'https://www.mainecampaignfinancedisclosure.com';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ME.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const JAR = process.env.JAR || path.join(DIR, 'cookies.txt');
const GAP = Number(process.env.GAP || 1500);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let last = 0;
function curl(args) {
  for (let n = 0; ; n++) {
    const w = last + GAP - Date.now(); if (w > 0) sleep(w); last = Date.now();
    try { return execFileSync('curl.exe', ['-s', '-f', '--compressed', '--max-time', '600', '-c', JAR, '-b', JAR, '-A', UA, ...args], { maxBuffer: 1 << 30, windowsHide: true }).toString('utf8'); }
    catch (e) { if (n >= 5) throw new Error(args.join(' ') + ' ' + e.message); sleep(60000 * (n + 1)); }
  }
}
// a public page, kept in RAW/ME/{dir}/
function page(url, dir = 'pages') {
  const f = path.join(DIR, dir, crypto.createHash('sha1').update(url).digest('hex').slice(0, 20) + '.html');
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const h = curl(['-L', url]);
  if (!/Maine Ethics Commission/.test(h)) throw new Error('unexpected page ' + url);
  fs.writeFileSync(f, h); return h;
}
const dec = s => s.replace(/&amp;/g, '&');
// the site's own CSV download of a search page: file_generations/new -> post -> wait until completed -> download
function download(query, name) {
  const f = path.join(DIR, 'csv', name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const h = curl(['-L', `${SITE}/file_generations/new?${query}`]);
  const tok = /name="authenticity_token" value="([^"]+)"/.exec(h)[1];
  const act = dec(/<form[^>]*action="([^"]+file_generations\?[^"]+)"/.exec(h)[1]);
  const hd = curl(['-D', '-', '-o', 'NUL', '--data-urlencode', 'authenticity_token=' + tok, act]);
  const loc = /location: (\S+)/i.exec(hd)[1];
  for (let i = 0; i < 200; i++) {
    const p = curl([loc]);
    if (/Download Status\s*(<[^>]+>\s*)*Completed/.test(p)) { curl(['-L', '-o', f + '.part', loc + '/download']); fs.renameSync(f + '.part', f); return fs.readFileSync(f, 'utf8'); }
    if (/Download Status\s*(<[^>]+>\s*)*Failed/.test(p)) throw new Error('generation failed ' + loc);
    sleep(3000);
  }
  throw new Error('timeout ' + loc);
}

const strip = s => String(s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cents = s => { s = strip(s); if (!/\d/.test(s)) throw new Error('bad amount ' + s); const neg = /^\(|^-/.test(s); const v = Math.round(Number(s.replace(/[()$,\s-]/g, '')) * 100); if (Number.isNaN(v)) throw new Error('bad amount ' + s); return neg ? -v : v; };
const $ = c => Math.round(c) / 100;
function rowsOf(html) {
  return [...html.matchAll(/<tr class="TableRow"[\s\S]*?<\/tr>/g)].map(m => {
    const r = {}; for (const c of m[0].matchAll(/<td[^>]*data-label="([^"]+)"[^>]*>([\s\S]*?)<\/td>/g)) r[c[1]] = c[2]; r._html = m[0]; return r;
  });
}
function dl(html) { const o = {}; for (const m of html.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) o[strip(m[1])] = strip(m[2]); return o; }
function section(html, title) {
  const hs = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)];
  const i = hs.findIndex(h => strip(h[1]) === title); if (i < 0) return null;
  return html.slice(hs[i].index, i + 1 < hs.length ? hs[i + 1].index : html.length);
}
const returned = h => { const m = /Returned ([\d,]+) records?/.exec(strip(h)); if (!m) throw new Error('no record count'); return Number(m[1].replace(/,/g, '')); };

const NOTE = s => console.log('  ' + s);
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ');
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const words = s => norm(s).replace(/^\s*dr\.?\s+/, '').split(/\s+/).filter(w => w && !SUFFIX.has(w));
const NICK = [['william', 'bill', 'will', 'billy'], ['michael', 'mike'], ['james', 'jim', 'jimmy'], ['joseph', 'joe'], ['robert', 'bob', 'rob', 'bobby'], ['thomas', 'tom'], ['nicholas', 'nick'], ['christopher', 'chris'], ['john', 'jack', 'jon'], ['pamela', 'pam'], ['katherine', 'kathy', 'kate', 'katie', 'kathleen'], ['stephen', 'steve', 'steven'], ['matthew', 'matt'], ['joshua', 'josh'], ['jennifer', 'jen', 'jenny'], ['samuel', 'sam'], ['gregory', 'greg'], ['alexander', 'alex'], ['benjamin', 'ben'], ['david', 'dave'], ['richard', 'rick', 'dick', 'rich'], ['edward', 'ed', 'eddie'], ['daniel', 'dan'], ['anthony', 'tony'], ['jeffrey', 'jeff'], ['timothy', 'tim'], ['charles', 'chuck', 'charlie'], ['elizabeth', 'liz', 'beth', 'betsy'], ['deborah', 'debbie', 'deb'], ['susan', 'sue'], ['patricia', 'pat', 'trish'], ['ronald', 'ron'], ['donald', 'don'], ['kenneth', 'ken'], ['lawrence', 'larry'], ['margaret', 'peggy', 'meg', 'maggie'], ['rebecca', 'becky'], ['victoria', 'vicki', 'tori'], ['nathan', 'nate'], ['randall', 'randy'], ['gerald', 'gerry', 'jerry'], ['frederick', 'fred'], ['raymond', 'ray'], ['walter', 'walt'], ['abigail', 'abby'], ['zachary', 'zach', 'zack'], ['andrew', 'andy', 'drew'], ['douglas', 'doug'], ['jessica', 'jess'], ['cynthia', 'cindy'], ['allison', 'ali'], ['theodore', 'ted'], ['amanda', 'mandy'], ['eleanor', 'ellie'], ['sophia', 'sophie'], ['kimberly', 'kim'], ['suzanne', 'sue']];
const nickOk = (a, b) => NICK.some(g => g.includes(a) && g.includes(b));
const OFFICE = { lower: 'Representative', upper: 'Senator', Governor: 'Governor' };

// every candidacy the Commission lists, per election year (All Candidates, 50 rows a page)
const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028];
function candidacies() {
  const out = [];
  for (const y of YEARS) {
    const rows = [];
    for (let n = 1; ; n++) {
      const h = page(`${SITE}/public/candidates?q%5Belection_year_eq%5D=${y}&limit=50&page=${n}`, 'candidates');
      const total = returned(h), rs = rowsOf(h);
      for (const r of rs) {
        const a = /href="[^"]*\/public\/filers\/(f_[^"?#]+)/.exec(r['Candidate Name']);
        rows.push({ year: y, name: strip(r['Candidate Name']), office: strip(r['Office']), district: strip(r['District']), party: strip(r['Party']), status: strip(r['Candidate Status']), financing: strip(r['Financing Type']), received: cents(r['Total Money Received']), disbursed: cents(r['Total Disbursements']), fid: a && a[1] });
      }
      if (rows.length >= total || !rs.length) { if (rows.length !== total) throw new Error(`${y}: ${rows.length} of ${total} candidacies read`); break; }
    }
    out.push(...rows);
  }
  return out;
}

// every candidate transaction: date windows small enough for the 10,000-row download
const TQ = 'q%5Bfiler_type_key_eq%5D=candidate';
function count(from, to) { return returned(page(`${SITE}/public/activities?${TQ}&q%5Bdate_gteq%5D=${from}&q%5Bdate_lteq%5D=${to}&limit=50`, 'counts')); }
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function windows(from, to, out = []) {
  const n = count(from, to);
  if (!n) return out;
  if (n <= 9500 || from === to) { out.push({ from, to, n }); return out; }
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5), mid = addDays(from, Math.floor(days / 2));
  windows(from, mid, out); windows(addDays(mid, 1), to, out); return out;
}
function transactions() {
  const total = returned(page(`${SITE}/public/activities?${TQ}&limit=50`, 'counts'));
  let ws = windows('2000-01-01', '2030-12-31');
  if (process.env.WORKER === 'rev') ws = ws.reverse(); else if (process.env.WORKER === 'mid') ws = ws.slice(Math.floor(ws.length / 2)).concat(ws.slice(0, Math.floor(ws.length / 2)));
  const rows = [];
  for (const w of ws) {
    const t = download(`file_type=public%2Factivities&${TQ}&q%5Bdate_gteq%5D=${w.from}&q%5Bdate_lteq%5D=${w.to}`, `tx_${w.from}_${w.to}.csv`);
    const rs = L.csv(t.replace(/^\uFEFF/, '')); const head = rs.shift();
    const got = rs.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((k, i) => [k, r[i]])));
    if (got.length !== w.n) throw new Error(`window ${w.from}..${w.to}: ${got.length} rows downloaded, the site lists ${w.n}`);
    rows.push(...got);
  }
  return { rows, total };
}

const RECEIPT = new Set(['Monetary Contribution', 'In-Kind Contribution', 'MCEA Payment', 'Loan', 'Bank Interest', 'Returned Expenditure', 'Other Receipt']);

const KIND = { individual: 'individual', candidate: 'self', candidate_committee: 'committee', political_action_committee: 'committee', political_party_committee: 'party' };
// Total Money Received counts these; in-kind contributions and loan forgiveness are not part of it (tested against the Commission's totals)
const IN = new Set(['Monetary Contribution', 'MCEA Payment', 'Loan', 'Bank Interest', 'Transfer from Previous Campaign']);
const IN_RETURN = new Set(['Returned Monetary Contribution', 'Return of MCEA Funds']);
const SPEND = new Set(['Expenditure', 'Debt Payment', 'Loan Payment']);
const CONTRIB = new Set(['Monetary Contribution', 'In-Kind Contribution', 'MCEA Payment', 'Loan', 'Transfer from Previous Campaign', 'Loan Forgiveness']);
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();

function link(roster, office, district, name) {
  const o = OFFICE_ROSTER[office]; if (!o) return null;
  const w = words(name); if (w.length < 2) return null;
  const first = w[0], last = w[w.length - 1];
  const hits = roster.filter(p => p.office === o && String(p.district) === String(district || '') && (() => {
    const pw = words(p.name); if (pw.length < 2) return false;
    const pf = pw[0], pl = pw[pw.length - 1];
    return pl === last && (pf === first || nickOk(pf, first) || pf.startsWith(first) || first.startsWith(pf));
  })());
  return hits.length === 1 ? hits[0].id : null;
}
const OFFICE_ROSTER = { Representative: 'lower', Senator: 'upper', Governor: 'Governor' };

function build() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const cands = candidacies();
  const { rows } = transactions();
  const byF = new Map();
  for (const c of cands) { if (!c.fid) throw new Error('candidacy without filer id ' + c.name); (byF.get(c.fid) || byF.set(c.fid, []).get(c.fid)).push(c); }
  for (const cs of byF.values()) cs.sort((a, b) => a.year - b.year);
  const recs = new Map();
  const get = (key, make) => recs.get(key) || recs.set(key, make()).get(key);
  for (const c of cands) get(c.fid + '|' + c.year, () => ({ c, rows: [] }));
  const un = new Set();
  for (const r of rows) {
    const fid = r['Filer ID'], d = r['Transaction Date'], y = +d.slice(0, 4), cs = byF.get(fid);
    if (cs) { const c = cs.find(x => x.year >= y) || cs[cs.length - 1]; recs.get(fid + '|' + c.year).rows.push(r); }
    else {
      un.add(fid);
      get(fid + '|tx' + y, () => ({ c: { year: y, name: sp(r['Filer Name']), office: sp(r['Filer Office']), district: sp(r['Filer District']), party: null, received: null, disbursed: null, fid, unlisted: true }, rows: [] })).rows.push(r);
    }
  }
  console.log(un.size, 'transaction filers not among the candidacy lists');
  // officeholder link by filer id: the one roster person matching any of the filer's candidacies
  const linked = new Map();
  for (const [fid, cs] of byF) { const ids = new Set(cs.map(c => link(roster, c.office, c.district, c.name)).filter(Boolean)); if (ids.size === 1) linked.set(fid, [...ids][0]); }
  const filers = [], checks = [];
  let n = 0;
  for (const { c, rows: tx } of recs.values()) {
    const id = linked.get(c.fid) || null, who = id || c.name, rec = n++;
    const cycle = c.unlisted ? `${c.year} (transactions dated ${c.year})` : `${c.year} election`;
    let rc = 0, ds = 0, from = null, to = null;
    const cm = new Map(), pm = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    for (const r of tx) {
      const a = cents(r['Amount']), d = r['Transaction Date'];
      if (!from || d < from) from = d; if (!to || d > to) to = d;
      const t = r['Transaction Type'];
      if (IN.has(t)) rc += a; else if (IN_RETURN.has(t)) rc -= a;
      if (SPEND.has(t)) ds += a; else if (t === 'Returned Expenditure') ds -= a;
      const sign = CONTRIB.has(t) ? 1 : IN_RETURN.has(t) ? -1 : 0;
      if (sign) {
        const nm = sp(r['Contact Name']) || (t === 'MCEA Payment' ? 'Maine Clean Election Fund' : ''), place = [sp(r['Contact City']), sp(r['Contact State'])].filter(Boolean).join(', ');
        const k = nm + '|' + place, e = cm.get(k) || [nm, 0, 0, place, '']; e[1] += sign * a; e[2]++;
        const eo = [sp(r['Employer Name']), sp(r['Occupation']) === 'other' ? sp(r['Occupation Other']) : sp(r['Occupation'])].filter(Boolean).join(' / '); if (eo) e[4] = eo;
        cm.set(k, e); kinds[KIND[r['Contact Type']] || 'other'] += sign * a;
      } else if (t === 'Expenditure' || t === 'Debt Payment' || t === 'Loan Payment') {
        const nm = sp(r['Contact Name']), e = pm.get(nm) || [nm, 0, 0, new Set()]; e[1] += a; e[2]++; const pu = sp(r['Description']) || sp(r['Purpose']); if (pu) e[3].add(pu); pm.set(nm, e);
      }
    }
    const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], $(e[1]), e[2], e[3], e[4]]);
    const payees = [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], $(e[1]), e[2], [...e[3]].slice(0, 3).join('; ')]);
    if (c.received != null) {
      checks.push({ rec, who, what: `${cycle}: itemized receipts (money, MCEA payments, loans, interest, transfers, net of returns; in-kind excluded) in the transaction download = Total Money Received`, ours: $(rc), official: $(c.received) });
      checks.push({ rec, who, what: `${cycle}: itemized disbursements in the transaction download = Total Disbursements`, ours: $(ds), official: $(c.disbursed) });
    }
    filers.push({
      rec, name: c.name, office: c.office, district: c.district || null, party: c.party || null, committee: null, cfid: c.fid, id, cycle,
      status: c.status, financing: c.financing, from, to,
      raised: c.received != null ? $(c.received) : $(rc), spent: c.disbursed != null ? $(c.disbursed) : $(ds), cash: null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: `${SITE}/public/filers/${c.fid}`, label: `Maine Campaign Finance Disclosure, ${c.name}, ${cycle}` },
    });
  }
  return { filers, checks, rows, cands };
}

function main() {
  if (process.env.WORKER) { const r = transactions(); console.log('worker done', r.rows.length); return; }
  const { filers, checks, rows, cands } = build();
  if (process.env.STAGE === 'chk') {
    const bad = checks.filter(c => c.ours !== c.official);
    console.log(checks.length, 'checks', bad.length, 'failed'); for (const b of bad.slice(0, 15)) console.log(b.who, b.what, b.ours, b.official);
    return;
  }
  L.write(ST, {
    authority: 'Maine Commission on Governmental Ethics and Election Practices (Maine Campaign Finance Disclosure)',
    cycle: 'Election years 2018 through 2026 (every candidacy the Commission lists; one record per candidacy)',
    sources: [
      { label: 'All Candidates (every candidacy, by election year)', url: `${SITE}/public/candidates` },
      { label: 'All Transactions (candidate filers), the Commission\'s CSV download', url: `${SITE}/public/activities?q%5Bfiler_type_key_eq%5D=candidate` },
    ],
    filers, checks,
    notes: [`The Commission's system lists candidacies from election year 2018 on. ${cands.length} candidacies and ${rows.length} candidate transactions are published here.`],
  });
}
main();
