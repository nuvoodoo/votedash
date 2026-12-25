'use strict';
// Alaska: Alaska Public Offices Commission (APOC), Online Reports, Campaign Disclosure.
//  * CDForms-{year}.csv: one row per filed disclosure report (Report Year, Report Type, Begin/End Date, Filer Type, Name, cash
//    on hand at the start, Total Income, Campaign Income Total, Total Expenditures, Campaign Expense Total, Closing Cash On
//    Hand). Export of CDForms.aspx with Status = "Complete, Not Amended".
//  * CDIncome-{year}.csv: every itemized contribution (Date, Amount, contributor name/address/occupation/employer, Office,
//    Filer Type, Name, Report Type, Election Name). Export of CDIncome.aspx, same filter.
// The agency's site is behind DataDome; the exports were collected in a browser and saved under votedash-money-raw/AK/ (see
// scratchpad/money/blocked/AK.json for the files still to be collected). The importer reads every year file present.
// Cycle: APOC Report Year, grouped in two-year cycles ending in the even year (Report Years 2025 and 2026 = cycle "2025-2026").
// Filers: every Candidate, Group and Entity that filed a report or an itemized contribution; the exports carry no district or
// party. Officeholders are linked only where the filed Office (House, Senate, Governor, Lt. Governor) and the full name match
// exactly one roster member.
// raised / spent / cash = the latest regular report's Campaign Income Total / Campaign Expense Total / Closing Cash On Hand.
// Checks (published as discrepancies where they fail): each regular report's cash chain (beginning cash + Total Income - Total
// Expenditures = closing cash), and the filer's itemized receipts (24 Hour reports excluded) against the sum of its reports'
// stated Total Income.
const fs = require('fs');
const path = require('path');
const L = require('../lib');
const ST = 'AK';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/AK.json';
const DIR = path.join(L.RAW, ST);

