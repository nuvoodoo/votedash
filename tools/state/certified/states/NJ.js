'use strict';
// New Jersey: Department of State, Division of Elections. The Division publishes, per election, an "Official List" PDF
// per office (President, U.S. Senate, House of Representatives, Governor, State Senate, General Assembly) with each
// candidate's county figures, the candidate's Total and the contest Total, a "Candidate Totals for Party" page, and a
// "Public Question Results" PDF per statewide question (Yes / No by county with a Total). Regular legislative elections
// are in odd years (2017 and 2021: Senate and Assembly; 2019: Assembly); the even-year legislative contests are
// unexpired-term specials (the year pages list them as "General Election Results: Special ..."; 2019 State Senate LD1
// is an unexpired term per the Division's 2019 "Notice of Available Offices"). Two unexpired terms in one district
// (2018: LD15 Assembly) are separate pages of the list and ship as separate contests.
// Text comes from PyMuPDF (NJ-pdf.py) with each piece's position: the columns (Name / Address / Party / County / Slogan /
// Tally) are read from each page's header, and PyMuPDF decodes the 2016 presidential list's embedded font, whose digits
// poppler drops.
// Checks: sum of the counties vs each candidate's stated Total; sum of the candidates vs the contest Total; candidates
// per party vs "Candidate Totals for Party"; questions' county sums vs the stated Totals; and the Division's municipal
// breakdowns of the special/legislative contests (COUNTY TOTAL rows) vs the Official List's candidate Totals.
// Seats: General Assembly elects two members per district (the 2019 Notice of Available Offices: "80 members of the
// General Assembly, two from each of the 40 legislative districts"); an unexpired term is one seat.
// Scope: every general, primary and special election the Division posts results for, 2016-2026 (generals incl. the odd-year
// legislative/gubernatorial ones; primaries incl. national convention delegates; the 2024 CD10 and 2026 CD11 special primary
// and special general). Where an official list exists, the earlier unofficial one (2022 primary) is superseded. The 2023
// public question result file linked on the 2023 page returns 404.
// Lieutenant Governor: the result lists name the Governor candidate only. 2021 and 2025: the Division's
// "Certification of Nominees, General Election - Governor and Lieutenant Governor" (2025: "... Governor - Lt. Governor") names each ticket's running mate, so
// the Lt. Governor ships with the ticket's figures. 2017: no such certification is posted on the 2017 page.
const path = require('path');
const { get, builder, write, num } = require('../lib');
const { execFileSync } = require('child_process');
const st = 'NJ';
const B = 'https://www.nj.gov/state/elections/assets/pdf/election-results/';
const PY = path.join(__dirname, 'NJ-pdf.py');

