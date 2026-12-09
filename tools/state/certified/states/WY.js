'use strict';
// Wyoming: Secretary of State official results, 2016-2026, every election the SOS publishes (generals, primaries, the 2016
// House District 18 special). Each election's results page (sos.wyo.gov/Elections/Docs/{y}/{y}{General|Primary}Results.aspx)
// offers a zip of the same "Official Summary" sheets as the PDFs, as xlsx: Statewide Candidates (federal + statewide
// executive), State Senate, State House, Judicial retentions, Constitutional Amendments / Ballot Propositions. Each sheet holds
// blocks of: a contest row (one label per contest, ", Continued" when it wraps), a party row in primaries, a candidate row
// (candidates, Write-Ins, Over Votes, Under Votes), then one row per county and a Total row. Contests are built by summing the
// county rows; every candidate and write-in sum is checked against the sheet's own Total row.
// The SOS publishes no county/municipal contests (counties publish their own), so none appear here.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { get, num, unzip, xlsx, builder, write } = require('../lib');
const ST = 'WY';
const b = builder(ST), checks = [], sources = {}, notes = [];
const B = 'https://sos.wyo.gov/Elections/Docs/';
const ZIPS = {
  2016: { General: '2016/Results/General/2016_Wyoming_General_Election_Results.zip', Primary: '2016/Results/Primary/2016_Wyoming_Primary_Results.zip' },
  2018: { General: '2018/Results/General/2018_Wyoming_General_Results.zip', Primary: '2018/Results/Primary/2018_Wyoming_Primary_Results.zip' },
  2020: { General: '2020/Results/General/2020_Wyoming_General_Results.zip', Primary: '2020/Results/Primary/2020_Wyoming_Primary_Results.zip' },
  2022: { General: '2022/Results/General/2022_Wyoming_General_Results.zip', Primary: '2022/Results/Primary/2022_Wyoming_Primary_Results.zip' },
  2024: { General: '2024/Results/General/2024_Wyoming_General_Results.zip', Primary: '2024/Results/Primary/2024_Wyoming_Primary_Results.zip' },
  2026: { General: '2026/Results/General/2026_Wyoming_General_Results.zip', Primary: '2026/Results/Primary/2026_Wyoming_Primary_Results.zip' },
};
const COUNTIES = ['Albany', 'Big Horn', 'Campbell', 'Carbon', 'Converse', 'Crook', 'Fremont', 'Goshen', 'Hot Springs', 'Johnson', 'Laramie', 'Lincoln', 'Natrona', 'Niobrara', 'Park', 'Platte', 'Sheridan', 'Sublette', 'Sweetwater', 'Teton', 'Uinta', 'Washakie', 'Weston'];
const PARTY = { R: 'Republican', D: 'Democratic', L: 'Libertarian', C: 'Constitution', I: 'Independent' };
const PARTIES = /^(Republican|Democratic|Libertarian|Constitution|Independent|Green|Nonpartisan)(, Continued)?$/i;
const EXEC = /^(Governor|Secretary of State|State Auditor|State Treasurer|Superintendent of Public Instruction)$/i;
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const val = v => { const s = clean(v); return s === '-' || s === '' ? 0 : num(s); };

// what a contest label means
function contestOf(label) {
  const lines = String(label).split(/\r?\n/).map(clean).filter(Boolean);
  const head = lines[0].replace(/,\s*Continued$/i, ''), rest = lines.slice(1).join(' ');
  let m;
  if ((m = /^(House|Senate) District (\d+)$/i.exec(head))) return { o: /Senate/i.test(m[1]) ? 'u' : 'l', office: /Senate/i.test(m[1]) ? 'STATE SENATE' : 'STATE HOUSE', d: m[2] };
  if (/^United States (President|Senator|Representative)$/i.test(head)) return { o: 'f', office: head.toUpperCase(), d: null };
  if (EXEC.test(head)) return { o: 'x', office: head.toUpperCase(), d: null };
  if (/Court|Judge|Justice/i.test(head) && rest) return { o: 'c', office: head.toUpperCase(), d: rest };
  if ((m = /^(?:Statewide )?(Constitutional Amendment|Ballot Proposition|Initiative|Referendum)\s*(.*)$/i.exec(head))) return { o: 'b', office: m[1].toUpperCase(), d: [m[2], rest].filter(Boolean).join(': ') };
  throw new Error('unknown contest label ' + JSON.stringify(label));
}
// a candidate cell: "Tyler \r\nLindholm (R) " -> name + party (generals print the party letter; primaries a party row)
// a trailing "*" marks a footnote printed under the sheet (e.g. a candidate who withdrew after ballots were printed)
function candOf(cell) {
  const s = clean(String(cell).replace(/\*+/g, '')); const m = /^(.*?)\s*\(([A-Z])\)\s*\**$/.exec(s);
  return m ? { name: m[1], party: PARTY[m[2]] || m[2], star: /\*/.test(cell) } : { name: s, party: '', star: /\*/.test(cell) };
}

