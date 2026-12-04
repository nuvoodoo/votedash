'use strict';
// Nebraska: Secretary of State / Board of State Canvassers. The official canvass book for each general election ("Official
// Report of the Board of State Canvassers"): per contest a Total row and one row per county. Data = the Total row; check =
// sum of the county rows vs the Total row, for every candidate. 2026 is also checked against the official results site's
// district totals (electionresults.nebraska.gov, "Official Results").
// The Legislature is unicameral and nonpartisan (o:'j'); statewide executive offices are on the ballot in 2018, 2022, 2026.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { get, builder, write, num } = require('../lib');
const st = 'NE';
const D = 'https://sos.nebraska.gov/sites/default/files/doc/elections/';
const BOOKS = {
  2016: ['2016/2016-canvass-book.pdf', 'Official Results of Nebraska General Election November 8, 2016 (Revised Official Report of the Board of State Canvassers)'],
  2018: ['2018/2018-general-election-official-results.pdf', 'Official Report of the Board of State Canvassers, General Election November 6, 2018'],
  2020: ['2020/2020-General-Canvass-Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, General Election November 3, 2020'],
  2022: ['2022/2022%20General%20Canvass%20Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, General Election November 8, 2022'],
  2024: ['2024/2024%20General%20Canvass%20Book.pdf', 'The Nebraska Board of State Canvassers Official Report, General Election November 5, 2024'],
  2026: ['2026/2026_General_Canvass_Book.pdf', 'The Nebraska Board of State Canvassers Official Report, General Election November 3, 2026'],
};
const EXEC = { 'Governor and Lieutenant Governor': 'GOVERNOR', 'Secretary of State': 'SECRETARY OF STATE', 'State Treasurer': 'STATE TREASURER', 'Attorney General': 'ATTORNEY GENERAL', 'Auditor of Public Accounts': 'AUDITOR OF PUBLIC ACCOUNTS' };
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const NUMS = /^((?:[\d,]+\s*)+)$/;

