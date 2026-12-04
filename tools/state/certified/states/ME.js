'use strict';
// Maine: Secretary of State, Bureau of Corporations, Elections and Commissions. Results workbooks per office, municipality
// rows within each district (legislature) or county (Governor), with a stated total row per district / county / state.
const { get, xlsx, builder, write, num } = require('../lib');
const st = 'ME';
const B = 'https://www.maine.gov/sos/sites/maine.gov.sos/files/';
const FILES = [
  // [year, o, office, path, raw file name (when the URL basename collides across years), label]
  [2016, 'u', 'STATE SENATOR', 'content/assets/statesenate16corr.xlsx', null, '2016 General Election - State Senator (corrected)'],
  [2016, 'l', 'REPRESENTATIVE TO THE LEGISLATURE', 'content/assets/staterep16.xlsx', null, '2016 General Election - Representative to the Legislature'],
  [2018, 'u', 'STATE SENATOR', 'content/assets/StateSenate11-6.xlsx', null, '2018 General Election - State Senator'],
  [2018, 'l', 'REPRESENTATIVE TO THE LEGISLATURE', 'content/assets/State-Rep11-6.xlsx', null, '2018 General Election - Representative to the Legislature'],
  [2018, 'x', 'GOVERNOR', 'content/assets/governor11-6.xlsx', null, '2018 General Election - Governor'],
  [2020, 'u', 'STATE SENATOR', 'content/assets/statesenate1120.xlsx', null, '2020 General Election - State Senator'],
  [2020, 'l', 'REPRESENTATIVE TO THE LEGISLATURE', 'content/assets/replegislature1120.xlsx', null, '2020 General Election - Representative to the Legislature'],
  [2022, 'u', 'STATE SENATOR', 'inline-files/State%20Senate.xlsx', '2022-State Senate.xlsx', '2022 General Election - State Senate'],
  [2022, 'l', 'REPRESENTATIVE TO THE LEGISLATURE', 'inline-files/Rep%20to%20the%20Legislature.xlsx', '2022-Rep to the Legislature.xlsx', '2022 General Election - Rep to the Legislature'],
  [2022, 'x', 'GOVERNOR', 'inline-files/Governor.xlsx', '2022-Governor.xlsx', '2022 General Election - Governor'],
  [2024, 'u', 'STATE SENATOR', 'content/assets/State-20Senator-20FINAL.xlsx', null, '2024 General Election - State Senator FINAL'],
  [2024, 'l', 'REPRESENTATIVE TO THE LEGISLATURE', 'content/assets/Rep-20to-20the-20Legislature-20FINAL-20--20Corrected.xlsx', null, '2024 General Election - Rep to the Legislature FINAL (corrected)'],
  [2026, 'u', 'STATE SENATOR', 'inline-files/State%20Senate%20-%20FINAL.xlsx', null, '2026 General Election - State Senate FINAL'],
  [2026, 'l', 'REPRESENTATIVE TO THE LEGISLATURE', 'inline-files/Representative%20to%20the%20Legislature%20-%20FINAL.xlsx', null, '2026 General Election - Representative to the Legislature FINAL'],
  [2026, 'x', 'GOVERNOR', 'inline-files/Governor%20-%20FINAL.xlsx', null, '2026 General Election - Governor FINAL'],
];

const b = builder(st), checks = [], sources = {};
const s = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const isNum = v => typeof v === 'number' || /^\d[\d,]*$/.test(s(v));
const PARTY = /democrat|republican|green|libertarian|independent|unenrolled|unenrolld|conservative|alliance|party|^ind\.?$/i;

// columns of a header block: per column the strings stacked above the data (name, residence, party / BLANK / TBC / Others)
function columns(hdr, c0) {
  const width = Math.max(...hdr.map(r => r.length));
  const cols = [];
  for (let c = c0; c < width; c++) {
    const t = hdr.map(r => s(r[c])).filter(Boolean);
    if (!t.length) continue;
    if (t.some(x => /^blanks?$/i.test(x))) cols.push({ c, role: 'blank' });
    else if (t.some(x => /^(TBC|TOTAL VOTES CAST)$/i.test(x))) cols.push({ c, role: 'total' });
    else if (t.some(x => /^others?$/i.test(x))) cols.push({ c, role: 'writein', name: 'Others' });
    else cols.push({ c, role: 'cand', name: t[0], party: t.slice(1).find(x => PARTY.test(x)) || '' });
  }
  return cols;
}

