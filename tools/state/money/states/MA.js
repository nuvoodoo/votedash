'use strict';
// Massachusetts — Office of Campaign and Political Finance (OCPF) bulk "report data by year" downloads.
// Every state candidate is a depository filer: the bank files a monthly Bank Report (type 70) with the account's
// start balance, credits, debits and end balance, the committee files Deposit Reports (type 60) itemizing each deposit,
// and a Year-End Report (type 11) states the calendar-year totals.
// Period: Jan 1, 2025 through the end of the latest bank report filed (the 2025-26 cycle for the Nov 3, 2026 election).
// raised/spent = sums of the bank reports' stated receipts/expenditures; cash = "cash on hand" OCPF states for the
// latest bank report (its report page JSON at api.ocpf.us/report/{id}: bank end balance + savings balance).
// top = itemized contributions on the deposit reports dated in the period.
// Checks per filer: (b) bank report chain — each start balance = previous end balance, and start + receipts −
// expenditures = end for every report; (c) the 2025 Year-End Report's receipts/expenditures = our sums of the 2025
// bank reports; (a) itemized contribution records on the deposit reports = the reports' stated itemized totals.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const L = require('../lib');

const ST = 'MA';
const BASE = 'https://ocpf2.blob.core.windows.net/downloads/data2/';
const YEARS = ['2025', '2026'];
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MA.json');

