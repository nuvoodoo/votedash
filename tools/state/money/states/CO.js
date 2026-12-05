'use strict';
// Colorado — Secretary of State, TRACER (Transparency in Colorado Campaign Finance) public bulk data downloads:
//   {year}_ContributionData / _ExpenditureData / _LoanData (https://tracer.sos.colorado.gov/PublicSite/DataDownload.aspx),
//   one file per year the reports were FILED, 2015-2026, every committee's itemized and non-itemized receipts, spending, loans.
//   Candidate Search export (TRACER CandidateSearch.aspx, CSV export per election year, all statuses) gives each candidacy's
//   office, district and party (tied to a committee by the candidate's name and election year).
// Filers: EVERY committee in the files, every type. Candidate committees whose candidate is registered for a state office (Governor,
//   Lt. Governor, Secretary of State, Attorney General, State Treasurer, Colorado Senate and House, CU Regent, State Board of Education,
//   District Attorney, district/appellate judges) carry that office and district and link to officeholders; candidate committees of a local
//   office carry the office as filed with local: true; party, political, issue, small donor, independent expenditure, 527 and federal PAC
//   committees carry their committee type as the office.
// Cycles: two-year cycles ending in an even year (2015-16 ... 2025-26) by the DATE of each receipt/expenditure/loan; one filer
//   record per committee per cycle; from/to = first and last transaction date in the cycle.
// raised = every receipt row not superseded by an amendment (itemized, non-itemized, in-kind, other receipts) net of
//   "Returned Contributions"; spent = every expenditure row not superseded, net of "Returned Expenditure". Loans are not in
//   raised/spent: lenders appear in `contributors` and loan repayments in `payees`, each flagged as a loan.
// A row with Amended = "Y" has been replaced by a later amendment row (Amendment = "Y", AmendedRecordID = its RecordID);
//   only the amending rows are counted.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'CO';
const RAW = path.join(L.RAW, ST);
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/CO.json';
const YEARS = []; for (let y = 2015; y <= 2026; y++) YEARS.push(y);
const BASE = 'https://tracer.sos.colorado.gov/PublicSite/Docs/BulkDataDownloads/';
const cents = v => { const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const usd = c => c / 100;
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();
const norm = s => sp(String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' '));

// TRACER's CSVs quote every field but write a nickname's quotes unescaped (GERALD "JERRY" DITULLIO): a quote closes a field
// only when a comma or line end follows it.
function* rows(file) {
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(1 << 22);
  const dec = new (require('string_decoder').StringDecoder)('utf8');
  let carry = '', row = [], f = '', q = false, n;
  try {
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const s = carry + dec.write(buf.slice(0, n)); carry = '';
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (q) {
          if (c === '"') {
            if (i + 2 >= s.length) { carry = s.slice(i); break; }
            if (s[i + 1] === '"' && s[i + 2] !== ',' && s[i + 2] !== '\n' && s[i + 2] !== '\r') { f += '"'; i++; }
            else if (s[i + 1] === ',' || s[i + 1] === '\n' || s[i + 1] === '\r') q = false;
            else f += '"';
          } else f += c;
        } else if (c === '"' && f === '') q = true;
        else if (c === ',') { row.push(f); f = ''; }
        else if (c === '\n') { row.push(f.replace(/\r$/, '')); f = ''; yield row; row = []; }
        else if (c !== '\r' || s[i + 1] !== '\n') f += c;
      }
    }
  } finally { fs.closeSync(fd); }
  const tail = carry + dec.end();
  if (tail) for (const c of tail) { if (c === '"' && q) q = false; else if (c === '"' && f === '') q = true; else if (c === ',' && !q) { row.push(f); f = ''; } else f += c; }
  if (f || row.length) { row.push(f.replace(/\r$/, '')); yield row; }
}
function* records(file) {
  let h = null;
  for (const r of rows(file)) { if (!h) { h = r.map(s => s.replace(/^﻿/, '')); continue; } if (r.length === 1 && r[0] === '') continue; yield Object.fromEntries(h.map((k, i) => [k, r[i] === undefined ? '' : r[i]])); }
}
// download + unzip each bulk file (cached in RAW)
function bulk(y, kind) {
  const name = `${y}_${kind}Data.csv`, dir = path.join(RAW, name);
  const f = path.join(dir, name);
  if (!fs.existsSync(f)) { const z = L.get(ST, BASE + name + '.zip', name + '.zip'); L.unzip(z); }
  return f;
}

