'use strict';
// New Hampshire: Secretary of State, Online Campaign Finance System (https://cfs.sos.nh.gov). The site and its API answer
// 403 to scripts, so the raw files are saved from its public pages in a browser into RAW/NH/ under these names:
//   receipts_{year}.csv, expenditures_{year}.csv   Download Data page, one file per filing year (2014, 2016-2026);
//   filing_entities.csv                            Filing Entities page, export with no filter;
//   filed_reports.csv                              Filings & Reports page, export with no filter.
// Filers: every registration on the filing entity list that is a campaign finance registration (Statement of Financial
// Interest entries are personal disclosures with no money and no election cycle), one record per filing entity and
// election year. An entity with a regular and special-election registrations in one year is one record: the transaction
// files name the entity and year only, not the registration. Entity/years that appear only in the transaction files ship too.
// Checks: receipts (monetary, in-kind, loans received, interest, less returns) = the list's stated Total Raised;
// expenditures (including independent, less returns) + loan payments = stated Total Spent. The agency's stated totals are kept.
// Bulk files repeat some rows that the public search lists once: where every row of an entity/year appears an even number
// of times and half of them sum exactly to the stated total (as filed they do not), each pair is counted once.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'NH';
const SITE = 'https://cfs.sos.nh.gov';
const PEOPLE = path.join(__dirname, '../../../../server/congress/data/state.json');

const cents = v => { const s = String(v || ''); return Math.round(Number(s.replace(/[$,()\s-]/g, '') || 0) * 100) * (/^\s*[(-]|^\$-/.test(s) ? -1 : 1); };
const money = c => c / 100;
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };

// The transaction files leave quotes inside fields unescaped and descriptions may run over lines. A record starts with the
// entity id and carries its transaction type; the last two columns are free description and "Timed Report".
const START = /^\d+,.*?,(Receipt|Loan Received|Loan Payment|Loan Forgiven|Return Receipt|Expenditure|Independent Expenditure|Return Expenditure),/;
function fields(s, n) {
  const out = []; let i = 0;
  while (out.length < n - 2) {
    let v = '';
    if (s[i] === '"') { for (i++; i < s.length; i++) { if (s[i] === '"') { if (s[i + 1] === '"') { v += '"'; i++; } else if (s[i + 1] === ',' || i + 1 === s.length) { i++; break; } else v += '"'; } else v += s[i]; } }
    else { let j = s.indexOf(',', i); if (j < 0) j = s.length; v = s.slice(i, j); i = j; }
    out.push(v); i++;
  }
  const rest = s.slice(i), c = rest.lastIndexOf(',');
  let d = c < 0 ? rest : rest.slice(0, c);
  if (/^"[\s\S]*"$/.test(d)) d = d.slice(1, -1).replace(/""/g, '"');
  return [...out, d, c < 0 ? '' : rest.slice(c + 1)];
}
// calls fn(row object, raw record) for every transaction in one file
function eachRow(file, fn) {
  const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const H = lines[0].split(',');
  let cur = null;
  const flush = () => { if (cur === null) return; const raw = cur.replace(/\n+$/, ''); const x = fields(raw, H.length); const r = {}; H.forEach((h, i) => { r[h] = (x[i] || '').trim(); }); fn(r, raw); };
  for (let i = 1; i < lines.length; i++) {
    if (START.test(lines[i])) { flush(); cur = lines[i]; }
    else if (cur !== null) cur += '\n' + lines[i];
    else if (lines[i]) throw new Error(`${file}: line ${i + 1} belongs to no record`);
  }
  flush();
}
// the list exports carry a "Download as of" line above the header
function listFile(name, first) {
  const rows = L.csv(L.text(L.local(ST, name)));
  const h = rows.findIndex(r => r[0] === first);
  if (h < 0) throw new Error(name + ': header not found');
  return rows.slice(h + 1).filter(r => r.length > 1).map(r => Object.fromEntries(rows[h].map((k, i) => [k, (r[i] || '').trim()])));
}

const RECEIPT = /^(Receipt\/|Loan Received\/)/;
const SPEND = /^(Expenditure\/|Independent Expenditure\/)/;

