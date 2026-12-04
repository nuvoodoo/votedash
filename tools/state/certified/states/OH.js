'use strict';
// Ohio: Ohio Secretary of State official canvass, precinct-level workbooks (publicfiles.ohiosos.gov, collected in a
// browser into RAW/OH/). Each sheet: row 0 = contest titles (a title sits over its first candidate column), row 1 =
// "Candidate (Party)" per column, row 2 = "Total" per candidate, row 3 = percentages, then one row per precinct.
// Write-in candidates are marked "(WI)*"; the workbooks carry no precinct-level write-in votes (stated on the sheet).
// 2018 uses the workbook "As Amended by the Miami County Board of Elections", which supersedes the first canvass file.
// Checks: per candidate, the precinct rows summed = the sheet's stated "Total" row; per contest, the summed candidate
// votes = the sum of the stated Total row over that contest's columns.
// Governor and Lieutenant Governor are one ticket ("Mike DeWine and Jon Husted (R)", one vote count): kept as GOVERNOR
// under the governor's name; no separate Lt. Governor contest.
// 2026: the November 3, 2026 official canvass is not posted (survey); left out.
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

// contest title as printed -> contest; federal, judicial and State Board of Education are skipped
function contestOf(t) {
  t = t.replace(/\s+/g, ' ').trim(); let m;
  const sp = /Unexpired Term/i.test(t);
  if ((m = /^State Senator - District 0*(\d+)\b/.exec(t))) return { o: 'u', office: 'STATE SENATOR', d: m[1], sp };
  if ((m = /^State Representative - District 0*(\d+)\b/.exec(t))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  if (/^Governor and Lieutenant Governor$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, sp, ticket: true };
  if ((m = /^(Attorney General|Auditor of State|Secretary of State|Treasurer of State)$/.exec(t))) return { o: 'x', office: m[1].toUpperCase(), d: null, sp };
  if (/State Senator|State Representative|Governor|Attorney General|Auditor|Secretary of State|Treasurer/.test(t)) throw new Error('unrecognised contest title: ' + t);
  return null;
}

const b = builder(st), checks = [], sources = {};
for (const [y, [name, url, lbl]] of Object.entries(FILES)) {
  const src = { url, label: `Ohio Secretary of State, ${y} General Election ${lbl}` };
  const wb = X.readFile(local(st, name));
  let used = false;
  // the per-office sheets only (the Master sheet repeats every contest)
  for (const sheet of wb.SheetNames.filter(n => /Statewide Offices|General Assembly|Gen Assembly/i.test(n))) {
    const rows = X.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: '' });
    if (String(rows[2][0]).trim() !== 'Total' || String(rows[1][0]).trim() !== 'County Name') throw new Error(`${y} ${sheet}: unexpected layout`);
    const width = Math.max(rows[0].length, rows[1].length);
    let cur = null; const cols = [];
    for (let k = 8; k < width; k++) {
      const t = String(rows[0][k] || '').trim();
      if (t) cur = { title: t.replace(/\s+/g, ' '), c: contestOf(t) };
      const head = String(rows[1][k] || '').replace(/\s+/g, ' ').trim();
      if (!head || !cur || !cur.c) continue;
      // "Name (P)", "Name (WI)*", or a bare name (no party designation printed)
      const m = /^(.*?)\s*\(([^)]*)\)\*?$/.exec(head) || [head, head, ''];
      const wi = m[2] === 'WI';
      const nm = cur.c.ticket ? m[1].split(/ and /)[0].trim() : m[1].trim();
      cols.push({ k, cont: cur, name: nm, party: wi ? '' : ({ L: 'LIBERTARIAN', G: 'GREEN' }[m[2]] || m[2]), wi, total: num(rows[2][k]), sum: 0 });
    }
    for (let i = 4; i < rows.length; i++) {
      const r = rows[i]; if (!String(r[0]).trim()) continue;
      for (const col of cols) {
        const v = r[col.k] === '' ? 0 : num(r[col.k]);
        if (!Number.isFinite(v)) throw new Error(`${y} ${sheet} row ${i}: bad cell for ${col.name}`);
        col.sum += v;
        const { c } = col.cont;
        b.add({ y: +y, o: c.o, office: c.office, d: c.d, sp: c.sp, name: col.name, party: col.party, votes: v, writein: col.wi, src });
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

write(st, { authority: 'Ohio Secretary of State', sources, contests: b.contests(), checks });
