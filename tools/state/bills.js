'use strict';
// State bills, sponsors, actions and roll-call votes for the current legislative term, from Open States'
// public monthly Postgres dump (read by range requests, see pgdump.js). Writes one file per state to
// <home>/state-bills/{st}.json plus an index, outside the nightly build directory (each file is swapped in whole). The dump changes once a month: when index.json already
// matches the newest dump this exits without downloading anything (--force rebuilds anyway).
const fs = require('fs');
const path = require('path');
const P = require('./pgdump');

const OUT = process.env.STATE_BILLS_DIR || (process.env.CONGRESS_HOME ? path.join(process.env.CONGRESS_HOME, 'state-bills') : path.join(__dirname, '../../server/congress/data/state-bills'));
const FORCE = process.argv.includes('--force');
// --part i/n: only every n-th state starting at i (1-based), so one run fits in a small server's memory
const [PART, PARTS] = ((process.argv.find(a => a.startsWith('--part=')) || '--part=1/1').slice(7).split('/').map(Number));
const INDEX = PARTS > 1 ? `index-${PART}of${PARTS}.json` : 'index.json';
const SINCE = '2025-01-01'; // sessions still running on or after this date make up the current term
const log = (...a) => console.log(new Date().toISOString(), '[state-bills]', ...a);
const uuid = s => s ? s.replace(/^ocd-[a-z]+\//, '') : null;
const day = s => s ? s.slice(0, 10) : null;
const pyList = s => { try { return s ? JSON.parse(s) : []; } catch { return []; } };
// repeated short strings (action text, vote options) share one copy; voters are numbered, not stored as ids
const POOL = new Map(), pool = s => { if (s == null || s.length > 80) return s; let x = POOL.get(s); if (x === undefined) POOL.set(s, x = s); return x; };
const VOTER = new Map(), VOTERS = [], voter = k => { let i = VOTER.get(k); if (i === undefined) { VOTER.set(k, i = VOTERS.length); VOTERS.push(k); } return i; };
const pgArr = s => !s || s === '{}' ? [] : s.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|[^,]+/g).map(x => x[0] === '"' ? x.slice(1, -1).replace(/\\(.)/g, '$1') : x);

