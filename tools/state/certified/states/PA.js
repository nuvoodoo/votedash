'use strict';
// Pennsylvania: Department of State, Bureau of Elections: the DOS "Election Returns" JSON API behind
// www.electionreturns.pa.gov (the site's pages sit behind a bot wall; its /api/ElectionReturn/ endpoints answer).
//   GetOfficeData  – every district of an office with each candidate's total votes (Level "-")
//   GetCountyBreak – one district (or Statewide) broken down by county
// Candidates are summed over the county rows and checked against the totals GetOfficeData states, candidate by
// candidate. The responses are JSON encoded twice (a JSON string holding JSON).
// The Governor rows carry the Lieutenant Governor running mate in their own field (RunningMateName), so the joint
// ticket is also recorded as a LIEUTENANT GOVERNOR contest with the running mates' names and the ticket's votes.
// 2026 (election 117) is still flagged active by the API and no certification could be confirmed: left out.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, text, builder, write } = require('../lib');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const st = 'PA';
const API = 'https://www.electionreturns.pa.gov/api/ElectionReturn/';
const ELECTIONS = { 2016: 54, 2018: 63, 2020: 83, 2022: 94, 2024: 105 };
const OFFICES = { 3: ['x', 'GOVERNOR'], 5: ['x', 'ATTORNEY GENERAL'], 6: ['x', 'AUDITOR GENERAL'], 7: ['x', 'STATE TREASURER'], 12: ['u', 'STATE SENATOR'], 13: ['l', 'STATE REPRESENTATIVE'] };

// The API answers in XML unless JSON is asked for (lib.get asks for HTML), so the files are fetched here, once, into
// RAW/PA/. An office not on that year's ballot answers with an empty string.
function load(url, name) {
  const f = path.join(RAW, st, name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '120', '-A', UA, '-H', 'Accept: application/json', '-o', f, url], { windowsHide: true });
  }
  let j = JSON.parse(text(f)); if (typeof j === 'string') j = j ? JSON.parse(j) : {};
  return j;
}
// "SHAPIRO, JOSHUA D" -> "JOSHUA D SHAPIRO"; "RAFFERTY, JOHN C JR" -> "JOHN C RAFFERTY JR"; "TIM BRENNAN" unchanged
function name(s) {
  s = String(s).trim().replace(/\s+/g, ' ');
  const m = s.match(/^([^,]+), (.+)$/); if (!m) return s;
  const sm = m[2].match(/^(.*?)\s+(JR\.?|SR\.?|II|III|IV)$/i);
  return sm ? `${sm[1]} ${m[1]} ${sm[2]}` : `${m[2]} ${m[1]}`;
}

const b = builder(st), checks = [], sources = {};
for (const [y, eid] of Object.entries(ELECTIONS)) {
  const Y = +y; sources[y] = [];
  for (const [oid, [o, office]] of Object.entries(OFFICES)) {
    const odUrl = `${API}GetOfficeData?officeId=${oid}&methodName=GetOfficeData&electionid=${eid}&electiontype=G&isactive=0`;
    const od = load(odUrl, `${y}/office-${oid}.json`);
    const groups = Object.values(od.Election || {})[0];
    if (!groups) continue; // office not on this year's ballot
    sources[y].push({ url: odUrl, label: `Pennsylvania DOS Election Returns, ${y} general election, ${office} (by district)` });
    for (const g of groups) for (const [key, arr] of Object.entries(g)) for (const dist of arr) {
      const did = dist.DistrictId;
      const d = o === 'x' ? null : (dist.District.match(/^(\d+)(?:st|nd|rd|th) (?:Senatorial|Legislative) District$/) || [])[1];
      if (o !== 'x' && !d) throw new Error(`${y} ${office}: district "${dist.District}" (${key})`);
      const cbUrl = `${API}GetCountyBreak?officeId=${oid}&districtId=${did}&methodName=GetCountyBreak&electionid=${eid}&electiontype=G&isactive=0`;
      const cb = load(cbUrl, `${y}/county-${oid}-${did}.json`);
      const src = { url: cbUrl, label: `Pennsylvania DOS Election Returns, ${y} general election, ${office}${d ? ' ' + dist.District : ''}, by county` };
      const sums = new Map();
      for (const cg of Object.values(cb.Election)[0]) for (const rows of Object.values(cg)) for (const r of rows) {
        const k = r.CandidateName.trim();
        const e = sums.get(k) || { party: r.PartyName, mate: r.RunningMateName, v: 0 }; e.v += Number(r.Votes); sums.set(k, e);
      }
      for (const c of dist.Candidates) {
        const k = c.CandidateName.trim(), e = sums.get(k);
        checks.push({ what: `${y} ${office} ${dist.District} ${k}: county rows summed vs stated total`, ours: e ? e.v : 'missing', official: Number(c.Votes) });
      }
      if (sums.size !== dist.Candidates.length) checks.push({ what: `${y} ${office} ${dist.District}: candidates in county break vs district`, ours: sums.size, official: dist.Candidates.length });
      for (const [k, e] of sums) {
        b.add({ y: Y, o, office, d, name: name(k), party: e.party, votes: e.v, src });
        if (oid === '3' && e.mate && e.mate.trim()) b.add({ y: Y, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: name(e.mate), party: e.party, votes: e.v, src });
      }
    }
  }
}

write(st, { authority: 'Pennsylvania Department of State, Bureau of Elections', sources, contests: b.contests(), checks });
