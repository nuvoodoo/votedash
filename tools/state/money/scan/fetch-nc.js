'use strict';
// Download the NCSBE scanned Disclosure Reports listed in votedash-money-raw/NC/image-only-reports.json to NC/img/{DID}.pdf.
// node fetch-nc.js [minutes]   resumable; 3 requests at a time; stops after [minutes] (default 9) so it can run in slices.
const fs = require('fs');
const path = require('path');
const RAW = 'C:/Users/russg/ClaudeCode/KinstaSites/votedash-money-raw/NC';
const OUT = path.join(RAW, 'img');
fs.mkdirSync(OUT, { recursive: true });
const list = JSON.parse(fs.readFileSync(path.join(RAW, 'image-only-reports.json'), 'utf8'));
const did = x => (/DID=(\d+)/.exec(x.img) || [])[1];
const kind = new Map(list.filter(did).map(x => [did(x), /^ViewDocumentEmail/.test(x.img) ? 'ViewDocumentEmail' : 'ViewDocumentImage']));
const todo = [...kind.keys()].filter(d => !fs.existsSync(path.join(OUT, d + '.pdf')));
const stop = Date.now() + (+process.argv[2] || 9) * 60000;
let ok = 0, bad = 0, i = 0;
const errs = [];
async function one(d) {
  const r = await fetch(`https://cf.ncsbe.gov/CFOrgLkup/${kind.get(d)}/?DID=${d}`);
  if (r.status === 403 || r.status === 429) throw Object.assign(new Error('blocked ' + r.status), { fatal: true });
  const b = Buffer.from(await r.arrayBuffer());
  if (r.status !== 200 || b.slice(0, 4).toString() !== '%PDF') { errs.push([d, r.status, r.headers.get('content-type'), b.length]); bad++; return; }
  fs.writeFileSync(path.join(OUT, d + '.pdf.part'), b); fs.renameSync(path.join(OUT, d + '.pdf.part'), path.join(OUT, d + '.pdf')); ok++;
}
(async () => {
  let fatal = null;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (i < todo.length && Date.now() < stop && !fatal) {
      const d = todo[i++];
      try { await one(d); } catch (e) { if (e.fatal) fatal = e.message; else { errs.push([d, String(e.message)]); bad++; } }
    }
  }));
  if (errs.length) fs.appendFileSync(path.join(RAW, 'img-errors.jsonl'), errs.map(e => JSON.stringify(e)).join('\n') + '\n');
  console.log(JSON.stringify({ todo: todo.length, ok, bad, left: todo.length - ok - bad, fatal }));
})();
