'use strict';
// Tennessee referendum (single-measure) committees: the Registry publishes these on tn.gov, not in the online system.
// Page: https://www.tn.gov/tref/tref-referendum-committees/tref-registered-referendum-committee.html lists, per year, every
// registered committee (measure, name, address) with a link to each filed report (PDF, Form SS-1140). Most are scans;
// each report's cover page states: 10.a balance on hand last report, 10.b total receipts, 10.c total disbursements,
// 10.d balance on hand. Scans are rendered and read with Windows OCR; every reading is checked a + b - c = d, and a reading
// that fails is replaced by a figure transcribed from the page image (raw/TN/ref-manual.json) .
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const HOST = 'https://www.tn.gov';
const PAGE = '/tref/tref-referendum-committees/tref-registered-referendum-committee.html';
const DIR = path.join(L.RAW, 'TN', 'ref');
const clean = s => String(s).replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const pause = ms => new Promise(s => setTimeout(s, ms));
const num = s => { const v = L.num(String(s).replace(/[$,\s]/g, '')); return Number.isFinite(v) ? v : null; };
const iso = s => { const d = new Date(s.replace(/\s+/g, ' ').trim() + ' UTC'); return isNaN(d) ? null : d.toISOString().slice(0, 10); };
function periodOf(label) {
  const m = /\(([^)]*)\)/.exec(label); if (!m) return [null, null];
  const parts = m[1].split(/\s*-\s*(?=[A-Za-z0-9])/).map(x => x.replace(/^\s+/, ''));
  const f = x => { const q = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(x.trim()); return q ? `${q[3]}-${q[1].padStart(2, '0')}-${q[2].padStart(2, '0')}` : iso(x); };
  return [parts[0] ? f(parts[0]) : null, parts[1] ? f(parts[1]) : null];
}
async function fetchBuf(u) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(HOST + u, { headers: { 'User-Agent': UA } }); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + u); return Buffer.from(await r.arrayBuffer()); }
    catch (e) { if (i > 4) throw e; await pause(3000 * (i + 1)); }
  }
}
// the committees, in page order: { year, measure, name, address, reports: [{ label, href, file }] }
function structure(h) {
  const a = h.indexOf('<h1>Registered'), b = h.indexOf('Related Links', a), body = h.slice(a, b > 0 ? b : undefined);
  const out = []; let year = null, measure = null, cur = null;
  for (const t of body.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>|<h3[^>]*>([\s\S]*?)<\/h3>|<p>([\s\S]*?)<\/p>/g)) {
    if (t[1] !== undefined) year = clean(t[1]);
    else if (t[2] !== undefined) { const c = clean(t[2]); if (c) measure = c; }
    else if (/href=/.test(t[3])) { if (cur) for (const x of t[3].matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) cur.reports.push({ label: clean(x[2]), href: x[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&') }); }
    else { const lines = t[3].split(/<br\s*\/?>/).map(clean).filter(Boolean); if (lines.length) { cur = { year, measure, name: lines[0], address: lines.slice(1).join(', '), reports: [] }; out.push(cur); } }
  }
  return out;
}
// the four cover-page summary figures from OCR lines
function readSummary(text) {
  const i = text.search(/SUMMARY/i), out = [];
  for (const ln of (i < 0 ? text : text.slice(i)).split('\n').slice(1)) {
    const m = /^[$\s]*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)[\s*]*$/.exec(ln) || (/[$S]\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)[\s*]*$/.exec(ln));
    if (m && !/^(10|1140|1159)$/.test(m[1])) out.push(num(m[1]));
  }
  return out.slice(0, 4);
}
const ok4 = v => v.length === 4 && v.every(x => x != null) && Math.round((v[0] + v[1] - v[2]) * 100) === Math.round(v[3] * 100);

async function load() {
  fs.mkdirSync(DIR, { recursive: true });
  const pf = path.join(DIR, '_page.html');
  const fresh = !fs.existsSync(pf) || Date.now() - fs.statSync(pf).mtimeMs > 86400e3;
  if (fresh) fs.writeFileSync(pf, await fetchBuf(PAGE));
  const committees = structure(fs.readFileSync(pf, 'utf8'));
  for (const c of committees) for (const r of c.reports) {
    r.file = path.join(DIR, decodeURIComponent(r.href.split('/').pop()).replace(/[<>:"|?*]/g, '_'));
    if (!fs.existsSync(r.file) || !fs.statSync(r.file).size) { fs.writeFileSync(r.file, await fetchBuf(encodeURI(decodeURI(r.href)))); await pause(400); }
  }
  // cover pages: render + OCR once, kept in ref-ocr.json
  const cf = path.join(L.RAW, 'TN', 'ref-ocr.json');
  const cache = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : {};
  const todo = committees.flatMap(c => c.reports).filter(r => !/Appointment of Political Treasurer/i.test(r.label) && cache[path.basename(r.file)] == null);
  const pngs = [];
  for (const r of todo) {
    const pre = path.join(DIR, '_png_' + path.basename(r.file).replace(/\W+/g, '_'));
    execFileSync('python', ['-I', path.join(__dirname, 'TN-ref-render.py'), r.file, pre, '1'], { windowsHide: true, stdio: 'ignore' });
    pngs.push([r, pre + '_1.png']);
  }
  for (let i = 0; i < pngs.length; i += 10) {
    const batch = pngs.slice(i, i + 10);
    const out = execFileSync('powershell.exe', ['-NoProfile', '-File', path.join(__dirname, 'TN-ref-ocr.ps1'), ...batch.map(x => x[1])], { windowsHide: true, maxBuffer: 1 << 26 }).toString('utf8');
    const parts = out.split(/^== /m).slice(1);
    batch.forEach(([r], k) => { cache[path.basename(r.file)] = (parts[k] || '').split('\n').slice(1).join('\n'); });
    fs.writeFileSync(cf, JSON.stringify(cache));
  }
  for (const [, p] of pngs) fs.rmSync(p, { force: true });
  const mf = path.join(L.RAW, 'TN', 'ref-manual.json'); // figures read from the page image: { file: [a,b,c,d] }
  const manual = fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf, 'utf8')) : {};
  for (const c of committees) for (const r of c.reports) {
    r.treasurer = /Appointment of Political Treasurer/i.test(r.label);
    if (r.treasurer) continue;
    const k = path.basename(r.file); [r.from, r.to] = periodOf(r.label);
    const m = manual[k], o = readSummary(cache[k] || '');
    r.sum = m || (ok4(o) ? o : null); r.source = m ? 'page image' : ok4(o) ? 'ocr' : null; r.ocr = o;
  }
  return committees;
}
module.exports = { load, ok4, PAGE, HOST };
