'use strict';
// Maine — Commission on Governmental Ethics and Election Practices, Maine Campaign Finance Disclosure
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
// cash = the filer's Current Cash Balance (filer profile) on the filer's latest candidacy.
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
const JAR = path.join(DIR, 'cookies.txt');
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
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ');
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
  const ws = windows('2000-01-01', '2030-12-31');
  const rows = [];
  for (const w of ws) {
    const t = download(`file_type=public%2Factivities&${TQ}&q%5Bdate_gteq%5D=${w.from}&q%5Bdate_lteq%5D=${w.to}`, `tx_${w.from}_${w.to}.csv`);
    const rs = L.csv(t.replace(/^﻿/, '')); const head = rs.shift();
    const got = rs.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((k, i) => [k, r[i]])));
    if (got.length !== w.n) throw new Error(`window ${w.from}..${w.to}: ${got.length} rows downloaded, the site lists ${w.n}`);
    rows.push(...got);
  }
  return { rows, total };
}

const RECEIPT = new Set(['Monetary Contribution', 'In-Kind Contribution', 'MCEA Payment', 'Loan', 'Bank Interest', 'Returned Expenditure', 'Other Receipt']);

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const cands = candidacies();
  console.log(cands.length, 'candidacies', YEARS.map(y => y + ':' + cands.filter(c => c.year === y).length).join(' '));
  const { rows, total } = transactions();
  console.log(rows.length, 'transactions downloaded; the site lists', total);
  if (process.env.STAGE === 'dl') {
    const tally = (k) => { const m = new Map(); for (const r of rows) m.set(r[k], (m.get(r[k]) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
    console.log(tally('Transaction Type')); console.log(tally('Itemized')); console.log(tally('Election').slice(0, 40)); console.log(tally('Filer Office'));
    const fids = new Map(); for (const c of cands) fids.set(c.fid, (fids.get(c.fid) || 0) + 1);
    console.log('filer ids', fids.size, 'with >1 candidacy', [...fids.values()].filter(v => v > 1).length, 'tx filers', new Set(rows.map(r => r['Filer ID'])).size, 'tx filers not in candidacies', [...new Set(rows.map(r => r['Filer ID']))].filter(f => !fids.has(f)).length);
    return;
  }
}
main();