for (const [y, o, office, p, rawName, label] of FILES) {
  const url = B + p, src = { url, label };
  (sources[y] ||= []).push({ label, url });
  const rows = Object.values(xlsx(get(st, url, rawName || undefined))).flat();
  const c0 = o === 'x' ? 2 : 3;                       // first vote column
  const hasVotes = r => r.slice(c0).some(isNum);
  const isData = r => hasVotes(r) && (o === 'x' ? (/^[A-Z]{3}$/.test(s(r[0])) || /UOCAVA/i.test(s(r[1]))) : (isNum(r[0]) || /UOCAVA/i.test(s(r[2]))));
  let hdr = [], cols = null, inData = false, dist = null, part = null, all = null, contests = 0;
  const zero = () => cols.map(() => 0);
  for (const r of rows) {
    if (isData(r)) {
      if (!inData) {                                   // first data row under a header block
        const nc = columns(hdr, c0);
        if (o === 'x' && cols) { if (nc.map(x => x.name + x.role).join() !== cols.map(x => x.name + x.role).join()) throw new Error(`${y} governor header changed`); }
        else { cols = nc; all = zero(); dist = null; }
        if (!cols.some(x => x.role === 'cand')) throw new Error(`${y} ${office}: no candidates in header ${JSON.stringify(hdr)}`);
        part = zero(); inData = true;
      }
      if (o !== 'x') {
        if (isNum(r[0])) { const d = String(num(r[0])); if (dist && dist !== d) throw new Error(`${y} ${office}: district ${dist} -> ${d} without a total row`); if (!dist) contests++; dist = d; }
        else if (!dist) throw new Error(`${y} ${office}: UOCAVA row before district`);
      }
      cols.forEach((x, i) => {
        const v = s(r[x.c]) === '' ? 0 : num(r[x.c]);
        if (!(v >= 0)) throw new Error(`${y} ${office} ${dist}: bad cell ${r[x.c]} in ${JSON.stringify(r)}`);
        part[i] += v; all[i] += v;
        if (x.role === 'cand' || x.role === 'writein') b.add({ y, o, office, d: o === 'x' ? null : dist, name: x.name, party: x.party, votes: v, writein: x.role === 'writein', src });
      });
      continue;
    }
    if (inData && hasVotes(r)) {                       // a stated total row (district total, county total or state total)
      const lab = s(r[o === 'x' ? 1 : 2]) || s(r[1]);
      const state = o === 'x' && /^(state|statewide)\s*totals?$|^total$/i.test(lab);
      const ref = state ? all : part;
      const where = o === 'x' ? (state ? 'statewide' : lab) : `district ${dist}`;
      // each candidate / Others / BLANK column against the stated total. The TBC (ballots) column is not imported and not
      // checked: the official files leave some TBC cells empty (2016 SD 24 total, 2022 Portland) and a few TBC cells do
      // not equal their own row (2020 SD 3 UOCAVA, 2020 Passadumkeag).
      cols.forEach((x, i) => {
        if (x.role === 'total') return;
        checks.push({ what: `${y} ${office} ${where} ${x.role === 'cand' ? x.name : x.role}: sum of municipalities vs stated total`, ours: ref[i], official: num(r[x.c]) });
      });
      if (o === 'x') { part = zero(); if (state) { inData = false; hdr = []; } }
      else { inData = false; hdr = []; dist = null; part = null; }
      continue;
    }
    if (r.some(v => s(v))) {                           // header text row
      if (inData && o === 'x') { inData = false; hdr = []; }  // governor files repeat the header per county
      if (inData) throw new Error(`${y} ${office} ${dist}: header text inside data without a total row: ${JSON.stringify(r)}`);
      hdr.push(r);
    }
  }
  if (o !== 'x' && (inData || dist)) throw new Error(`${y} ${office}: file ended without a total row for district ${dist}`);
  if (o !== 'x') console.error(`  ${y} ${office}: ${contests} districts`);
}

write(st, { authority: 'Maine Secretary of State, Bureau of Corporations, Elections and Commissions', sources, contests: b.contests(), checks });
