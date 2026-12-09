'use strict';
// State bills and roll calls for the current term, read row by row from state-bills.db (built from the monthly
// state-bills/{st}.json files by tools/state/sqlite.js). Nothing per state is kept in memory.
const fs = require('fs');
const path = require('path');
const Q = require('./statedb');
const { slugOf } = require('./billstatus');

// on the server the monthly files live beside the nightly data (<home>/state-bills), outside the nightly swap
const DIR = process.env.STATE_BILLS_DIR || (process.env.CONGRESS_HOME ? path.join(process.env.CONGRESS_HOME, 'state-bills') : path.join(__dirname, 'data', 'state-bills'));
const FILE = path.join(DIR, 'state-bills.db');
const all = (sql, ...a) => Q.all(FILE, sql, ...a), get = (sql, ...a) => Q.get(FILE, sql, ...a);

// bill and roll-call counts per state, from the importer's index files
let idx = { key: null, states: {} };
function counts(st) {
  let files = []; try { files = fs.readdirSync(DIR).filter(f => /^index.*\.json$/.test(f)); } catch {}
  const key = files.map(f => { try { return f + fs.statSync(path.join(DIR, f)).mtimeMs; } catch { return f; } }).join('|');
  if (key !== idx.key) { const states = {}; for (const f of files) { try { Object.assign(states, JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).states); } catch {} } idx = { key, states }; }
  return idx.states[st] || { bills: 0, votes: 0 };
}
// a state has bills when the importer counted some and they are in the database
const has = st => counts(st).bills > 0 && !!meta(st);
// { ym, nb, nv, bicam, haslaw } for the state
const meta = st => get('SELECT ym, nb, nv, bicam, haslaw FROM meta WHERE st = ?', st) || null;

const sessionsOf = st => all('SELECT s, used, j FROM sessions WHERE st = ? ORDER BY s', st).map(r => Object.assign(JSON.parse(r.j), { idx: r.s, used: !!r.used }));
// sessions that have bills
const sessions = st => sessionsOf(st).filter(s => s.used);
const billOf = (st, r, ss = sessionsOf(st)) => { const b = JSON.parse(r.j); b.i = r.i; b.slug = slugOf(b.n); b.sess = ss[b.s]; return b; };
const bill = (st, sid, slug) => { const r = get('SELECT i, j FROM bills WHERE st = ? AND sid = ? AND slug = ? ORDER BY i DESC LIMIT 1', st, sid, slug); return r ? billOf(st, r) : null; };
// bills by position, in the order given
function billsAt(st, is) {
  if (!is.length) return [];
  const ss = sessionsOf(st), m = new Map(all(`SELECT i, j FROM bills WHERE st = ? AND i IN (SELECT value FROM json_each(?))`, st, JSON.stringify(is)).map(r => [r.i, billOf(st, r, ss)]));
  return is.map(i => m.get(i)).filter(Boolean);
}
// bill number and title by position, for naming roll calls
function titles(st, is) {
  const want = [...new Set(is.filter(i => i != null))]; if (!want.length) return new Map();
  return new Map(all(`SELECT i, json_extract(j, '$.n') n, json_extract(j, '$.t') t FROM bills WHERE st = ? AND i IN (SELECT value FROM json_each(?))`, st, JSON.stringify(want)).map(r => [r.i, { n: r.n, t: r.t }]));
}

