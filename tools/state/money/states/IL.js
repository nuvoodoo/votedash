'use strict';
// Illinois — Illinois State Board of Elections (ISBE) campaign disclosure data files (no login):
// https://www.elections.il.gov/campaigndisclosuredatafiles/ — Candidates, CmteCandidateLinks, Committees, FiledDocs (report
// periods, amendments), D2Totals (each D-2 report's stated totals), Receipts (~1 GB) and Expenditures (itemized rows).
// Tab-delimited, latin1, quote characters are literal. The big files are streamed.
//
// Filers: every committee in ISBE's Committees.txt, whatever its type (Candidate, Political Action, Political Party, Ballot
// Initiative, Independent Expenditure, Limited Activity, or no type listed) and whatever office its candidates run for (state
// offices and every local office ISBE's system carries), one record per two-year election cycle in which it filed a D-2 report
// (period ending Jan 1, 2015 or later). ISBE's data has no cycle field, so each D-2 report goes to the cycle (odd year + even
// year, "2025–26") of its period end date. A committee with no D-2 report in a cycle but other filed documents in it (statement
// of organization, A-1 large contribution report, B-1 independent expenditure report, a paper report without a totals row, ...)
// gets that cycle's record too, its raised / spent the sums of the itemized rows (basis 'itemized records'). A committee
// created in 2015 or later with no filed document has a record in its creation cycle.
// Candidate committees (type Candidate, or no type listed and linked to a candidate) are named for their candidates and carry
// the candidate's office; every other committee is named as filed, with office / type = ISBE's own committee type.
// raised / spent / cash = the stated D-2 Total Receipts, Total Expenditures (summed over the cycle's reports) and the last
// report's Funds Available at the end of the period. contributors = every itemized receipt (Receipts.txt, D-2 Part A lines),
// payees = every itemized expenditure (Expenditures.txt, Part B lines), summed per name + city/state + D-2 line.
// Checks per D-2 report: itemized rows per line = the report's stated itemized line; stated lines add up to the stated
// totals; beginning funds + total receipts - total expenditures = ending funds; beginning funds = prior report's ending funds.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { RAW, get } = require('../lib');

const ST = 'IL';
const BASE = 'https://www.elections.il.gov/campaigndisclosuredatafiles/';
const SITE = 'https://www.elections.il.gov/CampaignDisclosure/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/IL.json');
const FIRST_YEAR = 2015; // first cycle: 2015–16