// Official Lists (candidates) and public question results, per general election, as linked on the year pages
const GEN = {
  2016: ['president-1206b', 'house-of-representatives', 'state-senate-18ld', 'general-assembly-18-29ld', 'question1', 'question2'].map(s => `2016/2016-official-general-results-${s}.pdf`),
  2017: ['governor', 'state-senate', 'general-assembly', 'pq1', 'pq2'].map(s => `2017/2017-official-general-election-results-${s}.pdf`),
  2018: ['us-senate', 'us-house', 'state-senate', 'general-assembly', 'pq1'].map(s => `2018/2018-official-general-election-results-${s}.pdf`),
  2019: ['senate', 'general-assembly', 'public-question'].map(s => `2019/2019-official-general-results-${s}.pdf`),
  2020: ['president', 'us-senate', 'us-house', 'state-senate', 'general-assembly', 'public-question-1', 'public-question-2', 'public-question-3'].map(s => `2020/2020-official-general-results-${s}.pdf`),
  2021: ['governor', 'state-senate', 'general-assembly', 'public-question-1', 'public-question-2'].map(s => `2021/2021-official-general-results-${s}.pdf`),
  2022: ['us-house', 'state-senate', 'general-assembly'].map(s => `2022/2022-official-general-results-${s}.pdf`),
  2023: ['state-senate', 'general-assembly'].map(s => `2023/2023-official-general-results-${s}.pdf`),
  2024: ['president', 'us-senate', 'us-house'].map(s => `2024/2024-official-general-results-${s}.pdf`),
  2025: ['governor', 'state-senate-35ld', 'general-assembly'].map(s => `2025/2025-official-general-results-${s}.pdf`),
  2026: ['us-senate', 'us-house'].map(s => `2026/2026-official-general-results-${s}.pdf`),
};
// primaries and special elections (Official Lists), as linked on the year pages
const PRI = {
  2016: ['president', 'house-of-rep'].map(s => `2016/2016-official-primary-results-${s}.pdf`),
  2017: ['governor-0628', 'state-senate-0712', 'general-assembly-0712'].map(s => `2017/2017-official-primary-results-${s}.pdf`),
  2018: ['us-senate', 'us-house', 'general-assembly'].map(s => `2018/2018-official-primary-results-${s}.pdf`),
  2019: ['senate', 'general-assembly'].map(s => `2019/2019-official-primary-results-${s}.pdf`),
  2020: ['us-president-amended-0826', 'us-senate-amended-0826', 'us-house-amended-0826', 'state-senate', 'general-assembly'].map(s => `2020/2020-official-primary-results-${s}.pdf`),
  2021: ['governor', 'state-senate', 'general-assembly'].map(s => `2021/2021-official-primary-results-${s}.pdf`),
  2022: ['us-house'].map(s => `2022/2022-official-primary-results-${s}.pdf`),
  2023: ['state-senate', 'general-assembly'].map(s => `2023/2023-official-primary-results-${s}.pdf`),
  2024: ['president', 'us-senate', 'us-house', 'republican-at-large-delegates', 'republican-alt-at-large-delegates'].map(s => `2024/2024-official-primary-results-${s}.pdf`)
    .concat(['2024/2024-official-special-primary-results-us-house-10cd.pdf', '2024/2024-official-special-general-results-us-house-10cd.pdf']),
  2025: ['governor', 'state-senate', 'general-assembly'].map(s => `2025/2025-official-primary-results-${s}.pdf`),
  2026: ['us-senate', 'us-house'].map(s => `2026/2026-official-primary-results-${s}.pdf`)
    .concat(['2026/2026-official-special-primary-results-us-house-11cd.pdf', '2026/2026-official-special-general-results-us-house-11cd.pdf']),
};
// national convention delegate results ("Official Election Results" tables)
const DEL = {
  2016: ['democratic-district-delegates', 'republican-district-delegates', 'republican-at-large-delegates'].map(s => `2016/2016-official-primary-results-${s}.pdf`),
  2020: ['democratic-district-delegates', 'republican-district-delegates', 'republican-at-large-delegates'].map(s => `2020/2020-official-primary-results-${s}-amended-0826.pdf`),
  2024: ['democratic-district-delegates', 'republican-district-delegates'].map(s => `2024/2024-official-primary-results-${s}.pdf`),
};
// municipal breakdowns of legislative contests (cross-checks): [file, office ('u'|'l'|'ul'), district]
const BREAK = {
  2016: [['2016/2016-municipality-special-gen-election-results-district18.pdf', 'ul', 18], ['2016/2016-municipality-special-gen-election-results-district29.pdf', 'l', 29]],
  2019: [['2019/2019-general-election-results-state-senate-01.pdf', 'u', 1], ...Array.from({ length: 40 }, (_, i) => [`2019/2019-general-election-results-general-assembly-${String(i + 1).padStart(2, '0')}.pdf`, 'l', i + 1])],
  2020: [['2020/2020-official-general-results-state-senate-general-assembly-25th-ld.pdf', 'ul', 25]],
  2022: [['2022/2022-official-general-results-state-senate-28th-ld.pdf', 'u', 28], ['2022/2022-official-general-results-general-assembly-12th-ld.pdf', 'l', 12]],
};
const LTGOV = { 2021: '2021/2021-certification-of-nominees-general-governor-0806.pdf', 2025: '2025/2025-certification-of-general-election-nominees-governor-ltgovernor.pdf' };
const SPECIAL_SENATE_2019 = '2019/2019-certification-notice-of-available-offices.pdf';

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
const COUNTIES = ['ATLANTIC', 'BERGEN', 'BURLINGTON', 'CAMDEN', 'CAPE MAY', 'CUMBERLAND', 'ESSEX', 'GLOUCESTER', 'HUDSON', 'HUNTERDON', 'MERCER', 'MIDDLESEX', 'MONMOUTH', 'MORRIS', 'OCEAN', 'PASSAIC', 'SALEM', 'SOMERSET', 'SUSSEX', 'UNION', 'WARREN'];

