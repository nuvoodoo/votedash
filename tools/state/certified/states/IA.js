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
  const w = L.findIndex(l => /^Write-|^Yes( No)?\b|^Under Votes/.test(l)); if (w < 0) return null;
  const block = L.slice(0, w).filter(l => !/^(Page \d+ of \d+|\d+ of \d+|IOWA SECRETARY OF STATE)$/.test(l) && !/CANVASS/.test(l) && l !== title && !ROW.test(l));
  if (!block.length) return null;
  const out = [];
  if (block.some(l => /^[A-Z]{2,5}$/.test(l))) { // 2018+: name lines, then a party-code line
    let cur = [];
    for (const l of block) { if (/^[A-Z]{2,5}$/.test(l)) { out.push({ name: sq(cur.join(' ')).replace(/,$/, ''), party: l }); cur = []; } else cur.push(l); }
    if (cur.length) return null;
  } else { // 2016: "Name, Party words"
    let s = sq(block.join(' '));
    while (s) { const m = s.match(PARTY16); if (!m) return null; out.push({ name: sq(m[1]), party: m[2] }); s = s.slice(m[0].length).trim(); }
  }
  return out.length === ncand ? out : null;
}

const ROW = /^(.*?)\s*(Election Day|Election|Absentee|Total)\s+((?:[\d,]+\s+)*[\d,]+)\s*$/;
const pdfText = (f, mode) => execFileSync('pdftotext', [mode, '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split('\f');
const unknown = new Set();
for (const [y, files] of Object.entries(FILES)) {
  sources[y] = [];
  const found = new Map();
  for (const [file, path, what] of files) {
    const url = BASE + path, src = { url, label: `Iowa Secretary of State, ${y} General Election ${what}` };
    sources[y].push({ label: src.label, url });
    const tab = pdfText(local(ST, file), '-table'), raw = pdfText(local(ST, file), '-raw');
    let prev = null;
    tab.forEach((page, pi) => {
      const lines = page.split(/\r?\n/).map(l => l.replace(/\s+$/, ''));
      const ci = lines.findIndex(l => /CANVASS/.test(l)); if (ci < 0) return;
      let ti = ci + 1; while (ti < lines.length && !lines[ti].trim()) ti++;
      let title = sq(lines[ti] || '');
      let k = contestOf(title);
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
        let best = 0; cols.forEach((c, j) => { if (Math.abs(c - w.index) < Math.abs(cols[best] - w.index)) best = j; });
        th[best].push(w[0]);
      }
      const H = th.map(h => sq(h.join(' ')).replace(/- /g, '-'));
      const n = H.length, rawLines = raw[pi].split(/\r?\n/);
      const tailOk = H[n - 3] === 'Under Votes' && H[n - 2] === 'Over Votes' && H[n - 1] === 'Total';
      const hasWi = /Write-?in$/i.test(H[n - 4]) || rawLines.some(l => /^\s*Write-/.test(l));
      const ncand = n - 3 - (hasWi ? 1 : 0);
      let heads;
      if (k.o === 'b' || k.o === 'c') { if (!tailOk) throw new Error(`${y} ${title}: header tail ${JSON.stringify(H)}`); heads = H.slice(0, ncand).map(h => ({ name: h, party: '' })); }
      else {
        // header cells: the -raw cell sequence; else the -table cells when they read "Name, Party"
        heads = rawHeads(rawLines, title, ncand);
        if (!heads && tailOk && H.slice(0, ncand).every(h => /^.+?, .+$/.test(h))) heads = H.slice(0, ncand).map(h => { const i = h.search(/, (?!(?:Jr|Sr|II|III|IV)\b)/); return { name: h.slice(0, i), party: h.slice(i + 2) }; });
        // no party in the header (the page prints it in a footnote instead)
        if (!heads && tailOk && H.slice(0, ncand).every(h => !/,/.test(h))) heads = H.slice(0, ncand).map(h => ({ name: h, party: '' }));
        if (!heads) throw new Error(`${y} ${title}: header cells not split (${JSON.stringify(H)})`);
      }
      let c = found.get(title);
      if (!c) found.set(title, c = { k, title, src, heads, hasWi, n, groups: [], grand: null, g: null, last: null, pages: [] });
      else if (JSON.stringify(c.heads) !== JSON.stringify(heads)) throw new Error(`${y} ${title}: header differs across pages ${JSON.stringify(heads)} vs ${JSON.stringify(c.heads)}`);
      c.pages.push(pi + 1);
      for (const l of lines.slice(di)) {
        const m = l.match(ROW);
        if (!m) { if (/^\s*Day\s*$/.test(l) || !l.trim() || /^\s*\d+ of \d+$|Page \d+ of \d+/.test(l)) continue; c.note = (c.note || '') + sq(l) + ' '; continue; }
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
  for (const c of found.values()) {
    const { k, title, heads, groups, grand, src, n, hasWi } = c;
    const tag = `${y} ${title}`;
    if (!grand) throw new Error(tag + ': no TOTAL row');
    const sums = Array(n).fill(0);
    for (const g of groups) {
      if (!g.ab || !g.tot) throw new Error(`${tag} ${g.label}: incomplete county rows`);
      g.tot.forEach((v, j) => { sums[j] += v; });
      checks.push({ what: `${tag} ${g.label}: Election Day + Absentee = stated Total (all columns, p.${c.pages.join(',')})`, ours: g.ed.reduce((a, v, j) => a + v + g.ab[j], 0), official: g.tot.reduce((a, v) => a + v, 0) });
    }
    const labels = [...heads.map(h => h.name), ...(hasWi ? ['Write-in'] : []), 'Under Votes', 'Over Votes', 'Total'];
    labels.forEach((h, j) => checks.push({ what: `${tag} ${h}: county sum = stated TOTAL`, ours: sums[j], official: grand[j] }));
    checks.push({ what: `${tag}: choices + write-in + under + over = stated TOTAL Total`, ours: grand.slice(0, n - 1).reduce((a, v) => a + v, 0), official: grand[n - 1] });
    if (c.note) notes.push({ y: +y, text: `${title}: the canvass prints "${c.note.trim()}"` });
    const el = `${y} General Election`;
    heads.forEach((h, j) => {
      const votes = sums[j];
      // party from the page's own footnote: "<name> was the winner of the Republican Primary and ran as a Republican ..."
      if (!h.party && c.note) { const m = c.note.match(new RegExp(h.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' was [^.]*? ran as an? (\\w+)')); if (m) h = { ...h, party: m[1] }; }
      if (k.ticket) { // "Kim Reynolds/Adam Gregg", "Kim Reynolds and Adam Gregg", "Donald J. Trump and Michael R. Pence"
        const [top, mate] = h.name.split(/\s*\/\s*|\s+and\s+/);
        b.add({ y: +y, el, o: k.o, office: k.office, d: k.d, name: top, party: h.party, votes, src });
        if (k.ticket === 'gov' && mate) b.add({ y: +y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: mate, party: h.party, votes, src });
      } else b.add({ y: +y, el, o: k.o, office: k.office, d: k.d, name: h.name, party: h.party, votes, src });
    });
    if (hasWi) b.add({ y: +y, el, o: k.o, office: k.office, d: k.d, name: 'Write-in', votes: sums[n - 4], writein: true, src });
    if (k.ticket === 'gov' && hasWi) b.add({ y: +y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: 'Write-in', votes: sums[n - 4], writein: true, src });
  }
}
if (unknown.size) console.log('unclassified titles:', [...unknown].join(' | '));

write(ST, { authority: 'Iowa Secretary of State', sources, contests: b.contests(), checks, notes });
