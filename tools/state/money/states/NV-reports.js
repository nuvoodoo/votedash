'use strict';
// Nevada: parse the report-summary pages saved from the Secretary of State's C&E Report Search (CEFDSearchUU).
// Input: votedash-money-raw/NV/reports/filers.json (every individual listed for election years 2016-2026 and every group,
// with each one's full report list) and reports_*.jsonl (one line per online-filed report: the page's summary section as text).
// Output (module): { filers, reports } where each report carries the state's own summary lines exactly as filed.
const fs = require('fs');
const path = require('path');
const { RAW } = require('../lib');
const dir = path.join(RAW, 'NV', 'reports');
const sq = s => String(s || '').replace(/\s+/g, ' ').trim();
const money = s => { const m = /^\(?-?\$?\s*([\d,]*\.?\d*)\)?$/.exec(sq(s)); if (!m || m[1] === '' || m[1] === '.') return null; return (/^\(|^-/.test(sq(s)) ? -1 : 1) * Math.round(parseFloat(m[1].replace(/,/g, '')) * 100); };
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const isoMDY = s => { const m = /^([A-Z][a-z]{2})\w* (\d{1,2}),? (\d{4})$/.exec(sq(s)); return m ? `${m[3]}-${String(MON[m[1]]).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };

function parse(txt, listName) {
  const L = txt.replace(/\r/g, '').split('\n').map(sq).filter(Boolean);
  const out = { name: null, office: null, district: null, boxes: {}, period: null, filed: null, lines: {} };
  const ni = L.indexOf('Name');
  const hs = L.indexOf('State of Nevada');
  const vals = ni > 0 ? L.slice(hs >= 0 && hs < ni ? hs + 1 : 0, ni) : [];
  [out.name, out.office, out.district] = [vals[0] || null, vals[1] || null, vals[2] || null];
  // periods: "Report #N - Due ..." / "Annual Filing - Due ..." each followed by "Period: A - B"; a checked box "[X]" alone on the line before marks the one filed.
  // Recall committee forms state their periods in words ("Report #1 — Due 48 days after Notice of Intent is Filed", "Period: From day 1 to 45 days ..."): kept as printed, no dates.
  const periods = [];
  for (let i = 0; i < L.length; i++) {
    const m = /^(Report #\d+|Annual Filing|.*Report.*) [-—] Due (.+)$/.exec(L[i]);
    const p = L[i + 1] && /^Period: (.+)$/.exec(L[i + 1]);
    if (!m || !p) continue;
    const d = /^(.+?) - (.+)$/.exec(p[1]), from = d ? isoMDY(d[1]) : null, to = d ? isoMDY(d[2]) : null;
    periods.push({ label: m[1], due: m[2], from, to, text: from && to ? null : p[1], checked: L[i - 1] === '[X]', box: L[i - 1] === '[X]' || L[i - 1] === '[ ]' });
  }
  for (const l of L) { const b = /^\[(X| )\] (.+)$/.exec(l); if (b) out.boxes[b[2]] = b[1] === 'X'; }
  out.period = periods.find(p => p.checked) || null;
  if (!out.period && !periods.some(p => p.box)) { // older form without period boxes: the report list names the report
    const n = /Report #?(\d+)/.exec(listName || ''), a = /Annual/i.test(listName || '');
    out.period = periods.find(p => n ? p.label === `Report #${n[1]}` : a && p.label === 'Annual Filing') || null;
  }
  const fi = L.indexOf('FILED'); if (fi >= 0) out.filed = isoMDY(L[fi + 1]);
  // summary lines: "N. label ... $ a $ b" (this period, cumulative) or a single amount (fund balance)
  const body = L.slice(L.findIndex(l => /^1\. /.test(l))).join(' ');
  // amounts always carry cents ("$ 1,274,387.19", "$0.00"); thresholds in the labels ("in Excess of $1000") never do
  for (const m of body.matchAll(/(?:^|\s)(\d{1,2})\. ((?:(?!\s\d{1,2}\. [A-Z]).)*?)((?:\s*\$\s*\(?-?[\d,]*\.\d{2}\)?)+)(?=\s|$)/g)) {
    const amts = [...m[3].matchAll(/\$\s*(\(?-?[\d,]*\.\d{2}\)?)/g)].map(x => money(x[1]));
    out.lines[m[1]] = { label: sq(m[2].replace(/\(See page \d+ of instruction sheet\)/g, '')), period: amts[0], cum: amts.length > 1 ? amts[1] : null };
  }
  return out;
}

function load() {
  const filers = JSON.parse(fs.readFileSync(path.join(dir, 'filers.json'), 'utf8'));
  const reports = new Map();
  for (const f of fs.readdirSync(dir).filter(f => /^reports_.*\.jsonl$/.test(f)).sort())
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) if (line.trim()) { const r = JSON.parse(line); reports.set(r.link, r); }
  return { filers, reports };
}
module.exports = { parse, load, money };