// names printed on one line ("Seth Derner   Beau Ballard"): the column layout of the same text (pdftotext -table) keeps the gap
// between names wider than the gaps inside them; find a run of n cells that spells the line exactly
let TABLE = [];
function fromTable(P, n) {
  const words = P.split(' '), re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(\\s+)'));
  for (const l of TABLE) {
    const m = l.match(re); if (!m) continue;
    const gaps = m.slice(1).map((g, i) => ({ i, w: g.length })).sort((a, b) => b.w - a.w);
    if (n > 1 && gaps[n - 2].w === (gaps[n - 1] || { w: -1 }).w) continue;   // no clear widest gaps
    const cut = new Set(gaps.slice(0, n - 1).map(g => g.i)), out = []; let cur = [words[0]];
    for (let i = 1; i < words.length; i++) { if (cut.has(i - 1)) { out.push(cur.join(' ')); cur = []; } cur.push(words[i]); }
    out.push(cur.join(' '));
    return out.map(name => ({ name }));
  }
  return null;
}
// name pieces that are neither one line per candidate nor first/last-name pairs: place each piece at its horizontal position in
// the column layout of the district's block (pdftotext -table) and group the pieces into n columns of nearest position
let LEG0 = 0;
function byColumn(pieces, n, d) {
  const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hr = new RegExp(`District\\s+0*${d}(?!\\d)`);
  let r = -1; for (let i = LEG0; i < TABLE.length; i++) if (hr.test(TABLE[i])) { r = i; break; }
  if (r < 0) return null;
  const xd = TABLE[r].search(hr), nx = TABLE[r].slice(xd + 10).search(/District\s+\d/), x2 = nx >= 0 ? xd + 10 + nx : Infinity;
  const region = TABLE.slice(Math.max(0, r - 3), r + 7);
  const sub = [];
  for (const p of pieces) {
    const re = new RegExp(p.split(' ').map(esc).join('\\s+'), 'g');
    let hit = null;
    for (const l of region) { for (const m of l.matchAll(re)) if (m.index >= xd - 15 && m.index < x2 - 2) { hit = m; break; } if (hit) break; }
    if (!hit) return null;
    let x = hit.index; for (const part of hit[0].split(/(\s+)/)) { if (/^\s+$/.test(part)) { x += part.length; continue; } sub.push({ t: part, x, gap: 0 }); x += part.length; }
  }
  if (sub.length < n) return null;
  // the widest gaps first: when exactly n-1 gaps of 3+ spaces separate words on the same line, they separate the names
  for (let i = 1; i < sub.length; i++) sub[i].gap = sub[i].x - (sub[i - 1].x + sub[i - 1].t.length);
  const wide = sub.filter((s, i) => i && s.gap >= 3).length;
  if (wide === n - 1 && pieces.length === 1) {
    const out = []; let cur = [];
    for (const s of sub) { if (s.gap >= 3 && cur.length) { out.push(cur.join(' ')); cur = []; } cur.push(s.t); }
    out.push(cur.join(' ')); return out.map(name => ({ name }));
  }
  // contiguous partition of sub into n groups with the smallest total horizontal spread
  let best = null;
  const rec = (i, k, acc, cost) => {
    if (k === n) { if (i === sub.length && (!best || cost < best.cost)) best = { cost, acc }; return; }
    for (let j = i + 1; j <= sub.length - (n - k - 1); j++) { const g = sub.slice(i, j), xs = g.map(s => s.x); rec(j, k + 1, [...acc, g], cost + Math.max(...xs) - Math.min(...xs)); }
  };
  rec(0, 0, [], 0);
  return best && best.acc.map(g => ({ name: g.map(s => s.t).join(' ') }));
}
// one contest block: name pieces, Total row, county rows -> { cand: [{ name, party, total, sum }] }
function block(lines, statewide, d) {
  const ti = lines.findIndex(l => /^Total(\s+[\d,]+)+$/.test(l));
  if (ti < 0) throw new Error('no Total row in ' + JSON.stringify(lines.slice(0, 8)));
  const tot = lines[ti].split(/\s+/).slice(1).map(num), n = tot.length;
  const pieces = lines.slice(0, ti).map(l => sp(l.replace(/^(Legislative )?District \d+/i, '').replace(/^County\b/, ''))).filter(Boolean);
  let names;
  if (statewide) {                                   // "Name", "& Running Mate", "(Party)" ... "Write-In", "Scatterings"
    names = []; let cur = [];
    for (const p of pieces) {
      if (/^\(.*\)$/.test(p)) { names.push({ name: cur[0], party: p.slice(1, -1) }); cur = []; }
      else if (/^Write-In$/i.test(p)) { names.push({ name: 'Write-In Scattering', party: '' }); cur = []; }
      else if (/^Scatterings?$/i.test(p) && !cur.length) continue;
      else cur.push(p);
    }
    if (cur.length) names.push({ name: cur.join(' '), party: '' });
  } else if (pieces.length === 2 * n) names = Array.from({ length: n }, (_, i) => ({ name: pieces[2 * i] + ' ' + pieces[2 * i + 1] }));
  else if (pieces.length === n) names = pieces.map(p => ({ name: p }));
  else names = byColumn(pieces, n, d) || fromTable(pieces.join(' '), n);
  if (!names || names.length !== n) return { err: `${n} totals, name pieces ${JSON.stringify(pieces)}` };
  const sums = tot.map(() => 0); let rows = 0;
  for (const l of lines.slice(ti + 1)) {
    const m = l.match(/^([A-Za-z][A-Za-z .']*?)\s+((?:[\d,]+\s*)+)$/);
    if (!m) throw new Error('unparsed county row ' + l);
    const v = m[2].trim().split(/\s+/).map(num);
    if (v.length !== n) throw new Error(`county row with ${v.length} of ${n} columns: ${l}`);
    v.forEach((x, i) => sums[i] += x); rows++;
  }
  return { rows, cand: names.map((c, i) => ({ name: sp(c.name), party: c.party || '', total: tot[i], sum: sums[i] })) };
}

const b = builder(st), checks = [], sources = {};
for (const [y0, [p, label]] of Object.entries(BOOKS)) {
  const y = +y0, url = D + p, src = { url, label };
  sources[y] = [{ url, label }];
  const file = get(st, url, decodeURIComponent(p.split('/').pop()));
  const raw = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  TABLE = execFileSync('pdftotext', ['-table', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split(/\r?\n/);
  LEG0 = TABLE.findIndex(l => /^\s*Member\s+of\s+the\s+Legislature\s*$/.test(l));
  const L = raw.split(/\r?\n/).map(sp).map(l => l.replace(/^(Statewide|District) Total\b/, 'Total')).filter(l => l && !/^(General\s+Election\b.*)?Page \| ?\d+$/i.test(l) && !/^General Election - \w+ \d+, \d{4}( Page \| \d+)?$/.test(l));
  // sections: a heading line followed by contest blocks
  let sec = null, cur = null; const blocks = [];
  const flush = () => { if (cur) blocks.push(cur); cur = null; };
  for (let i = 0; i < L.length; i++) {
    const l = L[i];
    // a contest continued on the next page repeats its heading "(Cont.)" and its candidate header: skip to the next county row
    // (a second column of county rows on the same page repeats the "County" candidate header the same way)
    if (/\(Cont\.?\)$/i.test(l) || (/^County\b/.test(l) && cur && cur.sec === 'x')) { if (cur && cur.lines.some(x => /^Total(\s+[\d,]+)+$/.test(x))) { while (i + 1 < L.length && !/^[A-Za-z][A-Za-z .']*\s+[\d,]+(\s+[\d,]+)*$/.test(L[i + 1])) i++; } continue; }
    if (/^Member of the Legislature$/.test(l)) { flush(); sec = 'leg'; continue; }
    if (EXEC[l] && /^County\b/.test(L[i + 1] || '')) { flush(); sec = 'x'; cur = { sec, office: EXEC[l], lines: [] }; continue; }
    if (sec === 'leg' && /^(Legislative )?District \d+\b/i.test(l)) { flush(); cur = { sec, d: String(+l.match(/District (\d+)/i)[1]), sp: /(Two|2) Year Term/i.test(l), lines: [l.replace(/\s*-\s*(Two|2) Year Term.*$/i, '')] }; continue; }  // a two-year term fills a vacancy
    if (!cur) continue;
    // the end of a section: a heading that is neither a name piece nor a row (next office, "Term Length", etc.)
    if (/^(Member of|Board of|Term Length|Judicial Retention|Statewide|Representative in Congress|United States|Chief Justice|Constitutional|Initiative|Legislative Resolution|Public Service Commissioner|Nebraska State Board|Natural Resources|Community College)/.test(l) && !EXEC[l]) { flush(); sec = null; continue; }
    if (cur.sec === 'x' && EXEC[l]) { flush(); i--; continue; }
    cur.lines.push(l);
  }
  flush();
  let nb = 0;
  for (const bl of blocks) {
    // a block's county rows end where a non-row line follows them (the next block or heading)
    const ti = bl.lines.findIndex(l => /^Total(\s+[\d,]+)+$/.test(l));
    if (ti < 0) throw new Error(`${y} block without a Total row: ${JSON.stringify(bl).slice(0, 300)}`);
    let end = bl.lines.length; for (let j = ti + 1; j < bl.lines.length; j++) if (!/\s[\d,]+$/.test(bl.lines[j])) { end = j; break; }
    const r = block(bl.lines.slice(0, end), bl.sec === 'x', bl.d);
    const what = bl.sec === 'x' ? `${y} ${bl.office}` : `${y} LEGISLATURE District ${bl.d}`;
    if (r.err) throw new Error(`${what}: ${r.err}`);
    for (const c of r.cand) {
      checks.push({ what: `${what} ${c.name}: sum of ${r.rows} counties vs stated Total`, ours: c.sum, official: c.total });
      const writein = /write-?in|scatter/i.test(c.name);
      b.add({ y, o: bl.sec === 'x' ? 'x' : 'j', office: bl.sec === 'x' ? bl.office : 'MEMBER OF THE LEGISLATURE', d: bl.sec === 'x' ? null : bl.d, sp: !!bl.sp,
        name: (bl.sec === 'x' && bl.office === 'GOVERNOR' ? c.name.replace(/\s*&.*$/, '') : c.name).replace(/(\w)- (?=\w)/g, '$1-'), party: bl.sec === 'x' ? c.party : 'Nonpartisan', votes: c.total, writein, src });
    }
    nb++;
  }
  console.error(`  ${y}: ${nb} contests (${blocks.filter(x => x.sec === 'x').length} statewide)`);
}

// 2026: the official results site's district totals for the Legislature
{
  const url = 'https://electionresults.nebraska.gov/resultsSW.aspx?type=LD&map=DIST';
  sources[2026].push({ url, label: 'Official Results, General Election November 3, 2026 - Legislature (electionresults.nebraska.gov)' });
  const s = fs.readFileSync(get(st, url, '2026-leg.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  if (!/Official Results/.test(s)) throw new Error('2026 legislature page not marked Official Results');
  const ours = new Map(b.contests().filter(c => c.y === 2026 && c.o === 'j').map(c => [c.d, c]));
  let n = 0;
  for (const m of s.matchAll(/Member of the Legislature - (?:2 Year Term - )?District (\d+)(.*?)total votes ([\d,]+)/gi)) {
    const c = ours.get(String(+m[1]));
    checks.push({ what: `2026 LEGISLATURE District ${+m[1]}: canvass book total (candidates + write-ins) vs results site Total Votes`, ours: c ? c.c.reduce((a, x) => a + x[2], 0) + (c.w || 0) : null, official: num(m[3]) });
    n++;
  }
  console.error(`  2026: ${n} districts on the results site`);
}

write(st, { authority: 'Nebraska Secretary of State / Board of State Canvassers', sources, contests: b.contests(), checks });
