'use strict';
// State election results, from each state's own official results files (built by tools/state/certified/run.js):
// state-elections.json (sources, discrepancies, the elections of each state, officeholder matches) and
// state-elections/{XX}.json (that state's contests, loaded on first use). /state/{xx}/elections and the Elections
// section of an officeholder's page.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SP = require('./statepages');
const Q = require('./statedb');
const { esc, layout } = H;
const { S, chamberName } = ST;

const E = { states: {}, byPerson: {}, db: null };
// state-elections.json and state-elections.db (built from its state-elections/ folder by tools/state/sqlite.js) come from the
// same place, whichever was built later (the data disk's nightly copy, or the one shipped with a newer deploy): the
// officeholder matches in the json are positions in that build's race lists
function load() {
  const [f, j = {}] = [path.join(D.dataDir, 'state-elections.json'), path.join(__dirname, 'data', 'state-elections.json')].filter(x => fs.existsSync(x) && fs.existsSync(path.join(path.dirname(x), 'state-elections.db')))
    .map(x => [x, JSON.parse(fs.readFileSync(x, 'utf8'))]).sort((a, b) => String(b[1].built).localeCompare(String(a[1].built)))[0] || [];
  E.states = j.states || {}; E.byPerson = j.byPerson || {};
  E.db = f ? path.join(path.dirname(f), 'state-elections.db') : null;
}
load();
const raceOf = r => JSON.parse(r.j);
// contests by position: Map position -> contest
const racesAt = (st, is) => new Map(is.length && E.db ? Q.all(E.db, 'SELECT i, j FROM races WHERE st = ? AND i IN (SELECT value FROM json_each(?))', st, JSON.stringify(is)).map(r => [r.i, raceOf(r)]) : []);
// who each matched candidate of the state is: 'race:candidate' -> officeholder
function whoIn(st) {
  const who = new Map();
  for (const [id, hits] of Object.entries(E.byPerson)) { const p = S.byId.get(id); if (!p || p.state !== st) continue; for (const [i, ci] of hits) who.set(i + ':' + ci, p); }
  return who;
}

