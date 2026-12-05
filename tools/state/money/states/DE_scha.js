'use strict';
// Runs DE_scha.py over every cached third-party-advertiser (account 04...) report PDF, writing raw/DE/scha/{file}.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');
const DIR = path.join(L.RAW, 'DE'), OUT = path.join(DIR, 'scha');
fs.mkdirSync(OUT, { recursive: true });
// the report grid's Committee Type column names the third-party advertisers (some older filings print no account number)
const todo = [];
for (const g of fs.readdirSync(path.join(DIR, 'reports')).filter(x => /^all-[1-9]\d*\.html$/.test(x))) {
  for (const tr of fs.readFileSync(path.join(DIR, 'reports', g), 'utf8').split('</tr>')) {
    const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const dl = /downloadReport\(&#39;([^&]+)&#39;/.exec(tr);
    if (td.length >= 9 && dl && /third|3rd/i.test(td[4])) todo.push(dl[1]);
  }
}
const lf = path.join(os.tmpdir(), 'de-scha.txt');
fs.writeFileSync(lf, todo.map(f => path.join(DIR, 'pdf', f)).join('\n'));
console.log(todo.length, 'third-party advertiser reports');
execFileSync('python', ['-I', path.join(__dirname, 'DE_scha.py'), lf, OUT], { stdio: 'inherit', windowsHide: true });
console.log('done', fs.readdirSync(OUT).length);
