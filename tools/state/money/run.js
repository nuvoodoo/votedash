'use strict';
// Merge the verified filers of every per-state file in ./data (written by ./states/{XX}.js from the state's own campaign
// finance disclosures) into server/congress/data/state-finance.json, keyed by officeholder id. Filers whose checks did
// not all match were already dropped by lib.write(); a filer whose officeholder is no longer in state.json is left out.
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'data');
const OUTDIR = process.env.CONGRESS_OUT || path.join(__dirname, '../../../server/congress/data');
const STATE_JSON = [process.env.CONGRESS_OUT, path.join(__dirname, '../../../server/congress/data')].filter(Boolean).map(d => path.join(d, 'state.json')).find(f => fs.existsSync(f));
const ids = new Set(JSON.parse(fs.readFileSync(STATE_JSON, 'utf8')).people.map(p => p.id));

const people = {}, states = {}, log = [];
for (const f of fs.existsSync(DATA) ? fs.readdirSync(DATA).filter(f => /^[A-Z]{2}\.json$/.test(f)) : []) {
  const s = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
  let n = 0;
  for (const x of s.filers) {
    if (!ids.has(x.id)) continue;
    people[x.id] = { raised: x.raised ?? null, spent: x.spent ?? null, cash: x.cash ?? null, from: x.from, to: x.to, committee: x.committee || null, top: (x.top || []).slice(0, 10), kinds: x.kinds || undefined, src: x.src || null };
    n++;
  }
  if (n) states[s.state] = { authority: s.authority, cycle: s.cycle, sources: s.sources };
  log.push(`${s.state}: ${n} officeholders (${s.dropped.length} filers dropped)`);
}
fs.writeFileSync(path.join(OUTDIR, 'state-finance.json.part'), JSON.stringify({ built: new Date().toISOString(), states, people }));
fs.renameSync(path.join(OUTDIR, 'state-finance.json.part'), path.join(OUTDIR, 'state-finance.json'));
console.log(log.join('\n'));
console.log(Object.keys(people).length, 'officeholders with campaign money in', Object.keys(states).length, 'states');