const cache = new Map();
function pieces(f) {
  if (!cache.has(f)) cache.set(f, JSON.parse(execFileSync('python', ['-I', PY, f], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true })));
  return cache.get(f);
}
// rows of a page: pieces with (nearly) the same y, left to right
function rows(page) {
  const out = [];
  for (const p of [...page].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const r = out.find(r => Math.abs(r.y - p[1]) < 2.5);
    if (r) r.p.push(p); else out.push({ y: p[1], p: [p] });
  }
  for (const r of out) r.p.sort((a, b) => a[0] - b[0]);
  return out;
}
// cut a piece at x (a name printed against its address): [left text, right text]
function cut(p, x) {
  const i = p[4].findIndex(cx => cx >= x - 1);
  return i < 0 ? [p[3], ''] : [p[3].slice(0, i), p[3].slice(i)];
}
const partyLabel = s => /^Democratic$/i.test(s) ? 'Democratic' : /^Republican$/i.test(s) ? 'Republican' : /^Libertarian( Party)?$/i.test(s) ? 'Libertarian' : /^Green( Party)?$/i.test(s) ? 'Green' : s ? 'Other: ' + s : '';

const b = builder(st), checks = [], notes = [], sources = {}, listed = {}; // listed[y|o|d] = [{ name, total }]
const src = (y, url, label) => { (sources[y] ||= []).push({ url, label }); return { url, label }; };