// files too big for get()'s time limit: curl.exe with no time limit to a .part file, renamed when complete
function big(name) {
  const f = path.join(RAW, ST, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  execFileSync('curl.exe', ['-s', '-S', '-f', '-L', '-A', UA, '-o', f + '.part', BASE + name], { windowsHide: true, stdio: 'inherit' });
  fs.renameSync(f + '.part', f);
  return f;
}
// whole small file -> array of objects
function tsv(f) {
  const lines = fs.readFileSync(f, 'latin1').split(/\r?\n/); const h = lines[0].split('\t').map(s => s.trim());
  return lines.slice(1).filter(Boolean).map(l => { const v = l.split('\t'); return Object.fromEntries(h.map((k, i) => [k, (v[i] || '').trim()])); });
}
// stream a big file: fn(row) with row(k) = trimmed value of column k; returns { rows, badCols }
async function each(f, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(f, { encoding: 'latin1', highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  let H = null, w = 0, n = 0, bad = 0, v, acc = null;
  const col = k => (v[H[k]] || '').trim();
  for await (const line of rl) {
    if (acc !== null) { acc += ' ' + line; v = acc.split('\t'); } // a record whose field holds a line break arrives as several lines
    else { if (!line) continue; v = line.split('\t'); }
    if (!H) { H = Object.fromEntries(v.map((k, i) => [k.trim(), i])); w = v.length; continue; }
    if (v.length < w) { if (acc === null) acc = line; continue; }
    acc = null;
    if (v.length > w) { v = repair(v, H, w); bad++; }
    n++;
    fn(col);
  }
  return { rows: n, badCols: bad };
}
// a record with a tab character inside a field has more columns than the header: its leading fields (ids, name, date, amount)
// are read from the front and its trailing fields (city ... archived) from the back
function repair(v, H, w) {
  const dk = H.RcvDate !== undefined ? 'RcvDate' : 'ExpendedDate';
  const di = v.findIndex((x, i) => i >= 5 && /^\d{4}-\d\d-\d\d/.test(x));
  if (H.Amount === undefined || di < 0) return v;
  const out = new Array(w).fill('');
  for (const k of ['ID', 'CommitteeID', 'FiledDocID', 'ETransID', 'LastOnlyName']) out[H[k]] = v[H[k]];
  out[H.FirstName] = v.slice(5, di).join(' '); out[H[dk]] = v[di]; out[H.Amount] = v[di + 1];
  if (H.Occupation !== undefined) { out[H.Occupation] = v[di + 4]; out[H.Employer] = v[di + 5]; }
  const pi = v.findIndex((x, i) => i > di + 3 && /^\d[AB]$/.test(x)); // the D-2 part code; city, state, zip sit just before it
  if (pi < 0) { for (let i = H.City; i < w; i++) out[i] = v[v.length - (w - i)]; return out; }
  out[H.City] = v[pi - 3]; out[H.State] = v[pi - 2]; out[H.Zip] = v[pi - 1]; out[H.D2Part] = v[pi]; out[H.D2Part + 1] = v[pi + 1];
  out[H.Archived] = v[v.length - 3];
  return out;
}
const cents = v => { const n = Number(String(v || '').trim() || 0); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return Math.round(n * 100); };
const usd = c => c / 100;
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = n => norm(n).split(' ').filter(x => x && !SUFFIX.test(x));
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const cycleOf = d => { const y = +d.slice(0, 4), a = y % 2 ? y : y - 1; return `${a}–${String(a + 1).slice(2)}`; };

// D-2 lines: Receipts/Expenditures D2Part code -> D2Totals itemized column, label as the D-2 names it
const PART = {
  '1A': ['IndivContribI', 'individual contributions'], '2A': ['XferInI', 'transfers in'], '3A': ['LoanRcvI', 'loans received'],
  '4A': ['OtherRctI', 'other receipts'], '5A': ['InKindI', 'in-kind contributions'],
  '6B': ['XferOutI', 'transfers out'], '7B': ['LoanMadeI', 'loans made'], '8B': ['ExpendI', 'expenditures'], '9B': ['IndependentExpI', 'independent expenditures'],
};
const RECEIPT_LINES = ['IndivContribI', 'IndivContribNI', 'XferInI', 'XferInNI', 'LoanRcvI', 'LoanRcvNI', 'OtherRctI', 'OtherRctNI'];
const EXPEND_LINES = ['XferOutI', 'XferOutNI', 'LoanMadeI', 'LoanMadeNI', 'ExpendI', 'ExpendNI', 'IndependentExpI', 'IndependentExpNI'];
const CONTRIB = new Set(['1A', '2A', '5A']); // lines that are contributions (top 10 is drawn from these)

const STATE_DT = new Set(['Representative', 'Senate', 'Statewide', 'Supreme Court', 'Appellate Court', 'Circuit Court', 'Subcircuit Court']);
const ROSTER_OFFICE = { lower: ['STATE REPRESENTATIVE', 'REPRESENTATIVE'], upper: ['STATE SENATOR'], Governor: ['GOVERNOR'], 'Lieutenant Governor': ['LIEUTENANT GOVERNOR'],
  'Attorney General': ['ATTORNEY GENERAL'], Comptroller: ['COMPTROLLER'], Treasurer: ['TREASURER'], 'Secretary of State': ['SECRETARY OF STATE'] };

async function main() {
  const notes = [];
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const cands = tsv(get(ST, BASE + 'Candidates.txt'));
  const links = tsv(get(ST, BASE + 'CmteCandidateLinks.txt'));
  const cmtes = new Map(tsv(get(ST, BASE + 'Committees.txt')).map(c => [c.ID, c]));
  const cand = new Map(cands.map(c => [c.ID, c]));
  const stateOffice = c => STATE_DT.has(c.DistrictType);
  const localOffice = c => !STATE_DT.has(c.DistrictType) && c.DistrictType !== 'Congressional';
  // state legislative and statewide offices by their own name; courts and every other office by name + the ISBE district type
  const officeOf = c => c.DistrictType === 'Representative' || c.DistrictType === 'Senate' || c.DistrictType === 'Statewide' ? c.Office : `${c.Office} (${c.DistrictType})`;

  // committees linked to candidates: type Candidate (or no type listed) = candidate committees; every other type keeps its links as linkedCandidates
  const candsOf = new Map(), linkedTo = new Map(); const linkSeen = new Set();
  for (const l of links) {
    const c = cand.get(l.CandidateID); if (!c) continue;
    const m = cmtes.get(l.CommitteeID); if (!m) continue;
    if (linkSeen.has(l.CommitteeID + '|' + l.CandidateID)) continue; linkSeen.add(l.CommitteeID + '|' + l.CandidateID);
    const into = m.TypeOfCommittee === 'Candidate' || !m.TypeOfCommittee ? candsOf : linkedTo;
    if (!into.has(l.CommitteeID)) into.set(l.CommitteeID, []);
    into.get(l.CommitteeID).push(c);
  }

  // D-2 totals (not archived) of every committee, all years (pre-2015 ones only as the predecessor for continuity)
  const d2 = [], d2any = new Set(); let d2arch = 0;
  await each(get(ST, BASE + 'D2Totals.txt'), r => {
    if (!cmtes.has(r('CommitteeID'))) { notes.push(`D-2 totals row ${r('ID')} names committee ${r('CommitteeID')}, which is not in Committees.txt`); return; }
    d2any.add(r('FiledDocID'));
    if (r('Archived') === 'True') { d2arch++; return; }
    const t = { ID: r('ID'), CommitteeID: r('CommitteeID'), FiledDocID: r('FiledDocID') };
    for (const k of ['BegFundsAvail', ...RECEIPT_LINES, 'TotalReceipts', 'InKindI', 'InKindNI', 'TotalInKind', ...EXPEND_LINES, 'TotalExpend', 'DebtsI', 'DebtsNI', 'TotalDebts', 'TotalInvest', 'EndFundsAvail']) t[k] = cents(r(k));
    d2.push(t);
  });
  const today = new Date().toISOString().slice(0, 10);
  const want = new Set(d2.map(t => t.FiledDocID)); const docs = new Map(); const loose = [];
  await each(get(ST, BASE + 'FiledDocs.txt'), r => {
    const id = r('ID');
    if (!want.has(id)) {
      // filed documents with no (current) D-2 totals row: statement of organization, A-1, B-1, paper reports without totals, ...
      const rc = r('RcvdDateTime').slice(0, 10), nm = r('DocName');
      if (d2any.has(id) || !cmtes.has(r('CommitteeID')) || rc < `${FIRST_YEAR}-01-01` || rc > today) return;
      const b = r('RptPdBegDate').slice(0, 10), e = r('RptPdEndDate').slice(0, 10), ok = b && e && b <= e && e >= `${FIRST_YEAR}-01-01` && e <= today;
      loose.push({ id, cid: r('CommitteeID'), name: nm, beg: ok ? b : rc, end: ok ? e : rc, rcvd: rc, paper: r('Source') === 'D' });
      return;
    }
    docs.set(id, { DocName: r('DocName'), Amend: r('Amend') === 'True', beg: r('RptPdBegDate').slice(0, 10), end: r('RptPdEndDate').slice(0, 10), rcvd: r('RcvdDateTime'), Archived: r('Archived') === 'True', paper: r('Source') === 'D' });
  });

  // per committee: reports in period order; one report per identical period (the agency's current version: a report whose
  // filed document is not archived, then the latest received)
  const byCmte = new Map(); let docArchUsed = 0;
  for (const t of d2) {
    const d = docs.get(t.FiledDocID); if (!d) { notes.push(`D-2 totals row ${t.ID} (committee ${t.CommitteeID}) points to filed document ${t.FiledDocID}, which is not in FiledDocs.txt`); continue; }
    // a report whose period dates carry a typo (year out of range, begin after end) is placed by the dates that are sane: the end date
    // as filed, else the received date; the dates as filed are published on the filer as a discrepancy
    if (!d.fix) {
      const sane = x => /^\d{4}-\d\d-\d\d$/.test(x) && +x.slice(0, 4) >= 1990 && +x.slice(0, 4) <= +today.slice(0, 4) + 1;
      const asFiled = `${d.beg || '(none)'}..${d.end || '(none)'}`; let e = d.end, b = d.beg;
      if (!sane(e)) e = d.rcvd.slice(0, 10);
      if (!sane(b) || b > e) b = e;
      if (e !== d.end || b !== d.beg) { d.fix = { asFiled, beg: b, end: e }; d.beg = b; d.end = e; }
    }
    if (!d.end || d.end < `${FIRST_YEAR}-01-01`) continue;
    if (!byCmte.has(t.CommitteeID)) byCmte.set(t.CommitteeID, new Map());
    const m = byCmte.get(t.CommitteeID), k = d.beg + '|' + d.end, r = { t, d };
    const o = m.get(k);
    if (!o) { m.set(k, r); continue; }
    const better = (a, b) => a.d.Archived !== b.d.Archived ? !a.d.Archived : a.d.rcvd > b.d.rcvd || (a.d.rcvd === b.d.rcvd && +a.t.FiledDocID > +b.t.FiledDocID);
    const [keep, drop] = better(r, o) ? [r, o] : [o, r];
    m.set(k, keep);
    if (keep.d.end >= `${FIRST_YEAR}`) notes.push(`committee ${t.CommitteeID}: two current D-2 reports for ${d.beg}..${d.end} (documents ${keep.t.FiledDocID} received ${keep.d.rcvd} and ${drop.t.FiledDocID} received ${drop.d.rcvd}); the totals use ${keep.t.FiledDocID}`);
  }
  const plan = []; // { cid, cycle, reps: [{t,d}], prev }
  const repDoc = new Map(); // FiledDocID -> filer plan entry
  for (const [cid, m] of byCmte) {
    const list = [...m.values()].sort((a, b) => a.d.end.localeCompare(b.d.end) || a.d.beg.localeCompare(b.d.beg));
    let cur = null;
    for (let i = 0; i < list.length; i++) {
      const r = list[i]; r.prev = list[i - 1] || null;
      if (r.d.Archived) docArchUsed++;
      if (r.d.end < `${FIRST_YEAR}-01-01`) continue;
      if (r.prev && r.prev.d.end >= r.d.beg) notes.push(`committee ${cid}: D-2 report periods overlap as filed (${r.prev.d.DocName} ${r.prev.d.beg}..${r.prev.d.end}, document ${r.prev.t.FiledDocID}; ${r.d.DocName} ${r.d.beg}..${r.d.end}, document ${r.t.FiledDocID}); both are counted`);
      const cy = cycleOf(r.d.end);
      if (!cur || cur.cycle !== cy) plan.push(cur = { cid, cycle: cy, reps: [], sums: new Map(), con: new Map(), pay: new Map() });
      cur.reps.push(r); repDoc.set(r.t.FiledDocID, cur);
    }
  }
  for (const e of plan) for (const r of e.reps) e.sums.set(r.t.FiledDocID, { cur: {}, arch: {} });
  const nD2 = plan.length, nD2cmte = new Set(plan.map(e => e.cid)).size;
  // committee-cycles with no D-2 report but other filed documents: one record per committee and cycle, from the documents
  const have = new Map(plan.map(e => [e.cid + '|' + e.cycle, e])); let paperNoTotals = 0, extraDocs = 0;
  const extraDoc = new Map(); // FiledDocID of an A-1 / B-1 / other document in a cycle that has D-2 reports -> that cycle's entry
  for (const d of loose) {
    if (/^(Quarterly|Final|Semiannual|Pre-election)$/.test(d.name)) paperNoTotals++;
    const cy = cycleOf(d.end), k = d.cid + '|' + cy; let e = have.get(k);
    if (!e) { plan.push(e = { cid: d.cid, cycle: cy, reps: [], loose: [], sums: new Map(), con: new Map(), pay: new Map() }); have.set(k, e); }
    if (e.reps.length) { // the cycle has D-2 reports: this document's rows are added only where no D-2 row of the cycle repeats them
      extraDocs++; (e.extra ||= new Map()).set(d.id, d); extraDoc.set(d.id, e); e.keys ||= new Set(); e.xrows ||= []; continue;
    }
    e.loose.push(d); repDoc.set(d.id, e); e.sums.set(d.id, { cur: {}, arch: {} });
  }
  // committees created in 2015 or later (or active) with no filed document at all: the creation cycle
  const withAny = new Set(plan.map(e => e.cid));
  for (const m of cmtes.values()) {
    if (withAny.has(m.ID)) continue;
    const cd = m.CreationDate.slice(0, 10); if (cd < `${FIRST_YEAR}-01-01` || cd > today) continue;
    plan.push({ cid: m.ID, cycle: cycleOf(cd), reps: [], loose: [], created: cd, sums: new Map(), con: new Map(), pay: new Map() });
  }
  console.log(nD2cmte, 'committees with D-2 reports ending', FIRST_YEAR, 'or later;', nD2, 'committee-cycles with D-2 reports,', plan.length - nD2, 'with other filed documents or creation only');

  // itemized receipts and expenditures of the chosen reports
  const add = (map, key, init, amt, upd) => { let e = map.get(key); if (!e) map.set(key, e = init()); e[1] += amt; e[2]++; upd(e); };
  const tally = (e, doc, part, amt, archived) => { const s = e.sums.get(doc)[archived ? 'arch' : 'cur']; s[part] = (s[part] || 0) + amt; };
  const partsSeen = {}; let archRows = 0, xAdded = 0, xRepeat = 0;
  const putCon = (e, part, amt, name, place, job, date) => add(e.con, norm(name) + '|' + norm(place) + '|' + part, () => [name, 0, 0, place, '', (PART[part] || [, part])[1], '', part], amt, x => { if (job && date >= x[6]) { x[4] = job; x[6] = date; } });
  const putPay = (e, part, amt, name, purpose) => add(e.pay, norm(name) + '|' + part, () => [name, 0, 0, new Set(), (PART[part] || [, part])[1]], amt, x => { if (purpose) x[3].add(purpose); });
  const rc = await each(big('Receipts.txt'), r => {
    const id = r('FiledDocID'), e = repDoc.get(id), xe = e ? null : extraDoc.get(id); if (!e && !xe) return;
    const part = r('D2Part'), amt = cents(r('Amount')), archived = r('Archived') === 'True';
    if (e) { partsSeen[part] = (partsSeen[part] || 0) + 1; tally(e, id, part, amt, archived); }
    if (archived) { if (e) archRows++; return; }
    const name = clean([r('FirstName'), r('LastOnlyName')].filter(Boolean).join(' '));
    const place = clean([r('City'), r('State')].filter(Boolean).join(', '));
    const job = clean([r('Employer'), r('Occupation')].filter(Boolean).join(' / '));
    const date = r('RcvDate'), key = 'R|' + norm(name) + '|' + date.slice(0, 10) + '|' + amt;
    if (xe) { xe.xrows.push([key, part, amt, name, place, job, date]); return; }
    if (e.keys) e.keys.add(key);
    putCon(e, part, amt, name, place, job, date);
  });
  const ec = await each(big('Expenditures.txt'), r => {
    const id = r('FiledDocID'), e = repDoc.get(id), xe = e ? null : extraDoc.get(id); if (!e && !xe) return;
    const part = r('D2Part'), amt = cents(r('Amount')), archived = r('Archived') === 'True';
    if (e) { partsSeen[part] = (partsSeen[part] || 0) + 1; tally(e, id, part, amt, archived); }
    if (archived) { if (e) archRows++; return; }
    const name = clean([r('FirstName'), r('LastOnlyName')].filter(Boolean).join(' '));
    const purpose = clean(r('Purpose')), key = 'E|' + norm(name) + '|' + r('ExpendedDate').slice(0, 10) + '|' + amt;
    if (xe) { xe.xrows.push([key, part, amt, name, purpose]); return; }
    if (e.keys) e.keys.add(key);
    putPay(e, part, amt, name, purpose);
  });
  // rows of A-1 / B-1 (and other) documents in cycles that have D-2 reports: kept where no D-2 row of the cycle repeats them
  for (const e of plan) if (e.xrows) {
    for (const x of e.xrows) {
      if (e.keys.has(x[0])) { xRepeat++; continue; }
      xAdded++;
      if (x[0][0] === 'R') putCon(e, x[1], x[2], x[3], x[4], x[5], x[6]); else putPay(e, x[1], x[2], x[3], x[4]);
    }
    e.xrows = null; e.keys = null;
  }
  console.log('Receipts rows', rc.rows, 'Expenditures rows', ec.rows, 'parts', JSON.stringify(partsSeen), 'archived itemized rows on current reports', archRows, '; A-1/B-1 rows in D-2 cycles: repeated', xRepeat, 'added', xAdded);
  if (rc.badCols || ec.badCols) console.log(`${rc.badCols} Receipts.txt rows and ${ec.badCols} Expenditures.txt rows hold a tab character inside a field`);
  for (const p of Object.keys(partsSeen)) if (!PART[p]) notes.push(`itemized rows with D-2 part "${p}" (${partsSeen[p]}) have no stated line to check against`);

  // officeholder links: the committee is linked to a candidacy for the roster member's office (and district), and the
  // candidate's surname and first name agree; a committee matching two roster members, or none, stays unlinked
  const rosterHits = new Map();
  for (const o of roster) {
    const offs = ROSTER_OFFICE[o.office]; if (!offs) { notes.push(`roster office "${o.office}" not mapped`); continue; }
    const w = words(o.name), last = w[w.length - 1], first = w[0];
    for (const [cid, cs] of candsOf) {
      const ok = cs.some(c => {
        if (!stateOffice(c) || !offs.includes(c.Office.toUpperCase())) return false;
        if (o.district != null && String(+c.District) !== String(+o.district)) return false;
        if (!words(c.LastName).includes(last)) return false;
        const fw = words(c.FirstName);
        return fw.some(f => f === first || (f.length > 1 && first.startsWith(f)) || (first.length > 1 && f.startsWith(first)));
      });
      if (ok) { if (!rosterHits.has(cid)) rosterHits.set(cid, []); rosterHits.get(cid).push(o); }
    }
  }
  const linkOf = cid => { const h = rosterHits.get(cid) || []; return h.length === 1 ? h[0] : null; };
  for (const [cid, h] of rosterHits) if (h.length > 1) console.log(`committee ${cid} (${cmtes.get(cid).Name}) matches ${h.length} officeholders — left unlinked`);
  const linkedPeople = new Set(plan.map(e => linkOf(e.cid)).filter(Boolean).map(o => o.id));
  for (const o of roster) if (!linkedPeople.has(o.id)) console.log(`officeholder ${o.name} (${o.office}${o.district ? ' ' + o.district : ''}): no ISBE candidate committee matched by name + office${o.district ? ' + district' : ''} — not linked`);

  // filer records + checks. Every record is serialized as soon as it is built (its own discrepancies attached) and written in
  // gzip parts: data/IL.json.gz holds the check totals, the sources and the notes; data/IL.1.json.gz, IL.2.json.gz ... hold the filers
  const PARTSIZE = 120e6;
  const parts = []; let curPart = [], curSize = 0;
  const flush = () => { if (curPart.length) { parts.push(zlib.gzipSync('{"filers":[' + curPart.join(',') + ']}', { level: 9 })); curPart = []; curSize = 0; } };
  const stat = { n: 0, failed: [], filers: 0, linked: 0, contributors: 0, payees: 0, cand: 0, nonCand: 0, local: 0, byType: {}, byCycle: {}, loose: 0, created: 0 };
  const paper = [];
  plan.sort((a, b) => +a.cid - +b.cid || a.cycle.localeCompare(b.cycle));
  const typeLabel = m => m.TypeOfCommittee || null;
  const partSum = (tot, ps) => ps.some(p => tot[p] !== undefined) ? usd(ps.reduce((a, p) => a + (tot[p] || 0), 0)) : null;
  for (const e of plan) {
    const m = cmtes.get(e.cid), csAll = candsOf.get(e.cid) || [], o = linkOf(e.cid), isCand = csAll.length > 0;
    // a committee linked to a state-office candidacy is described by its state-office candidates; its other candidacies are listed in otherOffices
    const cs = csAll.some(stateOffice) ? csAll.filter(stateOffice) : csAll;
    // a candidate committee's candidates: candidate records whose surnames share a word are taken as one person, named by the
    // latest record (highest ISBE candidate ID); records with unrelated surnames (joint tickets) are listed side by side
    const ps = [];
    for (const c of [...cs].sort((a, b) => +b.ID - +a.ID)) { const s = words(c.LastName); if (!ps.some(p => words(p.LastName).some(x => s.includes(x)))) ps.push(c); }
    const offs = [...new Set(cs.map(c => officeOf(c) + (c.District ? ' ' + c.District : '')))];
    const single = new Set(cs.map(c => officeOf(c) + '|' + c.District)).size === 1;
    const prefix = `[${e.cycle} · committee ${e.cid}]`;
    const cname = clean(m.Name);
    const who = isCand ? (o ? o.id : ps.map(c => clean(`${c.FirstName} ${c.LastName}`)).join(' / ')) : cname;
    const bad = [];
    for (const r of e.reps) {
      const t = r.t, s = e.sums.get(t.FiledDocID).cur, sa = e.sums.get(t.FiledDocID).arch;
      const tag = `${prefix} ${r.d.DocName}${r.d.Amend ? ' (amended)' : ''} ${r.d.beg}..${r.d.end} (document ${t.FiledDocID}${r.d.paper ? ', filed on paper' : ''})`;
      if (r.d.paper) paper.push({ committee: e.cid, document: t.FiledDocID, report: r.d.DocName, period: `${r.d.beg}..${r.d.end}`, url: `${SITE}D2Quarterly.aspx?id=${t.FiledDocID}` });
      if (r.d.fix) { stat.n++; bad.push({ who, cycle: e.cycle, committee: cname, what: `${tag}: period dates as filed (${r.d.fix.asFiled}) are not a valid period; the report is placed by ${r.d.fix.beg}..${r.d.fix.end}`, ours: `${r.d.fix.beg}..${r.d.fix.end}`, official: r.d.fix.asFiled }); }
      const chk = (what, ours, official) => { stat.n++; if (ours !== official) bad.push({ who, cycle: e.cycle, committee: cname, what, ours, official }); };
      for (const [p, [col, label]] of Object.entries(PART)) {
        const archNote = sa[p] ? ` [archived itemized rows on this report: $${usd(sa[p])}]` : '';
        chk(`${tag}: itemized ${label} (${p}) = stated itemized line${archNote}`, usd(s[p] || 0), usd(t[col]));
      }
      chk(`${tag}: stated receipt lines (1A-4A itemized + not itemized) = stated total receipts`, usd(RECEIPT_LINES.reduce((a, k) => a + t[k], 0)), usd(t.TotalReceipts));
      chk(`${tag}: stated expenditure lines (6B-9B itemized + not itemized) = stated total expenditures`, usd(EXPEND_LINES.reduce((a, k) => a + t[k], 0)), usd(t.TotalExpend));
      chk(`${tag}: stated in-kind lines = stated total in-kind`, usd(t.InKindI + t.InKindNI), usd(t.TotalInKind));
      chk(`${tag}: beginning funds + total receipts - total expenditures = stated ending funds`, usd(t.BegFundsAvail + t.TotalReceipts - t.TotalExpend), usd(t.EndFundsAvail));
      if (r.prev) chk(`${tag}: beginning funds = ending funds of the prior report (${r.prev.d.DocName} ${r.prev.d.beg}..${r.prev.d.end}, document ${r.prev.t.FiledDocID})`, usd(t.BegFundsAvail), usd(r.prev.t.EndFundsAvail));
    }
    const contributors = [...e.con.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => [x[0], usd(x[1]), x[2], x[3], x[4], x[5]]);
    const payees = [...e.pay.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => [x[0], usd(x[1]), x[2], [...x[3]].join('; '), x[4]]);
    // top 10: contributions only (individual, transfers in, in-kind), summed per contributor name + place across those lines
    const top = new Map();
    for (const x of e.con.values()) { if (!CONTRIB.has(x[7])) continue; const k = norm(x[0]) + '|' + norm(x[3]); const y = top.get(k) || [x[0], 0]; y[1] += x[1]; top.set(k, y); }
    const topList = [...top.values()].filter(x => x[1] > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(x => [x[0], usd(x[1])]);
    const label = isCand ? null : typeLabel(m);
    const f = {
      name: isCand ? ps.map(c => clean(`${c.FirstName} ${c.LastName}`)).join(' / ') : cname,
      office: isCand ? (single ? officeOf(cs[0]) : offs.join('; ')) : label, district: isCand && single ? (cs[0].District || null) : null,
      party: isCand ? ([...new Set(ps.map(c => c.PartyAffiliation).filter(Boolean))].join(' / ') || null) : (m.PartyAffiliation || null),
    };
    if (!isCand) f.type = label;
    const isLocal = isCand ? cs.every(localOffice) : m.LocalCommittee === 'True' && m.StateCommittee !== 'True';
    if (isLocal) f.local = true;
    Object.assign(f, { committee: cname, committeeId: e.cid, id: o ? o.id : null, cycle: e.cycle });
    if (e.reps.length) {
      const first = e.reps[0], last = e.reps[e.reps.length - 1];
      Object.assign(f, {
        from: first.d.beg, to: last.d.end,
        raised: usd(e.reps.reduce((a, r) => a + r.t.TotalReceipts, 0)), spent: usd(e.reps.reduce((a, r) => a + r.t.TotalExpend, 0)), cash: usd(last.t.EndFundsAvail),
        inKind: usd(e.reps.reduce((a, r) => a + r.t.TotalInKind, 0)), debts: usd(last.t.TotalDebts), investments: usd(last.t.TotalInvest),
      });
    } else {
      // no D-2 report in this cycle: the agency states no totals; raised / spent are the sums of the itemized rows
      const tot = {}; for (const s of e.sums.values()) for (const [p, v] of Object.entries(s.cur)) tot[p] = (tot[p] || 0) + v;
      const ds = e.loose.flatMap(d => [d.beg, d.end]).sort();
      Object.assign(f, {
        from: ds[0] || e.created, to: ds[ds.length - 1] || e.created,
        raised: partSum(tot, ['1A', '2A', '3A', '4A']), spent: partSum(tot, ['6B', '7B', '8B', '9B']), cash: null, inKind: partSum(tot, ['5A']), basis: 'itemized records',
      });
    }
    f.top = topList; f.contributors = contributors; f.payees = payees; f.reports = e.reps.length;
    if (!e.reps.length) f.documents = [...new Set(e.loose.map(d => d.name))].sort();
    if (isCand) { f.offices = offs; const oo = [...new Set(csAll.filter(c => !cs.includes(c)).map(c => officeOf(c) + (c.District ? ' ' + c.District : '')))]; if (oo.length) f.otherOffices = oo; }
    else { const lk = [...new Set((linkedTo.get(e.cid) || []).map(c => `${clean(`${c.FirstName} ${c.LastName}`)} — ${officeOf(c)}${c.District ? ' ' + c.District : ''}`))].sort(); if (lk.length) f.linkedCandidates = lk; }
    f.committeeStatus = m.Status;
    f.src = { url: `${SITE}CommitteeDetail.aspx?ID=${e.cid}`, label: `ISBE committee ${e.cid} — ${cname}` };
    if (bad.length) { f.issues = bad.map(c => ({ what: c.what, ours: c.ours, official: c.official })); stat.failed.push(...bad); }
    stat.filers++; if (f.id) stat.linked++; stat.contributors += contributors.length; stat.payees += payees.length;
    if (isCand) stat.cand++; else stat.nonCand++; if (f.local) stat.local++;
    const ty = isCand ? 'Candidate' : (label || '(no type listed)'); stat.byType[ty] = (stat.byType[ty] || 0) + 1; stat.byCycle[e.cycle] = (stat.byCycle[e.cycle] || 0) + 1;
    if (!e.reps.length) stat.loose++;
    const s = JSON.stringify(f); curPart.push(s); curSize += s.length; if (curSize > PARTSIZE) flush();
    e.con = e.pay = null;
  }
  flush();
  // paper filings (FiledDocs Source "D"): ISBE keys their D-2 totals but publishes no itemized rows for them in Receipts.txt /
  // Expenditures.txt. The report PDF ISBE serves for them (D2Quarterly.aspx -> CDPDFViewer.aspx) carries the same D-2 totals,
  // with no schedules: ISBE publishes no itemization for paper filings.
  if (paper.length) {
    console.log(`${paper.length} D-2 reports were filed on paper`);
    fs.writeFileSync(path.join(RAW, ST, 'paper_reports.json'), JSON.stringify(paper, null, 1));
  }
  if (docArchUsed) console.log(`${docArchUsed} D-2 reports are current in D2Totals.txt (not archived) while their filed document is marked archived in FiledDocs.txt`);
  const typeCounts = {}; for (const m of cmtes.values()) typeCounts[m.TypeOfCommittee || '(no type listed)'] = (typeCounts[m.TypeOfCommittee || '(no type listed)'] || 0) + 1;
  const withRecord = new Set(plan.map(e => e.cid));
  console.log(`Committees.txt lists ${cmtes.size} committees (${Object.entries(typeCounts).map(([k, v]) => `${v} ${k}`).join(', ')}); ${withRecord.size} have a record in a cycle from ${FIRST_YEAR} on.`);

  const cycles = [...new Set(plan.map(e => e.cycle))].sort();
  const out = {
    state: ST, authority: 'Illinois State Board of Elections',
    cycle: `Two-year election cycles ${cycles[0]} through ${cycles[cycles.length - 1]} (odd + even year). ISBE's data defines no cycle; each D-2 report is placed in the cycle of its period end date. Illinois statewide executive terms are four years.`,
    built: new Date().toISOString().slice(0, 10),
    sources: [
      { label: 'ISBE campaign disclosure data files (Candidates, CmteCandidateLinks, Committees, FiledDocs, D2Totals, Receipts, Expenditures)', url: BASE },
      { label: 'ISBE committee search', url: SITE + 'CommitteeSearch.aspx' },
    ],
    checks: { n: stat.n, failed: stat.failed },
    notes: [
      'One record per committee per two-year cycle (odd + even year) in which it filed a D-2 report; a report belongs to the cycle in which its period ends. Every committee ISBE lists is a filer: candidate committees (every state and local office in ISBE\'s system) are named for their candidates and carry the candidate\'s office; every other committee (political action, political party, ballot initiative, independent expenditure, limited activity) is named as filed, with office and type = ISBE\'s own committee type.',
      'A committee with no D-2 report in a cycle but other filed documents in it (statement of organization, A-1 large contribution report, B-1 independent expenditure report, reports without a totals row) has that cycle\'s record: raised / spent are the sums of its itemized rows (basis: itemized records) and the documents are listed.',
      'raised / spent = the D-2 Total Receipts / Total Expenditures summed over the cycle\'s reports (in-kind contributions are stated separately on the D-2 and are in inKind, not raised); cash = Funds Available at the end of the cycle\'s last report.',
      'contributors = every itemized receipt (D-2 lines 1A individual contributions, 2A transfers in, 3A loans received, 4A other receipts, 5A in-kind contributions), summed per name + city/state + line; the sixth field names the line. top = the 10 largest contributors from lines 1A, 2A and 5A. A-1 rows of a cycle that has D-2 reports are listed where no D-2 row of the cycle repeats them.',
      'payees = every itemized expenditure (D-2 lines 6B transfers out, 7B loans made, 8B expenditures, 9B independent expenditures), summed per payee name + line, with every distinct purpose as filed; B-1 rows of a cycle that has D-2 reports are listed where no D-2 row of the cycle repeats them.',
      'local = a candidate committee whose candidates all run for local offices, or any other committee ISBE registers as a local committee only (not also as a state committee).',
      ...notes,
    ],
    filers: [], dropped: [],
  };
  const dd = path.join(__dirname, '..', 'data');
  fs.mkdirSync(dd, { recursive: true });
  for (const f of fs.readdirSync(dd)) if (/^IL(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `${ST}.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, ST + '.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(JSON.stringify({ filers: stat.filers, candidate: stat.cand, nonCandidate: stat.nonCand, local: stat.local, loose: stat.loose, linked: stat.linked, officeholdersLinked: linkedPeople.size, roster: roster.length,
    contributorRows: stat.contributors, payeeRows: stat.payees, checks: stat.n, failed: stat.failed.length, parts: parts.length, byType: stat.byType, byCycle: stat.byCycle }, null, 1));
}
// the full contributor and payee lists of ~12,000 committees need more than node's default heap
if (!process.env.IL_HEAP && !/max-old-space-size/.test(process.execArgv.join(' '))) {
  const r = spawnSync(process.execPath, ['--max-old-space-size=20000', __filename], { stdio: 'inherit', env: { ...process.env, IL_HEAP: '1' }, windowsHide: true });
  process.exit(r.status == null ? 1 : r.status);
} else main().catch(e => { console.error(e); process.exit(1); });
