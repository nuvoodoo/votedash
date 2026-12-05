'use strict';
// Nevada: Secretary of State, Campaign Finance (Aurora "Contributions & Expenses" data download). The files in
// votedash-money-raw/NV/bulk/contributions_{year}.csv hold every itemized contribution reported to the state, one file per
// calendar year of the contribution date (2016-2026): Contributor, Date, Amount, Type, Recipient, Report. Every recipient
// (candidate committees of every office, PACs, parties, recall and legal-defense committees) ships as one filer record per
// calendar year. The download carries no office, district, party or expenditure columns, so those stay empty unless the
// recipient is matched to a roster officeholder by first + last name (unique on both sides).
// Amounts in parentheses are refunds/reversals and are summed as negatives. The export holds one version of each report
// (originals and amendments never repeat the same recipient + report), so nothing is double counted.
const fs = require('fs');
const path = require('path');
const { RAW, csv, write } = require('../lib');
const ST = 'NV';
const dir = path.join(RAW, ST, 'bulk');
const roster = JSON.parse(fs.readFileSync(process.env.NV_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/NV.json', 'utf8'));
const sq = s => String(s).replace(/\s+/g, ' ').trim();
const amt = s => { const m = /^\(?-?\$?([\d,]+(?:\.\d+)?)\)?$/.exec(sq(s)); if (!m) throw new Error('bad amount ' + s); return (/^\(|^-/.test(sq(s)) ? -1 : 1) * Math.round(parseFloat(m[1].replace(/,/g, '')) * 100); };
const iso = s => { const [m, d, y] = s.split('/'); return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; };
const key = n => { const t = sq(n).toLowerCase().replace(/[^a-z\s'-]/g, '').split(' ').filter(w => !/^(jr|sr|ii|iii|iv)$/.test(w)); return t.length >= 2 ? t[0] + ' ' + t[t.length - 1] : null; };
const rk = new Map(); for (const p of roster) { const k = key(p.name); if (k) (rk.get(k) || rk.set(k, []).get(k)).push(p); }
const OFFICE = { lower: 'State Assembly', upper: 'State Senate' };

const files = fs.readdirSync(dir).filter(f => /^contributions_\d{4}\.csv$/.test(f)).sort();
const recs = new Map(); // cycle|recipient|committee -> record
let rows = 0;
for (const f of files) {
  const y = f.match(/(\d{4})/)[1];
  const all = csv(fs.readFileSync(path.join(dir, f), 'utf8'));
  if (all[0].map(sq).join('|') !== 'Contributor|Date|Amount|Type|Recipient|Report') throw new Error(f + ' header');
  for (const r of all.slice(1)) {
    if (r.length < 6) continue;
    rows++;
    const cyc = r[1].split('/')[2]; if (cyc !== y) throw new Error(`${f}: date ${r[1]} outside file year`);
    const committee = /Legal Defense Fund/i.test(r[5]) ? 'Legal Defense Fund' : /Recall/i.test(r[5]) ? sq(r[5].replace(/^\d{4}\s+/, '').replace(/\s*CE Report.*$/, '').replace(/\s*CE Filing.*$/, '')) : null;
    const k = `${cyc}|${sq(r[4])}|${committee || ''}`;
    let e = recs.get(k); if (!e) recs.set(k, e = { name: sq(r[4]), committee, cycle: cyc, from: null, to: null, c: new Map(), inkind: 0, n: 0 });
    const d = iso(r[1]); if (!e.from || d < e.from) e.from = d; if (!e.to || d > e.to) e.to = d;
    const a = amt(r[2]), cn = sq(r[0]);
    const c = e.c.get(cn) || e.c.set(cn, [cn, 0, 0]).get(cn); c[1] += a; c[2]++;
    if (/In Kind/i.test(r[3])) e.inkind += a;
    e.n++;
  }
}
// recipients that match exactly one roster officeholder by first+last name, with that name belonging to one recipient only
const byKey = new Map(); for (const e of recs.values()) { const k = key(e.name); if (k) (byKey.get(k) || byKey.set(k, new Set()).get(k)).add(e.name); }
const sets = new Set();
const filers = [];
for (const e of recs.values()) {
  const k = key(e.name), hit = k && rk.get(k), p = hit && hit.length === 1 && byKey.get(k).size === 1 && !e.committee ? hit[0] : null;
  const contributors = [...e.c.values()].map(([n, a, c]) => [n, a / 100, c]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  filers.push({ id: p ? p.id : null, name: e.name, office: p ? (OFFICE[p.office] || p.office) : null, district: p ? p.district || null : null, party: p ? p.party || null : null,
    committee: e.committee, cycle: e.cycle, from: e.from, to: e.to, raised: null, spent: null, cash: null,
    top: contributors.slice(0, 10).map(c => [c[0], c[1]]), contributors,
    inkind: undefined, src: { url: 'https://www.nvsos.gov/SOSCandidateServices/AnonymousAccess/CEFDSearchUU/Search.aspx', label: `Nevada Secretary of State, Campaign Finance contributions download, ${e.cycle} (contributions_${e.cycle}.csv)` } });
}
for (const f of filers) delete f.inkind;
filers.sort((a, b) => a.cycle.localeCompare(b.cycle) || a.name.localeCompare(b.name));
const notes = [
  { text: 'Source: the Nevada Secretary of State\'s Contributions & Expenses data download, one file per calendar year of the contribution date, 2016-2026. Each filer record is one recipient (candidate, PAC, party, recall or legal defense committee) for one calendar year; contributors are summed per name as filed, and every contribution type (monetary, in-kind, written commitment) is included. Amounts in parentheses in the state\'s file are reductions and are subtracted.' },
  { text: 'The state\'s download lists contributions only: it carries no office, district, party, totals, city, employer or expenditure columns, so those are blank here. Officeholders are linked where the recipient\'s first and last name match exactly one roster member.' },
];
const sources = [{ label: 'Nevada Secretary of State, Campaign Finance (Contributions & Expenses) data download', url: 'https://www.nvsos.gov/SOSCandidateServices/AnonymousAccess/CEFDSearchUU/Search.aspx' }];
console.log(rows, 'contribution rows;', filers.length, 'filer records;', filers.filter(f => f.id).length, 'linked;', new Set(filers.map(f => f.name)).size, 'distinct recipients');
write(ST, { authority: 'Nevada Secretary of State', sources, filers, checks: [], notes });