function officialList(y, rel) {
  const url = B + rel, f = get(st, url);
  const P = pieces(f);
  const all = P.flat().map(p => p[3]).join('\n');
  if (!/Official List/.test(all)) throw new Error(rel + ': not an Official List');
  const title = (all.match(/Candidates for ([^\n]+)/) || [])[1];
  if (!title) throw new Error(rel + ': no title');
  const office = title.toUpperCase().trim();
  const o = /^(PRESIDENT|HOUSE OF REPRESENTATIVES|U\.?S\.? (SENATE|HOUSE)|UNITED STATES)/i.test(title) ? 'f' : /^GOVERNOR$/i.test(title) ? 'x' : /^STATE SENATE$/i.test(title) ? 'u' : /^GENERAL ASSEMBLY$/i.test(title) ? 'l' : /DELEGATE/i.test(title) ? 'k' : null;
  if (!o) throw new Error(rel + ': office ' + title);
  // the election as the list names it: For GENERAL | PRIMARY | SPECIAL GENERAL | SPECIAL PRIMARY ELECTION mm/dd/yyyy (the 2022
  // general lists print "For 1 Election")
  const km = all.match(/For (SPECIAL GENERAL|SPECIAL PRIMARY|PRIMARY|GENERAL) ELECTION (\d\d\/\d\d\/\d{4})/);
  const kind = km ? km[1] : /-general-/.test(rel) ? 'GENERAL' : null; if (!kind) throw new Error(rel + ': election kind');
  const el = `${y} ${kind.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())} Election`, prim = /PRIMARY/.test(kind), special = /SPECIAL/.test(kind);
  const s = src(y, url, `${y} Official ${kind.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())} Election Results - ${title} (Official List)`);
  const odd = y % 2 === 1;
  const contests = []; let con = null, cand = null, repeat = false;
  const partyCount = {};
  const close = () => { if (cand) throw new Error(`${rel}: ${cand.name} has no Total`); };
  for (const page of P) {
    const R = rows(page);
    const hi = R.findIndex(r => r.p.some(p => p[3] === 'Tally') && r.p.some(p => p[3] === 'Name'));
    const ti = R.findIndex(r => r.p.some(p => /^Candidate Totals for Party/.test(p[3])));
    if (ti >= 0) {
      for (const r of R.slice(ti + 1)) { const t = r.p.map(p => p[3]); if (t.length === 2 && /^\d+$/.test(t[1]) && !/^Total Candidates/.test(t[0])) partyCount[t[0].toUpperCase()] = +t[1]; }
      continue;
    }
    if (hi < 0) throw new Error(`${rel}: page without header`);
    const col = n => R[hi].p.find(p => p[3] === n)[0];
    const X = { addr: col('Address'), party: col('Party'), county: col('County'), slogan: col('Slogan') };
    repeat = !!cand;                                   // a candidate carried over from the previous page is printed again
    for (let i = hi + 1; i < R.length; i++) {
      const r = R[i], txt = sp(r.p.map(p => p[3]).join(' '));
      if (/District:/.test(txt)) {
        let head = txt; while (!/Counties$/.test(head) && R[i + 1] && i < hi + 4) head = sp(head + ' ' + R[++i].p.map(p => p[3]).join(' '));   // a long county list wraps
        const d = ordinal(head.match(/^([\w-]+) (Legislative|Congressional) District/)[1]);
        if (con && !con.total && con.d === d) continue;   // the same contest continued on a new page
        close(); con = { d, cand: [], total: null }; contests.push(con); continue;
      }
      const tp = r.p.find(p => p[3] === 'Total'), np = r.p.find(p => NUM.test(p[3]) && p[0] > X.slogan);
      if (tp && np) {
        repeat = false;
        // a candidate whose Total closed the previous page is printed again above the contest Total
        if (cand && !cand.vals.length) { con.cand.pop(); cand = null; }
        if (cand) { cand.total = num(np[3]); cand = null; }
        else { if (!con || con.total != null) throw new Error(`${rel}: stray Total ${np[3]}`); con.total = num(np[3]); }
        continue;
      }
      const cp = r.p.find(p => p[0] >= X.county - 5 && p[0] < X.slogan - 5);
      if (cp && np && COUNTIES.includes(cp[3].toUpperCase())) {
        if (!cand) throw new Error(`${rel} p${P.indexOf(page) + 1}: county row without a candidate: ${txt}`);
        repeat = false;
        const slog = r.p.find(p => p[0] >= X.slogan - 5 && p !== np);
        cand.vals.push([cp[3].toUpperCase(), num(np[3])]); if (slog && !cand.slogan) cand.slogan = slog[3];
        continue;
      }
      // a name / address / party row
      const nameParts = [], partyParts = [];
      for (const p of r.p) {
        if (p[0] < X.addr - 5) { const [l] = cut(p, X.addr - 3); nameParts.push(l); }
        else if (p[0] >= X.party - 5 && p[0] < X.county - 5) partyParts.push(p[3]);
      }
      if (repeat) continue;
      if (!nameParts.length && !partyParts.length) continue;
      if (!cand || cand.vals.length) {
        if (!nameParts.length) continue;
        if (cand) throw new Error(`${rel}: ${cand.name} has no Total`);
        if (!con || con.total != null) { if (o === 'u' || o === 'l') throw new Error(`${rel}: candidate outside a district`); con = { d: null, cand: [], total: null }; contests.push(con); }
        cand = { nameParts: [], partyParts: [], vals: [], total: null }; con.cand.push(cand);
      }
      cand.nameParts.push(...nameParts); cand.partyParts.push(...partyParts);
    }
  }
  close();
  // contests in order; a district printed twice is a second contest (an unexpired term)
  const seen = {};
  for (const c of contests) {
    if (c.total == null && c.d != null) throw new Error(`${rel} ${c.d}: no contest Total`);   // statewide lists state no contest Total
    seen[c.d] = (seen[c.d] || 0) + 1;
    const isLeg = o === 'u' || o === 'l';
    // unexpired terms: the year pages label 2016 and 2018 legislative results "Special"; 2019 Senate LD1 per the Notice of
    // Available Offices; a district printed twice is a second term; special elections are named so
    const spc = special || seen[c.d] > 1 || (isLeg && (y === 2016 || y === 2018 || (y === 2019 && o === 'u')));
    const off = office + (seen[c.d] > 1 ? ' (SECOND UNEXPIRED TERM)' : '');
    // seats: two Assembly members per district; 2024 Republican delegates-at-large: 10 and 10 alternates (Certificate of the
    // Number of Delegates, Mar 13, 2024)
    const mag = o === 'l' && odd && seen[c.d] === 1 ? 2 : o === 'k' && y === 2024 && /AT\s*-?\s*LARGE/i.test(title) ? 10 : 1;
    const dl = c.d == null ? '' : (o === 'f' ? ` CD${c.d}` : ` LD${c.d}`);
    let sum = 0;
    for (const k of c.cand) {
      let raw = sp(k.nameParts.join(' ')).replace(/- /g, '-');
      // the running mate, printed "( VICE PRESIDENT NAME)" (2016-2020) or "( NAME)" (2024)
      const vp = (raw.match(/\(\s+(?:VICE PRESIDENT )?([^)]*)\)?$/i) || [])[1];
      const name = sp(raw.replace(/\(\s+(?:VICE PRESIDENT )?[^)]*\)?$/i, '').replace(/\(bracketed with[^)]*\)?/i, '').replace(/\*/g, ' ').replace(/\(w\)?(?=\s|$)/gi, ''));
      let party = sp(k.partyParts.join(' '));
      if (!/^(Democratic|Republican)$/i.test(party) && k.slogan) party = k.slogan;
      const s0 = k.vals.reduce((a, v) => a + v[1], 0); sum += s0;
      if (k.total == null) throw new Error(`${rel}: no Total for ${name}`);
      const pre = prim ? `${el} ${party} ` : `${el} `;
      checks.push({ what: `${pre}${off}${dl} ${name}: sum of counties vs stated Total`, ours: s0, official: k.total });
      b.add({ y, el, o, office: off, d: c.d == null ? null : String(c.d), jur: o === 'k' ? 'NEW JERSEY' : null, sp: spc, primary: prim ? partyLabel(sp(k.partyParts.join(' '))) : null, mag, name, party: partyLabel(party), votes: s0, src: s });
      (listed[[y, el, o, c.d].join('|')] ||= []).push({ name, total: k.total, sum: s0, party, ticket: vp ? sp(vp) : null });
      const pk = sp(k.partyParts.join(' ')).toUpperCase(); partyCount['~' + pk] = (partyCount['~' + pk] || 0) + 1;
    }
    if (c.total != null) checks.push({ what: `${el} ${off}${dl}: sum of candidates vs stated contest Total`, ours: sum, official: c.total });
  }
  for (const [p, n] of Object.entries(partyCount)) if (!p.startsWith('~')) checks.push({ what: `${el} ${title} list: ${p} candidates vs "Candidate Totals for Party"`, ours: partyCount['~' + p] || 0, official: n });
  return { o, office, title };
}

