'use strict';
// State government pages: /state/{xx} (governor, statewide officials, legislature, Congress delegation),
// /state/{xx}/{slug} (an officeholder), /state/{xx}/committees and /state/{xx}/committee/{id}.
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SB = require('./statebills');
const { esc, date, ord, PARTY, layout, SITE, personLink } = H;
const { S, memberTitle, chamberName } = ST;

const base = st => `/state/${st.toLowerCase()}`;
// official portraits (tools/state/portraits.js), listed once at startup
const PT_DIR = require('path').join(__dirname, '../../public/portraits/state/s');
const PTS = new Set((require('fs').existsSync(PT_DIR) ? require('fs').readdirSync(PT_DIR) : []).map(f => f.replace(/\.webp$/, '')));
const spt = (p, size = 's', cls = '') => PTS.has(p.id) ? `<img class="pt ${cls}" src="/portraits/state/${size}/${p.id}.webp" alt="${esc(p.name)}" width="${size === 's' ? 120 : 360}" height="${size === 's' ? 147 : 440}" loading="lazy">` : '';
// the State section's second nav row: the current state with a menu of the others, then its own sections (only those it has)
const stateList = () => Object.keys(D.STATES).filter(st => S.byState[st] || D.states[st]);
function sub(st, on) {
  const links = [];
  links.pick = {
    current: st ? [base(st), D.STATES[st], on === 'hub'] : null,
    others: stateList().filter(o => o !== st).map(o => [base(o), D.STATES[o]]).sort((a, c) => a[1].localeCompare(c[1])),
  };
  links.push(['/find', 'Your Legislators', false]);
  if (!st) return links;
  const g = S.byState[st], b = base(st);
  if (g && g.exec.length) links.push([b + '#officials', st === 'DC' ? 'Elected Officials' : 'Statewide Officials', false]);
  if (g && g.leg.length) links.push([b + '#legislature', st === 'DC' ? 'Council' : 'Legislature', false]);
  const n = SB.counts(st);
  if (n.bills) links.push([b + '/bills', 'Bills', on === 'bills'], [b + '/tracker', 'Bill Tracker', on === 'tracker']);
  if (n.votes) links.push([b + '/votes', 'Votes', on === 'votes']);
  if (require('./stateelections').has(st)) links.push([b + '/elections', 'Elections', on === 'elections']);
  if (require('./statefinance').has(st)) links.push([b + '/money', 'Money', on === 'money']);
  if (g && g.committees.length) links.push([b + '/committees', 'Committees', on === 'committees']);
  if ((D.states[st] || []).length) links.push([b + '#congress', 'In Congress', false]);
  if (require('./statehow').has(st)) links.push([b + '/how-it-works', 'How It Works', on === 'how']);
  return links;
}
const shref = p => `${base(p.state)}/${p.slug}`;
const partyWord = p => !p.partyName ? '' : p.party === 'O' || p.party === 'L' ? p.partyName : PARTY[p.party] || p.partyName;
const schip = p => !p.partyName ? '' : `<span class="pc p${p.party}" title="${esc(p.partyName || '')}">${p.party === 'O' ? esc((p.partyName || '?')[0]) : p.party}</span>`;
const distLabel = p => !p.district ? '' : /^\d+[A-Z]?$/.test(p.district) ? `District ${p.district}` : /district|at-large|chairman|ward/i.test(p.district) ? p.district.replace(/^Chairman$/, 'Chair').replace(/^Ward (\d)$/, 'Ward $1') : `${p.district} District`;
const seatOf = p => p.kind === 'exec' ? `${D.STATES[p.state]}` : `${chamberName(p.state, p.role)}${p.district ? ', ' + distLabel(p) : ''}`;

function stateLink(p, extra = '') {
  return `<a class="who" href="${shref(p)}">${spt(p)}<span><b>${esc(memberTitle(p))} ${esc(p.name)}</b><small>${schip(p)} ${esc(seatOf(p))}${extra}</small></span></a>`;
}

