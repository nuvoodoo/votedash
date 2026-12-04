'use strict';
// Kentucky: State Board of Elections (elect.ky.gov). KY elects statewide executives in odd years; even years carry the
// General Assembly. Source: the certified statewide results PDF of each year (county rows per district and a stated
// "Total Votes" row). Check: every candidate's county sum against the stated "Total Votes".
// Years left out:
//   2018, 2022: the certified statewide PDFs are scanned images with no text layer (2022: 56 of the county precinct
//     recaps are scanned images too, Butler and Larue are linked but not served, Rockcastle is a workbook).
//   2026: no statewide certification posted; the county recaps are run on different dates (election night to
//     Nov 18), come in several report layouts, and Breathitt and Rowan are not posted.
const { execFileSync } = require('child_process');
const { get, builder, write, num } = require('../lib');
const st = 'KY';
const E = 'https://elect.ky.gov';
// pdftotext in reading order (the layout mode scatters these reports' columns); warnings on stderr ignored
const raw = f => execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const b = builder(st), checks = [], sources = {};
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const ORD = '(\\d+)(?:st|nd|rd|th)';

// ---------- certified statewide PDFs ----------
const CERT = {
  2016: [`${E}/results/2010-2019/Documents/2016%20General%20Election%20Results.pdf`, 'Official 2016 General Election Results'],
  2020: [`${E}/results/2020-2029/Documents/2020%20General%20Election%20Results.pdf`, 'Official 2020 General Election Results (certified)'],
  2024: [`${E}/results/2020-2029/Documents/2024%20General%20Election%20Certification%20as%20Amended%20on%20December%209th%202024.pdf`, '2024 General Election Certification as Amended on December 9th 2024'],
};
const PARTY = /Independent|Write-In|(?:[A-Z][a-z]+ )+?Party/g;
for (const [y, [url, label]] of Object.entries(CERT)) {
  const src = { url, label }; sources[y] = [{ label, url }];
  const L = raw(get(st, url)).split(/\r?\n/).map(sp);
  let n = 0;
  for (let i = 0; i < L.length; i++) {
    const m = (L[i] === 'State Senator' || L[i] === 'State Representative') && L[i + 1] && L[i + 1].match(new RegExp(`^${ORD} (Senatorial|Representative) District$`));
    if (!m) continue;
    const o = m[2] === 'Senatorial' ? 'u' : 'l', office = o === 'u' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d = m[1];
    const head = [], rows = []; let total = null, j = i + 2;
    for (; j < L.length; j++) {
      const s = L[j];
      if (!s || /^Commonwealth of Kentucky .* General Election Results$/.test(s)) continue;
      const r = s.match(/^([A-Za-z][A-Za-z .']*?) ((?:[\d,]+ )*[\d,]+)$/);
      if (r) {
        const v = r[2].split(' ').map(num);
        if (r[1] === 'Total Votes') { total = v; break; }
        rows.push([r[1], v]); continue;
      }
      if (rows.length) throw new Error(`${y} ${office} ${d}: unexpected line inside county rows: ${s}`);
      head.push(s);
    }
    i = j;
    if (!total) throw new Error(`${y} ${office} ${d}: no Total Votes row`);
    const k = total.length;
    if (rows.some(([, v]) => v.length !== k)) throw new Error(`${y} ${office} ${d}: ragged rows`);
    const parties = head.filter(h => /^((?:[A-Z][a-z]+ )+Party|Independent|Write-In)( |$)/.test(h)).join(' ').match(PARTY) || [];
    const names = head.filter(h => !/^((?:[A-Z][a-z]+ )+Party|Independent|Write-In)( |$)/.test(h));
    if (names.length !== 2 * k) throw new Error(`${y} ${office} ${d}: ${names.length} name lines for ${k} candidates: ${JSON.stringify(head)}`);
    if (parties.length && parties.length !== k) throw new Error(`${y} ${office} ${d}: ${parties.length} parties for ${k} candidates`);
    for (let c = 0; c < k; c++) {
      const name = names[2 * c] + ' ' + names[2 * c + 1], party = parties[c] || '', wi = party === 'Write-In';
      let s = 0;
      for (const [, v] of rows) { s += v[c]; b.add({ y: +y, o, office, d, name, party: wi ? '' : party, votes: v[c], writein: wi, src }); }
      checks.push({ what: `${y} ${office} ${d} ${name}: counties vs Total Votes`, ours: s, official: total[c] });
    }
    n++;
  }
  if (!n) throw new Error(y + ': no contests found');
}

write(st, { authority: 'Kentucky State Board of Elections', sources, contests: b.contests(), checks });
