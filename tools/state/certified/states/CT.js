'use strict';
// Connecticut: Secretary of the State, Statement of Vote (general election returns by town, certified by the Board of
// Canvassers). Town rows are summed per party line, each line is checked against the "Total"/"Totals" row the Statement
// prints for that district (and, in 2022, every town's "Total Votes Cast" against its party lines). A candidate on several
// party lines (cross-endorsement) is one candidate: votes summed, party = the line with most votes.
// 2016 (text layer in a shifted font encoding) and 2018 (scanned images) need OCR and are left out.
const { execFileSync } = require('child_process');
const { get, num, builder, write } = require('../lib');
const ST = 'CT';
const LAND = 'https://portal.ct.gov/sots/election-services/statement-of-vote-pdfs/general-elections-statement-of-vote-1922';
const FILES = {
  2020: 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/2020-sov.pdf?rev=9c36d3e7edc540c098a4340a591050d1&hash=ECC69F0C09E2EA6BE7D4D9D129B8503B',
  2022: 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/sov_2022.pdf?rev=bd44699d83014c248e5fc0fdd9f7b607&hash=1E619763C6230F03883B2126377E9D9C',
  2024: 'https://portal.ct.gov/-/media/sots/electionservices/statementofvote_pdfs/2024_statement_of_vote.pdf?rev=65d3101748fe4a4788e746a1cb651968&hash=C90841418D8BB4517705495F605CFD73',
};
const pdfText = (f, mode) => execFileSync('pdftotext', [mode, f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
const sp1 = s => String(s).replace(/\s+/g, ' ').trim();
const b = builder(ST), checks = [], sources = {}, warn = [];

// one district table: cols [{ name, party }], rows [[town, ...votes(, total cast)]], stated totals row, whether a
// "Total Votes Cast" column follows the party lines
function contest(y, k, cols, rows, tot, hasCast, src, what) {
  const n = cols.length, sums = cols.map(() => 0);
  for (const r of rows) {
    if (r.length !== n + 1 + (hasCast ? 1 : 0)) throw new Error(`${what}: row width ${r.join(' ')}`);
    let s = 0; for (let j = 0; j < n; j++) { const v = num(r[j + 1]); sums[j] += v; s += v; }
    if (hasCast) checks.push({ what: `${what} ${r[0]} party lines = stated total votes cast`, ours: s, official: num(r[n + 1]) });
  }
  if (!tot) throw new Error(what + ': no totals row');
  cols.forEach((c, j) => checks.push({ what: `${what} ${c.name} (${c.party})`, ours: sums[j], official: num(tot[j + 1]) }));
  if (hasCast) checks.push({ what: `${what} total votes cast`, ours: sums.reduce((a, v) => a + v, 0), official: num(tot[n + 1]) });
  // one candidate per name; party = the line with most votes; write-in lines are write-ins
  const byName = new Map();
  cols.forEach((c, j) => {
    const wi = /^write[ -]?in$/i.test(c.party);
    const key = wi ? '#W' + j : c.name;
    const e = byName.get(key) || { name: c.name, wi, v: 0, lines: [] }; e.v += sums[j]; e.lines.push([c.party, sums[j]]); byName.set(key, e);
  });
  for (const e of byName.values()) {
    const party = e.lines.slice().sort((a, b) => b[1] - a[1])[0][0].replace(/ Party$/, '');
    b.add({ y, ...k, name: e.name, party: e.wi ? '' : party, votes: e.v, writein: e.wi, src });
  }
  // cross-endorsed candidates whose name is spelled differently on two lines would not be merged: flag same last name
  const last = s => sp1(s).replace(/,? (Jr|Sr|II|III)\.?$/i, '').split(' ').pop().toUpperCase();
  const names = [...byName.values()].filter(e => !e.wi).map(e => e.name);
  for (let a = 0; a < names.length; a++) for (let c = a + 1; c < names.length; c++) if (last(names[a]) === last(names[c])) warn.push(`${what}: "${names[a]}" / "${names[c]}"`);
}

// ---- 2020, 2024: "Election Results for State Senator / Senatorial District N" tables ----
const words = l => [...l.matchAll(/\S+/g)].map(m => ({ t: m[0], x: m.index, e: m.index + m[0].length }));
// party labels of a header row; a label cut off by the column width ("Socialist Resurgence P") is the remainder
function labels(l) {
  const s = sp1(l).replace(/Par ty/g, 'Party').replace(/W orking/g, 'Working');
  const out = (s.match(/.*?(?:Party|Write[ -]In|Petitioning Candidate)(?= |$)/g) || []).map(x => x.trim());
  const rest = s.slice(out.join(' ').length).trim(); if (rest) out.push(rest);
  return out;
}
// split a names row into n columns. Names are usually 3+ spaces apart; where they are not, use the column geometry:
// 2020 headers are left-aligned with the party label above them, 2024 headers right-aligned with the vote column.
function splitNames(y, partyLine, nameLine, totalLine, n) {
  const seg = nameLine.trim().split(/\s{3,}/); if (y !== 2020 && seg.length === n) return seg; // 2020 has wide gaps inside names
  const ws = words(nameLine), cols = [];
  if (y === 2020) {
    const starts = []; let cur = null;
    for (const w of words(partyLine)) { if (!cur) { cur = w.x; } const s = sp1(partyLine.slice(cur, w.e)); if (/(Party|Write[ -]In|Petitioning Candidate)$/.test(s)) { starts.push(cur); cur = null; } }
    if (cur !== null) starts.push(cur);
    const out = starts.map(() => []);
    for (const w of ws) { let j = starts.length - 1; while (j > 0 && starts[j] > w.x + 3) j--; out[j].push(w.t); }
    return out.map(c => c.join(' '));
  }
  const R = words(totalLine).slice(1).map(w => w.e); let a = 0;
  for (let j = 0; j < n; j++) {
    if (j === n - 1) { cols.push(ws.slice(a)); break; }
    let best = a, bd = 1e9;
    for (let q = a; q < ws.length - (n - 1 - j); q++) { const d = Math.abs(ws[q].e - R[j]); if (d < bd) { bd = d; best = q; } }
    cols.push(ws.slice(a, best + 1)); a = best + 1;
  }
  return cols.map(c => c.map(w => w.t).join(' '));
}
for (const y of [2020, 2024]) {
  const url = FILES[y], src = { url, label: `Connecticut Secretary of the State, Statement of Vote, ${y} General Election` };
  sources[y] = [{ label: src.label, url }, { label: 'Connecticut Secretary of the State, Statement of Vote archive', url: LAND }];
  const L = pdfText(get(ST, url, `CT${y}.pdf`), y === 2020 ? '-table' : '-simple').split(/\r?\n/)
    .map(l => l.replace(/\f/g, '').replace(/^\d{1,3}(?=\s{2,})/, m => ' '.repeat(m.length))) // page numbers printed at a line start
    .filter(l => l.trim() && !/^\s*\d{1,3}\s*$/.test(l));
  for (let i = 0; i < L.length; i++) {
    const m = sp1(L[i]).match(/^(?:\d+ )?(Senatorial|Assembly) District (\d+)$/); if (!m) continue;
    const k = m[1] === 'Senatorial' ? { o: 'u', office: 'STATE SENATOR', d: m[2] } : { o: 'l', office: 'STATE REPRESENTATIVE', d: m[2] };
    const rows = []; let tot = null, totLine = null;
    for (let j = i + 3; j < L.length; j++) {
      const r = L[j].match(/^\s*(.+?)\s{2,}([\d,]+(?:\s+[\d,]+)*)\s*$/);
      if (!r || /\d/.test(r[1])) throw new Error(`${y} ${m[0]}: unparsed row ${L[j]}`);
      const row = [r[1].trim(), ...r[2].trim().split(/\s+/)];
      if (row[0] === 'Total') { tot = row; totLine = L[j]; break; }
      rows.push(row);
    }
    const n = tot.length - 1;
    const parties = labels(L[i + 1]);
    const names = splitNames(y, L[i + 1], L[i + 2], totLine, n);
    if (parties.length !== n || names.length !== n || names.some(x => !x)) throw new Error(`${y} ${m[0]}: header ${JSON.stringify([parties, names])}`);
    contest(y, k, names.map((nm, j) => ({ name: sp1(nm), party: parties[j] })), rows, tot, false, src, `${y} ${k.office} ${k.d}`);
  }
}

// ---- 2022: raw text, each column = name line(s) + party line; "Total Votes Cast" column; statewide offices ----
{
  const y = 2022, url = FILES[y], src = { url, label: 'Connecticut Secretary of the State, Statement of Vote, 2022 General Election' };
  sources[y] = [{ label: src.label, url }, { label: 'Connecticut Secretary of the State, Statement of Vote archive', url: LAND }];
  const L = pdfText(get(ST, url, 'CT2022.pdf'), '-raw').split(/\r?\n/).map(sp1);
  const GEN = 'General Election - November 8, 2022';
  // party labels: the Statement's own Party Designations page, plus the write-in line
  const pd = L.indexOf('PARTY DESIGNATIONS'), body = L.indexOf(GEN, pd);
  const PARTIES = new Set(L.slice(pd + 1, body).filter(l => l && !/^_+$|Parties|Party Designations|^\(i\.e\./.test(l)).concat(['Write In']));
  const TITLES = [[/^State Senator - District (\d+)$/, m => ({ o: 'u', office: 'STATE SENATOR', d: m[1] })], [/^State Representative - District (\d+)$/, m => ({ o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] })],
    [/^(Governor) - State of Connecticut$/, () => ({ o: 'x', office: 'GOVERNOR', d: null })], [/^(Secretary of the State) - State of Connecticut$/, () => ({ o: 'x', office: 'SECRETARY OF THE STATE', d: null })],
    [/^(Treasurer|Comptroller|Attorney General)$/, m => ({ o: 'x', office: m[1].toUpperCase(), d: null })]];
  const END = /^(Representative in Congress - District|Judge of Probate|United States Senator|Proposed Constitutional Amendment|Election Day Registration|State Senator$|State Representative$|Governor$|Secretary of the State$)/;
  let cur = null;
  const finish = () => { if (cur) contest(y, cur.k, cur.cols, cur.rows, cur.tot, true, src, `2022 ${cur.k.office}${cur.k.d ? ' ' + cur.k.d : ''}`); cur = null; };
  for (let i = body; i < L.length; i++) {
    let l = L[i]; if (!l || l === GEN || /^\d+$/.test(l) || /^\* Includes/.test(l)) continue;
    if (cur && cur.cols && !/\d/.test(l) && /^[\d,]+( [\d,]+)+$/.test(L[i + 1] || '')) l += ' ' + L[++i]; // town name and its votes split by a page break
    const t = TITLES.find(([re]) => re.test(l));
    if (t) { finish(); cur = { k: t[1](l.match(t[0])), cols: null, rows: [], tot: null }; continue; }
    if (END.test(l)) { finish(); continue; }
    if (!cur) continue;
    if (/^City\/Town/.test(l)) { // header (repeated on each page of a statewide table)
      const cols = []; let name = [], j = i, s = l.replace(/^City\/Town\s*/, '');
      for (;; s = L[++j]) {
        if (s === 'Total Votes Cast' || s === 'Total Votes') { if (s === 'Total Votes' && L[j + 1] === 'Cast') j++; break; }
        if (PARTIES.has(s)) { cols.push({ name: sp1(name.join(' ')).replace(/\s*\/.*$/, ''), party: s }); name = []; } else name.push(s);
        if (j - i > 60) throw new Error('header runaway at ' + l);
      }
      if (name.length) throw new Error(`2022 ${cur.k.office} ${cur.k.d}: header text without party line: ${name.join(' ')}`);
      if (cur.cols && JSON.stringify(cur.cols) !== JSON.stringify(cols)) throw new Error('header changed within ' + cur.k.office);
      cur.cols = cols; i = j; continue;
    }
    const r = l.match(/^(\D+?) ((?:[\d,]+ )*[\d,]+)$/);
    if (!r || !cur.cols) throw new Error(`2022 ${cur.k.office} ${cur.k.d}: unparsed line ${l}`);
    const row = [r[1], ...r[2].split(' ')];
    // statewide tables print the Totals row at the top and again at the end
    if (r[1] === 'Totals') { if (cur.tot && cur.tot.join() !== row.join()) throw new Error('two different totals rows ' + cur.k.office); cur.tot = row; } else cur.rows.push(row);
  }
  finish();
}

if (warn.length) console.log('same last name on two lines (check spelling):\n  ' + warn.join('\n  '));
write(ST, { authority: "Connecticut Secretary of the State (Statement of Vote; Board of Canvassers' certification)", sources, contests: b.contests(), checks });
