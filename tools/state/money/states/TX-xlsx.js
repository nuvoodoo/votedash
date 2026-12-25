'use strict';
// Minimal .xlsx reader (first worksheet) for the TEC's published filer lists (PacList.xlsx, LEG_List.xlsx, CTA_Office_Sought.xlsx).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');
const col = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

// returns rows (arrays of strings, '' for blank cells); the first row is the header
function readXlsx(file) {
  const dir = file.replace(/\.xlsx$/i, '') + '.unz';
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'xl/worksheets/sheet1.xml'))) execFileSync('tar.exe', ['-xf', file, '-C', dir], { windowsHide: true });
  const sstF = path.join(dir, 'xl/sharedStrings.xml');
  const sst = fs.existsSync(sstF) ? [...fs.readFileSync(sstF, 'utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join(''))) : [];
  const xml = fs.readFileSync(path.join(dir, 'xl/worksheets/sheet1.xml'), 'utf8');
  const rows = [];
  for (const rm of xml.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const t = /t="(\w+)"/.exec(cm[2]), body = cm[3] || '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body);
      let val = '';
      if (t && t[1] === 's') val = v ? sst[Number(v[1])] : '';
      else if (t && t[1] === 'inlineStr') val = unesc([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
      else if (v) val = unesc(v[1]);
      row[col(cm[1])] = (val || '').trim();
    }
    for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = '';
    rows.push(row);
  }
  return rows;
}
module.exports = { readXlsx };
