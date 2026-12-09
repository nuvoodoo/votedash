'use strict';
// Arizona See The Money (https://seethemoney.az.gov): downloads, from the Secretary of State's own site, exactly what its
// pages and Export buttons use: the entity lists (the same /Reporting/GetNEWTableData/ calls the Explore tables make) and
// each entity's "All Transactions" CSV export (/Reporting/ExportEntityTransactions/). Cached in RAW/AZ; reruns skip files.
const fs = require('fs');
const path = require('path');
const L = require('../lib');
const SITE = 'https://seethemoney.az.gov';
const DIR = path.join(L.RAW, 'AZ');
fs.mkdirSync(DIR, { recursive: true });
const CYCLES = [[2015, 2016], [2017, 2018], [2019, 2020], [2021, 2022], [2023, 2024], [2025, 2026]];
// overview page -> that entity type's "All Transactions" page
const TXPAGE = { 1: 24, 2: 36, 3: 42, 4: 54, 5: 62, 6: 72 };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function retry(fn, what) {
  for (let a = 0; ; a++) {
    try { return await fn(); } catch (e) { if (a >= 5) throw new Error(what + ': ' + e.message); await sleep(2000 * (a + 1)); }
  }
}
async function list(page, s, e) {
  const f = path.join(DIR, `entities_${s}-${e}_p${page}.json`);
  if (fs.existsSync(f) && fs.statSync(f).size) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const q = `?Page=${page}&startYear=${s}&endYear=${e}&JurisdictionId=0&TablePage=1&TableLength=10&ChartName=${page}&IsLessActive=true&ShowOfficeHolder=false`;
  const rows = []; let total = Infinity;
  // one request for the whole list (paged requests tie-break unstably and repeat rows)
  for (let start = 0; start < total; start += 100000) {
    const body = `draw=1&start=${start}&length=100000&search%5Bvalue%5D=&order%5B0%5D%5Bcolumn%5D=0&order%5B0%5D%5Bdir%5D=asc`;
    const j = await retry(async () => {
      const r = await fetch(`${SITE}/Reporting/GetNEWTableData/${q}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body });
      const t = await r.text(); if (!r.ok) throw new Error(r.status + ' ' + t.slice(0, 100)); return JSON.parse(t);
    }, `list p${page} ${s}-${e}`);
    total = j.recordsFiltered; rows.push(...j.data); if (!j.data.length) break;
  }
  if (rows.length < total) throw new Error(`list p${page} ${s}-${e}: ${rows.length} rows of ${total}`);
  if (rows.length !== total) console.log(`note: list p${page} ${s}-${e}: ${rows.length} rows returned, recordsFiltered ${total}`);
  fs.writeFileSync(f, JSON.stringify(rows));
  return rows;
}
async function tx(page, s, e, id) {
  const f = path.join(DIR, 'tx', `${s}-${e}`, `p${page}_${id}.csv`);
  if (fs.existsSync(f) && fs.statSync(f).size) return;
  const u = `${SITE}/Reporting/ExportEntityTransactions/?Page=${page}&startYear=${s}&endYear=${e}&JurisdictionId=0&TablePage=1&TableLength=10&IsLessActive=true&ShowOfficeHolder=false&entityId=${id}&ChartName=${page}&ExportOptions=CSV`;
  const buf = await retry(async () => { const r = await fetch(u); if (!r.ok) throw new Error(r.status); return Buffer.from(await r.arrayBuffer()); }, `tx ${page} ${id} ${s}-${e}`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, buf);
}
async function main() {
  const jobs = [];
  for (const [s, e] of CYCLES) for (const page of [1, 2, 3, 4, 5, 6]) {
    const rows = await list(page, s, e);
    console.log(`${s}-${e} p${page}: ${rows.length} entities`);
    const seen = new Set();
    for (const r of rows) { const id = r.EntityID; if (id == null || seen.has(id)) continue; seen.add(id); jobs.push([TXPAGE[page], s, e, id]); }
  }
  console.log(jobs.length, 'transaction exports');
  let i = 0, done = 0;
  const work = async () => { while (i < jobs.length) { const j = jobs[i++]; await tx(...j); if (++done % 500 === 0) console.log(done, '/', jobs.length); } };
  await Promise.all([work(), work(), work(), work()]);
  console.log('done');
}
main().catch(e => { console.error(e); process.exit(1); });
