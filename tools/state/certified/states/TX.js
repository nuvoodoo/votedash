'use strict';
// Texas: Secretary of State, Elections Division. Official canvass results only.
// 2016, 2018: "HISTORICAL ELECTIONS - OFFICIAL RESULTS" race summary pages (candidate canvass votes + a Race Total per race).
// 2020-2024: results.texas-election.com canvass reports. We sum the county-by-county canvass and check every candidate
// against the statewide Official Canvass Report (a second official file from the same authority).
// 2026: official canvass not yet published (election flagged unofficial), left out.
const fs = require('fs');
const { get, xlsx, num, builder, write } = require('../lib');
const ST = 'TX';
const b = builder(ST), checks = [], sources = {};

// office name as printed -> contest; null when not a contest we keep
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|COMPTROLLER OF PUBLIC ACCOUNTS|COMMISSIONER OF THE GENERAL LAND OFFICE|COMMISSIONER OF AGRICULTURE|RAILROAD COMMISSIONER)( - UNEXPIRED TERM)?$/;
function contest(raw) {
  const o = String(raw).toUpperCase().replace(/\s+/g, ' ').replace(/\s*-\s*$/, '').trim();
  const sp = /UNEXPIRED/.test(o);
  let m = o.match(/^STATE SENATOR,? DISTRICT (\d+)/); if (m) return { o: 'u', office: 'STATE SENATOR', d: m[1], sp };
  m = o.match(/^STATE REPRESENTATIVE,? DISTRICT (\d+)/); if (m) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  m = o.match(EXEC); if (m) return { o: 'x', office: m[1], d: null, sp };
  return null;
}
const ENT = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
const clean = n => String(n).replace(/&(quot|amp|apos|lt|gt|nbsp);/gi, (_, e) => ENT[e.toLowerCase()]).replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c)).replace(/\(I\)\s*$/, '').replace(/\s+/g, ' ').trim().toUpperCase();
const isWI = p => /^(W-I|WRI)$/i.test(String(p).trim());

// ---------- 2016, 2018: race summary HTML ----------
for (const [y, id] of [[2016, 319], [2018, 331]]) {
  const url = `https://elections.sos.state.tx.us/elchist${id}_state.htm`;
  const src = { url, label: `Texas SOS, ${y} General Election Race Summary Report (official results)` };
  sources[y] = [{ label: src.label, url }];
  const h = fs.readFileSync(get(ST, url, `elections.sos.state.tx.us_elchist${id}_state.htm`), 'latin1');
  const rows = h.split(/<tr>/i).slice(1).map(r => [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()));
  let cur = null, sum = 0, heads = 0, totals = 0;
  for (const c of rows) {
    if (c.length >= 1 && c[0] && !/^-+$/.test(c[0])) { cur = contest(c[0]); sum = 0; if (cur) { cur.label = c[0].replace(/\s*-\s*$/, '').trim(); heads++; } continue; }
    if (!cur) continue;
    if (c[2] === 'Race Total') { checks.push({ what: `${y} ${cur.label} race total`, ours: sum, official: num(c[3]) }); totals++; cur = null; continue; }
    if (!c[1] || /^-+$/.test(c[3] || '')) continue;
    const v = num(c[3]); sum += v;
    b.add({ y, ...cur, name: clean(c[1]), party: isWI(c[2]) ? '' : c[2], votes: v, writein: isWI(c[2]), src });
  }
  if (heads !== totals) throw new Error(`${y}: ${heads} contests but ${totals} race totals`);
}

// ---------- 2020-2024: canvass reports ----------
for (const [y, id] of [[2020, 44144], [2022, 47009], [2024, 49664]]) {
  const base = `https://results.texas-election.com/static/data/Reports/${id}/`;
  const canvass = Object.values(xlsx(get(ST, base + 'OfficialCanvassReport.xlsx', `${id}_OfficialCanvassReport.xlsx`)))[0];
  const county = Object.values(xlsx(get(ST, base + 'CountybyCountyCanvassReport.xlsx', `${id}_CountybyCountyCanvassReport.xlsx`)))[0];
  const src = { url: base + 'CountybyCountyCanvassReport.xlsx', label: `Texas SOS, ${y} General Election County by County Canvass Report` };
  sources[y] = [{ label: src.label, url: src.url }, { label: `Texas SOS, ${y} General Election Official Canvass Report`, url: base + 'OfficialCanvassReport.xlsx' }];
  // statewide canvass: party and official total per candidate
  const off = new Map();
  for (const r of canvass.slice(1)) {
    const c = contest(r[1]); if (!c) continue;
    const k = r[1].trim() + '|' + clean(r[2]);
    if (off.has(k)) throw new Error('duplicate canvass row ' + k);
    off.set(k, { party: String(r[3]).trim(), votes: num(r[4]), sum: 0, seen: false });
  }
  for (const r of county.slice(1)) {
    const c = contest(r[1]); if (!c) continue;
    const k = r[1].trim() + '|' + clean(r[2]); const e = off.get(k);
    if (!e) throw new Error(`${y}: county row candidate not in canvass: ${k}`);
    const v = num(r[4]); e.sum += v; e.seen = true;
    b.add({ y, ...c, name: clean(r[2]), party: isWI(e.party) ? '' : e.party, votes: v, writein: isWI(e.party), src });
  }
  // 2022 lists unopposed candidates with 0 canvass votes and no county rows: keep them at 0 (an empty county sum is 0)
  for (const [k, e] of off) {
    if (!e.seen) { const [office, name] = k.split('|'); b.add({ y, ...contest(office), name, party: isWI(e.party) ? '' : e.party, votes: 0, writein: isWI(e.party), src }); }
    checks.push({ what: `${y} ${k} canvass votes`, ours: e.sum, official: e.votes });
  }
}

write(ST, { authority: 'Texas Secretary of State, Elections Division', sources, contests: b.contests(), checks });
