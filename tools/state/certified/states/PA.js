'use strict';
// Pennsylvania: Department of State, Bureau of Elections: the DOS "Election Returns" JSON API behind
// www.electionreturns.pa.gov (the site's pages sit behind a bot wall; its /api/ElectionReturn/ endpoints answer).
//   GetAllElections – every election the DOS reports (general, municipal, primaries, specials), with ISActive
//   GetOfficeData   – every district of an office with each candidate's total votes (Level "-")
//   GetCountyBreak  – one district (or Statewide) broken down by county
// Every election from 2016 through 2026 and every office the API answers for (office ids 1-20, 49, 50: federal,
// statewide executive, appellate and common pleas courts incl. retention questions, General Assembly, national
// convention delegates). Votes are the totals GetOfficeData states; the county rows of GetCountyBreak are summed and
// checked against them, candidate by candidate. The responses are JSON encoded twice (a JSON string holding JSON).
// The Governor rows of a general election carry the Lieutenant Governor running mate (RunningMateName): the joint
// ticket is also recorded as a LIEUTENANT GOVERNOR contest with the running mates' names and the ticket's votes.
// Primaries: candidates come grouped by party; each party's race is its own contest (primary = the party).
// Retention questions: one contest per judge (d = the judge as printed), choices YES / NO.
// ISActive = 1 (the 2026 general election, still being counted) ships as status 'unofficial'.
// Write-ins: the API carries no write-in figures for any election.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, text, builder, write } = require('../lib');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const st = 'PA';
const API = 'https://www.electionreturns.pa.gov/api/ElectionReturn/';
const OIDS = [...Array.from({ length: 20 }, (_, i) => i + 1), 49, 50];
// o by office id (office names are taken as printed)
const O = { 1: 'f', 2: 'f', 3: 'x', 4: 'x', 5: 'x', 6: 'x', 7: 'x', 8: 'c', 9: 'c', 10: 'c', 11: 'f', 12: 'u', 13: 'l', 14: 'c', 15: 'c', 49: 'c', 50: 'c' };
// files fetched before this layout (the 2016-2024 general elections) stay where they are
const OLD = { 54: 2016, 63: 2018, 83: 2020, 94: 2022, 105: 2024 };

// The API answers in XML unless JSON is asked for (lib.get asks for HTML), so the files are fetched here, once, into
// RAW/PA/. An office not on that election's ballot answers with an empty string.
function load(url, name) {
  const f = path.join(RAW, st, name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '120', '--retry', '3', '-A', UA, '-H', 'Accept: application/json', '-o', f, url], { windowsHide: true });
  }
  let j = JSON.parse(text(f)); if (typeof j === 'string') j = j ? JSON.parse(j) : {};
  return j;
}
// "SHAPIRO, JOSHUA D" -> "JOSHUA D SHAPIRO"; "RAFFERTY, JOHN C JR" -> "JOHN C RAFFERTY JR"; "TIM BRENNAN" unchanged;
// county rows of primaries append the party: "DAVE MCCORMICK(REP)"
function name(s) {
  s = String(s).trim().replace(/\([A-Z]{1,5}\)$/, '').trim().replace(/\s+/g, ' ');
  const m = s.match(/^([^,]+), (.+)$/); if (!m) return s;
  const sm = m[2].match(/^(.*?)\s+(JR\.?|SR\.?|II|III|IV)$/i);
  return sm ? `${sm[1]} ${m[1]} ${sm[2]}` : `${m[2]} ${m[1]}`;
}
const key = s => name(s).toUpperCase();
// candidate rows of one district / county entry: [{ party (primary group or row party), row }]
const rowsOf = cands => (cands || []).flatMap(x => x.CandidateName != null ? [{ grp: null, r: x }] : Object.entries(x).flatMap(([p, rs]) => rs.map(r => ({ grp: p, r }))));
const dnum = s => (String(s).match(/^(\d+)(?:st|nd|rd|th) (?:Senatorial|Legislative|Congressional) District$/) || [])[1];

let elections = load(`${API}GetAllElections?methodName=GetAllElections`, 'elections.json');
elections = JSON.parse((Array.isArray(elections) ? elections : JSON.parse(elections))[0].ElectionData)
  .filter(e => +e.ElectionYear >= 2016 && +e.ElectionYear <= 2026);

