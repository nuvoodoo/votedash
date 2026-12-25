'use strict';
// Ohio: Ohio Secretary of State.
// 2016-2024: official canvass, precinct-level workbooks (publicfiles.ohiosos.gov, bot-walled; collected in a browser into
// RAW/OH/). Each per-office sheet: row 0 = contest titles (a title sits over its first candidate column), row 1 =
// "Candidate (Party)" per column, row 2 = "Total" per candidate, row 3 = percentages, then one row per precinct.
// Write-in candidates are marked "(WI)*"; the workbooks carry no precinct-level write-in votes (stated on the sheet).
// 2018 uses the workbook "As Amended by the Miami County Board of Elections", which supersedes the first canvass file.
// Every contest in the per-office sheets ships (the Master sheet repeats them): Governor and Lt. Governor (the joint
// ticket "Mike DeWine and Jon Husted (R)" carries one vote count; the Lt. Governor contest gets the ticket's figures under
// the running mate's name), the other statewide offices, General Assembly, President, U.S. Congress, Supreme Court and
// Court of Appeals, State Board of Education (o 'k', jur 'STATEWIDE', by board district).
// Checks: per candidate, the precinct rows summed = the sheet's stated "Total" row; per contest, the summed candidate
// votes = the sum of the stated Total row over that contest's columns.
// 2026: the official canvass of the May 5 primary and November 3 general elections (see the block below); sp: titles
// printed "Unexpired Term ...".
const path = require('path');
const { local, num, builder, write } = require('../lib');
const X = require(path.join(__dirname, '../../../node_modules/xlsx'));
const st = 'OH';
const BASE = 'https://publicfiles.ohiosos.gov/election-results/past-elections/';
const FILES = {
  2016: ['vd_OH_2016_precinct_statewide_and_district.xlsx', BASE + '2016/General%20Election%3A%20November%208%2C%202016/group1/precinct.xlsx', 'Official Canvass, Results by Precinct'],
  2018: ['vd_OH_2018_precinct_statewide_and_district_amended_miami.xlsx', BASE + '2018/General%20Election%3A%20November%206%2C%202018/group1/2018-11-06_statewideprecinct_miami.xlsx', 'Official Canvass, Precinct-Level Results, Statewide and District Offices, as amended by the Miami County Board of Elections'],
  2020: ['vd_OH_2020_precinct_statewide_and_district.xlsx', BASE + '2020/General%20Election%3A%20November%203%2C%202020/group1/statewideresultsbyprecinct.xlsx', 'Official Canvass, Results by Precinct'],
  2022: ['vd_OH_2022_precinct_statewide_and_district.xlsx', BASE + '2022/General%20Election%3A%20November%208%2C%202022/group1/statewide-races-by-precinct.xlsx', 'Official Canvass, Statewide Races by Precinct'],
  2024: ['vd_OH_2024_precinct_statewide_and_district.xlsx', BASE + '2024/General%20Election%3A%20November%205%2C%202024/group1/statewide-races-precint-level.xlsx', 'Official Canvass, Results by Precinct'],
};

