'use strict';
// Where a state bill stands, from Open States' action classifications, and its address slug.
// No data is loaded here, so the SQLite build (tools/state/sqlite.js) uses it too.
const { chamberName } = require('./chambers');

const slugOf = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function status(st, b) {
  const cls = new Set(), passed = new Set(); let last = null;
  for (const a of b.a) { for (const c of a[3]) { cls.add(c); if (c === 'passage') passed.add(a[2]); } if (a[3].length) last = a[3]; }
  const res = b.k.some(k => /resolution/.test(k));
  if (cls.has('became-law') || cls.has('executive-signature') || cls.has('veto-override-passage')) return { k: 'law', label: res ? 'Adopted' : 'Signed into law', step: 5 };
  if (cls.has('executive-veto')) return { k: 'vetoed', label: 'Vetoed', step: 4 };
  if (cls.has('executive-receipt')) return { k: 'governor', label: st === 'DC' ? 'Sent to the Mayor' : 'Sent to the Governor', step: 4 };
  const one = b.ch === 'j' || st === 'NE' || st === 'DC';
  if ((passed.has('u') && passed.has('l')) || passed.has('j') || (one && passed.size)) return { k: 'passed', label: res ? 'Adopted' : 'Passed', step: 3 };
  if (passed.size) return { k: 'passed-one', label: `Passed the ${chamberName(st, [...passed][0] === 'u' ? 'upper' : 'lower')}`, step: 2 };
  if (last && last.includes('failure')) return { k: 'failed', label: 'Failed', step: 1 };
  if (cls.has('referral-committee')) return { k: 'committee', label: 'In committee', step: 1 };
  return { k: 'introduced', label: 'Introduced', step: 0 };
}
module.exports = { status, slugOf };
