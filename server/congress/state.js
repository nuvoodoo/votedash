'use strict';
// State government: legislators, committees and statewide officials (state.json, built by tools/state),
// indexed for the state pages and the ZIP lookup (state-zips.json).
const fs = require('fs');
const path = require('path');
const D = require('./data');

const districtKey = require('./district-key');

const LOWER = { CA: 'Assembly', NV: 'Assembly', NY: 'Assembly', WI: 'Assembly', NJ: 'General Assembly', MD: 'House of Delegates', VA: 'House of Delegates', WV: 'House of Delegates' };
function chamberName(st, role) {
  if (st === 'DC') return 'Council';
  if (role === 'legislature') return 'Legislature';
  return role === 'upper' ? 'Senate' : LOWER[st] || 'House of Representatives';
}
function memberTitle(p) {
  if (p.kind === 'exec') return officeTitle(p);
  if (p.state === 'DC') return p.district === 'Chairman' ? 'Council Chair' : 'Councilmember';
  if (p.role === 'upper' || p.role === 'legislature') return 'Senator';
  const c = chamberName(p.state, p.role);
  return c === 'House of Delegates' ? 'Delegate' : /Assembly/.test(c) ? 'Assemblymember' : 'Representative';
}
const OFFICE = { governor: 'Governor', lt_governor: 'Lieutenant Governor', 'attorney general': 'Attorney General', 'secretary of state': 'Secretary of State', treasurer: 'Treasurer', auditor: 'Auditor', 'chief election officer': 'Chief Election Officer' };
const officeTitle = p => p.office || (p.state === 'DC' && p.role === 'governor' ? 'Mayor' : OFFICE[p.role] || p.role.replace(/\b\w/g, c => c.toUpperCase()));
// statewide offices in the order a state's government is usually listed
const OFFICE_ORDER = ['Governor', 'Mayor', 'Lieutenant Governor', 'Attorney General', 'Secretary of State', 'Treasurer', 'Comptroller', 'Controller', 'Auditor'];
const officeRank = t => { const i = OFFICE_ORDER.findIndex(o => t.startsWith(o) || t.includes(o)); return i < 0 ? 99 : i; };
const PARTY_ORDER = { D: 0, I: 1, O: 2, L: 3, R: 4 };
const natural = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });

const S = {};
function build() {
  const dir = D.dataDir, read = f => { const p = path.join(dir, f); if (!fs.existsSync(p)) { const b = path.join(__dirname, 'data', f); return fs.existsSync(b) ? JSON.parse(fs.readFileSync(b, 'utf8')) : null; } return JSON.parse(fs.readFileSync(p, 'utf8')); };
  const j = read('state.json'), zips = read('state-zips.json') || {};
  const people = j ? j.people : [], committees = j ? j.committees : {}, meta = j ? j.states : {};
  const byState = {}, bySlug = new Map(), byId = new Map();
  for (const p of people) {
    (byState[p.state] ||= { leg: [], exec: [] })[p.kind === 'exec' ? 'exec' : 'leg'].push(p);
    bySlug.set(p.state + '/' + p.slug, p); byId.set(p.id, p);
  }
  for (const [st, g] of Object.entries(byState)) {
    g.exec.sort((a, b) => officeRank(officeTitle(a)) - officeRank(officeTitle(b)) || officeTitle(a).localeCompare(officeTitle(b)) || natural(a.seat || '', b.seat || ''));
    g.chambers = {};
    for (const p of g.leg) (g.chambers[p.role] ||= []).push(p);
    for (const [role, list] of Object.entries(g.chambers)) {
      list.sort((a, b) => PARTY_ORDER[a.party] - PARTY_ORDER[b.party] || natural(a.district, b.district));
      const vac = ((meta[st] || {}).vacancies || []).filter(v => v.chamber === role);
      g.chambers[role] = { role, name: chamberName(st, role), members: list, vacancies: vac, seats: list.length + vac.length };
    }
    g.incoming = (meta[st] || {}).incoming || [];
    g.committees = Object.values(committees).filter(c => c.state === st && !c.sub).sort((a, b) => a.name.localeCompare(b.name));
    g.byDistrict = {};
    for (const p of g.leg) ((g.byDistrict[p.role === 'lower' ? 'l' : 'u'] ||= {})[p.district] ||= []).push(p);
  }
  // site search
  S.search = people.map(p => ({ t: 'state', key: D.norm(`${p.name} ${D.STATES[p.state] || ''} ${p.state} ${memberTitle(p)} ${p.district || ''}`), p }));
  Object.assign(S, { people, committees, byState, bySlug, byId, zips, built: j && j.built });
}
build();

// state legislators for a ZIP: { u: [[person, share]], l: [...] }
function forZip(zip, st) {
  const z = S.zips[zip], g = S.byState[st]; if (!z || !g) return null;
  const pick = ch => (z[ch] || []).flatMap(([d, share]) => ((g.byDistrict[ch] || {})[d] || []).map(p => [p, share]));
  return { u: pick('u'), l: pick('l'), atLarge: atLarge(st) };
}
// seats every resident shares (D.C.'s at-large councilmembers and chair, Puerto Rico's at-large legislators)
const atLarge = st => ((S.byState[st] || {}).leg || []).filter(p => /^(At-Large|Chairman)$/i.test(p.district || ''));
// the districts a point falls in, from Census TIGERweb (2026 state legislative districts)
const TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Legislative/MapServer';
async function atPoint(lon, lat, st) {
  const g = S.byState[st]; if (!g) return null;
  const q = async layer => { const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 9000);
    try { const r = await fetch(`${TIGER}/${layer}/query?geometry=${lon},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=BASENAME&returnGeometry=false&f=json`, { signal: ac.signal, headers: { 'User-Agent': 'VoteDash/1.0' } }); const j = r.ok ? await r.json() : null; return j && j.features && j.features[0] ? j.features[0].attributes.BASENAME : null; } catch { return null; } finally { clearTimeout(t); } };
  // D.C. has wards, not legislative districts: the ward comes from D.C.'s own boundary service
  if (st === 'DC') {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 9000);
    let ward = null;
    try { const r = await fetch(`https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Administrative_Other_Boundaries_WebMercator/MapServer/53/query?geometry=${lon},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=WARD&returnGeometry=false&f=json`, { signal: ac.signal, headers: { 'User-Agent': 'VoteDash/1.0' } }); const j = r.ok ? await r.json() : null; ward = j && j.features && j.features[0] ? j.features[0].attributes.WARD : null; } catch {} finally { clearTimeout(t); }
    return { u: ward ? ((g.byDistrict.u || {})['Ward ' + ward] || []).map(p => [p, 1]) : [], l: [], atLarge: atLarge(st) };
  }
  const [u, l] = await Promise.all([q(1), q(2)]);
  const find = (ch, name) => { if (!name) return []; const k = districtKey(name), m = g.byDistrict[ch] || {};
    const hit = Object.keys(m).find(d => districtKey(d) === k) ? [Object.keys(m).find(d => districtKey(d) === k)] : Object.keys(m).filter(d => new RegExp('^' + k + '[a-z]$').test(districtKey(d)));
    return hit.flatMap(d => m[d].map(p => [p, 1])); };
  return { u: find('u', u), l: find('l', l), atLarge: atLarge(st) };
}

module.exports = { S, build, reload: build, districtKey, chamberName, memberTitle, officeTitle, forZip, atPoint };
