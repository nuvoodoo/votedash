'use strict';
// South Dakota canvass tables from positioned PDF text. Every South Dakota canvass (the State Board of Canvassers' state
// canvass, the county canvass abstracts, the Secretary of State's returns booklet) prints each contest as a table: heading and
// candidate names on top, then one row per county (or precinct) with a figure under each candidate, then a Total row. Text is
// read with its page coordinates (SD-spans.py, PyMuPDF); a row is a label at the left edge of its table followed by figures,
// and each figure belongs to the column whose centre is nearest. Two tables printed side by side are separated by their
// "County"/"Precinct Name" label columns.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW } = require('../lib');

const CACHE = path.join(RAW, 'SD', 'spans');
function spans(f) {
  const o = path.join(CACHE, path.basename(f) + '.json');
  if (!fs.existsSync(o)) execFileSync('python', ['-I', path.join(__dirname, 'SD-spans.py'), CACHE, f], { windowsHide: true, maxBuffer: 1 << 28 });
  return JSON.parse(fs.readFileSync(o, 'utf8')).map(([p, x0, y0, x1, y1, size, bold, t]) => ({ p, x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, size, bold, t }));
}
const NUM = /^\d{1,3}(,\d{3})*$|^\d+$/;
const isNum = s => NUM.test(s.t);
const LABEL = /^(County|Precinct Name|Precinct|Counties)$/i;
const TITLE = /^(FINAL - )?(\d{4} )?(Primary|General|Special)( Runoff| Run-Off)? Election\b|^\d{4} (PRIMARY|GENERAL) ELECTION|^[A-Z][A-Za-z .]+ County$|^\d+ (of|oI) \d+$|^Page \d+/i;

// lines of one page's spans (same baseline within 3 points), each sorted left to right
function lines(sp) {
  const out = [];
  for (const s of [...sp].sort((a, b) => a.cy - b.cy || a.x0 - b.x0)) { let l = out.find(l => Math.abs(l.y - s.cy) < 3.2); if (!l) out.push(l = { y: s.cy, s: [] }); l.s.push(s); }
  for (const l of out) l.s.sort((a, b) => a.x0 - b.x0);
  return out.sort((a, b) => a.y - b.y);
}

// all tables of a file: [{ pages, panel, head: [line], rows: [{ label, vals: [{cx, v}] }], total: [{cx, v}], ctx }]
// ctx(page lines) gives page context (e.g. which election a booklet page belongs to); skip(head text) drops non-contest tables
function tables(file, { pages, ctx = () => ({}) } = {}) {
  const S = spans(file), out = [];
  const byPage = new Map(); for (const s of S) { if (pages && !pages(s.p)) continue; (byPage.get(s.p) || byPage.set(s.p, []).get(s.p)).push(s); }
  let open = [];
  for (const [p, sp] of [...byPage].sort((a, b) => a[0] - b[0])) {
    const all = lines(sp), c = ctx(all, p);
    if (c.skip) continue;
    // label columns: "County"/"Precinct Name" headers, else the x of row labels (text followed by figures)
    let lx = [...new Set(sp.filter(s => LABEL.test(s.t)).map(s => Math.round(s.x0)))].sort((a, b) => a - b);
    lx = lx.filter((x, i) => !i || x - lx[i - 1] > 40);
    if (!lx.length) {
      const xs = all.filter(l => l.s.length > 1 && !isNum(l.s[0]) && l.s.slice(1).every(isNum)).map(l => Math.round(l.s[0].x0));
      if (!xs.length) continue;
      lx = [Math.min(...xs)];
    }
    const bounds = lx.map((x, i) => [x - 8, i + 1 < lx.length ? lx[i + 1] - 8 : 1e9]);
    // a heading centred above two side-by-side panels belongs to the panel it sits over
    bounds.forEach(([a, b], k) => {
      const ls = lines(sp.filter(s => s.cx >= a && s.cx < b || (k === 0 && s.cx < a)));
      // a row label printed as several spans ("Charles" "Mix"): one label
      for (const l of ls) {
        let j = 0; while (j < l.s.length && !isNum(l.s[j])) j++;
        if (j > 1 && j < l.s.length && l.s[0].x0 < a + 30 && l.s.slice(j).every(isNum)) l.s.splice(0, j, { ...l.s[0], x1: l.s[j - 1].x1, t: l.s.slice(0, j).map(s => s.t).join(' ') });
      }
      // a row's figures printed a little below its label: join a figures-only line to the label line just above it
      for (let i = ls.length - 1; i > 0; i--) {
        const l = ls[i], u = ls[i - 1];
        if (l.s.every(isNum) && l.y - u.y < 7 && !isNum(u.s[0]) && u.s[0].x0 < a + 30 && u.s.slice(1).every(isNum) && !u.s.slice(1).some(s => l.s.some(n => n.x0 < s.x1 && s.x0 < n.x1))) { u.s.push(...l.s); u.s.sort((x, y) => x.x0 - y.x0); ls.splice(i, 1); }
      }
      let t = open[k] && !open[k].total ? open[k] : null;
      let head = [];
      const isRow = l => l && l.s[0].x0 < a + 30 && !isNum(l.s[0]) && l.s.length > 1 && l.s.slice(1).every(isNum);
      for (const [li, l] of ls.entries()) {
        const txt = l.s.map(s => s.t).join(' ');
        if (TITLE.test(txt.trim()) || /^\d{1,3}$/.test(txt.trim()) && l.y > 640) continue;
        const lab = l.s[0], rest = l.s.slice(1);
        const isLab = lab.x0 < a + 30 && !isNum(lab);
        if (isLab && LABEL.test(lab.t)) { head.push({ y: l.y, s: rest }); continue; }
        // a row with no figures at all (a precinct or county with no votes cast in the contest) sits between rows
        const blank = t && t.rows.length && !head.length && !rest.length && lab.t.length <= 30 && isRow(ls[li + 1]) && isRow(ls[li - 1]);
        if (isLab && (rest.length && rest.every(isNum) || blank)) {
          if (!t || head.length) {
            const h = head.filter(x => x.s.length);
            // a table continued on the next page repeats its header: keep adding to it
            if (t && !t.total && same(t.head, h)) { head = []; }
            else { if (t && !t.total) t.unclosed = true; t = { file, pages: [p], panel: k, head: h, rows: [], ctx: c }; out.push(t); head = []; }
          }
          if (!t.pages.includes(p)) t.pages.push(p);
          const vals = rest.map(s => ({ cx: s.cx, v: Number(s.t.replace(/,/g, '')) }));
          if (/^Totals?:?$/i.test(lab.t)) { t.total = vals; t = null; continue; }
          t.rows.push({ label: lab.t, vals });
          continue;
        }
        head.push({ y: l.y, s: l.s });
      }
      open[k] = t;
    });
  }
  return out;
}
const htext = h => h.map(l => l.s.map(s => s.t).join(' ')).join(' ').replace(/\s+/g, ' ').trim();
const same = (a, b) => htext(a) === htext(b);