function questions(y, rel) {
  const url = B + rel, f = get(st, url);
  const s = src(y, url, `${y} Official General Election Results - Public Question (Official List)`);
  for (const page of pieces(f)) {
    const R = rows(page);
    for (let i = 0; i < R.length; i++) {
      const t = sp(R[i].p.map(p => p[3]).join(' '));
      const m = t.match(/^Public Question NO\. (\d+)$/i); if (!m) continue;
      // the title: the upper-case lines under the number, up to the question ("Do you approve ...")
      let qt = '';
      for (let k = i + 1; k < R.length; k++) {
        const l = sp(R[k].p.map(p => p[3]).join(' '));
        if ((qt && /^(DO|DOES|SHALL|SHOULD|IS|ARE|WILL) /i.test(l)) || /[a-z]/.test(l) || /^Interpretive Statement/i.test(l)) break;
        qt = sp(qt + ' ' + l);
      }
      qt = qt.replace(/(\w)\?(S|T)\b/g, "$1'$2");   // the files print a right single quote as "?" (CHILDREN?S)
      const d = `No. ${m[1]} ${qt}`;
      let j = R.findIndex((r, k) => k > i && r.p[0][3] === 'County' && r.p.some(p => /Yes Count/.test(p[3])));
      if (j < 0) throw new Error(rel + ': no County/Yes/No header');
      let yes = 0, no = 0, n = 0, tot = null;
      for (j++; j < R.length; j++) {
        const c = R[j].p.map(p => p[3]);
        if (c[0] === 'Total') { tot = [num(c[1]), num(c[2])]; break; }
        if (!COUNTIES.includes(c[0].toUpperCase()) || c.length !== 3) throw new Error(`${rel}: row ${c.join('|')}`);
        yes += num(c[1]); no += num(c[2]); n++;
      }
      if (n !== 21 || !tot) throw new Error(`${rel}: ${n} counties`);
      checks.push({ what: `${y} Public Question No. ${m[1]} YES: sum of counties vs stated Total`, ours: yes, official: tot[0] });
      checks.push({ what: `${y} Public Question No. ${m[1]} NO: sum of counties vs stated Total`, ours: no, official: tot[1] });
      b.add({ y, el: `${y} General Election`, o: 'b', office: 'PUBLIC QUESTION', d, name: 'YES', votes: yes, src: s });
      b.add({ y, el: `${y} General Election`, o: 'b', office: 'PUBLIC QUESTION', d, name: 'NO', votes: no, src: s });
    }
  }
}