const base = st => `/state/${st.toLowerCase()}`;
const PL = p => /^DEM/.test(p) ? 'D' : /^REP/.test(p) ? 'R' : /^LIB/.test(p) ? 'L' : /^IND/.test(p) ? 'I' : /^GREEN/.test(p) ? 'G' : /^NONPARTISAN/.test(p) ? '' : p ? 'O' : '';
const PNAME = { D: 'Democrat', R: 'Republican', L: 'Libertarian', I: 'Independent', G: 'Green', O: 'Other' };
const chip = p => { const l = PL(p); return l ? `<span class="pc p${l === 'G' || l === 'L' ? 'O' : l}" title="${esc(PNAME[l])}">${l}</span>` : ''; };
const titleCase = n => String(n).toLowerCase().replace(/(^|[\s\-'"(/])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (m, a) => 'Mc' + a.toUpperCase()).replace(/\b(Ii|Iii|Iv|Jr|Sr)\b/g, s => /^I/.test(s) ? s.toUpperCase() : s).replace(/\b(Of|And|The|For|To|In|At)\b/g, w => w.toLowerCase()).replace(/^./, c => c.toUpperCase());
const pct = (v, t) => t ? (v / t * 100).toFixed(1) + '%' : '';
const num = n => Number(n).toLocaleString('en-US');
// a discrepancy's side is a figure, a list of figures as published, or absent
const figure = v => typeof v === 'number' ? num(v) : v == null || v === 'missing' ? 'none' : esc(v);
const chamberOf =(st, o) => chamberName(st, o === 'u' ? 'upper' : o === 'l' ? 'lower' : 'legislature');
const raceOffice = (st, r) => ['u', 'l', 'j'].includes(r.o) ? chamberOf(st, r.o) : titleCase(r.office);
const ordn = n => n + (/1[123]$/.test(n) ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
const distWord = d => !d ? '' : /^\d+$/.test(d) ? `District ${d}` : titleCase(d).replace(/^(\d+) /, (m, n) => ordn(+n) + ' ');
const distKey = d => { const m = /^(\d+)\s+(.*)$/.exec(d || ''); return m ? m[2] + ' ' + m[1].padStart(4, '0') : String(d || '').padStart(8, '0'); };
const margin = r => r.c.length > 1 && r.tot ? (r.c[0][2] - r.c[1][2]) / r.tot : 1;
const elName = r => r.el || `${r.y} General Election`;
const tags = r => `${r.pr ? ` <small>${esc(titleCase(r.pr))} primary</small>` : ''}${r.sp ? ' <small>special</small>' : ''}${r.runoff ? ' <small>runoff</small>' : ''}${r.mag ? ` <small>${r.mag} seats</small>` : ''}${r.rcv ? ' <small>ranked choice, first-choice votes</small>' : ''}${r.st === 'unofficial' ? ' <small>unofficial</small>' : ''}`;
const SECTIONS = [['x', 'Statewide offices'], ['u', null], ['l', null], ['j', null], ['c', 'Judicial'], ['f', 'Federal offices'], ['b', 'Ballot questions'], ['k', 'Local offices']];

// ---------------- officeholder section ----------------
function record(p) {
  const hits = p && E.byPerson[p.id]; if (!hits || !hits.length) return '';
  if (!E.db) return '';
  const st = p.state, R = racesAt(st, [...new Set(hits.map(h => h[0]))]);
  const rows = hits.map(([i, ci]) => [R.get(i), i, ci]).filter(([r]) => r).sort((a, b) => b[0].y - a[0].y);
  return `<section class="sec" id="elections"><h2>Elections</h2>
  <div class="tbl"><table class="st-el"><thead><tr><th>Election</th><th>Office</th><th>Result</th><th class="n">Votes</th><th class="n">Share</th><th>Opponents</th></tr></thead><tbody>${rows.map(([r, i, ci]) => {
    const me = r.c[ci], others = r.c.filter((_, k) => k !== ci), decided = r.c.some(c => c[3]);
    return `<tr><td><a href="${base(st)}/elections?year=${r.y}&amp;el=${encodeURIComponent(elName(r))}#${r.o}-${encodeURIComponent(r.d || 'x')}">${esc(elName(r))}</a>${tags(r)}</td><td>${esc(raceOffice(st, r))}${r.d ? `, ${esc(distWord(r.d))}` : ''}</td><td>${decided ? `<em class="res ${me[3] ? 'ok' : 'no'}">${me[3] ? 'Won' : 'Lost'}</em>` : ''}</td><td class="n">${num(me[2])}</td><td class="n">${pct(me[2], r.tot)}</td><td>${others.length ? others.slice(0, 3).map(c => `${chip(c[1])} ${esc(titleCase(c[0]))} <small>${pct(c[2], r.tot)}</small>`).join(', ') : r.w ? '' : '<span class="muted">Unopposed</span>'}</td></tr>`;
  }).join('')}</tbody></table></div></section>`;
}

// ---------------- state results page ----------------
function page(st, q) {
  const name = D.STATES[st], meta = E.states[st]; if (!name || !meta || !E.db) return null;
  const years = Q.all(E.db, 'SELECT DISTINCT y FROM races WHERE st = ?', st).map(r => r.y).sort((a, b) => b - a); if (!years.length) return null;
  const y = years.includes(+q.get('year')) ? +q.get('year') : years[0];
  const els = Q.all(E.db, 'SELECT DISTINCT el FROM races WHERE st = ? AND y = ?', st, y).map(r => r.el).sort();
  // with several general elections in a year (a school board's, say), the one with the most contests opens
  const el = els.includes(q.get('el')) ? q.get('el') : (Q.all(E.db, 'SELECT el, COUNT(*) n FROM races WHERE st = ? AND y = ? GROUP BY el ORDER BY n DESC, el', st, y).map(r => r.el).sort((a, b) => /primary|runoff/i.test(a) - /primary|runoff/i.test(b)).find(e => /general/i.test(e)) || els[0]);
  const rows = Q.all(E.db, 'SELECT i, j FROM races WHERE st = ? AND y = ? AND el = ? ORDER BY i', st, y, el).map(r => [raceOf(r), r.i]);
  const R = { who: whoIn(st) };
  const qs = (k, v) => { const u = new URLSearchParams(q); if (v == null) u.delete(k); else u.set(k, v); if (k === 'year') u.delete('el'); const s = u.toString(); return `${base(st)}/elections${s ? '?' + s : ''}`; };
  const cand = (r, i, c) => { const p = R.who.get(i + ':' + r.c.indexOf(c)); return `${chip(c[1])} ${p ? `<a href="${SP.shref(p)}">${esc(p.name)}</a>` : esc(titleCase(c[0]))} <small>${num(c[2])} · ${pct(c[2], r.tot)}</small>`; };
  const raceRow = ([r, i]) => {
    const decided = r.c.some(c => c[3]);
    const first = decided ? r.c.filter(c => c[3]) : r.c.slice(0, r.o === 'b' ? r.c.length : 1), rest = r.c.filter(c => !first.includes(c));
    const label = r.o === 'b' ? titleCase(r.d || r.office) : ['u', 'l', 'j'].includes(r.o) ? distWord(r.d) : `${titleCase(r.office)}${r.d ? ', ' + distWord(r.d) : ''}`;
    return `<tr id="${r.o}-${encodeURIComponent(r.d || 'x')}"><td>${esc(label)}${tags(r)}</td><td>${first.map(c => cand(r, i, c)).join('<br>')}</td><td>${rest.length ? rest.map(c => cand(r, i, c)).join('<br>') : r.o === 'b' || r.w ? '' : '<span class="muted">Unopposed</span>'}</td><td class="n">${r.w ? num(r.w) : ''}</td><td class="n">${r.c.length > 1 && !r.mag && !r.rcv && r.o !== 'b' ? (margin(r) * 100).toFixed(1) : ''}</td></tr>`;
  };
  const table = (rs, o) => `<div class="tbl"><table class="st-el"><thead><tr><th>${o === 'b' ? 'Question' : 'Seat'}</th><th>${o === 'b' ? 'Choices' : rs.some(([r]) => r.c.some(c => c[3])) ? 'Won' : 'Leading'}</th><th>${o === 'b' ? '' : 'Others'}</th><th class="n">Write-ins</th><th class="n">${o === 'b' ? '' : 'Margin'}</th></tr></thead><tbody>${rs.map(raceRow).join('')}</tbody></table></div>`;
  const section = ([o, title]) => {
    let rs = rows.filter(([r]) => r.o === o); if (!rs.length) return '';
    if (['u', 'l', 'j'].includes(o)) rs = rs.sort((a, b) => distKey(a[0].d).localeCompare(distKey(b[0].d), 'en', { numeric: true }));
    const h = title || chamberOf(st, o);
    if (o === 'k') { const by = new Map(); for (const x of rs) { const k = x[0].jur || ''; (by.get(k) || by.set(k, []).get(k)).push(x); }
      return `<h2 id="sec-k">${esc(h)}</h2>${[...by].sort((a, b) => a[0].localeCompare(b[0])).map(([j, xs]) => `<h3>${esc(titleCase(j))}</h3>${table(xs, o)}`).join('')}`; }
    return `<h2 id="sec-${o}">${esc(h)}</h2>${table(rs, o)}`;
  };
  // the figures that disagree, once each; importers' own notes stay out of the page
  const iss = [...new Map(((meta.issues || {})[y] || []).filter(x => !x.text).map(x => [`${x.what}|${x.ours}|${x.official}`, x])).values()];
  const src = (meta.years || {})[y] || [];
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>${esc(name)} elections, ${y}</h1>
  <div class="filters"><div class="seg sm" role="group" aria-label="Year">${years.map(v => `<a href="${qs('year', String(v))}" aria-pressed="${v === y}">${v}</a>`).join('')}</div>
  ${els.length > 1 ? `<div class="seg sm" role="group" aria-label="Election">${els.map(e => `<a href="${qs('el', e)}" aria-pressed="${e === el}">${esc(e)}</a>`).join('')}</div>` : ''}</div>
  ${rows.some(([r]) => r.st === 'unofficial') ? `<p class="sub">${esc(meta.authority)} labels these results unofficial.</p>` : ''}
  ${SECTIONS.map(section).join('')}
  ${iss.length ? `<h2 id="discrepancies">Where the official figures disagree</h2><ul class="st-iss">${iss.map(x => `<li>${esc(x.what)}: the state's detailed results add up to ${figure(x.ours)}; its stated total is ${figure(x.official)}.</li>`).join('')}</ul>` : ''}
  ${src.length ? `<p class="sub">Official results from ${esc(meta.authority)}: ${src.map(x => `<a href="${esc(x.url)}" rel="noopener">${esc(x.label)}</a>`).join(', ')}.</p>` : ''}</div>`;
  return layout({ title: `${name} elections, ${y}`, desc: `${name} ${y} election results from the state's official files: statewide offices, the legislature, judicial, local races and ballot questions, with vote counts and shares.`, path: `${base(st)}/elections`, body, active: '/states', sub: SP.sub(st, 'elections') });
}

const has = st => !!(E.states[st] && E.db && Q.get(E.db, 'SELECT 1 x FROM races WHERE st = ? LIMIT 1', st));
module.exports = { load, record, page, has };
