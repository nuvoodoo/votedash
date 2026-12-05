'use strict';
// Massachusetts — Office of Campaign and Political Finance (OCPF) bulk "report data by year" downloads, 2016 through the
// latest filed report of 2026. EVERY registered filer that filed a report in a calendar year gets one record for that year
// (cycle = the calendar year, which is how OCPF files and publishes): candidate committees for every office (state,
// county, city/town), PACs, independent-expenditure PACs, ballot question committees, state and local party committees,
// segregated accounts, people's committees and local filers.
// Totals: raised/spent = the sums of the filer's own summary reports for the year (initial, year-end, dissolution,
// transition, pre-primary/pre-election/post-election, mid-year, ballot-question and municipal reports; External Activity
// Reports (type 13) restate activity already in the year-end report and are not added). A depository candidate whose
// bank reports run past its last summary report (the current year, before the Year-End Report is filed) is totalled from
// the monthly bank reports instead. cash = end balance of the latest summary report plus savings (or the bank end balance).
// Contributors = every contribution record (individual, committee, union/association, business, payroll deduction, candidate
// loan, IEPAC transfer, segregated-fund donation) on the filer's reports, summed per contributor; in-kind contributions are
// listed separately (inkind). Payees = every itemized expenditure record on the filer's reports, summed per payee.
// Checks per filer record: (1) each summary report: start balance + receipts − expenditures = end balance; (2) each summary
// report that follows another starts with the previous report's end balance; (3) the itemized receipt records on the
// filer's reports = the reports' stated itemized receipts; (4) itemized expenditure records = stated itemized expenditures;
// (5) for depository candidates, the bank reports' receipts and expenditures = the summary reports'. A failed check is
// published on the filer as a discrepancy with both figures.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const L = require('../lib');

const ST = 'MA';
const BASE = 'https://ocpf2.blob.core.windows.net/downloads/data2/';
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MA.json');

