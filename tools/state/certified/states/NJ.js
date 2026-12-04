'use strict';
// New Jersey: Department of State, Division of Elections. Regular legislative elections are in odd years; the even-year
// generals in scope carry only unexpired-term specials (sp). Source: the Division's "Official List" PDFs of general
// election results for State Senate and General Assembly, one page per contest, with each candidate's county figures,
// the candidate's Total and the contest Total. Two unexpired terms in one district (2018: LD15 and LD38 Assembly) are
// separate contests on separate pages. Checks: sum of the counties vs each candidate's stated Total; sum of the
// candidates vs the contest Total; candidates per party vs the list's "Candidate Totals for Party".
// Left out: 2024 and 2026 (no state legislative general-election results are published on the year pages; the one 2024
// legislative results link is an "unofficial" file).
const { get, pdf, builder, write, num } = require('../lib');
const { execFileSync } = require('child_process');
const st = 'NJ';
const B = 'https://www.nj.gov/state/elections/assets/pdf/election-results/';
const FILES = {
  2016: ['2016/2016-official-general-results-state-senate-18ld.pdf', '2016/2016-official-general-results-general-assembly-18-29ld.pdf'],
  2018: ['2018/2018-official-general-election-results-state-senate.pdf', '2018/2018-official-general-election-results-general-assembly.pdf'],
  2020: ['2020/2020-official-general-results-state-senate.pdf', '2020/2020-official-general-results-general-assembly.pdf'],
  2022: ['2022/2022-official-general-results-state-senate.pdf', '2022/2022-official-general-results-general-assembly.pdf'],
};
const ORD = ['', 'First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth', 'Thirteenth', 'Fourteenth', 'Fifteenth', 'Sixteenth', 'Seventeenth', 'Eighteenth', 'Nineteenth'];
const TENS = { Twenty: 20, Thirty: 30, Forty: 40 }, TENTH = { Twentieth: 20, Thirtieth: 30, Fortieth: 40 };
function ordinal(w) {
  if (ORD.includes(w)) return ORD.indexOf(w);
  if (TENTH[w]) return TENTH[w];
  const m = w.match(/^(Twenty|Thirty|Forty)-(\w+)$/); if (m && ORD.includes(m[2])) return TENS[m[1]] + ORD.indexOf(m[2]);
  throw new Error('ordinal ' + w);
}
const sp = s => String(s).replace(/\s+/g, ' ').trim();
const NUM = /^[\d,]+$/;