function sheet(rows, { y, el, primary, src, what }) {
  const isCounty = r => COUNTIES.includes(clean(r[0]));
  const isTotal = r => /^Total$/i.test(clean(r[0]));
  const isFoot = c => /^\*/.test(clean(c)) && clean(c).length > 40;
  const foot = rows.flat().filter(isFoot).map(clean), starred = []; let wd = 0;
  let start = 0, blocks = 0;
  for (let i = 0; i < rows.length; i++) {
    if (!isTotal(rows[i])) continue;
    // the county rows directly above this Total row, and the header rows above them
    let j = i - 1; while (j >= start && isCounty(rows[j])) j--;
    const county = rows.slice(j + 1, i);
    if (county.length !== 23 || county.some((r, k) => clean(r[0]) !== COUNTIES[k])) throw new Error(`${what}: block ending row ${i + 1} has ${county.length} county rows`);
    const hdr = rows.slice(start, j + 1).filter(r => r.slice(1).some(c => clean(c)) && !r.some(c => /Official Summary|Note:/i.test(c) || isFoot(c)));
    start = i + 1; blocks++;
    const candRow = hdr[hdr.length - 1];
    const partyRow = hdr.length >= 3 && hdr[hdr.length - 2].slice(1).filter(c => clean(c)).every(c => PARTIES.test(clean(c))) ? hdr[hdr.length - 2] : null;
    const contestRow = hdr[partyRow ? hdr.length - 3 : hdr.length - 2];
    if (!contestRow || hdr.length > (partyRow ? 3 : 2)) throw new Error(`${what}: block ending row ${i + 1}: ${hdr.length} header rows`);
    const total = rows[i];
    let ct = null, party = null;
    for (let c = 1; c < candRow.length; c++) {
      if (clean(contestRow[c])) {
        ct = contestOf(String(contestRow[c]).replace(/\*+(?=\s*(,\s*Continued)?\s*$)/i, '')); party = null;
        if (/\*/.test(contestRow[c]) && !/Continued/i.test(contestRow[c])) starred.push(`${ct.office}${ct.d ? ' ' + ct.d : ''}`);
      }
      if (partyRow && clean(partyRow[c])) party = clean(partyRow[c]).replace(/,\s*Continued$/i, '');
      const label = clean(candRow[c]);
      if (!label || label === '*') { // separator column (or an empty candidate slot): it must carry no votes
        if (county.some(r => val(r[c]) > 0)) throw new Error(`${what}: votes in unlabeled column ${c}`);
        continue;
      }
      if (!ct) throw new Error(`${what}: column ${c} (${label}) before any contest`);
      if (/^(Over ?Votes|Under ?Votes)$/i.test(label)) continue;
      if (primary && !party) throw new Error(`${what}: no party for column ${c} (${label})`);
      const wi = /^Write-?Ins$/i.test(label);
      const cand = ct.o === 'c' || ct.o === 'b' ? { name: label.toUpperCase(), party: '' } : candOf(candRow[c]);
      const pr = primary ? party : null;
      // a starred "Withdrawn Candidate" column: the footnote names the candidate ("*Chris Good withdrew his candidacy ...")
      if (cand.star && /^Withdrawn Candidate$/i.test(cand.name)) { const fm = foot.map(f => /^\*:?\s*(.+?) withdrew/.exec(f)).filter(Boolean)[wd++]; if (fm) cand.name = fm[1]; }
      if (cand.star) starred.push(`${cand.name} (${ct.office}${ct.d ? ' ' + ct.d : ''}${pr ? ', ' + pr : ''})`);
      let sum = 0;
      for (const r of county) {
        const v = val(r[c]); if (!(v >= 0)) throw new Error(`${what}: bad cell ${JSON.stringify(r[c])} col ${c}`);
        sum += v;
        b.add({ y, el, o: ct.o, office: ct.office, d: ct.d, primary: pr, name: wi ? 'Write-Ins' : cand.name, party: wi ? '' : (pr || cand.party), votes: v, writein: wi, src });
      }
      if (clean(total[c]) === '') notes.push({ y, text: `${el}, ${ct.office}${ct.d ? ' ' + ct.d : ''}${pr ? ' (' + pr + ')' : ''}: the Secretary of State's xlsx summary leaves ${wi ? 'the write-ins' : cand.name + '\'s'} total blank in its Total row; the county rows sum to ${sum}.` });
      checks.push({ what: `${y} ${el}: ${ct.office}${ct.d ? ' ' + ct.d : ''}${pr ? ' (' + pr + ')' : ''}: ${wi ? 'write-ins' : cand.name}`, ours: sum, official: val(total[c]) });
    }
  }
  if (starred.length || foot.length) {
    if (!starred.length || !foot.length) throw new Error(`${what}: footnote marks ${starred} vs footnotes ${foot}`);
    notes.push({ y, text: `${el}: ${starred.join('; ')}. The Secretary of State's summary notes: "${foot.map(f => f.replace(/^\*:?\s*/, '')).join(' ')}"` });
  }
  return blocks;
}

