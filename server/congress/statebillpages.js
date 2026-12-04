'use strict';
// State legislation pages: /state/{xx}/bills, /state/{xx}/bill/{session}/{bill}, /state/{xx}/votes,
// /state/{xx}/vote/{id}, plus the bills and votes sections of a legislator's page and the state hub.
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SB = require('./statebills');
const SP = require('./statepages');
const { esc, date, layout, PARTY } = H;
const { S, chamberName, memberTitle } = ST;

const base = st => `/state/${st.toLowerCase()}`;
const billHref = (st, b) => `${base(st)}/bill/${encodeURIComponent(b.sess.id)}/${b.slug}`;
const clip = (s, n) => !s ? '' : s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s;
const chWord = (st, c) => c === 'u' ? chamberName(st, 'upper') : c === 'l' ? chamberName(st, 'lower') : c === 'j' ? chamberName(st, 'legislature') : c === 'x' ? (st === 'DC' ? 'Mayor' : 'Governor') : '';
const OPT = { yes: 'Yes', no: 'No', abstain: 'Abstain', absent: 'Absent', excused: 'Excused', 'not voting': 'Not voting', paired: 'Paired', other: 'Did not vote' };
const optWord = o => OPT[o] || o.replace(/^\w/, c => c.toUpperCase());
const optCls = o => o === 'yes' ? 'vY' : o === 'no' ? 'vN' : o === 'abstain' ? 'vP' : 'v0';
const MISSED = new Set(['absent', 'excused', 'not voting', 'other']);
const OPT_ORDER = ['yes', 'no', 'abstain', 'paired', 'excused', 'absent', 'not voting', 'other'];
const optRank = o => { const i = OPT_ORDER.indexOf(o); return i < 0 ? 50 : i; };
const passed = v => /^pass/i.test(v.r);
const tallyOf = v => `${v.c.yes || 0}-${v.c.no || 0}`;
const qsFor = (path, q) => (k, val) => { const u = new URLSearchParams(q); if (val == null) u.delete(k); else u.set(k, val); u.delete('page'); const s = u.toString(); return path + (s ? '?' + s : ''); };
function pager(path, page, pages) {
  if (pages <= 1) return '';
  const u = n => `${path}${path.includes('?') ? '&' : '?'}page=${n}`;
  return `<nav class="pager" aria-label="Pages">${page > 1 ? `<a href="${u(page - 1)}">Newer</a>` : '<span></span>'}<span>Page ${page} of ${pages}</span>${page < pages ? `<a href="${u(page + 1)}">Older</a>` : '<span></span>'}</nav>`;
}
const seg = (label, opts, cur, qs, key) => `<div class="seg sm" role="group" aria-label="${label}">${opts.map(([v, l]) => `<a href="${qs(key, v)}" aria-pressed="${(cur || null) === v}">${esc(l)}</a>`).join('')}</div>`;
const bicameral = g => g.bills.some(b => b.ch === 'u') && g.bills.some(b => b.ch === 'l');
const sponsorName = (s) => { const p = s[0] && S.byId.get(s[0]); return p ? `<a href="${SP.shref(p)}">${esc(p.name)}</a>` : esc(s[1]); };
const primaries = b => b.sp.filter(s => s[2]);
const voteTitle = (g, v) => { const b = v.b != null ? g.bills[v.b] : null; return b ? `${b.n}: ${clip(b.t, 110)}` : clip(v.m, 120) || 'Roll call'; };

