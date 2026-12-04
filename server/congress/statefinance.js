'use strict';
// Campaign money of state officeholders (state-finance.json, built by tools/state/money/run.js from each state's own
// campaign finance disclosure data, every figure checked against a total the agency states): the Campaign money
// section of an officeholder's page and the top fundraisers on a state hub.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const { esc, money } = H;
const { S } = ST;

let F = { people: {}, states: {} };
function load() {
  const f = [path.join(D.dataDir, 'state-finance.json'), path.join(__dirname, 'data', 'state-finance.json')].find(x => fs.existsSync(x));
  F = f ? JSON.parse(fs.readFileSync(f, 'utf8')) : { people: {}, states: {} };
}
load();

const titleCase = n => String(n).replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|[\s\-'(&/"])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (m, a) => 'Mc' + a.toUpperCase()).replace(/\b(Llc|Pac|Inc|Lp|Llp|Pc|Pllc|Usa|Afl|Cio|Seiu|Ibew|Uaw|Ufcw|Afscme|Nea|Aft|Ii|Iii|Iv)\b/g, s => s.toUpperCase());
// names filed in capitals are recased; names filed in mixed case are kept as filed. "Last, First" reads as "First Last"
const nm = n => { const s = String(n).trim(); const t = s === s.toUpperCase() ? titleCase(s) : s; const m = /^([^,]+),\s*([^,]+)$/.exec(t); return m && !/\b(LLC|Inc|PAC|Committee|Association|Union|Corp)\b/i.test(t) ? `${m[2]} ${m[1]}` : t; };
const day = iso => { const d = new Date(iso + 'T12:00:00Z'); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
const KIND = { individual: 'Individuals', committee: 'PACs and committees', party: 'Party committees', self: 'The candidate', other: 'Other' };

function record(p) {
  const f = p && F.people[p.id]; if (!f) return '';
  const st = F.states[p.state] || {};
  const facts = [['Raised', f.raised], ['Spent', f.spent], ['Cash on hand', f.cash]].filter(([, v]) => v != null);
  const kt = f.kinds ? Object.values(f.kinds).reduce((a, v) => a + (v || 0), 0) : 0;
  const kinds = kt ? Object.entries(f.kinds).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]) : [];
  return `<section class="sec" id="money"><h2>Campaign money</h2>
  <p class="sub">${esc(f.committee || '')}${f.committee ? ', ' : ''}${day(f.from)} to ${day(f.to)}.</p>
  ${facts.length ? `<ul class="st-fin">${facts.map(([l, v]) => `<li>${esc(l)} <b>${money(v)}</b></li>`).join('')}</ul>` : ''}
  ${kinds.length ? `<div class="poll"><ul class="poll-key">${kinds.map(([k, v]) => `<li>${esc(KIND[k] || k)} <b>${Math.round(v / kt * 100)}%</b></li>`).join('')}</ul></div>` : ''}
  ${f.top && f.top.length ? `<h3>Top contributors</h3><ol class="rank sm">${f.top.map(([n, v]) => `<li><span>${esc(nm(n))}</span><b class="amt">${money(v)}</b></li>`).join('')}</ol>` : ''}
  <p class="poll-src">Reports filed with ${f.src && f.src.url ? `<a href="${esc(f.src.url)}" rel="noopener">${esc(st.authority || 'the state')}</a>` : esc(st.authority || 'the state')}.</p></section>`;
}

function hubSection(st) {
  const g = S.byState[st]; if (!g) return '';
  const rows = [...g.exec, ...g.leg].map(p => [p, F.people[p.id]]).filter(([, f]) => f && f.raised != null).sort((a, b) => b[1].raised - a[1].raised).slice(0, 10);
  if (rows.length < 3) return '';
  const s = F.states[st] || {};
  return `<section id="money" class="sec"><h2>Top fundraisers${s.cycle ? `, ${esc(s.cycle)}` : ''}</h2><ol class="rank">${rows.map(([p, f]) => `<li><a href="/state/${st.toLowerCase()}/${p.slug}">${esc(p.name)}</a><b class="amt">${money(f.raised)}</b></li>`).join('')}</ol></section>`;
}
const has = st => { const g = S.byState[st]; return !!g && [...g.exec, ...g.leg].some(p => F.people[p.id]); };
module.exports = { load, record, hubSection, has };