// national convention delegates ("Official Election Results" tables): per delegate district (or at large), the slates
// pledged to each presidential candidate as columns, county rows and a TOTALS row. The slate is the "candidate".
function delegates(y, rel) {
  const url = B + rel, f = get(st, url), P = pieces(f);
  const all = P.flat().map(p => p[3]).join('\n');
  const title = sp((all.match(/Candidates for ([^\n]+)/) || [])[1] || ''); if (!title) throw new Error(rel + ': no title');
  const party = /^Democratic/i.test(title) ? 'Democratic' : /^Republican/i.test(title) ? 'Republican' : null;
  const el = `${y} Primary Election`;
  const s = src(y, url, `${y} Official Primary Election Results - ${title}${/-AMENDED-/.test(all) ? ' (amended)' : ''}`);
  const cty = t => COUNTIES.includes(t.toUpperCase());
  let blk = { d: null, hdr: [], rows: [] }, order = [];
  const bySlate = {};
  for (const page0 of P) {
    // PyMuPDF can run two printed lines into one piece ("15th Democratic Del" + "Joseph R. Biden Jr. (w)"): split a piece
    // where its characters jump back or leap forward
    const page = [];
    for (const p0 of page0) {
      // 2024 Democratic, 15th district: the label and the first slate's heading come out as one piece,
      // "15th Democratic Del Joseph R. Biden Jr. (w)": cut it where the heading starts
      const lm = p0[3].match(/^(\d+(?:st|nd|rd|th) (?:Democratic|Republican))( Del)? (\D.+)$/);
      if (lm) { const k = p0[3].length - lm[3].length; page.push([p0[0], p0[1], p0[4][lm[1].length - 1] + 6, lm[1], p0[4].slice(0, lm[1].length)], [p0[4][k], p0[1], p0[2], lm[3], p0[4].slice(k)]); continue; }
      const p = p0;
      let s0 = 0;
      for (let i = 1; i <= p[3].length; i++) {
        if (i < p[3].length && !(p[4][i] < p[4][i - 1] || p[4][i] - p[4][i - 1] > 14)) continue;
        const t = p[3].slice(s0, i).trim(); if (t) page.push([p[4][s0], p[1], i < p[3].length ? p[4][i - 1] + 6 : p[2], t, p[4].slice(s0, i)]);
        s0 = i;
      }
    }
    const R = rows(page);
    const lx =Math.min(...page.filter(p => cty(p[3])).map(p => p[0]));
    const isLabel = p => Math.abs(p[0] - lx) < 4;
    // tables start under the subtitle ("... Delegates/Alternate ..."), or under the election line on pages without one
    let si = R.findIndex(r => r.p.some(p => /Delegates?(-at-Large)?\/Alternate/i.test(p[3]) && !/^Candidates for/.test(p[3])));
    if (si < 0) si = R.findIndex(r => r.p.some(p => /PRIMARY ELECTION/.test(p[3])));
    if (si < 0) throw new Error(rel + ': no table start');
    const pend = [];
    for (const r of R.slice(si + 1)) {
      const lab = r.p.find(isLabel), t = lab ? sp(lab[3]) : '';
      const nums = r.p.filter(p => NUM.test(p[3]) || p[3] === '-');
      if (/^\(W\) denotes/i.test(sp(r.p.map(p => p[3]).join(' ')))) continue;
      const om = t.match(/^(\d+)(st|nd|rd|th) (Democratic|Republican)$/i);
      const heads = () => blk.hdr.push(...r.p.filter(p => !isLabel(p) && !(NUM.test(p[3]) || p[3] === '-') && !/^Delegates?$/.test(p[3])));   // a heading printed level with a label
      if (om) { blk.d = +om[1]; heads(); continue; }
      if (/^Delegate District$/i.test(t)) { heads(); continue; }
      if (lab && cty(t)) { blk.rows.push({ y: r.y, c: t.toUpperCase(), nums }); continue; }
      if (!lab && nums.length === r.p.length) { pend.push(r); continue; }   // a figure printed a little off its county row
      if (lab && /^GRAND TOTALS?$/i.test(t) && !blk.rows.length) {   // the districts' grand total, slates in the same column order
        nums.forEach((p, i) => checks.push({ what: `${el} ${party} ${title} ${order[i]} (column ${i + 1}): sum of the delegate districts vs GRAND TOTAL`, ours: bySlate[i] || 0, official: num(p[3]) }));
        continue;
      }
      if (lab && /^(GRAND )?TOTALS?$/i.test(t)) {
        for (const q of pend) { const near = blk.rows.reduce((a, x) => Math.abs(x.y - q.y) < Math.abs(a.y - q.y) ? x : a); near.nums.push(...q.p); }
        pend.length = 0;
        const cols = nums.map(p => ({ x: (p[0] + p[2]) / 2, tot: p[3] === '-' ? 0 : num(p[3]), hdr: [], v: 0 }));
        const near = x => cols.reduce((a, c) => Math.abs(c.x - x) < Math.abs(a.x - x) ? c : a);
        for (const h of blk.hdr) near((h[0] + h[2]) / 2).hdr.push(h[3]);
        for (const row of blk.rows) for (const p of row.nums) near((p[0] + p[2]) / 2).v += p[3] === '-' ? 0 : num(p[3]);
        const won = cols.filter(c => /\(w\)/i.test(c.hdr.join(' '))).length;
        // two slates printed under the same heading (2020 17th district: two "Uncommitted") are told apart by position
        const names = []; for (const c of cols) { let n = sp(c.hdr.join(' ').replace(/\(w\)/gi, '')); if (names.includes(n)) n += ' [2]'; names.push(n); c.name = n; }
        if (names.length >= order.length) order = names;
        const office = title.toUpperCase(), dl = blk.d == null ? '' : ` delegate district ${blk.d}`;
        for (const c of cols) {
          const name = c.name;
          if (!name) throw new Error(`${rel}${dl}: a column without a heading `+JSON.stringify(cols.map(c=>[c.x,c.hdr]))+JSON.stringify(blk.hdr));
          checks.push({ what: `${el} ${party} ${title}${dl} ${name}: sum of counties vs TOTALS`, ours: c.v, official: c.tot });
          const ci = cols.indexOf(c); bySlate[ci] = (bySlate[ci] || 0) + c.v;
          b.add({ y, el, o: 'k', office, d: blk.d == null ? null : String(blk.d), jur: 'NEW JERSEY', primary: party, mag: Math.max(won, 1), name, party, votes: c.v, src: s });
        }
        blk = { d: null, hdr: [], rows: [] };
        continue;
      }
      // the subtitle's last word wraps onto its own line ("... Alternate District" / "Delegate")
      blk.hdr.push(...r.p.filter(p => !isLabel(p) && !(NUM.test(p[3]) || p[3] === '-') && !/^Delegates?$/.test(p[3])));
    }
    if (blk.rows.length) throw new Error(`${rel}: a block runs across pages`);
  }
}