// ---------------- progress track ----------------
function track(st, b) {
  const one = b.ch === 'j' || st === 'NE' || st === 'DC';
  const res = b.k.some(k => /resolution/.test(k));
  const first = chWord(st, b.ch), second = chWord(st, b.ch === 'u' ? 'l' : 'u');
  let steps = res ? [[0, 'Introduced'], [1, 'In committee'], [3, 'Adopted']]
    : one ? [[0, 'Introduced'], [1, 'In committee'], [3, 'Passed'], [4, st === 'DC' ? 'To the Mayor' : 'To the Governor'], [5, 'Became law']]
    : [[0, 'Introduced'], [1, 'In committee'], [2, first ? `Passed the ${first}` : 'Passed one chamber'], [3, second ? `Passed the ${second}` : 'Passed both chambers'], [4, 'To the Governor'], [5, 'Became law']];
  const s = b.status; const at = res && s.step >= 3 ? 3 : s.step;
  return `<ol class="track" aria-label="Progress of ${esc(b.n)}">${steps.map(([n, l]) => `<li class="${n < at ? 'done' : n === at ? (s.k === 'vetoed' || s.k === 'failed' ? 'stop' : 'now') : ''}"><span>${esc(n === at && s.k === 'vetoed' ? 'Vetoed' : n === at && s.k === 'failed' ? 'Failed' : n === at && s.k === 'law' && res ? 'Adopted' : l)}</span></li>`).join('')}</ol>`;
}

// ---------------- lists ----------------
function billRow(st, b, extra = '') {
  const sp = primaries(b)[0];
  return `<li><a href="${billHref(st, b)}"><span class="rr-meta"><span class="st-bs s-${b.status.k}">${esc(b.status.label)}</span> ${esc(b.n)}${b.la ? `, ${date(b.la)}` : ''}</span><b>${esc(clip(b.t, 200))}</b><span class="rr-q">${sp ? `${esc(sp[1])}${primaries(b).length > 1 ? ' and others' : ''}. ` : ''}${esc(clip(b.lad || '', 160))}${extra}</span></a></li>`;
}
function voteRow(st, g, v, opt) {
  const tot = (v.c.yes || 0) + (v.c.no || 0) || 1;
  return `<li><a href="${base(st)}/vote/${v.id}"><span class="rr-meta">${opt ? `<span class="vc ${optCls(opt)}">${esc(optWord(opt))}</span> ` : ''}${esc(chWord(st, v.ch))}${v.d ? `, ${date(v.d)}` : ''}</span><b>${esc(voteTitle(g, v))}</b><span class="rr-q">${esc(clip(v.m, 140))}. <em class="res ${passed(v) ? 'ok' : 'no'}">${passed(v) ? 'Passed' : 'Failed'}</em> ${tallyOf(v)}</span><span class="bar" aria-hidden="true"><i class="vY" style="width:${((v.c.yes || 0) / tot * 100).toFixed(1)}%"></i><i class="vN" style="width:${((v.c.no || 0) / tot * 100).toFixed(1)}%"></i></span></a></li>`;
}