// ---- seat chart for a state chamber, seats ordered by party then district ----
function positions(n) {
  const rows = n <= 25 ? 3 : n <= 45 ? 4 : n <= 80 ? 6 : n <= 160 ? 8 : n <= 260 ? 10 : 13;
  const r0 = rows <= 4 ? 150 : rows <= 8 ? 110 : 86, r1 = 288;
  const radii = []; for (let i = 0; i < rows; i++) radii.push(rows === 1 ? r1 : r0 + (r1 - r0) * i / (rows - 1));
  const tot = radii.reduce((a, b) => a + b, 0); let left = n; const pts = [];
  radii.forEach((r, i) => {
    const k = i === rows - 1 ? left : Math.round(n * r / tot); left -= k;
    for (let j = 0; j < k; j++) { const a = Math.PI - Math.PI * (j + 0.5) / k; pts.push({ a, x: 300 + r * Math.cos(a), y: 296 - r * Math.sin(a) }); }
  });
  // dot size from the spacing of the outer row
  const outer = Math.round(n * r1 / tot) || 1;
  return { pts: pts.sort((p, q) => q.a - p.a), r: Math.max(3.2, Math.min(8.5, Math.PI * r1 / outer / 2 - 1.2)) };
}
function chamberChart(ch, { highlight } = {}) {
  const seats = [...ch.members, ...ch.vacancies.map(v => ({ vacant: true, district: v.district }))];
  // vacancies sit between the parties
  const order = { D: 0, I: 1, O: 2, L: 3, vac: 2.5, R: 4 };
  seats.sort((a, b) => order[a.vacant ? 'vac' : a.party] - order[b.vacant ? 'vac' : b.party]);
  const { pts, r } = positions(seats.length);
  const dots = seats.map((p, i) => {
    const pt = pts[i], cx = pt.x.toFixed(1), cy = pt.y.toFixed(1);
    if (p.vacant) return `<circle cx="${cx}" cy="${cy}" r="${(r - 0.8).toFixed(1)}" class="fv"><title>Vacant, ${esc(distLabel(p))}</title></circle>`;
    const hl = highlight === p.id;
    const cls = highlight && !hl ? 'fx' : 'f' + p.party;
    return `<a href="${shref(p)}" tabindex="-1"><circle cx="${cx}" cy="${cy}" r="${(hl ? r + 2 : r - 0.8).toFixed(1)}" class="${cls}${hl ? ' hl' : ''}" data-n="${esc(memberTitle(p) + ' ' + p.name)}" data-s="${esc(partyWord(p) + ', ' + distLabel(p))}"></circle></a>`;
  }).join('');
  return `<svg class="seats" viewBox="0 0 600 304" role="img" aria-label="${esc(ch.name)} seat chart">${dots}</svg>`;
}
const tally = ch => {
  const c = {}; for (const p of ch.members) { const k = p.party === 'O' ? p.partyName || 'Other' : p.party; c[k] = (c[k] || 0) + 1; }
  const parts = Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k.length === 1 ? k : k}`);
  if (ch.vacancies.length) parts.push(`${ch.vacancies.length} vacant`);
  return parts.join(', ');
};
const LEGISLATURE = { CA: 'Legislature', NE: 'Legislature', DC: 'Council', PR: 'Legislative Assembly', MA: 'General Court', NH: 'General Court', ND: 'Legislative Assembly', OR: 'Legislative Assembly', MT: 'Legislature' };

// ---------------- hub ----------------
function hub(st, delegationHtml = '', billsHtml = '') {
  const name = D.STATES[st]; if (!name) return null;
  const g = S.byState[st], cong = (D.states[st] || []).filter(p => p.status !== 'elect');
  if (!g && !cong.length) return null;
  const chambers = g ? ['upper', 'lower', 'legislature'].map(r => g.chambers[r]).filter(Boolean) : [];
  const exec = g ? g.exec : [];
  const gov = exec.find(p => p.role === 'governor');
  const legWord = st === 'DC' ? 'Council' : chambers.length === 1 ? 'Legislature' : 'Legislature';
  const offWord = st === 'DC' ? 'Elected officials' : 'Statewide officials';
  // same card grid as the congressional delegation's House members (pages.delegation)
  const roster = ch => `<ul class="cards">${
    [...ch.members].sort((a, b) => String(a.district).localeCompare(String(b.district), 'en', { numeric: true })).map(p => `<li>${stateLink(p)}</li>`).join('')}${
    ch.vacancies.map(v => `<li><span class="who"><span><b>Vacant</b><small>${esc(distLabel({ district: v.district }))}${v.until ? `, filled by ${date(v.until)}` : ''}</small></span></span></li>`).join('')}</ul>`;
  const body = `<div class="wrap st-hub">
  <h1>${esc(name)}</h1>
  <p class="lede">${gov ? `${esc(officeTitle(gov))} ${esc(gov.name)}, ` : ''}${chambers.map(ch => `the ${ch.seats}-seat ${esc(ch.name)}`).join(' and ')}${cong.length ? `${chambers.length ? ', and ' : ''}${cong.length} members of Congress` : ''}.</p>
  ${exec.length ? `<section id="officials" class="sec"><h2>${offWord}</h2><ul class="cards">${exec.map(p => `<li>${stateLink(p)}</li>`).join('')}</ul>${g.incoming && g.incoming.length ? `<p class="sub">Elected November 3, 2026: ${g.incoming.map(x => `${esc(x.name)}${x.party ? ` (${esc(x.party)})` : ''}, ${esc(x.office)}${x.takes && /^\d{4}-\d{2}-\d{2}$/.test(x.takes) ? `, takes office ${date(x.takes)}` : ''}`).join('; ')}.</p>` : ''}</section>` : ''}
  ${chambers.length ? `<section id="legislature" class="sec"><h2>${st === 'DC' ? 'Council of the District of Columbia' : esc(name) + ' ' + (LEGISLATURE[st] || legWord)}</h2>
    <div class="ch-grid st-ch${chambers.length === 1 ? ' one' : ''}">${chambers.map(ch => `<figure><figcaption><a href="#${ch.role}">${esc(ch.name)}</a> <span>${esc(tally(ch))}</span></figcaption>${chamberChart(ch)}</figure>`).join('')}</div>
    <p class="ch-key"><span><i class="fD"></i>Democrat</span><span><i class="fR"></i>Republican</span><span><i class="fI"></i>Independent</span>${chambers.some(ch => ch.members.some(p => p.party === 'O' || p.party === 'L')) ? '<span><i class="fO"></i>Other</span>' : ''}${chambers.some(ch => ch.vacancies.length) ? '<span><i class="fv"></i>Vacant</span>' : ''}</p>
    ${chambers.map(ch => `<h3 id="${ch.role}">${esc(ch.name)}</h3>${roster(ch)}`).join('')}</section>` : ''}
  ${billsHtml}
  ${g && g.committees.length ? `<section id="committees" class="sec"><h2><a href="${base(st)}/committees">Committees</a></h2><ul class="names cols3">${g.committees.slice(0, 18).map(c => `<li><a href="${base(st)}/committee/${c.id}">${esc(c.name)}</a> <small>${esc(cmChamber(c))}</small></li>`).join('')}</ul>${g.committees.length > 18 ? `<p><a class="more" href="${base(st)}/committees">All ${g.committees.length} committees</a></p>` : ''}</section>` : ''}
  ${delegationHtml ? `<section id="congress" class="sec"><h2>In Congress</h2>${delegationHtml}</section>` : ''}
  </div>`;
  const nLeg = chambers.reduce((a, ch) => a + ch.members.length, 0);
  return layout({ title: `${name}: governor, legislature and members of Congress`, desc: `${name}'s ${gov ? officeTitle(gov).toLowerCase() : 'government'}${exec.length > 1 ? ` and ${exec.length - 1} other statewide officials` : ''}${nLeg ? `, ${nLeg} state legislators` : ''}${cong.length ? ` and ${cong.length} members of Congress` : ''}, with districts, parties, committees and contact details.`, path: base(st), body, active: '/states', sub: sub(st, 'hub'),
    jsonld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: `${name} government`, url: SITE + base(st) } });
}
const officeTitle = ST.officeTitle;
const cmChamber = c => c.chamber === 'upper' ? 'Senate' : c.chamber === 'lower' ? chamberName(c.state, 'lower') : c.chamber === 'legislature' ? 'Joint' : '';

