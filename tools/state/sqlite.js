'use strict';
// Turns the per-state JSON files into one SQLite file per kind, so the web server reads only the rows a page shows
// instead of loading a state's whole file into memory. One state is read at a time.
//   node tools/state/sqlite.js bills <state-bills dir>    {st}.json           -> <dir>/state-bills.db
//   node tools/state/sqlite.js finance <data dir>         state-finance/{ST}.json   -> <dir>/state-finance.db
//   node tools/state/sqlite.js elections <data dir>       state-elections/{ST}.json -> <dir>/state-elections.db
// --if-stale: do nothing when the .db is newer than every state file.
// The file is written under a temporary name and renamed into place, so a reader never sees half a file.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { chamberName, norm } = require('../../server/congress/chambers');
const { status, slugOf } = require('../../server/congress/billstatus');

const [kind, dir] = process.argv.slice(2);
if (!['bills', 'finance', 'elections'].includes(kind) || !dir) { console.error('usage: sqlite.js bills|finance|elections <dir>'); process.exit(2); }
const log = (...a) => console.log(new Date().toISOString(), `[sqlite ${kind}]`, ...a);
const SRC = kind === 'bills' ? dir : path.join(dir, kind === 'finance' ? 'state-finance' : 'state-elections');
const OUT = path.join(dir, `state-${kind}.db`), TMP = OUT + '.tmp';
const files = fs.existsSync(SRC) ? fs.readdirSync(SRC).filter(f => kind === 'bills' ? /^[a-z]{2}\.json$/.test(f) : /^[A-Z]{2}\.json$/.test(f)).sort() : [];
if (!files.length) { log('no state files in', SRC); process.exit(1); }
if (process.argv.includes('--if-stale') && fs.existsSync(OUT)) {
  const built = fs.statSync(OUT).mtimeMs;
  if (files.every(f => fs.statSync(path.join(SRC, f)).mtimeMs < built)) { log('up to date'); process.exit(0); }
}

fs.rmSync(TMP, { force: true });
const db = new DatabaseSync(TMP);
db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=8192;');
const SCHEMA = {
  bills: `CREATE TABLE meta (st TEXT PRIMARY KEY, ym TEXT, nb INTEGER, nv INTEGER, bicam INTEGER, haslaw INTEGER);
    CREATE TABLE sessions (st TEXT, s INTEGER, used INTEGER, j TEXT, PRIMARY KEY (st, s));
    CREATE TABLE people (st TEXT, idx INTEGER, k TEXT, PRIMARY KEY (st, idx));
    CREATE TABLE bills (st TEXT, i INTEGER, sid TEXT, slug TEXT, ch TEXT, sk TEXT, step INTEGER, res INTEGER, la TEXT, nk TEXT, srch TEXT, j TEXT, PRIMARY KEY (st, i));
    CREATE TABLE votes (st TEXT, i INTEGER, id TEXT, ch TEXT, pass INTEGER, j TEXT, PRIMARY KEY (st, i));
    CREATE TABLE pbills (st TEXT, pid TEXT, j TEXT, PRIMARY KEY (st, pid));
    CREATE TABLE pvotes (st TEXT, k TEXT, j TEXT, PRIMARY KEY (st, k));`,
  finance: `CREATE TABLE filers (st TEXT, i INTEGER, cycle TEXT, raised REAL, pid TEXT, srch TEXT, j TEXT, PRIMARY KEY (st, i));`,
  elections: `CREATE TABLE races (st TEXT, i INTEGER, y INTEGER, el TEXT, j TEXT, PRIMARY KEY (st, i));`,
};
db.exec(SCHEMA[kind]);
const ins = {}, put = (t, n) => ins[t] || (ins[t] = db.prepare(`INSERT INTO ${t} VALUES (${Array(n).fill('?').join(',')})`));

