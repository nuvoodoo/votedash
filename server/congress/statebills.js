'use strict';
// State bills and roll calls for the current term (state-bills/{st}.json, built monthly by tools/state/bills.js).
// A state's file is loaded on first use and a few are kept in memory; a newer file on disk is picked up.
const fs = require('fs');
const path = require('path');
const ST = require('./state');

const KEEP = 3;
const cache = new Map();
// on the server the monthly files live beside the nightly data (<home>/state-bills), outside the nightly swap
const DIR = process.env.STATE_BILLS_DIR || (process.env.CONGRESS_HOME ? path.join(process.env.CONGRESS_HOME, 'state-bills') : path.join(__dirname, 'data', 'state-bills'));
const fileFor = st => path.join(DIR, st.toLowerCase() + '.json');
const slugOf = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function load(st) {
  const f = fileFor(st);
  let mtime; try { mtime = fs.statSync(f).mtimeMs; } catch { return null; }
  const hit = cache.get(st);
  if (hit && hit.mtime === mtime) { cache.delete(st); cache.set(st, hit); return hit; }
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const g = { st, mtime, ym: j.ym, sessions: j.sessions, people: j.people, bills: j.bills, votes: j.votes, byKey: new Map(), voteById: new Map() };
  j.bills.forEach((b, i) => { b.i = i; b.slug = slugOf(b.n); b.sess = j.sessions[b.s]; g.byKey.set(b.sess.id + '/' + b.slug, b); b.status = status(st, b); });
  j.votes.forEach((v, i) => { v.i = i; g.voteById.set(v.id, v); });
  // voters as our officeholders where Open States matched them
  g.who = g.people.map(k => k[0] === '=' ? { name: k.slice(1) } : ST.S.byId.get(k) || null);
  cache.set(st, g);
  while (cache.size > KEEP) cache.delete(cache.keys().next().value);
  return g;
}
// bill and roll-call counts per state, from the importer's index files (no state file is loaded)
let idx = { key: null, states: {} };
function counts(st) {
  let files = []; try { files = fs.readdirSync(DIR).filter(f => /^index.*\.json$/.test(f)); } catch {}
  const key = files.map(f => { try { return f + fs.statSync(path.join(DIR, f)).mtimeMs; } catch { return f; } }).join('|');
  if (key !== idx.key) { const states = {}; for (const f of files) { try { Object.assign(states, JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).states); } catch {} } idx = { key, states }; }
  return idx.states[st] || { bills: 0, votes: 0 };
}
const has = st => counts(st).bills > 0;

// where a bill stands, from Open States' action classifications
function status(st, b) {
  const cls = new Set(), passed = new Set(); let last = null;
  for (const a of b.a) { for (const c of a[3]) { cls.add(c); if (c === 'passage') passed.add(a[2]); } if (a[3].length) last = a[3]; }
  const res = b.k.some(k => /resolution/.test(k));
  if (cls.has('became-law') || cls.has('executive-signature') || cls.has('veto-override-passage')) return { k: 'law', label: res ? 'Adopted' : 'Signed into law', step: 5 };
  if (cls.has('executive-veto')) return { k: 'vetoed', label: 'Vetoed', step: 4 };
  if (cls.has('executive-receipt')) return { k: 'governor', label: st === 'DC' ? 'Sent to the Mayor' : 'Sent to the Governor', step: 4 };
  const one = b.ch === 'j' || st === 'NE' || st === 'DC';
  if ((passed.has('u') && passed.has('l')) || passed.has('j') || (one && passed.size)) return { k: 'passed', label: res ? 'Adopted' : 'Passed', step: 3 };
  if (passed.size) return { k: 'passed-one', label: `Passed the ${ST.chamberName(st, [...passed][0] === 'u' ? 'upper' : 'lower')}`, step: 2 };
  if (last && last.includes('failure')) return { k: 'failed', label: 'Failed', step: 1 };
  if (cls.has('referral-committee')) return { k: 'committee', label: 'In committee', step: 1 };
  return { k: 'introduced', label: 'Introduced', step: 0 };
}

// how one person voted on each roll call: [[vote, option]] newest first
function votesOf(g, id) {
  const at = g.people.indexOf(id); if (at < 0) return [];
  const out = [];
  for (const v of g.votes) for (const [o, l] of Object.entries(v.p)) if (l.includes(at)) { out.push([v, o]); break; }
  return out;
}
const sponsoredBy = (g, id) => g.bills.filter(b => b.sp.some(s => s[0] === id));

module.exports = { load, has, counts, votesOf, sponsoredBy, slugOf };
