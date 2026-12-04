'use strict';
// Arkansas Secretary of State: official general-election results from the state's election-night reporting system
// (KNOWiNK TotalResults, arkansas.tally-enr.com, linked from sos.arkansas.gov/elections/research/election-results; every
// election used reports "isOfficial": true). Results come per county (locations keyed by county FIPS) with the contest's
// own district-wide totals per choice. We sum the county results; checks: every choice's county sum against the
// contest's stated total for that choice, and the contest's stated total votes.
// Arkansas does not print unopposed candidates on the general-election ballot, so unopposed seats have no contest here.
const { get, text, builder, write } = require('../lib');
const st = 'AR';
const API = 'https://enr-results-api.totalresults.com/';
const LANDING = 'https://www.sos.arkansas.gov/elections/research/election-results';
// election id and the contest-type codes holding legislative and statewide contests (2018 and 2022 file Secretary of State
// and Commissioner of State Lands under "OTR"; 2026 uses descriptive codes)
const E = {
  2016: ['1836', ['STW', 'SEN', 'REP']],
  2018: ['1838', ['STW', 'OTR', 'SEN', 'REP']],
  2020: ['1841', ['SEN', 'REP']],
  2022: ['1844', ['STW', 'OTR', 'SEN', 'REP']],
  2024: ['1846', ['STW', 'SEN', 'REP']],
  2026: ['11b07106-031e-4d7c-911a-d01fb473d6dd', ['Statewide', 'State Senate', 'State Representative']],
};
const EXEC = /^(Governor|Lieutenant Governor|Attorney General|Secretary of State|State Treasurer|Auditor of State|Commissioner of State Lands)$/i;
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

function classify(y, name) {
  const n = clean(name);
  if (EXEC.test(n)) return { o: 'x', office: n.toUpperCase(), d: null, sp: y === 2024 && /^State Treasurer$/i.test(n) }; // AR constitutional officers are elected in midterm years; a 2024 Treasurer contest fills a vacancy
  const sp = /special election|unexpired/i.test(n);
  // "State Senate District 08", "State Senate, District 32", "STATE REPRESENTATIVE - DISTRICT 6 (UNION)", "STATE REPRESENTATIVE DIST 85"
  let m = n.match(/^(?:Special Election for )?State Senate\W+(?:District|Dist\.?)\s*(\d+)\b/i); if (m) return { o: 'u', office: 'STATE SENATE', d: String(+m[1]), sp };
  m = n.match(/^(?:Special Election for )?State Representative\W+(?:District|Dist\.?)\s*(\d+)\b/i); if (m) return { o: 'l', office: 'STATE REPRESENTATIVE', d: String(+m[1]), sp };
  return null;
}
// 2022+ ballot names may lead with the party code ("REP Kim Hammer", "R REP LES WARREN"); the party is kept separately
const candName = s => clean(s).replace(/^(?:[RDL] )?(?:REP|DEM|LIB|IND|GRN) (?=\S)/, '');
const PARTY = p => { p = clean(p).toUpperCase(); return /^REPUBLICAN/.test(p) ? 'REPUBLICAN' : /^DEMOCRAT/.test(p) ? 'DEMOCRAT' : /^LIBERTARIAN$/.test(p) ? 'LIBERTARIAN' : /^INDEPENDENT$/.test(p) ? 'INDEPENDENT' : ''; };

const b = builder(st), checks = [], sources = {};
for (const [y, [id, types]] of Object.entries(E)) {
  const yr = +y;
  const infoUrl = `${API}Election/GetElectionInfo?cid=arkansas&electionID=${id}`, listUrl = `${API}Contest/GetContestSearchList?cid=arkansas&electionID=${id}`;
  const info = JSON.parse(text(get(st, infoUrl, `${y}_info.json`)));
  if (info.isOfficial !== true) throw new Error(`${y}: results not marked official`);
  const list = JSON.parse(text(get(st, listUrl, `${y}_search.json`))).response.contests;
  // party names: the 2016-2024 elections carry the vendor's shared party table (e.g. "Nevada Green Party"); only the
  // Republican and Democratic ids are Arkansas parties there, every other candidate is id 1 (none given)
  const parties = info.response.parties || {};
  const partyOf = pid => PARTY((parties[pid] || {}).partyName);
  sources[y] = [];
  for (const t of types) {
    const url = `${API}Contest/GetContestResults?cId=arkansas&electionID=${id}&contestType=${encodeURIComponent(t)}`;
    const r = JSON.parse(text(get(st, url, `${y}_${t.replace(/ /g, '_')}.json`)));
    if (r.isOfficial !== true) throw new Error(`${y} ${t}: results not marked official`);
    const src = { url, label: `Arkansas Secretary of State, ${info.response.name} official results (${t})` };
    let used = 0;
    for (const c of Object.values(r.response.contests || {})) {
      const meta = list[c.contestID]; if (!meta) throw new Error(`${y}: contest ${c.contestID} not in contest list`);
      const k = classify(yr, meta.contestName); if (!k) continue;
      const choices = meta.choices;
      if (Object.values(choices).every(ch => /^(for|against)$/i.test(clean(ch.name)))) continue; // a question, not a candidate contest
      if (c.hasRecount) throw new Error(`${y} ${meta.contestName}: recount flagged`);
      used++;
      const mag = meta.voteFor || 1, sums = new Map();
      for (const loc of Object.values(c.locations || {})) {
        for (const ch of [...(loc.choices || []), ...(loc.writeinChoices || loc.writeInChoices || [])]) {
          const m = choices[ch.choiceID]; if (!m) throw new Error(`${y} ${meta.contestName}: unknown choice ${ch.choiceID}`);
          const writein = !!m.isWriteIn || /^write-?ins?$/i.test(clean(m.name));
          b.add({ y: yr, o: k.o, office: k.office, d: k.d, sp: k.sp, mag, name: candName(m.name), party: partyOf(ch.partyID || m.partyID), votes: ch.totalVotes, writein, src });
          sums.set(ch.choiceID, (sums.get(ch.choiceID) || 0) + ch.totalVotes);
        }
      }
      let all = 0;
      for (const ch of [...(c.choices || []), ...(c.writeInChoices || c.writeinChoices || [])]) {
        checks.push({ what: `${y} ${meta.contestName}: ${clean(choices[ch.choiceID].name)} (county sum vs contest total)`, ours: sums.get(ch.choiceID) || 0, official: ch.totalVotes });
        all += sums.get(ch.choiceID) || 0;
      }
      checks.push({ what: `${y} ${meta.contestName}: total votes`, ours: all, official: c.totalVotes });
    }
    if (used) sources[y].push({ label: src.label, url: src.url });
  }
  if (!sources[y].length) delete sources[y];
}
for (const y of Object.keys(sources)) sources[y].unshift({ label: 'Arkansas Secretary of State, Election Results (links the official results site)', url: LANDING });
write(st, { authority: 'Arkansas Secretary of State', sources, contests: b.contests(), checks });