// ---------------- officeholder ----------------
function person(st, slug, recordHtml = '') {
  const p = S.bySlug.get(st + '/' + slug); if (!p) return null;
  const g = S.byState[st];
  const ch = p.kind === 'leg' ? g.chambers[p.role] : null;
  const sameRole = p.terms.filter(t => t.type === p.role);
  const since = sameRole.map(t => t.start).filter(Boolean).sort()[0];
  const role = p.kind === 'exec' ? `${officeTitle(p)} of ${D.STATES[st]}` : `${memberTitle(p)}, ${D.STATES[st]} ${chamberName(st, p.role)}${p.district ? ', ' + distLabel(p) : ''}`;
  const links = [];
  if (p.url) links.push(['Official website', p.url]);
  if (p.wiki) links.push(['Wikipedia', p.wiki]);
  if (p.ballotpedia) links.push(['Ballotpedia', p.ballotpedia]);
  const so = p.social || {};
  if (so.twitter) links.push(['X', `https://x.com/${so.twitter}`]);
  if (so.facebook) links.push(['Facebook', `https://www.facebook.com/${so.facebook}`]);
  if (so.instagram) links.push(['Instagram', `https://www.instagram.com/${so.instagram}`]);
  if (so.youtube) links.push(['YouTube', `https://www.youtube.com/${/^UC[\w-]{20,}$/.test(so.youtube) ? 'channel/' + so.youtube : so.youtube}`]);
  const cms = (p.committees || []).map(x => ({ c: S.committees[x.c], r: x.r })).filter(x => x.c).sort((a, b) => (a.r === 'member') - (b.r === 'member') || a.c.name.localeCompare(b.c.name));
  const cmLabel = r => r === 'member' ? '' : r.replace(/\b\w/g, c => c.toUpperCase());
  const offices = p.offices || [];
  const sections = [];
  if (offices.length || p.email) sections.push(`<section class="sec"><h2>Contact</h2><div class="st-offices">${offices.map(o => `<div><h3>${o.k === 'capitol' ? 'Capitol office' : o.k === 'district' ? 'District office' : 'Office'}</h3>${o.a ? `<p>${esc(o.a).replace(/;\s*/g, '<br>')}</p>` : ''}${o.v ? `<p><a href="tel:${esc(o.v.replace(/[^\d+]/g, ''))}">${esc(o.v)}</a></p>` : ''}</div>`).join('')}${p.email ? `<div><h3>Email</h3><p><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></p></div>` : ''}</div></section>`);
  if (cms.length) sections.push(`<section class="sec"><h2>Committees</h2><ul class="plain st-cms">${cms.map(({ c, r }) => `<li><a href="${base(st)}/committee/${c.id}">${esc(c.name)}</a>${cmLabel(r) ? ` <span class="tag">${esc(cmLabel(r))}</span>` : ''}${c.sub && c.parent && S.committees[c.parent] ? ` <small>Subcommittee of ${esc(S.committees[c.parent].name)}</small>` : ` <small>${esc(cmChamber(c))}</small>`}</li>`).join('')}</ul></section>`);
  if (recordHtml) sections.push(recordHtml);
  if (p.terms.length) sections.push(`<section class="sec"><h2>Service</h2><ul class="plain st-terms">${[...p.terms].sort((a, b) => (b.start || '').localeCompare(a.start || '')).map(t => `<li><b>${esc(t.type === 'upper' || t.type === 'lower' || t.type === 'legislature' ? chamberName(st, t.type) + (t.district ? ', ' + distLabel({ district: t.district }) : '') : officeTitle({ role: t.type, state: st, office: t.office }))}</b><small>${t.start ? date(t.start) : ''}${t.start || t.end ? ' to ' : ''}${!t.start && !t.end ? '' : t.end ? (t.end > new Date().toISOString().slice(0, 10) ? 'term ends ' + date(t.end) : date(t.end)) : 'present'}</small></li>`).join('')}</ul></section>`);

  const rail = [];
  if (p.kind === 'leg' && p.district) {
    const same = (g.byDistrict[p.role === 'lower' ? 'l' : 'u'][p.district] || []).filter(q => q.id !== p.id);
    if (same.length) rail.push(`<section><h2>Also representing ${esc(distLabel(p))}</h2><ul class="plain ppl">${same.map(q => `<li>${stateLink(q)}</li>`).join('')}</ul></section>`);
  }
  const officials = g.exec.filter(q => q.id !== p.id).slice(0, 8);
  if (officials.length) rail.push(`<section><h2><a href="${base(st)}#officials">${esc(D.STATES[st])} statewide officials</a></h2><ul class="plain ppl">${officials.map(q => `<li>${stateLink(q)}</li>`).join('')}</ul></section>`);
  const cong = (D.states[st] || []).filter(q => q.status !== 'elect' && q.chamber === 'S');
  if (cong.length) rail.push(`<section><h2><a href="${base(st)}#congress">${esc(D.STATES[st])} in Congress</a></h2><ul class="plain ppl">${cong.map(q => `<li>${personLink(q)}</li>`).join('')}</ul></section>`);

  const body = `<article class="profile">
<header class="ph"><div class="wrap ph-in${PTS.has(p.id) ? '' : ' st-ph'}">
  ${spt(p, 'w', 'ph-pt')}
  <div class="ph-txt">
    <p class="ph-role">${schip(p)} ${esc(partyWord(p))}</p>
    <h1>${esc(p.name)}</h1>
    <p class="ph-seat">${esc(role)}${since ? `. In office since ${new Date(since).getUTCFullYear()}` : ''}${p.end && p.kind === 'exec' ? `. Term ends ${date(p.end)}` : ''}.</p>
    ${p.next ? `<p class="ph-status">${esc(p.next.name)}${p.next.party ? ` (${esc(p.next.party)})` : ''} won this office on November 3, 2026${p.next.takes && /^\d{4}-\d{2}-\d{2}$/.test(p.next.takes) ? ` and takes office ${date(p.next.takes)}` : ''}.</p>` : p.reelected ? `<p class="ph-status">Elected to this office November 3, 2026.</p>` : ''}
    ${links.length ? `<p class="ph-act">${links[0][0] === 'Official website' ? `<a class="btn" href="${esc(links[0][1])}" rel="noopener">Official website</a>` : ''}</p>` : ''}
    ${links.filter(([n]) => n !== 'Official website').length ? `<p class="ph-links">${links.filter(([n]) => n !== 'Official website').map(([n, u]) => `<a href="${esc(u)}" rel="noopener">${esc(n)}</a>`).join('')}</p>` : ''}
  </div>
  ${ch ? `<figure class="ph-seatmap">${chamberChart(ch, { highlight: p.id })}<figcaption><a href="${base(st)}#${ch.role}">${esc(ch.name)}</a>: ${esc(tally(ch))}</figcaption></figure>` : ''}
</div>
<nav class="subnav" aria-label="Breadcrumb"><div class="wrap"><a href="${base(st)}">${esc(D.STATES[st])}</a>${ch ? `<a href="${base(st)}#${ch.role}">${esc(ch.name)}</a>` : `<a href="${base(st)}#officials">Statewide officials</a>`}</div></nav>
</header>
<div class="wrap pb"><div class="pb-main">${sections.join('')}</div><aside class="pb-rail">${rail.join('')}</aside></div>
</article>`;
  const t = `${memberTitle(p)} ${p.name}, ${p.kind === 'exec' ? D.STATES[st] : `${st} ${chamberName(st, p.role)}${p.district ? ' ' + distLabel(p) : ''}`}`;
  const desc = `${p.name} (${partyWord(p)}), ${role}: ${[offices.length || p.email ? 'contact details' : '', cms.length ? `${cms.length} committee${cms.length === 1 ? '' : 's'}` : '', 'years in office'].filter(Boolean).join(', ')}.`;
  const jsonld = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'ProfilePage', url: SITE + shref(p), name: t, mainEntity: { '@id': SITE + shref(p) + '#person' } },
    { '@type': 'Person', '@id': SITE + shref(p) + '#person', name: p.name, jobTitle: role, url: SITE + shref(p), affiliation: p.partyName ? { '@type': 'PoliticalParty', name: p.partyName } : undefined, sameAs: [p.url, p.wiki, p.ballotpedia].filter(Boolean) },
    { '@type': 'BreadcrumbList', itemListElement: [[D.STATES[st], base(st)], [p.name, shref(p)]].map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: SITE + u })) }] };
  return layout({ title: t, desc, path: shref(p), body, active: '/states', sub: sub(st), jsonld });
}

