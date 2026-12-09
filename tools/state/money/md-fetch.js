'use strict';
// Maryland SBE campaign finance: download every contribution and expenditure record (all filers, all cycles) from the
// public JSON API that campaignfinance.maryland.gov's own search pages call, into compact NDJSON page files under
// RAW/MD/c (contributions) and RAW/MD/e (expenditures). Resumable: a page file that exists is never fetched again.
// The search index serves only the first 10,000 rows of a query, so a query is split by transaction date, and a single day
// of more than 9,900 rows by amount, until every slice fits; each slice is then read page by page (100 rows a page).
// Usage: node md-fetch.js [c|e]...
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const L = require('./lib');

const API = 'https://api-campaignfinance.maryland.gov/api/', SITE = 'https://campaignfinance.maryland.gov';
const RAW = path.join(L.RAW, 'MD');
const call = (ep, body, tries = 6) => new Promise((res, rej) => {
  const go = n => {
    const p = execFile('curl.exe', ['-s', '--max-time', '180', '-A', 'Mozilla/5.0', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'Origin: ' + SITE, '--data-binary', '@-', API + ep], { maxBuffer: 1 << 28, windowsHide: true }, (e, out) => {
      let j; try { j = JSON.parse(out); } catch { j = null; }
      if (!e && j && j.succeeded) return res(j.data);
      if (n >= tries) return rej(new Error(ep + ' ' + JSON.stringify(body) + ' ' + (e ? e.message : String(out).slice(0, 200))));
      setTimeout(() => go(n + 1), 1000 * n);
    });
    p.stdin.end(JSON.stringify(body));
  };
  go(1);
});
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }

const KINDS = {
  c: { ep: 'PublicGrid/GetContributionList', dir: 'c', pick: x => [x.transactionId, x.transactionVersionID, x.filerRegistrationGuid, x.electionCycleId, (x.transactionDate || '').slice(0, 10), x.transactionAmount, x.isReturn ? 1 : 0, x.contributionTypeCode, x.contributorName, x.contributorTypeCode, x.contributorCity, x.contributorState, x.contributorId] },
  e: { ep: 'PublicGrid/GetExpenditureList', dir: 'e', pick: x => [x.transactionId, x.transactionVersionID, x.filerRegistrationGuid, x.electionCycleId, (x.transactionDate || '').slice(0, 10), x.transactionAmount, 0, x.expenditureTypeCode, x.payeeName, x.payeeTypeCode, x.payeeCity, x.payeeState, x.purposeType, x.categoryType] },
};
const day = s => new Date(s + 'T00:00:00Z'), iso = d => d.toISOString().slice(0, 10);

// V3=1: second pass (page files u*); the importer reads every page file and keeps one copy of each transaction.
const TOPUP = !!process.env.V3; // V3: the board's date filter treats toDate as midnight, so a record dated toDate with a time of day is missed; ask to+1 day (records at exactly midnight of that day arrive twice and are deduplicated)
const nd = to => TOPUP ? iso(new Date(day(to).getTime() + 864e5)) : to;
async function plan(k) {
  const f = path.join(RAW, k.dir + (TOPUP ? '-plan3.json' : '-plan.json'));
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const slices = [];
  const q = (from, to, lo, hi, extra) => ({ sortBy: 'TransactionDate', sortType: 'desc', fromDate: from, toDate: nd(to), ...(lo != null ? { transactionAmountMin: lo, transactionAmountMax: hi } : {}), ...extra });
  async function walk(from, to, lo, hi) {
    const head = await call(k.ep, { ...q(from, to, lo, hi), pageNumber: 1, pageSize: 1 });
    const n = head.totalItems;
    if (!n) return;
    if (n <= 9900) { slices.push({ from, to, lo, hi, n }); return; }
    if (from !== to) {
      const mid = iso(new Date(day(from).getTime() + Math.floor((day(to) - day(from)) / 864e5 / 2) * 864e5));
      const next = iso(new Date(day(mid).getTime() + 864e5));
      await Promise.all([walk(from, mid, lo, hi), walk(next, to, lo, hi)]);
      return;
    }
    const a = lo == null ? -1e8 : lo, b = hi == null ? 1e9 : hi;
    if (a >= b) throw new Error(`${from}: ${n} rows at one amount ${a}`);
    const mid = Math.floor((a + b) / 2 * 100) / 100, nxt = Math.round((mid + 0.01) * 100) / 100;
    await Promise.all([walk(from, to, a, mid), walk(from, to, nxt, b)]);
  }
  // 1900 .. today, split into years first so the head queries run in parallel
  const years = []; for (let y = 1990; y <= new Date().getUTCFullYear(); y++) years.push(y);
  await pool(years, 4, y => walk(y === 1990 ? '1900-01-01' : `${y}-01-01`, `${y}-12-31`, null, null));
  slices.sort((a, b) => a.from.localeCompare(b.from) || (a.lo ?? -1e9) - (b.lo ?? -1e9));
  fs.writeFileSync(f, JSON.stringify(slices));
  return slices;
}

async function fetchKind(name) {
  const k = KINDS[name]; fs.mkdirSync(path.join(RAW, k.dir), { recursive: true });
  const slices = await plan(k);
  const total = slices.reduce((a, s) => a + s.n, 0);
  const key = s => [s.from, s.to, s.lo, s.hi, s.n].join('_');
  const old = null;
  console.log(name, slices.length, 'slices,', total, 'rows', '');
  const tasks = []; for (const [i, s] of slices.entries()) for (let p = 1; p <= Math.ceil(s.n / 100); p++) tasks.push({ i, s, p });
  let done = 0; const t0 = Date.now();
  await pool(tasks, +process.env.CONC || 8, async ({ i, s, p }) => {
    const f = path.join(RAW, k.dir, TOPUP ? `u${String(i).padStart(5, '0')}_p${String(p).padStart(4, '0')}.ndjson` : `s${String(i).padStart(5, '0')}_p${String(p).padStart(4, '0')}.ndjson`);
    if (!fs.existsSync(f)) {
      const d = await call(k.ep, { sortBy: 'TransactionDate', sortType: 'desc', fromDate: s.from, toDate: nd(s.to), ...(s.lo != null ? { transactionAmountMin: s.lo, transactionAmountMax: s.hi } : {}), pageNumber: p, pageSize: 100 });
      fs.writeFileSync(f + '.part', d.items.map(x => JSON.stringify(k.pick(x))).join('\n') + '\n'); fs.renameSync(f + '.part', f);
    }
    if (++done % 500 === 0) console.log(name, done + '/' + tasks.length, Math.round((Date.now() - t0) / 1000) + 's');
  });
  console.log(name, 'done');
}
(async () => { for (const n of (process.argv.slice(2).length ? process.argv.slice(2) : ['e', 'c'])) await fetchKind(n); })().catch(e => { console.error(e); process.exit(1); });