for (const [y, els] of Object.entries(ZIPS)) {
  sources[y] = [];
  for (const [kind, rel] of Object.entries(els)) {
    const url = B + rel, el = `${y} ${kind} Election`;
    const page = `${B}${y}/${y}${kind}Results.aspx`;
    sources[y].push({ label: `Wyoming Secretary of State, ${y} ${kind} Election official results (xlsx)`, url });
    const src = { url, label: `Wyoming Secretary of State, ${y} ${kind} Election Official Summaries` };
    const files = unzip(get(ST, url)).filter(f => /\.xlsx$/i.test(f) && /Summar|Amendment/i.test(path.basename(f)) && !/Total_?\s?Ballots/i.test(path.basename(f)));
    for (const f of files) {
      const wb = xlsx(f);
      for (const [name, rows] of Object.entries(wb)) {
        if (/Total Ballots|^BLANK/i.test(name)) continue; // ballots-cast counts; BLANK* are the empty templates
        const title = clean(rows.slice(0, 3).flat().find(c => /Official Summary/i.test(c)) || '');
        // the 2024 General workbook carries a stray copy of the 2022 Primary "Statewide Senate" sheet (titled "Wyoming General
        // Election - August 16, 2022", party columns); it is not part of this election
        if (title && !title.includes(y)) { console.log(`skip ${path.basename(f)} [${name}]: ${title}`); continue; }
        // likewise the 2026 Primary workbook's "Statewide Senate Even" sheet is the 2024 Primary Senate sheet re-titled (same
        // candidates: Boner, Nethercott, ...; a #REF! in place of a county); the published 2026 Primary Senate PDF summary
        // has no even-numbered regular-term districts in it
        if (y === '2026' && kind === 'Primary' && name === 'Statewide Senate Even') { console.log(`skip ${path.basename(f)} [${name}]: copy of the 2024 Primary sheet`); continue; }
        const n = sheet(rows, { y: +y, el, primary: kind === 'Primary', src, what: `${y} ${kind} ${path.basename(f)} [${name}]` });
        if (!n) console.log(`no blocks: ${path.basename(f)} [${name}]`);
      }
    }
  }
}