const groups = new Map(); // entity|year
function group(id, year) {
  const k = id + '|' + year;
  let g = groups.get(k);
  if (!g) groups.set(k, g = { id, year, regs: [], rec: [], exp: [] });
  return g;
}
function readTransactions(kind, amountCol, dateCol, list) {
  const dir = path.join(L.RAW, ST);
  const files = fs.readdirSync(dir).filter(f => new RegExp(`^${kind}_\\d{4}\\.csv$`).test(f)).sort();
  if (!files.length) throw new Error('no ' + kind + ' files in ' + dir);
  let n = 0;
  for (const f of files) eachRow(path.join(dir, f), (r, raw) => {
    const t = r['Transaction Type'] + '/' + r['Transaction Sub Type'];
    const x = { raw, t, a: cents(r[amountCol]), d: iso(r[dateCol]) };
    if (kind === 'receipts') Object.assign(x, { name: clean(r['Contributor Name']), pl: [clean(r['Contributor City']), clean(r['Contributor State'])].filter(Boolean).join(', ') || null,
      job: [...new Set([clean(r['Contributor Employer']), clean(r['Contributor occupation'])].filter(Boolean))].join(' / ') || null, ct: r['Contributor Type'] });
    else Object.assign(x, { name: clean(r['Payee /Worker/Creditor/ Loan Source Name']), purp: clean(r['Transaction Description']) });
    x.filer = clean(r['Committee Name'] || r['Candidate Name'] || r['Filing Entity Name']);
    group(r['Filing Entity ID'], +f.slice(-8, -4))[list].push(x); n++;
  });
  console.log(kind, n, 'rows in', files.length, 'files');
}

const signed = x => /^Return/.test(x.t) ? -x.a : x.a;
// see the header: paired rows the public search lists once
function unpair(rows, counted, extra, stated) {
  if (stated == null || !rows.length) return rows;
  const total = list => list.reduce((s, x) => s + (counted.test(x.t) || /^Return/.test(x.t) ? signed(x) : 0), extra);
  if (total(rows) === stated) return rows;
  const by = new Map();
  for (const x of rows) (by.get(x.raw) || by.set(x.raw, []).get(x.raw)).push(x);
  if ([...by.values()].some(a => a.length % 2)) return rows;
  const half = [...by.values()].flatMap(a => a.slice(0, a.length / 2));
  return total(half) === stated ? half : rows;
}

// officeholder links: office + first and last name; a registration that states a district must match one the member has held
const NICK = { DAVE: ['DAVID'], DAN: ['DANIEL'], TOM: ['THOMAS'], MIKE: ['MICHAEL'], JIM: ['JAMES'], BOB: ['ROBERT'], BILL: ['WILLIAM'], DEB: ['DEBORAH', 'DEBRA'], JOE: ['JOSEPH'], TONY: ['ANTHONY'], CHUCK: ['CHARLES'], DICK: ['RICHARD'], RICK: ['RICHARD'], KATE: ['KATHERINE', 'KATHRYN', 'CATHERINE'], SUE: ['SUSAN'], LIZ: ['ELIZABETH'], CHARLIE: ['CHARLES'], CHRIS: ['CHRISTOPHER', 'CHRISTINE'], CY: ['CYRIL'], GEOFF: ['GEOFFREY'], GERRY: ['GERALD'], GREG: ['GREGORY'], JEFF: ['JEFFREY'], KATHI: ['KATHLEEN'], KRIS: ['KRISTINA', 'KRISTEN', 'KRISTIN'], MATT: ['MATTHEW'], NICK: ['NICHOLAS'], LOU: ['LOUIS'], PETE: ['PETER'], LARRY: ['LAURENCE', 'LAWRENCE'] };
const ROLE = { 'State Representative': 'lower', 'State Senate': 'upper', Governor: 'governor' };
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = s => fold(s).split(' ').filter(w => w && !SUFFIX.test(w));
const roster = JSON.parse(fs.readFileSync(PEOPLE, 'utf8')).people.filter(p => p.state === ST);
function member(reg) {
  const role = ROLE[reg.Office];
  if (!role) return null;
  const first = words(reg['Candidate First Name'])[0], last = words(reg['Candidate Last Name']).join(' ');
  if (!first || !last) return null;
  const district = reg['Office District Name'] ? fold([role === 'lower' ? reg.County : '', reg['Office District Name']].filter(Boolean).join(' ')) : null;
  const hits = roster.filter(p => {
    if (p.role !== role) return false;
    const pf = words(p.first)[0], pl = words(p.last).join(' ');
    if (pl !== last || !(pf === first || (NICK[pf] || []).includes(first) || (NICK[first] || []).includes(pf))) return false;
    if (role === 'governor' || !district) return true;
    const held = [p.district, ...(p.terms || []).filter(t => t.type === role).map(t => t.district)].map(fold);
    return held.includes(district);
  });
  return hits.length === 1 ? hits[0] : null;
}