const isRes = b => b.k.some(k => /resolution/.test(k));
const STAGES = { introduced: 'Introduced', committee: 'In committee', 'passed-one': 'Passed one chamber', passed: 'Passed the legislature', governor: 'Awaiting the Governor', law: 'Became law', failed: 'Failed a floor vote', vetoed: 'Vetoed' };
function bills(st, q) {
  const g = SB.load(st); if (!g) return null;
  const path = `${base(st)}/bills`, qs = qsFor(path, q), page = Math.max(1, +q.get('page') || 1);
  const sess = q.get('session'), status = q.get('status'), ch = q.get('chamber'), text = (q.get('q') || '').trim(), spSlug = q.get('sponsor');
  const sponsor = spSlug && S.bySlug.get(st + '/' + spSlug);
  let list = g.bills;
  if (sponsor) list = list.filter(b => b.sp.some(s => s[0] === sponsor.id));
  if (sess) list = list.filter(b => b.sess.id === sess);
  if (status === 'law') list = list.filter(b => b.status.k === 'law');
  else if (status === 'passed') list = list.filter(b => b.status.step >= 3 && b.status.k !== 'vetoed');
  else if (status === 'vetoed') list = list.filter(b => b.status.k === 'vetoed');
  const at = q.get('at'); if (at && STAGES[at]) list = list.filter(b => b.status.k === at && !isRes(b));
  if (ch === 'u' || ch === 'l') list = list.filter(b => b.ch === ch);
  if (text) {
    const terms = D.norm(text).split(' ').filter(Boolean), num = text.toLowerCase().replace(/[^a-z0-9]/g, '');
    list = list.filter(b => { const k = D.norm(b.n + ' ' + b.n.replace(/\s+/g, '') + ' ' + b.t); return terms.every(t => k.includes(t)); });
    // an exact bill number comes first
    const exact = b => b.n.toLowerCase().replace(/[^a-z0-9]/g, '') === num;
    list = [...list.filter(exact), ...list.filter(b => !exact(b))];
  }
  const per = 40, pages = Math.ceil(list.length / per);
  const sessions = g.sessions.filter(s => g.bills.some(b => b.sess === s));
  const name = D.STATES[st];
  const body = `<div class="wrap narrow"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>${sponsor ? `Bills sponsored by ${esc(sponsor.name)}` : at && STAGES[at] ? `${esc(name)} bills: ${esc(STAGES[at].toLowerCase())}` : `${esc(name)} bills`}</h1>
  <form class="st-find" action="${path}" method="get" role="search">${[...q].filter(([k]) => !['q', 'page'].includes(k)).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}<label class="vh" for="bq">Search bills</label><input id="bq" name="q" type="search" value="${esc(text)}" placeholder="Bill number or words in the title"><button class="btn">Search</button></form>
  <div class="filters">${sessions.length > 1 ? seg('Session', [[null, 'All Sessions'], ...sessions.map(s => [s.id, s.name.replace(/ Regular Session$/, '')])], sess, qs, 'session') : ''}
  ${seg('Status', [[null, 'All Bills'], ['passed', 'Passed'], ['law', 'Became Law'], ['vetoed', 'Vetoed']], status, qs, 'status')}
  ${bicameral(g) ? seg('Chamber', [[null, 'Both Chambers'], ['u', chamberName(st, 'upper')], ['l', chamberName(st, 'lower')]], ch, qs, 'chamber') : ''}</div>
  <p class="sub">${list.length.toLocaleString('en-US')} bill${list.length === 1 ? '' : 's'}, latest action first.${sponsor ? ` <a href="${path}">All ${esc(name)} bills</a>` : ''}</p>
  ${list.length ? `<ol class="rolls st-blist">${list.slice((page - 1) * per, page * per).map(b => billRow(st, b)).join('')}</ol>` : ''}${pager(qs('page', null), page, pages)}</div>`;
  return layout({ title: sponsor ? `Bills sponsored by ${sponsor.name}` : `${name} bills`, desc: `Every bill in the ${name} ${chamberName(st, bicameral(g) ? 'legislature' : 'legislature')} this term: status, sponsors, actions and roll call votes.`, path, body, active: '/states', sub: SP.sub(st, 'bills') });
}

