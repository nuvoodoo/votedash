'use strict';
// Delaware CFRS: downloads every filed-report PDF listed in the cached "View Filed Reports" grid pages and caches the
// text of its first four pages (txt/{file}.txt), many at a time. DE.js reads the cached text instead of running pdftotext
// once per report.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const L = require('../lib');
const DIR = path.join(L.RAW, 'DE'), SITE = 'https://cfrs.elections.delaware.gov';
fs.mkdirSync(path.join(DIR, 'txt'), { recursive: true });
fs.mkdirSync(path.join(DIR, 'pdf'), { recursive: true });
const jobs = new Map();
for (const f of fs.readdirSync(path.join(DIR, 'reports')).filter(x => /^all-[1-9]\d*\.html$/.test(x))) {
  const h = fs.readFileSync(path.join(DIR, 'reports', f), 'utf8');
  for (const m of h.matchAll(/downloadReport\(&#39;([^&]+)&#39;,&#39;(\d+)&#39;,&#39;(\d+)&#39;\)/g)) jobs.set(m[1], { file: m[1], member: m[2], cal: m[3] });
}
const list = [...jobs.values()];
console.log(list.length, 'report files');
const run = (cmd, args) => new Promise(res => execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 28 }, (e, so) => res({ e, so })));
let i = 0, done = 0;
async function worker() {
  while (i < list.length) {
    const r = list[i++];
    const pdf = path.join(DIR, 'pdf', r.file), txt = path.join(DIR, 'txt', r.file + '.txt');
    if (fs.existsSync(txt)) { done++; continue; }
    if (!fs.existsSync(pdf) || !fs.statSync(pdf).size) {
      const tmp = pdf + '.part';
      const url = `${SITE}/Public/FiledReports?FileName=${encodeURIComponent(r.file)}&CommitteeID=${r.member}&FilingCalendarID=${r.cal}`;
      const d = await run('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', 'Mozilla/5.0', '-o', tmp, url]);
      if (d.e || !fs.existsSync(tmp) || !fs.statSync(tmp).size) { try { fs.rmSync(tmp, { force: true }); } catch (e) { } continue; }
      fs.renameSync(tmp, pdf);
    }
    const t = await run('pdftotext', ['-layout', '-f', '1', '-l', '4', pdf, '-']);
    if (!t.e) fs.writeFileSync(txt, t.so);
    if (++done % 500 === 0) console.log(done, '/', list.length);
  }
}
Promise.all(Array.from({ length: 12 }, worker)).then(() => console.log('done', done));
