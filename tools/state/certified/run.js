'use strict';
// Merge every per-state file in ./data (written by ./states/{XX}.js from the state's own official results) into
// server/congress/data/state-elections/{XX}.json (the races) and state-elections.json (sources, discrepancies, elections
// list, officeholder matches). Everything the state publishes ships: every election, contest type and year, unofficial
// results labeled as such, and every check whose figures differ published as a discrepancy in the state's own files.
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
const NICK = { BILL: 'WILLIAM', BOB: 'ROBERT', ROB: 'ROBERT', JIM: 'JAMES', JIMMY: 'JAMES', MIKE: 'MICHAEL', TOM: 'THOMAS', DAN: 'DANIEL', DAVE: 'DAVID', JOE: 'JOSEPH', CHRIS: 'CHRISTOPHER', MATT: 'MATTHEW', TONY: 'ANTHONY', RICK: 'RICHARD', DICK: 'RICHARD', RICH: 'RICHARD', STEVE: 'STEVEN', KATE: 'KATHERINE', KATIE: 'KATHERINE', LIZ: 'ELIZABETH', BETH: 'ELIZABETH', SUE: 'SUSAN', JEFF: 'JEFFREY', GREG: 'GREGORY', BEN: 'BENJAMIN', SAM: 'SAMUEL', ED: 'EDWARD', TED: 'EDWARD', ANDY: 'ANDREW', DREW: 'ANDREW', NICK: 'NICHOLAS', PAT: 'PATRICK', TIM: 'TIMOTHY', KEN: 'KENNETH', RON: 'RONALD', DON: 'DONALD', LARRY: 'LAWRENCE', JERRY: 'GERALD', CHUCK: 'CHARLES', CHARLIE: 'CHARLES', HANK: 'HENRY', JACK: 'JOHN', JON: 'JONATHAN', ALEX: 'ALEXANDER', DEB: 'DEBORAH', DEBBIE: 'DEBORAH', PEGGY: 'MARGARET', MAGGIE: 'MARGARET', JENNY: 'JENNIFER', JEN: 'JENNIFER', TERRY: 'TERRENCE', FRED: 'FREDERICK', DOUG: 'DOUGLAS', PHIL: 'PHILIP', RAY: 'RAYMOND', WILL: 'WILLIAM', BILLY: 'WILLIAM', CATHY: 'CATHERINE', KATHY: 'KATHERINE', KATHLEEN: 'KATHERINE', JAKE: 'JACOB', JUDY: 'JUDITH', BECKY: 'REBECCA', MATTIE: 'MATTHEA', LOU: 'LEONIDAS', RICHIE: 'RICHARD', SANDY: 'SANDRA', MANNY: 'MANUEL', LISA: 'ELISABETH', BOBBY: 'ROBERT', MARTY: 'MARTIN', GERRY: 'GERALD', KATHI: 'KATHERINE', PATTY: 'PATRICIA', EDDIE: 'EDWARD', JAIME: 'JAMES', MISHA: 'MICHAEL', WOODY: 'WOODMAN', GINNY: 'VIRGINIA', SUSANNE: 'SUSAN', RONI: 'VERONICA', JODI: 'JODENE', GRETA: 'GRETCHEN',
  STEPHEN: 'STEVEN', STEPHAN: 'STEVEN', ANDI: 'ANDREA', DONNY: 'DONALD', DONNIE: 'DONALD', ROBB: 'ROBERT', ROBBIE: 'ROBERT', ALI: 'ALEXANDRA', ARNIE: 'ARNOLD', DANNY: 'DANIEL', NISSA: 'ANISSA', RANDY: 'RANDALL', REGGIE: 'REGINALD', NICKY: 'NICHOLAS', VINNIE: 'VINCENT', VINNEY: 'VINCENT', ANTONIO: 'ANTHONY', DRU: 'ANDREW', JAMIE: 'JAMES', BECCA: 'REBECCA', ANNIE: 'ANNE', ARTIE: 'ARTHUR', ELLIE: 'ELEANOR', GREGG: 'GREGORY', JULIE: 'JULIA', MICHEL: 'MICHAEL', NATE: 'NATHAN', SOPHIE: 'SOPHIA', TIMMY: 'TIMOTHY', SUZANNE: 'SUSAN', VICKI: 'VICTORIA', VICKY: 'VICTORIA', GERARD: 'GERALD', LAURENCE: 'LAWRENCE', GABE: 'GABRIEL', MARGIE: 'MARGARET', DEBRA: 'DEBORAH', ANGIE: 'ANGELA', ZACK: 'ZACHARY', MISSY: 'MELISSA', MINDY: 'MELINDA', JACKIE: 'JACQUELINE', JACQUELYN: 'JACQUELINE', JENIFER: 'JENNIFER', JEFFERY: 'JEFFREY', CINDY: 'CYNTHIA', ABBY: 'ABIGAIL', BERNIE: 'BERNARD', CLIFF: 'CLIFTON', IZZY: 'ISMAIL', TOMMY: 'THOMAS', EMILIE: 'EMILY', PATTIE: 'PATRICIA', TINA: 'CHRISTINE' };
