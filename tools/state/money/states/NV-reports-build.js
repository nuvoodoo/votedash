'use strict';
// Nevada: merge the C&E Report Search crawl checkpoints (votedash-money-raw/NV/reports/crawl*/*.json, saved from the browser)
// into the inputs NV-reports.js reads: filers.json and reports_crawl.jsonl.
// Checkpoint keys: cind [{href, name, years{y:[party, jurisdiction]}}] (individuals, election years 2016-2026),
// groups [[name, href, type, city, contact]], clists / glists / glists_all {href: {n, rows}} (each filer's report list),
// rsum {reportLink: summaryText}.
// node NV-reports-build.js [--partial]   --partial: also write filers whose report lists are not all saved yet (for testing)
const fs = require('fs');
const path = require('path');
const { RAW } = require('../lib');
const dir = path.join(RAW, 'NV', 'reports');
const ck = fs.readdirSync(dir).filter(d => /^crawl\d+$/.test(d)).sort((a, b) => +a.slice(5) - +b.slice(5));
let cind = null, groups = null;
const lists = new Map(), rsum = new Map();
for (const d of ck) for (const f of fs.readdirSync(path.join(dir, d)).filter(f => f.endsWith('.json'))) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, d, f), 'utf8'));
  if (j.cind) cind = j.cind;
  if (j.groups) groups = j.groups;
  for (const k of ['clists', 'glists', 'glists_all', 'glists_missing']) for (const [h, v] of Object.entries(j[k] || {})) if (!lists.has(h) || v.rows.length >= lists.get(h).rows.length) lists.set(h, v);
  for (const [l, t] of Object.entries(j.rsum || {})) rsum.set(l, t);
}
const partial = process.argv.includes('--partial');
const filers = [], missing = { lists: 0, incomplete: 0 };
const add = (f, h) => {
  const l = lists.get(h);
  if (!l) { missing.lists++; if (!partial) return; f.reports = []; f.listed = false; }
  else { f.reports = l.rows; if (l.n !== l.rows.length) { missing.incomplete++; f.incomplete = [l.n, l.rows.length]; } }
  filers.push(f);
};
for (const c of cind || []) add({ name: c.name, kind: 'candidate', years: c.years, href: c.href }, c.href);
for (const g of groups || []) add({ name: g[0], kind: 'group', type: g[2], city: g[3], href: g[1] }, g[1]);
const out = path.join(dir, 'reports_crawl.jsonl');
fs.writeFileSync(out, [...rsum].map(([link, txt]) => JSON.stringify({ link, txt })).join('\n') + '\n');
fs.writeFileSync(path.join(dir, 'filers.json'), JSON.stringify(filers));
const want = new Set(); for (const f of filers) for (const r of f.reports) { const k = r[r.length - 1].split('>').slice(1).join('>'); if (+r[1] >= 2016 && !/Financial Disclosure/i.test(r[0]) && /ViewCCEReport/.test(k)) want.add(k); }
console.log(JSON.stringify({ checkpoints: ck, individuals: (cind || []).length, groups: (groups || []).length, filers: filers.length, lists: lists.size, listsMissing: missing.lists, listsIncomplete: missing.incomplete, summariesSaved: rsum.size, summariesWanted: want.size, summariesMissing: [...want].filter(k => !rsum.has(k)).length }));
