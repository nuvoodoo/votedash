'use strict';
// Utah: Lieutenant Governor's Office of Elections, State Board of Canvassers statewide canvass workbooks (vote.utah.gov).
// Each sheet: row 1 names the contests (one per group of columns), row 3 the candidates "Name (PARTY)", one row per county,
// then TOTAL (per candidate) and "Contest Sum" (per contest). Contests are built by summing the county rows and checked
// against both stated totals.
// Left out: 2022 (the only canvass is a scanned PDF with no text layer), 2024 (canvass PDF is scanned except 4 pages; no
// spreadsheet), 2026 (the state canvass gives single-county legislative races as winners only; the multi-county races are
// in a text PDF but a partial year is not imported).
const { get, xlsx, num, builder, write } = require('../lib');
const ST = 'UT';
const b = builder(ST), checks = [], sources = {};
const FILES = {
  2016: 'https://vote.utah.gov/wp-content/uploads/2023/09/2016-General-Election-Statewide-Canvass.xlsx',
  2018: 'https://vote.utah.gov/wp-content/uploads/2023/09/2018-General-Election-Canvass-1.xlsx',
  2020: 'https://vote.utah.gov/wp-content/uploads/2021/02/2020-General-Election-Statewide-Canvass.xlsx',
};
const EXEC = { 'GOVERNOR & LIEUTENANT GOVERNOR': 'GOVERNOR', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE AUDITOR': 'STATE AUDITOR', 'STATE TREASURER': 'STATE TREASURER' };
const clean = s => String(s).replace(/\s+/g, ' ').trim();

for (const [y, url] of Object.entries(FILES)) {
  const src = { url, label: `Utah State Board of Canvassers, ${y} General Election statewide canvass` };
  sources[y] = [{ label: src.label, url }];
  const wb = xlsx(get(ST, url));
  for (const [sheet, rows] of Object.entries(wb)) {
    if (!/^(State Offices|(Multi|Single)[- ]County (Senate|House))$/.test(sheet)) continue;
    const col0 = rows.map(r => clean(r[0]));
    const iTot = col0.indexOf('TOTAL'), iSum = col0.indexOf('Contest Sum'), iCounty = col0.indexOf('County');
    if (iTot < 0 || iSum < 0 || iCounty < 0) throw new Error(`${y} ${sheet}: layout`);
    const countyRows = rows.slice(iCounty + 1, iTot);
    if (countyRows.length !== 29) throw new Error(`${y} ${sheet}: ${countyRows.length} county rows`);
    const hdr = rows[0], cands = rows[iCounty];
    const starts = hdr.map((v, i) => i > 0 && clean(v) ? i : -1).filter(i => i > 0);
    starts.forEach((s, si) => {
      const title = clean(hdr[s]), end = si + 1 < starts.length ? starts[si + 1] : Math.max(hdr.length, cands.length);
      let o, office, d = null, sp = false;
      const m = title.match(/^Utah (Senate|House)\s*-?\s*District\s*-?\s*(\d+)\s*(\((.*)\))?$/i);
      if (m) { o = /senate/i.test(m[1]) ? 'u' : 'l'; office = o === 'u' ? 'UTAH SENATE' : 'UTAH HOUSE'; d = m[2]; sp = !!m[3] && /2 year term/i.test(m[4]); if (m[3] && !sp) throw new Error('unknown qualifier ' + title); }
      else if (EXEC[title.toUpperCase()]) { o = 'x'; office = EXEC[title.toUpperCase()]; }
      else throw new Error(`${y} ${sheet}: unknown contest ${title}`);
      let tsum = 0;
      for (let c = s; c < end; c++) {
        const h = clean(cands[c]); if (!h) continue;
        const pm = h.match(/^(.*?)\s*\(([^)]*)\)$/); if (!pm) throw new Error(`${y} ${title}: candidate header ${h}`);
        const wi = /write-?in/i.test(pm[2]);
        // joint Governor/Lt. Governor ticket printed as "Governor, Lt. Governor": the contest is GOVERNOR, the name the governor's
        const name = o === 'x' && office === 'GOVERNOR' ? pm[1].split(',')[0].trim() : pm[1].trim();
        let sum = 0;
        for (const r of countyRows) {
          const v = clean(r[c]); if (v === '') continue;
          b.add({ y: +y, o, office, d, sp, name, party: pm[2], votes: v, writein: wi, src });
          sum += num(v);
        }
        checks.push({ what: `${y} ${office}${d ? ' ' + d : ''}: ${pm[1]}`, ours: sum, official: num(rows[iTot][c]) });
        tsum += sum;
      }
      checks.push({ what: `${y} ${office}${d ? ' ' + d : ''}${sp ? ' (2 year term)' : ''}: contest sum`, ours: tsum, official: num(rows[iSum][s]) });
    });
  }
}

write(ST, { authority: 'Utah Lieutenant Governor, Office of Elections (State Board of Canvassers)', sources, contests: b.contests(), checks });