function bill(st, sessId, slug) {
  const g = SB.load(st); if (!g) return null;
  const b = g.byKey.get(sessId + '/' + slug); if (!b) return null;
  const prim = primaries(b), co = b.sp.filter(s => !s[2]);
  const primPeople = prim.map(s => [s, s[0] && S.byId.get(s[0])]);
  const votes = b.v.map(i => g.votes[i]);
  const acts = [...b.a].reverse();
  const os = `https://openstates.org/${st.toLowerCase()}/bills/${encodeURIComponent(b.sess.id)}/${encodeURIComponent(b.n.replace(/\s+/g, ''))}/`;
  const body = `<div class="wrap narrow"><p class="crumb"><a href="${base(st)}">${esc(D.STATES[st])}</a> <a href="${base(st)}/bills?session=${encodeURIComponent(b.sess.id)}">${esc(b.sess.name)}</a></p>
  <h1>${esc(b.n)}: ${esc(clip(b.t, 240))}</h1>
  ${b.t.length > 240 ? `<p class="lede">${esc(b.t)}</p>` : ''}
  ${track(st, b)}
  <p>${b.fa ? `Introduced ${date(b.fa)}${b.ch ? ` in the ${esc(chWord(st, b.ch))}` : ''}. ` : ''}${b.la ? `Latest action ${date(b.la)}: ${esc(b.lad || '')}` : ''}</p>
  ${b.abs ? `<h2>Summary</h2><p>${esc(b.abs)}</p>` : ''}
  ${prim.length ? `<h2>Sponsor${prim.length === 1 ? '' : 's'}</h2><ul class="cards">${primPeople.map(([s, p]) => `<li>${p ? SP.stateLink(p) : `<span class="who"><span><b>${esc(s[1])}</b></span></span>`}</li>`).join('')}</ul>` : ''}
  ${co.length ? `<h2>Cosponsors <span class="cnt">${co.length}</span></h2><ul class="names cols3">${co.map(s => `<li>${sponsorName(s)}</li>`).join('')}</ul>` : ''}
  ${votes.length ? `<h2>Roll call votes</h2><ol class="rolls">${votes.map(v => voteRow(st, g, v)).join('')}</ol>` : ''}
  ${acts.length ? `<h2>Actions</h2><div class="tbl"><table class="st-acts"><thead><tr><th>Date</th><th>Where</th><th>Action</th></tr></thead><tbody>${acts.map(a => `<tr><td>${a[0] ? date(a[0]) : ''}</td><td>${esc(chWord(st, a[2]))}</td><td>${esc(a[1])}</td></tr>`).join('')}</tbody></table></div>` : ''}
  <p><a class="btn" href="${esc(os)}" rel="noopener">${esc(b.n)} on Open States</a></p></div>`;
  return layout({ title: `${D.STATES[st]} ${b.n}: ${clip(b.t, 90)}`, desc: clip(`${D.STATES[st]} ${b.n} (${b.sess.name}), ${b.t}. ${b.status.label}. Sponsors, actions and roll call votes.`, 300), path: billHref(st, b), body, active: '/states', sub: SP.sub(st, 'bills') });
}

function votes(st, q) {
  const g = SB.load(st); if (!g) return null;
  const path = `${base(st)}/votes`, qs = qsFor(path, q), page = Math.max(1, +q.get('page') || 1);
  const ch = q.get('chamber'), mSlug = q.get('member');
  const member = mSlug && S.bySlug.get(st + '/' + mSlug);
  let list = member ? SB.votesOf(g, member.id) : g.votes.map(v => [v, null]);
  if (ch === 'u' || ch === 'l') list = list.filter(([v]) => v.ch === ch);
  if (q.get('result') === 'fail') list = list.filter(([v]) => !passed(v));
  const per = 40, pages = Math.ceil(list.length / per);
  const name = D.STATES[st];
  const chambers = [...new Set(g.votes.map(v => v.ch))].filter(c => c === 'u' || c === 'l');
  const body = `<div class="wrap narrow"><p class="crumb"><a href="${base(st)}">${esc(name)}</a>${member ? ` <a href="${SP.shref(member)}">${esc(member.name)}</a>` : ''}</p><h1>${member ? `How ${esc(member.name)} voted` : `${esc(name)} roll call votes`}</h1>
  <div class="filters">${!member && chambers.length > 1 ? seg('Chamber', [[null, 'Both Chambers'], ['u', chamberName(st, 'upper')], ['l', chamberName(st, 'lower')]], ch, qs, 'chamber') : ''}
  ${seg('Result', [[null, 'All Votes'], ['fail', 'Failed']], q.get('result'), qs, 'result')}</div>
  <p class="sub">${list.length.toLocaleString('en-US')} roll call${list.length === 1 ? '' : 's'} this term, newest first.${member ? ` <a href="${path}">All ${esc(name)} roll calls</a>` : ''}</p>
  ${list.length ? `<ol class="rolls">${list.slice((page - 1) * per, page * per).map(([v, o]) => voteRow(st, g, v, o)).join('')}</ol>` : ''}${pager(qs('page', null), page, pages)}</div>`;
  return layout({ title: member ? `How ${member.name} voted` : `${name} roll call votes`, desc: member ? `Every roll call vote ${member.name} cast in the ${name} legislature this term.` : `Every recorded roll call vote in the ${name} legislature this term, with results and how each member voted.`, path, body, active: '/states', sub: SP.sub(st, 'votes') });
}

