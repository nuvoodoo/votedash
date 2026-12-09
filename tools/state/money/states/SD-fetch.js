'use strict';
// South Dakota: list and download every committee's filings from the saved committee pages (RAW/SD/committee-{cid}.html,
// one per committee in committees-all.html, every committee type).
// - "Committee Filings" (electronically filed reports): Document.aspx?DocumentID={doc}&type=doc -> RAW/SD/pdf/{doc}.pdf
// - "Uploaded/Paper Filings" (scanned images): Document.aspx?DocumentID={doc}&type=img -> RAW/SD/pdf-img/{doc}.pdf, and each
//   one listed in RAW/SD/img-docs.json ({cid, doc, title, kind, filed}; entries already there are kept as they are).
// node SD-fetch.js [minutes]   resumable; 2 downloads at a time; stops on 403/429.
const fs = require('fs');
const path = require('path');
const DIR = 'C:/Users/russg/ClaudeCode/KinstaSites/votedash-money-raw/SD';
const SITE = 'https://sdcfr.sdsos.gov/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const clean = s => s.replace(/&nbsp;|\u00c2|\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const stop = Date.now() + (+process.argv[2] || 30) * 60000;

const h0 = fs.readFileSync(path.join(DIR, 'committees-all.html'), 'utf8');
const cids = [...new Set([...h0.matchAll(/<tr class="rg(?:Alt)?Row"[\s\S]*?<\/tr>/g)].map(m => /cid=(\d+)&rid=(\d+)/.exec(m[0])[1]))];
const docs = [], img = [];
for (const cid of cids) {
  const h = fs.readFileSync(path.join(DIR, `committee-${cid}.html`), 'utf8');
  for (const m of h.matchAll(/<table>\s*<tr>([\s\S]*?)<\/tr>\s*<\/table>/g)) {
    const a = /Document\.aspx\?DocumentID=(\d+)&(?:amp;)?type=(img|doc)"[^>]*>([\s\S]*?)<\/a>/.exec(m[1]); if (!a) continue;
    const td = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => clean(x[1].replace(/<[^>]+>/g, '')));
    if (a[2] === 'img') img.push({ cid, doc: a[1], title: clean(a[3]), kind: td[1], filed: td[2] });
  }
  for (const m of h.matchAll(/DocumentID=(\d+)&(?:amp;)?type=doc/g)) docs.push(m[1]);
}
const known = JSON.parse(fs.readFileSync(path.join(DIR, 'img-docs.json'), 'utf8'));
const have = new Set(known.map(d => d.cid + '|' + d.doc));
const added = img.filter(d => !have.has(d.cid + '|' + d.doc));
if (added.length) fs.writeFileSync(path.join(DIR, 'img-docs.json'), JSON.stringify(known.concat(added)));
const todo = [...new Set(docs)].filter(d => !fs.existsSync(path.join(DIR, 'pdf', d + '.pdf'))).map(d => ['doc', d])
  .concat([...new Set(known.concat(added).map(d => d.doc))].filter(d => !fs.existsSync(path.join(DIR, 'pdf-img', d + '.pdf'))).map(d => ['img', d]));
fs.mkdirSync(path.join(DIR, 'pdf-img'), { recursive: true });
let i = 0, ok = 0, bad = 0, fatal = null; const errs = [];
(async () => {
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (i < todo.length && Date.now() < stop && !fatal) {
      const [type, doc] = todo[i++];
      try {
        const r = await fetch(`${SITE}Document.aspx?DocumentID=${doc}&type=${type}`, { headers: { 'User-Agent': UA } });
        if (r.status === 403 || r.status === 429) { fatal = `blocked ${r.status}`; break; }
        const b = Buffer.from(await r.arrayBuffer());
        if (b.slice(0, 4).toString() !== '%PDF') { errs.push([type, doc, r.status, r.headers.get('content-type')]); bad++; continue; }
        fs.writeFileSync(path.join(DIR, type === 'doc' ? 'pdf' : 'pdf-img', doc + '.pdf'), b); ok++;
      } catch (e) { errs.push([type, doc, String(e.message)]); bad++; }
    }
  }));
  if (errs.length) fs.appendFileSync(path.join(DIR, 'fetch-errors.jsonl'), errs.map(e => JSON.stringify(e)).join('\n') + '\n');
  console.log(JSON.stringify({ committees: cids.length, imgListed: known.length + added.length, imgAdded: added.length, todo: todo.length, ok, bad, left: todo.length - i, fatal }));
})();
