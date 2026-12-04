'use strict';
// North Dakota: Secretary of State (results certified by the State Canvassing Board). 2016-2024: the official results site's
// server-rendered contest pages (results.sos.nd.gov, "Official | {year} General Election Results"), one block per contest with
// each candidate's votes and the contest's stated "Total Votes"; check = sum of candidates (write-ins included) vs that total.
// 2026: the new results site's API (resultsnd.sos.nd.gov, "isOfficial": true), contest totals with county (location) rows;
// checks = sum of counties vs each candidate's stated total, and sum of candidates vs the contest's stated total votes.
const fs = require('fs');
const { get, builder, write, num } = require('../lib');
const st = 'ND';
const R = 'https://results.sos.nd.gov/ResultsSW.aspx?';
const API = 'https://api.resultsnd.sos.nd.gov/';
const EID = { 2016: 'NT3DecKycoM.', 2018: 'bdXDzl1YpEQ.', 2020: 'StuhWbgeuSk.', 2022: 'vxUYQ0lrpP4.', 2024: '' };
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const EXEC = /^(Governor and Lt\. Governor|Governor and Lieutenant Governor|Secretary of State|Attorney General|State Auditor|State Treasurer|Insurance Commissioner|Agriculture Commissioner|Public Service Commissioner|Tax Commissioner|Superintendent of Public Instruction)( Unexpired \d-Year Term)?$/i;
// contest name -> key, or null
function classify(name) {
  name = sp(name);
  let m = name.match(/^State (Senator|Representative)( Unexpired \d-Year Term)? District (\d+)([AB])?$/i);
  if (m) return { o: /senator/i.test(m[1]) ? 'u' : 'l', office: /senator/i.test(m[1]) ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: String(+m[3]) + (m[4] ? m[4].toUpperCase() : ''), sp: !!m[2] };
  if (/^State (Senator|Representative)/i.test(name)) throw new Error('unrecognised legislative contest ' + name);
  if ((m = name.match(EXEC))) return { o: 'x', office: /^Governor/i.test(m[1]) ? 'GOVERNOR' : m[1].toUpperCase(), d: null, sp: !!m[2] };
  return null;
}
const govName = (k, n) => k.office === 'GOVERNOR' ? n.split(/ & | and /)[0] : n;   // joint ticket: the Governor

// 2016-2024 results page -> [{ name, mag, cand: [{ name, party, votes, writein }], total }]
function page(f) {
  const s = fs.readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&#x27;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
  const out = [];
  const OFF = 'State (?:Senator|Representative)|Governor|Secretary of State|Attorney General|State Auditor|State Treasurer|Insurance Commissioner|Agriculture Commissioner|Public Service Commissioner|Tax Commissioner|Superintendent of Public Instruction';
  for (const m of s.matchAll(new RegExp(`((?:${OFF})[^|]*?) Vote For (\\d+) Precincts Fully: .*? SHARE ON '"/> (.*?) Total Votes ([\\d,]+)`, 'g'))) {
    const cand = [];
    for (const c of m[3].matchAll(/(.+?) (Republican|Democratic-NPL|Libertarian|independent nomination|Nonpartisan|Green|Constitution|American Delta|No Party|Independent) ([\d,]+) [\d.]+% ?/g))
      cand.push({ name: sp(c[1]), party: c[2], votes: num(c[3]), writein: /^write-in write-in$/i.test(sp(c[1])) });
    out.push({ name: sp(m[1].replace(/^.*(?=\bState (?:Senator|Representative)\b)/, '')),  // a navigation list before the first contest can precede its name
      mag: +m[2], cand, total: num(m[4]), raw: m[3] });
  }
  return out;
}

