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
// checks: [{ who, what, ours, official }]. EVERY filer ships. A check whose figures differ is attached to that filer as a
// published discrepancy in the agency's own figures (both numbers shown); checks never remove data.
// A filer record may also carry cycle (one record per filer per cycle) and contributors: every contributor in the period,
// summed per contributor: [name, amount, count, city/state as filed, employer/occupation as filed].
function write(st, { authority, cycle, sources, filers, checks, notes = [] }) {
  const bad = checks.filter(c => c.ours !== c.official);
  // a check carrying rec belongs to the one filer record with that rec; otherwise it is matched by id (else name), cycle and committee
  for (const f of filers) { const k = f.id || f.name; const mine = bad.filter(c => c.rec != null ? c.rec === f.rec : c.who === k && (c.cycle == null || c.cycle === f.cycle) && (c.committee == null || c.committee === f.committee)); if (mine.length) f.issues = mine.map(c => ({ what: c.what, ours: c.ours, official: c.official })); }
  for (const f of filers) delete f.rec;
  const out = { state: st, authority, cycle, built: new Date().toISOString().slice(0, 10), sources, checks: { n: checks.length, failed: bad }, notes, filers, dropped: [] };
  fs.mkdirSync(DATA, { recursive: true });
  // gzipped: a big state's full contributor lists run past 100 MB as plain JSON
  fs.writeFileSync(path.join(DATA, st + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
  fs.rmSync(path.join(DATA, st + '.json'), { force: true });
  console.log(st, filers.length, 'filers;', checks.length, 'checks,', bad.length, 'failed', bad.slice(0, 5).map(b => `${b.who} ${b.what}: ours ${b.ours} vs official ${b.official}`).join('; '));
  return out;
}

module.exports = { ...C, RAW, get, local, write };
