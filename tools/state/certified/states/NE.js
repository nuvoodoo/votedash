'use strict';
// Nebraska: Secretary of State / Board of State Canvassers. Every contest in the official canvass books ("Official Report of
// the Board of State Canvassers") for the general elections 2016-2026, the May primaries 2016-2026 and the June 28, 2022
// special election (1st Congressional District): federal, statewide executive, Public Service Commission, Legislature
// (unicameral, nonpartisan: o 'j'), State Board of Education, Regents, judicial retention, community colleges, the
// Learning Community, natural resources / public power / reclamation districts, MUD, educational service units and
// ballot measures. Per contest the book prints a Total row and one row per county; data = the Total row; check = the sum
// of the county rows vs the Total row, for every candidate. 2026 is also checked against the official results site.
// sp (special / short term): "Remainder of Term" in the contest heading, a "Two Year Term" legislative seat (the
// existing rule: a two-year term fills a vacancy), or a printed "N Year Term" shorter than the longest term the books print
// for the same office (e.g. NRD "Subdistrict 4 - Two Year Term" next to "Subdistrict 4 - Four Year Term"; U.S. Senate 2024
// "Two Year Term" next to "Six Year Term"). mag: "(Two Elected)", "Three Elected" etc. as printed in the book.
// State Board of Education, Regents and PSC are coded 'x' (state offices elected by district).
const fs = require('fs');
const { execFileSync } = require('child_process');
const { get, builder, write, num } = require('../lib');
const st = 'NE';
const D = 'https://sos.nebraska.gov/sites/default/files/doc/elections/';
const BOOKS = [
  [2016, 'g', '2016/2016-canvass-book.pdf', 'Official Results of Nebraska General Election November 8, 2016 (Revised Official Report of the Board of State Canvassers)'],
  [2018, 'g', '2018/2018-general-election-official-results.pdf', 'Official Report of the Board of State Canvassers, General Election November 6, 2018'],
  [2020, 'g', '2020/2020-General-Canvass-Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, General Election November 3, 2020'],
  [2022, 'g', '2022/2022%20General%20Canvass%20Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, General Election November 8, 2022'],
  [2024, 'g', '2024/2024%20General%20Canvass%20Book.pdf', 'The Nebraska Board of State Canvassers Official Report, General Election November 5, 2024'],
  [2026, 'g', '2026/2026_General_Canvass_Book.pdf', 'The Nebraska Board of State Canvassers Official Report, General Election November 3, 2026'],
  [2016, 'p', '2016/Primary16CanvassBook.pdf', 'Official Report of the Board of State Canvassers, Primary Election May 10, 2016', { cols: true }],
  [2018, 'p', '2018/2018-canvass-book.pdf', 'Official Report of the Board of State Canvassers, Primary Election May 15, 2018'],
  [2020, 'p', '2020/2020%20Primary%20Canvass%20Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, Primary Election May 12, 2020'],
  [2022, 'p', '2022/2022%20Primary%20Canvass%20Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, Primary Election May 10, 2022'],
  [2024, 'p', '2024/2024%20Primary%20Canvass%20Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, Primary Election May 14, 2024'],
  [2026, 'p', '2026/2026_Primary_Canvass_Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, Primary Election May 12, 2026'],
  [2022, 's', '2022/Special-Election/2022%20Special%20CG1%20Canvass%20Book.pdf', 'Official Report of the Nebraska Board of State Canvassers, Special Election - 1st Congressional District, June 28, 2022'],
];
const EL = { g: 'General Election', p: 'Primary Election', s: 'Special Election - 1st Congressional District' };
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const isNum = t => /^[\d,]+$/.test(t) && /\d/.test(t);
const WORDN = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
// the 2016 primary book spells districts out: "District Twenty-One" ... "District Forty-Nine"
for (const [t, v] of [['twenty', 20], ['thirty', 30], ['forty', 40]]) { WORDN[t] = v; for (let i = 1; i <= 9; i++) WORDN[t + '-' + Object.keys(WORDN)[i - 1]] = v + i; }
const wn = w => WORDN[String(w).toLowerCase()] || +w || null;
const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DBG = process.env.NEDBG ? [] : null;
const pdftext = (f, mode) => execFileSync('pdftotext', [mode, f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

// the 93 counties: the row labels of every book's "Number of Registered Voters" table
const COUNTIES = new Set();
function countiesFrom(L) {
  const s = L.findIndex(l => /^Number of Registered Voters$/.test(l)), e = L.findIndex((l, i) => i > s && /^Total Voting\b/.test(l));
  for (const l of L.slice(s + 1, e)) for (const m of l.matchAll(/(?:^| )([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?) (?:\(\d+ precincts\) )?[\d,]+ [\d,]+ [\d,]+/g)) if (!/^(Statewide|Total|County|Registered)/.test(m[1])) COUNTIES.add(m[1]);
}
const isCounty = l => COUNTIES.has(l.replace(/\s*\(\d+ precincts?\)$/, ''));
// county rows on one line (two side-by-side columns in some books): [{ label, v }] or null
function rowsOf(line, n) {
  const t = line.split(' '), out = []; let i = 0;
  while (i < t.length) {
    let j = i; while (j < t.length && !isNum(t[j])) j++;
    if (j === i || j + n > t.length) return null;
    const label = t.slice(i, j).join(' '); if (!isCounty(label)) return null;
    const v = t.slice(j, j + n); if (!v.every(isNum)) return null;
    out.push({ label, v: v.map(num) }); i = j + n;
  }
  return out.length ? out : null;
}

// ---- heading lines
const OFFICE = [
  [/^President (and Vice President )?of the United States$/, () => ({ k: 'pres' })],
  [/^Member of the United States Senate\b(.*)$/, m => ({ k: 'ussen', rest: m[1] })],
  [/^Member of the U\.? ?S\.? House of Representatives$/, () => ({ k: 'ushouse' })],
  [/^Governor( and Lieutenant Governor)?$/, () => ({ k: 'x', office: 'GOVERNOR' })],
  [/^(Secretary of State|State Treasurer|Attorney General|Auditor of Public Accounts)$/, m => ({ k: 'x', office: m[1].toUpperCase() })],
  [/^Public Service Commissioner$/, () => ({ k: 'xd', office: 'PUBLIC SERVICE COMMISSIONER' })],
  [/^Member of the Legislature$/, () => ({ k: 'leg' })],
  [/^Member of the State Board of Education$/, () => ({ k: 'xd', office: 'MEMBER OF THE STATE BOARD OF EDUCATION' })],
  [/^Member of the Board of Regents of the University of Nebraska$/, () => ({ k: 'xd', office: 'MEMBER OF THE BOARD OF REGENTS OF THE UNIVERSITY OF NEBRASKA' })],
  [/^(Chief Justice of the Supreme Court|Justice of the Supreme Court|Judge of the .+|Separate Juvenile Court)$/, m => ({ k: 'c', office: m[1] === 'Separate Juvenile Court' ? 'JUDGE OF THE SEPARATE JUVENILE COURT' : m[1].toUpperCase() })],
  [/^Member of (?:the )?Board of Governors (.+ Community College)$/, m => ({ k: 'k', office: 'MEMBER OF THE BOARD OF GOVERNORS ' + m[1].toUpperCase(), jur: m[1] })],
  [/^((?:Central|Metropolitan|Mid[- ]Plains|Northeast|Southeast|Western) Community College)$/, m => ({ k: 'k', office: 'MEMBER OF THE BOARD OF GOVERNORS ' + m[1].replace('Mid Plains', 'Mid-Plains').toUpperCase(), jur: m[1].replace('Mid Plains', 'Mid-Plains') })],
  [/^Member of the (Douglas-Sarpy Learning Community) Coordinating Council$/, m => ({ k: 'k', office: 'MEMBER OF THE DOUGLAS-SARPY LEARNING COMMUNITY COORDINATING COUNCIL', jur: m[1] })],
  [/^(?:Director )?(.+ Natural Resources District)$/, m => ({ k: 'k', office: 'DIRECTOR ' + m[1].toUpperCase(), jur: m[1] })],
  [/^(Metropolitan Utilities District of Omaha)$/, m => ({ k: 'k', office: 'DIRECTOR ' + m[1].toUpperCase(), jur: m[1] })],
  [/^(?:Director )?(.+ (?:Public Power|Power and Irrigation)(?: and Irrigation)? District)(?: Rock)?$/, m => ({ k: 'k', office: 'DIRECTOR ' + m[1].toUpperCase(), jur: m[1] })],
  [/^(?:Director )?(.+ Reclamation District)$/, m => ({ k: 'k', office: 'DIRECTOR ' + m[1].toUpperCase(), jur: m[1] })],
  [/^(Educational Service Unit No\. ?\d+)$/, m => ({ k: 'k', office: 'MEMBER OF THE BOARD, ' + m[1].toUpperCase(), jur: m[1] })],
  [/^((Proposed Amendment) No\. ?\d+|(Initiative Measure) (?:No\. ?)?\d+|(Referendum)(?: Measure| No\.) ?\d+)\b ?(.*)$/, m => ({ k: 'b', office: (m[2] || m[3] || m[4]).toUpperCase(), d: m[1], rest: m[5] })],
];
const IGNORE = /^(Federal Offices|Statewide Constitutional Offices|State Offices|Judicial Retention|Community Colleges?( Districts)?|Natural Resources Districts|Public Power Districts.*|Reclamation Districts|Educational Service Units|Referendum Ordered By Petition of the People|Retention in Office.*|Term Length:.*|"Vote For".*|Elected per Office.*|Term Start.*|Statutory Reference.*|Nominees per Office.*|Auto-advance Rules:.*|(Non)?[Pp]artisan Primary:.*|Constitutional Amendments?|Initiative Measures?|Ballot Measures?|.*did not (make a nomination|have any candidates).*)$/i;
function classify(l) {
  let m;
  // a heading repeated on the next page: "(Judge of the District Court - Continued)", "Secretary of State -- continued",
  // "Congressional District 3 - Two Year Term (Cont.)"
  if ((m = l.match(/^\((.+?) - Continued\)$/) || l.match(/^(.+?) -- continued$/i))) { const o = office(m[1]); return o ? { t: 'office', o, keep: true } : { t: 'ignore' }; }
  // a heading and its own continuation on one line (two columns): "At Large At Large (Cont.)"
  if ((m = l.match(/^(.+?) \1 \((?:cont\.?|continued)\)$/i))) return classify(m[1]);
  if (/(\(cont\.?\)|\bcontinued)$/i.test(l)) return { t: 'ignore' };
  if ((m = l.match(/^-?\s*(\w+) Year Term$/i))) return { t: 'term', term: wn(m[1]) };
  if (/^Nominated without opposition:?$/i.test(l)) return { t: 'unopp' };
  if ((m = l.match(/^-\s+(.*)$/))) { const c = classify(m[1]); if (c.t === 'judge') return c; }
  if (/^Results by Congressional District$/.test(l)) return { t: 'bycd' };
  if ((m = l.match(/^(.+?) Party Nomination\b/))) return { t: 'party', party: m[1] };
  const o = office(l); if (o) return { t: 'office', o };
  if ((m = l.match(/^((?:Congressional |Legislative )?District|Subdistrict|Subdivision|Subcouncil|Ward)\s+0*(\d+|[A-Z]\b|[A-Z][a-z]+(?:-[A-Z][a-z]+)?)\b(.*)$/)) && (/^\d+$|^[A-Z]$/.test(m[2]) || WORDN[m[2].toLowerCase()]))
    return { t: 'sub', kind: m[1], n: /^\d+$/.test(m[2]) ? String(+m[2]) : WORDN[m[2].toLowerCase()] ? String(WORDN[m[2].toLowerCase()]) : m[2], ...subRest(m[3]) };
  // KBR Rural PPD prints its seats by county: "Brown District", "Keya Paha District", "Rock District"
  if ((m = l.match(/^(At[- ]Large|(?:[A-Z][a-z]+ )+Subdivision|(?:[A-Z][a-z]+ )+District(?= |$))(.*)$/)) && (!/District$/.test(m[1]) || COUNTIES.has(m[1].replace(/ District$/, '')))) return { t: 'sub', kind: m[1].replace('At-Large', 'At Large'), n: null, ...subRest(m[2]) };
  if ((m = l.match(/^((?:Chief )?Justice|Judge)\s+(?!of\b)(.+?)((?:\s+(?:Yes|No))*)$/))) return { t: 'judge', name: m[1] + ' ' + m[2], rest: sp(m[3]) };
  if ((m = l.match(/\b(One|Two|Three|Four|Five|Six|Seven) Elected\b/))) return { t: 'mag', mag: wn(m[1]) };
  if ((m = l.match(/^(County|Candidate)\b ?(.*)$/))) return { t: 'marker', rest: m[2] };
  if (IGNORE.test(l)) return { t: 'ignore' };
  return { t: 'text' };
}
function office(l) { for (const [re, f] of OFFICE) { const m = l.match(re); if (m) return f(m); } return null; }
// what follows a district label: "- Two Year Term", "- Remainder of Term", "(Two Elected)", "(Cont.)", "(U.S. House ...)", or a
// candidate's name (2016 books print "District 01 Dan Watermeier")
function subRest(r) {
  let m, term = null, rem = false, mag = null, recount = null;
  // "Subdistrict 5 - Recount Dec. 2, 2020", "Legislative District 18 - Recount June 8, 2022": the recount's figures supersede
  if ((m = r.match(/\s*-?\s*((?:Statutory )?Recount\b.*)$/i))) { recount = sp(m[1]); r = r.slice(0, m.index); }
  if ((m = r.match(/\b(\w+) Year Term\b/i))) term = wn(m[1]);
  if (/Remainder of Term|Unexpired/i.test(r)) rem = true;
  if ((m = r.match(/\b(\w+) Elected\b/))) mag = wn(m[1]);
  const rest = sp(r.replace(/\s*-\s*(\w+ Year Term|Remainder of Term)/gi, '').replace(/\([^)]*\)/g, ''));
  return { term, rem, mag, rest, recount };
}

// ---- candidate names over the columns of a Total row
const PARTYW = /^(Republican|Democratic|Libertarian|By Petition|Legal Marijuana NOW|Nonpartisan|Nebraska Working People|America First)$/;
const WRITEIN = /^(Write[- ]?In|Scatterings?)( (Write[- ]?In|Scatterings?))?$/i;
let TABLE = [], TOT = [], tcur = 0, tused = new Set();
// place the header words in the column layout (pdftotext -table): find this block's Total row there, take each word's
// position in the lines above it and give it to the nearest number column; consecutive words of one column = one name
function byTable(words, nums) {
  const re = new RegExp('(?:^|\\s)(?:Statewide |District )?Total\\s+' + nums.map(x => esc(x)).join('\\s+') + '(?![\\d,])');
  const hits = TOT.filter(i => re.test(TABLE[i])).sort((a, b) => Math.abs(a - tcur) - Math.abs(b - tcur) || a - b);
  for (const r of hits) {
    const line = TABLE[r], mt = line.match(re), x0 = mt.index + mt[0].indexOf('Total');
    if (tused.has(r + ':' + x0)) continue;
    const cols = []; let p = x0 + 5;
    for (const x of nums) { const k = line.indexOf(x, p); cols.push(k + x.length / 2); p = k + x.length; }
    const after = line.slice(p).search(/\S/), xR = after >= 0 ? p + after - 1 : Infinity;
    const region = []; for (let i = r - 1; i >= Math.max(0, r - 16); i--) region.unshift(i);
    const used = new Set(), pos = [];
    for (const w of words) {
      let hit = null;
      for (const i of region) {
        for (const m of TABLE[i].matchAll(new RegExp('(?<=^|\\s)' + esc(w) + '(?=\\s|$)', 'g'))) {
          const key = i + ':' + m.index;
          if (m.index >= x0 - 3 && m.index < xR && !used.has(key)) { hit = { key, s: m.index, e: m.index + w.length }; break; }
        }
        if (hit) break;
      }
      if (!hit) { pos.length = 0; break; }
      used.add(hit.key); pos.push(hit);
    }
    if (process.env.NEDBGW && words.includes(process.env.NEDBGW)) console.error('byTable', r, x0, xR, cols, words, pos);
    if (pos.length !== words.length) continue;
    // the words come in reading order, one candidate after another: cut them into n runs, each run as narrow as possible
    // (the smallest spread of word starts) and near its number column
    const W = words.length, n = nums.length, cost = (i, j, k) => { const xs = pos.slice(i, j).map(p => p.s), ends = pos.slice(i, j).map(p => p.e); return Math.max(...xs) - Math.min(...xs) + 0.25 * Math.abs((Math.min(...xs) + Math.max(...ends)) / 2 - cols[k]); };
    const best = Array.from({ length: n + 1 }, () => new Array(W + 1).fill(Infinity)), from = Array.from({ length: n + 1 }, () => new Array(W + 1).fill(-1));
    best[0][0] = 0;
    for (let k = 1; k <= n; k++) for (let j = k; j <= W; j++) for (let i = k - 1; i < j; i++) {
      const v = best[k - 1][i] + cost(i, j, k - 1); if (v < best[k][j]) { best[k][j] = v; from[k][j] = i; }
    }
    if (!(best[n][W] < Infinity)) continue;
    const out = []; for (let k = n, j = W; k > 0; k--) { const i = from[k][j]; out.unshift(words.slice(i, j).join(' ')); j = i; }
    tused.add(r + ':' + x0); tcur = r; return out;
  }
  return null;
}
// the names over each Total row as read from the word positions (NE-columns.py --names: each name phrase goes to the number
// column nearest it). Used when the entry for this Total row holds exactly the words of the header lines.
let NAMES = [];
const toks = a => a.join(' ').split(' ').filter(t => t && !/^\(Write-?In\)$/i.test(t)).sort().join(' ');
function byNames(Q, nums) {
  for (const e of NAMES) {
    if (e.used || e.nums.join(' ') !== nums.join(' ')) continue;
    const L = e.names.map(nm => WRITEIN.test(nm) ? { name: 'Write-In Scattering', writein: true } : { name: sp(nm.replace(/\s*\(Write-?In\)/gi, '')) });
    if (L.some(c => !c.name)) continue;
    if (toks(L.filter(c => !c.writein).map(c => c.name)) !== toks(Q)) continue;
    e.used = true; return L;
  }
  return null;
}
function names(pieces, nums, info) {
  const n = nums.length;
  // a party in parentheses may wrap onto the next line: "(Legal Marijuana" "NOW)"
  pieces = pieces.filter(p => !/^\(Write-?in\)$/i.test(p));   // a write-in candidate's label
  const P = []; for (let i = 0; i < pieces.length; i++) { let p = pieces[i]; if (/\(/.test(p) && !/\)/.test(p)) while (i + 1 < pieces.length && !/\)/.test(p)) p += ' ' + pieces[++i]; P.push(p); }
  const toks = P.join(' ').split(' ');
  if (toks.every(t => /^(Yes|No|For|Against|Retain|Repeal)$/.test(t))) return toks.slice(0, n).map(t => ({ name: t }));
  const isParty = p => /^\(.+\)$/.test(p) || PARTYW.test(p);
  if (P.some(isParty)) {
    const out = []; let cur = [], wi = false;
    for (const p of P) {
      if (isParty(p)) { const party = p.replace(/^\(|\)$/g, ''); out.push({ name: cur.join(' '), party: /^Write-?In$/i.test(party) ? '' : party }); cur = []; wi = false; }
      else if (WRITEIN.test(p)) { if (cur.length) { out.push({ name: cur.join(' ') }); cur = []; } if (!wi) out.push({ name: 'Write-In Scattering', writein: true }); wi = true; }
      else { cur.push(p); wi = false; }
    }
    if (cur.length) out.push({ name: cur.join(' ') });
    if (out.length === n) return out;
    P.splice(0, P.length, ...P.filter(p => !isParty(p)));   // "By Petition" printed under one name only: read the names by columns
  }
  // write-in column(s) at the end
  let tail = 0; while (P.length && WRITEIN.test(P[P.length - 1 - tail] || '')) tail++;
  const Q = P.slice(0, P.length - tail);
  if (!Q.length) return null;
  const hit = byNames(Q, nums);
  if (hit) return hit;
  // the trailing "Write-In"/"Scatterings" is either its own column, or (2016) the status of a write-in candidate
  const opts = tail ? [[{ name: 'Write-In Scattering', writein: true }], []] : [[]];
  for (const wi of opts) {
    const m = n - wi.length; if (m < 1) continue;
    if (m === 1) return [{ name: Q.join(' ') }, ...wi];
    const t = byTable(Q.join(' ').split(' '), nums.slice(0, m));
    if (t && Q.length === m && t.join('|') !== Q.join('|')) info.disagree = Q;
    if (t) return [...t.map(name => ({ name })), ...wi];
  }
  info.fallback = true;
  for (const wi of opts) {
    const m = n - wi.length;
    if (Q.length === m) return [...Q.map(name => ({ name })), ...wi];
    if (Q.length === 2 * m) return [...Array.from({ length: m }, (_, i) => ({ name: Q[2 * i] + ' ' + Q[2 * i + 1] })), ...wi];
  }
  return null;
}

// ---- one canvass book -> blocks { ctx, pieces, nums, rows }
// the 2016 primary book sets contests side by side and its text layer separates headings from tables: its lines are read
// from the word positions by NE-columns.py (pdfplumber), cached next to the PDF
function columnLines(file) {
  const out = file.replace(/\.pdf$/i, '.columns.txt');
  if (!fs.existsSync(out)) execFileSync('python', ['-I', require('path').join(__dirname, 'NE-columns.py'), file, out], { windowsHide: true });
  return fs.readFileSync(out, 'utf8').replace(/[‐-―]/g, '-');
}
function parseBook(file, opt = {}) {
  const L = (opt.cols ? columnLines(file) : pdftext(file, '-raw')).split(/\r?\n/).map(sp).map(l => l.replace(/^(Statewide|District) Total\b/, 'Total'))
    .filter(l => l && !/^((General|Primary|Special) Election\b.*)?Page \| ?\d+$/i.test(l) && !/^(General|Primary|Special) Election - \w+ \d+, \d{4}$/.test(l));
  const nf = file.replace(/\.pdf$/i, '.names.json');
  if (!fs.existsSync(nf)) execFileSync('python', ['-I', require('path').join(__dirname, 'NE-columns.py'), file, nf, '--names'], { windowsHide: true });
  const T = opt.cols ? [] : pdftext(file, '-table').split(/\r?\n/), bk = { NAMES: JSON.parse(fs.readFileSync(nf, 'utf8')), TABLE: T, TOT: T.map((l, i) => /Total\s+[\d,]/.test(l) ? i : -1).filter(i => i >= 0), tused: new Set(), tcur: 0 };
  countiesFrom(L);
  let s = L.findIndex(l => l === 'Federal Offices');
  if (s < 0) s = L.findIndex(l => /^President (and Vice President )?of the United States$/.test(l));   // 2016 primary: no section headings
  let e = L.findIndex((l, i) => i > s && /^Historical Tabulation\b/.test(l));
  if (s < 0) throw new Error('no Federal Offices in ' + file);
  if (e < 0) e = L.length;
  const blocks = []; let cur = null, buf = [], pend = [];
  const ctx = { o: null, sub: null, judge: null, party: null, mag: null, bycd: false };
  const heading = l => { const c = classify(l); return ['sub', 'judge', 'party', 'bycd'].includes(c.t) || (c.t === 'office' && !c.keep); };
  for (let i = s; i < e; i++) {
    const l = L[i];
    // county rows: continue the current contest (a header repeated on a continued page is dropped), unless a new heading came
    // first (2016: "Subdistrict 10 Darwin B. Anderson" "Platte 2,605" "Total 2,605" - a row printed above its Total)
    const one = l.match(/^(.+?) ((?:[\d,]+ )*[\d,]+)$/), early = one && isCounty(one[1]) && buf.some(heading);
    if (early) { pend.push({ label: one[1], v: one[2].split(' ').map(num) }); continue; }
    const rows = cur && rowsOf(l, cur.nums.length);
    if (rows) { buf = []; cur.rows.push(...rows); continue; }
    const nofile = /^Total \*No Candidate Filed\*$/.test(l);
    if (/^Total( [\d,]+)+$/.test(l) || nofile) {
      if (DBG) DBG.push('##### ' + file.split(/[\\/]/).pop());
      const pieces = header(buf, ctx);
      if (DBG) DBG.push('TOTAL  ' + l);
      buf = [];
      if (nofile) { NOFILE.push({ ...ctx, sub: ctx.sub && { ...ctx.sub } }); cur = null; pend = []; continue; }
      const nums = l.split(' ').slice(1);
      if (pend.some(r => r.v.length !== nums.length)) throw new Error('row above a Total with the wrong column count: ' + JSON.stringify(pend));
      cur = { ...ctx, sub: ctx.sub && { ...ctx.sub }, pieces, nums, rows: pend, bk };
      pend = []; ctx.mag = null;
      blocks.push(cur); continue;
    }
    buf.push(l);
  }
  header(buf, ctx);   // unopposed nominations after the last Total
  return blocks;
}
// contests the book prints with "No Filing" / "*No Candidate Filed*" (no candidate, no votes): listed in notes
let NOFILE = [];
// primaries: offices the book lists as "Nominated without opposition" with the nominee's name and no votes: listed in notes
let UNOPP = [];
// interpret the lines before a Total row: headings update ctx; the lines after the last heading are the candidates
function header(buf, ctx) {
  const B = [];
  for (let i = 0; i < buf.length; i++) {
    let l = buf[i];
    // a heading broken over two lines ("Metropolitan Community" "College", "Congressional" "District 02", "Dawson" "Subdivision")
    const nx = buf[i + 1];
    if (nx && /-\s*\d+$/.test(l) && /^Year Term$/i.test(nx)) l += ' ' + buf[++i];
    else if (nx && classify(l).t === 'text' && classify(nx).t === 'text' && ['office', 'sub', 'term'].includes(classify(l + ' ' + nx).t)) l += ' ' + buf[++i];
    B.push(l);
  }
  let pieces = [], uo = null;
  for (let i = 0; i < B.length; i++) {
    const l = B[i], c = classify(l);
    if (c.t === 'unopp') { uo = { ...ctx, sub: ctx.sub && { ...ctx.sub }, names: [] }; UNOPP.push(uo); pieces = []; continue; }
    if (uo && c.t === 'text') { uo.names.push(l); continue; }
    uo = null;
    if (DBG) DBG.push(c.t.padEnd(7) + l);
    if (c.t === 'office') {
      ctx.o = c.o; ctx.sub = null; ctx.judge = null; ctx.term = null; if (!c.keep) { ctx.party = null; ctx.bycd = false; ctx.mag = null; }
      pieces = c.o.rest ? [c.o.rest] : [];
      if (c.o.k === 'ussen') { const r = subRest(c.o.rest || ''); ctx.sub = { kind: null, n: null, term: r.term, rem: r.rem }; pieces = []; }
    }
    else if (c.t === 'sub') {
      ctx.sub = { ...c }; ctx.judge = null; if (c.mag) ctx.mag = c.mag; if (!c.term && ctx.term) ctx.sub.term = ctx.term; ctx.term = null;
      if (/No Filing|No Candidate/i.test(c.rest)) { NOFILE.push({ ...ctx, sub: { ...ctx.sub } }); pieces = []; continue; }
      pieces = c.rest ? [c.rest] : [];
      const j = c.rest && classify(c.rest.replace(/^-\s*/, ''));   // 2016: "District 8 - Judge Karin Noakes Yes No"
      if (j && j.t === 'judge') { ctx.judge = j.name; pieces = j.rest ? [j.rest] : []; }
    }
    else if (c.t === 'term') { if (ctx.sub && !ctx.sub.term && pieces.length === 0) ctx.sub.term = c.term; else ctx.term = c.term; pieces = []; }
    else if (c.t === 'judge') { ctx.judge = c.name; pieces = c.rest ? [c.rest] : []; }
    else if (c.t === 'party') { ctx.party = c.party; pieces = []; }
    else if (c.t === 'mag') { ctx.mag = c.mag; pieces = []; }
    else if (c.t === 'bycd') { ctx.bycd = true; pieces = []; }
    else if (c.t === 'marker') { if (c.rest || i < B.length - 1) pieces = c.rest ? [c.rest] : []; }   // 2016: "Candidate" may follow the names
    else if (c.t === 'ignore' || c.t === 'unopp') pieces = [];
    else pieces.push(l);
  }
  return pieces;
}

const b = builder(st), checks = [], sources = {}, notes = [], fallbacks = [], seen = new Map(), maxTerm = new Map();
const all = [], errors = [], nofile = [], unopp = [];
for (const [y, kind, p, label, opt] of BOOKS) {
  const url = D + p, src = { url, label };
  (sources[y] = sources[y] || []).push({ url, label });
  const file = get(st, url, decodeURIComponent(p.split('/').pop()));
  const blocks = parseBook(file, opt);
  reassign(blocks, `${y} ${EL[kind]}`);
  for (const nf of NOFILE) nofile.push({ y, kind, ...nf }); NOFILE = [];
  for (const u of UNOPP) unopp.push({ y, kind, ...u }); UNOPP = [];
  for (const bl of blocks) { bl.y = y; bl.kind = kind; bl.src = src; all.push(bl); if (bl.sub && bl.sub.term && bl.o) { const k = offKey(bl); maxTerm.set(k, Math.max(maxTerm.get(k) || 0, bl.sub.term)); } }
  console.error(`  ${y} ${EL[kind]}: ${blocks.length} contests`);
}
function offKey(bl) { return bl.o.k + '|' + (bl.o.office || '') + '|' + (bl.o.jur || ''); }
// two-column pages: the 2016 text layer gives some contests of one district at the end of the neighboring district (2016:
// Upper Republican NRD Subdistricts 05/07 (Chase) after Upper Niobrara White NRD; ESU 16 Districts 06/08 (Lincoln) after
// ESU 17). The sign is a district label printed twice in one district. From that repeated label on, the trailing contests move
// to the neighboring district (previous or next) that has none of those labels and shares a county with each of them.
function reassign(blocks, el) {
  const cs = bl => new Set(bl.rows.map(r => r.label.replace(/\s*\(.*$/, '')));
  const lab = bl => { const s = bl.sub || {}; return [s.kind, s.n, s.term, s.rem, bl.judge].join('|'); };
  const segs = []; for (const bl of blocks) { if (!bl.o) continue; const k = offKey(bl); if (!segs.length || segs[segs.length - 1].k !== k) segs.push({ k, b: [] }); segs[segs.length - 1].b.push(bl); }
  for (let s = 0; s < segs.length; s++) {
    const S = segs[s].b; if (S[0].o.k !== 'k') continue;
    const i = S.findIndex((bl, i) => S.slice(0, i).some(x => lab(x) === lab(bl)));
    if (i < 0) continue;
    const tail = S.slice(i);
    for (const t of [s - 1, s + 1]) {
      const T = segs[t] && segs[t].b; if (!T || T[0].o.k !== 'k') continue;
      const tl = new Set(T.map(lab)), tc = new Set(T.flatMap(bl => [...cs(bl)]));
      if (!tail.every(bl => !tl.has(lab(bl)) && [...cs(bl)].some(c => tc.has(c)))) continue;
      S.splice(i);
      for (const bl of tail) { console.error(`  ${el}: ${bl.sub ? bl.sub.kind + ' ' + (bl.sub.n || '') : ''} (${[...cs(bl)].join(', ')}) moved from ${S[0].o.office} to ${T[0].o.office}`); bl.o = T[0].o; }
      if (t < s) T.push(...tail); else T.unshift(...tail);
      break;
    }
  }
}
function describe(bl) {
  const O = bl.o, sub = bl.sub || {};
  const dnum = sub.n || null, dlabel = sub.kind ? sp(sub.kind + (sub.n ? ' ' + sub.n : '')) : null;
  let o, office, d = null, jur = null;
  switch (O.k) {
    case 'pres': o = 'f'; office = bl.bycd ? 'PRESIDENT BY CONGRESSIONAL DISTRICT' : 'PRESIDENT'; d = bl.bycd ? dnum : null; break;
    case 'ussen': o = 'f'; office = 'UNITED STATES SENATOR'; break;
    case 'ushouse': o = 'f'; office = 'UNITED STATES REPRESENTATIVE'; d = dnum; break;
    case 'x': o = 'x'; office = O.office; break;
    case 'xd': o = 'x'; office = O.office; d = dnum; break;
    case 'leg': o = 'j'; office = 'MEMBER OF THE LEGISLATURE'; d = dnum; break;
    case 'c': o = 'c'; office = O.office; d = [dlabel, bl.judge].filter(Boolean).join(' - ') || null; break;
    case 'k': o = 'k'; office = O.office; jur = O.jur; d = dlabel; break;
    case 'b': o = 'b'; office = O.office; d = O.d; break;
  }
  const what = `${bl.y} ${bl.kind === 'g' ? '' : EL[bl.kind] + ' '}${office}${d ? ' ' + d : ''}${bl.party ? ' (' + bl.party + ')' : ''}${sub.term ? ' ' + sub.term + '-year' : ''}`;
  return { o, office, d, jur, what };
}

// the terms printed for each contest heading (same election, office, district): a shorter term next to a longer or unlabeled
// one for the same seat is the unexpired term
// a recount printed after the original count: the recount supersedes it; both figures go into a note
{
  const bk = bl => [bl.y, bl.kind, bl.o && offKey(bl), bl.sub && bl.sub.kind, bl.sub && bl.sub.n, bl.sub && bl.sub.term, bl.party, bl.judge, bl.bycd].join('|');
  for (let i = 0; i < all.length; i++) {
    const bl = all[i]; if (!bl.sub || !bl.sub.recount) continue;
    const j = all.findIndex((x, k) => k < i && !(x.sub && x.sub.recount) && bk(x) === bk(bl) && x.nums.length === bl.nums.length);
    if (j < 0) continue;   // 2024 Dawson PPD: the book prints only the recount
    bl.superseded = all[j]; all.splice(j, 1); i--;
  }
}
const terms = new Map();
for (const bl of all) {
  if (!bl.o) continue;
  const { o, office, d, jur } = describe(bl), k = [`${bl.y} ${EL[bl.kind]}`, o, office, d, jur, bl.kind === 'p' ? (bl.party || 'nonpartisan') : null].join('|');
  terms.set(k, [...(terms.get(k) || []), (bl.sub || {}).term || null]);
}
for (const bl of all) {
  const { y, kind, o: O, src } = bl, el = `${y} ${EL[kind]}`;
  if (!O) { errors.push(`${el}: a contest before any office heading: ${JSON.stringify(bl.pieces)}`); continue; }
  ({ TABLE, TOT, tused, tcur, NAMES } = bl.bk);
  const info = {}, cand = names(bl.pieces, bl.nums, info);
  bl.bk.tcur = tcur;
  const sub = bl.sub || {};
  const { o, office, d, jur, what } = describe(bl);
  if (!cand) { errors.push(`${what}: ${bl.nums.length} totals, name pieces ${JSON.stringify(bl.pieces)}`); continue; }
  if (info.disagree) fallbacks.push(`${what}: one name per line ${JSON.stringify(info.disagree)} but columns give ${JSON.stringify(cand.map(c => c.name))}`);
  if (info.fallback) fallbacks.push(`${what}: ${JSON.stringify(bl.pieces)} -> ${JSON.stringify(cand.map(c => c.name))}`);
  if (bl.superseded) {
    const fig = nums => cand.map((c, i) => `${sp(c.name)} ${nums[i]}`).join(', ');
    notes.push({ y, text: `${what}: the ${y} ${EL[kind]} canvass book prints the original count (${fig(bl.superseded.nums)}) and the ${bl.sub.recount} (${fig(bl.nums)}); the recount figures are shown.` });
  }
  const term = sub.term, mt = maxTerm.get(offKey(bl)) || 0;
  const primary = kind === 'p' ? (bl.party || 'nonpartisan') : null;
  const sib = (terms.get([el, o, office, d, jur, primary].join('|')) || []).filter(t => t !== term);
  const isSp = !!(sub.rem || (O.k === 'leg' && term === 2) || (term && term < mt) || (term && sib.some(t => !t || t > term)));
  const key = [el, o, office, d, jur, isSp, primary].join('|');
  if (seen.has(key)) { errors.push(`${what}: two contests with the same heading ${JSON.stringify(bl.pieces)}`); continue; }
  seen.set(key, 1);
  const sums = bl.nums.map(() => 0);
  for (const r of bl.rows) r.v.forEach((x, i) => sums[i] += x);
  cand.forEach((c, i) => {
    const total = num(bl.nums[i]);
    checks.push({ what: `${what} ${c.name}: sum of ${bl.rows.length} counties vs stated Total`, ours: sums[i], official: total });
    let name = sp(c.name).replace(/(\w)- (?=\w)/g, '$1-'), party = c.party || (bl.party || (O.k === 'leg' ? 'Nonpartisan' : ''));
    const base = { y, el, o, office, d, jur, sp: isSp, primary, mag: bl.mag || 1, votes: total, writein: !!c.writein, src };
    if (/&/.test(name)) {
      const [a, lg] = name.split(/\s*&\s*/);
      if (office === 'GOVERNOR') b.add({ ...base, office: 'LIEUTENANT GOVERNOR', name: lg, party });
      name = a;
    }
    b.add({ ...base, name, party });
  });
}
for (const el of [...new Set(nofile.map(x => x.y + '|' + x.kind))]) {
  const [y, kind] = el.split('|'), list = nofile.filter(x => x.y + '|' + x.kind === el).map(x => describe(x).what.replace(/^\d{4} (\w+ Election (- [^A-Z]*)?)?/, '').replace(/^\d{4} /, ''));
  notes.push({ y: +y, text: `${y} ${EL[kind]}: the canvass book prints these contests with "No Filing" / "No Candidate Filed" and no votes: ${list.join('; ')}` });
}
for (const el of [...new Set(unopp.map(x => x.y + '|' + x.kind))]) {
  const [y, kind] = el.split('|'), U = unopp.filter(x => x.y + '|' + x.kind === el);
  const bad = U.filter(x => !x.o || !x.names.length);
  if (bad.length) errors.push(`${y} ${EL[kind]}: ${bad.length} "Nominated without opposition" entries without an office or a name: ${JSON.stringify(bad.slice(0, 3).map(x => [x.o, x.sub, x.names]))}`);
  const list = U.filter(x => x.o && x.names.length).map(x => describe(x).what.replace(/^\d{4} (\w+ Election (- [^A-Z]*)?)?/, '').replace(/^\d{4} /, '') + ': ' + x.names.join(', '));
  notes.push({ y: +y, text: `${y} ${EL[kind]}: nominated without opposition (the canvass book lists the nominee, no votes): ${list.join('; ')}` });
}
if (COUNTIES.size !== 93) throw new Error(`${COUNTIES.size} county names in the registered-voter tables: ${[...COUNTIES].join(', ')}`);
if (DBG) fs.writeFileSync(process.env.NEDBG, DBG.join('\n'));
if (errors.length) { console.error(errors.join('\n')); throw new Error(errors.length + ' contests not read'); }
if (fallbacks.length) console.error('  names by line count (no column match):\n   ' + fallbacks.join('\n   '));

// 2026: the official results site's district totals for the Legislature
{
  const url = 'https://electionresults.nebraska.gov/resultsSW.aspx?type=LD&map=DIST';
  sources[2026].push({ url, label: 'Official Results, General Election November 3, 2026 - Legislature (electionresults.nebraska.gov)' });
  const s = fs.readFileSync(get(st, url, '2026-leg.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  if (!/Official Results/.test(s)) throw new Error('2026 legislature page not marked Official Results');
  const ours = new Map(b.contests().filter(c => c.y === 2026 && c.o === 'j' && !c.primary).map(c => [c.d, c]));
  let n = 0;
  for (const m of s.matchAll(/Member of the Legislature - (?:2 Year Term - )?District (\d+)(.*?)total votes ([\d,]+)/gi)) {
    const c = ours.get(String(+m[1]));
    checks.push({ what: `2026 LEGISLATURE District ${+m[1]}: canvass book total (candidates + write-ins) vs results site Total Votes`, ours: c ? c.c.reduce((a, x) => a + x[2], 0) + (c.w || 0) : null, official: num(m[3]) });
    n++;
  }
  console.error(`  2026: ${n} districts on the results site`);
}

// the Secretary of State's Previous Election Results page (sos.nebraska.gov/previous-elections) lists results for 2016-2026 only as the generals, primaries and the 2022 Special CG1 election; it publishes none for 2017, 2019, 2021, 2023 or 2025
notes.push({ y: 2022, text: 'The Nebraska Secretary of State publishes statewide results for no odd-year election (2017, 2019, 2021, 2023, 2025) and for no special election other than the 2022 Special Election for Congressional District 1.' });
write(st, { authority: 'Nebraska Secretary of State / Board of State Canvassers', sources, contests: b.contests(), checks, notes });