const b = builder(st), checks = [], sources = {};
for (const [y0, eid] of Object.entries(EID)) {
  const y = +y0, q = eid ? `&eid=${eid}` : '';
  const files = [[`${R}text=Race&type=LG&map=DIST${q}`, `${y}-leg.html`, `${y} General Election Results - Legislative (Official)`], [`${R}text=All&type=SW&map=CTY${q}`, `${y}-sw.html`, `${y} General Election Results - Statewide (Official)`]];
  sources[y] = files.map(([url, , label]) => ({ url, label }));
  let n = 0;
  for (const [url, name, label] of files) {
    const html = fs.readFileSync(get(st, url, name), 'utf8');
    if (!new RegExp(`Official[\\s\\S]{0,400}${y} General Election Results`).test(html.replace(/<[^>]+>/g, ' '))) throw new Error(`${name}: not the official ${y} general election page`);
    for (const c of page(get(st, url, name))) {
      const k = classify(c.name); if (!k) continue;
      const sum = c.cand.reduce((a, x) => a + x.votes, 0);
      checks.push({ what: `${y} ${c.name}: sum of candidates (write-ins included) vs stated Total Votes`, ours: sum, official: c.total });
      for (const x of c.cand) b.add({ y, ...k, mag: c.mag, name: x.writein ? 'Write-in' : govName(k, x.name), party: x.party, votes: x.votes, writein: x.writein, src: { url, label } });
      n++;
    }
  }
  console.error(`  ${y}: ${n} contests`);
}

// 2026: results API
{
  const y = 2026, E = 'cId=north-dakota&electionID=348';
  const files = { LEG: [`${API}Contest/GetContestResults?${E}&contestType=LEG`, '2026-leg.json'], SW: [`${API}Contest/GetContestResults?${E}&contestType=SW`, '2026-sw.json'] };
  const listUrl = `${API}Contest/GetContestSearchList?cid=north-dakota&electionID=348`, infoUrl = `${API}Election/GetElectionInfo?${E}`;
  const list = JSON.parse(fs.readFileSync(get(st, listUrl, '2026-contests.json'), 'utf8')).response.contests;
  const info = JSON.parse(fs.readFileSync(get(st, infoUrl, '2026-election.json'), 'utf8'));
  if (!info.isOfficial) throw new Error('2026 results not marked official');
  const parties = info.response.parties;
  sources[y] = [{ url: files.LEG[0], label: '2026 General Election Official Results - Legislative (results API)' }, { url: files.SW[0], label: '2026 General Election Official Results - Statewide (results API)' }, { url: listUrl, label: '2026 General Election - contest and candidate names (results API)' }];
  let n = 0;
  for (const [t, [url, name]] of Object.entries(files)) {
    const j = JSON.parse(fs.readFileSync(get(st, url, name), 'utf8'));
    if (!j.isOfficial) throw new Error(`2026 ${t} not marked official`);
    for (const c of Object.values(j.response.contests)) {
      const meta = list[c.contestID]; if (!meta) throw new Error('2026 contest ' + c.contestID + ' has no name');
      const k = classify(meta.contestName); if (!k) continue;
      const src = { url, label: sources[y][t === 'LEG' ? 0 : 1].label };
      const sum = c.choices.reduce((a, x) => a + x.totalVotes, 0) + (c.writeInChoices || []).reduce((a, x) => a + x.totalVotes, 0);
      checks.push({ what: `${y} ${meta.contestName}: sum of candidates vs stated total votes`, ours: sum, official: c.totalVotes });
      for (const ch of c.choices) {
        const cm = meta.choices[ch.choiceID]; if (!cm) throw new Error(`2026 ${meta.contestName}: choice ${ch.choiceID} has no name`);
        const locs = Object.values(c.locations || {});
        if (locs.length) checks.push({ what: `${y} ${meta.contestName} ${sp(cm.name)}: sum of counties vs stated total`, ours: locs.reduce((a, l) => a + ((l.choices.find(x => x.choiceID === ch.choiceID) || {}).totalVotes || 0), 0), official: ch.totalVotes });
        const party = (parties[ch.partyID] || {}).partyName || ch.partyID;
        const wi = !!cm.isWriteIn || /^write-?ins?$/i.test(sp(cm.name));   // the API lists the write-in total as a choice named "Write-in"
        b.add({ y, ...k, mag: meta.voteFor || 1, name: wi ? 'Write-in' : govName(k, sp(cm.name)), party, votes: ch.totalVotes, writein: wi, src });
      }
      if ((c.writeInChoices || []).length) throw new Error(`2026 ${meta.contestName}: separate write-in choices not handled`);
      n++;
    }
  }
  console.error(`  ${y}: ${n} contests`);
}

write(st, { authority: 'North Dakota Secretary of State (State Canvassing Board)', sources, contests: b.contests(), checks });
