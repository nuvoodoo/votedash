'use strict';
// Shared helpers for the per-state campaign finance importers in ./states/{XX}.js.
// An importer reads ONLY the state disclosure agency's own published data (bulk downloads, open-data portals, official
// filer summaries), builds each candidate committee's 2025-26 cycle totals and top contributors, checks every number it
// keeps against a figure the agency itself states, and writes ./data/{XX}.json. run.js merges the verified filers into
// server/congress/data/state-finance.json and links them to the officeholders.
const fs = require('fs');
const path = require('path');
const C = require('../certified/lib');

const RAW = process.env.MONEY_RAW || path.join(__dirname, '../../../../votedash-money-raw');
const DATA = path.join(__dirname, 'data');
// same download helper as the election importers, cached in RAW/{st}/
const get = (st, url, name) => C.get(st, url, name, RAW);
const local = (st, name) => { const f = path.join(RAW, st, name); if (!fs.existsSync(f)) throw new Error('missing raw file ' + f); return f; };

// Filer record:
// { name, office, district, party, committee, id, from, to,          // candidate as the agency names them; period covered (ISO dates)
//   raised, spent, cash,                                              // agency-stated totals for the period (null when the agency states none)
//   top: [[contributor, amount], ...],                                // largest contributors in the period, summed from itemized records
//   kinds: { individual, committee, party, self, other },             // optional: itemized receipts by the agency's own contributor type
//   src: { url, label } }
// checks: [{ who, what, ours, official }] — a filer ships only when it has at least one check and every one matches.
function write(st, { authority, cycle, sources, filers, checks }) {
  const byWho = new Map();
  for (const c of checks) { const k = c.who; const e = byWho.get(k) || { n: 0, bad: 0 }; e.n++; if (c.ours !== c.official) e.bad++; byWho.set(k, e); }
  const ok = filers.filter(f => { const e = byWho.get(f.id || f.name); return e && e.n > 0 && !e.bad; });
  const bad = checks.filter(c => c.ours !== c.official);
  const out = { state: st, authority, cycle, built: new Date().toISOString().slice(0, 10), sources, checks: { n: checks.length, failed: bad }, filers: ok, dropped: filers.filter(f => !ok.includes(f)).map(f => ({ name: f.name, office: f.office, why: (byWho.get(f.id || f.name) || {}).n ? 'check failed' : 'no check' })) };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, st + '.json'), JSON.stringify(out));
  console.log(st, ok.length, 'filers kept of', filers.length, ';', checks.length, 'checks,', bad.length, 'failed', bad.slice(0, 5).map(b => `${b.who} ${b.what}: ours ${b.ours} vs official ${b.official}`).join('; '));
  return out;
}

module.exports = { ...C, RAW, get, local, write };