const cents = v => { const n = L.num(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const $ = c => c / 100;
const has = v => v !== undefined && v !== null && String(v).trim() !== '';
const tab = f => L.text(f).split(/\r?\n/).filter(Boolean).map(l => l.split('\t').map(s => s.replace(/^"|"$/g, '').trim()));
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ORD = { first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th', eleventh: '11th', twelfth: '12th', thirteenth: '13th', fourteenth: '14th', fifteenth: '15th', sixteenth: '16th', seventeenth: '17th', eighteenth: '18th', nineteenth: '19th', twentieth: '20th' };
const dnorm = s => norm(s).replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map(w => ORD[w] || w).join(' ');
const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
const lastOf = n => { const w = norm(n).replace(/[^a-z' -]/g, ' ').split(/\s+/).filter(Boolean).filter(x => !SUFFIX.test(x)); return w[w.length - 1]; };
const STATEWIDE = { 'Governor': 'governor', 'Lieutenant Governor': 'lieutenant governor', 'Attorney General': 'attorney general', 'Secretary of the Commonwealth': 'secretary of state', 'Treasurer and Receiver-General': 'treasurer of the commonwealth', 'State Auditor': 'auditor' };

// report types (OCPF readme): summary reports carry start/end balances and period totals; bank reports 70-72
const SUMMARY = new Set([10, 11, 12, 14, 15, 16, 20, 21, 22, 23, 24, 25, 26, 28, 29, 30, 31, 32, 33, 35, 36, 37, 40, 41, 42, 43, 44, 45, 46, 48, 49, 50, 51, 52, 55, 56, 57, 110, 111, 113, 114, 116]);
const DEPOSITORY_SUMMARY = new Set([10, 11, 12, 14, 15, 16]);
const BANK = new Set([70, 71, 72]);
// item record types (OCPF readme)
const CONTRIB = { 201: 'individual', 202: 'committee', 203: 'other', 206: 'self', 209: 'other', 210: 'other', 211: 'other', 230: 'other' };
const INKIND = new Set([401, 402, 403, 405]);
const EXPEND = new Set([301, 302, 303, 304, 305, 307, 308, 309, 310, 314, 315, 316, 317, 319, 331, 332]);
// account type codes (OCPF data dictionary)
const KIND = { D: 'Candidate committee', U: 'Candidate committee', Z: 'Candidate committee', P: 'PAC', I: 'Independent expenditure PAC', X: 'Ballot question committee', E: 'State party committee', L: 'Local party committee', V: 'Segregated account', Y: "People's committee", N: 'Local filer', O: 'Local filer', B: 'Depository bank' };
const STATE_OFFICE = /^(House|Senate|Statewide|Governor's Council)/;

async function main() {
  const sources = [];
  const fz = L.get(ST, `${BASE}ocpf-filers.zip`);
  const ffiles = L.unzip(fz);
  sources.push({ label: 'OCPF filer database (all filers, candidates, PACs, local party committees)', url: `${BASE}ocpf-filers.zip` });
  const fr = tab(ffiles.find(f => /all_filers\.txt$/.test(f))); const fh = fr.shift(); const fi = Object.fromEntries(fh.map((k, i) => [k.replace(/^﻿/, ''), i]));
  const filerInfo = new Map(fr.map(r => [r[0], r]));
  const cr = tab(ffiles.find(f => /candidates\.txt$/.test(f))); const ch = cr.shift(); const ci = Object.fromEntries(ch.map((k, i) => [k.replace(/^﻿/, ''), i]));
  const cands = cr.filter(r => !r[ci['Closed Date']] && ['House', 'Senate', 'Statewide'].includes(r[ci['Office Type Held']]));
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const match = new Map(); // cpf -> roster person
  const unmatched = [];
  for (const p of roster) {
    let office, dist;
    if (p.office === 'lower') { office = 'House'; dist = dnorm(p.district); }
    else if (p.office === 'upper') { office = 'Senate'; dist = dnorm(p.district); }
    else if (STATEWIDE[p.office]) { office = 'Statewide'; dist = STATEWIDE[p.office]; }
    else { unmatched.push(p.name + ' (office ' + p.office + ')'); continue; }
    const hits = cands.filter(r => r[ci['Office Type Held']] === office && dnorm(r[ci['District Name Held']]) === dist && lastOf(r[ci['Candidate Last Name']]) === lastOf(p.name));
    if (hits.length === 1) match.set(hits[0][0], p);
    else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length} committees)`);
  }

  const filers = [], checks = [];
  const stat = { overlaps: 0, bankBasis: 0, noSummary: 0 };
  for (const y of YEARS) {
    const z = L.get(ST, `${BASE}ocpf-${y}-reports.zip`);
    const files = L.unzip(z);
    sources.push({ label: `OCPF filer report data ${y} (reports and report items, tab-delimited)`, url: `${BASE}ocpf-${y}-reports.zip` });
    const rr = tab(files.find(f => /reports\.txt$/.test(f))); const rh = rr.shift(); const ri = Object.fromEntries(rh.map((k, i) => [k.replace(/^﻿/, ''), i]));
    const recs = new Map(); // cpf -> record under construction
    const byReport = new Map(); // report id -> record
    for (const r of rr) {
      const cpf = r[ri.CPF_ID];
      let o = recs.get(cpf);
      if (!o) recs.set(cpf, o = { cpf, reps: [], contrib: new Map(), inkind: new Map(), pay: new Map(), bankPay: new Map(), kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 }, itemRec: 0, itemExp: 0 });
      const t = +r[ri.Report_Type_ID];
      const rep = { id: r[ri.Report_ID], t, bank: r[ri.Filer_CPF_ID], start: iso(r[ri.Start_Date]), end: iso(r[ri.End_Date]), sb: r[ri.Start_Balance], rec: r[ri.Receipts_Total], exp: r[ri.Expenditures_Total], eb: r[ri.End_Balance], itmRec: r[ri.Receipts_Itemized_Total], itmExp: r[ri.Expenditures_Itemized_Total], sav: r[ri.Savings_Total], row: r };
      o.reps.push(rep); byReport.set(rep.id, { o, t });
    }
    // report items, streamed
    const f = files.find(x => /report-items\.txt$/.test(x));
    const rl = readline.createInterface({ input: fs.createReadStream(f, 'utf8'), crlfDelay: Infinity });
    let hi = null;
    for await (const line of rl) {
      const r = line.split('\t').map(s => s.replace(/^"|"$/g, '').trim());
      if (!hi) { hi = Object.fromEntries(r.map((k, i) => [k.replace(/^﻿/, ''), i])); continue; }
      const own = byReport.get(r[hi.Report_ID]); if (!own) continue;
      const { o, t } = own; const rt = +r[hi.Record_Type_ID]; const amt = cents(r[hi.Amount]);
      const bankRep = BANK.has(t);
      if (!bankRep && rt >= 200 && rt < 300 && rt !== 220 && rt !== 212) o.itemRec += amt;
      if (!bankRep && EXPEND.has(rt)) o.itemExp += amt;
      const name = [r[hi.First_Name], r[hi.Name]].filter(Boolean).join(' ').replace(/\s+/g, ' ');
      const place = [r[hi.City], r[hi.State]].filter(Boolean).join(', ');
      if (!bankRep && (CONTRIB[rt] || INKIND.has(rt))) {
        const m = CONTRIB[rt] ? o.contrib : o.inkind;
        const k = name.toLowerCase() + '|' + place.toLowerCase();
        let e = m.get(k); if (!e) m.set(k, e = { name, a: 0, n: 0, place, emp: [r[hi.Employer], r[hi.Occupation]].filter(Boolean).join(' / ') });
        e.a += amt; e.n++;
        if (CONTRIB[rt]) o.kinds[CONTRIB[rt]] += amt;
      } else if (!bankRep && EXPEND.has(rt)) {
        const k = name.toLowerCase();
        let e = o.pay.get(k); if (!e) o.pay.set(k, e = { name, a: 0, n: 0, why: r[hi.Description] || '' });
        e.a += amt; e.n++;
      } else if (bankRep && rt === 311) {
        const nm = r[hi.Clarified_Name] || name, k = nm.toLowerCase();
        let e = o.bankPay.get(k); if (!e) o.bankPay.set(k, e = { name: nm, a: 0, n: 0, why: r[hi.Clarified_Purpose] || r[hi.Description] || '' });
        e.a += amt; e.n++;
      }
    }

    for (const o of recs.values()) {
      const cpf = o.cpf, rec = `${cpf}|${y}`;
      const info = filerInfo.get(cpf);
      const last = o.reps.slice().sort((a, b) => (a.end || '').localeCompare(b.end || '') || +a.id - +b.id).pop().row;
      const sum = o.reps.filter(x => SUMMARY.has(x.t) && x.start && x.end).sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
      const bank = o.reps.filter(x => BANK.has(x.t) && x.start !== undefined);
      const bankDated = bank.map(b => ({ ...b, start: b.start || b.end })).filter(b => b.end);
      const deposits = o.reps.filter(x => x.t === 60);
      const chk = (what, ours, official) => checks.push({ rec, what: `${y} ${what}`, ours, official });
      let raised = null, spent = null, cash = null, from = null, to = null, basis = 'summary reports';
      const S = { from: sum.length ? sum[0].start : null, to: sum.length ? sum.reduce((m, x) => x.end > m ? x.end : m, '') : null };
      const Bk = { from: bankDated.length ? bankDated.reduce((m, x) => x.start < m ? x.start : m, '9') : null, to: bankDated.length ? bankDated.reduce((m, x) => x.end > m ? x.end : m, '') : null };
      const depository = o.reps.some(x => DEPOSITORY_SUMMARY.has(x.t)) || bank.length > 0;
      if (sum.length) {
        // depository summary reports (D102 year-end etc.) carry no running balance: their start balance is blank, so the balance arithmetic is checked on the bank reports instead
        sum.filter(s => !DEPOSITORY_SUMMARY.has(s.t)).forEach((s, i, arr) => {
          if (has(s.eb)) chk(`${s.row[ri.Report_Type_Description]} ${s.id} (${s.start}..${s.end}): start balance + receipts − expenditures = end balance`, $(cents(s.sb) + cents(s.rec) - cents(s.exp)), $(cents(s.eb)));
          const prev = arr[i - 1];
          if (prev && s.start > prev.end && has(prev.eb) && has(s.sb)) chk(`${s.row[ri.Report_Type_Description]} ${s.id} start balance = previous report ${prev.id} end balance`, $(cents(s.sb)), $(cents(prev.eb)));
          if (prev && s.start <= prev.end) stat.overlaps++;
        });
      }
      const useBank = bankDated.length && (!sum.length || Bk.to > S.to);
      if (useBank) {
        basis = 'monthly bank reports';
        stat.bankBasis++;
        raised = bankDated.reduce((s, b) => s + cents(b.rec), 0); spent = bankDated.reduce((s, b) => s + cents(b.exp), 0);
        from = Bk.from; to = Bk.to;
        // one chain per reporting bank
        const chains = new Map();
        for (const b of bankDated.sort((a, c) => a.start.localeCompare(c.start))) (chains.get(b.bank) || chains.set(b.bank, []).get(b.bank)).push(b);
        let c = 0;
        for (const ch of chains.values()) {
          ch.forEach((b, i) => {
            if (has(b.eb)) chk(`bank report ${b.id} (${b.start}..${b.end}): start balance + receipts − expenditures = end balance`, $(cents(b.sb) + cents(b.rec) - cents(b.exp)), $(cents(b.eb)));
            if (i && has(b.sb) && has(ch[i - 1].eb)) chk(`bank report ${b.id} start balance = previous bank report ${ch[i - 1].id} end balance`, $(cents(b.sb)), $(cents(ch[i - 1].eb)));
          });
          c += cents(ch[ch.length - 1].eb);
        }
        cash = c;
      } else if (sum.length) {
        raised = sum.reduce((s, x) => s + cents(x.rec), 0); spent = sum.reduce((s, x) => s + cents(x.exp), 0);
        from = S.from; to = S.to;
        const lastSum = sum.reduce((m, x) => x.end >= m.end ? x : m, sum[0]);
        if (has(lastSum.eb)) cash = cents(lastSum.eb) + (has(lastSum.sav) ? cents(lastSum.sav) : 0);
        if (bankDated.length) {
          const inWin = bankDated.filter(b => b.end >= S.from && b.end <= S.to);
          if (inWin.length) {
            chk('bank reports receipts = summary reports receipts', $(inWin.reduce((s, b) => s + cents(b.rec), 0)), $(raised));
            chk('bank reports expenditures = summary reports expenditures', $(inWin.reduce((s, b) => s + cents(b.exp), 0)), $(spent));
          }
        }
      } else {
        stat.noSummary++;
        const ds = o.reps.filter(x => x.t === 60 || x.t === 61);
        if (ds.length) { raised = ds.reduce((s, x) => s + cents(x.rec), 0); basis = 'deposit reports (no summary report filed)'; }
        const dts = o.reps.map(x => x.end).filter(Boolean).sort();
        from = dts[0] || null; to = dts[dts.length - 1] || null;
      }
      // itemized records vs the reports' stated itemized totals (reports that carry their own items; bank reports and the
      // depository summary reports do not list receipts)
      const carrying = o.reps.filter(x => !BANK.has(x.t) && !DEPOSITORY_SUMMARY.has(x.t) && x.t !== 13 && x.t !== 80 && x.t !== 90 && x.t !== 63);
      if (o.itemRec || carrying.some(x => cents(x.itmRec))) chk(`itemized receipt records on ${carrying.length} reports = the reports' stated itemized receipts`, $(o.itemRec), $(carrying.reduce((s, x) => s + cents(x.itmRec), 0)));
      const expRep = o.reps.filter(x => SUMMARY.has(x.t) && !DEPOSITORY_SUMMARY.has(x.t));
      if (expRep.length) chk(`itemized expenditure records = the summary reports' stated itemized expenditures`, $(o.itemExp), $(expRep.reduce((s, x) => s + cents(x.itmExp), 0)));

      const rows = m => [...m.values()].sort((a, b) => b.a - a.a);
      const contributors = rows(o.contrib).map(e => [e.name, $(e.a), e.n, e.place, e.emp]);
      const inkind = rows(o.inkind).map(e => [e.name, $(e.a), e.n, e.place, e.emp]);
      const payList = o.pay.size ? o.pay : o.bankPay;
      const payees = rows(payList).map(e => [e.name, $(e.a), e.n, e.why]);
      const code = info ? info[1] : '';
      const candName = [last[ri.OCPF_Candidate_First_Name], last[ri.OCPF_Candidate_Last_Name]].filter(Boolean).join(' ').replace(/\s+/g, ' ');
      const isCand = !!candName && (info ? ['D', 'U', 'Z', 'N', 'O', 'S', 'd', 'u', 'z'].includes(code) || !KIND[code] : true) && !/^(P|I|X|E|L|V|Y|B)$/.test(code);
      const office = last[ri.OCPF_Office] || null;
      const linked = match.get(cpf);
      const party = info ? (info[fi['Party Affiliation']] || null) : null;
      filers.push({
        rec,
        name: linked ? linked.name : (isCand ? candName : (last[ri.OCPF_Full_Name] || (info && info[2]) || cpf)),
        office: linked ? linked.office : (isCand && office && office !== 'N/A' ? office : null),
        district: linked ? linked.district : (isCand && has(last[ri.OCPF_District]) && last[ri.OCPF_District] !== 'N/A' ? last[ri.OCPF_District] : null),
        party: linked ? (party || linked.party) : party,
        committee: last[ri.OCPF_Comm_Name] || (info && info[2]) || null,
        id: linked ? linked.id : null,
        type: KIND[code.toUpperCase()] || (code ? `Account type ${code}` : null),
        local: isCand && office && !STATE_OFFICE.test(office) ? true : null,
        cycle: String(y), from, to,
        raised: raised === null ? null : $(raised), spent: spent === null ? null : $(spent), cash: cash === null ? null : $(cash),
        top: contributors.slice(0, 10).map(c => [c[0], c[1]]),
        kinds: Object.fromEntries(Object.entries(o.kinds).map(([k, v]) => [k, $(v)])),
        contributors: contributors.length ? contributors : null,
        inkind: inkind.length ? inkind : null,
        payees: payees.length ? payees : null,
        basis,
        src: { url: `https://www.ocpf.us/Filers?q=${cpf}`, label: `OCPF filer ${cpf}` },
      });
    }
    console.log(y, recs.size, 'filers; total records', filers.length, 'checks', checks.length);
  }
  if (unmatched.length) console.log('unmatched roster:', unmatched.length, unmatched.join('; '));
  console.log(stat);
  const notes = [
    'One record per filer per calendar year (OCPF files and publishes by calendar year). Every registered filer that filed a report that year is included: candidate committees for state, county and city/town offices (marked local), PACs, independent-expenditure PACs, ballot question committees, state and local party committees, segregated accounts, people\'s committees and local filers.',
    'Totals are the sums of the filer\'s own summary reports for the year; External Activity Reports restate activity in the year-end report and are not added. A depository candidate whose monthly bank reports run past its last summary report is totalled from the bank reports (basis field). Contributor and payee lists are the itemized records on the filer\'s reports; contributions of $50 or less a year from one source are not itemized by OCPF.',
  ];
  L.write(ST, { authority: 'Massachusetts Office of Campaign and Political Finance (OCPF)', cycle: '2016–2026', sources, filers, checks, notes });
}
main().catch(e => { console.error(e); process.exit(1); });

