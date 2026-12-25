'use strict';
// Iowa: Secretary of State, Elections Division. "Official Canvass by County" PDFs (text layer) for 2016-2024, plus the
// "Official Canvass by County for Governor/Lt. Governor" PDFs for 2018 and 2022. Every contest in them ships: federal,
// legislature, statewide executive, Governor/Lt. Governor (joint ticket: the ticket's figures for both offices, with
// each office's own name), judicial retention, constitutional amendments and public measures.
// Each contest page lists, per county, Election Day / Absentee / Total rows for every choice, (Write-In,) Under Votes,
// Over Votes and Total, then the contest TOTAL. County Total rows are summed; checks: for every column the county sum =
// the stated TOTAL row; every county's Election Day + Absentee = its stated Total; candidates + write-in + under + over =
// the stated TOTAL Total.
// Column labels (candidate name, party) come from the page's header cells as pdftotext -raw emits them, one cell after
// another; retention/question pages (Yes / No) from the -table layout.
const { local, num, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const ST = 'IA';
const b = builder(ST), checks = [], sources = {}, notes = [];
const BASE = 'https://sos.iowa.gov/elections/pdf/';
const FILES = {
  2016: [['vd_IA_2016_official_canvass_by_county.pdf', '2016/general/canvsummary.pdf', 'Official Canvass by County']],
  2018: [['vd_IA_2018_official_canvass_by_county.pdf', '2018/general/canvsummary.pdf', 'Official Canvass by County'], ['vd_IA_2018_official_canvass_by_county_governor.pdf', '2018/general/govcanvsummary.pdf', 'Official Canvass by County for Governor/Lt. Governor']],
  2020: [['vd_IA_2020_official_canvass_by_county.pdf', '2020/general/canvsummary.pdf', 'Official Canvass by County']],
  2022: [['vd_IA_2022_official_canvass_by_county.pdf', '2022/general/canvsummary.pdf', 'Official Canvass by County'], ['vd_IA_2022_official_canvass_by_county_governor.pdf', '2022/general/govcanvsummary.pdf', 'Official Canvass by County for Governor/Lt. Governor']],
  2024: [['vd_IA_2024_official_canvass_by_county.pdf', '2024/general/canvsummary.pdf', 'Official Canvass by County']],
};
const sq = s => String(s).replace(/\s+/g, ' ').trim();
const EXEC = { 'Secretary of State': 'SECRETARY OF STATE', 'Auditor of State': 'AUDITOR OF STATE', 'Treasurer of State': 'TREASURER OF STATE', 'Secretary of Agriculture': 'SECRETARY OF AGRICULTURE', 'Attorney General': 'ATTORNEY GENERAL' };
// contest title as printed -> builder keys; null = not a contest (summary pages, straight-party tallies)
function contestOf(t) {
  let m;
  if (/^(Iowa Secretary of State's Office|Straight Party Voting)$/i.test(t)) return null;
  if (/^President and Vice President$/i.test(t)) return { o: 'f', office: 'PRESIDENT', d: null, ticket: 'pres' };
  if (/^(US|United States) Senator$/i.test(t)) return { o: 'f', office: 'U.S. SENATOR', d: null };
  if ((m = t.match(/^(?:US Rep\. Dist\.|United States Representative District) 0*(\d+)$/i))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: m[1] };
  if ((m = t.match(/^State Senator (?:Dist\.|District) 0*(\d+)$/))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = t.match(/^State (?:Rep\.|Representative) (?:Dist\.|District) 0*(\d+)$/))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  if (EXEC[t]) return { o: 'x', office: EXEC[t], d: null };
  if (/^Governor(\/Lieutenant Governor| and Lt\. Governor)$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, ticket: 'gov' };
  if (/(Supreme Court|Court of Appeals|District \w+ .*Judge)/i.test(t)) return { o: 'c', office: t, d: null };
  if (/^(Question \d+|Constitutional Amendment \d+)/i.test(t)) return { o: 'b', office: 'BALLOT QUESTION', d: t };
  return undefined;
}

// header cells from the -raw text of one page: [ 'Name, Party', ... ] or null if they cannot be split cleanly
const PARTY16 = /^(.*?),\s*(Party for Socialism and Liberation|New Independent Party Iowa|Legal Marijuana Now|Nominated by Petition|Iowa Green Party|(?:[A-Z][a-z]+ )*(?:Party|Independent))(?:\s|$)/;
function rawHeads(rawLines, title, ncand) {
  const L = rawLines.map(sq).filter(Boolean);
  const TAIL = /(?:^|\s)(?:Write-|Yes( No)?\b|Under Votes)/;
  const w = L.findIndex(l => TAIL.test(l) && !ROW.test(l)); if (w < 0) return null;
  const pre = L[w].slice(0, L[w].search(TAIL)).trim(); // a last candidate printed on the tail line ("Daniel Clark Write-in Under Votes ...")
  const block = [...L.slice(0, w), ...(pre ? [pre] : [])].filter(l => !/^(Page \d+ of \d+|\d+ of \d+|IOWA SECRETARY OF STATE|General Election - \d{4})$/.test(l) && !/CANVASS/.test(l) && l !== title && !ROW.test(l));
  if (!block.length) return null;
  const out = [];
  if (block.some(l => /^[A-Z]{2,5}$/.test(l))) { // 2018+: name lines, then a party-code line
    let cur = [];
    for (const l of block) { if (/^[A-Z]{2,5}$/.test(l)) { out.push({ name: sq(cur.join(' ')).replace(/,$/, ''), party: l }); cur = []; } else cur.push(l); }
    // a last candidate with no party line (none printed on the page): name only, when it is the one cell left
    if (cur.length === 1 && pre && cur[0] === pre) out.push({ name: pre, party: '' }); else if (cur.length) return null;
  } else { // 2016: "Name, Party words"
    let s = sq(block.join(' '));
    while (s) { const m = s.match(PARTY16); if (!m) return null; out.push({ name: sq(m[1]), party: m[2] }); s = s.slice(m[0].length).trim(); }
  }
  return out.length === ncand ? out : null;
}

const ROW = /^(.*?)\s*(Election Day|Election|Absentee|Total)\s+((?:[\d,]+\s+)*[\d,]+)\s*$/;
const pdfText = (f, mode) => execFileSync('pdftotext', [mode, '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split('\f');
const unknown = new Set(), countyNames = new Set(), statewideQ = {};
// one canvass-style PDF: contest pages with Election Day / Absentee / Total rows per county (or precinct) and a TOTAL
function readCanvass(y, file, src, contestOf, found) {
    const tab = pdfText(local(ST, file), '-table'), raw = pdfText(local(ST, file), '-raw');
    let prev = null;
    tab.forEach((page, pi) => {
      // the page footer can share a line with a data row: "Absentee 1,554 ... 3,239   Page 208 of 335"
      const lines = page.split(/\r?\n/).map(l => l.replace(/\s+$/, '').replace(/(\d)\s+Page\s+\d+\s+of\s+\d+$/, '$1'));
      const ci = lines.findIndex(l => /CANVASS/.test(l));
      // the title is the next line after the CANVASS line (and after a "General Election - 2020" line in county files)
      let ti = ci + 1; while (ci >= 0 && ti < lines.length && (!lines[ti].trim() || /^\s*General Election\s*-\s*\d{4}\s*$/.test(lines[ti]))) ti++;
      let title = ci < 0 ? '' : sq(lines[ti] || '');
      let k = ci < 0 ? undefined : contestOf(title);
      if (ci < 0 && !(prev && lines.some(l => ROW.test(l)))) return;
      // a continuation page that prints no title (only the header cells): the previous page's contest
      if (k === undefined && prev && lines.some(l => ROW.test(l))) { title = prev.title; k = prev.k; ti = ci; }
      if (k === undefined) { unknown.add(`${y} p${pi + 1}: ${title}`); prev = null; return; }
      if (!k) { prev = null; return; }
      prev = { title, k };
      const di = lines.findIndex((l, i) => i > ti && ROW.test(l)); if (di < 0) throw new Error(`${y} ${title}: no data rows`);
      const first = lines[di], m0 = first.match(ROW), off = first.length - m0[3].length;
      const cols = [...m0[3].matchAll(/[\d,]+/g)].map(x => off + x.index);
      // -table header cells (nearest column), used for the tail labels and for Yes/No pages
      const th = cols.map(() => []);
      for (const l of lines.slice(ti + 1, di)) for (const w of l.matchAll(/\S+(?: \S+)*/g)) {
        if (/^(Election|Day)$/.test(w[0])) continue; // the row label "Election Day" wrapped above the first data row
        let best = 0; cols.forEach((c, j) => { if (Math.abs(c - w.index) < Math.abs(cols[best] - w.index)) best = j; });
        th[best].push(w[0]);
      }
      const H = th.map(h => sq(h.join(' ')).replace(/- /g, '-'));
      const n = H.length, rawLines = raw[pi].split(/\r?\n/);
      const tailOk = /^Under ?Votes$/i.test(H[n - 3]) && /^Over ?Votes$/i.test(H[n - 2]) && H[n - 1] === 'Total';
      const hasWi = /Write-?in$/i.test(H[n - 4]) || rawLines.some(l => /^\s*Write-/.test(l));
      const ncand = n - 3 - (hasWi ? 1 : 0);
      let heads;
      if (k.o === 'b' || k.o === 'c') {
        if (!tailOk) throw new Error(`${y} ${title}: header tail ${JSON.stringify(H)}`);
        // a title that wraps onto a second line lands in the first header cell: "amendment or amendments to same? Yes"
        const wrap = H[0].match(/^(.+?)\s+(Yes)$/);
        if (wrap) { H[0] = wrap[2]; if (k.o === 'b' && !found.has(title)) k = { ...k, d: k.d + ' ' + wrap[1] }; }
        heads = H.slice(0, ncand).map(h => ({ name: h, party: '' }));
      }
      else {
        // header cells: the -raw cell sequence; else the -table cells when they read "Name, Party"
        heads = rawHeads(rawLines, title, ncand);
        // a cell with no ", Party" has no party printed in the header (some pages give it in a footnote instead)
        if (!heads && tailOk) heads = H.slice(0, ncand).map(h => { const i = h.search(/, (?!(?:Jr|Sr|II|III|IV)\b)/); return i < 0 ? { name: h, party: '' } : { name: h.slice(0, i), party: h.slice(i + 2) }; });
        if (!heads) throw new Error(`${y} ${title}: header cells not split (${JSON.stringify(H)})`);
      }
      let c = found.get(title);
      if (!c) found.set(title, c = { k, title, src, heads, hasWi, n, groups: [], grand: null, g: null, last: null, pages: [] });
      else if (JSON.stringify(c.heads) !== JSON.stringify(heads)) throw new Error(`${y} ${title}: header differs across pages ${JSON.stringify(heads)} vs ${JSON.stringify(c.heads)}`);
      c.pages.push(pi + 1);
      for (const l of lines.slice(di)) {
        const m = l.match(ROW);
        if (!m) { if (/^\s*Day\s*$/.test(l) || !l.trim() || /^\s*(Page\s+)?\d+\s+of\s+\d+$/.test(l)) continue; c.note = (c.note || '') + sq(l) + ' '; continue; }
        const vals = m[3].trim().split(/\s+/).map(num);
        if (vals.length !== n) throw new Error(`${y} ${title}: ${vals.length} values in ${l}`);
        const label = sq(m[1]), type = m[2] === 'Election' ? 'Election Day' : m[2];
        if (type === 'Election Day') { c.g = { label, ed: vals }; if (label !== 'TOTAL') c.groups.push(c.g); c.last = type; continue; }
        if (type === 'Absentee') { if (!c.g || label) throw new Error(`${y} ${title}: stray Absentee row`); c.g.ab = vals; c.last = type; continue; }
        // Total: a county's when it closes that county's Election Day/Absentee rows (also across a page break)
        if (c.last === 'Absentee' && c.g && c.g.label !== 'TOTAL' && !label) c.g.tot = vals;
        else { if (c.grand) throw new Error(`${y} ${title}: two TOTAL rows`); c.grand = vals; }
        c.last = type;
      }
    });
}
// checks and contests for one parsed contest; unit = what the row groups are (county / precinct); jur for local contests
function finish(y, c, unit = 'county', jur = null) {
    const { k, title, heads, groups, grand, src, n, hasWi } = c;
    const tag = `${y} ${jur ? jur + ' County ' : ''}${title}`;
    if (!grand) throw new Error(tag + ': no TOTAL row');
    const sums = Array(n).fill(0);
    for (const g of groups) {
      if (!g.ab || !g.tot) throw new Error(`${tag} ${g.label}: incomplete ${unit} rows`);
      g.tot.forEach((v, j) => { sums[j] += v; });
      checks.push({ what: `${tag} ${g.label}: Election Day + Absentee = stated Total (all columns, p.${c.pages.join(',')})`, ours: g.ed.reduce((a, v, j) => a + v + g.ab[j], 0), official: g.tot.reduce((a, v) => a + v, 0) });
    }
    const labels = [...heads.map(h => h.name), ...(hasWi ? ['Write-in'] : []), 'Under Votes', 'Over Votes', 'Total'];
    labels.forEach((h, j) => checks.push({ what: `${tag} ${h}: ${unit} sum = stated TOTAL`, ours: sums[j], official: grand[j] }));
    checks.push({ what: `${tag}: choices + write-in + under + over = stated TOTAL Total`, ours: grand.slice(0, n - 1).reduce((a, v) => a + v, 0), official: grand[n - 1] });
    if (c.note) notes.push({ y: +y, text: `${jur ? jur + ' County, ' : ''}${title}: the canvass prints "${c.note.trim()}"` });
    const el = `${y} General Election`, J = jur ? { jur, sp: c.sp, mag: c.mag } : {};
    heads.forEach((h, j) => {
      const votes = sums[j];
      // party from the page's own footnote: "<name> was the winner of the Republican Primary and ran as a Republican ..."
      if (!h.party && c.note) { const m = c.note.match(new RegExp(h.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' was [^.]*? ran as an? (\\w+)')); if (m) h = { ...h, party: m[1] }; }
      if (k.ticket) { // "Kim Reynolds/Adam Gregg", "Kim Reynolds and Adam Gregg", "Donald J. Trump and Michael R. Pence"
        const [top, mate] = h.name.split(/\s*\/\s*|\s+and\s+/);
        b.add({ y: +y, el, o: k.o, office: k.office, d: k.d, name: top, party: h.party, votes, src });
        if (k.ticket === 'gov' && mate) b.add({ y: +y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: mate, party: h.party, votes, src });
      } else b.add({ y: +y, el, o: k.o, office: k.office, d: k.d, ...J, name: h.name, party: h.party, votes, src });
    });
    if (hasWi) b.add({ y: +y, el, o: k.o, office: k.office, d: k.d, ...J, name: 'Write-in', votes: sums[n - 4], writein: true, src });
    if (k.ticket === 'gov' && hasWi) b.add({ y: +y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: 'Write-in', votes: sums[n - 4], writein: true, src });
}
for (const [y, files] of Object.entries(FILES)) {
  sources[y] = [];
  const found = new Map();
  for (const [file, path, what] of files) {
    const url = BASE + path, src = { url, label: `Iowa Secretary of State, ${y} General Election ${what}` };
    sources[y].push({ label: src.label, url });
    readCanvass(y, file, src, contestOf, found);
  }
  for (const c of found.values()) {
    for (const g of c.groups) countyNames.add(g.label);
    if (c.k.o === 'b') (statewideQ[y] = statewideQ[y] || []).push(String(c.k.d).toLowerCase().replace(/[^a-z0-9]/g, ''));
    finish(y, c);
  }
}
if (unknown.size) console.log('unclassified titles:', [...unknown].join(' | '));

// ---------- county and township contests: the Precinct Results by County workbooks (2018, 2020, 2022) ----------
// One sheet per contest: "Title ( N)" (N = the number to vote for, used as mag), a row of choice names, then per precinct
// Election Day / Absentee / Total Votes for each choice, and a "Total:" row. Contests the state canvass already covers
// (federal, legislature, statewide, judicial retention, statewide questions) are left to the canvass; every other contest
// ships with jur = the county. The 2016 workbooks hold only the canvass contests. Choices carry no party in these files.
// County names are spelled as the canvass prints them (matched to the file name with spaces/punctuation removed).
const STATEWIDE = /^(President|United States|US |State Senator|State Rep|Governor|Secretary of State|Auditor of State|Treasurer of State|Secretary of Agriculture|Attorney General|Supreme Court|Court of Appeals|District \w+ .*Judge|District Court|Constitutional Amendment|Straight Party)/i;
const COUNTY = new Map([...countyNames].map(n => [n.toLowerCase().replace(/[^a-z]/g, ''), n]));
const PCT = { 2018: ['xls', 'https://sos.iowa.gov/precinct-results-county-2018-general'], 2020: ['xlsx', 'https://sos.iowa.gov/precinct-results-county-2020-general'], 2022: ['xls', 'https://sos.iowa.gov/precinct-results-county-2022-general'] };
const fs = require('fs'), path = require('path');
const { RAW, xlsx, text, csv, unzip } = require('../lib');
for (const [y, [ext, landing]] of Object.entries(PCT)) {
  const label = `Iowa Secretary of State, ${y} General Election Precinct Results by County (Excel, one file per county)`;
  sources[y].push({ label, url: landing });
  const qs = statewideQ[y] || [];
  for (const f of fs.readdirSync(path.join(RAW, ST)).filter(f => new RegExp(`^vd_IA_${y}_precinct_[a-z]+\\.${ext}$`).test(f))) {
    const slug = f.match(/_precinct_([a-z]+)\./)[1], jur = COUNTY.get(slug);
    if (!jur) throw new Error(`${y} ${f}: county not in the canvass`);
    const src = { url: landing, label: `${label}: ${jur} County` };
    for (const [sn, s] of Object.entries(xlsx(local(ST, f)))) {
      if (!/^\d+$/.test(sn) || !s[0] || !s[0][0]) continue;
      const tm = sq(s[0][0]).match(/^(.*?)\s*\(\s*(\d+)\s*\)$/); if (!tm) throw new Error(`${y} ${jur} sheet ${sn}: title ${s[0][0]}`);
      const title = tm[1], mag = +tm[2];
      if (STATEWIDE.test(title)) continue;
      const qn = title.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (/^(Question|Public Question)\b/i.test(title) && qs.some(q => q.startsWith(qn.slice(0, 40)) || qn.startsWith(q.slice(0, 40)))) continue; // a statewide question
      const names = [], cols = [];
      s[1].forEach((v, j) => { if (sq(v)) { names.push(sq(v)); cols.push(j); } });
      const hdr = s[2].map(sq);
      cols.forEach(j => { if (hdr[j] !== 'Election Day' || hdr[j + 1] !== 'Absentee' || hdr[j + 2] !== 'Total Votes') throw new Error(`${y} ${jur} ${title}: header ${hdr.join('|')}`); });
      const totalCol = hdr.lastIndexOf('Total');
      const ti = s.findIndex(r => sq(r[0]) === 'Total:'); if (ti < 0) throw new Error(`${y} ${jur} ${title}: no Total: row`);
      const sums = cols.map(() => 0);
      for (const r of s.slice(3, ti)) cols.forEach((j, i) => { const v = num(r[j + 2]); if (!Number.isInteger(v)) throw new Error(`${y} ${jur} ${title}: cell ${r[j + 2]}`); sums[i] += v; });
      const T = s[ti], tag = `${y} ${jur} County ${title}`;
      // the file prints negative vote counts for some choices; lib.builder takes no negative votes, so those choices ship
      // with 0 and the printed figure is quoted in the notes
      names.forEach((n, i) => { if (sums[i] < 0) notes.push({ y: +y, text: `${jur} County, ${title}: the ${y} precinct results file prints ${sums[i]} votes for ${n} (shown here as 0).` }); });
      names.forEach((n, i) => {
        checks.push({ what: `${tag} ${n}: precinct sum = stated Total:`, ours: sums[i], official: num(T[cols[i] + 2]) });
        checks.push({ what: `${tag} ${n}: Election Day + Absentee = Total Votes (Total: row)`, ours: num(T[cols[i]]) + num(T[cols[i] + 1]), official: num(T[cols[i] + 2]) });
      });
      if (totalCol > 0) checks.push({ what: `${tag}: choices = stated Total (Total: row)`, ours: cols.reduce((a, j) => a + num(T[j + 2]), 0), official: num(T[totalCol]) });
      const isQ = /^(Public Measure|Question|Public Question|Measure)\b/i.test(title) || names.every(n => /^(Yes|No)$/i.test(n));
      const dm = !isQ && title.match(/^(.*?),?\s+(?:District|Dist\.?)\s+(\w+)$/i);
      // sp: the contest's own name says it fills a vacancy ("... - To Fill Vacancy", "Trustee Vacancy")
      const k = isQ ? { o: 'b', office: 'PUBLIC MEASURE', d: title } : { o: 'k', office: dm ? dm[1] : title, d: dm ? dm[2] : null };
      names.forEach((n, i) => b.add({ y: +y, el: `${y} General Election`, ...k, jur, sp: !isQ && /Vacanc/i.test(title), mag: isQ ? 1 : mag, name: n, votes: Math.max(0, sums[i]), writein: /^Write-?in$/i.test(n), src }));
    }
  }
}

// Scott County's 2020 file is a PDF canvass (same page layout as the state canvass, with precinct rows). Its county and
// township contests ship; the rest are in the state canvass. It does not print the number to elect.
{
  const y = 2020, url = PCT[2020][1], found = new Map();
  const src = { url, label: `Iowa Secretary of State, 2020 General Election Precinct Results by County: Scott County (PDF)` };
  readCanvass(y, 'vd_IA_2020_precinct_scott.pdf', src, t => STATEWIDE.test(t) || /^Question \d/.test(t) || /Secretary of State's office/i.test(t) ? null : { o: 'k', office: t, d: null }, found);
  for (const c of found.values()) { c.sp = /Vacanc/i.test(c.title) || undefined; finish(y, c, 'precinct', 'Scott'); }
  notes.push({ y, text: 'Scott County\'s 2020 precinct results file does not print the number of seats for its county and township contests.' });
}
if (unknown.size) console.log('unclassified titles:', [...unknown].join(' | '));

const stateTitles = { 2024: new Set(), 2026: new Set() }; // contest titles in the state-level results files
// ---------- 2024 city / school / college contests: the state results site's detail.xml (Official Results) ----------
// The 2024 state canvass prints federal, legislative, judicial and constitutional-amendment contests only; the results
// site (electionresults.iowa.gov/IA/122322, header "Official Results", last updated 12/16/2024) also carries the city,
// school-district and community-college measures and school director vacancies. Those ship from detail.xml.
// Checks: per choice, Election Day + Absentee = the stated totalVotes; per vote type, the county rows = the stated votes.
{
  const y = 2024, base = 'https://electionresults.iowa.gov/IA/122322/356043/reports/';
  const xml = text(local(ST, 'vd_IA_2024_county_detailxml/detail.xml'));
  const src = { url: base + 'detailxml.zip', label: 'Iowa Secretary of State, 2024 General Election results (Official Results), detail.xml' };
  sources[y].push({ label: src.label, url: src.url });
  const att = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"') : null; };
  for (const cm of xml.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    const title = sq(att(cm[1], 'text')), mag = +att(cm[1], 'voteFor') || 1;
    stateTitles[y].add(title);
    const pm = title.match(/^(.+?) - (Public Measure \w+)$/), dm = title.match(/^(.+? School) (Director .*)$/);
    if (!pm && !dm) { if (contestOf(title) === undefined) unknown.add(`2024 detail.xml: ${title}`); continue; } // in the canvass
    const tag = `2024 ${title}`;
    for (const ch of cm[2].matchAll(/<Choice ([^>]*)>([\s\S]*?)<\/Choice>/g)) {
      const name = sq(att(ch[1], 'text')), total = num(att(ch[1], 'totalVotes'));
      let vt = 0;
      for (const v of ch[2].matchAll(/<VoteType ([^>]*)>([\s\S]*?)<\/VoteType>/g)) {
        const tv = num(att(v[1], 'votes')); vt += tv;
        const cs = [...v[2].matchAll(/<County [^>]*votes="([\d,]+)"/g)].reduce((a, m) => a + num(m[1]), 0);
        checks.push({ what: `${tag} ${name} ${att(v[1], 'name')}: county rows = stated votes`, ours: cs, official: tv });
      }
      checks.push({ what: `${tag} ${name}: Election Day + Absentee = stated totalVotes`, ours: vt, official: total });
      const k = pm ? { o: 'b', office: 'PUBLIC MEASURE', d: pm[2], jur: pm[1], mag: 1 } : { o: 'k', office: dm[2].replace(/\s*-?\s*To Fill a Vacancy$/i, ''), d: null, jur: dm[1], sp: /Vacanc/i.test(dm[2]), mag };
      b.add({ y, el: '2024 General Election', ...k, name, votes: total, writein: /^Write-?in$/i.test(name), src });
    }
  }
  if (unknown.size) console.log('unclassified titles:', [...unknown].join(' | '));
}

// ---------- 2026 General Election: the Secretary of State's results site (Clarity ENR) ----------
// The official 2026 canvass (sos.iowa.gov) could not be fetched (HTTP 403 to automated clients; listed in need/IA.json), so
// 2026 ships from the results site's own reports. Report version 387428 = current_ver.txt as read
// on 2026-12-03. detail.txt: per contest "Title ( N)", choice names, then per county Election Day / Absentee / Total for
// each choice and a contest Total, and a "Totals:" row. summary.csv: party name and total votes per choice.
// Checks: county sum = the Totals: row; Election Day + Absentee = Total (Totals: row); choices = the Totals: Total;
// county sum = summary.csv total votes.
{
  const y = 2026, V = 387428, base = `https://results.enr.clarityelections.com/IA/127077/${V}/reports/`;
  const det = text(unzip(local(ST, `vd_IA_2026_${V}_detailtxt.zip`))[0]).split(/\r?\n/);
  const sum = csv(text(unzip(local(ST, `vd_IA_2026_${V}_summary.zip`))[0]));
  sources[y] = [{ label: 'Iowa Secretary of State, 2026 General Election results (Election Night Reporting), detail.txt', url: base + 'detailtxt.zip' }, { label: 'Iowa Secretary of State, 2026 General Election results (Election Night Reporting), summary.csv', url: base + 'summary.zip' }];
  const src = { url: base + 'summary.zip', label: 'Iowa Secretary of State, 2026 General Election results (Election Night Reporting)' };
  const S = new Map(); // "title|choice" -> { party, votes }
  for (const r of sum.slice(1)) if (r.length > 4) S.set(sq(r[1]).replace(/\s*\(Vote For \d+\)$/, '') + '|' + sq(r[2]), { party: r[3], votes: num(r[4]) });
  const unk26 = [];
  // the status is the header the results site prints for this report version ("Official Results"), as for the elections in ELX
  const status = /"header"\s*:\s*"(<div>)?Official Results/.test(text(local(ST, `vd_IA_2026_127077_${V}_electionsettings.json`))) ? 'official' : 'unofficial';
  for (let i = 0; i < det.length; i++) {
    const tm = det[i].trim().match(/^(.*?)\s*\(\s*(\d+)\s*\)$/); if (!tm) continue;
    const title = sq(tm[1]), mag = +tm[2];
    stateTitles[2026].add(title);
    const names = det[i + 1].trim().split(/\s{2,}/).map(sq), hdr = det[i + 2].trim().split(/\s{2,}/).map(sq);
    if (hdr[0] !== 'County' || hdr.length !== 3 + names.length * 3) throw new Error(`2026 ${title}: header ${hdr.join('|')}`);
    const n = names.length, sums = Array(n).fill(0);
    let j = i + 3, T = null;
    for (; j < det.length && det[j].trim(); j++) {
      const lab = sq(det[j].slice(0, 30)), v = det[j].slice(30).trim().split(/\s+/).map(num);
      if (v.length !== 2 + n * 3 || v.some(x => !Number.isInteger(x))) throw new Error(`2026 ${title}: row ${det[j]}`);
      if (lab === 'Totals:') { T = v; break; }
      names.forEach((_, c) => { sums[c] += v[1 + c * 3 + 2]; });
    }
    if (!T) throw new Error(`2026 ${title}: no Totals: row`);
    i = j;
    const tag = `2026 ${title}`;
    names.forEach((nm, c) => {
      checks.push({ what: `${tag} ${nm}: county sum = Totals: row`, ours: sums[c], official: T[1 + c * 3 + 2] });
      checks.push({ what: `${tag} ${nm}: Election Day + Absentee = Total (Totals: row)`, ours: T[1 + c * 3] + T[2 + c * 3], official: T[1 + c * 3 + 2] });
      const s = S.get(title + '|' + nm); if (!s) throw new Error(`${tag} ${nm}: not in summary.csv`);
      checks.push({ what: `${tag} ${nm}: county sum = summary.csv total votes`, ours: sums[c], official: s.votes });
    });
    checks.push({ what: `${tag}: choices = Totals: Total`, ours: names.reduce((a, _, c) => a + T[1 + c * 3 + 2], 0), official: T[T.length - 1] });
    const pm = title.match(/^(.+?) - (Public Measure \w+)$/); // city / school district / college measures
    const k = pm ? { o: 'b', office: 'PUBLIC MEASURE', d: pm[2], jur: pm[1] } : contestOf(title.replace(/ - /, ' '));
    if (k === undefined) { unk26.push(title); continue; }
    if (!k) continue;
    names.forEach((nm, c) => {
      const party = (S.get(title + '|' + nm) || {}).party || '', wi = /^Write-?in$/i.test(nm);
      if (k.ticket) {
        const [top, mate] = nm.split(/\s*\/\s*|\s+and\s+/);
        b.add({ y, el: '2026 General Election', status, o: k.o, office: k.office, d: k.d, mag, name: wi ? nm : top, party, votes: sums[c], writein: wi, src });
        if (k.ticket === 'gov') b.add({ y, el: '2026 General Election', status, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: wi ? nm : mate, party, votes: sums[c], writein: wi, src });
      } else b.add({ y, el: '2026 General Election', status, o: k.o, office: k.office, d: k.d, jur: k.jur, mag: k.o === 'b' || k.o === 'c' ? 1 : mag, name: nm, party, votes: sums[c], writein: wi, src });
    });
  }
  if (unk26.length) console.log('2026 unclassified:', unk26.join(' | '));
}

// ---------- 2024 and 2026 county, township and other local contests: the county pages of the state results site ----------
// The state results site lists each county's own results page ("participatingcounties" in electionsettings.json:
// County|election id|version|updated). Each county's detail.xml has every contest on that county's ballot by precinct.
// Contests already in the state-level files (federal, legislative, statewide, judicial retention, amendments, the
// city/school measures listed statewide) are left to those; every other contest ships with jur = the county.
// Checks: per choice and vote type, the precinct rows = the stated votes; the vote types = the stated totalVotes.
for (const [y, eid, ver, status] of [[2024, 122322, 356043, 'official'], [2026, 127077, 387428, 'unofficial']]) {
  const dir = path.join(RAW, ST, `county${y}`);
  const settings = text(local(ST, `vd_IA_${y}_${eid}_${ver}_electionsettings.json`));
  const list = settings.match(/"participatingcounties"\s*:\s*\[([^\]]*)\]/)[1].split(',').map(s => s.trim().replace(/^"|"$/g, '').split('|'));
  const att = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"') : null; };
  const missing = [];
  for (const [county, cid, cver] of list) {
    const zip = path.join(dir, county.replace(/ /g, '_') + '_detailxml.zip');
    const url = `https://results.enr.clarityelections.com/IA/${encodeURIComponent(county)}/${cid}/${cver}/reports/detailxml.zip`;
    if (!fs.existsSync(zip) || !fs.statSync(zip).size) { missing.push(county); continue; }
    const xml = text(unzip(zip).find(f => /detail\.xml$/i.test(f)));
    const src = { url, label: `Iowa Secretary of State, ${y} General Election results, ${county} County detail.xml` };
    if (!sources[y].some(s => s.url === url)) sources[y].push({ label: src.label, url });
    for (const cm of xml.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
      const title = sq(att(cm[1], 'text')), mag = +att(cm[1], 'voteFor') || 1;
      if (stateTitles[y].has(title) || STATEWIDE.test(title) || contestOf(title) !== undefined) continue;
      const tag = `${y} ${county} County ${title}`;
      const ch = [...cm[2].matchAll(/<Choice ([^>]*)>([\s\S]*?)<\/Choice>/g)];
      const names = ch.map(c => sq(att(c[1], 'text')));
      const isQ = /Public Measure|^(Question|Public Question|Measure)\b/i.test(title) || (names.length && names.every(n => /^(Yes|No)$/i.test(n)));
      const pm = title.match(/^(.+?) - (Public Measure \w+)$/);
      const dm = !isQ && title.match(/^(.*?),?\s+(?:District|Dist\.?)\s+(\w+)(?:\s+To Fill a Vacancy)?$/i);
      const vac = /Vacanc/i.test(title);
      const k = isQ ? { o: 'b', office: 'PUBLIC MEASURE', d: pm ? pm[2] : title, jur: pm ? pm[1] : county, mag: 1 }
        : { o: 'k', office: (dm ? dm[1] : title).replace(/\s*-?\s*To Fill a Vacancy$/i, ''), d: dm ? dm[2] : null, jur: county, sp: vac, mag };
      ch.forEach((c, i) => {
        const total = num(att(c[1], 'totalVotes')); let vt = 0;
        for (const v of c[2].matchAll(/<VoteType ([^>]*)>([\s\S]*?)<\/VoteType>/g)) {
          const tv = num(att(v[1], 'votes')); vt += tv;
          checks.push({ what: `${tag} ${names[i]} ${att(v[1], 'name')}: precinct rows = stated votes`, ours: [...v[2].matchAll(/<Precinct [^>]*votes="([\d,]+)"/g)].reduce((a, m) => a + num(m[1]), 0), official: tv });
        }
        checks.push({ what: `${tag} ${names[i]}: vote types = stated totalVotes`, ours: vt, official: total });
        b.add({ y, el: `${y} General Election`, status, ...k, name: names[i], votes: total, writein: /^Write-?in/i.test(names[i]), src });
      });
    }
  }
  if (missing.length) console.log(`${y} county detail files not yet downloaded:`, missing.join(', '));
}

// ---------- primaries, special elections and city-school elections: the Secretary of State's results site ----------
// Each election's detail.xml (results.enr.clarityelections.com/IA/{election id}/{report version}/reports/detailxml.zip; the same
// ids are served at electionresults.iowa.gov) lists every contest with each choice's Election Day / Absentee votes by county.
// Status is what the site's own header prints for that election ("Official Results" / "Unofficial Results"); the 2018 primary
// snapshot prints neither, so it ships as unofficial. A party primary contest is titled "Office - Rep." / "- Dem." / "- Lib."
// (2018: REP / DEM / LIB; 2020: Republican / Democratic) and ships with primary = the party's name. Specials: the election's
// own name says "Special Election" (SD35 = Senate District 35, HD 100 = House District 100), so those contests carry sp.
// Checks: per choice, Election Day + Absentee = stated totalVotes; per vote type, the county rows = the stated votes.
const ELX = [
  { y: 2018, id: 76338, ver: 207868, el: '2018 Primary Election', kind: 'primary', status: 'unofficial', note: 'The 2018 primary results snapshot on the state results site (election name "Primary Election 2018 - STATE only", timestamp 7/3/2018) prints no official/unofficial label, so it is marked unofficial; it carries state-level contests only.' },
  { y: 2019, id: 98379, ver: 235794, el: '2019 City-School Election', kind: 'local', status: 'unofficial' },
  { y: 2020, id: 103296, ver: 255539, el: '2020 Primary Election', kind: 'primary', status: 'official' },
  { y: 2023, id: 118686, ver: 324701, el: '2023 City-School Election', kind: 'local', status: 'unofficial' },
  { y: 2024, id: 121508, ver: 344769, el: '2024 Primary Election', kind: 'primary', status: 'official' },
  { y: 2025, id: 123074, ver: 356352, el: '2025 Special Election SD35', kind: 'special', status: 'unofficial', note: 'The state results site prints no official/unofficial label for the 2025 Special Election SD35 and HD 100 results, so they are marked unofficial.' },
  { y: 2025, id: 123279, ver: 356897, el: '2025 Special Election HD100', kind: 'special', status: 'unofficial' },
  { y: 2025, id: 124196, ver: 366738, el: '2025 City-School Election', kind: 'local', status: 'unofficial', note: 'In the 2025 City-School Election results file, thousands of choices print the same figure for Election Day votes, Absentee votes and the stated total; the stated totals are shown here and each such row is published as a failed check.' },
  { y: 2026, id: 126082, ver: 377216, el: '2026 Primary Election', kind: 'primary', status: 'official' },
];
const PSUF = /^(.*?) - (Rep\.|Dem\.|Lib\.|REP|DEM|LIB|Republican|Democratic|Libertarian)$/;
const PNAME = s => /^rep/i.test(s) ? 'Republican' : /^dem/i.test(s) ? 'Democratic' : 'Libertarian';
const xatt = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) : null; };
// city / school district / county / other local contest title -> builder keys
function localOf(title, names) {
  // a title as the state prints it; a few print no separator (the school or city name runs straight into the office) or a typo
  let m =title.match(/^(.+?) - (.+)$/) || title.match(/^(City of .+?)- (.+)$/) || title.match(/^(.+?) ((?:Director|Pub\w+ Measure)\b.*)$/) || title.match(/^(City of .+?) (At-Large\b.*)$/) || title.match(/^(.+? School) (.+)$/);
  if (!m) return null;
  const jur = sq(m[1]); let rest = sq(m[2]);
  const pm = rest.match(/(Pub\w+ Measure \w+)$/);
  if (pm || (names.length && names.every(n => /^(Yes|No)$/i.test(n)))) return { o: 'b', office: 'PUBLIC MEASURE', d: pm ? pm[1] : rest, jur, mag: 1 };
  const sp = /To Fill an? Vacancy/i.test(rest); rest = sq(rest.replace(/\s*-?\s*To Fill an? Vacancy/i, ' ').replace(/\s+-\s*$/, ''));
  const dm = rest.match(/^(.*?)\s+(Ward|District|Dist\.)\s+(\S+)(.*)$/);
  return dm ? { o: 'k', office: sq(dm[1] + dm[4]), d: `${dm[2] === 'Dist.' ? 'District' : dm[2]} ${dm[3]}`, jur, sp } : { o: 'k', office: rest, d: null, jur, sp };
}
for (const E of ELX) {
  const { y, id, ver, el, kind, status } = E;
  const base = `https://electionresults.iowa.gov/IA/${id}/${ver}/reports/`;
  const zip = local(ST, `vd_IA_${id}_${ver}_detailxml.zip`);
  const xml = text(unzip(zip, `vd_IA_${id}_${ver}_detailxml`).find(f => /detail\.xml$/i.test(f)));
  const src = { url: base + 'detailxml.zip', label: `Iowa Secretary of State, ${el} results (${status === 'official' ? 'Official' : 'Unofficial'} Results), detail.xml` };
  (sources[y] = sources[y] || []).push({ label: src.label, url: src.url });
  if (E.note) notes.push({ y, text: E.note });
  const seen = new Set(); let nContests = 0, unk = [];
  for (const cm of xml.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    let title = sq(xatt(cm[1], 'text')); const mag = +xatt(cm[1], 'voteFor') || 1;
    const ch = [...cm[2].matchAll(/<Choice ([^>]*)>([\s\S]*?)<\/Choice>/g)];
    const names = ch.map(c => sq(xatt(c[1], 'text')));
    let primary = null;
    const ps = kind === 'primary' && title.match(PSUF); if (ps) { title = ps[1]; primary = PNAME(ps[2]); }
    let k;
    if (kind === 'local') k = localOf(title, names);
    else {
      const t2 = title.replace(/^State Senate\b/, 'State Senator');
      k = /^Governor$/.test(t2) ? { o: 'x', office: 'GOVERNOR', d: null } : contestOf(t2);
      if (k && k.o === 'x' && t2 === 'Lieutenant Governor') k = { o: 'x', office: 'LIEUTENANT GOVERNOR', d: null };
    }
    if (!k) { unk.push(title); continue; }
    if (k.ticket) throw new Error(`${el} ${title}: joint ticket in a ${kind} file`);
    const tag = `${y} ${el.replace(/^\d{4} /, '')} ${title}${primary ? ' (' + primary + ' primary)' : ''}${k.jur ? ' [' + k.jur + ']' : ''}`;
    const dupKey = [title, primary].join('|'); if (seen.has(dupKey)) notes.push({ y, text: `${el}: the contest "${title}" is listed more than once in the results file; its choices' votes are added together under one contest.` }); seen.add(dupKey);
    nContests++;
    ch.forEach((c, i) => {
      const total = num(xatt(c[1], 'totalVotes')); let vt = 0;
      for (const v of c[2].matchAll(/<VoteType ([^>]*)>([\s\S]*?)<\/VoteType>/g)) {
        const tv = num(xatt(v[1], 'votes')); vt += tv;
        checks.push({ what: `${tag} ${names[i]} ${xatt(v[1], 'name')}: county rows = stated votes`, ours: [...v[2].matchAll(/<County [^>]*votes="([\d,]+)"/g)].reduce((a, m) => a + num(m[1]), 0), official: tv });
      }
      checks.push({ what: `${tag} ${names[i]}: Election Day + Absentee = stated totalVotes`, ours: vt, official: total });
      const wi = /^Write-?in/i.test(names[i]);
      b.add({ y, el, status, primary, ...k, sp: k.sp || kind === 'special' || undefined, mag: k.o === 'b' ? 1 : mag, name: names[i], party: xatt(c[1], 'party') || '', votes: total, writein: wi, src });
    });
  }
  if (unk.length) console.log(`${el} unclassified (${unk.length}):`, [...new Set(unk)].slice(0, 12).join(' | '));
  console.log(el, nContests, 'contests');
}

// ---------- county and other local contests in the primaries: the county pages of the state results site ----------
// Same layout as the general election county pages above (participatingcounties in electionsettings.json: County|election id|
// version|updated; each county's detail.xml has every contest on that county's primary ballot by precinct). The state-level
// contests (federal, legislative, statewide) are in the state file above; every other contest ships with jur = the county.
{
  const pfs = fs.readdirSync(path.join(RAW, ST)).filter(f => /^vd_IA_\d{4}p_\d+_\d+_electionsettings\.json$/.test(f));
  for (const sf of pfs) {
    const [, y, eid, ver] = sf.match(/^vd_IA_(\d{4})p_(\d+)_(\d+)_/);
    const E = ELX.find(e => e.y === +y && e.kind === 'primary'), status = E.status, el = E.el;
    const dir = path.join(RAW, ST, `county${y}p`);
    const settings = text(local(ST, sf));
    const list = settings.match(/"participatingcounties"\s*:\s*\[([^\]]*)\]/)[1].split(',').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean).map(s => s.split('|'));
    const missing = []; let nC = 0;
    for (const [county, cid, cver] of list) {
      const zip = path.join(dir, county.replace(/ /g, '_') + '_detailxml.zip');
      if (!fs.existsSync(zip) || !fs.statSync(zip).size) {
        // a county page that publishes no detail.xml (the state site returns 404 for it) but has summary.csv: county totals per choice
        const szip = path.join(dir, county.replace(/ /g, '_') + '_summary.zip');
        if (!fs.existsSync(szip) || !fs.statSync(szip).size) { missing.push(county); continue; }
        const surl = `https://results.enr.clarityelections.com/IA/${county.replace(/ /g, '_')}/${cid}/${cver}/reports/summary.zip`;
        const ssrc = { url: surl, label: `Iowa Secretary of State, ${el} results, ${county} County summary.csv` };
        if (!sources[y].some(s => s.url === surl)) sources[y].push({ label: ssrc.label, url: surl });
        notes.push({ y: +y, text: `${county} County's ${el} results page on the state site publishes no detail.xml; its contests ship from the page's summary.csv (county totals per choice).` });
        for (const r of csv(text(unzip(szip).find(f => /summary\.csv$/i.test(f)))).slice(1)) {
          if (r.length < 5) continue;
          const cm = sq(r[1]).match(/^(.*?)\s*\(Vote For (\d+)\)$/); let title = cm ? cm[1] : sq(r[1]); const mag = cm ? +cm[2] : 1;
          let primary = null; const ps = title.match(PSUF); if (ps) { title = ps[1]; primary = PNAME(ps[2]); }
          const t2 = title.replace(/^State Senate\b/, 'State Senator');
          if (/^Governor$/.test(t2) || contestOf(t2) !== undefined) continue;
          const dm = title.match(/^(.*?),?\s+(?:District|Dist\.?)\s+(\w+)(?:\s+To Fill an? Vacancy)?$/i);
          const k = { o: 'k', office: (dm ? dm[1] : title).replace(/\s*-?\s*To Fill an? Vacancy$/i, ''), d: dm ? 'District ' + dm[2] : null, jur: county, sp: /Vacanc/i.test(title), mag };
          b.add({ y: +y, el, status, primary, ...k, name: sq(r[2]), party: r[3] || '', votes: num(r[4]), writein: /^Write-?in/i.test(r[2]), src: ssrc });
        }
        continue;
      }
      const url = `https://results.enr.clarityelections.com/IA/${county.replace(/ /g, '_')}/${cid}/${cver}/reports/detailxml.zip`;
      const xml = text(unzip(zip).find(f => /detail\.xml$/i.test(f)));
      const src = { url, label: `Iowa Secretary of State, ${el} results, ${county} County detail.xml` };
      if (!sources[y].some(s => s.url === url)) sources[y].push({ label: src.label, url });
      for (const cm of xml.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
        let title = sq(xatt(cm[1], 'text')); const mag = +xatt(cm[1], 'voteFor') || 1;
        let primary = null; const ps = title.match(PSUF); if (ps) { title = ps[1]; primary = PNAME(ps[2]); }
        const t2 = title.replace(/^State Senate\b/, 'State Senator');
        if (/^Governor$/.test(t2) || contestOf(t2) !== undefined) continue; // a state-level contest: in the state file
        const tag = `${y} ${county} County ${title}${primary ? ' (' + primary + ' primary)' : ''}`;
        const ch = [...cm[2].matchAll(/<Choice ([^>]*)>([\s\S]*?)<\/Choice>/g)];
        const names = ch.map(c => sq(xatt(c[1], 'text')));
        const isQ = /Public Measure|^(Question|Public Question|Measure)\b/i.test(title) || (names.length && names.every(n => /^(Yes|No)$/i.test(n)));
        const dm = !isQ && title.match(/^(.*?),?\s+(?:District|Dist\.?)\s+(\w+)(?:\s+To Fill an? Vacancy)?$/i);
        const vac = /Vacanc/i.test(title);
        const k = isQ ? { o: 'b', office: 'PUBLIC MEASURE', d: title, jur: county, mag: 1 }
          : { o: 'k', office: (dm ? dm[1] : title).replace(/\s*-?\s*To Fill an? Vacancy$/i, ''), d: dm ? 'District ' + dm[2] : null, jur: county, sp: vac, mag };
        nC++;
        ch.forEach((c, i) => {
          const total = num(xatt(c[1], 'totalVotes')); let vt = 0;
          for (const v of c[2].matchAll(/<VoteType ([^>]*)>([\s\S]*?)<\/VoteType>/g)) {
            const tv = num(xatt(v[1], 'votes')); vt += tv;
            checks.push({ what: `${tag} ${names[i]} ${xatt(v[1], 'name')}: precinct rows = stated votes`, ours: [...v[2].matchAll(/<Precinct [^>]*votes="([\d,]+)"/g)].reduce((a, m) => a + num(m[1]), 0), official: tv });
          }
          checks.push({ what: `${tag} ${names[i]}: vote types = stated totalVotes`, ours: vt, official: total });
          b.add({ y: +y, el, status, primary, ...k, name: names[i], party: xatt(c[1], 'party') || '', votes: total, writein: /^Write-?in/i.test(names[i]), src });
        });
      }
    }
    console.log(`${el} county pages: ${nC} county contests;`, missing.length ? 'not downloaded: ' + missing.join(', ') : 'all 99 counties');
  }
}

write(ST, { authority: 'Iowa Secretary of State', sources, contests: b.contests(), checks, notes });
