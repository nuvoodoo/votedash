'use strict';
// Utah: Lieutenant Governor's Office, State of Utah Financial Disclosures (https://disclosures.utah.gov).
// Source: the site's "Download Data by Year" files for the entity type "Candidates & Office Holders" (PCC, the personal
// campaign committees), one file per report year 2016-2026, RAW/UT/PCC_{year}.csv. Every row is one itemized
// transaction: FILED, PCC (the committee, "Last, First"), REPORT, TRAN_ID, TRAN_TYPE (Contribution / Expenditure), TRAN_DATE,
// TRAN_AMT (expenditures are stored as negative amounts), INKIND, LOAN, AMENDS (the transaction id an amending row
// replaces; the superseded row is not in the download), NAME (contributor or payee), PURPOSE, address fields.
// The download carries no office, district or party and no agency-stated totals, so offices come from the officeholder
// roster (an exact first-and-last-name match to one officeholder) and are otherwise left unstated; no figure here can be
// checked against an agency total. Utah has no election-cycle definition of its own: a cycle here is the even
// election year with the report year before it (2017-18, 2019-20, ...); the 2016 file stands alone (the 2015 file was not
// collected).
const fs = require('fs');
const path = require('path');
const L = require('../lib');
const ST = 'UT';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const fold = s => clean(s).toUpperCase().replace(/[^A-Z0-9 ]/g, '');
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const cents = s => Math.round(Number(String(s).replace(/[$,]/g, '')) * 100);
const dollars = c => Math.round(c) / 100;
const iso = d => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(d); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const cycleOf = y => y === 2016 ? '2016' : (y % 2 ? `${y + 1}` : `${y}`);
const cycleLabel = c => c === '2016' ? '2016 (report year 2016)' : `${c} (report years ${c - 1}-${c})`;
const DL = 'https://disclosures.utah.gov/Search/AdvancedSearch';

// "Last, First M. (Nick)" -> { first, last }
function who(pcc) {
  const m = /^(.*?),\s*(.*)$/.exec(clean(pcc)); if (!m) return { last: fold(pcc), first: '', flip: clean(pcc) };
  const first = clean(m[2].replace(/\(.*?\)/g, ''));
  return { last: fold(m[1]).split(' ').filter(w => !SUFFIX.test(w)).pop() || '', first: fold(first).split(' ')[0] || '', flip: clean(`${first} ${m[1]}`) };
}