(async () => {
  const t0 = Date.now();
  const dump = await P.latest();
  let prev = null; try { prev = JSON.parse(fs.readFileSync(path.join(OUT, INDEX), 'utf8')); } catch {}
  if (!FORCE && prev && prev.etag === dump.etag) { log('up to date with', dump.ym); return; }
  log('reading', dump.url);
  const T = await P.toc(dump.url, dump.size);
  const read = async (table, cols, fn) => { const t = Date.now(); const n = await P.rows(dump.url, T[table], cols, fn); log(table, n, 'rows', Math.round((Date.now() - t) / 1000) + 's'); };

  // our states (including D.C. and Puerto Rico) as Open States jurisdictions
  const ours = new Set([...new Set(JSON.parse(fs.readFileSync(path.join(__dirname, '../../server/congress/data/state.json'), 'utf8')).people.map(p => p.state))].sort().filter((st, i) => i % PARTS === PART - 1));
  const jur = {};
  await read('opencivicdata_jurisdiction', ['id', 'classification'], r => {
    const m = r.id.match(/country:us\/(?:state|district|territory):([a-z]{2})\/government$/);
    if (m && ours.has(m[1].toUpperCase())) jur[r.id] = m[1].toUpperCase();
  });
  const sessions = {}, S = {};
  await read('opencivicdata_legislativesession', ['id', 'identifier', 'name', 'classification', 'start_date', 'end_date', 'jurisdiction_id', 'active'], r => {
    const st = jur[r.jurisdiction_id]; if (!st) return;
    if (!(r.active === 't' || (r.end_date || r.start_date || '') >= SINCE)) return;
    sessions[r.id] = { st, id: r.identifier, name: r.name, special: r.classification === 'special', start: r.start_date || null, end: r.end_date || null };
  });
  const org = {};
  await read('opencivicdata_organization', ['id', 'classification', 'jurisdiction_id'], r => { if (jur[r.jurisdiction_id]) org[r.id] = r.classification === 'upper' ? 'u' : r.classification === 'lower' ? 'l' : r.classification === 'legislature' ? 'j' : r.classification === 'executive' ? 'x' : null; });

  for (const st of ours) S[st] = { sessions: [], bills: [], votes: [] };
  const sessIdx = {};
  for (const [id, s] of Object.entries(sessions).sort((a, b) => (b[1].start || '').localeCompare(a[1].start || ''))) { sessIdx[id] = S[s.st].sessions.length; S[s.st].sessions.push({ id: s.id, name: s.name, special: s.special, start: s.start, end: s.end }); }

  // bills: [session, identifier, title, classification[], subjects[], chamber, first action, latest action, latest action text, latest passage]
  const bill = new Map();
  await read('opencivicdata_bill', ['id', 'identifier', 'title', 'classification', 'subject', 'from_organization_id', 'legislative_session_id', 'first_action_date', 'latest_action_date', 'latest_action_description', 'latest_passage_date'], r => {
    const s = sessions[r.legislative_session_id]; if (!s) return;
    const b = { s: sessIdx[r.legislative_session_id], n: r.identifier, t: r.title, k: pgArr(r.classification), ch: org[r.from_organization_id] || null, fa: day(r.first_action_date), la: day(r.latest_action_date), lad: r.latest_action_description || null, lp: day(r.latest_passage_date), sp: [], a: [], v: [] };
    bill.set(r.id, [s.st, b]); S[s.st].bills.push(b);
  });
  log('kept', bill.size, 'bills');
  await read('opencivicdata_billabstract', ['abstract', 'bill_id'], r => { const e = bill.get(r.bill_id); if (e && !e[1].abs && r.abstract) e[1].abs = r.abstract.length > 1500 ? r.abstract.slice(0, 1500).replace(/\s+\S*$/, '') + '…' : r.abstract; });
  // actions: [date, text, chamber, classifications, order]
  await read('opencivicdata_billaction', ['description', 'date', 'classification', 'order', 'bill_id', 'organization_id'], r => { const e = bill.get(r.bill_id); if (e) e[1].a.push([day(r.date), pool(r.description), org[r.organization_id] || null, pool(r.classification === '{}' ? null : r.classification), Number(r.order)]); });
  // sponsors: [person id or null, name, primary]
  await read('opencivicdata_billsponsorship', ['name', 'entity_type', 'primary', 'classification', 'bill_id', 'person_id'], r => { const e = bill.get(r.bill_id); if (e && r.entity_type === 'person') e[1].sp.push([pool(uuid(r.person_id)), pool(r.name), r.primary === 't' ? 1 : 0]); });

  const vote = new Map();
  await read('opencivicdata_voteevent', ['id', 'motion_text', 'motion_classification', 'start_date', 'result', 'bill_id', 'legislative_session_id', 'organization_id'], r => {
    const s = sessions[r.legislative_session_id]; if (!s) return;
    const e = r.bill_id && bill.get(r.bill_id);
    const v = { id: uuid(r.id), s: sessIdx[r.legislative_session_id], b: e ? e[1] : null, d: day(r.start_date), m: r.motion_text, k: pgArr(r.motion_classification), r: r.result, ch: org[r.organization_id] || null, c: {}, p: {} };
    vote.set(r.id, v); S[s.st].votes.push(v);
  });
  await read('opencivicdata_votecount', ['option', 'value', 'vote_event_id'], r => { const v = vote.get(r.vote_event_id); if (v) v.c[r.option] = Number(r.value); });
  // roll call: option -> [person id, or the name as printed when Open States could not match it]
  await read('opencivicdata_personvote', ['option', 'voter_name', 'vote_event_id', 'voter_id'], r => { const v = vote.get(r.vote_event_id); if (v) (v.p[pool(r.option)] ||= []).push(voter(uuid(r.voter_id) || '=' + r.voter_name)); });

  fs.mkdirSync(OUT, { recursive: true });
  const index = { ym: dump.ym, etag: dump.etag, built: new Date().toISOString(), since: SINCE, states: {} };
  for (const [st, g] of Object.entries(S)) {
    if (!g.bills.length && !g.votes.length) continue;
    g.bills.sort((a, b) => (b.la || '').localeCompare(a.la || '') || a.n.localeCompare(b.n, 'en', { numeric: true }));
    g.bills.forEach((b, i) => { b.i = i; b.a.sort((x, y) => (x[0] || '').localeCompare(y[0] || '') || x[4] - y[4]); b.a = b.a.map(x => x.slice(0, 4)); });
    log(st, g.bills.length, 'bills', g.votes.length, 'votes');
    g.votes.sort((a, b) => (b.d || '').localeCompare(a.d || ''));
    g.votes.forEach((v, i) => { if (v.b) v.b.v.push(i); });
    // voters: per-state list of person ids (or '=name as printed'); roll calls refer to it by position
    const local = new Map(), people = [], at = k => { let i = local.get(k); if (i === undefined) { local.set(k, i = people.length); people.push(VOTERS[k]); } return i; };
    for (const b of g.bills) b.a = b.a.map(x => [x[0], x[1], x[2], pgArr(x[3])]);
    const votes = g.votes.map(v => ({ ...v, b: v.b ? v.b.i : null, p: Object.fromEntries(Object.entries(v.p).map(([o, l]) => [o, l.map(at)])) }));
    const out = { st, built: index.built, ym: dump.ym, sessions: g.sessions, people, bills: g.bills.map(({ i, ...b }) => b), votes };
    fs.writeFileSync(path.join(OUT, st.toLowerCase() + '.json.part'), JSON.stringify(out));
    fs.renameSync(path.join(OUT, st.toLowerCase() + '.json.part'), path.join(OUT, st.toLowerCase() + '.json'));
    index.states[st] = { bills: g.bills.length, votes: g.votes.length, sessions: g.sessions.length };
  }
  fs.writeFileSync(path.join(OUT, INDEX), JSON.stringify(index));
  const tot = Object.values(index.states).reduce((a, s) => ({ bills: a.bills + s.bills, votes: a.votes + s.votes }), { bills: 0, votes: 0 });
  log('done', dump.ym, Object.keys(index.states).length, 'states', tot.bills, 'bills', tot.votes, 'votes', Math.round((Date.now() - t0) / 1000) + 's', 'heap', Math.round(process.memoryUsage().heapUsed / 1048576) + 'MB');
})().catch(e => { console.error(e); process.exit(1); });
