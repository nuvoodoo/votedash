'use strict';
// Hawaii: State of Hawaii Office of Elections certified text files. Contests are summed from the Statewide Precinct Detail
// (media.txt); every candidate total and contest total is checked against the Statewide Summary (summary.txt).
const fs = require('fs');
const { get, csv, num, builder, write } = require('../lib');
const ST = 'HI';
const BASE = {
  2016: 'https://files.hawaii.gov/elections/files/results/2016/general/',
  2018: 'https://files.hawaii.gov/elections/files/results/2018/general/',
  2020: 'https://files.hawaii.gov/elections/files/results/2020/general/',
  2022: 'https://files.hawaii.gov/elections/files/results/2022/general/',
  2024: 'https://files.hawaii.gov/elections/files/results/2024/General/',
  2026: 'https://elections.hawaii.gov/wp-content/results/2026%20General/',
};
const PARTY = { D: 'DEMOCRAT', R: 'REPUBLICAN', L: 'LIBERTARIAN', G: 'GREEN', N: 'NONPARTISAN' };

// The files change format by year: UTF-16 (2022), a "Format#1" preamble and #-prefixed header (2022+), tab-delimited with a
// spurious Column1..N row (2026). Rows are returned as objects keyed by the header names.
function rows(f) {
  const b = fs.readFileSync(f);
  const s = (b[1] === 0 || (b[0] === 0xff && b[1] === 0xfe) ? b.toString('utf16le') : b.toString('utf8')).replace(/^﻿/, '');
  const sep = s.split('\n').slice(0, 4).join('').includes('\t') ? '\t' : ',';
  const all = csv(s, sep);
  const hi = all.findIndex(r => /Contest[ _]?title/i.test(r.join('|')));
  const h = all[hi].map(x => x.replace(/^#/, '').replace(/"/g, '').trim());
  return all.slice(hi + 1).filter(r => r.length > 5 && !/^#/.test(r[0])).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

// contest title -> { o, office, d, sp } or null for contests we do not keep
function contest(t) {
  t = t.trim();
  let m = t.match(/^State (Senator|Representative), Dist (\d+)\s*(\(?Vacancy\)?)?$/i);
  if (m) return { o: /Senator/i.test(m[1]) ? 'u' : 'l', office: /Senator/i.test(m[1]) ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: m[2], sp: !!m[3] };
  if (/^Governor and Lieutenant Governor$/i.test(t)) return { o: 'x', joint: true };
  return null;
}
// "(D) GREEN, Josh\nFor GOVERNOR\nKAWAKAMI, Derek S.K.\nFor LIEUTENANT GOVERNOR" or "(D) IGE / GREEN" or "(D) SCHATZ, Brian"
function cand(s) {
  s = String(s).replace(/\r/g, '');
  const m = s.match(/^\s*\(([A-Z]+)\)\s*([\s\S]*)$/);
  const party = m ? (PARTY[m[1]] || m[1]) : '';
  const body = (m ? m[2] : s).trim();
  let gov = body, lg = null;
  if (/For GOVERNOR/i.test(body)) { const p = body.split(/\n\s*For (?:LIEUTENANT )?GOVERNOR\s*/i).map(x => x.trim()).filter(Boolean); gov = p[0]; lg = p[1]; }
  else if (body.includes(' / ')) [gov, lg] = body.split(' / ').map(x => x.trim());
  return { party, name: gov.replace(/\s+/g, ' '), lg: lg && lg.replace(/\s+/g, ' ') };
}

const b = builder(ST), checks = [], sources = {};
for (const [y, base] of Object.entries(BASE)) {
  const Y = +y;
  const media = base + 'media.txt', summary = base + 'summary.txt';
  const src = { url: media, label: `Hawaii Office of Elections, ${y} General Election certified Statewide Precinct Detail` };
  sources[y] = [{ label: src.label, url: media }, { label: `Hawaii Office of Elections, ${y} General Election certified Statewide Summary`, url: summary }];
  const ours = new Map(); // `${title}|${candidate}` -> summed precinct votes
  for (const r of rows(get(ST, media, `${y}_media.txt`))) {
    const c = contest(r.Contest_title); if (!c) continue;
    const v = ['Absentee_votes', 'Early_votes', 'Election_Votes', 'Mail votes', 'In-Person votes'].filter(k => k in r).reduce((a, k) => a + num(r[k] || 0), 0);
    const k = r.Contest_title.trim() + '|' + r.Candidate_name; ours.set(k, (ours.get(k) || 0) + v);
    const p = cand(r.Candidate_name);
    if (c.joint) {
      b.add({ y: Y, o: 'x', office: 'GOVERNOR', d: null, name: p.name, party: p.party, votes: v, src });
      if (p.lg) b.add({ y: Y, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: p.lg, party: p.party, votes: v, src });
    } else b.add({ y: Y, o: c.o, office: c.office, d: c.d, sp: c.sp, name: p.name, party: p.party, votes: v, src });
  }
  // the Statewide Summary states each candidate's total and (by summing its rows) each contest's total
  const ctot = new Map(), otot = new Map();
  for (const r of rows(get(ST, summary, `${y}_summary.txt`))) {
    const t = r['Contest Title'].trim(); if (!contest(t)) continue;
    const k = t + '|' + r['Candidate Name'];
    checks.push({ what: `${y} ${t}: ${cand(r['Candidate Name']).name}`, ours: ours.get(k) || 0, official: num(r['Total Votes']) });
    ctot.set(t, (ctot.get(t) || 0) + num(r['Total Votes']));
    otot.set(t, (otot.get(t) || 0) + (ours.get(k) || 0));
    ours.delete(k);
  }
  for (const [t, v] of ctot) checks.push({ what: `${y} ${t}: contest total`, ours: otot.get(t), official: v });
  for (const [k, v] of ours) checks.push({ what: `${y} ${k}: in precinct detail but not in summary`, ours: v, official: 0 });
}

write(ST, { authority: 'State of Hawaii Office of Elections', sources, contests: b.contests(), checks });
