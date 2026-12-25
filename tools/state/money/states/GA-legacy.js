'use strict';
// Georgia legacy record search (recordsearch.ethics.ga.gov): the Commission's own public JSON API, the one its record
// search pages call, with no login. It lists every candidate and committee registration (with the registration guid) and,
// per registration, every contribution and expenditure the filer reported. Responses are kept in RAW/GA/legacy-json so a
// re-run reads the files. Requests are paced (about 3 a second); GA_BUDGET_MS bounds one run, a run that reaches it stops
// with exit code 3 and the next run continues from the files already saved.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const API = 'https://api-recordsearch.ethics.ga.gov/api/';
const DIR = path.join(L.RAW, 'GA', 'legacy-json');
const HDR = { 'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*', Origin: 'https://recordsearch.ethics.ga.gov' };
const PAGE = 100; // the API refuses larger pages
const GAP = 330; // ms between request starts
const deadline = Date.now() + (+process.env.GA_BUDGET_MS || 540000);
let next = 0, calls = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Budget extends Error {}
async function post(p, body) {
  for (let attempt = 0; ; attempt++) {
    if (Date.now() > deadline) throw new Budget('GA_BUDGET');
    const at = Math.max(Date.now(), next); next = at + GAP; await sleep(at - Date.now());
    calls++;
    try {
      const r = await fetch(API + p, { method: 'POST', headers: HDR, body: JSON.stringify(body) });
      if (r.status === 403 || r.status === 429) throw Object.assign(new Error('blocked ' + r.status), { fatal: true });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { if (e.fatal || attempt >= 4) throw e; await sleep(1500 * (attempt + 1)); }
  }
}

const ensureDir = () => fs.mkdirSync(DIR, { recursive: true });
const done = f => fs.existsSync(f) && fs.statSync(f).size > 0;

// every registration the grid lists (one JSON file per grid)
async function grid(kind) {
  ensureDir();
  const f = path.join(DIR, kind + '.json');
  if (done(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const ep = kind === 'cand' ? 'GetCandidateDetails' : 'GetCommitteeDetails';
  const all = []; let total = null;
  for (let pg = 1; ; pg++) {
    const j = await post('PublicFilerDetails/' + ep, kind === 'cand' ? { pageNumber: pg, pageSize: PAGE, filerTypeCode: 'CAN' } : { pageNumber: pg, pageSize: PAGE });
    const it = j.data.items || []; total = j.data.totalItems; all.push(...it);
    if (!it.length || all.length >= total) break;
  }
  fs.writeFileSync(f, JSON.stringify(all));
  return all;
}

const cl = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const nameOf = r => {
  const p = [r.payeeFirstName, r.payeeMiddleName, r.payeeLastName].map(cl).filter(Boolean).join(' ');
  return p || cl(r.sourceName);
};
// one registration's contributions ('con') or expenditures ('exp'): every reported line, kept as the Commission lists it
async function tx(guid, kind) {
  ensureDir();
  const f = path.join(DIR, `${kind}-${guid}.json`);
  if (done(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const ep = kind === 'con' ? 'GetPublicContributionsDetails' : 'GetPublicExpendituresDetails';
  // a long registration can outlast one run: the pages read so far are kept in .partial and the next run goes on from there
  const part = f + '.partial';
  const s = done(part) ? JSON.parse(fs.readFileSync(part, 'utf8')) : { rows: [], n: 0, pg: 1 };
  const rows = s.rows; let total = null, n = s.n;
  for (let pg = s.pg; ; pg++) {
    let j;
    try { j = await post('PublicFilerDetails/' + ep, { pageNumber: pg, pageSize: PAGE, sortBy: '', sortType: '', isProfile: true, filerRegistrationGuid: guid }); }
    catch (e) { if (e instanceof Budget && pg > 1) fs.writeFileSync(part, JSON.stringify({ rows, n, pg })); throw e; }
    const it = j.data.items || []; total = j.data.totalItems; n += it.length;
    for (const r of it) rows.push(kind === 'con'
      ? { i: r.transactionId, v: r.filerReportVersionId, n: nameOf(r), a: r.transactionAmount, d: cl(r.transactionDate).slice(0, 10), t: r.transactionTypeCode, s: cl(r.transactionSubTypeDesc), y: cl(r.transactionSource), c: cl(r.transactionSourceCity), st: cl(r.transactionSourceStateCode), e: cl(r.payeeEmployer), o: cl(r.payeeOccupation) }
      : { i: r.transactionId, v: r.filerReportVersionId, n: nameOf(r), a: r.transactionAmount, d: cl(r.transactionDate).slice(0, 10), t: r.transactionTypeCode, s: cl(r.transactionSubTypeDesc), p: cl(r.transactionPurposeDescription) || cl(r.description), st: cl(r.transactionStatusCode) });
    if (!it.length || n >= total) break;
  }
  fs.writeFileSync(f, JSON.stringify(rows));
  fs.rmSync(part, { force: true });
  return rows;
}

// fetch the transaction files for a list of registrations with a few requests in flight
async function ensureTx(guids, workers = 3) {
  const queue = guids.flatMap(g => [[g, 'con'], [g, 'exp']]).filter(([g, k]) => !done(path.join(DIR, `${k}-${g}.json`)));
  console.log('legacy transaction files to fetch', queue.length);
  let got = 0, fail = null;
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      if (fail) return;
      const q = queue.shift(); if (!q) return;
      try { await tx(q[0], q[1]); got++; if (got % 200 === 0) console.log('  fetched', got, 'files,', calls, 'calls'); } catch (e) { fail = e; return; }
    }
  }));
  if (fail) { if (fail instanceof Budget) { console.log('time budget reached after', got, 'files; run again to continue'); process.exit(3); } throw fail; }
}

module.exports = { grid, tx, ensureTx, DIR, done, Budget };

if (require.main === module) {
  (async () => {
    const c = await grid('cand'), m = await grid('comm');
    console.log('registrations', c.length, 'candidate,', m.length, 'committee');
    const money = x => x.totalContributions || x.totalExpenditures || x.cashOnHand;
    const order = [...c, ...m].filter(x => x.guid);
    await ensureTx([...new Set(order.filter(money).map(x => x.guid))]);
    // registrations the grid lists with no money: a spread of them is read first; all of them are read when any holds lines
    const zero = [...new Set(order.filter(x => !money(x)).map(x => x.guid))];
    const sample = zero.filter((_, i) => i % Math.ceil(zero.length / 200) === 0);
    await ensureTx(sample);
    let any = 0;
    for (const g of sample) for (const k of ['con', 'exp']) any += (await tx(g, k)).length;
    console.log('zero-total registrations', zero.length, 'sampled', sample.length, 'transaction lines in the sample', any);
    if (any) await ensureTx(zero);
    console.log('complete');
  })().catch(e => { console.error(e); process.exit(1); });
}
