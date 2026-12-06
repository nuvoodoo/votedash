'use strict';
// Download the scanned D-2 reports listed in votedash-money-raw/IL/paper_reports.json to IL/img/{document}.pdf:
// each report's D2Quarterly.aspx page links its scan (CDPDFViewer.aspx), which serves the PDF.
// node fetch-il.js [minutes]   resumable; 2 reports at a time.
const fs = require('fs');
const path = require('path');
const RAW = 'C:/Users/russg/ClaudeCode/KinstaSites/votedash-money-raw/IL';
const OUT = path.join(RAW, 'img');
fs.mkdirSync(OUT, { recursive: true });
const list = JSON.parse(fs.readFileSync(path.join(RAW, 'paper_reports.json'), 'utf8'));
const todo = list.filter(x => !fs.existsSync(path.join(OUT, x.document + '.pdf')));
const stop = Date.now() + (+process.argv[2] || 9) * 60000;
const BASE = 'https://www.elections.il.gov/CampaignDisclosure/';
let ok = 0, bad = 0, i = 0;
const errs = [], links = {};
async function one(x) {
  const r = await fetch(x.url);
  if (r.status === 403 || r.status === 429) throw Object.assign(new Error('blocked ' + r.status), { fatal: true });
  const h = await r.text();
  const ls = [...new Set([...h.matchAll(/href="(CDPDFViewer\.aspx\?[^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')))];
  links[x.document] = ls;
  if (!ls.length) { errs.push([x.document, 'no scan link', r.status]); bad++; return; }
  const bufs = [];
  for (const l of ls) {
    const p = await fetch(BASE + l);
    if (p.status === 403 || p.status === 429) throw Object.assign(new Error('blocked ' + p.status), { fatal: true });
    const b = Buffer.from(await p.arrayBuffer());
    if (b.slice(0, 4).toString() !== '%PDF') { errs.push([x.document, 'not pdf', p.status, l]); bad++; return; }
    bufs.push(b);
  }
  bufs.forEach((b, k) => fs.writeFileSync(path.join(OUT, x.document + (k ? `_${k + 1}` : '') + '.pdf'), b));
  ok++;
}
(async () => {
  let fatal = null;
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (i < todo.length && Date.now() < stop && !fatal) {
      const x = todo[i++];
      try { await one(x); } catch (e) { if (e.fatal) fatal = e.message; else { errs.push([x.document, String(e.message)]); bad++; } }
    }
  }));
  if (errs.length) fs.appendFileSync(path.join(RAW, 'img-errors.jsonl'), errs.map(e => JSON.stringify(e)).join('\n') + '\n');
  fs.appendFileSync(path.join(RAW, 'img-links.jsonl'), Object.entries(links).map(e => JSON.stringify(e)).join('\n') + '\n');
  console.log(JSON.stringify({ todo: todo.length, ok, bad, left: todo.length - ok - bad, fatal }));
})();