// Every district id seen per office (from the GetOfficeData files of all elections, cached or fetched) and the
// last district name it carried: the active election (2026 General) answers GetOfficeData with an empty string while
// it is being counted, but answers GetCountyBreak per district, so its districts are read from there.
const DIDS = {}, OFFICE_NAME = {};
const b = builder(st), checks = [], sources = {}, notes = [];
for (const e of elections) {
  const y = +e.ElectionYear, eid = e.Electionid, et = e.ElectionType, active = e.ISActive === '1';
  const el = e.ElectionName.replace(/\s+/g, ' ').trim(), status = active ? 'unofficial' : 'official';
  const dir = et === 'G' && OLD[eid] === y ? String(y) : `e${eid}${et}`;
  const q = `&electionid=${eid}&electiontype=${et}&isactive=${active ? 1 : 0}`;
  sources[y] = sources[y] || [];
  for (const oid of OIDS) {
    const odUrl = `${API}GetOfficeData?officeId=${oid}&methodName=GetOfficeData${q}`;
    const od = load(odUrl, `${dir}/office-${oid}.json`);
    let [officeName, groups] = Object.entries(od.Election || {})[0] || [];
    if (groups) OFFICE_NAME[oid] = officeName;
    for (const g of groups || []) for (const arr of Object.values(g)) for (const dist of arr) (DIDS[oid] = DIDS[oid] || new Set()).add(dist.DistrictId);
    if (!groups && active) {
      // build the district list from GetCountyBreak: candidate totals = the county rows summed (no stated total)
      const arr = [];
      for (const did of [...(DIDS[oid] || [])].sort((a, c) => a - c)) {
        const cb = load(`${API}GetCountyBreak?officeId=${oid}&districtId=${did}&methodName=GetCountyBreak${q}`, `${dir}/county-${oid}-${did}.json`);
        const [D, cgs] = Object.entries(cb.Election || {})[0] || [];
        if (!cgs) continue;
        const tot = new Map();
        for (const cg of cgs) for (const rows of Object.values(cg)) for (const { r } of rowsOf(rows)) {
          const k = key(r.CandidateName), t = tot.get(k) || { ...r, Votes: 0, YesVotes: 0, NoVotes: 0 };
          t.Votes += Number(r.Votes); t.YesVotes += Number(r.YesVotes || 0); t.NoVotes += Number(r.NoVotes || 0); tot.set(k, t);
        }
        arr.push({ DistrictId: did, District: D, Candidates: [...tot.values()], fromCounties: true });
      }
      if (arr.length) { officeName = OFFICE_NAME[oid] || `Office ${oid}`; groups = [{ '': arr }]; }
    }
    if (!groups) continue;
    if (groups[0][''] && groups[0][''][0].fromCounties) {
      for (const dist of groups[0]['']) sources[y].push({ url: `${API}GetCountyBreak?officeId=${oid}&districtId=${dist.DistrictId}&methodName=GetCountyBreak${q}`, label: `Pennsylvania DOS Election Returns, ${el}, ${officeName} ${dist.District.trim()} (by county, unofficial, still being counted)` });
      notes.push({ y, text: `${el}, ${officeName}: still being counted; the Department of State's returns give these contests by county only, and the totals shown are the county figures added up.` });
    } else sources[y].push({ url: odUrl, label: `Pennsylvania DOS Election Returns, ${el}, ${officeName} (by district)${active ? ' (unofficial, still being counted)' : ''}` });
    const isRet = /\(Retention\)/.test(officeName);
    for (const g of groups) for (const arr of Object.values(g)) for (const dist of arr) {
      const did = dist.DistrictId, D = dist.District.trim();
      const o = O[oid] || 'k';
      const d = D === 'Statewide' ? null : (o === 'u' || o === 'l' || (o === 'f' && oid === 11)) ? (dnum(D) || D) : D;
      const cbUrl = `${API}GetCountyBreak?officeId=${oid}&districtId=${did}&methodName=GetCountyBreak${q}`;
      const cb = load(cbUrl, `${dir}/county-${oid}-${did}.json`);
      const src = { url: dist.fromCounties ? cbUrl : odUrl, label: `Pennsylvania DOS Election Returns, ${el}, ${officeName}${d ? ' ' + D : ''}${dist.fromCounties ? ' (by county, unofficial, still being counted)' : ''}` };
      const where = `${y} ${el} ${officeName} ${D}`;
      // county rows summed per (group, candidate)
      const sums = new Map();
      for (const cg of Object.values(cb.Election || {})[0] || []) for (const rows of Object.values(cg)) for (const { grp, r } of rowsOf(rows)) {
        const k = (grp || '') + '|' + key(r.CandidateName);
        const s = sums.get(k) || { v: 0, yes: 0, no: 0 }; s.v += Number(r.Votes); s.yes += Number(r.YesVotes || 0); s.no += Number(r.NoVotes || 0); sums.set(k, s);
      }
      const hasCb = sums.size > 0 && !dist.fromCounties;
      for (const { grp, r } of rowsOf(dist.Candidates)) {
        const k = (grp || '') + '|' + key(r.CandidateName), s = sums.get(k);
        const primary = et === 'P' ? (grp || r.PartyName || null) : null;
        const sp = et === 'S';
        const base = { y, el, status, sp, primary, src };
        if (isRet || r.IsRetention === '1') {
          const office = officeName;
          b.add({ ...base, o, office, d: name(r.CandidateName), name: 'YES', votes: r.YesVotes });
          b.add({ ...base, o, office, d: name(r.CandidateName), name: 'NO', votes: r.NoVotes });
          if (hasCb) {
            checks.push({ what: `${where} ${r.CandidateName.trim()} YES: county rows summed vs stated total`, ours: s ? s.yes : 'missing', official: Number(r.YesVotes) });
            checks.push({ what: `${where} ${r.CandidateName.trim()} NO: county rows summed vs stated total`, ours: s ? s.no : 'missing', official: Number(r.NoVotes) });
          }
          continue;
        }
        b.add({ ...base, o, office: officeName, d, jur: o === 'k' ? 'Pennsylvania' : null, name: name(r.CandidateName), party: r.PartyName, votes: r.Votes });
        if (oid === 3 && et !== 'P' && r.RunningMateName && r.RunningMateName.trim()) b.add({ ...base, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: name(r.RunningMateName), party: r.PartyName, votes: r.Votes });
        if (hasCb) checks.push({ what: `${where} ${grp ? grp + ' ' : ''}${r.CandidateName.trim()}: county rows summed vs stated total`, ours: s ? s.v : 'missing', official: Number(r.Votes) });
      }
    }
  }
}

write(st, { authority: 'Pennsylvania Department of State, Bureau of Elections', sources, contests: b.contests(), checks, notes });
