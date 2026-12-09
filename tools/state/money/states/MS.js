'use strict';
// Mississippi: Secretary of State, Elections Division, Campaign Finance Online Filing and Disclosure portal
// (cfportal.sos.ms.gov). The portal is behind a bot wall, so its own search exports were saved in a browser into
// RAW/MS/: filers_all.json (every registered filer: EntityName, OrganizationType), contributions_candidates /
// contributions_committees (every itemized contribution: recipient, filing, contributor, address, occupation, date,
// amount) and expenditures_candidates / expenditures_committees (every itemized expenditure: filer, filing, payee,
// address, description, date, amount). The exports state no report totals, so there is nothing to check against; every
// figure here is a sum of the portal's own rows.
// One filer record per filer per cycle. The portal defines no cycle, its reports are dated by calendar year, so the cycle
// is the calendar year of the transaction date as printed ("Before 2016" for earlier dates).
// An amended report is a complete replacement of the report it amends (same recipient, same report title plus
// "- Amended"; its rows repeat the original's). The replaced report's rows are not added twice; each replaced report is
// counted in the notes and its filing stays in the raw files.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'MS';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const ld = f => JSON.parse(JSON.parse(fs.readFileSync(L.local(ST, f + '.json'), 'utf8')).d).Table;
const nm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const key = s => nm(s).toLowerCase();
const amt = s => { s = nm(s); const neg = /^\(.*\)$|^-/.test(s); const v = Number(s.replace(/[()$,\-\s]/g, '')); if (!Number.isFinite(v)) throw new Error('bad amount ' + s); return Math.round((neg ? -v : v) * 100); };
const dt = s => { const m = /^(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? { y: +m[3], iso: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` } : null; };
const ref = r => +String(r).replace(/\D/g, '') || 0; // CF{year}{sequence}: numeric order is filing order
const baseDesc = d => nm(d).replace(/\s*-?\s*Amended(\s*-?\s*Amended)*\s*$/i, '').replace(/\s+Form Filing\b/i, '').trim();
const amendedN = d => (nm(d).match(/Amended/gi) || []).length;
const filedYear = d => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(d || ''); return m ? +m[3] : null; };

const filersAll = ld('filers_all');
const types = new Map();
for (const f of filersAll) { const k = key(f.EntityName); (types.get(k) || types.set(k, new Set()).get(k)).add(f.OrganizationType); }

// ---- every row, tagged with the filer it belongs to
const rows = []; // { kind: 'c'|'e', file: 'candidates'|'committees', who, filing, desc, ref, other, place, job, note, d, cents, itype }
for (const file of ['candidates', 'committees']) {
  for (const x of ld('contributions_' + file)) rows.push({ kind: 'c', file, who: nm(x.Recipient), filing: x.FilingId, desc: nm(x.FilingDesc), ref: x.ReferenceNumber, other: nm(x.Contributor), place: [nm(x.City), nm(x.StateCode)].filter(Boolean).join(', '), job: nm(x.Occupation), itype: nm(x.ContributorType), inkind: nm(x.InKind), d: dt(x.Date), cents: amt(x.Amount) });
  for (const x of ld('expenditures_' + file)) rows.push({ kind: 'e', file, who: nm(x.Filer), filing: x.FilingId, desc: nm(x.FilingDesc), ref: x.ReferenceNumber, other: nm(x.Recipient), place: [nm(x.City), nm(x.StateCode)].filter(Boolean).join(', '), job: nm(x.Description), d: dt(x.Date), cents: amt(x.Amount) });
}

// ---- amended reports replace the report they amend
const filings = new Map(); // FilingId -> { who, desc, ref, rows[], n, sum }
for (const r of rows) {
  let f = filings.get(r.filing); if (!f) filings.set(r.filing, f = { id: r.filing, who: key(r.who), desc: r.desc, ref: ref(r.ref), refText: r.ref, kind: r.kind, n: 0, sum: 0, rows: [], sup: null });
  f.n++; f.sum += r.cents; f.rows.push(r);
}
const groups = new Map();
for (const f of filings.values()) { const k = `${f.kind}|${f.who}|${baseDesc(f.desc).toLowerCase()}`; (groups.get(k) || groups.set(k, []).get(k)).push(f); }
let replaced = 0, replacedRows = 0;
for (const g of groups.values()) {
  const am = g.filter(f => amendedN(f.desc) > 0).sort((a, b) => a.ref - b.ref);
  for (const a of am) {
    const cand = g.filter(f => f !== a && !f.sup && amendedN(f.desc) < amendedN(a.desc) && f.ref < a.ref);
    if (!cand.length) continue;
    const same = cand.filter(f => f.n === a.n && f.sum === a.sum);
    const pick = same.length ? same.sort((x, y) => y.ref - x.ref)[0] : cand.length === 1 ? cand[0] : cand.sort((x, y) => y.ref - x.ref)[0];
    pick.sup = a.id; replaced++; replacedRows += pick.n;
  }
}

// ---- cycle (calendar year of the transaction), one record per filer per cycle
const futureRows = [];
function cycleOf(r) {
  if (!r.d) return null;
  const fy = filedYear(r.desc);
  let y = r.d.y;
  if (fy && y > fy) { futureRows.push(r); y = fy; }
  return y < 2016 ? 'Before 2016' : String(y);
}
const recs = new Map(); // who|cycle
const ckind = t => { t = String(t).toLowerCase(); return /^(individual|ind)$/.test(t) ? 'individual' : /pac|political committee|campaign committee|campaign organization|527|^campaign$/.test(t) ? 'committee' : /party/.test(t) ? 'party' : 'other'; };
for (const f of filings.values()) {
  if (f.sup) continue;
  for (const r of f.rows) {
    const cy = cycleOf(r) || 'Undated';
    const k = key(r.who) + '|' + cy;
    let c = recs.get(k); if (!c) recs.set(k, c = { name: r.who, file: r.file, cycle: cy, raised: 0, spent: 0, from: null, to: null, kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 }, con: new Map(), pay: new Map(), nr: 0, ne: 0 });
    if (r.d && r.d.y <= (filedYear(r.desc) || 9999)) { if (!c.from || r.d.iso < c.from) c.from = r.d.iso; if (!c.to || r.d.iso > c.to) c.to = r.d.iso; }
    if (r.kind === 'c') {
      c.raised += r.cents; c.nr++; c.kinds[ckind(r.itype)] += r.cents;
      const ck = [r.other.toLowerCase(), r.place.toLowerCase()].join('|');
      const e = c.con.get(ck) || c.con.set(ck, { name: r.other, cents: 0, n: 0, place: r.place, job: '' }).get(ck);
      e.cents += r.cents; e.n++; if (!e.job && r.job) e.job = r.job;
    } else {
      c.spent += r.cents; c.ne++;
      const pk = r.other.toLowerCase();
      const e = c.pay.get(pk) || c.pay.set(pk, { name: r.other, cents: 0, n: 0, purposes: new Map() }).get(pk);
      e.cents += r.cents; e.n++; if (r.job) e.purposes.set(r.job, (e.purposes.get(r.job) || 0) + 1);
    }
  }
}

// ---- roster links: the person's name (first + last) on the filer, unique in the roster, office not contradicted
const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const SUF = /\b(jr|sr|ii|iii|iv|v|dr|md|rev|hon)\b/g;
const toks = s => nm(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|"[^"]*"|'[^']*'/g, ' ').replace(/[^a-z ]/g, ' ').replace(SUF, ' ').split(/\s+/).filter(Boolean);
const fl = s => { const t = toks(s); return t.length >= 2 ? t[0] + ' ' + t[t.length - 1] : null; };
const byName = new Map();
for (const p of roster) { const k = fl(p.name); if (k) (byName.get(k) || byName.set(k, []).get(k)).push(p); }
const ROFF = { upper: /senat/i, lower: /(house|rep(resentative)?\b)/i };
function person(name) {
  let s = nm(name);
  s = s.replace(/^(friends of|committee to elect|citizens for|elect|re-?elect|people for)\s+/i, '');
  s = s.replace(/\s+(for|campaign|committee|for the people).*$/i, '');
  return s.replace(/^.*\/\s*/, '');
}
function officeHint(name, desc) {
  const t = name + ' ' + desc;
  const dm = /\b(?:district|dist\.?|#)\s*(\d+)/i.exec(name);
  let o = null;
  if (/\bsen(ate|ator)?\b/i.test(name)) o = 'upper'; else if (/\b(house|state rep|representative)\b/i.test(name)) o = 'lower';
  else if (/\bgovernor\b/i.test(name) && !/lieutenant|lt\.?/i.test(name)) o = 'Governor'; else if (/\b(lt\.?|lieutenant) governor\b/i.test(name)) o = 'Lieutenant Governor';
  else if (/attorney general|\bag\b/i.test(name)) o = 'Attorney General'; else if (/secretary of state/i.test(name)) o = 'Secretary of State'; else if (/treasurer/i.test(name)) o = 'State Treasurer'; else if (/auditor/i.test(name)) o = 'State Auditor'; else if (/agriculture/i.test(name)) o = 'Commissioner of Agriculture and Commerce'; else if (/insurance/i.test(name)) o = 'Commissioner of Insurance';
  return { o, d: dm ? dm[1] : null, judicial: /judicial/i.test(t) };
}
function match(name, desc) {
  const k = fl(person(name)); if (!k) return null;
  const hits = byName.get(k) || []; if (hits.length !== 1) return null;
  const p = hits[0], h = officeHint(name, ''); if (h.judicial) return null;
  if (h.o && h.o !== p.office) return null;
  if (h.d && p.district && h.d !== String(p.district)) return null;
  return p;
}

// ---- filer records
const OFFNAME = { upper: 'State Senate', lower: 'State House' };
const filers = [], checks = [];
const typeOf = (name, file) => { const t = types.get(key(name)); if (t && t.size === 1) return [...t][0]; if (t && file === 'candidates' && t.has('Candidate')) return 'Candidate'; if (t && file === 'committees') { const c = [...t].find(x => x !== 'Candidate'); if (c) return c; } return t ? [...t][0] : (file === 'candidates' ? 'Candidate' : 'Political Committee (PAC)'); };
let conRows = 0, payRows = 0;
const cyclesSorted = [...recs.values()].sort((a, b) => a.name.localeCompare(b.name) || a.cycle.localeCompare(b.cycle));
for (const c of cyclesSorted) {
  const committee = typeOf(c.name, c.file);
  const p = /candidate/i.test(committee) ? match(c.name) : null;
  const h = officeHint(c.name, '');
  const contributors = [...c.con.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name)).map(e => [e.name, e.cents / 100, e.n, e.place, e.job]);
  const payees = [...c.pay.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name)).map(e => [e.name, e.cents / 100, e.n, [...e.purposes].sort((a, b) => b[1] - a[1])[0]?.[0] || '']);
  conRows += contributors.length; payRows += payees.length;
  const kinds = {}; for (const k in c.kinds) kinds[k] = c.kinds[k] / 100;
  filers.push({
    name: c.name, office: p ? (OFFNAME[p.office] || p.office) : h.o ? (OFFNAME[h.o] || h.o) : null, district: p ? p.district : h.d, party: p ? p.party : null,
    committee, cycle: c.cycle, id: p ? p.id : null, from: c.from, to: c.to,
    raised: c.nr ? c.raised / 100 : null, spent: c.ne ? c.spent / 100 : null, cash: null,
    top: contributors.slice(0, 10).map(x => [x[0], x[1]]), kinds: c.nr ? kinds : null, contributors, payees,
    src: { url: 'https://cfportal.sos.ms.gov/online/portal/cf/page/cf-search/Portal.aspx', label: 'Mississippi Secretary of State, Campaign Finance Online Filing and Disclosure portal (search export)' },
  });
}

const notes = [
  'Source: the Mississippi Secretary of State campaign finance portal\'s own search exports (registered filers, itemized contributions, itemized expenditures), saved from the portal in a browser. The exports state no report totals, so no check could be run against agency-stated figures.',
  'Cycle: the portal defines none; each record is one calendar year of itemized transactions by transaction date ("Before 2016" for earlier dates). Raised = itemized contributions and loans received; spent = itemized expenditures; cash on hand is not in the exports.',
  `${replaced} reports (${replacedRows} itemized rows) were replaced by an amended filing of the same report; the amended filing's rows are counted and the replaced report's rows are not added twice.`,
];
if (futureRows.length) notes.push(`${futureRows.length} itemized rows carry a transaction date after the date of the report they are in (for example ${futureRows[0].d.iso} on "${futureRows[0].desc}"); they are counted in the year of the report and their dates are left out of the period shown.`);
const lastYear = Math.max(...rows.filter(r => r.d && r.d.y <= 2026).map(r => r.d.y));
notes.push(`The exports' itemized transactions run through ${lastYear}.`);

const linked = new Set(filers.filter(f => f.id).map(f => f.id));
const left = roster.filter(p => !linked.has(p.id)).length;
notes.push(`${linked.size} of ${roster.length} current officeholders are tied to a filer by exact name; the rest have no filer in the exports under their name.`);
console.log('filings', filings.size, 'replaced', replaced, 'contributor rows', conRows, 'payee rows', payRows, 'linked filer records', filers.filter(f => f.id).length, 'linked officeholders', linked.size, '/', roster.length, 'unlinked officeholders', left);

L.write(ST, {
  authority: 'Mississippi Secretary of State, Elections Division (Campaign Finance)',
  cycle: null,
  sources: [{ url: 'https://cfportal.sos.ms.gov/online/portal/cf/page/cf-search/Portal.aspx', label: 'Mississippi Secretary of State, Campaign Finance Online Filing and Disclosure portal' }],
  filers, checks, notes,
});
