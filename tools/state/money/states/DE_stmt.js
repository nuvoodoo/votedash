'use strict';
// Runs DE_stmt.py over every cached filed-report PDF (raw/DE/pdf) in parallel, writing raw/DE/stmt/{file}.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const L = require('../lib');
const DIR = path.join(L.RAW, 'DE'), OUT = path.join(DIR, 'stmt');
fs.mkdirSync(OUT, { recursive: true });
const todo = fs.readdirSync(path.join(DIR, 'pdf')).filter(f => /\.pdf$/.test(f) && !fs.existsSync(path.join(OUT, f + '.json'))).map(f => path.join(DIR, 'pdf', f));
console.log(todo.length, 'reports to read');
const N = 10, parts = Array.from({ length: N }, () => []);
todo.forEach((f, i) => parts[i % N].push(f));
let done = 0;
parts.forEach((p, i) => {
  const lf = path.join(os.tmpdir(), `de-stmt-${i}.txt`); fs.writeFileSync(lf, p.join('\n'));
  execFile('python', ['-I', path.join(__dirname, 'DE_stmt.py'), lf, OUT], { windowsHide: true, maxBuffer: 1 << 26 }, (e, so, se) => { if (e) console.log('worker', i, 'failed', String(se).slice(-300)); if (++done === N) console.log('done'); });
});