// ---- candidates: every TRACER candidate-search export (every office, every status, every election year).
// A committee's CO_ID is not the candidate's CandidateID, and a person gets a new CandidateID for each candidacy, so a
// committee is tied to its candidacies by the candidate's name (the committee rows carry CandidateName "FIRST LAST";
// the candidate list "LAST, FIRST") and, for the cycle, by the election year.
const OFFICE = {
  'governor': 'GOVERNOR', 'lt governor': 'LIEUTENANT GOVERNOR', 'attorney general': 'ATTORNEY GENERAL', 'secretary of state': 'SECRETARY OF STATE', 'state treasurer': 'STATE TREASURER',
  'colorado senate': 'STATE SENATOR', 'colorado house': 'STATE REPRESENTATIVE', 'colorado house vacancy': 'STATE REPRESENTATIVE', 'cu regent': 'REGENT OF THE UNIVERSITY OF COLORADO',
  'state board of ed': 'STATE BOARD OF EDUCATION', 'district attorney': 'DISTRICT ATTORNEY', 'district court judge': 'DISTRICT COURT JUDGE', 'court of appeals judge': 'COURT OF APPEALS JUDGE', 'supreme court judge': 'SUPREME COURT JUDGE',
};
const officeKey = s => norm(s).replace(/\s+/g, ' ');
const SUFFIX = /^(jr|sr|ii|iii|iv|v)$/;
const toks = s => norm(s).split(' ').filter(x => x && !SUFFIX.test(x));
const candsById = new Map(); // CandidateID|ElectionYear -> candidacy (one candidate ID is listed under each year it is active)
const byLast = new Map();    // last name (letters only) -> [candidacy]
const candFiles = fs.readdirSync(RAW).filter(f => /^candidates(All)?_\d{4}\.csv$/.test(f));
if (!candFiles.length) throw new Error('no candidate exports in ' + RAW);
for (const cf of candFiles) {
  for (const o of records(path.join(RAW, cf))) {
    if (!o.CandidateID || candsById.has(o.CandidateID + '|' + o.ElectionYear)) continue;
    const [l, fi] = String(o.CandidateName).split(',');
    const d = /(\d+)\s*$/.exec(o.District || '');
    const c = { id: o.CandidateID, name: o.CandidateName, last: norm(l).replace(/\s/g, ''), first: (toks(fi)[0] || ''), party: o.Party || null, year: +o.ElectionYear, rawOffice: o.Office, office: OFFICE[officeKey(o.Office)] || null, district: d ? String(+d[1]) : (sp(o.District) || null) };
    candsById.set(c.id + '|' + c.year, c);
    (byLast.get(c.last) || byLast.set(c.last, []).get(c.last)).push(c);
  }
}
// the candidacies a committee's CandidateName ("FIRST [MIDDLE] LAST [SUFFIX]") can belong to
const candCache = new Map();
function candidacies(name) {
  if (candCache.has(name)) return candCache.get(name);
  const t = toks(name), out = new Set();
  for (let n = 1; n <= Math.min(3, t.length - 1); n++) {
    const last = t.slice(t.length - n).join('');
    for (const c of byLast.get(last) || []) if (c.first && (t[0] === c.first || t[0].startsWith(c.first) || c.first.startsWith(t[0]))) out.add(c);
  }
  const r = [...out]; candCache.set(name, r); return r;
}
// the candidacy a committee-cycle belongs to: the person's candidacy for the cycle's election year (else the odd year before
// it, else the latest earlier one, else the next one); none if the name matches no candidacy
const pickCand = (name, cyc, coId) => {
  let a = candidacies(name); if (!a.length) return null;
  // TRACER numbers a committee and its candidate's registration together, so a candidacy whose ID is within a few dozen of the
  // committee's CO_ID is that committee's; otherwise any candidacy of that name
  const near = a.filter(c => Math.abs(Number(c.id) - Number(coId)) <= 30);
  if (near.length) a = near;
  return a.find(c => c.year === cyc) || a.find(c => c.year === cyc - 1)
    || a.filter(c => c.year < cyc - 1).sort((x, y) => y.year - x.year)[0]
    || a.filter(c => c.year > cyc).sort((x, y) => x.year - y.year)[0];
};const hasState = name => candidacies(name).some(c => c.office);
console.log('candidacies in TRACER candidate exports:', candsById.size, '; state-office:', [...candsById.values()].filter(c => c.office).length);
// ---- cycles by transaction date
const cycOf = d => { const y = +d.slice(0, 4); const e = y % 2 ? y + 1 : y; return e; };
const cycLabel = e => `${e - 1}–${String(e).slice(2)}`;
const ctype = s => /^(Candidate Committee|Candidate)$/.test(s);