const firstOk = (a, b) => !a || !b || a === b || a[0] === b[0] && (a.length === 1 || b.length === 1) || NICK[a] === b || NICK[b] === a || NICK[a] && NICK[a] === NICK[b] || a.startsWith(b) || b.startsWith(a);
const OFFICE_OF ={ governor: /^GOVERNOR$/, lt_governor: /LIEUTENANT GOVERNOR/, 'attorney general': /ATTORNEY GENERAL/, 'secretary of state': /SECRETARY OF STATE/, treasurer: /TREASURER/, auditor: /AUDITOR/ };


const races = {}, states = {}, log = [];
const yearOf = c => String(c.y || (/^(\d{4})\b/.exec(c.what) || [])[1] || '');
for (const f of fs.readdirSync(DATA).filter(f => /^[A-Z]{2}\.json$/.test(f))) {
  const s = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
  const issues = {};
  for (const c of s.checks.failed) (issues[yearOf(c)] ||= []).push({ what: c.what, ours: c.ours, official: c.official });
  for (const x of s.notes || []) (issues[String(x.y)] ||= []).push({ text: x.text });
  const list = races[s.state] = [];
  // a contest decided by a later runoff has no winner of its own
  const rk = c => [c.y, c.o, c.office, c.d, c.jur, c.primary].join('|');
  const runoffs = new Set(s.contests.filter(c => c.runoff).map(rk));
  for (const c of s.contests) {
    const mag = c.mag || 1, cands = c.c;
    const tot = cands.reduce((a, x) => a + x[2], 0) + (c.w || 0);
    // ranked-choice: winners are the top of the official final round (c.rcv = [[NAME, votes]]), not the first-choice count
    const won = c.rcv ? new Set([...c.rcv].sort((a, b) => b[1] - a[1]).slice(0, mag).map(x => x[0])) : null;
    // winners are marked only where the result itself decides the seat: not ballot questions, primaries, or a first round
    // that went to a runoff
    const decides = c.o !== 'b' && !c.primary && !(!c.runoff && runoffs.has(rk(c))) && cands.length > 0;
    list.push({ y: c.y, el: c.el || undefined, st: c.status || undefined, o: c.o, office: c.office, d: c.d == null || /^null\b/i.test(c.d) ? null : normDist(c.d), jur: c.jur || undefined,
      sp: c.sp || undefined, runoff: c.runoff || undefined, pr: c.primary || undefined, mag: mag > 1 ? mag : undefined, rcv: c.rcv ? 1 : undefined, rounds: c.rounds || undefined, tot, w: c.w || undefined,
      // an exact tie for the last seat leaves the tied candidates unmarked
      c: cands.map((x, i) => [x[0], x[1], x[2], decides && (won ? won.has(x[0]) : i < mag && !(cands.length > mag && x[2] === cands[mag][2])) ? 1 : 0]) });
  }
  list.sort((a, b) => b.y - a.y || String(a.el || '').localeCompare(String(b.el || '')) || a.o.localeCompare(b.o) || String(a.jur || '').localeCompare(String(b.jur || '')) || String(a.d).localeCompare(String(b.d), 'en', { numeric: true }));
  const els = new Map(); for (const r of list) { const k = r.y + '|' + (r.el || ''); const e = els.get(k) || { y: r.y, el: r.el || null, n: 0, unofficial: false }; e.n++; if (r.st === 'unofficial') e.unofficial = true; els.set(k, e); }
  states[s.state] = { authority: s.authority, years: s.sources, issues, elections: [...els.values()] };
  log.push(`${s.state}: ${list.length} contests, ${s.checks.n} checks, ${s.checks.failed.length} discrepancies, ${(s.notes || []).length} notes`);
}

