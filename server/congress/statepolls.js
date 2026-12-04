'use strict';
// Polls of races for governor (state-polls.json, built by tools/state/polls.js from VoteHub, CC BY 4.0):
// the Polls section of a state hub and of a governor's page.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const { esc, date } = H;
const { S } = ST;

let P = { races: {} };
// the 2026 results for governor, as counted on and after election night (the site's own results snapshot)
let GOV = {};
function loadResults() {
  try { const j = JSON.parse(fs.readFileSync(path.join(__dirname, '../../archive/2026/api/snapshot.json'), 'utf8')); GOV = {}; for (const r of (Array.isArray(j.races) ? j.races : Object.values(j.races))) if (r.type === 'Governor' && r.cands) GOV[r.state] = r; } catch { GOV = {}; }
}
loadResults();
function load() {
  const f = [path.join(D.dataDir, 'state-polls.json'), path.join(__dirname, 'data', 'state-polls.json')].find(x => fs.existsSync(x));
  P = f ? JSON.parse(fs.readFileSync(f, 'utf8')) : { races: {} };
}
load();

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, '').trim();
// poll releases spell names loosely ("Maura Healy", "Michael Minogue"): same first initial, and last names equal or one letter apart
const lev1 = (a, b) => { if (a === b) return true; if (Math.abs(a.length - b.length) > 1 || a.length < 5) return false; let i = 0; while (a[i] === b[i]) i++; return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i); };
const same = (x, y) => { const a = norm(x).split(' '), b = norm(y).split(' '); return a[0][0] === b[0][0] && lev1(a[a.length - 1], b[b.length - 1]); };
const official = (st, y, name) => { const r = y === '2026' && GOV[st]; const c = r && r.cands.find(x => same(x.n, name)); return c || null; };// party of a named candidate, when that person holds a state office we list
function partyOf(st, name, y) {
  const n = norm(name);
  const c = official(st, y, name); if (c) return c.p;
  const g = S.byState[st]; if (!g) return null;
  const p = [...g.exec, ...g.leg].find(q => norm(q.name) === n);
  return p ? p.party : null;
}
const cls = pt => pt === 'D' ? 'dm' : pt === 'R' ? 'rp' : 'ns';
const POP = { lv: 'likely voters', rv: 'registered voters', a: 'adults' };
const DAY = 864e5;
const md = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const span = (s, e) => s && s !== e ? `${md(s)} to ${md(e)}, ${e.slice(0, 4)}` : date(e);

