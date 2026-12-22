'use strict';
// Polls of races for governor, from VoteHub (polling.votehub.com, CC BY 4.0): every published poll with its
// pollster, field dates, sample and the source document. Writes state-polls.json to CONGRESS_OUT (the
// nightly run) or to server/congress/data (local build, bundled with the app).
const fs = require('fs');
const path = require('path');

const OUT_DIR = process.env.CONGRESS_OUT || path.join(__dirname, '../../server/congress/data');
// the state names table from data.js, read as text so the nightly run does not load all the Congress data
const STATES = Function('return ' + fs.readFileSync(path.join(__dirname, '../../server/congress/data.js'), 'utf8').match(/const STATES = (\{[^}]+\})/)[1])();
const byName = Object.fromEntries(Object.entries(STATES).map(([k, v]) => [v.toLowerCase(), k]));

(async () => {
  const list = [];
  for (let total = 1; list.length < total;) { // 500 polls a page at most
    const r = await fetch('https://polling.votehub.com/polls?poll_type=governor&limit=500&offset=' + list.length, { headers: { 'User-Agent': 'VoteDash/1.0' }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('VoteHub HTTP ' + r.status);
    const j = await r.json();
    if (!Array.isArray(j.items) || !j.items.length) throw new Error('VoteHub returned ' + list.length + ' of ' + (j.total ?? 'its') + ' polls');
    list.push(...j.items); total = j.total;
  }
  const races = {};
  for (const p of list) {
    const m = /^(\d{4}) (.+)$/.exec(p.subject || ''); if (!m) continue;
    const st = byName[m[2].toLowerCase()]; if (!st) continue;
    const a = (p.answers || []).filter(x => x && x.choice && x.pct != null).map(x => [x.choice, +x.pct]).sort((x, y) => y[1] - x[1]);
    if (a.length < 2 || !p.end_date) continue;
    const race = ((races[st] ||= {})[m[1]] ||= []);
    race.push({ p: p.pollster || '', s: p.start_date || null, e: p.end_date, n: p.sample_size || null, pop: p.population || null, url: p.url || null,
      sp: (p.sponsors || []).filter(Boolean), part: p.partisan || null, int: !!p.internal, a });
  }
  for (const yrs of Object.values(races)) for (const l of Object.values(yrs)) l.sort((x, y) => y.e.localeCompare(x.e));
  const n = Object.values(races).reduce((s, y) => s + Object.values(y).reduce((t, l) => t + l.length, 0), 0);
  fs.writeFileSync(path.join(OUT_DIR, 'state-polls.json'), JSON.stringify({ built: new Date().toISOString(), source: 'VoteHub (CC BY 4.0)', races }));
  console.log('state polls', n, 'in', Object.keys(races).length, 'states');
})().catch(e => { console.error(e.message); process.exit(1); });