const cents = s => { s = String(s || '').trim(); if (!s) return 0; const neg = /^\(.*\)$/.test(s) || /^-/.test(s); const n = Math.round(parseFloat(s.replace(/[$(),\-]/g, '')) * 100); if (!Number.isFinite(n)) throw new Error('bad amount ' + s); return neg ? -n : n; };
const usd = c => Math.round(c) / 100;
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const iso = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(sp(s)); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const cycleOf = y => (y % 2 ? y + 1 : y);
const norm = s => sp(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const years = fs.readdirSync(DIR).map(f => /^CDForms-(\d{4})\.csv$/.exec(f)).filter(Boolean).map(m => +m[1]).sort();
if (!years.length) throw new Error('no CDForms-{year}.csv in ' + DIR);
const rows = f => { const r = L.csv(L.text(path.join(DIR, f))), h = r[0]; return r.slice(1).filter(x => x.length > 5).map(x => { const o = {}; h.forEach((k, i) => { o[k] = x[i]; }); return o; }); };

// a 24 Hour report's item is filed again on the next regular report: drop those repeats (one for one), keep the ones not yet
// on a regular report
function once(list) {
  const key = r => [r['Filer Type'], r.Name, r.Date, r.Amount, r['Last/Business Name'], r['First Name']].map(sp).join('|');
  const reg = new Map(); for (const r of list) if (!/^24 Hour/.test(r['Report Type'])) reg.set(key(r), (reg.get(key(r)) || 0) + 1);
  return list.filter(r => { if (!/^24 Hour/.test(r['Report Type'])) return true; const k = key(r), n = reg.get(k) || 0; if (n) reg.set(k, n - 1); return !n; });
}

// ---- filers keyed by type|name|cycle ----
const F = new Map();
const fk = (type, name, cy) => `${type}|${name}|${cy}`;
const get = (type, name, cy) => { const k = fk(type, name, cy); let f = F.get(k); if (!f) F.set(k, f = { type, name, cy, reports: new Map(), offices: new Map(), inc: new Map(), pay: new Map(), itemized: 0, itemizedRows: 0 }); return f; };
const checks = [];

for (const y of years) {
  for (const r of rows(`CDForms-${y}.csv`)) {
    const f = get(sp(r['Filer Type']), sp(r.Name), cycleOf(+r['Report Year']));
    const k = [r['Report Type'], r['Begin Date'], r['End Date']].join('|');
    const prev = f.reports.get(k);
    if (!prev || iso(r.Submitted) >= iso(prev.Submitted)) f.reports.set(k, r);
  }
  const incFile = `CDIncome-${y}.csv`;
  if (!fs.existsSync(path.join(DIR, incFile))) continue;
  for (const r of once(rows(incFile))) {
    const f = get(sp(r['Filer Type']), sp(r.Name), cycleOf(+r['Report Year']));
    const off = sp(r.Office); if (off) { const lbl = off + (sp(r.Municipality) ? ', ' + sp(r.Municipality) : ''); f.offices.set(lbl, (f.offices.get(lbl) || 0) + 1); }
    const a = cents(r.Amount), is24 = /^24 Hour/.test(r['Report Type']);
    if (!is24) { f.itemized += a; f.itemizedRows++; }
    const nm = sp(`${r['First Name']} ${r['Last/Business Name']}`);
    const place = [sp(r.City), sp(r.State)].filter(Boolean).join(', ');
    const emp = [sp(r.Employer), sp(r.Occupation)].filter(x => x && x.toLowerCase() !== 'n/a').join(' / ');
    const ck = norm(nm) + '|' + norm(place);
    const c = f.inc.get(ck) || { name: nm, amt: 0, n: 0, place, emp }; c.amt += a; c.n++; if (!c.emp && emp) c.emp = emp; f.inc.set(ck, c);
  }
}

// payees (CDExpenditures-{year}.csv)
for (const y of years) {
  const file = `CDExpenditures-${y}.csv`;
  if (!fs.existsSync(path.join(DIR, file))) continue;
  for (const r of once(rows(file))) {
    const f = get(sp(r['Filer Type']), sp(r.Name), cycleOf(+r['Report Year']));
    const off = sp(r.Office); if (off) { const lbl = off + (sp(r.Municipality) ? ', ' + sp(r.Municipality) : ''); f.offices.set(lbl, (f.offices.get(lbl) || 0) + 1); }
    const nm = sp(`${r['First Name']} ${r['Last/Business Name']}`), why = sp(r['Purpose of Expenditure']);
    const e = f.pay.get(norm(nm) || nm) || { name: nm, amt: 0, n: 0, why: new Map() };
    e.amt += cents(r.Amount); e.n++; if (why) e.why.set(why, (e.why.get(why) || 0) + 1);
    f.pay.set(norm(nm) || nm, e);
  }
}

// ---- roster ----
const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const CH = { House: 'lower', Senate: 'upper', Governor: 'Governor', 'Lt. Governor': 'Lieutenant Governor' };
const rname = p => { const t = norm(p.name).split(' '); return t[0] + ' ' + t[t.length - 1]; };
const byName = new Map();
for (const p of roster) { const k = rname(p) + '|' + p.office; byName.set(k, (byName.get(k) || []).concat(p)); }

const filers = [];
for (const f of F.values()) {
  const office = [...f.offices].sort((a, b) => b[1] - a[1])[0];
  const o = office ? office[0] : null, base = o ? o.split(',')[0] : null;
  let id = null;
  if (f.type === 'Candidate' && base && CH[base] && !o.includes(',')) {
    const t = norm(f.name).split(' '), m = byName.get(t[0] + ' ' + t[t.length - 1] + '|' + CH[base]) || [];
    if (m.length === 1) id = m[0].id;
  }
  const reg = [...f.reports.values()].filter(r => !/^24 Hour/.test(r['Report Type']) && r['Report Type'] !== 'Future Campaign Account');
  for (const r of reg) {
    const ours = cents(r['Beginning Cash On Hand']) + cents(r['Total Income']) - cents(r['Total Expenditures']);
    checks.push({ who: id || f.name, cycle: label(f.cy), what: `${r['Report Type']} (${r['Begin Date']} to ${r['End Date']}): beginning cash + Total Income - Total Expenditures vs Closing Cash On Hand`, ours: usd(ours), official: usd(cents(r['Closing Cash On Hand'])) });
  }
  reg.sort((a, b) => (iso(a['End Date']) || '').localeCompare(iso(b['End Date']) || '') || (iso(a.Submitted) || '').localeCompare(iso(b.Submitted) || ''));
  const last = reg[reg.length - 1];
  if (reg.length && f.itemizedRows >= 0) {
    const stated = reg.reduce((a, r) => a + cents(r['Total Income']), 0);
    checks.push({ who: id || f.name, cycle: label(f.cy), what: `itemized receipts (24 Hour reports excluded, ${f.itemizedRows} items) vs the reports' stated Total Income`, ours: usd(f.itemized), official: usd(stated) });
  }
  const dates = reg.flatMap(r => [iso(r['Begin Date']), iso(r['End Date'])]).filter(d => d && +d.slice(0, 4) <= f.cy).sort();
  const all = [...f.inc.values()].sort((a, b) => b.amt - a.amt);
  filers.push({
    id, name: f.name, office: o, district: null, party: null, committee: f.type, cycle: label(f.cy), from: dates[0] || null, to: dates[dates.length - 1] || null,
    raised: last ? usd(cents(last['Campaign Income Total'])) : null, spent: last ? usd(cents(last['Campaign Expense Total'])) : null, cash: last ? usd(cents(last['Closing Cash On Hand'])) : null,
    top: all.slice(0, 10).map(c => [c.name, usd(c.amt)]),
    contributors: all.map(c => [c.name, usd(c.amt), c.n, c.place, c.emp]),
    payees: [...f.pay.values()].sort((a, b) => b.amt - a.amt || a.name.localeCompare(b.name)).map(e => [e.name, usd(e.amt), e.n, [...e.why].sort((a, b) => b[1] - a[1])[0]?.[0] || '']),
    src: { url: 'https://aws.state.ak.us/ApocReports/CampaignDisclosure/CDForms.aspx', label: 'Alaska Public Offices Commission, Online Reports: Campaign Disclosure reports and itemized income (Report Year ' + (f.cy - 1) + '-' + f.cy + ', Status Complete, Not Amended)' },
  });
}
function label(cy) { return `${cy - 1}-${cy}`; }
// a candidate's record carries the committee type only when it is not a candidate
for (const f of filers) if (f.committee === 'Candidate') f.committee = null;

const yrs = years.join(', ');
L.write(ST, {
  authority: 'Alaska Public Offices Commission',
  cycle: null,
  sources: [
    { label: 'APOC Online Reports: Campaign Disclosure Reports (CDForms)', url: 'https://aws.state.ak.us/ApocReports/CampaignDisclosure/CDForms.aspx' },
    { label: 'APOC Online Reports: Campaign Disclosure Income (CDIncome)', url: 'https://aws.state.ak.us/ApocReports/CampaignDisclosure/CDIncome.aspx' },
    { label: 'APOC Online Reports: Campaign Disclosure Expenditures (CDExpenditures)', url: 'https://aws.state.ak.us/ApocReports/CampaignDisclosure/CDExpenditures.aspx' },
  ],
  filers, checks,
  notes: [
    { text: `Report Years loaded: ${yrs}. Cycles are two-year (Report Years ${years.map(y => y).join(', ')} grouped to the even year).` },
    { text: 'APOC publishes no district or party in these exports; officeholders are linked only where the filed office and full name match one legislator or the governor / lieutenant governor.' },
  ],
});