// ---------------- committees ----------------
function committeeList(st) {
  const g = S.byState[st]; if (!g || !g.committees.length) return null;
  const groups = {}; for (const c of g.committees) (groups[cmChamber(c) || 'Other'] ||= []).push(c);
  const subs = id => Object.values(S.committees).filter(c => c.parent === id);
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(D.STATES[st])}</a></p><h1>${esc(D.STATES[st])} legislative committees</h1>
  ${Object.entries(groups).map(([k, l]) => `<h2>${esc(k === 'Joint' ? 'Joint committees' : k + ' committees')}</h2><ul class="names cols3">${l.map(c => `<li><a href="${base(st)}/committee/${c.id}">${esc(c.name)}</a>${c.members.length ? ` <small>${c.members.length} members${subs(c.id).length ? `, ${subs(c.id).length} subcommittees` : ''}</small>` : ''}</li>`).join('')}</ul>`).join('')}</div>`;
  return layout({ title: `${D.STATES[st]} legislative committees`, desc: `All ${g.committees.length} committees of the ${D.STATES[st]} legislature, with chairs and members.`, path: `${base(st)}/committees`, body, active: '/states', sub: sub(st, 'committees') });
}
function committee(st, id) {
  const c = S.committees[id]; if (!c || c.state !== st) return null;
  const subs = Object.values(S.committees).filter(x => x.parent === id).sort((a, b) => a.name.localeCompare(b.name));
  const ms = c.members.map(m => ({ p: S.byId.get(m.p), r: m.r })).filter(m => m.p);
  const lead = ms.filter(m => m.r !== 'member'), rest = ms.filter(m => m.r === 'member').sort((a, b) => a.p.last.localeCompare(b.p.last));
  const parent = c.parent && S.committees[c.parent];
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(D.STATES[st])}</a> <a href="${base(st)}/committees">Committees</a>${parent ? ` <a href="${base(st)}/committee/${parent.id}">${esc(parent.name)}</a>` : ''}</p>
  <h1>${esc(c.name)}</h1><p class="lede">${esc(c.sub ? 'Subcommittee' : cmChamber(c) === 'Joint' ? 'Joint committee' : cmChamber(c) + ' committee')}, ${esc(D.STATES[st])} legislature${ms.length ? `, ${ms.length} members` : ''}.${c.url ? ` <a href="${esc(c.url)}" rel="noopener">Committee website</a>` : ''}</p>
  ${lead.length ? `<h2>Leadership</h2><ul class="cards">${lead.map(m => `<li>${stateLink(m.p, ', ' + esc(m.r.replace(/\b\w/g, x => x.toUpperCase())))}</li>`).join('')}</ul>` : ''}
  ${rest.length ? `<h2>Members</h2><ul class="cards">${rest.map(m => `<li>${stateLink(m.p)}</li>`).join('')}</ul>` : ''}
  ${subs.length ? `<h2>Subcommittees</h2><ul class="names cols3">${subs.map(x => `<li><a href="${base(st)}/committee/${x.id}">${esc(x.name)}</a></li>`).join('')}</ul>` : ''}</div>`;
  return layout({ title: `${c.name}, ${D.STATES[st]} legislature`, desc: `Members and leadership of the ${c.name} committee of the ${D.STATES[st]} legislature.`, path: `${base(st)}/committee/${id}`, body, active: '/states', sub: sub(st, 'committees') });
}

