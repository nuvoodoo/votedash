'use strict';
// How a state's government works: /state/{xx}/how-it-works. Researched facts per state (state-how.json, each
// fact sourced to the state constitution, the legislature, NCSL or the secretary of state), shown beside this
// term's live bill counts and the people in each office.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SB = require('./statebills');
const { esc, layout } = H;
const { S } = ST;

let HW = {};
function load() {
  const f = [path.join(D.dataDir, 'state-how.json'), path.join(__dirname, 'data', 'state-how.json')].find(x => fs.existsSync(x));
  HW = f ? JSON.parse(fs.readFileSync(f, 'utf8')).states || {} : {};
}
load();

const base = st => `/state/${st.toLowerCase()}`;
const num = n => Number(n).toLocaleString('en-US');
const yrs = n => n ? `${n} year${n === 1 ? '' : 's'}` : '';
const INIT = { none: 'No citizen initiative.', statutory: 'Citizens can propose laws.', constitutional: 'Citizens can propose constitutional amendments.', both: 'Citizens can propose laws and constitutional amendments.' };
const FT = { 'full-time': 'a full-time legislature', hybrid: 'a hybrid legislature, between full-time and part-time', 'part-time': 'a part-time, citizen legislature', 'full-time lite': 'what the National Conference of State Legislatures classes as a "full-time lite" legislature', 'part-time lite': 'what the National Conference of State Legislatures classes as a "part-time lite" legislature' };