// officeholders: candidate whose surname and given name agree, same state, an office they have held
const TITLES = new Set(['REP', 'REPRESENTATIVE', 'SEN', 'SENATOR', 'DR', 'JUDGE', 'MAYOR', 'COUNCILMAN', 'COUNCILWOMAN', 'HON', 'MR', 'MRS', 'MS']);
const SUFFIX = new Set(['JR', 'SR', 'II', 'III', 'IV', 'MD', 'PHD', 'ESQ']);
// the people named by one candidate string (a ticket names two): surname, suffix, and given names split into the first
// (with any nickname in quotes or parentheses) and the middle ones
const BRACKETED = /\(([^)]*)\)|"([^"]*)"/g;
function parse(name, surname) {
  const out = [];
  for (const part of String(name).split(/\/| AND | & /i)) {
    const whole = part.replace(/&QUOT;/gi, '"').replace(/\*[^*]*\*| - (YES|NO|WITHDREW)\b| (JUSTICE OF THE PEACE|COMMISSIONER OF STATE LANDS)\b/gi, ' ');
    const nicks = [], bare = whole.replace(BRACKETED, (m, a, b) => (nicks.push(...norm(a || b).split(' ').filter(w => w.length > 1 && !/^(WRITE|IN|DECLARED|BIDEN|TRUMP|REP|DEM|LIB|IND)$/.test(w))), ' '));
    // as printed without the bracketed words, else with them: 'PENNY "MORALES" SHAW', 'CHRISTIAN "MANUEL" HAYES'
    for (const text of [bare, whole.replace(BRACKETED, ' $1$2 ')]) {
      // "LAST JR, FIRST", "FIRST LAST, JR" and "LAST, FIRST, III"
      let suffix = '';
      const bits = text.replace(/ V\.?$/, '').split(',').map(b => norm(b).split(' ').filter(w => w && !(SUFFIX.has(w) && (suffix = w)))).filter(b => b.length);
      if (!bits.length) continue;
      // the surname is matched by its letters ("DE SANA" is DeSana, "BROOK KRASNY" is Brook-Krasny), before the comma or
      // at the end; `inside` marks one with more surname after it (a married or second surname)
      const words = bits[0], comma = bits.length > 1;
      let hit = null;
      for (let end = words.length; end > 0 && !hit; end--) for (let i = end - 1; i >= 0; i--) if (words.slice(i, end).join('') === surname) {
        if (end === words.length || comma || i > 0) hit = { given: comma ? bits.slice(1).flat() : words.slice(0, i), inside: end < words.length };
        break;
      }
      if (!hit) continue;
      const given = hit.given.filter(w => !TITLES.has(w));
      out.push({ suffix, inside: hit.inside, first: [...given.slice(0, 1), ...nicks], middle: given.slice(1).filter(w => w.length > 1) });
      break;
    }
  }
  return out;
}
// how well a candidate's given names agree with the officeholder's: 0 surname only, null they disagree
function score(c, first, others) {
  if (!c.first.length) return 0;
  if (c.first.includes(first)) return 4;
  const all = [first, ...others].filter(g => g.length > 1);
  if (c.first.some(w => w.length > 1 && all.some(g => firstOk(w, g))) || first === 'TREY' && c.suffix === 'III') return 3;
  if (c.middle.some(w => all.some(g => firstOk(w, g)))) return 2;
  // an initial agrees only as the candidate's first given word with the officeholder's first name
  return c.first[0].length === 1 && c.first[0] === first[0] || first.length === 1 && c.first[0][0] === first ? 1 : null;
}

