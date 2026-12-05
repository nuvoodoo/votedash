'use strict';
// Arizona: Secretary of State, See The Money (https://seethemoney.az.gov), every filer type on the site: candidates, political
// action committees, political parties, organizations, independent expenditures (candidate committees they were made for or
// against) and ballot measures. The site covers state-level filers only (its jurisdiction selector offers only the Arizona
// Secretary of State; other JurisdictionId values return no rows), so no local filers exist in it.
// Files (all downloaded from the site by AZ_fetch.js, cached in RAW/AZ):
//   entities_{s}-{e}_p{1-6}.json   the entity lists the Explore tables load (GetNEWTableData), with the agency's stated totals
//   tx/{s}-{e}/p{24,36,42,54,62,72}_{entityId}.csv   each entity's "All Transactions" Export (CSV) for the cycle
// Cycles are the site's own two-year election cycles: 2015-2016 ... 2025-2026 (2025-26 runs through the latest filed report).
// Checks per filer-cycle: itemized income-type transactions summed = the agency's stated Income; itemized expense-type
// transactions summed = the stated Expense (candidates, PACs, parties); independent expenditures benefited / opposed = the stated
// IE / ballot-measure figures. A transaction is income unless its type is an expense, transfer-out, refund-of-expense or rebate;
// the two loan-repayment and $5-qualifying-contribution turn-in types are in neither the agency's Expense (verified: itemized
// expense = stated Expense for all 835 candidate committees of 2015-16 with them left out) and so are left out of ours too.
// Contributors are every name on an income-type transaction summed per name (refunds net against the same name); payees are every
// name on an expense-type transaction. The export carries no city/state or employer/occupation, so those fields are empty.
const fs = require('fs');
const path = require('path');
const L = require('../lib');
const ST = 'AZ';
const DIR = path.join(L.RAW, ST);
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const CYCLES = [[2015, 2016], [2017, 2018], [2019, 2020], [2021, 2022], [2023, 2024], [2025, 2026]];
const TXPAGE = { 1: 24, 2: 36, 3: 42, 4: 54, 5: 62, 6: 72 };
const TYPE = { 1: 'candidate', 2: 'PAC', 3: 'party', 4: 'organization', 5: 'independent expenditures', 6: 'ballot measure' };
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const dec = f => { const b = fs.readFileSync(f); return (b[1] === 0 ? b.toString('utf16le') : b.toString('utf8')).replace(/^﻿/, ''); };
const iso = d => { const m = /^(\d+)\/(\d+)\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const unq = s => (s || '').replace(/^"|"$/g, '').replace(/""/g, '"').trim();

// expense side of the agency's arithmetic; everything else is income
const EXPENSE = /^(Operating Expense|Other Expenses|Independent Expenditure|Ind\. Expend|Contribute to|Pay Another Committee|Small Expenses|Transfer Out|Expend |Give money|Dispose of Remaining Surplus|Rebate or Refund|Receive Credit|Refund From Contribution to Committee|Refund from Contrib|Refund from Independent|Submit \$5|Payment on )/;
const NEUTRAL = /^(Submit \$5 Qualifying|Payment on .* Loan$)/;   // in the agency's Expense? no: left out (see header)
const kindOf = t => /Individual|Individuals|CCEC \$5|In-State Contributions|Contribution Less/.test(t) && !/Committee|Business/.test(t) ? 'individual'
  : /Candidate or Family|Candidate\/Family|Personal|Loan from Candidate/.test(t) ? 'self'
  : /Part(y|ies)/.test(t) ? 'party'
  : /Committee|PAC/.test(t) ? 'committee' : 'other';

function* txRows(f) {
  for (const l of dec(f).split(/\r?\n/).slice(1)) {
    if (!l.trim()) continue;
    const m = l.match(/^([^,]*),(-?[\d.]+),("(?:[^"]|"")*"|[^,]*),("(?:[^"]|"")*"|[^,]*)(?:,(.*))?$/);
    if (!m) throw new Error('unparsed transaction line in ' + f + ': ' + l);
    yield { d: iso(m[1]), a: cents(m[2]), t: unq(m[3]), n: unq(m[4]), b: (m[5] || '').trim() };
  }
}
const personName = s => { s = s.replace(/<br\s*\/?>\s*\(\d+\)\s*$/i, '').trim(); const m = /^([^,]+),\s*(.+)$/.exec(s); return m ? `${m[2].trim()} ${m[1].trim()}` : s; };
const officeOf = o => {
  o = (o || '').trim(); let m;
  if ((m = /^State Senator - District(?: No\.)? (\d+)/i.exec(o))) return { office: 'State Senate', district: m[1] };
  if ((m = /^State Representative - District(?: No\.)? (\d+)/i.exec(o))) return { office: 'State House', district: m[1] };
  return { office: o || null, district: null };
};

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [], notes = [];
  let contribRows = 0, payeeRows = 0, latest = '';
  const idByEntity = new Map();   // entity id -> roster id (certain matches only)

  // ---- roster links: same chamber/office + district, same last name, first name equal or a prefix of the other (>= 3 letters)
  const seatOf = p => p.office === 'upper' ? { office: 'State Senate', district: String(p.district) } : p.office === 'lower' ? { office: 'State House', district: String(p.district) } : { office: p.office.replace(/\s*\(.*\)$/, ''), district: null };
  const rosterHit = (name, off, dist) => {
    const w = fold(name).split(' ').filter(x => !/^(JR|SR|II|III|IV)$/.test(x)); if (!w.length) return null;
    const hits = roster.filter(p => { const s = seatOf(p); if (s.office !== off || s.district !== dist) return false;
      const rw = fold(p.name).split(' ').filter(x => !/^(JR|SR|II|III|IV)$/.test(x)); const last = rw[rw.length - 1], first = rw[0];
      return w.includes(last) && w.some(x => x !== last && Math.min(x.length, first.length) >= 3 && (x.startsWith(first) || first.startsWith(x))); });
    return hits.length === 1 ? hits[0].id : null;
  };

  for (const [s, e] of CYCLES) {
    const cyc = `${s}–${String(e).slice(2)}`;
    for (const page of [1, 2, 3, 4, 5, 6]) {
      const ents = JSON.parse(fs.readFileSync(path.join(DIR, `entities_${s}-${e}_p${page}.json`), 'utf8'));
      const byId = new Map(); for (const r of ents) { if (!byId.has(r.EntityID)) byId.set(r.EntityID, []); byId.get(r.EntityID).push(r); }
      for (const [id, rows] of byId) {
        // transactions of this entity in this cycle
        const f = path.join(DIR, 'tx', `${s}-${e}`, `p${TXPAGE[page]}_${id}.csv`);
        if (!fs.existsSync(f)) throw new Error('missing raw file ' + f);
        const inc = new Map(), pay = new Map(), kinds = {}; let raised = 0, spent = 0, ben = 0, opp = 0, lo = null, hi = null;
        for (const x of txRows(f)) {
          if (x.d) { if (!lo || x.d < lo) lo = x.d; if (!hi || x.d > hi) hi = x.d; if (x.d > latest) latest = x.d; }
          if (EXPENSE.test(x.t)) {
            if (NEUTRAL.test(x.t)) continue;   // not in the agency's Expense; not a payee either (a turn-in / loan repayment)
            spent += x.a;
            if (page >= 5) { if (/^Benef/i.test(x.b)) ben += x.a; else if (/^Oppos/i.test(x.b)) opp += x.a; }
            const k = fold(x.n); let p = pay.get(k); if (!p) pay.set(k, p = { name: x.n || '(no name filed)', c: 0, n: 0, pur: new Map() });
            p.c += x.a; p.n++; const pu = x.t + (x.b ? ` (${x.b})` : ''); p.pur.set(pu, (p.pur.get(pu) || 0) + x.a);
          } else {
            raised += x.a; const kd = kindOf(x.t); kinds[kd] = (kinds[kd] || 0) + x.a;
            const k = fold(x.n); let c = inc.get(k); if (!c) inc.set(k, c = { name: x.n || '(no name filed)', c: 0, n: 0 });
            c.c += x.a; c.n++;
          }
        }
        const contributors = [...inc.values()].sort((a, b) => b.c - a.c).map(d => [d.name, money(d.c), d.n, '', '']);
        const payees = [...pay.values()].sort((a, b) => b.c - a.c).map(p => [p.name, money(p.c), p.n, [...p.pur.entries()].sort((a, b) => b[1] - a[1]).map(y => y[0])[0] || '']);
        contribRows += contributors.length; payeeRows += payees.length;
        // the agency's stated figures, summed over the entity's rows (a candidate listed for two offices appears twice)
        const sum = k => cents(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0));
        const primary = rows.slice().sort((a, b) => (Number(b.Income) || 0) + (Number(b.Expense) || 0) - (Number(a.Income) || 0) - (Number(a.Expense) || 0))[0];
        const cycTo = e >= 2026 ? (hi && hi > `${e}-01-01` ? latest : hi || `${e}-12-31`) : `${e}-12-31`;
        const recs = rows.map((r, i) => {
          const isP = r === primary;
          const o = page === 1 ? officeOf(r.OfficeName) : page === 6 ? { office: 'Ballot measure', district: r.Identifier || null } : { office: null, district: null };
          const nm = page === 1 ? personName(r.EntityLastName) : page === 6 ? String(r.BallotName || '').replace(/\*$/, '').trim() : String(r.EntityLastName || '').replace(/<br\s*\/?>.*$/i, '').replace(/^#\d+\s+/, '').trim();
          const rec = filers.length;
          const rr = { name: nm, office: o.office, district: o.district, party: r.PartyName || null, committee: r.CommitteeName || null, id: null, cycle: cyc, from: `${s}-01-01`, to: cycTo,
            raised: page <= 4 && r.Income != null ? Number(r.Income) : null, spent: r.Expense != null ? Number(r.Expense) : (page === 5 ? (Number(r.IESupport) || 0) + (Number(r.IEOpposition) || 0) : page === 6 ? (Number(r.BMEFor) || 0) + (Number(r.BMEAgainst) || 0) : null),
            cash: r.CashBalance != null ? Number(r.CashBalance) : null, type: TYPE[page], entityId: id, rec,
            ie: page === 1 || page === 2 || page === 4 || page === 5 ? { for: Number(r.IEFor ?? r.IESupport) || 0, against: Number(r.IEAgainst ?? r.IEOpposition) || 0 } : undefined,
            bme: page === 2 || page === 4 || page === 6 ? { for: Number(r.BMEFor) || 0, against: Number(r.BMEAgainst) || 0 } : undefined,
            entityKind: r.EntityTypeName || undefined,
            src: { url: `https://seethemoney.az.gov/Reporting/Explore#Page=${page === 1 ? 11 : 23}|startYear=${s}|endYear=${e}|entityId=${id}`, label: 'Arizona Secretary of State, See The Money' } };
          if (page === 1) { const lk = rosterHit(nm, o.office, o.district); if (lk) idByEntity.set(id, lk); }
          if (isP) { rr.top = contributors.slice(0, 10).map(x => [x[0], x[1]]); rr.contributors = contributors; rr.payees = payees; rr.kinds = Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, money(v)])); }
          filers.push(rr);
          return rr;
        });
        const P = recs[rows.indexOf(primary)];
        const tag = `${cyc} ${P.name} (entity ${id})`;
        const add = (what, ours, official) => checks.push({ rec: P.rec, who: id, cycle: cyc, what: `${tag}: ${what}`, ours: money(ours), official: money(official) });
        const note = rows.length > 1 ? ` (entity listed ${rows.length} times: figures summed)` : '';
        if (page <= 4) {
          if (rows.some(r => r.Income != null)) add('itemized income-type transactions = stated Income' + note, raised, sum('Income'));
          if (rows.some(r => r.Expense != null)) add('itemized expense-type transactions = stated Expense' + note, spent, sum('Expense'));
        } else if (page === 5) {
          add('independent expenditures benefited = stated IE For', ben, sum('IESupport'));
          add('independent expenditures opposed = stated IE Against', opp, sum('IEOpposition'));
        } else {
          add('ballot-measure expenditures benefited = stated For', ben, sum('BMEFor'));
          add('ballot-measure expenditures opposed = stated Against', opp, sum('BMEAgainst'));
        }
        if (page <= 4 && rows.length > 1) notes.push(`${tag}: listed ${rows.length} times by the agency (${rows.map(r => r.OfficeName || '(no office)').join('; ')}); the itemized transactions are attached to the row with the most activity and checked against the rows' summed totals`);
      }
    }
  }
  // roster ids: every record of a linked entity (a candidate keeps one entity id across cycles and offices)
  let linked = 0;
  for (const f of filers) { if (f.type === 'candidate' && idByEntity.has(f.entityId)) { f.id = idByEntity.get(f.entityId); linked++; } delete f.entityId; }
  const rosterLeft = roster.filter(p => ![...idByEntity.values()].includes(p.id)).map(p => `${p.name} (${p.office}${p.district ? ' ' + p.district : ''})`);
  if (rosterLeft.length) notes.push(`officeholders with no certain match to a See The Money candidate committee (shipped unlinked): ${rosterLeft.join('; ')}`);
  notes.push('See The Money lists state-level filers only; its jurisdiction selector offers only the Arizona Secretary of State. The Export files carry no contributor city/state or employer/occupation.');
  console.log(`${filers.length} filer records, ${linked} linked; ${contribRows} contributor rows, ${payeeRows} payee rows`);
  L.write(ST, { authority: 'Arizona Secretary of State, Campaign Finance (See The Money)', cycle: null,
    sources: [{ label: 'Arizona Secretary of State, See The Money: entity lists and All Transactions exports for every cycle 2015–16 to 2025–26', url: 'https://seethemoney.az.gov/Reporting/Explore' }],
    filers, checks, notes });
}
main();