// heading lines vs candidate names. Heading lines come first: office words, district/position identifiers, a party line
// (primaries); the first line that is none of these starts the candidate names.
const OFFICE = /\b(President|Presidential|Electors?|United States|Senator|Senate|Representative|House|Governor|Secretary|Attorney|Auditor|Treasurer|Commissioner|Commission|School|Public Lands|Utilities|Judge|Justice|Court|Circuit|Position|Retention|retained|Amendment|Measure|Referred|Initiated|Question|Water|Development|Director|District|Sheriff|Coroner|Register|Deeds|State's|Board|Council|Mayor|Ward|Township|Trustee|Delegate|Committee(wo)?man|Committee|Clerk|Assessor|Supervisor|Superintendent|Conservation|Sanitary|Hospital|Library|Ambulance|Opt.?Out|Shall|Lieutenant|Constitutional|Statewide|Municipal|Seat|At.?Large|Unexpired|Vote for|Ballot|Area|Precinct|Convention|Alderman|Alderperson|Councilman|Councilmember|Sewer|Road|Bond|Tax|Malt|Liquor|Lottery|Cemetery|Weed|Zoning|Ordinance|Resolution|Annexation|Proposition|Issue)\b/i;
const PARTY_LINE = /^(Republican|Democratic|Democrat|Libertarian|Constitution|Nonpartisan|Independent)( Party)?$/i;
const YESNO = /^(Yes|No|YES|NO|For|Against)$/;
const PTY = /^(.*?)\s*-?\s*\b(REP|DEM|LIB|IND|CON|NON|GRN|NPA|NP)\.?$/;

// table -> { heading, party, cands: [{ name, party }], rows: [{ label, votes }], total, cols } (columns by figure position)
function finish(t) {
  const xs = [...t.rows.flatMap(r => r.vals), ...(t.total || [])].map(v => v.cx).sort((a, b) => a - b);
  const cols = []; for (const x of xs) { const c = cols[cols.length - 1]; if (c && x - c.max < 14) { c.max = x; c.sum += x; c.n++; } else cols.push({ min: x, max: x, sum: x, n: 1 }); }
  const cx = cols.map(c => c.sum / c.n);
  const near = x => cx.reduce((bi, c, i) => Math.abs(c - x) < Math.abs(cx[bi] - x) ? i : bi, 0);
  const place = vals => { const o = cx.map(() => null); for (const v of vals) { const i = near(v.cx); o[i] = (o[i] || 0) + v.v; } return o; };
  const rows = t.rows.map(r => ({ label: r.label, votes: place(r.vals) }));
  const total = t.total ? place(t.total) : null;
  // header
  const H = t.head.map(l => ({ y: l.y, s: l.s.filter(s => !LABEL.test(s.t)) })).filter(l => l.s.length);
  let heading = [], party = null, names = cx.map(() => []);
  const last = H[H.length - 1];
  if (last && last.s.every(s => YESNO.test(s.t)) && last.s.length === cx.length) {
    // ballot question: the choices are the last header line; every line above is the question's title
    names = cx.map(() => []); for (const s of last.s) names[near(s.cx)].push(s.t);
    let titles = H.slice(0, -1);
    // a primary ballot question carries a "Nonpartisan" line under its title
    if (titles.length && PARTY_LINE.test(htext(titles.slice(-1)))) { party = htext(titles.slice(-1)); titles = titles.slice(0, -1); }
    if (cx.length > 2 && cx.length % 2 === 0) {
      // several questions side by side, two columns (Yes, No) each: each title belongs to the pair it sits over
      const pairs = []; for (let i = 0; i < cx.length; i += 2) pairs.push((cx[i] + cx[i + 1]) / 2);
      const tt = pairs.map(() => []);
      for (const l of titles) for (const s of l.s) tt[pairs.reduce((bi, c, i) => Math.abs(c - s.cx) < Math.abs(pairs[bi] - s.cx) ? i : bi, 0)].push(s.t);
      return { multi: pairs.map((_, i) => ({ heading: tt[i].join(' ').replace(/\s+/g, ' ').trim(), party: null, cands: [0, 1].map(j => ({ name: names[2 * i + j].join(' '), party: '' })), rows: rows.map(r => ({ label: r.label, votes: r.votes.slice(2 * i, 2 * i + 2) })), total: total && total.slice(2 * i, 2 * i + 2) })) };
    }
    heading = titles.flatMap(l => l.s.map(s => s.t));
  } else {
    let k = 0;
    for (; k < H.length; k++) {
      const txt = H[k].s.map(s => s.t).join(' ').trim();
      if (PARTY_LINE.test(txt)) { party = txt.replace(/ Party$/i, ''); continue; }
      // two primaries in one table: a party label over each group of columns
      if (H[k].s.length > 1 && H[k].s.every(s => PARTY_LINE.test(s.t))) {
        const pc = H[k].s.map(s => ({ c: s.cx, p: s.t.replace(/ Party$/i, '') }));
        party = cx.map(c => pc.reduce((b, x) => Math.abs(x.c - c) < Math.abs(b.c - c) ? x : b).p);
        continue;
      }
      // a line of the heading: office words or a district/position (digits)
      if (OFFICE.test(txt) || /\d/.test(txt) && !PTY.test(txt) || /^(and|of|the|for|State|Public|Lands|General|Commissioner|Lieutenant Governor)$/i.test(txt)) { heading.push(txt); continue; }
      break;
    }
    for (const l of H.slice(k)) for (const s of l.s) {
      if (PARTY_LINE.test(s.t) && cx.length > 1 && cx.filter(c => c > s.x0 - 2 && c < s.x1 + 2).length !== 1 && !names.some(n => n.length)) { party = s.t; continue; }
      // one printed span holding several candidates' names: each word goes to the column nearest its estimated position
      if (cx.filter(c => c > s.x0 + 4 && c < s.x1 - 4).length >= 2) {
        const w = (s.x1 - s.x0) / s.t.length;
        for (const m of s.t.matchAll(/\S+/g)) names[near(s.x0 + w * (m.index + m[0].length / 2))].push(m[0]);
        continue;
      }
      names[near(s.cx)].push(s.t);
    }
  }
  const cands = names.map(w => {
    const s = w.join(' ').replace(/\s+/g, ' ').replace(/(\w)- (?=[a-z])/g, '$1-').replace(/\s*-\s*$/, '').trim();
    const m = PTY.exec(s); return m ? { name: m[1].replace(/\s*-\s*$/, '').trim(), party: m[2] } : { name: s, party: '' };
  });
  return { heading: heading.join(' ').replace(/\s+/g, ' ').trim(), party, cands, rows, total };
}

module.exports = { spans, lines, tables, finish, htext };

if (require.main === module) {
  // debug: node SD-tables.js file.pdf [firstPage lastPage]
  const f = path.isAbsolute(process.argv[2]) ? process.argv[2] : path.join(RAW, 'SD', process.argv[2]);
  const a = +process.argv[3] || 0, b = +process.argv[4] || 1e9;
  for (const t of tables(f, { pages: p => p >= a && p <= b })) {
    const r = finish(t);
    for (const x of r.multi || [r]) {
      const sums = x.cands.map((_, i) => x.rows.reduce((s, row) => s + (row.votes[i] || 0), 0));
      console.log(`p${t.pages.join(',')}/${t.panel} [${x.heading}]${x.party ? ' (' + x.party + ')' : ''} rows=${x.rows.length} ${x.cands.map((c, i) => `${c.name}${c.party ? ' -' + c.party : ''}=${sums[i]}${x.total && x.total[i] !== sums[i] ? '!=' + (x.total && x.total[i]) : ''}`).join(' | ')}${t.unclosed ? ' UNCLOSED' : ''}${x.total ? '' : ' NO TOTAL'}`);
    }
  }
}