function vote(st, id) {
  const g = SB.load(st); if (!g) return null;
  const v = g.voteById.get(id); if (!v) return null;
  const b = v.b != null ? g.bills[v.b] : null;
  const opts = Object.keys(v.p).sort((a, c) => optRank(a) - optRank(c));
  const party = w => w && w.party ? (w.party === 'D' || w.party === 'R' || w.party === 'I' ? w.party : 'O') : '?';
  const parties = ['D', 'R', 'I', 'O', '?'].filter(pt => opts.some(o => v.p[o].some(i => party(g.who[i]) === pt)));
  const ptName = pt => pt === '?' ? 'Not matched' : pt === 'O' ? 'Other' : PARTY[pt] + 's';
  const counts = Object.entries(v.c).filter(([, n]) => n).sort((a, c) => optRank(a[0]) - optRank(c[0])).map(([o, n]) => `${n} ${optWord(o).toLowerCase()}`).join(', ');
  const nameOf = i => { const w = g.who[i]; return w && w.slug ? `<a href="${SP.shref(w)}">${esc(w.name)}</a>${w.district ? ` <small>${esc(w.party || '')}${w.district ? ', ' + esc(w.district) : ''}</small>` : ''}` : esc(w ? w.name : (g.people[i] || '').replace(/^=/, '')); };
  const sortName = i => { const w = g.who[i]; return (w && (w.last || w.name)) || g.people[i] || ''; };
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(D.STATES[st])}</a> <a href="${base(st)}/votes">Roll call votes</a></p>
  <h1>${esc(voteTitle(g, v))}</h1>
  <p class="lede">${esc(v.m)}. ${esc(chWord(st, v.ch))}${v.d ? `, ${date(v.d, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}` : ''}.</p>
  <p class="verdict"><b class="res ${passed(v) ? 'ok' : 'no'}">${passed(v) ? 'Passed' : 'Failed'}</b> <span>${esc(counts)}.</span></p>
  <div class="cols"><div class="col-main">
  ${opts.length ? `<h2>How every member voted</h2><div class="vgroups">${opts.map(o => `<details${o === 'yes' || o === 'no' ? ' open' : ''}><summary>${esc(optWord(o))} <span class="cnt">${v.p[o].length}</span></summary><ul class="names cols3">${[...v.p[o]].sort((a, c) => sortName(a).localeCompare(sortName(c))).map(i => `<li>${nameOf(i)}</li>`).join('')}</ul></details>`).join('')}</div>` : '<p class="sub">The legislature published totals only for this vote.</p>'}
  </div><aside class="col-side">${opts.length && parties.length ? `<div class="tbl"><table><thead><tr><th>Party</th>${opts.map(o => `<th class="n">${esc(optWord(o))}</th>`).join('')}</tr></thead><tbody>${parties.map(pt => `<tr><td>${pt === 'D' || pt === 'R' || pt === 'I' ? `<span class="pc p${pt}">${pt}</span> ` : ''}${esc(ptName(pt))}</td>${opts.map(o => `<td class="n">${v.p[o].filter(i => party(g.who[i]) === pt).length}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
  ${b ? `<h2>The bill</h2><p><a href="${billHref(st, b)}">${esc(b.n)}</a>: ${esc(clip(b.t, 300))}</p><p class="sub">${esc(b.status.label)}${b.la ? `. Latest action ${date(b.la)}: ${esc(b.lad || '')}` : ''}</p>` : ''}</aside></div></div>`;
  return layout({ title: `${voteTitle(g, v)}: ${D.STATES[st]} ${chWord(st, v.ch)} vote`, desc: clip(`${D.STATES[st]} ${chWord(st, v.ch)} roll call${v.d ? ' on ' + date(v.d) : ''}: ${v.m}, ${passed(v) ? 'passed' : 'failed'} ${tallyOf(v)}. How every member voted.`, 300), path: `${base(st)}/vote/${v.id}`, body, active: '/states', sub: SP.sub(st, 'votes') });
}

// ---------------- a legislator's record ----------------
function record(p) {
  if (!p || p.kind !== 'leg') return '';
  const g = SB.load(p.state); if (!g) return '';
  const st = p.state, out = [];
  const spon = SB.sponsoredBy(g, p.id);
  const prim = spon.filter(b => b.sp.some(s => s[0] === p.id && s[2]));
  if (spon.length) {
    const law = prim.filter(b => b.status.k === 'law').length;
    out.push(`<section class="sec" id="bills"><h2>Bills</h2><p class="sub">Sponsored ${prim.length.toLocaleString('en-US')} bill${prim.length === 1 ? '' : 's'} this term${law ? `, ${law} signed into law or adopted` : ''}, and cosponsored ${(spon.length - prim.length).toLocaleString('en-US')}.</p>
    ${prim.length ? `<ol class="rolls st-blist">${prim.slice(0, 8).map(b => billRow(st, b)).join('')}</ol>` : ''}
    <p><a class="more" href="${base(st)}/bills?sponsor=${p.slug}">All ${spon.length.toLocaleString('en-US')} bills</a></p></section>`);
  }
  const vs = SB.votesOf(g, p.id);
  if (vs.length) {
    const missed = vs.filter(([, o]) => MISSED.has(o)).length;
    out.push(`<section class="sec" id="votes"><h2>Votes</h2><p class="sub">${vs.length.toLocaleString('en-US')} recorded roll calls this term${missed ? `; absent or not voting on ${missed.toLocaleString('en-US')} (${Math.round(missed / vs.length * 100) || '<1'}%)` : ', with none missed'}.</p>
    <ul class="vlist">${vs.slice(0, 10).map(([v, o]) => `<li><span class="vc ${optCls(o)}">${esc(optWord(o))}</span><a href="${base(st)}/vote/${v.id}"><b>${esc(voteTitle(g, v))}</b><small>${esc(clip(v.m, 120))}, ${v.d ? date(v.d) : ''}. ${passed(v) ? 'Passed' : 'Failed'} ${tallyOf(v)}</small></a></li>`).join('')}</ul>
    <p><a class="more" href="${base(st)}/votes?member=${p.slug}">All ${vs.length.toLocaleString('en-US')} votes</a></p></section>`);
  }
  return out.join('');
}

// ---------------- bill tracker: how far this term's bills have gone ----------------
function tracker(st, q) {
  const g = SB.load(st); if (!g) return null;
  const name = D.STATES[st], exec = st === 'DC' ? 'Mayor' : 'Governor';
  const one = !bicameral(g);
  const sessions = g.sessions.filter(s => g.bills.some(b => b.sess === s));
  const sess = sessions.some(s => s.id === q.get('session')) ? q.get('session') : null;
  const ch = !one && (q.get('chamber') === 'u' || q.get('chamber') === 'l') ? q.get('chamber') : null;
  const list = g.bills.filter(b => !isRes(b) && (!sess || b.sess.id === sess) && (!ch || b.ch === ch));
  if (!list.length && !sess && !ch) return null;
  const steps = [
    ['introduced', 0, 'Introduced'], ['committee', 1, 'Committee'],
    ...(one ? [] : [['passed-one', 2, 'One chamber']]),
    ['passed', 3, one ? 'Passed' : 'Both chambers'],
    // a legislature whose feed never records what the executive did with a bill (Puerto Rico) stops at passage
    ...(g.bills.some(b => b.status.k === 'law') ? [['governor', 4, exec], ['law', 5, 'Law']] : [])];
  const at = {}; for (const b of list) at[b.status.k] = (at[b.status.k] || 0) + 1;
  const reached = steps.map(([, n]) => list.filter(b => b.status.step >= n).length);
  const total = list.length || 1;
  const link = (k, extra = {}) => { const u = new URLSearchParams(); if (sess) u.set('session', sess); if (ch) u.set('chamber', ch); u.set('at', k); for (const [a, v] of Object.entries(extra)) u.set(a, v); return `${base(st)}/bills?${u}`; };
  const qs = qsFor(`${base(st)}/tracker`, q);
  const W = 1100, gap = 34, n = steps.length, cw = (W - gap * (n - 1)) / n, top = 30, bh = 128;
  const side = [['failed', 1, 'Failed a floor vote'], ['vetoed', n - 2, 'Vetoed']].filter(([k]) => at[k]);
  let svg = `<svg class="flow" viewBox="0 0 ${W} ${top + bh + 60 + (side.length ? 110 : 0)}" role="img" aria-label="How far the ${list.length.toLocaleString('en-US')} bills in the ${esc(name)} legislature have gone">
    <defs><marker id="fa" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" class="fl-ah"/></marker><marker id="fk" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" class="fl-ahk"/></marker></defs>`;
  steps.forEach(([k, , short], i) => {
    const x = i * (cw + gap), v = reached[i], stay = at[k] || 0, share = v / total;
    if (i > 0) { const pv = reached[i - 1], pct = pv ? v / pv * 100 : 0;
      svg += `<g class="fl-conv"><line x1="${x - gap + 2}" y1="${top + bh / 2}" x2="${x - 3}" y2="${top + bh / 2}" marker-end="url(#fa)"/><text x="${x - gap / 2}" y="${top + bh / 2 - 9}" text-anchor="middle">${pct < 1 && pct > 0 ? '<1' : Math.round(pct)}%</text></g>`; }
    svg += `<a href="${link(k)}" class="fl-step"><title>${esc(short)}: ${v.toLocaleString('en-US')} reached this step, ${stay.toLocaleString('en-US')} are here now</title>
      <rect class="fl-box" x="${x}" y="${top}" width="${cw}" height="${bh}" rx="8"/>
      <text class="fl-name" x="${x + 12}" y="${top + 24}">${esc(short)}</text>
      <text class="fl-num" x="${x + 12}" y="${top + 58}">${v.toLocaleString('en-US')}</text>
      <rect class="fl-track" x="${x + 12}" y="${top + 74}" width="${cw - 24}" height="6" rx="3"/><rect class="fl-bar" x="${x + 12}" y="${top + 74}" width="${Math.max(3, (cw - 24) * share).toFixed(1)}" height="6" rx="3"/>
      <text class="fl-pct" x="${x + 12}" y="${top + 98}">${share < 0.001 ? '<0.1' : (share * 100).toFixed(share < 0.1 ? 1 : 0)}% of all</text>
      <text class="fl-stay" x="${x + 12}" y="${top + bh + 24}">${stay.toLocaleString('en-US')} here now</text></a>`;
  });
  side.forEach(([k, from, label]) => {
    const fx = from * (cw + gap) + cw / 2, y = top + bh + 50, w = cw + 30, x = Math.min(W - w, fx - w / 2 + 40);
    svg += `<g class="fl-kconv"><path d="M${fx},${top + bh + 32} L${fx},${y - 3}" marker-end="url(#fk)"/></g>
      <a href="${link(k)}" class="fl-step fl-side"><title>${label}: ${at[k]}</title><rect class="fl-kbox" x="${x}" y="${y}" width="${w}" height="54" rx="8"/><text class="fl-kname" x="${x + 12}" y="${y + 22}">${label}</text><text class="fl-knum" x="${x + 12}" y="${y + 44}">${at[k].toLocaleString('en-US')} bills</text></a>`;
  });
  svg += '</svg>';
  const help = [
    ['introduced', 'Introduced', `A legislator files the bill and it gets a number.`],
    ['committee', 'In committee', `The bill is referred to a committee that covers its subject. Committees hold hearings and vote on whether to send it to the floor. Most bills stop here.`],
    ...(one ? [] : [['passed-one', 'Passed one chamber', `The full ${chamberName(st, 'upper')} or ${chamberName(st, 'lower')} passed it. The other chamber still has to pass the same text.`]]),
    ['passed', one ? 'Passed' : 'Passed both chambers', one ? `The full ${chamberName(st, 'legislature')} passed it.` : `Both chambers passed the bill in the same form.`],
    ['governor', `To the ${exec}`, `The ${exec} can sign the bill or veto it. The legislature can override a veto with a supermajority vote.`],
    ['law', 'Became law', `Signed by the ${exec}, enacted over a veto, or law without a signature.`]].filter(([k]) => steps.some(s => s[0] === k));
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>${esc(name)} bill tracker</h1>
  <p class="lede">How far every bill in the ${esc(name)} legislature has gone this term. Each box shows how many reached that step and how many are sitting there now. Select a step to see the bills in it.</p>
  <div class="filters">${sessions.length > 1 ? seg('Session', [[null, 'All Sessions'], ...sessions.map(s => [s.id, s.name.replace(/ Regular Session$/, '')])], sess, qs, 'session') : ''}
  ${one ? '' : seg('Chamber', [[null, 'Both Chambers'], ['u', `${chamberName(st, 'upper')} Bills`], ['l', `${chamberName(st, 'lower')} Bills`]], ch, qs, 'chamber')}</div>
  <div class="flow-wrap">${svg}</div>
  <ol class="process">${help.map(([k, h, t]) => `<li><div class="pr-n"><a href="${link(k)}"><b>${(at[k] || 0).toLocaleString('en-US')}</b><span>here now</span></a></div><div><h2>${esc(h)}</h2><p>${esc(t)}</p></div></li>`).join('')}</ol>
  <p><a class="more" href="${base(st)}/bills">All ${esc(name)} bills</a> <a class="more" href="${base(st)}/votes">Roll call votes</a></p></div>`;
  return layout({ title: `${name} bill tracker`, desc: `How far every bill in the ${name} legislature has gone this term, from introduction and committee to the ${exec}'s desk and law.`, path: `${base(st)}/tracker`, body, active: '/states', sub: SP.sub(st, 'tracker') });
}

// ---------------- hub: recent laws ----------------
function hubSection(st) {
  const g = SB.load(st); if (!g) return '';
  const laws = g.bills.filter(b => b.status.k === 'law' && !b.k.some(k => /resolution/.test(k))).sort((a, c) => (c.la || '').localeCompare(a.la || '')).slice(0, 6);
  const recent = g.votes.slice(0, 4);
  if (!laws.length && !recent.length) return '';
  return `<section id="bills" class="sec"><h2><a href="${base(st)}/bills">Legislation</a></h2>
  ${laws.length ? `<h3>Recently signed into law</h3><ol class="rolls st-blist">${laws.map(b => billRow(st, b)).join('')}</ol>` : ''}
  ${recent.length ? `<h3>Latest roll call votes</h3><ol class="rolls">${recent.map(v => voteRow(st, g, v)).join('')}</ol>` : ''}
  <p><a class="more" href="${base(st)}/bills">All ${g.bills.length.toLocaleString('en-US')} bills this term</a> <a class="more" href="${base(st)}/votes">All ${g.votes.length.toLocaleString('en-US')} roll calls</a></p></section>`;
}

module.exports = { bills, bill, votes, vote, record, hubSection, tracker };