// contest title as printed -> contest
function contestOf(t) {
  t = t.replace(/\s+/g, ' ').trim(); let m;
  const sp = /Unexpired Term/i.test(t);
  if ((m = /^State Senator - District 0*(\d+)\b/.exec(t))) return { o: 'u', office: 'STATE SENATOR', d: m[1], sp };
  if ((m = /^State Representative - District 0*(\d+)\b/.exec(t))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  if (/^Governor and Lieutenant Governor$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, sp, ticket: 'LIEUTENANT GOVERNOR' };
  if ((m = /^(Attorney General|Auditor of State|Secretary of State|Treasurer of State)$/.exec(t))) return { o: 'x', office: m[1].toUpperCase(), d: null, sp };
  if (/^President( and Vice President)?$/.test(t)) return { o: 'f', office: 'PRESIDENT', d: null, sp, ticket: null };
  if (/^U\.S\. Senator\b/.test(t)) return { o: 'f', office: 'U.S. SENATOR', d: null, sp };
  if ((m = /^Representative to Congress - District 0*(\d+)\b/.exec(t))) return { o: 'f', office: 'REPRESENTATIVE TO CONGRESS', d: m[1], sp };
  if ((m = /^Member of the State Board of Education - District 0*(\d+)\b ?(.*)$/.exec(t))) return { o: 'k', office: ('MEMBER OF THE STATE BOARD OF EDUCATION ' + m[2]).trim(), d: m[1], jur: 'STATEWIDE', sp };
  if ((m = /^((?:Chief )?Justice of the Supreme Court)\b ?(.*)$/.exec(t))) return { o: 'c', office: (m[1] + ' ' + m[2]).trim(), d: null, sp };
  if ((m = /^Judge of the Court of Appeals - District 0*(\d+)\b ?(.*)$/.exec(t))) return { o: 'c', office: ('Judge of the Court of Appeals ' + m[2]).trim(), d: m[1], sp };
  if ((m = /^Member (?:of )?State Central Committee (Man|Woman|Libertarian) - District 0*(\d+)\b/.exec(t))) return { o: 'k', office: 'MEMBER OF STATE CENTRAL COMMITTEE ' + m[1].toUpperCase(), d: m[2], jur: 'STATEWIDE', sp };
  // county offices: "<office>[ District n] - <County> County [term]"
  if ((m = /^(.*?) - ([A-Za-z .]+?) County\b ?(.*)$/.exec(t))) {
    const dm = /^(.*?) District 0*(\d+)$/.exec(m[1]);
    return { o: /^Judge /.test(t) ? 'c' : 'k', office: ((dm ? dm[1] : m[1]) + ' ' + m[3]).trim().toUpperCase(), d: dm ? dm[2] : null, jur: m[2] + ' County', sp };
  }
  throw new Error('unrecognised contest title: ' + t);
}
const PARTY = { L: 'LIBERTARIAN', G: 'GREEN' };

const b = builder(st), checks = [], sources = {};
for (const [y, [name, url, lbl]] of Object.entries(FILES)) {
  const src = { url, label: `Ohio Secretary of State, ${y} General Election ${lbl}` };
  const wb = X.readFile(local(st, name));
  let used = false;
  for (const sheet of wb.SheetNames.filter(n => !/^(Master|Contents)$/i.test(n))) {
    const rows = X.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: '' });
    if (String(rows[2][0]).trim() !== 'Total' || String(rows[1][0]).trim() !== 'County Name') throw new Error(`${y} ${sheet}: unexpected layout`);
    // A1 begins with the election as named, e.g. "November 8, 2016 General Election Official Canvass"
    const el = (/^(.*?General Election)/.exec(String(rows[0][0]).trim()) || [])[1]; if (!el) throw new Error(`${y} ${sheet}: no election name`);
    const width = Math.max(rows[0].length, rows[1].length);
    let cur = null; const cols = [];
    for (let k = 8; k < width; k++) {
      const t = String(rows[0][k] || '').trim();
      if (t) cur = { title: t.replace(/\s+/g, ' '), c: contestOf(t) };
      const head = String(rows[1][k] || '').replace(/\s+/g, ' ').trim();
      if (!head || !cur) continue;
      // "Name (P)", "Name (WI)*", or a bare name (no party designation printed)
      const m = /^(.*?)\s*\(([^)]*)\)\*?$/.exec(head) || [head, head, ''];
      const wi = m[2] === 'WI';
      const ticket = 'ticket' in cur.c ? m[1].split(/ and /) : [m[1]];
      cols.push({ k, cont: cur, name: ticket[0].trim(), mate: ticket[1] ? ticket[1].trim() : null, party: wi ? '' : (PARTY[m[2]] || m[2]), wi, total: num(rows[2][k]), sum: 0 });
    }
    for (let i = 4; i < rows.length; i++) {
      const r = rows[i]; if (!String(r[0]).trim()) continue;
      for (const col of cols) {
        const v = r[col.k] === '' ? 0 : num(r[col.k]);
        if (!Number.isFinite(v)) throw new Error(`${y} ${sheet} row ${i}: bad cell for ${col.name}`);
        col.sum += v;
        const { c } = col.cont;
        const base = { y: +y, el, o: c.o, d: c.d, jur: c.jur, sp: c.sp, party: col.party, votes: v, writein: col.wi, src };
        b.add({ ...base, office: c.office, name: col.name });
        if (c.ticket && col.mate) b.add({ ...base, office: c.ticket, name: col.mate });
      }
      used = true;
    }
    const perContest = new Map();
    for (const col of cols) {
      checks.push({ what: `${y} ${col.cont.title}: ${col.name} precinct rows vs stated Total`, ours: col.sum, official: col.total });
      const p = perContest.get(col.cont) || { ours: 0, official: 0 }; p.ours += col.sum; p.official += col.total; perContest.set(col.cont, p);
    }
    for (const [cont, p] of perContest) checks.push({ what: `${y} ${cont.title}: all candidates vs stated Totals`, ours: p.ours, official: p.official });
  }
  if (used) sources[y] = [{ label: src.label, url }];
}