function main() {
  const entities = listFile('filing_entities.csv', 'Filer Entity Id');
  const regs = entities.filter(r => r['Registration Type'] !== 'Statement of Financial Interest');
  for (const r of regs) group(r['Filer Entity Id'], +r['Election Year']).regs.push(r);
  const periods = new Map();
  for (const r of listFile('filed_reports.csv', 'Filer Entity I D')) (periods.get(r['Filer Entity I D']) || periods.set(r['Filer Entity I D'], []).get(r['Filer Entity I D'])).push(r);
  readTransactions('receipts', 'Amount of receipt', 'Date of Receipt', 'rec');
  readTransactions('expenditures', 'Transaction Amount', 'TransactionDate', 'exp');

  const yearsOf = new Map();
  for (const g of groups.values()) yearsOf.set(g.id, (yearsOf.get(g.id) || 0) + 1);
  const anyReg = new Map(regs.map(r => [r['Filer Entity Id'], r]));
  const filers = [], checks = [];
  let paired = 0, linked = 0;
  for (const g of groups.values()) {
    const regsHere = g.regs, r = regsHere.find(x => /Election Cycle/.test(x['Election Cycle'])) || regsHere[0] || null;
    const known = r || anyReg.get(g.id);
    const pick = k => { const x = regsHere.find(y => y[k]); return x ? x[k] : null; };
    const isCand = known && /^Candidate( Committee)?$/.test(known['Registration Type']);
    const candName = x => clean(`${x['Candidate First Name']} ${x['Candidate Last Name']}`);
    const name = known ? (isCand ? candName(known) || clean(known['Candidate Committee Name']) : clean(known['Committee Name'] || known['Candidate Committee Name']) || candName(known)) : (g.rec[0] || g.exp[0]).filer;
    const cycle = [...new Set(regsHere.map(x => clean(x['Election Cycle'])))].join('; ') || `${g.year} Election Cycle`;
    const statedR = regsHere.length ? regsHere.reduce((s, x) => s + cents(x['Total Raised New']), 0) : null;
    const statedS = regsHere.length ? regsHere.reduce((s, x) => s + cents(x['Total Spent New']), 0) : null;
    const rec = unpair(g.rec, RECEIPT, 0, statedR);
    const loanPaid = rec.reduce((s, x) => s + (x.t.startsWith('Loan Payment/') ? x.a : 0), 0);
    const exp = unpair(g.exp, SPEND, loanPaid, statedS);
    if (rec !== g.rec || exp !== g.exp) paired++;

    let got = 0, out = loanPaid, inkind = 0;
    const donors = new Map(), payees = new Map(), kinds = {};
    for (const x of rec) {
      const isReturn = x.t.startsWith('Return');
      if (!RECEIPT.test(x.t) && !isReturn) continue;
      const a = signed(x);
      got += a;
      if (x.t.includes('In-Kind')) inkind += a;
      const k = x.ct === 'Individual / Candidate' ? 'individual' : /Committee/.test(x.ct) ? 'committee' : x.ct === 'Self' ? 'self' : x.ct ? 'other' : null;
      if (k) kinds[k] = (kinds[k] || 0) + a;
      // unitemized and "Under threshold - Name Withheld" lines are lumps, not contributors
      if (!x.name || /^Under threshold/i.test(x.name)) continue;
      const key = fold(x.name) + '|' + fold(x.pl);
      let e = donors.get(key);
      if (!e) donors.set(key, e = { name: x.name, pl: x.pl, job: null, c: 0, n: 0 });
      e.c += a; if (!isReturn) e.n++; if (x.job) e.job = x.job;
    }
    for (const x of exp) {
      const isReturn = x.t.startsWith('Return');
      if (!SPEND.test(x.t) && !isReturn) continue;
      const a = signed(x);
      out += a;
      if (!x.name) continue;
      const key = fold(x.name);
      let e = payees.get(key);
      if (!e) payees.set(key, e = { name: x.name, c: 0, n: 0, purp: new Set() });
      e.c += a; if (!isReturn) e.n++; if (x.purp) e.purp.add(x.purp);
    }

    const links = new Map(regsHere.map(member).filter(Boolean).map(p => [p.id, p]));
    const p = links.size === 1 ? [...links.values()][0] : null;
    if (p) linked++;
    const key = `${g.id}|${g.year}`, who = p ? p.id : name, tag = `${name} (${cycle})`;
    if (regsHere.length) {
      checks.push({ who, rec: key, what: `${tag}: receipts in the Secretary of State's transaction files = stated total raised`, ours: money(got), official: money(statedR) });
      checks.push({ who, rec: key, what: `${tag}: expenditures and loan payments in the Secretary of State's transaction files = stated total spent`, ours: money(out), official: money(statedS) });
    }
    const contributors = [...donors.values()].sort((a, b) => b.c - a.c).map(e => [e.name, money(e.c), e.n, e.pl, e.job]);
    const pay = [...payees.values()].sort((a, b) => b.c - a.c).map(e => [e.name, money(e.c), e.n, [...e.purp].join('; ') || null]);
    // report periods are listed per entity, not per cycle: used where the entity has one year, else the transaction dates
    const one = yearsOf.get(g.id) === 1, reports = one ? periods.get(g.id) || [] : [];
    let from = null, to = null;
    const span = (a, b) => { if (a && (!from || a < from)) from = a; if (b && (!to || b > to)) to = b; };
    for (const x of reports) span(iso(x['Start Date']), iso(x['End Date']));
    if (!reports.length) for (const list of [rec, exp]) for (const x of list) span(x.d, x.d);

    const office = known && known.Office ? known.Office : null;
    const county = pick('County'), dist = pick('Office District Name');
    const type = known ? [known['Registration Type'], known['Filer Subtype Name']].filter(Boolean).join(' - ') : null;
    filers.push({
      rec: key, name, id: p ? p.id : null, cycle,
      office: office || (isCand ? null : type), district: [county, dist].filter(Boolean).join(' ') || null, party: pick('Political Party'),
      committee: `${(known && clean(known['Candidate Committee Name'] || known['Committee Name'])) || name} (${type || 'filer'}, ${cycle})`,
      ...(isCand ? {} : { type }), ...(known && known['Office Type'] === 'County' ? { local: true } : {}),
      from, to,
      raised: statedR == null ? null : money(statedR), spent: statedS == null ? null : money(statedS), cash: null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees: pay,
      kinds: Object.keys(kinds).length ? Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, money(v)])) : null,
      inkind: inkind ? money(inkind) : null,
      src: { url: `${SITE}/public/cf/publiccandidate`, label: `New Hampshire Secretary of State campaign finance, ${name} (filing entity ${g.id})` },
    });
    g.rec = g.exp = null;
  }

  console.log(entities.length, 'list entries;', regs.length, 'campaign finance registrations;', filers.length, 'records;', linked, 'linked;',
    new Set(filers.map(f => f.id).filter(Boolean)).size, 'of', roster.length, 'officeholders;', paired, 'records with paired rows counted once;',
    filers.reduce((s, f) => s + f.contributors.length, 0), 'contributor rows;', filers.reduce((s, f) => s + f.payees.length, 0), 'payee rows');
  L.write(ST, { authority: 'New Hampshire Secretary of State', cycle: 'Election cycles 2016 through 2028',
    sources: [
      { label: 'New Hampshire Campaign Finance System: bulk receipts and expenditures', url: SITE + '/public/cf/downloads' },
      { label: 'New Hampshire Campaign Finance System: filing entities', url: SITE + '/public/cf/publiccandidate' },
      { label: 'New Hampshire Campaign Finance System: filed reports', url: SITE + '/public/cf/reports' },
    ], filers, checks });
}
main();