// a filtered list of bills: { total, bills } for one page, in file order (latest action first)
// f: { sid, ch, status: 'law'|'passed'|'vetoed', at, only: [bill positions], text, exact, offset, limit }
function list(st, f) {
  const w = ['st = ?'], a = [st];
  if (f.only) { w.push('i IN (SELECT value FROM json_each(?))'); a.push(JSON.stringify(f.only)); }
  if (f.sid) { w.push('sid = ?'); a.push(f.sid); }
  if (f.status === 'law') w.push(`sk = 'law'`);
  else if (f.status === 'passed') w.push(`step >= 3 AND sk <> 'vetoed'`);
  else if (f.status === 'vetoed') w.push(`sk = 'vetoed'`);
  if (f.at) { w.push('sk = ? AND res = 0'); a.push(f.at); }
  if (f.ch) { w.push('ch = ?'); a.push(f.ch); }
  if (f.text && f.text.length) { w.push(Q.terms('srch', f.text)); a.push(...f.text); }
  const where = w.join(' AND ');
  const total = get(`SELECT COUNT(*) n FROM bills WHERE ${where}`, ...a).n;
  // an exact bill number comes first
  const ex = f.exact != null;
  const rows = all(`SELECT i, j FROM bills WHERE ${where} ${ex ? 'ORDER BY (nk = ?) DESC, i' : 'ORDER BY i'} LIMIT ? OFFSET ?`, ...a, ...(ex ? [f.exact] : []), f.limit, f.offset);
  const ss = sessionsOf(st);
  return { total, bills: rows.map(r => billOf(st, r, ss)) };
}
// counts of this term's bills (resolutions left out) by status, optionally in one session or chamber: [{ sk, step, n }]
const statusCounts = (st, sid, ch) => all(`SELECT sk, step, COUNT(*) n FROM bills WHERE st = ? AND res = 0${sid ? ' AND sid = ?' : ''}${ch ? ' AND ch = ?' : ''} GROUP BY sk, step`, st, ...(sid ? [sid] : []), ...(ch ? [ch] : []));
// the latest laws (resolutions left out), latest action first
const laws = (st, n) => { const ss = sessionsOf(st); return all(`SELECT i, j FROM bills WHERE st = ? AND sk = 'law' AND res = 0 ORDER BY la DESC, i LIMIT ?`, st, n).map(r => billOf(st, r, ss)); };

const voteOf = r => Object.assign(JSON.parse(r.j), { i: r.i });
const vote = (st, id) => { const r = get('SELECT i, j FROM votes WHERE st = ? AND id = ? ORDER BY i DESC LIMIT 1', st, id); return r ? voteOf(r) : null; };
function votesAt(st, is) {
  if (!is.length) return [];
  const m = new Map(all(`SELECT i, j FROM votes WHERE st = ? AND i IN (SELECT value FROM json_each(?))`, st, JSON.stringify(is)).map(r => [r.i, voteOf(r)]));
  return is.map(i => m.get(i)).filter(Boolean);
}
// roll calls in file order (newest first): { total, votes } for one page; f: { only: [vote positions], ch, failed, offset, limit }
function votes(st, f) {
  const w = ['st = ?'], a = [st];
  if (f.only) { w.push('i IN (SELECT value FROM json_each(?))'); a.push(JSON.stringify(f.only)); }
  if (f.ch) { w.push('ch = ?'); a.push(f.ch); }
  if (f.failed) w.push('pass = 0');
  const where = w.join(' AND ');
  return { total: get(`SELECT COUNT(*) n FROM votes WHERE ${where}`, ...a).n, votes: all(`SELECT i, j FROM votes WHERE ${where} ORDER BY i LIMIT ? OFFSET ?`, ...a, f.limit, f.offset).map(voteOf) };
}
// chambers that held roll calls
const voteChambers = st => all('SELECT DISTINCT ch FROM votes WHERE st = ? AND ch IS NOT NULL', st).map(r => r.ch);
// how one person voted: [[vote position, option]] newest first, the vote rows not loaded
const votesOf = (st, id) => { const r = get('SELECT j FROM pvotes WHERE st = ? AND k = ?', st, id); return r ? JSON.parse(r.j) : []; };
// the bills a person sponsored or cosponsored: [[bill position, 1 when a primary sponsor]] in file order
const sponsoredBy = (st, id) => { const r = get('SELECT j FROM pbills WHERE st = ? AND pid = ?', st, id); return r ? JSON.parse(r.j) : []; };
// the voters on the state's roll calls: Open States person ids, or '=Name' for one not matched
const people = st => all('SELECT k FROM people WHERE st = ? ORDER BY idx', st).map(r => r.k);

module.exports = { has, counts, meta, sessions, bill, billsAt, titles, list, statusCounts, laws, vote, votesAt, votes, voteChambers, votesOf, sponsoredBy, people, slugOf };