// a quote opens a quoted field only at the start of a field (a stray quote inside a field is data), as in Python's csv module
function parseCsv(s) {
  const rows = []; let row = [], cur = '', q = false, start = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"' && start) { q = true; start = false; continue; }
    start = false;
    if (ch === ',') { row.push(cur); cur = ''; start = true; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; start = true; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const rn = roster.map(p => { const w = fold(p.name).split(' ').filter(x => !SUFFIX.test(x)); return { p, last: w[w.length - 1], first: w[0] }; });
function link(pcc) {
  const w = who(pcc); if (!w.last || !w.first) return null;
  const hits = rn.filter(r => r.last === w.last && (r.first === w.first || (r.first.length >= 3 && w.first.length >= 3 && (r.first.startsWith(w.first) || w.first.startsWith(r.first)))));
  return hits.length === 1 ? hits[0].p : null;
}

const filers = [], checks = [], notes = [];
const cyc = new Map(); // cycle -> pcc -> { rows }
let nRows = 0, unfiled = 0;
for (const y of YEARS) {
  const rows = parseCsv(L.text(L.local(ST, `PCC_${y}.csv`)));
  const H = rows.shift().join('|');
  if (H !== 'FILED|PCC|REPORT|TRAN_ID|TRAN_TYPE|TRAN_DATE|TRAN_AMT|INKIND|LOAN|AMENDS|NAME|PURPOSE|ADDRESS1|ADDRESS2|CITY|STATE|ZIP|INKIND_COMMENTS') throw new Error('PCC header ' + y + ': ' + H);
  const c = cyc.get(cycleOf(y)) || new Map(); cyc.set(cycleOf(y), c);
  for (const r of rows) {
    if (r.length < 18) continue;
    if (r.length > 18) r.splice(17, r.length - 18, r.slice(17).join(','));
    const [filed, pcc, report, id, type, date, amt, inkind, loan, amends, name, purpose, a1, a2, city, state] = r;
    if (!pcc) continue;
    if (type !== 'Contribution' && type !== 'Expenditure') throw new Error('tran type ' + type);
    const e = c.get(pcc) || { rows: [] }; c.set(pcc, e);
    e.rows.push({ y, filed, report, type, date: iso(date), c: cents(amt), name: clean(name), purpose: clean(purpose), city: clean(city), state: clean(state), inkind: !!inkind, loan: !!loan, amends });
    nRows++; if (!filed) unfiled++;
  }
}

let linked = 0;
for (const [cy, pccs] of [...cyc].sort((a, b) => a[0].localeCompare(b[0]))) {
  const years = YEARS.filter(y => cycleOf(y) === cy);
  for (const [pcc, e] of [...pccs].sort((a, b) => a[0].localeCompare(b[0]))) {
    const w = who(pcc), p = link(pcc);
    const cm = new Map(), pm = new Map();
    let raised = 0, spent = 0, inkind = 0, loans = 0;
    for (const r of e.rows) {
      if (r.type === 'Contribution') {
        raised += r.c; if (r.inkind) inkind += r.c; if (r.loan) loans += r.c;
        if (!r.name) continue;
        const place = [r.city, r.state].filter(Boolean).join(', ');
        const k = r.name + '|' + place, o = cm.get(k) || { nm: r.name, place, c: 0, n: 0 }; o.c += r.c; o.n++; cm.set(k, o);
      } else {
        spent += -r.c;
        const k = r.name || '(no payee named)', o = pm.get(k) || { c: 0, n: 0, why: new Map() }; o.c += -r.c; o.n++;
        if (r.purpose) o.why.set(r.purpose, (o.why.get(r.purpose) || 0) + Math.abs(r.c)); pm.set(k, o);
      }
    }
    const contributors = [...cm.values()].sort((a, b) => b.c - a.c || a.nm.localeCompare(b.nm)).map(o => [o.nm, dollars(o.c), o.n, o.place, '']);
    const payees = [...pm.entries()].sort((a, b) => b[1].c - a[1].c || a[0].localeCompare(b[0])).map(([k, o]) => [k, dollars(o.c), o.n, [...o.why.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]).join('; ')]);
    const ds = e.rows.map(r => r.date).filter(Boolean).sort();
    if (p) linked++;
    filers.push({
      name: p ? p.name : w.flip, office: p ? p.office : null, district: p ? p.district : null, party: p ? p.party : null,
      committee: pcc, id: p ? p.id : null, type: 'candidate', cycle: cycleLabel(cy),
      from: ds[0] || null, to: ds[ds.length - 1] || null,
      raised: dollars(raised), spent: dollars(spent), cash: null,
      top: contributors.slice(0, 10).map(c => [c[0], c[1]]), contributors, payees,
      inkind: inkind ? dollars(inkind) : null,
      src: { url: DL, label: `Utah Financial Disclosures, Candidates & Office Holders, Download Data by Year ${years.join(' and ')}: ${pcc}` },
    });
  }
}
notes.push(`The download files list ${nRows} itemized transactions for candidate and office-holder committees, report years 2016-2026; ${unfiled} rows carry no FILED mark in the download and are included as published.`);
notes.push('The download states no office, district or party and no totals, so no figure is checked against an agency total; officeholders are linked to the roster only on an exact first-and-last-name match.');
notes.push('Not yet collected: the other entity types on the site (political action committees, political issues committees, political parties, corporations, labor organizations, electioneering and independent-expenditure filers); see scratchpad money/blocked/UT.json.');
console.log(`UT PCC: ${filers.length} filer-cycles, ${linked} linked`);
L.write(ST, {
  authority: "Utah Lieutenant Governor's Office, State of Utah Financial Disclosures (Candidates & Office Holders)",
  cycle: 'Report years 2016-2026; cycle = the even election year with the report year before it',
  sources: [{ label: 'Utah Financial Disclosures, Advanced Search, entity type Candidates & Office Holders, Download Data by Year (2016-2026)', url: DL }],
  filers, checks, notes,
});