const recs = new Map(); // key CO_ID|cyc -> accumulator
const get = (id, cyc, o) => {
  const k = id + '|' + cyc; let r = recs.get(k);
  if (!r) recs.set(k, r = { id, cyc, type: o.CommitteeType, names: new Map(), committees: new Map(), from: '9999', to: '0000', raised: 0, spent: 0, con: new Map(), pay: new Map(), kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 }, nrec: 0, nexp: 0, nloan: 0, sup: 0, supReplaced: 0 });
  if (o.CandidateName) r.names.set(o.CandidateName, (r.names.get(o.CandidateName) || 0) + 1);
  if (o.CommitteeName) r.committees.set(o.CommitteeName, (r.committees.get(o.CommitteeName) || 0) + 1);
  return r;
};
const touch = (r, d) => { if (d < r.from) r.from = d; if (d > r.to) r.to = d; };
const KIND = t => t === 'Individual' ? 'individual' : t === 'Candidate' ? 'self' : t === 'Political Party Committee' ? 'party' : /Committee|PAC|527|Small Donor/.test(t) ? 'committee' : 'other';
const person = o => sp([o.FirstName, o.MI, o.LastName, o.Suffix].filter(Boolean).join(' '));
const place = o => [sp(o.City), sp(o.State)].filter(Boolean).join(', ');