const b = builder(st), checks = [], sources = {};
for (const [y0, files] of Object.entries(FILES)) {
  const y = +y0;
  sources[y] = [];
  for (const rel of files) {
    const url = B + rel, f = get(st, url);
    const senate = /state-senate/.test(rel);
    const label = `${y} Official General Election Results - ${senate ? 'State Senate' : 'General Assembly'} (Official List)`;
    sources[y].push({ url, label });
    const raw = execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', windowsHide: true });
    if (!/Official List/.test(raw)) throw new Error(rel + ': not an Official List');
    const pages = raw.split('\f');
    const seen = {}, partyCount = {};
    for (const pg of pages) {
      const L = pg.split(/\r?\n/).map(sp).filter(Boolean)
        .filter(l => !/^(Tally|Slogan|County|Party|Name Address|Official List|\(w\)|\d\d\/\d\d\/\d{4}( Page \d+ of \d+)?|Page \d+ of \d+( \d\d\/\d\d\/\d{4})?)$/.test(l) && !/^Candidates for |^For (GENERAL ELECTION|1 Election)/.test(l));
      const pi = L.findIndex(l => /^Candidate Totals for Party/.test(l));
      if (pi >= 0) { for (const l of L.slice(pi + 1)) { const m = l.match(/^(.+?) (\d+)$/); if (m && !/^Total Candidates/.test(m[1])) partyCount[m[1].toUpperCase()] = +m[2]; } continue; }
      const hi = L.findIndex(l => /Legislative District:/.test(l)); if (hi < 0) continue;
      const head = L[hi] + (/Counties$/.test(L[hi]) ? '' : ' ' + L[hi + 1]);
      const d = ordinal(head.match(/^([\w-]+) Legislative District/)[1]);
      const counties = head.replace(/^.*?District:\s*/, '').replace(/\s*Counties\s*$/, '').split(' - ').map(c => c.replace(/\(part\)/, '').trim().toUpperCase());
      let i = hi + (/Counties$/.test(L[hi]) ? 1 : 2);
      const cand = []; let grand = null;
      while (i < L.length) {
        // name lines up to the address (a line or line-tail starting with a house number or P.O.)
        const nameParts = [];
        while (i < L.length && !/(^|\s)(\d+\S*|P\.O\.)\s+\S/.test(L[i]) && !/^\d/.test(L[i])) nameParts.push(L[i++]);
        if (i >= L.length) break;
        if (NUM.test(L[i]) && L[i + 1] === 'Total') { grand = num(L[i]); i += 2; continue; }
        if (NUM.test(L[i]) && !nameParts.length) { grand = num(L[i]); i++; continue; }
        const am = L[i].match(/^(.*?)\s*(?:^|\s)((?:\d+\S*|P\.O\.)\s.*)$/);
        if (am && am[1]) nameParts.push(am[1]);
        i++;
        while (i < L.length && !/, NJ \d{5}$/.test(L[i])) i++;          // the rest of the address, to the town line
        const party = L[++i]; i++;
        const vals = []; let total = null;
        for (; i < L.length; i++) {
          const t = L[i].match(/^Total ([\d,]+)$/); if (t) { total = num(t[1]); i++; break; }
          const m = L[i].match(/(?:^|\s)([\d,]+)$/); if (m) vals.push(num(m[1]));
        }
        if (total == null) throw new Error(`${rel} LD${d}: no Total for ${nameParts.join(' ')}`);
        const name = sp(nameParts.join(' ').replace(/- /g, '-').replace(/\(w\)|\*/g, ''));
        if (vals.length !== counties.length) throw new Error(`${rel} LD${d} ${name}: ${vals.length} county figures for ${counties.length} counties`);
        cand.push({ name, party, vals, total });
      }
      if (!cand.length || grand == null) throw new Error(`${rel} LD${d}: ${cand.length} candidates, total ${grand}`);
      seen[d] = (seen[d] || 0) + 1;
      const office = (senate ? 'STATE SENATE' : 'GENERAL ASSEMBLY') + (seen[d] > 1 ? ' (SECOND UNEXPIRED TERM)' : '');
      for (const c of cand) {
        const sum = c.vals.reduce((a, v) => a + v, 0);
        checks.push({ what: `${y} ${office} LD${d} ${c.name}: sum of counties vs stated Total`, ours: sum, official: c.total });
        // ballot slogans such as "REPEAL BAIL REFORM" would otherwise read as Republican
        b.add({ y, o: senate ? 'u' : 'l', office, d: String(d), sp: true, name: c.name, party: /^(Democratic|Republican)$/i.test(c.party) ? c.party : 'Other: ' + c.party, votes: sum, src: { url, label } });
        partyCount['~' + c.party.toUpperCase()] = (partyCount['~' + c.party.toUpperCase()] || 0) + 1;
      }
      checks.push({ what: `${y} ${office} LD${d}: sum of candidates vs stated contest Total`, ours: cand.reduce((a, c) => a + c.vals.reduce((x, v) => x + v, 0), 0), official: grand });
    }
    for (const [p, n] of Object.entries(partyCount)) if (!p.startsWith('~')) checks.push({ what: `${y} ${rel}: ${p} candidates vs "Candidate Totals for Party"`, ours: partyCount['~' + p] || 0, official: n });
  }
}

write(st, { authority: 'New Jersey Department of State, Division of Elections', sources, contests: b.contests(), checks });