const cents = v => { const n = L.num(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const $ = c => c / 100;
// a money string from the OCPF report pages: "$1,234.56", negatives as "($1.00)" or "-$1.00"
const dollars = s => { s = String(s); return (/^\(|^-/.test(s) ? -1 : 1) * cents(s.replace(/[()$,-]/g, '')); };
const tab = f => L.text(f).split(/\r?\n/).filter(Boolean).map(l => l.split('\t').map(s => s.replace(/^"|"$/g, '').trim()));
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ORD = { first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th', eleventh: '11th', twelfth: '12th', thirteenth: '13th', fourteenth: '14th', fifteenth: '15th', sixteenth: '16th', seventeenth: '17th', eighteenth: '18th', nineteenth: '19th', twentieth: '20th' };
const dnorm = s => norm(s).replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map(w => ORD[w] || w).join(' ');
const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
const lastOf = n => { const w = norm(n).replace(/[^a-z' -]/g, ' ').split(/\s+/).filter(Boolean).filter(x => !SUFFIX.test(x)); return w[w.length - 1]; };
const STATEWIDE = { 'Governor': 'governor', 'Lieutenant Governor': 'lieutenant governor', 'Attorney General': 'attorney general', 'Secretary of the Commonwealth': 'secretary of state', 'Treasurer and Receiver-General': 'treasurer of the commonwealth', 'State Auditor': 'auditor' };
// contribution record types (readme): individual, committee, union/association, business/corporation, payroll deduction, candidate loan
const CONTRIB = { 201: 'individual', 202: 'committee', 203: 'other', 211: 'other', 210: 'other', 206: 'self' };

async function main() {
  const sources = [];
  const files = {};
  for (const y of YEARS) {
    const z = L.get(ST, `${BASE}ocpf-${y}-reports.zip`);
    files[y] = L.unzip(z);
    sources.push({ label: `OCPF filer report data ${y} (reports + report items, tab-delimited)`, url: `${BASE}ocpf-${y}-reports.zip` });
  }
  const fz = L.get(ST, `${BASE}ocpf-filers.zip`);
  const ffiles = L.unzip(fz);
  sources.push({ label: 'OCPF filer database', url: `${BASE}ocpf-filers.zip` });

  // candidates currently holding a state office
  const cr = tab(ffiles.find(f => /candidates\.txt$/.test(f))); const ch = cr.shift(); const ci = Object.fromEntries(ch.map((k, i) => [k, i]));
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
    if (hits.length === 1) match.set(hits[0][0], { p, r: hits[0] });
    else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length} committees)`);
  }

  // reports of the matched committees
  const reps = [];
  for (const y of YEARS) {
    const rr = tab(files[y].find(f => /reports\.txt$/.test(f))); const rh = rr.shift(); const ri = Object.fromEntries(rh.map((k, i) => [k, i]));
    for (const r of rr) if (match.has(r[ri.CPF_ID])) reps.push({ id: r[ri.Report_ID], cpf: r[ri.CPF_ID], bank: r[ri.Filer_CPF_ID], type: +r[ri.Report_Type_ID], start: iso(r[ri.Start_Date]), end: iso(r[ri.End_Date]), sb: r[ri.Start_Balance], rec: r[ri.Receipts_Total], exp: r[ri.Expenditures_Total], eb: r[ri.End_Balance], itm: r[ri.Receipts_Itemized_Total], year: y });
  }
  const depIds = new Set(reps.filter(r => r.type === 60).map(r => r.id));
  const items = new Map(); // report id -> [{type, amount(cents), name}]
  for (const y of YEARS) {
    const f = files[y].find(x => /report-items\.txt$/.test(x));
    const rl = readline.createInterface({ input: fs.createReadStream(f, 'utf8'), crlfDelay: Infinity });
    let hi = null;
    for await (const line of rl) {
      const r = line.split('\t').map(s => s.replace(/^"|"$/g, '').trim());
      if (!hi) { hi = Object.fromEntries(r.map((k, i) => [k.replace(/^﻿/, ''), i])); continue; }
      const rid = r[hi.Report_ID]; if (!depIds.has(rid)) continue;
      const t = +r[hi.Record_Type_ID];
      const name = [r[hi.First_Name], r[hi.Name]].filter(Boolean).join(' ').replace(/\s+/g, ' ');
      (items.get(rid) || items.set(rid, []).get(rid)).push({ t, a: cents(r[hi.Amount]), name });
    }
  }

  const filers = [], checks = [], noBank = [];
  for (const [cpf, { p, r }] of match) {
    const mine = reps.filter(x => x.cpf === cpf);
    const bank = mine.filter(x => x.type === 70 && x.start >= '2025-01-01').sort((a, b) => a.start.localeCompare(b.start));
    if (!bank.length) { noBank.push(p.name); continue; }
    const from = bank[0].start, to = bank[bank.length - 1].end;
    let raised = 0, spent = 0, cash = 0;
    // one chain per reporting bank (a committee that changes banks has two accounts for a while)
    const chains = new Map();
    for (const b of bank) (chains.get(b.bank) || chains.set(b.bank, []).get(b.bank)).push(b);
    for (const chain of chains.values()) {
      chain.forEach((b, i) => {
        raised += cents(b.rec); spent += cents(b.exp);
        checks.push({ who: p.id, what: `bank report ${b.id} (${b.start}..${b.end}): start + receipts − expenditures = end`, ours: $(cents(b.sb) + cents(b.rec) - cents(b.exp)), official: $(cents(b.eb)) });
        if (i) checks.push({ who: p.id, what: `bank report ${b.id} start balance = previous bank report ${chain[i - 1].id} end balance`, ours: $(cents(b.sb)), official: $(cents(chain[i - 1].eb)) });
      });
    }
    // cash on hand as OCPF states it on the latest bank report (bank end balance + savings balance); an account that
    // stopped reporting earlier must have been emptied, and only one account may still be reporting
    const ends = [...chains.values()].map(c => c[c.length - 1]);
    const live = ends.filter(e => e.end === to);
    if (live.length !== 1 || ends.some(e => e.end !== to && cents(e.eb) !== 0)) cash = null;
    else {
      const j = JSON.parse(L.text(L.get(ST, `https://api.ocpf.us/report/${live[0].id}`, `api-report-${live[0].id}.json`)));
      checks.push({ who: p.id, what: `OCPF report page ${live[0].id} end balance = bulk data end balance`, ours: $(cents(live[0].eb)), official: $(dollars(j.endBalance)) });
      cash = dollars(j.cashOnHand);
    }
    const ye = mine.filter(x => x.type === 11 && x.start === '2025-01-01' && x.end === '2025-12-31');
    if (ye.length === 1) {
      const b25 = bank.filter(b => b.end <= '2025-12-31');
      checks.push({ who: p.id, what: `2025 Year-End Report ${ye[0].id} receipts = sum of 2025 bank reports`, ours: $(b25.reduce((s, b) => s + cents(b.rec), 0)), official: $(cents(ye[0].rec)) });
      checks.push({ who: p.id, what: `2025 Year-End Report ${ye[0].id} expenditures = sum of 2025 bank reports`, ours: $(b25.reduce((s, b) => s + cents(b.exp), 0)), official: $(cents(ye[0].exp)) });
    }
    // deposit reports dated within the period
    const deps = mine.filter(x => x.type === 60 && x.end >= from && x.end <= to);
    const tot = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    let itemSum = 0, statedItm = 0;
    for (const d of deps) {
      statedItm += cents(d.itm);
      for (const it of items.get(d.id) || []) {
        // receipt records (2xx) except the unitemized aggregate (220) and refunded merchant fees (212), which the
        // reports leave out of their itemized-receipts line
        if (it.t >= 200 && it.t < 300 && it.t !== 220 && it.t !== 212) itemSum += it.a;
        if (!CONTRIB[it.t]) continue;
        kinds[CONTRIB[it.t]] += it.a;
        tot.set(it.name, (tot.get(it.name) || 0) + it.a);
      }
    }
    checks.push({ who: p.id, what: `itemized receipt records on ${deps.length} deposit reports = the reports' stated itemized receipts`, ours: $(itemSum), official: $(statedItm) });
    filers.push({
      name: `${r[ci['Candidate First Name']]} ${r[ci['Candidate Last Name']]}`, office: p.office, district: p.district, party: r[ci['Party Affiliation']] || p.party,
      committee: r[ci.Comm_Name] || null, id: p.id, from, to,
      raised: $(raised), spent: $(spent), cash: cash === null ? null : $(cash),
      top: [...tot].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, a]) => [n, $(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: `https://www.ocpf.us/Filers?q=${cpf}`, label: `OCPF filer ${cpf}` },
    });
  }
  if (unmatched.length) console.log('unmatched roster:', unmatched.length, unmatched.join('; '));
  if (noBank.length) console.log('no 2025-26 bank reports:', noBank.join('; '));
  L.write(ST, { authority: 'Massachusetts Office of Campaign and Political Finance (OCPF)', cycle: '2025–26', sources, filers, checks });
}
main().catch(e => { console.error(e); process.exit(1); });