// municipal breakdown: the COUNTY TOTAL rows summed per column vs the Official List's candidate Totals in that district
function breakdown(y, rel, offs, d) {
  const url = B + rel, f = get(st, url);
  src(y, url, `${y} General Election Results by Municipality - Legislative District ${d}`);
  // the file's DISTRICT TOTAL row where it carries the figures, else its COUNTY TOTAL rows summed per column
  const cols = new Map(), dist = [];
  for (const page of pieces(f)) for (const r of rows(page)) {
    const nums = r.p.filter(p => NUM.test(p[3]));
    if (r.p.some(p => /^DISTRICT TOTAL$/.test(p[3]))) dist.push(...nums.map(p => num(p[3])));
    if (!r.p.some(p => /^COUNTY TOTAL$/.test(p[3]))) continue;
    for (const p of nums) { const k = [...cols.keys()].find(x => Math.abs(x - p[2]) < 4) ?? p[2]; cols.set(k, (cols.get(k) || 0) + num(p[3])); }
  }
  const useDist = dist.length && dist.length === cols.size;
  const ours = (useDist ? dist : [...cols.values()]).sort((a, b) => b - a);
  const off = [...offs].flatMap(o => listed[[y, `${y} General Election`, o, d].join('|')] || []).map(c => c.total).sort((a, b) => b - a);
  if (!off.length) throw new Error(`${rel}: no listed contest for LD${d}`);
  checks.push({ what: `${y} LD${d} municipal breakdown: ${useDist ? 'DISTRICT TOTAL' : 'COUNTY TOTAL sums'} (${ours.join(', ')}) vs Official List candidate Totals`, ours: ours.join(','), official: off.join(',') });
}

