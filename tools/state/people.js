// State officeholders from the Open States people repo (CC0): legislators, committees and the
// executives Open States carries. Reads <raw>/openstates/people-main/data, writes state.json.
'use strict';
const fs = require('fs');
const path = require('path');
const Y = require('js-yaml');

const RAW = process.env.CONGRESS_RAW || path.join(__dirname, '../../data/raw');
const OUT = process.env.CONGRESS_OUT || path.join(__dirname, '../../server/congress/data');
const ROOT = path.join(RAW, 'openstates/people-main/data');
const TODAY = process.env.STATE_TODAY || new Date().toISOString().slice(0, 10);

// YAML reads unquoted dates as Date objects
const s = v => v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
const live = r => (!r.start_date || s(r.start_date) <= TODAY) && (!r.end_date || s(r.end_date) > TODAY);
const soon = r => r.start_date && s(r.start_date) > TODAY;
const PARTY = n => /^Democratic|Democratic-Farmer-Labor|Democrat\b/i.test(n) ? 'D' : /^Republican/i.test(n) ? 'R' : /^Independent$/i.test(n) ? 'I' : /^Libertarian/i.test(n) ? 'L' : 'O';
const slugify = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const short = id => id.replace(/^ocd-(person|organization)\//, '');
const LEG = ['upper', 'lower', 'legislature'];

const people = [], committees = {}, states = {};
const settings = Y.load(fs.readFileSync(path.join(ROOT, '../settings.yml'), 'utf8')) || {};

for (const st of fs.readdirSync(ROOT).sort()) {
  if (st === 'us') continue; // Congress comes from congress-legislators
  const ST = st.toUpperCase();
  const read = kind => { const d = path.join(ROOT, st, kind); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.yml')).map(f => Y.load(fs.readFileSync(path.join(d, f), 'utf8'))) : []; };
  const used = new Set();
  for (const kind of ['legislature', 'executive']) for (const p of read(kind)) {
    const roles = (p.roles || []).filter(r => kind === 'executive' ? !LEG.includes(r.type) : LEG.includes(r.type));
    const now = roles.find(live), next = roles.find(soon);
    if (!now && !next) continue;
    const role = now || next;
    const party = (p.party || []).find(x => (!x.start_date || s(x.start_date) <= TODAY) && (!x.end_date || s(x.end_date) > TODAY)) || (p.party || []).slice(-1)[0] || {};
    let slug = slugify(p.name); if (used.has(slug)) slug += '-' + slugify(s(role.district) || role.type); used.add(slug);
    const ids = p.ids || {}, so = {};
    for (const k of ['twitter', 'facebook', 'instagram', 'youtube']) if (ids[k]) so[k] = ids[k];
    const src = (p.sources || []).map(x => x.url).concat((p.links || []).map(x => x.url));
    const wiki = src.find(u => /en\.wikipedia\.org\/wiki\//.test(u)), bp = src.find(u => /ballotpedia\.org\//.test(u));
    people.push({
      id: short(p.id), slug, state: ST, name: p.name, first: p.given_name || '', last: p.family_name || p.name.split(' ').slice(-1)[0],
      party: PARTY(party.name || ''), partyName: party.name || '', kind: kind === 'executive' ? 'exec' : 'leg',
      role: role.type, district: role.district != null ? s(role.district) : null, start: s(role.start_date) || null, end: s(role.end_date) || null,
      elect: !now, firstStart: roles.map(r => s(r.start_date)).filter(Boolean).sort()[0] || null,
      email: p.email || null, gender: p.gender || null, birth: p.birth_date ? s(p.birth_date) : null,
      offices: (p.offices || []).map(o => ({ k: o.classification, a: o.address || null, v: o.voice || null })).filter(o => o.a || o.v),
      url: (p.links || [])[0] ? p.links[0].url : null, wiki: wiki || null, ballotpedia: bp || null, social: so,
      image: p.image || null, terms: roles.map(r => ({ type: r.type, district: r.district != null ? s(r.district) : null, start: s(r.start_date) || null, end: s(r.end_date) || null }))
    });
  }
  for (const c of read('committees')) {
    if (c.classification !== 'committee' && c.classification !== 'subcommittee') continue;
    committees[short(c.id)] = { id: short(c.id), state: ST, name: c.name, chamber: c.chamber, parent: c.parent ? short(c.parent) : null, sub: c.classification === 'subcommittee',
      url: (c.links || [])[0] ? c.links[0].url : null,
      members: (c.members || []).filter(m => m.person_id).map(m => ({ p: short(m.person_id), r: m.role || 'member' })) };
  }
  states[ST] = { vacancies: ((settings[st] || {}).vacancies || []).map(v => ({ chamber: v.chamber, district: s(v.district), until: s(v.vacant_until) })) };
}

// Statewide elected officials, hand-verified against each office's official site (tools/state/static/executives-*.json).
// Open States carries governors and some others; the curated list fills the rest and sets each office's proper title.
const STATIC = path.join(__dirname, 'static');
const nameKey = n => slugify(String(n).replace(/\b(jr|sr|ii|iii|iv)\b\.?/gi, '').replace(/\s+[a-z]\.\s+/gi, ' ').replace(/"[^"]*"/g, ''));
const rows = fs.existsSync(STATIC) ? fs.readdirSync(STATIC).filter(f => /^executives-.*\.json$/.test(f)).flatMap(f => JSON.parse(fs.readFileSync(path.join(STATIC, f), 'utf8'))) : [];
const loose = (a, b) => { const x = nameKey(a).split('-'), y = nameKey(b).split('-'); return x[x.length - 1] === y[y.length - 1] && x[0][0] === y[0][0]; };
for (const r of rows) {
  // the winner of an office that has no single holder to attach to (a new office, or one of several seats)
  if (r.incoming && r.state) { const s = (states[r.state.toUpperCase()] ||= { vacancies: [] }); (s.incoming ||= []).push({ office: r.office, name: r.incoming.name, party: r.incoming.party || null, takes: r.incoming.takes_office || null }); continue; }
  if (!r.name || !r.state || r.verified !== true) continue;
  // "Keith Regan (acting)": the person is Keith Regan, the office is held in an acting capacity
  if (/\s*\(acting\)$/i.test(r.name)) { r.name = r.name.replace(/\s*\(acting\)$/i, ''); r.office += ' (acting)'; }
  if (r.elect && r.elect_verified !== true) delete r.elect;
  const ST = r.state.toUpperCase();
  let p = people.find(q => q.state === ST && q.kind === 'exec' && (nameKey(q.name) === nameKey(r.name) || loose(q.name, r.name)));
  if (!p) {
    let slug = slugify(r.name); if (people.some(q => q.state === ST && q.slug === slug)) slug += '-' + slugify(r.office);
    p = { id: 'x-' + slugify(ST + '-' + r.office + '-' + r.name), slug, state: ST, name: r.name, first: r.name.split(' ')[0], last: r.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '').split(' ').slice(-1)[0],
      party: PARTY(r.party || ''), partyName: r.party || '', kind: 'exec', role: slugify(r.office), district: null, start: null, end: null,
      elect: false, firstStart: null, email: null, gender: null, birth: null, offices: [], url: r.official_url || null, wiki: null, ballotpedia: null, social: {}, image: null,
      // the curated list's dates are not all from the office's own pages, so they are not shown
      terms: [{ type: slugify(r.office), district: null, start: null, end: null }] };
    people.push(p);
  }
  p.office = r.office; p.curated = true;
  if (r.seat) p.seat = r.seat;
  if (!p.url && r.official_url) p.url = r.official_url;
  if (r.elect && r.elect.name) p.next = { name: r.elect.name, party: r.elect.party || null, takes: r.elect.takes_office || null };
  if (r.reelected) p.reelected = true;
}
// a verified holder replaces a different person Open States still lists in that office (Ohio AG Yost -> Wilson)
const OS_ROLE = o => /^Governor\b/.test(o) ? 'governor' : /^Lieutenant Governor/.test(o) ? 'lt_governor' : /^Attorney General/.test(o) ? 'attorney general' : /^Secretary of (State|the Commonwealth)/.test(o) ? 'secretary of state' : /^(State )?Treasurer/.test(o) ? 'treasurer' : /^(State )?Auditor/.test(o) ? 'auditor' : null;
for (const r of rows) {
  if (r.verified !== true || !r.name) continue;
  const role = OS_ROLE(r.office); if (!role) continue;
  for (let i = people.length - 1; i >= 0; i--) { const q = people[i]; if (q.state === r.state.toUpperCase() && q.kind === 'exec' && q.role === role && !q.curated) people.splice(i, 1); }
}
// title every term of a curated office the way the state does
for (const p of people) if (p.office) for (const t of p.terms) if (t.type === p.role) t.office = p.office;

// committee seats on each person
const byId = new Map(people.map(p => [p.id, p]));
for (const c of Object.values(committees)) for (const m of c.members) { const p = byId.get(m.p); if (p) (p.committees ||= []).push({ c: c.id, r: m.r }); }

fs.mkdirSync(OUT, { recursive: true });
const prev = (() => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'state.json'), 'utf8')); } catch { return {}; } })();
fs.writeFileSync(path.join(OUT, 'state.json'), JSON.stringify({ ...prev, built: new Date().toISOString(), asOf: TODAY, people, committees, states }));
const n = k => people.filter(p => p.kind === k && !p.elect).length;
console.log('state people', people.length, 'legislators', n('leg'), 'executives', n('exec'), 'elect', people.filter(p => p.elect).length, 'committees', Object.keys(committees).length);
