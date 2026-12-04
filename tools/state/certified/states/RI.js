'use strict';
// Rhode Island: Board of Elections / Secretary of State general election results.
// Contests are summed from the official precinct-level long-format data file (rigen{y}l, fixed width, one row per
// candidate per precinct) and every candidate total is checked against the totals the state's own results feed
// states for the same contest ({y}_ga_senator.json, {y}_ga_representative.json, {y}_statewide.json).
const fs = require('fs');
const path = require('path');
const { get, unzip, num, builder, write } = require('../lib');
const ST = 'RI';
const b = builder(ST), checks = [], sources = {};

const YEARS = [2016, 2018, 2020, 2022, 2024];
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|General Treasurer)$/i;
function contest(t) {
  t = t.replace(/\s+/g, ' ').trim();
  let m = t.match(/^Senator in General Assembly District (\d+)$/i); if (m) return { o: 'u', office: 'SENATOR IN GENERAL ASSEMBLY', d: m[1] };
  m = t.match(/^Representative in General Assembly District (\d+)$/i); if (m) return { o: 'l', office: 'REPRESENTATIVE IN GENERAL ASSEMBLY', d: m[1] };
  if (EXEC.test(t)) return { o: 'x', office: t.toUpperCase(), d: null };
  return null;
}
const dec = s => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
// 2022+ files print the party code before the name ("DEM Jacob Bissaillon")
const bare = (name, party) => dec(name).replace(new RegExp(`^${party.replace(/[^A-Za-z]/g, '')}\\s+`, 'i'), '').replace(/\s+/g, ' ').trim();
const isWI = n => /^write-?in$/i.test(n.trim());

for (const y of YEARS) {
  const base = `https://www.ri.gov/election/results/${y}/general_election/`;
  const zurl = `${base}data/rigen${y}l.zip`;
  const jurl = n => `https://rigov.s3.amazonaws.com/election/results/${y}/general_election/${y}_${n}.json`;
  const label = `Rhode Island Board of Elections, ${y} General Election, official results by precinct (rigen${y}l)`;
  sources[y] = [{ label, url: zurl }, ...['ga_senator', 'ga_representative', 'statewide'].map(n => ({ label: `Rhode Island ${y} General Election results, ${n.replace('ga_', 'General Assembly ')} totals`, url: jurl(n) }))];
  const src = { url: zurl, label };

  // the zip's top-level rigen{y}l.asc/.txt is the post-election results file; the copies in subfolders
  // (…_setup, …_results) are pre-election layout samples dated weeks before the election
  const files = unzip(get(ST, zurl)).filter(f => new RegExp(`^rigen${y}l\\.(asc|txt)$`, 'i').test(path.basename(f)));
  if (files.length !== 1) throw new Error(`${y}: expected one top-level results file, found ${files.length}`);
  const L = fs.readFileSync(files[0], 'latin1').split(/\r?\n/).filter(l => l.length >= 262);

  // sum per contest/candidate
  const sum = new Map();
  for (const l of L) {
    const c = contest(l.slice(111, 167)); if (!c) continue;
    const party = l.slice(101, 104).trim(), name = bare(l.slice(167, 205), party), v = num(l.slice(11, 17));
    const key = `${c.o}|${c.d}|${c.office}`;
    let x = sum.get(key); if (!x) sum.set(key, x = { c, title: l.slice(111, 167).replace(/\s+/g, ' ').trim(), mag: num(l.slice(260, 262)) || 1, cand: new Map() });
    const e = x.cand.get(name) || { name, party, wi: isWI(name), v: 0 }; e.v += v; x.cand.set(name, e);
  }

  // official totals
  const stated = new Map();
  for (const n of ['ga_senator', 'ga_representative', 'statewide']) {
    for (const k of JSON.parse(fs.readFileSync(get(ST, jurl(n)), 'utf8')).contests) {
      const c = contest(dec(k.name)); if (!c) continue;
      stated.set(`${c.o}|${c.d}|${c.office}`, new Map(k.candidates.map(p => [bare(p.name, p.party_code), num(p.votes)])));
    }
  }
  if (stated.size !== sum.size) throw new Error(`${y}: ${sum.size} contests in the precinct file, ${stated.size} in the totals`);

  for (const [key, x] of sum) {
    const off = stated.get(key); if (!off) throw new Error(`${y}: no stated totals for ${x.title}`);
    for (const e of x.cand.values()) {
      b.add({ y, ...x.c, mag: x.mag, name: e.name, party: e.wi ? '' : e.party, votes: e.v, writein: e.wi, src });
      checks.push({ what: `${y} ${x.title} ${e.name}`, ours: e.v, official: off.has(e.name) ? off.get(e.name) : null });
    }
    for (const n of off.keys()) if (!x.cand.has(n)) checks.push({ what: `${y} ${x.title} ${n} (not in precinct file)`, ours: null, official: off.get(n) });
  }
}

// 2026: no precinct data file is posted yet; the Board of Elections' official results site (isOfficialResults: true)
// gives each contest's statewide totals and, per contest, the results of every city/town in it. Town rows are summed
// and checked against the contest totals the same site states.
{
  const y = 2026;
  const API = 'https://electionresults.ri.gov/results/public/api/elections/rhodeisland/2026StatewideGeneralElection';
  const label = 'Rhode Island Board of Elections, 2026 Statewide General Election, official results (electionresults.ri.gov)';
  const el = JSON.parse(fs.readFileSync(get(ST, API, '2026_election.json'), 'utf8'));
  if (el.isOfficialResults !== true) throw new Error('2026 results not marked official');
  sources[y] = [{ label, url: `${API}/ballot-items` }];
  const items = JSON.parse(fs.readFileSync(get(ST, `${API}/ballot-items`, '2026_ballot-items.json'), 'utf8')).data;
  const txt = a => (a && a[0] ? a[0].text : '').trim();
  const optName = o => txt(o.name).replace(/\s*\([A-Za-z]{1,4}\)$/, '').replace(/\s+/g, ' ').trim();
  for (const it of items) {
    const title = txt(it.name), c = contest(title); if (!c) continue;
    const url = `${API}/ballot-items/${it.id}`;
    const d = JSON.parse(fs.readFileSync(get(ST, url, `2026_item_${it.id}.json`), 'utf8'));
    const mag = Number((txt(d.voteFor).match(/\d+/) || [1])[0]);
    const src = { url, label };
    for (const o of d.summaryResults.ballotOptions) {
      const wi = !!o.isWriteIn, name = wi ? 'Write-in' : optName(o);
      const sum = d.breakdownResults.reduce((a, br) => {
        const m = br.ballotOptions.filter(x => x.id === o.id); if (m.length !== 1) throw new Error(`2026 ${title}: ${name} missing in ${txt(br.locality.name)}`);
        return a + m[0].voteCount;
      }, 0);
      b.add({ y, ...c, mag, name, party: wi ? '' : (o.party && o.party.abbreviation) || '', votes: sum, writein: wi, src });
      checks.push({ what: `${y} ${title} ${name} (sum of ${d.breakdownResults.length} cities/towns)`, ours: sum, official: o.voteCount });
    }
    const tot = d.summaryResults.ballotOptions.reduce((a, o) => a + o.voteCount, 0);
    checks.push({ what: `${y} ${title} contest total`, ours: tot, official: d.voteTotal });
  }
}

write(ST, { authority: 'Rhode Island Board of Elections', sources, contests: b.contests(), checks });