for (const y of Object.keys(GEN).map(Number)) {
  for (const rel of GEN[y]) (/question|pq\d|public-question/.test(rel) ? questions : officialList)(y, rel);
  for (const [rel, offs, d] of BREAK[y] || []) breakdown(y, rel, offs, d);
}
for (const y of Object.keys(PRI).map(Number)) for (const rel of PRI[y]) officialList(y, rel);
for (const y of Object.keys(DEL).map(Number)) for (const rel of DEL[y]) delegates(y, rel);
// 2019 State Senate LD1: unexpired term (the Notice of Available Offices, a scanned memorandum read from the image)
src(2019, B + SPECIAL_SENATE_2019, '2019 General Election - Notice of Available Offices and Public Questions (Division of Elections memorandum, Mar 25, 2019)');
notes.push({ y: 2019, text: 'State Senate, 1st Legislative District: an unexpired term, per the Division\'s 2019 "Notice of Available Offices and Public Questions" (scanned memorandum; read from the image): "One member of the State Senate to fill an unexpired term in the 1st Legislative District."' });

// Lieutenant Governor on the Governor's ticket, from the Division's certification of nominees
for (const [y0, rel] of Object.entries(LTGOV)) {
  const y = +y0, url = B + rel, f = get(st, url);
  const s = src(y, url, `${y} Certification of Nominees, General Election - Governor and Lieutenant Governor`);
  const L = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).map(l => l.split(/\s{2,}/)[0].trim());
  const tickets = []; let want = null;
  for (const l of L) {
    if (/^Governor$/.test(l)) { want = 'g'; continue; }
    if (/^Lieutenant Governor$/.test(l)) { want = 'l'; continue; }
    if (want && l) { if (want === 'g') tickets.push({ g: l }); else tickets[tickets.length - 1].l = l; want = null; }
  }
  const gov = listed[[y, `${y} General Election`, 'x', null].join('|')];
  for (const c of gov) {
    const t = tickets.filter(t => t.g.toUpperCase() === c.name.toUpperCase());
    if (t.length !== 1 || !t[0].l) throw new Error(`${y} Lt. Governor: no ticket for ${c.name}`);
    b.add({ y, el: `${y} General Election`, o: 'x', office: 'LIEUTENANT GOVERNOR', name: t[0].l, party: partyLabel(c.party), votes: c.sum, src: s });
  }
  checks.push({ what: `${y} Governor tickets in the certification vs candidates on the Official List`, ours: tickets.length, official: gov.length });
}

write(st, { authority: 'New Jersey Department of State, Division of Elections', sources, contests: b.contests(), checks, notes });
