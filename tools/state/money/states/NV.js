'use strict';
// Nevada: Secretary of State, Campaign Finance (Aurora "Contributions & Expenses" data download). The files in
// votedash-money-raw/NV/bulk/contributions_{year}.csv hold every itemized contribution reported to the state, one file per
// calendar year of the contribution date (2016-2026): Contributor, Date, Amount, Type, Recipient, Report. Every recipient
// (candidate committees of every office, PACs, parties, recall and legal-defense committees) ships as one filer record per
// calendar year. expenses_{year}.csv (Payee, Date, Amount, Type, Payer, Report) adds every itemized expense, as payees.
// The download carries no office, district or party columns, so those stay empty unless the
// recipient is matched to a roster officeholder by first + last name (unique on both sides).
// Amounts in parentheses are refunds/reversals and are summed as negatives. The export holds one version of each report
// (originals and amendments never repeat the same recipient + report), so nothing is double counted.
const fs = require('fs');
const path = require('path');
const { RAW, csv, write } = require('../lib');
const ST = 'NV';
const partyName = c => ({ D: 'Democratic', R: 'Republican', I: 'Independent' })[c] || c;
const dir = path.join(RAW, ST, 'bulk');
const roster = JSON.parse(fs.readFileSync(process.env.NV_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/NV.json', 'utf8'));
const sq = s => String(s).replace(/\s+/g, ' ').trim();
const amt = s => { const m = /^\(?-?\$?([\d,]+(?:\.\d+)?)\)?$/.exec(sq(s)); if (!m) throw new Error('bad amount ' + s); return (/^\(|^-/.test(sq(s)) ? -1 : 1) * Math.round(parseFloat(m[1].replace(/,/g, '')) * 100); };
const iso = s => { const [m, d, y] = s.split('/'); return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; };
const key = n => { const t = sq(n).toLowerCase().replace(/[^a-z\s'-]/g, '').split(' ').filter(w => !/^(jr|sr|ii|iii|iv)$/.test(w)); return t.length >= 2 ? t[0] + ' ' + t[t.length - 1] : null; };
const rk = new Map(); for (const p of roster) { const k = key(p.name); if (k) (rk.get(k) || rk.set(k, []).get(k)).push(p); }
const OFFICE = { lower: 'State Assembly', upper: 'State Senate' };

const recs = new Map(); // cycle|filer|committee -> record
const rec = (f, y, r, filerCol) => {
  const cyc = r[1].split('/')[2]; if (cyc !== y) throw new Error(`${f}: date ${r[1]} outside file year`);
  const committee = /Legal Defense Fund/i.test(r[5]) ? 'Legal Defense Fund' : /Recall/i.test(r[5]) ? sq(r[5].replace(/^\d{4}\s+/, '').replace(/\s*CE Report.*$/, '').replace(/\s*CE Filing.*$/, '')) : null;
  const k = `${cyc}|${sq(r[filerCol])}|${committee || ''}`;
  let e = recs.get(k); if (!e) recs.set(k, e = { name: sq(r[filerCol]), committee, cycle: cyc, from: null, to: null, c: new Map(), p: new Map(), inkind: 0, n: 0 });
  const d = iso(r[1]); if (!e.from || d < e.from) e.from = d; if (!e.to || d > e.to) e.to = d;
  return e;
};
const load = (re, head) => fs.readdirSync(dir).filter(f => re.test(f)).sort().map(f => {
  const all = csv(fs.readFileSync(path.join(dir, f), 'utf8'));
  if (all[0].map(sq).join('|') !== head) throw new Error(f + ' header');
  return [f, f.match(/(\d{4})/)[1], all.slice(1).filter(r => r.length >= 6)];
});
let rows = 0, prows = 0;
for (const [f, y, all] of load(/^contributions_\d{4}\.csv$/, 'Contributor|Date|Amount|Type|Recipient|Report')) for (const r of all) {
  rows++;
  const e = rec(f, y, r, 4), a = amt(r[2]), cn = sq(r[0]);
  const c = e.c.get(cn) || e.c.set(cn, [cn, 0, 0]).get(cn); c[1] += a; c[2]++;
  if (/In Kind/i.test(r[3])) e.inkind += a;
  e.n++;
}
// expenses_{year}.csv: the same download with Expenses chosen (Payee, Date, Amount, Type, Payer, Report); the payer is the filer
for (const [f, y, all] of load(/^expenses_\d{4}\.csv$/, 'Payee|Date|Amount|Type|Payer|Report')) for (const r of all) {
  prows++;
  const e = rec(f, y, r, 4), a = amt(r[2]), pn = sq(r[0]);
  const p = e.p.get(pn) || e.p.set(pn, [pn, 0, 0, new Map()]).get(pn); p[1] += a; p[2]++; p[3].set(sq(r[3]), (p[3].get(sq(r[3])) || 0) + 1);
}
// Report summaries (C&E Report Search): every individual the state lists for election years 2016-2026 and every group, with
// each filer's own report list. A filer-year's totals are its latest online report covering that year (the cumulative
// column runs from the year's first report period). Office, district and party come from the reports and the state's list.
const RP = require('./NV-reports');
const rep = RP.load();
const usd = c => c == null ? null : c / 100;
const checks = [], scans = [];
const lineBy = (p, re) => Object.values(p.lines).find(l => re.test(l.label));
const byName = new Map(); for (const e of recs.values()) { const k = `${e.cycle}|${e.name.toLowerCase()}|${e.committee || ''}`; byName.set(k, e); }
let repRead = 0, repYears = 0, repNew = 0, recNo = 0;
// a name's year takes totals only when every online report the state lists for it is saved (an earlier report's cumulative
// column is not the year's total)
const incomplete = new Set();
for (const f of rep.filers) for (const row of f.reports) {
  const link = row[row.length - 1].split('>').slice(1).join('>');
  if (+row[1] >= 2016 && !/Financial Disclosure/i.test(row[0]) && /ViewCCEReport/.test(link) && !rep.reports.has(link)) incomplete.add(`${row[1]}|${sq(f.name).toLowerCase()}`);
}
for (const f of rep.filers) {
  const years = new Map(); // year -> [{row, p}]
  for (const row of f.reports) {
    const [rname, ryear] = row, link = row[row.length - 1].split('>').slice(1).join('>');
    if (+ryear < 2016 || /Financial Disclosure/i.test(rname)) continue;
    if (!/ViewCCEReport/.test(link)) { scans.push({ filer: f.name, report: rname, year: ryear, filed: row[2], url: link }); continue; }
    const r = rep.reports.get(link); if (!r || incomplete.has(`${ryear}|${sq(f.name).toLowerCase()}`)) continue;
    const p = RP.parse(r.txt, rname); repRead++;
    const y = p.period && p.period.to ? p.period.to.slice(0, 4) : ryear;
    (years.get(y) || years.set(y, []).get(y)).push({ row, p, link });
  }
  for (const [y, list] of years) {
    list.sort((a, b) => ((a.p.period && a.p.period.to) || '').localeCompare((b.p.period && b.p.period.to) || '') || (a.p.filed || '').localeCompare(b.p.filed || '') || (+!!a.p.boxes.AMENDED) - (+!!b.p.boxes.AMENDED));
    const last = list[list.length - 1], p = last.p;
    const ldf = !!p.boxes['LEGAL DEFENSE FUND'];
    const names = [p.name, f.name].filter(Boolean).map(sq);
    let e = null; for (const n of names) { e = byName.get(`${y}|${n.toLowerCase()}|${ldf ? 'Legal Defense Fund' : ''}`); if (e) break; }
    if (!e) { // a filer the state lists with reports for this year but no itemized rows in the download
      e = { name: names[0], committee: ldf ? 'Legal Defense Fund' : null, cycle: y, from: null, to: null, c: new Map(), p: new Map(), inkind: 0, n: 0 };
      recs.set(`${y}|${names[0]}|${e.committee || ''}|report`, e); byName.set(`${y}|${names[0].toLowerCase()}|${e.committee || ''}`, e); repNew++;
    }
    // the older form also has "Total Amount of all Contributions/Expenses of $100 or less" lines: those are not the totals
    const tc = lineBy(p, /^Total Amount of All Contributions(?!.*or less)/i), te = lineBy(p, /^Total Amount of All Expenses(?!.*or less)/i), fb = lineBy(p, /Fund balance/i);
    const cum = l => l ? (l.cum != null ? l.cum : l.period) : null;
    e.raised = usd(cum(tc)); e.spent = usd(cum(te)); e.cash = fb ? usd(fb.period) : null;
    e.office = e.office || p.office || null; e.district = e.district || p.district || null;
    e.party = e.party || (f.years && f.years[y] && f.years[y][0] !== 'Unspecified' ? f.years[y][0] : null);
    e.kind = f.kind === 'group' ? (f.type || null) : 'Candidate';
    e.report = { name: last.row[0], period: p.period ? (p.period.from && p.period.to ? `${p.period.from} to ${p.period.to}` : `${p.period.label}, ${p.period.text}`) : null, filed: p.filed, url: 'https://www.nvsos.gov/SOSCandidateServices/AnonymousAccess/' + last.link.replace('../', '') };
    repYears++;
    e.rec = e.rec || ++recNo;
    // the state's own arithmetic on each report it published for the year: the total lines against the lines they add up
    for (const { row, p: q } of list) {
      const nums = Object.entries(q.lines).map(([n, l]) => [+n, l]);
      for (const [n, l] of nums) {
        const m = /\(Add Lines (\d+) (?:through|and) (\d+)\)/i.exec(l.label); if (!m) continue;
        for (const col of ['period', 'cum']) {
          if (l[col] == null) continue;
          const parts = nums.filter(([k]) => k >= +m[1] && k <= +m[2]).map(([, x]) => x[col]); if (parts.some(v => v == null)) continue;
          checks.push({ who: e.name, rec: e.rec, cycle: y, what: `${row[0]} (filed ${q.filed || row[2]}), line ${n} "${l.label.replace(/\s*\(Add.*$/, '')}" ${col === 'cum' ? 'cumulative' : 'this period'} = lines ${m[1]}-${m[2]}`, ours: usd(parts.reduce((a, b) => a + b, 0)), official: usd(l[col]) });
        }
      }
    }
  }
}
console.log(repRead, 'online report summaries read;', repYears, 'filer-years with stated totals;', repNew, 'filer-years with reports but no itemized rows;', scans.length, 'scanned (PDF) reports 2016+');
// recipients that match exactly one roster officeholder by first+last name, with that name belonging to one recipient only
const byKey = new Map(); for (const e of recs.values()) { const k = key(e.name); if (k) (byKey.get(k) || byKey.set(k, new Set()).get(k)).add(e.name); }
const sets = new Set();
const filers = [];
for (const e of recs.values()) {
  const k = key(e.name), hit = k && rk.get(k), p = hit && hit.length === 1 && byKey.get(k).size === 1 && !e.committee ? hit[0] : null;
  const contributors = [...e.c.values()].map(([n, a, c]) => [n, a / 100, c]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const payees = [...e.p.values()].map(([n, a, c, t]) => [n, a / 100, c, [...t.entries()].sort((x, y) => y[1] - x[1])[0][0]]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  filers.push({ rec: e.rec, id: p ? p.id : null, name: e.name, office: p ? (OFFICE[p.office] || p.office) : e.office || null, district: p ? p.district || null : e.district || null, party: p ? partyName(p.party) || null : e.party || null,
    committee: e.committee, cycle: e.cycle, from: e.from, to: e.to, raised: e.raised ?? null, spent: e.spent ?? null, cash: e.cash ?? null,
    top: contributors.slice(0, 10).map(c => [c[0], c[1]]), contributors, payees,
    inkind: undefined, src: e.report ? { url: e.report.url, label: `Nevada Secretary of State, ${e.report.name} (${e.report.period || e.cycle}, filed ${e.report.filed}); itemized rows from the contributions and expenses download, ${e.cycle}` }
      : { url: 'https://www.nvsos.gov/SOSCandidateServices/AnonymousAccess/CEFDSearchUU/Search.aspx', label: `Nevada Secretary of State, Campaign Finance contributions and expenses download, ${e.cycle} (contributions_${e.cycle}.csv, expenses_${e.cycle}.csv)` } });
}
for (const f of filers) delete f.inkind;
filers.sort((a, b) => a.cycle.localeCompare(b.cycle) || a.name.localeCompare(b.name));
const notes = [
  { text: 'Source: the Nevada Secretary of State\'s Contributions & Expenses data download, one contributions file and one expenses file per calendar year of the transaction date, 2016-2026. Each filer record is one filer (candidate, PAC, party, recall or legal defense committee) for one calendar year; contributors and payees are summed per name as filed, and every type (monetary and in-kind) is included. Amounts in parentheses in the state\'s file are reductions and are subtracted.' },
  { text: 'Raised, spent and cash on hand are the state\'s own figures from each filer\'s latest Contributions and Expenses Report covering the year ("Total Amount of All Contributions" and "Total Amount of All Expenses", cumulative from the year\'s first report period, and the ending fund balance where the form has one). Office and district come from the reports, party from the state\'s candidate list. Officeholders are linked where the filer\'s first and last name match exactly one roster member.' },];
const sources = [{ label: 'Nevada Secretary of State, Campaign Finance (Contributions & Expenses) data download', url: 'https://www.nvsos.gov/SOSCandidateServices/AnonymousAccess/CEFDSearchUU/Search.aspx' },
  { label: 'Nevada Secretary of State, C&E Report Search: candidate and group lists and their Contributions and Expenses Reports', url: 'https://www.nvsos.gov/SOSCandidateServices/AnonymousAccess/CEFDSearchUU/Search.aspx' }];
fs.writeFileSync(path.join(RAW, ST, 'reports', 'scans.json'), JSON.stringify(scans, null, 1));
console.log(rows, 'contribution rows;', prows, 'expense rows;', filers.length, 'filer records;', filers.filter(f => f.id).length, 'linked;', new Set(filers.map(f => f.name)).size, 'distinct recipients;', checks.length, 'checks,', checks.filter(c => c.ours !== c.official).length, 'failed');
write(ST, { authority: 'Nevada Secretary of State', sources, filers, checks, notes });