// 2016 special: House District 18 Republican primary re-held in Sweetwater County precinct 5-4 on August 31, 2016; the SOS
// summary (PDF only) gives the district's Republican nomination result by county
{
  const url = B + '2016/Results/Pri_Special/2016_Special_Election_HD18_R_Candidates_Summary.pdf';
  const src = { url, label: 'Wyoming Secretary of State, House District 18 Official Summary, Special Election - August 31, 2016' };
  sources[2016].push({ label: src.label, url });
  const L = execFileSync('pdftotext', ['-table', get(ST, url), '-'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(l => l.trim());
  const ih = L.findIndex(l => /Write-Ins/.test(l));
  const first = L[ih].trim().split(/\s{2,}/), last = L[ih + 1].trim().split(/\s{2,}/);
  const names = last.map((l, k) => `${first[k]} ${l}`); // first names line also carries Write-Ins / Over / Under
  const el = '2016 Special Election - August 31, 2016';
  const sums = Array(names.length + 1).fill(0);
  for (const l of L) {
    const c = COUNTIES.find(n => l.startsWith(n + ' ')); if (!c) continue;
    const t = l.slice(c.length).trim().split(/\s+/); if (t.length !== names.length + 3) throw new Error('HD18 special row ' + l);
    names.forEach((n, k) => { sums[k] += val(t[k]); b.add({ y: 2016, el, o: 'l', office: 'STATE HOUSE', d: '18', primary: 'Republican', name: n, party: 'Republican', votes: val(t[k]), src }); });
    sums[names.length] += val(t[names.length]);
    b.add({ y: 2016, el, o: 'l', office: 'STATE HOUSE', d: '18', primary: 'Republican', name: 'Write-Ins', votes: val(t[names.length]), writein: true, src });
  }
  const tot = L.find(l => /^Total\s/.test(l)).replace(/^Total/, '').trim().split(/\s+/);
  names.forEach((n, k) => checks.push({ what: `2016 ${el}: STATE HOUSE 18 (Republican): ${n}`, ours: sums[k], official: val(tot[k]) }));
  checks.push({ what: `2016 ${el}: STATE HOUSE 18 (Republican): write-ins`, ours: sums[names.length], official: val(tot[names.length]) });
  notes.push({ y: 2016, text: 'A special election was conducted in Sweetwater County on August 31, 2016 in House District 18, precinct 5-4, to determine the Republican nominee (Wyoming Secretary of State, 2016 Special Election Results). Its official summary gives the district totals by county.' });
}

// "Successful Write-Ins" (2024 and 2026 Primary): for each contest where a write-in reached the 25 votes needed to be
// nominated (W.S. 22-5-215), the write-in names as entered by voters with their counts. Published as notes; their printed
// TOTAL is checked against the sum of the names and against the contest's write-in total from the summary sheets.
const contestsNow = b.contests();
for (const y of [2024, 2026]) {
  const url = `${B}${y}/Results/Primary/${y}_Primary_Successful_Write-Ins.pdf`;
  sources[y].push({ label: `Wyoming Secretary of State, ${y} Primary Election Successful Write-Ins`, url });
  const pages = execFileSync('pdftotext', ['-table', get(ST, url, `pdf/${y}_Primary_Successful_Write-Ins.pdf`), '-'], { encoding: 'utf8', windowsHide: true }).split('\f');
  for (const page of pages) {
    const L = page.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const hi = L.findIndex(l => /Write-Ins$/.test(l) && !/^Name/.test(l)); if (hi < 0) continue;
    const m = /^(.+?) (Republican|Democratic|Libertarian|Constitution) Write-Ins$/.exec(L[hi]); if (!m) throw new Error('write-ins header ' + L[hi]);
    const ct = contestOf(m[1]), party = m[2];
    const pairs = []; let total = null;
    for (const l of L.slice(L.findIndex(l => /^Name as Entered/.test(l)) + 1)) {
      if (/^Page/.test(l)) continue;
      const cells = l.split(/\s{2,}/);
      for (let k = 0; k + 1 < cells.length; k += 2) { if (/^TOTAL$/.test(cells[k])) total = num(cells[k + 1]); else pairs.push([cells[k], num(cells[k + 1])]); }
      if (cells.length % 2) throw new Error(`${y} write-ins ${L[hi]}: odd line ${l}`);
    }
    const what = `${y} ${y} Primary Election: ${ct.office} ${ct.d} (${party})`;
    const c = contestsNow.find(c => c.y === y && c.el === `${y} Primary Election` && c.office === ct.office && c.d === ct.d && c.primary === party);
    if (!c) throw new Error('no contest for ' + what);
    checks.push({ what: `${what}: successful write-ins list, names vs TOTAL`, ours: pairs.reduce((s, p) => s + p[1], 0), official: total });
    checks.push({ what: `${what}: successful write-ins TOTAL vs summary write-ins`, ours: c.w || 0, official: total });
    notes.push({ y, text: `${y} Primary Election, ${ct.office} ${ct.d} (${party}) write-ins, names as entered by voters: ${pairs.map(p => `${p[0]} ${p[1]}`).join(', ')}; total ${total} (Wyoming Secretary of State, ${y} Primary Successful Write-Ins).` });
  }
}

write(ST, { authority: 'Wyoming Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