// ---- 2026 official canvass (data.ohiosos.gov/portal/past-election-results; collected in a browser into RAW/OH/) ----
// County-level summary workbooks (they include the write-in votes the precinct files leave out): same layout as above
// with six leading columns. The May 5 primary has one workbook per party. Local questions and issues: one row per
// question and filing county with votes for and against.
{
  const PORTAL = 'https://data.ohiosos.gov/portal/past-election-results';
  const G = 'November 3, 2026 General Election', P = 'May 5, 2026 Primary/Special Election';
  const books = [
    ['2026g_statewide_summary_official.xlsx', G, null, 'Statewide Races Summary'],
    ['2026g_county_races_summary_official.xlsx', G, null, 'County Races Summary'],
  ];
  for (const [s, party] of [['dem', 'Democratic'], ['lib', 'Libertarian'], ['rep', 'Republican']]) {
    books.push([`2026p_statewide_summary_${s}.xlsx`, P, party, `Summary Level Official Results, ${party}`]);
    books.push([`2026p_county_summary_${s}.xlsx`, P, party, `Summary Level Official Results, County Officials, ${party}`]);
  }
  const issue = ['2026g_issue_by_precinct_official.xlsx', G, null, 'Issue by Precinct'];
  sources[2026] = [];
  for (const [file, el, primary, lbl] of [...books, issue]) {
    const src = { url: PORTAL, label: `Ohio Secretary of State, ${el} Official Canvass, ${lbl}` };
    sources[2026].push({ label: src.label, url: PORTAL });
    const wb = X.readFile(local(st, file));
    for (const sheet of wb.SheetNames.filter(n => !/^(Master|Contents)$/i.test(n))) {
      const rows = X.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: '' });
      const k0 = rows[1].findIndex(h => /^Official Voter Turnout$/i.test(String(h).trim())) + 1;
      if (!k0 || String(rows[2][0]).trim() !== 'Total' || !/Official Canvass/.test(String(rows[0][0]))) throw new Error(`2026 ${file} ${sheet}: unexpected layout`);
      const width = Math.max(rows[0].length, rows[1].length);
      let cur = null; const cols = [];
      for (let k = k0; k < width; k++) {
        const t = String(rows[0][k] || '').trim();
        if (t) { const title = t.replace(/\s+/g, ' '); cur = { title, c: /Issue/.test(title) ? { o: 'b', office: 'STATE ISSUE', d: title, sp: false } : contestOf(title) }; }
        let head = String(rows[1][k] || '').replace(/\s+/g, ' ').trim();
        if (!head || !cur) continue;
        const wi = /\(WI\)\*?/.test(head); head = head.replace(/\s*\(WI\)\*?/, '');
        const m = /^(.*?)\s*\(([^)]*)\)\*?$/.exec(head) || [head, head, ''];
        const ticket = 'ticket' in cur.c ? m[1].split(/ and /) : [m[1]];
        cols.push({ k, cont: cur, name: ticket[0].trim(), mate: ticket[1] ? ticket[1].trim() : null, party: PARTY[m[2]] || m[2], wi, total: num(rows[2][k]), sum: 0 });
      }
      // a contest with only write-in candidates keeps their names; otherwise write-ins are the contest's write-in total
      const named = new Set(cols.filter(c => !c.wi).map(c => c.cont));
      for (let i = 4; i < rows.length; i++) {
        const r = rows[i]; if (!String(r[0]).trim()) continue;
        for (const col of cols) {
          const v = r[col.k] === '' ? 0 : num(r[col.k]);
          if (!Number.isFinite(v)) throw new Error(`2026 ${file} ${sheet} row ${i}: bad cell for ${col.name}`);
          col.sum += v;
          const { c } = col.cont;
          // the workbooks print no seat count; Summit County elects three at-large council members (council.summitoh.net)
          const mag = c.jur === 'Summit County' && c.office === 'COUNTY COUNCIL AT-LARGE' ? 3 : 1;
          const base = { y: 2026, el, o: c.o, d: c.d, jur: c.jur, sp: c.sp, primary, mag, party: col.party, votes: v, writein: col.wi && named.has(col.cont), src };
          b.add({ ...base, office: c.office, name: col.name });
          if (c.ticket && col.mate) b.add({ ...base, office: c.ticket, name: col.mate });
        }
      }
      for (const col of cols) checks.push({ what: `2026 ${primary ? primary + ' primary ' : ''}${col.cont.title}: ${col.name} rows vs stated Total`, ours: col.sum, official: col.total });
    }
  }
  // local questions and issues on the May 5 ballot
  const file = '2026p_local_questions.xlsx';
  const src = { url: PORTAL, label: `Ohio Secretary of State, ${P}, Local Questions and Issues Results` };
  sources[2026].push({ label: src.label, url: PORTAL });
  const rows = X.utils.sheet_to_json(X.readFile(local(st, file)).Sheets['Issues Summary'], { header: 1, raw: true, defval: '' });
  const at = h => { const i = rows[0].findIndex(x => String(x).trim() === h); if (i < 0) throw new Error(file + ': no column ' + h); return i; };
  const [cty, sub, subName, qt, purpose, desc, mill, pct, amt, len, yes, no] = ['County', 'Subdivision Type', 'Subdivision Name', 'Question Type', 'Purpose', 'Description', 'Millage', 'Percent', 'Dollar Amount', 'Length of Levy in Years or Continuing Period of Time (cpt)', 'Votes For', 'Votes Against'].map(at);
  const seen = new Map();
  for (const r of rows.slice(1)) {
    const s = i => { const v = String(r[i]).replace(/\s+/g, ' ').trim(); return v === 'N/A' ? '' : v; };
    if (!s(cty) || (r[yes] === '' && r[no] === '')) continue;
    const subdivision = s(subName).toUpperCase().endsWith(s(sub).toUpperCase()) ? s(subName) : `${s(subName)} ${s(sub)}`.trim();
    // the Percent cells are fractions formatted as percentages (0.0175 reads 1.75%)
    const parts = [subdivision, s(qt), s(desc), s(purpose), s(mill) && `${s(mill)} mills`, s(pct) && `${+(Number(s(pct)) * 100).toFixed(4)} percent`, s(amt) && `amount ${s(amt)}`, s(len) && (/^[\d.]+$/.test(s(len)) ? `${s(len)} years` : s(len))];
    let d = parts.filter(Boolean).join(', ');
    const key = s(cty) + '|' + d.toUpperCase().replace(/[^A-Z0-9]+/g, ' '), n = (seen.get(key) || 0) + 1; seen.set(key, n);
    if (n > 1) d += `, question ${n}`;
    for (const [name, i] of [['FOR', yes], ['AGAINST', no]]) b.add({ y: 2026, el: P, o: 'b', office: 'LOCAL QUESTION', d, jur: s(cty) + ' County', name, votes: r[i] === '' ? 0 : r[i], src });
  }
}
write(st, { authority: 'Ohio Secretary of State', sources, contests: b.contests(), checks });
