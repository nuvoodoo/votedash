'use strict';
// Wyoming: Secretary of State "Official Summary" PDFs (State House, State Senate, Statewide Candidates), votes by county.
// Each page holds one or two districts (or one statewide office): a column per candidate, then Write-Ins, Over Votes, Under
// Votes; a row per county; a Total row. Contests are built by summing the county rows; each candidate's and the write-ins'
// sums are checked against the page's Total row.
const { execFileSync } = require('child_process');
const { get, num, builder, write } = require('../lib');
const ST = 'WY';
const b = builder(ST), checks = [], sources = {};
const B = 'https://sos.wyo.gov/Elections/Docs/';
const FILES = {
  2016: ['2016/Results/General/2016_General_Statewide_House_Candidates_Summary.pdf', '2016/Results/General/2016_General_Statewide_Senate_Candidates_Summary.pdf'],
  2018: ['2018/Results/General/2018_Statewide_House_Candidates_Summary.pdf', '2018/Results/General/2018_Statewide_Senate_Candidates_Summary.pdf', '2018/Results/General/2018_Statewide_Candidates_Summary.pdf'],
  2020: ['2020/Results/General/2020_General_Statewide_House_Candidates_Summary.pdf', '2020/Results/General/2020_General_Statewide_Senate_Candidates_Summary.pdf'],
  2022: ['2022/Results/General/2022_General_Statewide_House_Candidates_Summary.pdf', '2022/Results/General/2022_General_Statewide_Senate_Candidates_Summary.pdf', '2022/Results/General/2022_General_Statewide_Candidates_Summary.pdf'],
  2024: ['2024/Results/General/2024_General_Statewide_House_Candidates_Summary.pdf', '2024/Results/General/2024_General_Statewide_Senate_Candidates_Summary.pdf'],
  2026: ['2026/Results/General/2026_General_Statewide_House_Candidates_Summary.pdf', '2026/Results/General/2026_General_Statewide_Senate_Candidates_Summary.pdf', '2026/Results/General/2026_General_Statewide_Candidates_Summary.pdf'],
};
const COUNTIES = ['Albany', 'Big Horn', 'Campbell', 'Carbon', 'Converse', 'Crook', 'Fremont', 'Goshen', 'Hot Springs', 'Johnson', 'Laramie', 'Lincoln', 'Natrona', 'Niobrara', 'Park', 'Platte', 'Sheridan', 'Sublette', 'Sweetwater', 'Teton', 'Uinta', 'Washakie', 'Weston'];
const EXEC = /^(Governor|Secretary of State|State Auditor|State Treasurer|Superintendent of Public Instruction)$/i;
const PARTY = { R: 'Republican', D: 'Democratic', L: 'Libertarian', C: 'Constitution', I: 'Independent' };
// xpdf pdftotext -table keeps these county-by-candidate grids aligned (the -layout mode used by lib.pdf scrambles them)
const pdfTable = f => execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
const pdfRaw = f => execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
// -table occasionally splits a word with kerning gaps ("Ans elmi-Dal ton"); the content-order (-raw) text of the same page
// has it whole, so when the spaced form is not in the raw text, take the raw text's spelling
function unspace(s, raw) {
  if (!s || raw.includes(s)) return s;
  const re = new RegExp(s.replace(/\s+/g, '').split('').map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'));
  const m = raw.match(re); return m ? m[0].replace(/\s+/g, ' ') : s;
}
const val = t => t === '-' ? 0 : num(t);

for (const [y, files] of Object.entries(FILES)) {
  sources[y] = [];
  for (const rel of files) {
    const url = B + rel;
    const kind = /House/.test(rel) ? 'House' : /Senate/.test(rel) ? 'Senate' : 'Statewide';
    const src = { url, label: `Wyoming Secretary of State, ${y} General Election, Statewide ${kind === 'Statewide' ? '' : kind + ' '}Candidates Official Summary` };
    sources[y].push({ label: src.label, url });
    const pages = pdfTable(get(ST, url)).split('\f'), rawPages = pdfRaw(get(ST, url)).split('\f');
    pages.forEach((page, pi) => {
      const L = page.split(/\r?\n/);
      const ia = L.findIndex(l => /^Albany\s/.test(l)); if (ia < 0) return; // cover page
      const it = L.findIndex(l => /^Total\s/.test(l));
      const hdr = L.slice(0, ia).filter(l => l.trim() && !/Official\s+Summary|General\s+Election\s+-/.test(l));
      if (hdr.length !== 3) throw new Error(`${y} ${kind} p${pi + 1}: header has ${hdr.length} lines`);
      const [h0, h1, h2] = hdr;
      // contests on this page
      let contests;
      if (kind === 'Statewide') {
        const office = h0.trim().replace(/\s+/g, ' ');
        contests = [EXEC.test(office) ? { o: 'x', office: office.toUpperCase(), d: null } : null];
      } else {
        contests = [...h0.matchAll(/(House|Senate)\s+District\s+(\d+)/g)].map(m => ({ o: m[1] === 'Senate' ? 'u' : 'l', office: m[1] === 'Senate' ? 'STATE SENATE' : 'STATE HOUSE', d: m[2] }));
      }
      // candidates: each "(P)" marker on the last header line closes one candidate column; the first name sits above it
      const wiPos = [...h1.matchAll(/W\s*r\s*i\s*t\s*e\s*-\s*I\s*n\s*s/g)].map(m => m.index);
      if (wiPos.length !== contests.length) throw new Error(`${y} ${kind} p${pi + 1}: ${wiPos.length} write-in columns for ${contests.length} contests`);
      // (some pages print "Over Votes"/"Under Votes" on two lines, so "Votes Votes" can precede a last name)
      const cands = []; let prevEnd = 0;
      for (const m of h2.matchAll(/\(([A-Z])\)/g)) {
        let seg = h2.slice(prevEnd, m.index); const hv = seg.match(/^(\s*Votes)*/)[0].length; seg = ' '.repeat(hv) + seg.slice(hv);
        const start = prevEnd + seg.search(/\S/);
        cands.push({ start, last: seg.trim().replace(/\*$/, ''), party: PARTY[m[1]] || m[1], k: wiPos.filter(p => p < start).length });
        prevEnd = m.index + m[0].length;
      }
      const hdrEnds = [...h1.matchAll(/\bU\s*n\s*d\s*e\s*r(\s*V\s*o\s*t\s*e\s*s|v\s*o\s*t\s*e\s*s)?\b/g)].map(m => m.index + m[0].length);
      cands.forEach((c, j) => {
        const end = Math.min(j + 1 < cands.length ? cands[j + 1].start : Infinity, wiPos[c.k]);
        const from = Math.max(j ? cands[j - 1].start + 1 : 0, c.start - 3, ...hdrEnds.filter(e => e <= c.start));
        c.name = [h1.slice(from, end), c.last].map(s => unspace(s.trim(), rawPages[pi] || '')).join(' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',');
      });
      // column layout: for each contest, its candidates then Write-Ins, Over, Under
      const cols = [];
      contests.forEach((ct, k) => { cands.filter(c => c.k === k).forEach(c => cols.push({ k, c })); cols.push({ k, wi: true }, { k, skip: 'over' }, { k, skip: 'under' }); });
      const tokens = l => l.replace(/^(Total|[A-Z][a-z]+( [A-Z][a-z]+)?)/, '').trim().split(/\s+/).filter(Boolean);
      const tot = tokens(L[it]);
      if (tot.length !== cols.length) throw new Error(`${y} ${kind} p${pi + 1}: total row has ${tot.length} cells, expected ${cols.length}`);
      const rows = L.slice(ia, it).filter(l => l.trim());
      const names = rows.map(l => COUNTIES.find(c => l.startsWith(c + ' ')));
      if (rows.length !== 23 || names.some((n, i) => n !== COUNTIES[i])) throw new Error(`${y} ${kind} p${pi + 1}: county rows ${names}`);
      const sums = cols.map(() => 0);
      rows.forEach((l, ri) => {
        let t = l.slice(names[ri].length).trim().split(/\s+/).filter(Boolean);
        // a few all-dash rows (county outside the district) lose a dash in the PDF text; they carry no votes
        if (t.length !== cols.length) { if (t.every(x => x === '-')) t = cols.map(() => '-'); else throw new Error(`${y} ${kind} p${pi + 1} ${names[ri]}: ${t.length} cells, expected ${cols.length}`); }
        t.forEach((x, i) => {
          const col = cols[i], ct = contests[col.k]; sums[i] += val(x);
          if (!ct || col.skip) return;
          b.add({ y: +y, o: ct.o, office: ct.office, d: ct.d, name: col.wi ? 'Write-Ins' : col.c.name, party: col.wi ? '' : col.c.party, votes: val(x), writein: !!col.wi, src });
        });
      });
      cols.forEach((col, i) => {
        const ct = contests[col.k]; if (!ct) return;
        checks.push({ what: `${y} ${ct.office}${ct.d ? ' ' + ct.d : ''}: ${col.wi ? 'write-ins' : col.skip || col.c.name}`, ours: sums[i], official: val(tot[i]) });
      });
    });
  }
}

write(ST, { authority: 'Wyoming Secretary of State, Elections Division', sources, contests: b.contests(), checks });