function bills(f) {
  const j = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8')), st = (j.st || f.slice(0, 2)).toUpperCase();
  const used = new Set(j.bills.map(b => b.s)), byPid = new Map();
  j.sessions.forEach((s, i) => put('sessions', 4).run(st, i, used.has(i) ? 1 : 0, JSON.stringify(s)));
  j.people.forEach((k, i) => put('people', 3).run(st, i, k));
  let haslaw = 0;
  j.bills.forEach((b, i) => {
    const s = status(st, b), res = b.k.some(k => /resolution/.test(k)) ? 1 : 0; if (s.k === 'law') haslaw = 1;
    put('bills', 12).run(st, i, j.sessions[b.s].id, slugOf(b.n), b.ch || null, s.k, s.step, res, b.la || null, b.n.toLowerCase().replace(/[^a-z0-9]/g, ''), norm(b.n + ' ' + b.n.replace(/\s+/g, '') + ' ' + b.t), JSON.stringify({ ...b, status: s }));
    for (const x of b.sp) if (x[0]) { const m = byPid.get(x[0]) || byPid.set(x[0], new Map()).get(x[0]); m.set(i, m.get(i) || (x[2] ? 1 : 0)); }
  });
  for (const [pid, m] of byPid) put('pbills', 3).run(st, pid, JSON.stringify([...m]));
  // each person's roll calls in file order (newest first): the first option that lists them
  const byPerson = new Map();
  j.votes.forEach((v, i) => {
    put('votes', 6).run(st, i, v.id, v.ch || null, /^pass/i.test(v.r) ? 1 : 0, JSON.stringify(v));
    const seen = new Set();
    for (const [o, l] of Object.entries(v.p)) for (const at of l) if (!seen.has(at)) { seen.add(at); (byPerson.get(at) || byPerson.set(at, []).get(at)).push([i, o]); }
  });
  for (const [at, list] of byPerson) if (j.people[at] != null) put('pvotes', 3).run(st, j.people[at], JSON.stringify(list));
  const bicam = j.bills.some(b => b.ch === 'u') && j.bills.some(b => b.ch === 'l') ? 1 : 0;
  put('meta', 6).run(st, j.ym || null, j.bills.length, j.votes.length, bicam, haslaw);
  return [st, j.bills.length + ' bills, ' + j.votes.length + ' votes'];
}
function finance(f) {
  const st = f.slice(0, 2), all = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
  const office = x => /^(upper|lower|legislature)$/.test(x.office || '') ? chamberName(st, x.office) : (x.office || x.type || '');
  all.forEach((x, i) => put('filers', 7).run(st, i, x.cycle || null, x.raised == null ? null : x.raised, x.id || null, norm([x.name, x.committee, office(x), x.district].filter(Boolean).join(' ')), JSON.stringify(x)));
  return [st, all.length + ' filers'];
}
function elections(f) {
  const st = f.slice(0, 2), list = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
  list.forEach((r, i) => put('races', 5).run(st, i, r.y, r.el || `${r.y} General Election`, JSON.stringify(r)));
  return [st, list.length + ' races'];
}

const t0 = Date.now(), fn = { bills, finance, elections }[kind];
for (const f of files) { db.exec('BEGIN'); const [st, what] = fn(f); db.exec('COMMIT'); log(st, what); }
db.exec({
  bills: 'CREATE INDEX bills_key ON bills (st, sid, slug); CREATE INDEX bills_sk ON bills (st, sk); CREATE INDEX votes_id ON votes (st, id);',
  finance: 'CREATE INDEX filers_cycle ON filers (st, cycle); CREATE INDEX filers_pid ON filers (st, pid, i);',
  elections: 'CREATE INDEX races_y ON races (st, y, el);',
}[kind]);
db.exec('ANALYZE');
db.close();
fs.renameSync(TMP, OUT);
log('wrote', OUT, Math.round(fs.statSync(OUT).size / 1048576) + ' MB in', Math.round((Date.now() - t0) / 1000) + ' s');
