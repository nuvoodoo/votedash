'use strict';
// Merge every verified per-state file in ./data (written by ./states/{XX}.js from the state's own certified results) into
// server/congress/data/state-elections.json, rank the candidates, mark winners and match them to the officeholders.
// Only election years whose checks all matched the official totals are merged; other years of a state are left out.
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'data');
const OUTDIR = process.env.CONGRESS_OUT || path.join(__dirname, '../../../server/congress/data');
const OUT = path.join(OUTDIR, 'state-elections.json');
const STATE_JSON = [process.env.CONGRESS_OUT, path.join(__dirname, '../../../server/congress/data')].filter(Boolean).map(d => path.join(d, 'state.json')).find(f => fs.existsSync(f));

// "7th Hampden", "Seventh Hampden" and "007 HAMPDEN" are one district
const ORD = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH', 'NINTH', 'TENTH', 'ELEVENTH', 'TWELFTH', 'THIRTEENTH', 'FOURTEENTH', 'FIFTEENTH', 'SIXTEENTH', 'SEVENTEENTH', 'EIGHTEENTH', 'NINETEENTH', 'TWENTIETH'];
const TENS = { TWENTY: 20, THIRTY: 30, FORTY: 40 };
function normDist(d) {
  const t = String(d || '').toUpperCase().replace(/DISTRICT|DIST\.?/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean), out = [];
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (TENS[w] && ORD.includes(t[i + 1])) { out.push(String(TENS[w] + ORD.indexOf(t[i + 1]) + 1)); i++; continue; }
    if (/^(TWENTIETH|THIRTIETH|FORTIETH)$/.test(w)) { out.push(w[0] === 'T' && w[1] === 'W' ? '20' : w[1] === 'H' ? '30' : '40'); continue; }
    const o = ORD.indexOf(w); if (o >= 0) { out.push(String(o + 1)); continue; }
    const m = w.match(/^0*(\d+)(ST|ND|RD|TH)?$/); out.push(m ? m[1] : w);
  }
  return out.join(' ');
}

// ---------- matching candidates to officeholders ----------
const norm = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();
const NICK = { BILL: 'WILLIAM', BOB: 'ROBERT', ROB: 'ROBERT', JIM: 'JAMES', JIMMY: 'JAMES', MIKE: 'MICHAEL', TOM: 'THOMAS', DAN: 'DANIEL', DAVE: 'DAVID', JOE: 'JOSEPH', CHRIS: 'CHRISTOPHER', MATT: 'MATTHEW', TONY: 'ANTHONY', RICK: 'RICHARD', DICK: 'RICHARD', RICH: 'RICHARD', STEVE: 'STEVEN', KATE: 'KATHERINE', KATIE: 'KATHERINE', LIZ: 'ELIZABETH', BETH: 'ELIZABETH', SUE: 'SUSAN', JEFF: 'JEFFREY', GREG: 'GREGORY', BEN: 'BENJAMIN', SAM: 'SAMUEL', ED: 'EDWARD', TED: 'EDWARD', ANDY: 'ANDREW', DREW: 'ANDREW', NICK: 'NICHOLAS', PAT: 'PATRICK', TIM: 'TIMOTHY', KEN: 'KENNETH', RON: 'RONALD', DON: 'DONALD', LARRY: 'LAWRENCE', JERRY: 'GERALD', CHUCK: 'CHARLES', CHARLIE: 'CHARLES', HANK: 'HENRY', JACK: 'JOHN', JON: 'JONATHAN', ALEX: 'ALEXANDER', DEB: 'DEBORAH', DEBBIE: 'DEBORAH', PEGGY: 'MARGARET', MAGGIE: 'MARGARET', JENNY: 'JENNIFER', JEN: 'JENNIFER', TERRY: 'TERRENCE', FRED: 'FREDERICK', DOUG: 'DOUGLAS', PHIL: 'PHILIP', RAY: 'RAYMOND', WILL: 'WILLIAM', BILLY: 'WILLIAM' };
const firstOk = (a, b) => !a || !b || a === b || a[0] === b[0] && (a.length === 1 || b.length === 1) || NICK[a] === b || NICK[b] === a || NICK[a] && NICK[a] === NICK[b] || a.startsWith(b) || b.startsWith(a);
const OFFICE_OF = { governor: /^GOVERNOR$/, lt_governor: /LIEUTENANT GOVERNOR/, 'attorney general': /ATTORNEY GENERAL/, 'secretary of state': /SECRETARY OF STATE/, treasurer: /TREASURER/, auditor: /AUDITOR/ };