function page(st) {
  const h = HW[st]; const name = D.STATES[st]; if (!h || !name) return null;
  const SP = require('./statepages');
  const g = S.byState[st] || { exec: [], leg: [] };
  const L = h.legislature || {}, B = h.bills || {}, X = h.executive || {}, Dm = h.direct || {};
  const exec = st === 'DC' ? 'Mayor' : 'Governor';
  const gov = g.exec.find(p => p.role === 'governor');
  // this term's bills, step by step
  const bl = SB.has && SB.has(st) ? SB.load(st) : null;
  const law = bl ? bl.bills.filter(b => !b.k.some(k => /resolution/.test(k))) : [];
  const bicam = (L.chambers || []).length > 1;
  const funnel = law.length ? [['Introduced', law.length], ...(bicam ? [['Passed a chamber', law.filter(b => b.status.step >= 2).length]] : []), [st === 'DC' ? 'Passed the Council' : 'Passed the legislature',law.filter(b => b.status.step >= 3).length], ...(bl.bills.some(b => b.status.k === 'law') ? [['Became law', law.filter(b => b.status.k === 'law').length]] : [])] : [];
  const chambers = (L.chambers || []).map(c => {
    const n = g.leg.filter(p => p.role === c.role || (c.role === 'legislature' && p.role === 'legislature')).length;
    return `<tr><th scope="row">${esc(c.name)}</th><td class="n">${c.seats ? num(c.seats) : ''}</td><td>${esc(yrs(c.termYears))}</td><td>${esc(c.termLimit || '')}</td><td>${esc(c.leader || '')}</td><td class="n">${n ? `<a href="${base(st)}#${c.role}">${num(n)}</a>` : ''}</td></tr>`;
  }).join('');
  const elected = (X.elected || []).filter(Boolean);
  const facts = [
    [`${exec}'s term`, [yrs(X.governorTermYears), X.governorTermLimit].filter(Boolean).join('. ')],
    ['Veto override', B.override],
    ['Line-item veto', B.lineItemVeto === true ? `Yes: the ${exec.toLowerCase()} can strike single items from spending bills.` : B.lineItemVeto === false ? 'No.' : null],
    [`${exec} acts on a bill`, B.governorDays],
    ['New laws take effect', B.effectiveDate],
    ['Succession', X.succession],
    ['Lieutenant governor', X.ltGovRunsWithGovernor === true ? 'Elected on a joint ticket with the governor.' : X.ltGovRunsWithGovernor === false && elected.some(e => /lieutenant/i.test(e)) ? 'Elected separately from the governor.' : null]
  ].filter(([, v]) => v);
  const direct = [['Ballot initiatives', INIT[Dm.initiative] || null], ['Referendum', Dm.referendum], ['Recall', Dm.recall], ['Amending the constitution', Dm.amend], ['Redistricting', h.redistricting], ['Elections', h.elections]].filter(([, v]) => v);
  const seatsList = (L.chambers || []).filter(c => c.seats).map(c => `${num(c.seats)} ${c.role === 'upper' ? 'senators' : c.role === 'lower' ? 'members of the ' + c.name : 'members'}`);
  const lede = [L.name && seatsList.length ? `The ${L.name.replace(/^The /, '')} has ${seatsList.join(' and ')}.` : '', FT[L.fullTime] ? `It is ${FT[L.fullTime]}.` : ''].filter(Boolean).join(' ');  const dl = l => `<dl class="st-how-dl">${l.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v).trim().replace(/^[a-z]/, c => c.toUpperCase()).replace(/([^.!?)])$/, '$1.'))}</dd>`).join('')}</dl>`;
  const body = `<div class="hw-hero"><div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>How ${esc(name)}'s government works</h1>
  <p class="lede">${esc(lede)}${gov ? ` ${esc(exec)}: <a href="${SP.shref(gov)}">${esc(gov.name)}</a>.` : ''}</p></div></div>
  <div class="wrap">
  <section class="sec" id="legislature"><h2>The legislature</h2>
  ${chambers ? `<div class="tbl"><table><thead><tr><th>Chamber</th><th class="n">Seats</th><th>Term</th><th>Term limit</th><th>Presiding officer</th><th class="n">Members now</th></tr></thead><tbody>${chambers}</tbody></table></div>` : ''}
  ${dl([['Sessions', L.sessions], ['Pay', L.pay]].filter(([, v]) => v))}</section>
  <section class="sec" id="bills"><h2>How a bill becomes law</h2>
  ${B.steps ? `<p>${esc(B.steps)}</p>` : ''}
  ${funnel.length ? `<h3>This term so far</h3><ul class="hw-funnel">${funnel.map(([l, n]) => `<li><span>${l}</span><i style="width:${Math.max(0.6, n / funnel[0][1] * 100).toFixed(2)}%"></i><b>${num(n)}</b></li>`).join('')}</ul><ul class="plain links"><li><a class="more" href="${base(st)}/tracker">Bill tracker</a></li><li><a class="more" href="${base(st)}/bills">All bills</a></li></ul>` : ''}
  ${dl(facts.filter(([k]) => /Veto|veto|acts on|take effect/.test(k)))}</section>
  <section class="sec" id="executive"><h2>The ${esc(exec.toLowerCase())} and statewide officials</h2>
  ${dl(facts.filter(([k]) => !/Veto|veto|acts on|take effect/.test(k)))}
  ${elected.length ? `<h3>Elected statewide</h3><ul class="names cols3">${elected.map(e => `<li>${esc(e)}</li>`).join('')}</ul><p><a class="more" href="${base(st)}#officials">Who holds each office</a></p>` : ''}</section>
  ${direct.length ? `<section class="sec" id="voters"><h2>Voters, elections and districts</h2>${dl(direct)}<p><a class="more" href="${base(st)}/elections">Election results</a></p></section>` : ''}
  ${(h.sources || []).length ? `<section class="sec"><h2>Sources</h2><ul class="plain">${h.sources.map(s => `<li><a href="${esc(s.url)}" rel="noopener">${esc(s.label)}</a></li>`).join('')}</ul></section>` : ''}
  </div>`;
  return layout({ title: `How ${name}'s government works`, desc: `The ${name} legislature, how a bill becomes law in ${name}, the ${exec.toLowerCase()}'s powers and term, ballot measures and redistricting.`, path: `${base(st)}/how-it-works`, body, active: '/states', sub: SP.sub(st, 'how') });
}
const has = st => !!HW[st];
module.exports = { load, page, has };