const people = JSON.parse(fs.readFileSync(STATE_JSON, 'utf8')).people;
const claims = new Map(); // 'state:race:surname' -> the best claims on it
for (const p of people) {
  const list = races[p.state]; if (!list) continue;
  const last = norm(p.last || p.name.split(' ').pop()).split(' ').filter(w => !SUFFIX.has(w)), surname = last.join('');
  const words = norm(p.first || p.name.split(' ')[0]).split(' '), initials = words.findIndex(w => w.length > 1);
  // "R J" is also RJ
  const first = words[0], others = [...norm(p.name).split(' '), words.slice(0, initials < 0 ? words.length : initials).join('')].filter(w => w.length > 1 && !last.includes(w) && !SUFFIX.has(w));
  const roles = new Set((p.terms || []).map(t => t.type).concat(p.role));
  const dists = new Set((p.terms || []).map(t => normDist(t.district)).concat(normDist(p.district)).filter(Boolean));
  const want = r => r.o === 'x' ? (p.kind === 'exec' ? (OFFICE_OF[p.role] ? OFFICE_OF[p.role].test(r.office) : true) : roles.has('governor') && /^GOVERNOR$/.test(r.office)) : (r.o === 'u' && roles.has('upper')) || (r.o === 'l' && roles.has('lower')) || (r.o === 'j' && (roles.has('legislature') || roles.has('upper')));
  // did they hold that district after that election: 2 yes, 1 possibly (the term's start is not published), 0 no.
  // Only a term that began in January was won the year before (a later start is that year's election, an appointment or a
  // special), and a term that is over (or an election not yet seated) was not won in its last year
  const held = r => (p.terms || []).filter(t => (r.o === 'u' ? t.type === 'upper' : r.o === 'l' ? t.type === 'lower' : t.type === 'legislature' || t.type === 'upper') && normDist(t.district) === r.d);
  const year = (d, shift) => +String(d || '').slice(0, 4) - (shift(+String(d || '').slice(5, 7)) ? 1 : 0);
  const since = t => +String(t.start || '').slice(0, 4) ? year(t.start, m => m < 2) : 0;
  const served = r => !r.d ? 0 : Math.max(0, ...held(r).map(t => +r.y >= (t.end ? year(t.end, m => m < 2) : new Date().getFullYear()) ? 0 : !since(t) ? 1 : +r.y >= since(t) ? 2 : 0));
  // the candidates of this surname in each race they might have run in, and the seats where one of them is them by name
  const found = [], named = new Map(), seat = r => [r.y, r.o, r.d, r.office].join('|');
  list.forEach((r, i) => {
    if (!want(r)) return;
    // a surname with more after it counts only with an agreeing first name in a district they held (always in Puerto Rico,
    // which prints a second surname)
    const same = r.c.flatMap(([n], k) => parse(n, surname).map(c => ({ c, k, s: score(c, first, others) }))).filter(x => !x.c.inside || p.state === 'PR' || x.s >= 3 && dists.has(r.d));
    // a candidate listed by surname alone has no given name to disagree: the district decides, as for statewide offices
    const hit = same.filter(x => x.s > 0 || x.s === 0 && (r.o === 'x' || r.d && dists.has(r.d))).sort((a, b) => b.s - a.s)[0];
    if (hit && hit.s) named.set(seat(r), (named.get(seat(r)) || new Set()).add(hit.c.first[0]));
    if (hit || same.length === 1) found.push({ r, i, hit, only: same[0] });
  });
  // given names that all disagree are this officeholder's (an unlisted nickname) when they won that general election, they
  // served the district from it, one candidate alone has the surname and none in that seat that year goes by another name
  // of theirs: otherwise it is a relative's or opponent's race. So is a name that won the district before they held it (a
  // predecessor's). With no published start date, only a candidate who gives no full first name can be taken as them.
  // Their other races under a name so established are theirs too
  // a primary proves nothing when the seat had a general election (they would be in it)
  const general = new Set(list.filter(r => !r.pr && want(r)).map(seat)), won = x => x.r.c.some(c => c[3]) ? x.r.c[x.only.k][3] : x.only.k < (x.r.mag || 1);
  const before = new Set(found.filter(x => !x.hit && won(x) && held(x.r).length && held(x.r).every(t => +x.r.y < since(t))).map(x => x.only.c.first[0]));
  const open = x => !x.hit && !before.has(x.only.c.first[0]) && !(named.has(seat(x.r)) && !named.get(seat(x.r)).has(x.only.c.first[0]));
  const alias = new Set(found.filter(x => {
    const v = served(x.r);
    return open(x) && won(x) && !(x.r.pr && general.has(seat(x.r))) && (v === 2 || v === 1 && x.only.c.first[0].length === 1);
  }).map(x => x.only.c.first[0]));
  for (const x of found) {
    const { r, i } = x, hit = x.hit || (open(x) && alias.has(x.only.c.first[0]) && held(r).some(t => !t.end || +r.y < +t.end.slice(0, 4)) ? { ...x.only, s: 0 } : null);
    if (!hit) continue;
    const key = [p.state, i, hit.k, surname].join(':'), rank = hit.s * 3 + served(r), best = claims.get(key);
    // two officeholders claiming one candidate: the clearly better name (then district) keeps it
    if (!best || rank > best.rank) claims.set(key, { rank, ids: [p.id], i, k: hit.k }); else if (rank === best.rank) best.ids.push(p.id);
  }
}
const byPerson = {};
for (const c of claims.values()) for (const id of c.ids) (byPerson[id] ||= []).push([c.i, c.k]);
for (const hits of Object.values(byPerson)) hits.sort((a, b) => a[0] - b[0]);
const matched = Object.keys(byPerson).length;
const DIR = path.join(OUTDIR, 'state-elections');
fs.mkdirSync(DIR, { recursive: true });
for (const [st, list] of Object.entries(races)) { fs.writeFileSync(path.join(DIR, st + '.json.part'), JSON.stringify(list)); fs.renameSync(path.join(DIR, st + '.json.part'), path.join(DIR, st + '.json')); }
const out = { built: new Date().toISOString(), states, byPerson };
fs.writeFileSync(OUT + '.part', JSON.stringify(out)); fs.renameSync(OUT + '.part', OUT);
console.log(log.join('\n'));
console.log(Object.values(races).reduce((a, l) => a + l.length, 0), 'contests in', Object.keys(races).length, 'states;', matched, 'of', people.length, 'officeholders matched');
