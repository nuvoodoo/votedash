'use strict';
// Merge every per-state file in ./data (written by ./states/{XX}.js from the state's own campaign finance disclosures)
// into server/congress/data/state-finance/{XX}.json (every filer, every cycle, every contributor) and
// state-finance.json (per state: agency, sources, notes; per officeholder: which filer records are theirs).
// Every filer ships; a check whose figures differ is shown on that filer as a discrepancy in the agency's own figures.
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'data');
const OUTDIR = process.env.CONGRESS_OUT || path.join(__dirname, '../../../server/congress/data');
const STATE_JSON = [process.env.CONGRESS_OUT, path.join(__dirname, '../../../server/congress/data')].filter(Boolean).map(d => path.join(d, 'state.json')).find(f => fs.existsSync(f));
const ids = new Set(JSON.parse(fs.readFileSync(STATE_JSON, 'utf8')).people.map(p => p.id));
const DIR = path.join(OUTDIR, 'state-finance');
fs.mkdirSync(DIR, { recursive: true });

const people = {}, states = {}, log = [];
for (const f of fs.existsSync(DATA) ? fs.readdirSync(DATA).filter(f => /^[A-Z]{2}\.json$/.test(f)) : []) {
  const s = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
  const filers = s.filers.map(x => ({ id: x.id && ids.has(x.id) ? x.id : null, name: x.name, office: x.office || null, district: x.district || null, party: x.party || null,
    committee: x.committee || null, cycle: x.cycle || s.cycle || null, from: x.from || null, to: x.to || null, raised: x.raised ?? null, spent: x.spent ?? null, cash: x.cash ?? null,
    top: x.top || null, kinds: x.kinds || null, contributors: x.contributors || null, payees: x.payees || null, issues: x.issues || null, src: x.src || null }));
  filers.sort((a, b) => (b.to || '').localeCompare(a.to || '') || (b.raised || 0) - (a.raised || 0));
  filers.forEach((x, i) => { if (x.id) (people[x.id] ||= { st: s.state, f: [] }).f.push(i); });
  fs.writeFileSync(path.join(DIR, s.state + '.json.part'), JSON.stringify(filers)); fs.renameSync(path.join(DIR, s.state + '.json.part'), path.join(DIR, s.state + '.json'));
  states[s.state] = { authority: s.authority, cycle: s.cycle || null, sources: s.sources || [], notes: s.notes || [], n: filers.length };
  log.push(`${s.state}: ${filers.length} filer records, ${filers.filter(x => x.id).length} linked to officeholders, ${filers.filter(x => x.issues).length} with discrepancies`);
}
fs.writeFileSync(path.join(OUTDIR, 'state-finance.json.part'), JSON.stringify({ built: new Date().toISOString(), states, people }));
fs.renameSync(path.join(OUTDIR, 'state-finance.json.part'), path.join(OUTDIR, 'state-finance.json'));
console.log(log.join('\n'));
console.log(Object.keys(people).length, 'officeholders linked;', Object.values(states).reduce((a, s) => a + s.n, 0), 'filer records in', Object.keys(states).length, 'states');