const seen = { c: new Set(), e: new Set(), l: new Set() };
let dupes = 0, superseded = 0;
// candidate committees whose candidate's name matches a state-office candidacy; the committee-cycle is checked against its candidacy below
const wanted = o => !!o.CO_ID; // every committee of every type; classified below
for (const y of YEARS) {
  for (const o of records(bulk(y, 'Contribution'))) {
    if (!wanted(o)) continue;
    const d = o.ContributionDate.slice(0, 10); if (!d) continue;
    if (o.RecordID && seen.c.has(o.RecordID)) { dupes++; continue; } seen.c.add(o.RecordID);
    const r = get(o.CO_ID, cycOf(d), o);
    if (o.Amended === 'Y') { r.sup++; superseded++; continue; }
    const a = cents(o.ContributionAmount), type = o.ContributionType.replace(/\s*-\s*LLC Contribution.*$/, '');
    r.raised += a; r.nrec++; touch(r, d); r.kinds[KIND(o.ContributorType)] += a;
    const nm = person(o) || `Not itemized: ${type}`, pl = person(o) ? place(o) : '';
    const key = nm + '|' + pl;
    const e = r.con.get(key) || [nm, 0, 0, pl, '']; e[1] += a; e[2]++;
    const eo = [sp(o.Employer), sp(o.Occupation)].filter(Boolean).join(' / '); if (eo) e[4] = eo;
    r.con.set(key, e);
  }
  for (const o of records(bulk(y, 'Expenditure'))) {
    if (!wanted(o)) continue;
    const d = o.ExpenditureDate.slice(0, 10); if (!d) continue;
    if (o.RecordID && seen.e.has(o.RecordID)) { dupes++; continue; } seen.e.add(o.RecordID);
    const r = get(o.CO_ID, cycOf(d), o);
    if (o.Amended === 'Y') { r.sup++; superseded++; continue; }
    const a = cents(o.ExpenditureAmount);
    r.spent += a; r.nexp++; touch(r, d);
    const nm = person(o) || `Not itemized: ${o.DisbursementType}`;
    const e = r.pay.get(nm) || [nm, 0, 0, new Map()]; e[1] += a; e[2]++;
    const p = sp(o.ExpenditureType) || sp(o.Explanation); e[3].set(p, (e[3].get(p) || 0) + Math.abs(a));
    r.pay.set(nm, e);
  }
  for (const o of records(bulk(y, 'Loan'))) {
    if (!wanted(o)) continue;
    if (o.RecordID && seen.l.has(o.RecordID)) { dupes++; continue; } seen.l.add(o.RecordID);
    const orig = o.Type === 'O';
    const d = (orig ? o.LoanDate : o.PaymentDate).slice(0, 10) || o.LoanDate.slice(0, 10); if (!d) continue;
    const r = get(o.CO_ID, cycOf(d), o);
    if (o.Amended === 'Y') { r.sup++; superseded++; continue; }
    r.nloan++; touch(r, d);
    const nm = sp(o.Name);
    if (orig) {
      const a = cents(o.LoanAmount), key = nm + '|loan';
      const e = r.con.get(key) || [nm + ' (loan)', 0, 0, [sp(o.City), sp(o.State)].filter(Boolean).join(', '), `Loan (${sp(o.LoanSourceType) || 'lender'})`]; e[1] += a; e[2]++; r.con.set(key, e);
    } else {
      const a = cents(o.PaymentAmount), key = nm + ' (loan repayment)';
      const e = r.pay.get(key) || [key, 0, 0, new Map([['Loan repayment', 0]])]; e[1] += a; e[2]++; e[3].set('Loan repayment', e[3].get('Loan repayment') + Math.abs(a)); r.pay.set(key, e);
    }
  }
  console.log(y, 'filed-year files read; filer-cycles so far', recs.size);
}

