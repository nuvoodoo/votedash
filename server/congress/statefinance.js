'use strict';
// Campaign money from each state's own campaign finance disclosures (built by tools/state/money/run.js):
// state-finance.json (agency and sources per state, each officeholder's filer records) and state-finance/{XX}.json
// (every filer record of that state, with every contributor). /state/{xx}/money, /state/{xx}/money/{n}, the Campaign
// money section of an officeholder's page and the top fundraisers on a state hub.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SP = require('./statepages');
const { esc, money, layout } = H;
const { S } = ST;

let F = { people: {}, states: {} }, DIR = null;
const cache = new Map();
function load() {
  const f = [path.join(D.dataDir, 'state-finance.json'), path.join(__dirname, 'data', 'state-finance.json')].find(x => fs.existsSync(x));
  F = f ? JSON.parse(fs.readFileSync(f, 'utf8')) : { people: {}, states: {} };
  DIR = f ? path.join(path.dirname(f), 'state-finance') : null; cache.clear();
}
load();
function filers(st) {
  if (cache.has(st)) { const v = cache.get(st); cache.delete(st); cache.set(st, v); return v; }
  const f = DIR && path.join(DIR, st + '.json'); if (!f || !fs.existsSync(f)) return null;
  const v = JSON.parse(fs.readFileSync(f, 'utf8')); cache.set(st, v); if (cache.size > 6) cache.delete(cache.keys().next().value); return v;
}
// one filer's full contributor and payee lists: its own gzip member in {ST}.detail.gz at f.at = [offset, length]
function detail(st, f) {
  if (!f.at || !DIR) return {};
  const fd = fs.openSync(path.join(DIR, st + '.detail.gz'), 'r');
  try { const b = Buffer.alloc(f.at[1]); fs.readSync(fd, b, 0, f.at[1], f.at[0]); return JSON.parse(require('zlib').gunzipSync(b).toString('utf8')); } finally { fs.closeSync(fd); }
}

const base = st => `/state/${st.toLowerCase()}`;
const titleCase = n => String(n).replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|[\s\-'(&/"])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (m, a) => 'Mc' + a.toUpperCase()).replace(/\b(Llc|Pac|Inc|Lp|Llp|Pc|Pllc|Usa|Afl|Cio|Seiu|Ibew|Uaw|Ufcw|Afscme|Nea|Aft|Ii|Iii|Iv)\b/g, s => s.toUpperCase());
// names filed in capitals are recased; names filed in mixed case are kept as filed
const nm = n => { const s = String(n || '').trim(); return s === s.toUpperCase() ? titleCase(s) : s; };
const day = iso => { const d = new Date(String(iso) + 'T12:00:00Z'); return iso && !isNaN(d) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''; };
const num = n => Number(n).toLocaleString('en-US');
const officeOf = (st, f) => /^(upper|lower|legislature)$/.test(f.office || '') ? ST.chamberName(st, f.office) : nm(f.office || f.type || '');
const KIND = { individual: 'Individuals', committee: 'PACs and committees', party: 'Party committees', self: 'The candidate', other: 'Other' };
const period = f => [f.cycle ? esc(f.cycle) : '', f.from && f.to ? `${day(f.from)} to ${day(f.to)}` : ''].filter(Boolean).join(', ');
const facts = f => [['Raised', f.raised], ['Spent', f.spent], ['Cash on hand', f.cash]].filter(([, v]) => v != null);
const issues = f => f && f.issues && f.issues.length ? `<ul class="st-iss">${f.issues.map(x => `<li>${esc(x.what)}: the agency's itemized records add up to ${num(x.ours)}; its stated figure is ${num(x.official)}.</li>`).join('')}</ul>` : '';

function summary(st, f, i, more = true, dt = f.ni ? detail(st, f) : {}) {
  const kt = f.kinds ? Object.values(f.kinds).reduce((a, v) => a + (v || 0), 0) : 0;
  const kinds = kt ? Object.entries(f.kinds).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]) : [];
  return `<h3>${esc(f.committee || f.name)}${f.cycle || f.from ? ` <small>${period(f)}</small>` : ''}</h3>
  ${facts(f).length ? `<ul class="st-fin">${facts(f).map(([l, v]) => `<li>${esc(l)} <b>${money(v)}</b></li>`).join('')}</ul>` : ''}
  ${kinds.length ? `<div class="poll"><ul class="poll-key">${kinds.map(([k, v]) => `<li>${esc(KIND[k] || k)} <b>${Math.round(v / kt * 100)}%</b></li>`).join('')}</ul></div>` : ''}
  ${f.top && f.top.length ? `<ol class="rank sm">${f.top.map(([n, v]) => `<li><span>${esc(nm(n))}</span><b class="amt">${money(v)}</b></li>`).join('')}</ol>` : ''}
  ${issues(dt)}
  ${more && (f.nc || f.np) ? `<p><a class="more" href="${base(st)}/money/${i}">All ${f.nc ? num(f.nc) + ' contributors' : ''}${f.nc && f.np ? ' and ' : ''}${f.np ? num(f.np) + ' payees' : ''}</a></p>` : ''}`;
}
const srcLine = (st, f) => { const s = F.states[st] || {}; return `<p class="poll-src">Reports filed with ${f && f.src && f.src.url ? `<a href="${esc(f.src.url)}" rel="noopener">${esc(s.authority || 'the state')}</a>` : esc(s.authority || 'the state')}.</p>`; };

function record(p) {
  const e = p && F.people[p.id]; if (!e) return '';
  const all = filers(e.st); if (!all) return '';
  const mine = e.f.map(i => [all[i], i]).filter(([f]) => f);
  if (!mine.length) return '';
  return `<section class="sec" id="money"><h2>Campaign money</h2>${mine.map(([f, i]) => summary(e.st, f, i)).join('')}${srcLine(e.st, mine[0][0])}</section>`;
}

