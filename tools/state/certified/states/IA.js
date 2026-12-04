'use strict';
// Iowa: Secretary of State, Elections Division. "Official Canvass by County" PDFs (text layer) for 2016-2024, plus the
// "Official Canvass by County for Governor/Lt. Governor" PDFs for 2018 and 2022. Each contest page lists, per county,
// Election Day / Absentee / Total rows for every candidate, Write-In, Under Votes, Over Votes and Total, then a statewide
// (district) TOTAL. County Total rows are summed; checks: for every column (each candidate, write-in, under, over,
// total) the county sum = the stated TOTAL row; and every county row's Election Day + Absentee = its stated Total.
// Governor/Lt. Governor is a joint ticket printed as one name ("Kim Reynolds/Adam Gregg"): the Governor contest keeps
// the governor's name; no separate Lt. Governor contest (the canvass does not list Lt. Governor separately).
const { local, num, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const ST = 'IA';
const b = builder(ST), checks = [], sources = {}, removed = [];
const BASE = 'https://sos.iowa.gov/elections/pdf/';
const FILES = {
  2016: [['vd_IA_2016_official_canvass_by_county.pdf', '2016/general/canvsummary.pdf', 'Official Canvass by County']],
  2018: [['vd_IA_2018_official_canvass_by_county.pdf', '2018/general/canvsummary.pdf', 'Official Canvass by County'], ['vd_IA_2018_official_canvass_by_county_governor.pdf', '2018/general/govcanvsummary.pdf', 'Official Canvass by County for Governor/Lt. Governor']],
  2020: [['vd_IA_2020_official_canvass_by_county.pdf', '2020/general/canvsummary.pdf', 'Official Canvass by County']],
  2022: [['vd_IA_2022_official_canvass_by_county.pdf', '2022/general/canvsummary.pdf', 'Official Canvass by County'], ['vd_IA_2022_official_canvass_by_county_governor.pdf', '2022/general/govcanvsummary.pdf', 'Official Canvass by County for Governor/Lt. Governor']],
  2024: [['vd_IA_2024_official_canvass_by_county.pdf', '2024/general/canvsummary.pdf', 'Official Canvass by County']],
};
const EXEC = { 'Secretary of State': 'SECRETARY OF STATE', 'Auditor of State': 'AUDITOR OF STATE', 'Treasurer of State': 'TREASURER OF STATE', 'Secretary of Agriculture': 'SECRETARY OF AGRICULTURE', 'Attorney General': 'ATTORNEY GENERAL' };
function contestOf(t) {
  let m;
  if ((m = t.match(/^State Senator (?:Dist\.|District) 0*(\d+)$/))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = t.match(/^State (?:Rep\.|Representative) (?:Dist\.|District) 0*(\d+)$/))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  if (EXEC[t]) return { o: 'x', office: EXEC[t], d: null };
  if (/^Governor(\/| and )Lt\.? ?Lieutenant Governor$|^Governor\/Lieutenant Governor$|^Governor and Lt\. Governor$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, ticket: true };
  return null;
}

const ROW = /^(.*?)\s*(Election Day|Election|Absentee|Total)\s+((?:[\d,]+\s+)*[\d,]+)\s*$/;
for (const [y, files] of Object.entries(FILES)) {
  sources[y] = [];
  const found = new Map(); // title -> { k, src, heads, groups: [{label, ed, ab, tot}], grand }
  for (const [file, path, what] of files) {
    const url = BASE + path, src = { url, label: `Iowa Secretary of State, ${y} General Election ${what}` };
    sources[y].push({ label: src.label, url });
    const t = execFileSync('pdftotext', ['-table', '-enc', 'UTF-8', local(ST, file), '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
    for (const page of t.split('\f')) {
      const lines = page.split(/\r?\n/).map(l => l.replace(/\s+$/, ''));
      const ci = lines.findIndex(l => /CANVASS/.test(l)); if (ci < 0) continue;
      let ti = ci + 1; while (ti < lines.length && !lines[ti].trim()) ti++;
      const title = (lines[ti] || '').trim().replace(/\s+/g, ' ');
      const k = contestOf(title); if (!k) continue;
      const di = lines.findIndex((l, i) => i > ti && ROW.test(l)); if (di < 0) throw new Error(`${y} ${title}: no data rows`);
      // column starts from the first data row; header words go to the nearest column start
      const first = lines[di], m0 = first.match(ROW), off = first.length - m0[3].length - (first.length - first.replace(/\s+$/, '').length);
      const cols = [...m0[3].matchAll(/[\d,]+/g)].map(x => off + x.index);
      const heads = cols.map(() => []);
      for (const l of lines.slice(ti + 1, di)) for (const w of l.matchAll(/\S+(?: \S+)*/g)) {
        let best = 0; cols.forEach((c, j) => { if (Math.abs(c - w.index) < Math.abs(cols[best] - w.index)) best = j; });
        heads[best].push(w[0]);
      }
      const H = heads.map(h => h.join(' ').replace(/- /g, '-').trim());
      const n = H.length;
      if (!/^Write-?in$/i.test(H[n - 4]) || !/^Under Votes$/.test(H[n - 3]) || !/^Over Votes$/.test(H[n - 2]) || H[n - 1] !== 'Total') throw new Error(`${y} ${title}: header ${JSON.stringify(H)}`);
      let c = found.get(title);
      if (!c) found.set(title, c = { k, title, src, heads: H, groups: [], grand: null });
      else if (JSON.stringify(c.heads) !== JSON.stringify(H)) throw new Error(`${y} ${title}: header differs across pages ${JSON.stringify(H)} vs ${JSON.stringify(c.heads)}`);
      let g = null, last = null;
      for (const l of lines.slice(di)) {
        const m = l.match(ROW);
        if (!m) { if (/^\s*Day\s*$/.test(l) || !l.trim() || /^\s*\d+ of \d+$|Page \d+ of \d+/.test(l)) continue; if (/recount/i.test(l)) { c.note = (c.note || '') + l.trim() + ' '; continue; } if (c.grand) { c.note = (c.note || '') + l.trim() + ' '; continue; } throw new Error(`${y} ${title}: unparsed line ${l}`); }
        const vals = m[3].trim().split(/\s+/).map(num);
        if (vals.length !== n) throw new Error(`${y} ${title}: ${vals.length} values in ${l}`);
        const label = m[1].trim(), type = m[2] === 'Election' ? 'Election Day' : m[2];
        if (type === 'Election Day') { g = { label, ed: vals }; if (label !== 'TOTAL') c.groups.push(g); last = type; continue; }
        if (type === 'Absentee') { if (!g || label) throw new Error(`${y} ${title}: stray Absentee row`); g.ab = vals; last = type; continue; }
        // Total: a county's when it closes that county's Election Day/Absentee rows; otherwise the contest TOTAL
        if (last === 'Absentee' && g && g.label !== 'TOTAL' && !label) g.tot = vals;
        else { if (c.grand) throw new Error(`${y} ${title}: two TOTAL rows`); c.grand = vals; }
        last = type;
      }
    }
  }
  for (const c of found.values()) {
    const { k, title, heads, groups, grand, src } = c;
    const tag = `${y} ${title}`;
    if (!grand) throw new Error(tag + ': no TOTAL row');
    const n = heads.length, sums = heads.map(() => 0);
    for (const g of groups) {
      if (!g.ab || !g.tot) throw new Error(`${tag} ${g.label}: incomplete county rows`);
      g.tot.forEach((v, j) => { sums[j] += v; });
      checks.push({ what: `${tag} ${g.label}: Election Day + Absentee = stated Total (all columns)`, ours: g.ed.reduce((a, v, j) => a + v + g.ab[j], 0), official: g.tot.reduce((a, v) => a + v, 0) });
    }
    heads.forEach((h, j) => checks.push({ what: `${tag} ${h}: county sum = stated TOTAL`, ours: sums[j], official: grand[j] }));
    checks.push({ what: `${tag}: candidates + write-in + under + over = stated TOTAL Total`, ours: grand.slice(0, n - 1).reduce((a, v) => a + v, 0), official: grand[n - 1] });
    if (c.note) console.log('note', tag, '|', c.note.trim());
    for (let j = 0; j < n - 3; j++) {
      const wi = j === n - 4;
      let name = heads[j], party = '';
      if (!wi) {
        const p = name.lastIndexOf(',');
        if (p > 0) { party = name.slice(p + 1).trim(); name = name.slice(0, p).trim(); }
        if (k.ticket) name = name.split(/\/| and /)[0].trim();
      }
      for (const g of groups) b.add({ y: +y, o: k.o, office: k.office, d: k.d, name: wi ? 'Write-in' : name, party, votes: g.tot[j], writein: wi, src });
    }
  }
}

write(ST, { authority: 'Iowa Secretary of State', sources, contests: b.contests(), checks });