// ---- link officeholders: the committee-cycle's candidacy is the officeholder's own office and district and the candidate's
// surname and first name match; ship unlinked otherwise
const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const ROSTER_OFFICE = { upper: 'STATE SENATOR', lower: 'STATE REPRESENTATIVE', 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LIEUTENANT GOVERNOR', 'Attorney General': 'ATTORNEY GENERAL', 'Secretary of State': 'SECRETARY OF STATE', 'State Treasurer': 'STATE TREASURER' };
const top = a => { let b = null; for (const [k, v] of a) if (!b || v > b[1]) b = [k, v]; return b ? b[0] : ''; };
const seatLast = new Map(); // office|district|surname -> committees (CO_IDs) that ran for that seat under that surname
for (const r of recs.values()) { if (!r.nrec && !r.nexp && !r.nloan) continue; const nm = top(r.names), c = pickCand(nm, r.cyc, r.id); if (!c || !c.office) continue; const k = [c.office, c.district, toks(nm).pop()].join('|'); (seatLast.get(k) || seatLast.set(k, new Set()).get(k)).add(r.id); }
const linkOf = (c, name) => {
  if (!c) return null;
  const nt = toks(name);
  const hits = roster.filter(p => {
    if (ROSTER_OFFICE[p.office] !== c.office) return false;
    if (/STATE (SENATOR|REPRESENTATIVE)$/.test(c.office) && String(c.district) !== String(p.district)) return false;
    const w = toks(p.name);
    if (w.length < 2 || w[w.length - 1] !== nt[nt.length - 1]) return false;
    // same seat and surname: the first initial agrees (Andy / Andrew), or no other committee of that surname ran for that seat (Bob / Robert, Tony / Anthony)
    return w[0][0] === nt[0][0] || (seatLast.get([c.office, c.district, nt[nt.length - 1]].join('|')) || new Set()).size === 1;
  });
  return hits.length === 1 ? hits[0].id : null;
};

// ---- filer records
const filers = [], checks = [], notes = [];
const SRC = { url: 'https://tracer.sos.colorado.gov/PublicSite/DataDownload.aspx', label: 'Colorado Secretary of State, TRACER bulk data downloads' };
let loans = 0, local = 0;
const offices = {};
for (const r of [...recs.values()].sort((a, b) => a.id.localeCompare(b.id) || a.cyc - b.cyc)) {
  if (!r.nrec && !r.nexp && !r.nloan) continue;
  const cname = top(r.names), cmte = top(r.committees), isCand = ctype(r.type);
  const c = isCand && cname ? pickCand(cname, r.cyc, r.id) : null;
  let office, district = null, party = null, id = null, isLocal = false;
  if (c && c.office) { office = c.office; district = c.district; party = c.party; id = linkOf(c, cname); }
  else if (c) { office = sp([c.rawOffice, c.district && !/\d/.test(c.rawOffice) ? c.district : ''].join(' ')); district = c.district; party = c.party; isLocal = true; local++; } // filed office of a local candidate
  else if (isCand) office = null;
  else office = r.type; // party, PAC, issue, small donor, independent expenditure committees: the committee type as filed
  loans += r.nloan; offices[office || 'none'] = (offices[office || 'none'] || 0) + 1;
  const label = cycLabel(r.cyc), rec = r.id + '|' + r.cyc;
  const contributors = [...r.con.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
  const payees = [...r.pay.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], top(e[3])]);
  filers.push({
    rec, name: sp(isCand && cname ? cname : cmte), office, district, party, committee: cmte || null, type: r.type, local: isLocal || undefined, id, cycle: label,
    from: r.from === '9999' ? null : r.from, to: r.to === '0000' ? null : r.to,
    raised: usd(r.raised), spent: usd(r.spent), cash: null,
    top: contributors.filter(e => !/^Not itemized:/.test(e[0]) && !/ \(loan\)$/.test(e[0])).slice(0, 10).map(e => [e[0], e[1]]),
    contributors, payees,
    kinds: Object.fromEntries(Object.entries(r.kinds).map(([k, v]) => [k, usd(v)])),
    src: { ...SRC, label: `${SRC.label}: ${top(r.committees) || cname} (CO_ID ${r.id}), ${label}` },
  });
}
console.log('filer-cycles', filers.length, JSON.stringify(offices), '; local-office candidate committees (local: true)', local);
console.log('linked officeholders', new Set(filers.filter(f => f.id).map(f => f.id)).size, 'of', roster.length, '; unlinked:', roster.filter(p => !filers.some(f => f.id === p.id)).map(p => p.name + ' (' + p.office + ' ' + (p.district || '') + ')').join('; '));
notes.push(`TRACER lists a candidate's committee under the committee's own CO_ID and the candidate under a separate candidate ID for each candidacy, so a committee's cycle is tied to the candidate's registered office, district and party by the candidate's name and election year.`);
notes.push('Colorado publishes no stated per-committee totals in its bulk data, so raised and spent are sums of the filed rows (net of returned contributions and expenditures; rows the agency flags as replaced by an amendment are left out in favor of their amending rows) and cash on hand is not stated.');
notes.push('Cycles are two-year calendar spans by transaction date, so a late-filed row dated before its committee\'s main cycle appears in the cycle of its own date.');
console.log('dupe RecordIDs skipped', dupes, '; amended (superseded) rows left out', superseded, '; loan rows', loans);
L.write(ST, {
  authority: 'Colorado Secretary of State — TRACER (Transparency in Colorado Campaign Finance)',
  cycle: 'Two-year cycles 2015–16 through 2025–26 (every candidate committee for a state office)',
  sources: [
    { label: 'TRACER data downloads: contributions, expenditures and loans by year filed, 2015–2026', url: 'https://tracer.sos.colorado.gov/PublicSite/DataDownload.aspx' },
    { label: 'TRACER candidate search (CSV export by election year; office, district, party)', url: 'https://tracer.sos.colorado.gov/PublicSite/SearchPages/CandidateSearch.aspx' },
  ],
  filers, checks, notes,
});