const races = {}, sources = {}, log = [];
for (const f of fs.readdirSync(DATA).filter(f => /^[A-Z]{2}\.json$/.test(f))) {
  const s = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
  // a year ships only when it has checks of its own and every check that applies to it matched
  const yrs = s.checks.years || {}, ok = Object.keys(yrs).filter(y => yrs[y].n > 0 && yrs[y].failed === 0);
  const off = Object.keys(yrs).filter(y => !ok.includes(y));
  if (!ok.length) { log.push(`${s.state}: no verified year (${s.checks.n} checks, ${s.checks.failed.length} failed), left out`); continue; }
  sources[s.state] = { authority: s.authority, years: Object.fromEntries(Object.entries(s.sources).filter(([y]) => ok.includes(y))) };
  let n = 0;
  for (const c of s.contests) {
    if (!ok.includes(String(c.y))) continue;
    const mag = c.mag || 1, cands = c.c.filter(x => x[2] > 0); if (!cands.length) continue;
    const tot = cands.reduce((a, x) => a + x[2], 0) + (c.w || 0);
    // ranked-choice: winners are the top of the official final round (c.rcv = [[NAME, votes]]), not the first-choice count
    const won = c.rcv ? new Set([...c.rcv].sort((a, b) => b[1] - a[1]).slice(0, mag).map(x => x[0])) : null;
    (races[s.state] ||= []).push({ y: c.y, o: c.o, office: c.office, d: c.o === 'x' ? null : normDist(c.d), sp: c.sp || undefined, runoff: c.runoff || undefined, mag: mag > 1 ? mag : undefined, rcv: c.rcv ? 1 : undefined, tot, w: c.w || undefined, c: cands.map((x, i) => [x[0], x[1], x[2], (won ? won.has(x[0]) : i < mag) ? 1 : 0]) });
    n++;
  }
  log.push(`${s.state}: ${n} contests in ${ok.join(', ')}${off.length ? `; left out ${off.map(y => `${y} (${yrs[y].n ? yrs[y].failed + ' of ' + yrs[y].n + ' checks failed' : 'no checks'})`).join(', ')}` : ''}`);
}
for (const list of Object.values(races)) list.sort((a, b) => b.y - a.y || a.o.localeCompare(b.o) || String(a.d).localeCompare(String(b.d), 'en', { numeric: true }));

// officeholders: candidate whose last name matches and first name agrees, same state, an office they have held
const people = JSON.parse(fs.readFileSync(STATE_JSON, 'utf8')).people;
const byPerson = {}; let matched = 0;
for (const p of people) {
  const list = races[p.state]; if (!list) continue;
  const last = norm(p.last || p.name.split(' ').pop()), first = norm(p.first || p.name.split(' ')[0]).split(' ')[0];
  const roles = new Set((p.terms || []).map(t => t.type).concat(p.role));
  const dists = new Set((p.terms || []).map(t => normDist(t.district)).concat(normDist(p.district)).filter(Boolean));
  const want = r => r.o === 'x' ? (p.kind === 'exec' ? (OFFICE_OF[p.role] ? OFFICE_OF[p.role].test(r.office) : true) : roles.has('governor') && /^GOVERNOR$/.test(r.office)) : (r.o === 'u' && roles.has('upper')) || (r.o === 'l' && roles.has('lower')) || (r.o === 'j' && (roles.has('legislature') || roles.has('upper')));
  const hits = [];
  list.forEach((r, i) => {
    if (!want(r)) return;
    const inDist = r.d && dists.has(r.d);
    const ci = r.c.findIndex(([n]) => { const t = norm(n).split(' '); return t.includes(last) || norm(n).includes(' ' + last) || norm(n).endsWith(last) ? inDist || firstOk(t[0], first) || (t.length === 1 && r.o === 'x') : false; });
    if (ci >= 0) hits.push([i, ci]);
  });
  if (hits.length) { byPerson[p.id] = hits; matched++; }
}
const out = { built: new Date().toISOString(), years: [...new Set(Object.values(races).flat().map(r => r.y))].sort(), sources, races, byPerson };
fs.writeFileSync(OUT + '.part', JSON.stringify(out)); fs.renameSync(OUT + '.part', OUT);
console.log(log.join('\n'));
console.log(Object.values(races).reduce((a, l) => a + l.length, 0), 'races in', Object.keys(races).length, 'states;', matched, 'of', people.length, 'officeholders matched');