// ---------------- states index ----------------
function states() {
  const rows = stateList().map(st => {
    const g = S.byState[st] || { leg: [], exec: [] }; const gov = g.exec.find(p => p.role === 'governor');
    const c = { D: 0, R: 0 }; for (const p of g.leg) if (c[p.party] != null) c[p.party]++;
    return { st, gov, n: g.leg.length, c };
  });
  const body = `<div class="wrap"><h1>State governments</h1>
  <p class="lede">Governors, statewide officials and legislators in every state, the District of Columbia and Puerto Rico.</p>
  <div class="tbl"><table class="mtable"><thead><tr><th>State</th><th>Governor</th><th class="n">Legislators</th><th class="n">Democrats</th><th class="n">Republicans</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><a href="${base(r.st)}">${esc(D.STATES[r.st])}</a></td><td>${r.gov ? `${schip(r.gov)} <a href="${shref(r.gov)}">${esc(r.gov.name)}</a>` : ''}</td><td class="n">${r.n || ''}</td><td class="n">${r.n ? r.c.D : ''}</td><td class="n">${r.n ? r.c.R : ''}</td></tr>`).join('')}
  </tbody></table></div></div>`;
  return layout({ title: 'State governments: governors and legislatures', desc: 'Governors, statewide officials and state legislators for all 50 states, D.C. and Puerto Rico.', path: '/states', body, active: '/states', sub: sub(null, 'all') });
}

// ---------------- find: state legislators for a ZIP or address ----------------
function findSection(r, x) {
  if (!x) return '';
  const card = (p, share) => `<article class="rep">${spt(p, 'w', 'rep-pt')}<div class="rep-b">
    <p class="rep-r">${schip(p)} ${esc(memberTitle(p))}</p>
    <h3><a href="${shref(p)}">${esc(p.name)}</a></h3>
    <p class="rep-s">${esc(partyWord(p))}, ${esc(chamberName(p.state, p.role))}${p.district ? ', ' + esc(distLabel(p)) : ''}</p>
    ${(p.offices || []).find(o => o.v) ? `<p class="rep-ph">${esc(p.offices.find(o => o.v).v)}</p>` : ''}
    ${r.kind === 'zip' && share != null && share < 0.995 ? `<p class="rep-x">${Math.round(share * 100)}% of this ZIP code's land area is in this district.</p>` : ''}
    ${p.email || p.url ? `<p class="rep-l">${p.url ? `<a href="${esc(p.url)}" rel="noopener">Official website</a>` : ''}${p.email ? `<a href="mailto:${esc(p.email)}">Email</a>` : ''}</p>` : ''}
    <p><a class="btn ghost" href="${shref(p)}">Committees and contact</a></p></div></article>`;
  const list = [...x.u, ...x.l];
  const seen = new Set(); const uniq = list.filter(([p]) => !seen.has(p.id) && seen.add(p.id));
  const al = x.atLarge.filter(p => !seen.has(p.id));
  if (!uniq.length && !al.length) return '';
  const split = r.kind === 'zip' && (new Set(x.u.map(([p]) => p.district)).size > 1 || new Set(x.l.map(([p]) => p.district)).size > 1);
  const g = S.byState[r.state]; const gov = g && g.exec.find(p => p.role === 'governor');
  const dc = r.state === 'DC';
  return `<h2>${dc ? 'Your D.C. Council members' : 'Your state legislators'}</h2>
  ${split ? `<p class="sub">This ZIP code crosses more than one state legislative district. Your street address decides which are yours.</p>` : dc && r.kind === 'zip' ? `<p class="sub">Enter your street address to add your ward councilmember.</p>` : ''}
  <div class="reps">${uniq.map(([p, s]) => card(p, s)).join('')}${al.map(p => card(p)).join('')}</div>
  ${gov ? `<p><a class="more" href="${base(r.state)}#officials">${esc(officeTitle(gov))} ${esc(gov.name)} and ${dc ? 'the District' : esc(D.STATES[r.state])}'s ${dc ? 'elected officials' : 'statewide officials'}</a></p>` : ''}`;
}

// ---------------- search ----------------
function searchState(q, limit) {
  const n = D.norm(q); if (!n) return []; const terms = n.split(' ');
  const out = [];
  for (const it of S.search) { if (!terms.every(t => it.key.includes(t))) continue; out.push([D.norm(it.p.last) === n ? 0.6 : it.p.kind === 'exec' ? 1.1 : 1.4, it]); }
  return out.sort((a, b) => a[0] - b[0]).slice(0, limit).map(x => x[1]);
}

function sitemapPaths() {
  const out = ['/states'];
  for (const [st, g] of Object.entries(S.byState)) { out.push(...g.leg.map(shref), ...g.exec.map(shref));
    if (SB.counts(st).bills) out.push(`${base(st)}/bills`, `${base(st)}/tracker`);
    if (require('./stateelections').has(st)) out.push(`${base(st)}/elections`);
    if (require('./statefinance').has(st)) out.push(`${base(st)}/money`);
    if (require('./statehow').has(st)) out.push(`${base(st)}/how-it-works`); if (g.committees.length) out.push(`${base(st)}/committees`, ...Object.values(S.committees).filter(c => c.state === st).map(c => `${base(st)}/committee/${c.id}`)); }
  return out;
}

module.exports = { sub, hub, person, committeeList, committee, states, findSection, searchState, stateLink, shref, sitemapPaths, memberTitle };
