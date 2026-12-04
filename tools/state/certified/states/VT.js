'use strict';
// Vermont: Secretary of State Elections Database (electionarchive.vermont.gov, the "Election Results Archive" linked from the
// SoS elections results page). One CSV per contest: a district (or statewide) total row, then one row per city/town (and
// precinct rows nested under some towns). Contests are built by summing the city/town rows; every candidate, the write-ins
// and the total votes cast are checked against the district/statewide total row the same file states.
// Contest ids and seat counts come from the archive's own search API (cached in RAW/VT/event_{id}.json).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, text, csv, num, builder, write } = require('../lib');
const ST = 'VT';
const b = builder(ST), checks = [], sources = {};
const EVENTS = { 2016: 52, 2018: 284, 2020: 319, 2022: 321, 2024: 324, 2026: 327 };
const API = 'https://electionarchive.vermont.gov/api/graphql_pr';
const EXEC = /^(Governor|Lieutenant Governor|State Treasurer|Secretary of State|Auditor of Accounts|Attorney General)$/;

// contests of one election event from the archive search API (POST), cached once
function contestsOf(ev) {
  const f = path.join(RAW, ST, `event_${ev}.json`);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    const query = 'query Q($f: SearchFilters!, $p: Pagination!) { search(filters: $f, pagination: $p) { results { id nSeats office { name } division { displayName } eventTypeDisplayName } } }';
    const body = JSON.stringify({ query, variables: { f: { global: { events: [ev] }, contests: { candidates: [], divisions: [], offices: [] }, specialElectionsOnly: false, voterStats: false, stages: [] }, p: { page: 1, size: 500 } } });
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const bf = f + '.body'; fs.writeFileSync(bf, body);
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '120', '-H', 'content-type: application/json', '-H', 'X-Elstats-Tenant: vt2', '--data-binary', '@' + bf, '-o', f, API], { windowsHide: true });
    fs.unlinkSync(bf);
  }
  const j = JSON.parse(text(f)); if (!j.data) { fs.unlinkSync(f); throw new Error('archive search failed for event ' + ev + ': ' + JSON.stringify(j.errors)); }
  if (j.data.search.results.length >= 500) throw new Error('more than one page of contests for event ' + ev);
  return j.data.search.results;
}

for (const [y, ev] of Object.entries(EVENTS)) {
  sources[y] = [{ label: `Vermont Secretary of State, Elections Database: ${y} General Election, results by contest (city/town), one CSV per contest`, url: 'https://electionarchive.vermont.gov/' }];
  for (const r of contestsOf(ev)) {
    if (!/General/i.test(r.eventTypeDisplayName || '')) continue;
    const on = r.office && r.office.name, dn = r.division && r.division.displayName || '';
    let o, office, d = null;
    if (on === 'State Senate') { o = 'u'; office = 'STATE SENATE'; d = dn.replace(/\s+State Senate District$/, ''); }
    else if (on === 'State Representative') { o = 'l'; office = 'STATE REPRESENTATIVE'; d = dn.replace(/\s+State House District$/, ''); }
    else if (EXEC.test(on || '')) { o = 'x'; office = on.toUpperCase(); }
    else continue;
    const url = `https://electionarchive.vermont.gov/api/download_contest/${r.id}_table.csv?split_party=false`;
    const src = { url, label: `Vermont SoS Elections Database, ${y} General Election, ${on}${d ? ' ' + d : ''}` };
    const rows = csv(text(get(ST, url, `${y}/${r.id}.csv`))).filter(x => x.length > 2);
    const head = rows[0], parties = rows[1];
    const col = n => head.indexOf(n);
    const wiC = col('Write-Ins'), tvC = col('Total Votes Cast');
    const candCols = head.map((h, i) => i).filter(i => i >= 2 && i < (wiC >= 0 ? wiC : tvC));
    const totRows = rows.filter(x => x[0] && !/^(City\/Town|Precinct)$/.test(x[0]) && x !== head && x !== parties);
    if (totRows.length !== 1) throw new Error(`${y} ${r.id}: expected one total row, found ${totRows.length}`);
    const tot = totRows[0], towns = rows.filter(x => x[0] === 'City/Town');
    const sums = new Map(); let wsum = 0, tvsum = 0;
    for (const t of towns) {
      for (const i of candCols) {
        // fusion: VT reports one count per candidate; label the candidate with the first-listed party ("Democratic/Progressive")
        b.add({ y: +y, o, office, d, mag: r.nSeats || 1, name: head[i], party: String(parties[i] || '').split('/')[0], votes: t[i] || 0, src });
        sums.set(i, (sums.get(i) || 0) + num(t[i] || 0));
      }
      if (wiC >= 0) { b.add({ y: +y, o, office, d, mag: r.nSeats || 1, name: 'Write-Ins', votes: t[wiC] || 0, writein: true, src }); wsum += num(t[wiC] || 0); }
      tvsum += num(t[tvC] || 0);
    }
    const lab = `${y} ${office}${d ? ' ' + d : ''}`;
    for (const i of candCols) checks.push({ what: `${lab}: ${head[i]}`, ours: sums.get(i) || 0, official: num(tot[i]) });
    if (wiC >= 0) checks.push({ what: `${lab}: write-ins`, ours: wsum, official: num(tot[wiC]) });
    checks.push({ what: `${lab}: total votes cast`, ours: [...sums.values()].reduce((a, v) => a + v, 0) + wsum, official: num(tot[tvC]) });
    checks.push({ what: `${lab}: total votes cast (town rows)`, ours: tvsum, official: num(tot[tvC]) });
  }
}

write(ST, { authority: 'Vermont Secretary of State, Elections Division', sources, contests: b.contests(), checks });