function race(st, y) {
  const list = (P.races[st] || {})[y]; if (!list || !list.length) return '';
  // the final stretch: public polls that ended within 30 days of the last one
  const pub = list.filter(p => !p.int);
  const last = pub.length ? Date.parse(pub[0].e) : 0;
  const fin = pub.filter(p => last - Date.parse(p.e) <= 30 * DAY);
  const tot = {}, cnt = {};
  for (const p of fin) for (const [c, v] of p.a) { tot[c] = (tot[c] || 0) + v; cnt[c] = (cnt[c] || 0) + 1; }
  const avg = Object.keys(tot).filter(c => cnt[c] >= Math.ceil(fin.length / 2)).map(c => [c, Math.round(tot[c] / cnt[c] * 10) / 10]).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const parts = avg.map(([c, v]) => ({ l: (official(st, y, c) || { n: c }).n, v, c: cls(partyOf(st, c, y)) }));
  const tsum = parts.reduce((a, x) => a + x.v, 0);
  const bar = parts.length >= 2 ? `<div class="poll"><div class="poll-bar" role="img" aria-label="${esc(parts.map(x => `${x.l} ${x.v}%`).join(', '))}">${parts.map(x => `<i class="${x.c}" style="width:${(x.v / Math.max(100, tsum) * 100).toFixed(1)}%"></i>`).join('')}</div>
    <ul class="poll-key">${parts.map(x => `<li><span class="k ${x.c}" aria-hidden="true"></span>${esc(x.l)} <b>${x.v}%</b></li>`).join('')}</ul></div>
    <p class="poll-src">Average of ${fin.length} public poll${fin.length === 1 ? '' : 's'} completed ${span(fin[fin.length - 1].e, fin[0].e)}.</p>` : '';
  const res = y === '2026' && GOV[st] && GOV[st].called ? GOV[st] : null;
  const top2 = res ? res.cands.filter(c => c.p !== 'O' || c.w).slice(0, 2) : [];
  const resLine = res && top2.length === 2 ? `<p class="poll-src"><b>Result:</b> ${top2.map(c => `${esc(c.n)} ${(+c.pc).toFixed(1)}%`).join(', ')}${(() => { const a1 = avg.find(([c]) => same(c, top2[0].n)), a2 = avg.find(([c]) => same(c, top2[1].n)); if (!a1 || !a2) return ''; const pm = a1[1] - a2[1], rm = top2[0].pc - top2[1].pc; return `. The polls had ${esc(pm >= 0 ? top2[0].n : top2[1].n)} ahead by ${Math.abs(pm).toFixed(1)} points; ${esc(top2[0].n)} won by ${rm.toFixed(1)}.`; })()}</p>` : '';
  const rows = list.slice(0, 25).map(p => `<tr><td>${p.url ? `<a href="${esc(p.url)}" rel="noopener">${esc(p.p)}</a>` : esc(p.p)}${p.sp.length ? ` <small>for ${esc(p.sp.join(', '))}</small>` : ''}${p.int ? ' <small>internal</small>' : ''}</td><td>${span(p.s, p.e)}</td><td class="n">${p.n ? `${p.n.toLocaleString('en-US')}${p.pop && POP[p.pop] ? ` <small>${POP[p.pop]}</small>` : ''}` : ''}</td><td>${p.a.slice(0, 3).map(([c, v]) => `${esc(c)} <b>${v}%</b>`).join(', ')}</td></tr>`).join('');
  return `<section class="sec" id="polls"><h2>Polls: ${y} race for ${st === 'DC' ? 'mayor' : 'governor'}</h2>
  ${bar}${resLine}
  <div class="tbl"><table class="poll-trend st-polls"><thead><tr><th>Pollster</th><th>Dates</th><th class="n">Sample</th><th>Candidates</th></tr></thead><tbody>${rows}</tbody></table></div>
  <p class="poll-src">${list.length > 25 ? `Latest 25 of ${list.length} polls. ` : ''}Poll data: <a href="https://votehub.com/polls" rel="noopener">VoteHub</a>, CC BY 4.0, with each poll's own release linked.</p></section>`;
}
// ---------------- governor job approval (Cooperative Election Study) ----------------
let A = { states: {} };
function loadApproval() {
  const f = path.join(__dirname, 'data', 'state-approval.json');
  A = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { states: {} };
}
loadApproval();
const lastName = s => norm(String(s).replace(/\s*\([^)]*\)\s*$/, '')).split(' ').filter(w => !/^(jr|sr|ii|iii|iv)$/.test(w)).pop();
function approval(p) {
  const rows = (A.states[p.state] || []).filter(r => lastName(r.gov) === lastName(p.name)); if (!rows.length) return '';
  const a = rows[0];
  const bar = [{ l: 'Approve', v: a.approve, c: 'yes' }, { l: 'Not sure', v: a.unsure, c: 'ns' }, { l: 'Disapprove', v: a.disapprove, c: 'no' }];
  return `<section class="sec" id="approval"><h2>Approval of Governor ${esc(p.name)}</h2>
  <div class="poll"><div class="poll-bar" role="img" aria-label="${esc(bar.map(x => `${x.l} ${x.v}%`).join(', '))}">${bar.filter(x => x.v > 0).map(x => `<i class="${x.c}" style="width:${x.v}%"></i>`).join('')}</div>
  <ul class="poll-key">${bar.map(x => `<li><span class="k ${x.c}" aria-hidden="true"></span>${x.l} <b>${x.v}%</b></li>`).join('')}</ul></div>
  <p class="poll-src"><a href="https://cces.gov.harvard.edu/" rel="noopener">Cooperative Election Study</a>, ${a.year} survey, ${a.n.toLocaleString('en-US')} respondents in ${esc(D.STATES[p.state])}, margin of error ±${a.moe} points.</p>
  ${rows.length > 1 ? `<div class="tbl"><table class="poll-trend"><thead><tr><th>Survey</th><th class="n">Approve</th><th class="n">Disapprove</th><th class="n">Not sure</th><th class="n">Respondents</th><th class="n">Margin</th></tr></thead><tbody>${rows.map(r => `<tr><td>${r.year}</td><td class="n">${r.approve}%</td><td class="n">${r.disapprove}%</td><td class="n">${r.unsure}%</td><td class="n">${r.n.toLocaleString('en-US')}</td><td class="n">±${r.moe}</td></tr>`).join('')}</tbody></table></div>` : ''}</section>`;
}

const latestYear = st => Object.keys(P.races[st] || {}).sort().pop();
const hubSection = st => { const y = latestYear(st); const g = S.byState[st]; const gov = g && g.exec.find(p => p.role === 'governor'); return (gov ? approval(gov) : '') + (y ? race(st, y) : ''); };
// a governor's page: job approval, then the latest race for the office
function record(p) {
  if (!p || p.role !== 'governor') return '';
  const y = latestYear(p.state); return approval(p) + (y ? race(p.state, y) : '');
}
const has = st => !!latestYear(st);
module.exports = { load, hubSection, record, has };
