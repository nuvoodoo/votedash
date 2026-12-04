'use strict';
// Virginia: Department of Elections precinct results CSVs for the November general elections (apps.elections.virginia.gov
// SBE_CSV). Virginia elects the General Assembly and its statewide executives in odd years, so the even-year November
// ballots carry only special elections for vacant legislative seats (2016: Senate 1 and 5, House 77 and 93; 2018: House 8;
// 2020: House 29). None is flagged sp: the official files' office titles ("Member House of Delegates") do not say special. Contests are built by summing the precinct rows and checked, candidate by candidate
// plus write-ins and total votes, against the district totals the Department of Elections states for the same contests in
// its Elections Database (historical.elections.virginia.gov).
// Left out: 2022 and 2024 (no state legislative or statewide executive contests on the ballot), 2026 (House 20 special,
// results still unofficial).
const { get, text, csv, num, builder, write } = require('../lib');
const ST = 'VA';
const b = builder(ST), checks = [], sources = {};
const SBE = y => `https://apps.elections.virginia.gov/SBE_CSV/ELECTIONS/ELECTIONRESULTS/${y}/${y}%20November%20General.csv`;
// Elections Database contest ids of the same contests (district totals), keyed "year|o|district"
const HIST = { '2016|u|1': 80942, '2016|u|5': 81025, '2016|l|77': 81024, '2016|l|93': 80943, '2018|l|8': 134103, '2020|l|29': 144622 };
const histUrl = id => `https://historical.elections.virginia.gov/api/download_contest/${id}_table.csv?split_party=false`;
const norm = s => String(s).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();

for (const y of [2016, 2018, 2020]) {
  const src = { url: SBE(y), label: `Virginia Department of Elections, ${y} November General results by precinct` };
  sources[y] = [{ label: src.label, url: src.url }];
  const rows = csv(text(get(ST, SBE(y))));
  const h = rows[0], ix = Object.fromEntries(h.map((k, i) => [k, i]));
  const ours = new Map();
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const dt = r[ix.DistrictType];
    const o = dt === 'State Senate' ? 'u' : dt === 'House of Delegates' ? 'l' : null; if (!o) continue;
    if (!/^Member (Senate of Virginia|House of Delegates)$/.test(r[ix.OfficeTitle].trim())) throw new Error(`${y} unexpected office ${r[ix.OfficeTitle]}`);
    const d = String(+r[ix.DistrictName]), office = o === 'u' ? 'MEMBER SENATE OF VIRGINIA' : 'MEMBER HOUSE OF DELEGATES';
    const wi = r[ix.WriteInVote] === '1';
    const name = wi ? 'Write-ins' : [r[ix.FirstName], r[ix.MiddleName], r[ix.LastName], r[ix.Suffix]].filter(x => x && x.trim()).join(' ');
    b.add({ y, o, office, d, name, party: r[ix.Party], votes: r[ix.TOTAL_VOTES], writein: wi, src });
    const k = `${y}|${o}|${d}`; if (!ours.has(k)) ours.set(k, { cand: new Map(), last: new Map(), w: 0 });
    const t = ours.get(k), v = num(r[ix.TOTAL_VOTES]);
    if (wi) t.w += v; else { t.cand.set(name, (t.cand.get(name) || 0) + v); t.last.set(name, norm(r[ix.LastName])); }
  }
  for (const [k, t] of ours) {
    const id = HIST[k]; if (!id) { checks.push({ what: `${k}: no official district total located`, ours: 0, official: null }); continue; }
    sources[y].push({ label: `Virginia Department of Elections, Elections Database, ${y} contest ${id} (district totals)`, url: histUrl(id) });
    const hr = csv(text(get(ST, histUrl(id), `historical/${id}.csv`))).filter(x => x.length > 2);
    const head = hr[0], tot = hr.find(x => /District$/.test(x[0]));
    const wiC = head.indexOf('Write-Ins'), tvC = head.indexOf('Total Votes Cast');
    const used = new Set();
    for (const [name, v] of t.cand) {
      // the two files spell names differently ("Lionell Spruill Sr" / "Lionell Spruill, Sr."): match on the last name
      const ln = t.last.get(name), ci = head.findIndex((x, i) => i >= 2 && i < wiC && norm(x).split(' ').includes(ln));
      checks.push({ what: `${k}: ${name}`, ours: v, official: ci >= 0 ? num(tot[ci]) : null }); if (ci >= 0) used.add(ci);
    }
    for (let i = 2; i < wiC; i++) if (!used.has(i)) checks.push({ what: `${k}: ${head[i]} (official file only)`, ours: null, official: num(tot[i]) });
    checks.push({ what: `${k}: write-ins`, ours: t.w, official: num(tot[wiC]) });
    checks.push({ what: `${k}: total votes cast`, ours: [...t.cand.values()].reduce((a, v) => a + v, 0) + t.w, official: num(tot[tvC]) });
  }
}

write(ST, { authority: 'Virginia Department of Elections / State Board of Elections', sources, contests: b.contests(), checks });