function hubSection(st) {
  const g = S.byState[st]; if (!g) return '';
  const all = filers(st); if (!all) return '';
  const latest = new Map(); all.forEach((f, i) => { if (f.id && f.raised != null && !latest.has(f.id)) latest.set(f.id, [f, i]); });
  const rows = [...latest.values()].sort((a, b) => b[0].raised - a[0].raised).slice(0, 10);
  if (!rows.length) return '';
  return `<section id="money" class="sec"><h2><a href="${base(st)}/money">Campaign money</a></h2><ol class="rank">${rows.map(([f]) => { const p = S.byId.get(f.id); return `<li>${p ? `<a href="${SP.shref(p)}">${esc(p.name)}</a>` : esc(nm(f.name))} <small>${period(f)}</small><b class="amt">${money(f.raised)}</b></li>`; }).join('')}</ol><p><a class="more" href="${base(st)}/money">Every filer</a></p></section>`;
}

// every filer record of the state
function page(st, q) {
  const name = D.STATES[st], all = filers(st); if (!name || !all) return null;
  const cycles = [...new Set(all.map(f => f.cycle).filter(Boolean))];
  const cy = cycles.includes(q.get('cycle')) ? q.get('cycle') : null;
  const rows = all.map((f, i) => [f, i]).filter(([f]) => !cy || f.cycle === cy);
  const u = v => `${base(st)}/money${v ? '?cycle=' + encodeURIComponent(v) : ''}`;
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>${esc(name)} campaign money</h1>
  ${cycles.length > 1 ? `<div class="filters"><div class="seg sm" role="group" aria-label="Cycle"><a href="${u(null)}" aria-pressed="${!cy}">All</a>${cycles.map(c => `<a href="${u(c)}" aria-pressed="${c === cy}">${esc(c)}</a>`).join('')}</div></div>` : ''}
  <div class="tbl"><table class="mtable"><thead><tr><th>Candidate</th><th>Office</th><th>Period</th><th class="n">Raised</th><th class="n">Spent</th><th class="n">Cash on hand</th></tr></thead><tbody>${rows.map(([f, i]) => { const p = f.id && S.byId.get(f.id);
    return `<tr><td><a href="${base(st)}/money/${i}">${esc(p ? p.name : nm(f.name))}</a>${f.ni ? ' <small>discrepancy</small>' : ''}</td><td>${esc(officeOf(st, f))}${f.district ? ' ' + esc(f.district) : ''}</td><td>${period(f)}</td><td class="n">${f.raised != null ? money(f.raised) : ''}</td><td class="n">${f.spent != null ? money(f.spent) : ''}</td><td class="n">${f.cash != null ? money(f.cash) : ''}</td></tr>`; }).join('')}</tbody></table></div>
  ${srcLine(st)}${(F.states[st].sources || []).length ? `<p class="sub">Data: ${F.states[st].sources.map(x => `<a href="${esc(x.url)}" rel="noopener">${esc(x.label)}</a>`).join(', ')}.</p>` : ''}</div>`;
  return layout({ title: `${name} campaign money`, desc: `Every candidate committee's receipts, spending and cash on hand in ${name}, from the state's campaign finance disclosures.`, path: `${base(st)}/money`, body, active: '/states', sub: SP.sub(st, 'money') });
}

// one filer record: totals, every contributor and payee
function filer(st, n) {
  const name = D.STATES[st], all = filers(st), f = all && all[+n]; if (!name || !f) return null;
  const p = f.id && S.byId.get(f.id), who = p ? p.name : nm(f.name), dt = detail(st, f);
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a> / <a href="${base(st)}/money">Campaign money</a></p><h1>${p ? `<a href="${SP.shref(p)}">${esc(who)}</a>` : esc(who)}</h1>
  <p class="sub">${esc(officeOf(st, f))}${f.district ? ' ' + esc(f.district) : ''}${f.party ? ` · ${esc(f.party)}` : ''}</p>
  ${summary(st, f, +n, false, dt)}
  ${dt.contributors ? `<h2>Contributors</h2><div class="tbl"><table class="mtable"><thead><tr><th>Contributor</th><th>Location</th><th>Employer / occupation</th><th class="n">Gifts</th><th class="n">Total</th></tr></thead><tbody>${dt.contributors.map(c => `<tr><td>${esc(nm(c[0]))}</td><td>${esc(c[3] || '')}</td><td>${esc(c[4] || '')}</td><td class="n">${c[2] != null ? num(c[2]) : ''}</td><td class="n">${money(c[1])}</td></tr>`).join('')}</tbody></table></div>` : ''}
  ${dt.payees ? `<h2>Spending</h2><div class="tbl"><table class="mtable"><thead><tr><th>Paid to</th><th>Purpose</th><th class="n">Payments</th><th class="n">Total</th></tr></thead><tbody>${dt.payees.map(c => `<tr><td>${esc(nm(c[0]))}</td><td>${esc(c[3] || '')}</td><td class="n">${c[2] != null ? num(c[2]) : ''}</td><td class="n">${money(c[1])}</td></tr>`).join('')}</tbody></table></div>` : ''}
  ${srcLine(st, f)}</div>`;
  return layout({ title: `${who}: campaign money`, desc: `${who}'s campaign contributions and spending from ${name}'s campaign finance disclosures.`, path: `${base(st)}/money/${n}`, body, active: '/states', sub: SP.sub(st, 'money') });
}

const has = st => !!F.states[st];
module.exports = { load, record, hubSection, page, filer, has };
