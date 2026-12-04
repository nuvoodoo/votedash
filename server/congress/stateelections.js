'use strict';
// State election results (state-elections.json, built by tools/state/certified/run.js from each state's certified results): /state/{xx}/elections
// and the Elections section of an officeholder's page.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SP = require('./statepages');
const { esc, layout } = H;
const { S, chamberName } = ST;

const E = {};
function load() {
  const f = [path.join(D.dataDir, 'state-elections.json'), path.join(__dirname, 'data', 'state-elections.json')].find(x => fs.existsSync(x));
  const j = f ? JSON.parse(fs.readFileSync(f, 'utf8')) : { races: {}, byPerson: {}, years: [], sources: {} };
  // who each matched candidate is
  const whoAt = new Map();
  for (const [id, hits] of Object.entries(j.byPerson)) { const p = S.byId.get(id); if (!p) continue; for (const [i, ci] of hits) whoAt.set(p.state + ':' + i + ':' + ci, p); }
  Object.assign(E, { races: j.races, byPerson: j.byPerson, years: j.years || [], sources: j.sources || {}, whoAt });
}
load();

const base = st => `/state/${st.toLowerCase()}`;
const PL = p => /^DEM/.test(p) ? 'D' : /^REP/.test(p) ? 'R' : /^LIB/.test(p) ? 'L' : /^IND/.test(p) ? 'I' : /^GREEN/.test(p) ? 'G' : p ? 'O' : '';
const PNAME = { D: 'Democrat', R: 'Republican', L: 'Libertarian', I: 'Independent', G: 'Green', O: 'Other' };
const chip = p => { const l = PL(p); return l ? `<span class="pc p${l === 'G' || l === 'L' ? 'O' : l}" title="${esc(PNAME[l])}">${l}</span>` : ''; };
const titleCase = n => String(n).toLowerCase().replace(/(^|[\s\-'"(/])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (m, a) => 'Mc' + a.toUpperCase()).replace(/\b(Ii|Iii|Iv|Jr|Sr)\b/g, s => /^I/.test(s) ? s.toUpperCase() : s);
const pct = (v, t) => t ? (v / t * 100).toFixed(1) + '%' : '';
const raceOffice = (st, r) => r.o === 'x' ? titleCase(r.office).replace(/\bOf\b/g, 'of').replace(/\bAnd\b/g, 'and') : chamberName(st, r.o === 'u' ? 'upper' : r.o === 'l' ? 'lower' : 'legislature');
const ordn = n => n + (/1[123]$/.test(n) ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
const distWord = d => !d ? '' : /^\d+$/.test(d) ? `District ${d}` : titleCase(d).replace(/^(\d+) /, (m, n) => ordn(+n) + ' ').replace(/\b(And|Of|The)\b/g, w => w.toLowerCase());
// named districts (Massachusetts, New Hampshire, Vermont) sort by name, then number
const distKey = d => { const m = /^(\d+)\s+(.*)$/.exec(d || ''); return m ? m[2] + ' ' + m[1].padStart(4, '0') : String(d || '').padStart(8, '0'); };
const candName = (st, i, ci, c) => { const p = E.whoAt.get(st + ':' + i + ':' + ci); return p ? `<a href="${SP.shref(p)}">${esc(p.name)}</a>` : esc(titleCase(c[0])); };
const margin = r => r.c.length > 1 ? (r.c[0][2] - r.c[1][2]) / r.tot : 1;

// ---------------- officeholder section ----------------
function record(p) {
  const hits = p && E.byPerson[p.id]; if (!hits || !hits.length) return '';
  const st = p.state, list = E.races[st] || [];
  const rows = hits.map(([i, ci]) => [list[i], i, ci]).filter(([r]) => r).sort((a, b) => b[0].y - a[0].y);
  const won = rows.filter(([r, , ci]) => r.c[ci][3]).length;
  return `<section class="sec" id="elections"><h2>Elections</h2><p class="sub">${rows.length === 1 ? 'One general election' : `${rows.length} general elections`} since ${Math.min(...list.map(r => r.y))}${won === rows.length ? `, ${rows.length === 1 ? 'won' : 'all won'}` : `, ${won} won`}.</p>
  <div class="tbl"><table class="st-el"><thead><tr><th>Year</th><th>Office</th><th>Result</th><th class="n">Share</th><th>Opponents</th></tr></thead><tbody>${rows.map(([r, i, ci]) => {
    const me = r.c[ci], others = r.c.filter((_, k) => k !== ci);
    return `<tr><td><a href="${base(st)}/elections?year=${r.y}${r.o === 'x' ? '' : '&chamber=' + r.o}#${r.o}-${encodeURIComponent(r.d || 'x')}">${r.y}</a>${r.sp ? ' <small>special</small>' : ''}${r.runoff ? ' <small>runoff</small>' : ''}</td><td>${esc(raceOffice(st, r))}${r.d ? `, ${esc(distWord(r.d))}` : ''}</td><td><em class="res ${me[3] ? 'ok' : 'no'}">${me[3] ? 'Won' : 'Lost'}</em></td><td class="n">${pct(me[2], r.tot)}</td><td>${others.length ? others.slice(0, 3).map(c => `${chip(c[1])} ${esc(titleCase(c[0]))} <small>${pct(c[2], r.tot)}</small>`).join(', ') : '<span class="muted">Unopposed</span>'}</td></tr>`;
  }).join('')}</tbody></table></div></section>`;
}

// the certified results files the year's figures were summed from
const srcLine = (st, y) => { const s = E.sources[st], l = s && s.years && s.years[y]; return l && l.length ? `<p class="sub">Official results from ${esc(s.authority)}: ${l.map(x => `<a href="${esc(x.url)}" rel="noopener">${esc(x.label)}</a>`).join(', ')}.</p>` : ''; };

// ---------------- state results page ----------------
function page(st, q) {
  const list = E.races[st]; const name = D.STATES[st]; if (!list || !list.length || !name) return null;
  const years = [...new Set(list.map(r => r.y))].sort((a, b) => b - a);
  const y = years.includes(+q.get('year')) ? +q.get('year') : years[0];
  const inYear = list.map((r, i) => [r, i]).filter(([r]) => r.y === y);
  const chambers = ['u', 'l', 'j'].filter(o => inYear.some(([r]) => r.o === o));
  const ch = chambers.includes(q.get('chamber')) ? q.get('chamber') : null;
  const qs = (k, v) => { const u = new URLSearchParams(q); if (v == null) u.delete(k); else u.set(k, v); if (k === 'year') u.delete('chamber'); const s = u.toString(); return `${base(st)}/elections${s ? '?' + s : ''}`; };
  const exec = inYear.filter(([r]) => r.o === 'x');
  const raceRow = ([r, i]) => { const w = r.c.filter(c => c[3]), lose = r.c.filter(c => !c[3]); const m = margin(r);
    return `<tr id="${r.o}-${encodeURIComponent(r.d || 'x')}"><td>${esc(r.o === 'x' ? raceOffice(st, r) : distWord(r.d))}${r.sp ? ' <small>special</small>' : ''}${r.runoff ? ' <small>runoff</small>' : ''}${r.mag ? ` <small>${r.mag} seats</small>` : ''}${r.rcv ? ' <small>ranked choice, first-choice votes</small>' : ''}</td><td>${w.map(c => `${chip(c[1])} ${candName(st, i, r.c.indexOf(c), c)} <small>${pct(c[2], r.tot)}</small>`).join('<br>')}</td><td>${lose.length ? lose.slice(0, 3).map(c => `${chip(c[1])} ${esc(titleCase(c[0]))} <small>${pct(c[2], r.tot)}</small>`).join('<br>') : '<span class="muted">Unopposed</span>'}</td><td class="n">${r.c.length > 1 && !r.mag && !r.rcv ? (m * 100).toFixed(1) : ''}</td></tr>`; };
  const table = rows => `<div class="tbl"><table class="st-el"><thead><tr><th>Seat</th><th>Won</th><th>Lost</th><th class="n">Margin</th></tr></thead><tbody>${rows.map(raceRow).join('')}</tbody></table></div>`;
  const summary = o => {
    const rs = inYear.filter(([r]) => r.o === o).map(([r]) => r); const seats = {};
    for (const r of rs) for (const c of r.c) if (c[3]) { const l = PL(c[1]) || 'O'; seats[l] = (seats[l] || 0) + 1; }
    const close = rs.filter(r => r.c.length > 1 && !r.mag && !r.rcv && margin(r) < 0.05).length, unopp = rs.filter(r => r.c.length === 1).length;
    return `<p class="sub">${rs.length} contests. Seats won: ${Object.entries(seats).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${n} ${PNAME[l]}${n === 1 ? '' : 's'}`).join(', ')}. ${close} decided by under 5 points; ${unopp} unopposed.</p>`;
  };
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>${esc(name)} elections, ${y}</h1>
  <div class="filters"><div class="seg sm" role="group" aria-label="Year">${years.map(v => `<a href="${qs('year', String(v))}" aria-pressed="${v === y}">${v}</a>`).join('')}</div>
  ${chambers.length > 1 ? `<div class="seg sm" role="group" aria-label="Chamber">${[[null, 'All'], ...chambers.map(o => [o, chamberName(st, o === 'u' ? 'upper' : o === 'l' ? 'lower' : 'legislature')])].map(([v, l]) => `<a href="${qs('chamber', v)}" aria-pressed="${(ch || null) === v}">${esc(l)}</a>`).join('')}</div>` : ''}</div>
  ${exec.length && !ch ? `<h2>Statewide offices</h2>${table(exec)}` : ''}
  ${chambers.filter(o => !ch || o === ch).map(o => `<h2>${esc(chamberName(st, o === 'u' ? 'upper' : o === 'l' ? 'lower' : 'legislature'))}</h2>${summary(o)}${table(inYear.filter(([r]) => r.o === o).sort((a, b) => distKey(a[0].d).localeCompare(distKey(b[0].d), 'en', { numeric: true })))}`).join('')}
  ${!inYear.length ? '<p class="sub">No state contests on the ballot this year.</p>' : ''}${srcLine(st, y)}</div>`;
  return layout({ title: `${name} elections, ${y}`, desc: `${name} ${y} general election results for governor, statewide offices and the legislature, district by district, with vote shares and margins.`, path: `${base(st)}/elections`, body, active: '/states', sub: SP.sub(st, 'elections') });
}

const has = st => !!(E.races[st] && E.races[st].length);
module.exports = { load, record, page, has };
