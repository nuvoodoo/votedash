'use strict';
// Illinois — Illinois State Board of Elections (ISBE) campaign disclosure data files (no login):
// https://www.elections.il.gov/campaigndisclosuredatafiles/ — Candidates, CmteCandidateLinks, Committees, FiledDocs (report
// periods, amendments), D2Totals (each D-2 report's stated totals), Receipts (~1 GB) and Expenditures (itemized rows).
// Tab-delimited, latin1, quote characters are literal. The big files are streamed.
//
// Filers: every committee ISBE types "Candidate" that is linked to a candidate for a state office (State Representative,
// State Senator, the statewide executive offices, Supreme/Appellate/Circuit/Subcircuit Court judge), one record per
// two-year election cycle in which it filed a D-2 report (period ending Jan 1, 2015 or later). ISBE's data has no cycle
// field, so each D-2 report goes to the cycle (odd year + even year, "2025–26") of its period end date.
// raised / spent / cash = the stated D-2 Total Receipts, Total Expenditures (summed over the cycle's reports) and the last
// report's Funds Available at the end of the period. contributors = every itemized receipt (Receipts.txt, D-2 Part A lines),
// payees = every itemized expenditure (Expenditures.txt, Part B lines), summed per name + city/state + D-2 line.
// Checks per D-2 report: itemized rows per line = the report's stated itemized line; stated lines add up to the stated
// totals; beginning funds + total receipts - total expenditures = ending funds; beginning funds = prior report's ending funds.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const { RAW, get, write } = require('../lib');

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
  let H = null, w = 0, n = 0, bad = 0, v;
  const col = k => (v[H[k]] || '').trim();
  for await (const line of rl) {
    if (!line) continue;
    v = line.split('\t');
    if (!H) { H = Object.fromEntries(v.map((k, i) => [k.trim(), i])); w = v.length; continue; }
    n++; if (v.length !== w) bad++;
    fn(col);
  }
  return { rows: n, badCols: bad };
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
  const cand = new Map(cands.filter(c => STATE_DT.has(c.DistrictType)).map(c => [c.ID, c]));
  const officeOf = c => /Court$/.test(c.DistrictType) ? `${c.Office} (${c.DistrictType})` : c.Office;

  // candidate committees linked to a state-office candidacy
  const candsOf = new Map(); const otherTypes = {};
  for (const l of links) {
    const c = cand.get(l.CandidateID); if (!c) continue;
    const m = cmtes.get(l.CommitteeID); if (!m) continue;
    if (m.TypeOfCommittee !== 'Candidate') { otherTypes[m.TypeOfCommittee || '(blank)'] = (otherTypes[m.TypeOfCommittee || '(blank)'] || new Set()).add(l.CommitteeID); continue; }
    if (!candsOf.has(l.CommitteeID)) candsOf.set(l.CommitteeID, []);
    candsOf.get(l.CommitteeID).push(c);
  }

  // D-2 totals (not archived) of those committees, all years (pre-2015 ones only as the predecessor for continuity)
  const d2 = []; let d2arch = 0;
  await each(get(ST, BASE + 'D2Totals.txt'), r => {
    if (!candsOf.has(r('CommitteeID'))) return;
    if (r('Archived') === 'True') { d2arch++; return; }
    const t = { ID: r('ID'), CommitteeID: r('CommitteeID'), FiledDocID: r('FiledDocID') };
    for (const k of ['BegFundsAvail', ...RECEIPT_LINES, 'TotalReceipts', 'InKindI', 'InKindNI', 'TotalInKind', ...EXPEND_LINES, 'TotalExpend', 'DebtsI', 'DebtsNI', 'TotalDebts', 'TotalInvest', 'EndFundsAvail']) t[k] = cents(r(k));
    d2.push(t);
  });
  const want = new Set(d2.map(t => t.FiledDocID)); const docs = new Map();
  await each(get(ST, BASE + 'FiledDocs.txt'), r => {
    if (!want.has(r('ID'))) return;
    docs.set(r('ID'), { DocName: r('DocName'), Amend: r('Amend') === 'True', beg: r('RptPdBegDate').slice(0, 10), end: r('RptPdEndDate').slice(0, 10), rcvd: r('RcvdDateTime'), Archived: r('Archived') === 'True', paper: r('Source') === 'D' });
  });

  // per committee: reports in period order; one report per identical period (the agency's current version: a report whose
  // filed document is not archived, then the latest received)
  const today = new Date().toISOString().slice(0, 10);
  const byCmte = new Map(); let docArchUsed = 0;
  for (const t of d2) {
    const d = docs.get(t.FiledDocID); if (!d) { notes.push(`D-2 totals row ${t.ID} (committee ${t.CommitteeID}) points to filed document ${t.FiledDocID}, which is not in FiledDocs.txt`); continue; }
    if (!d.beg || !d.end || d.beg > d.end || d.end > today) { if (d.end >= `${FIRST_YEAR}`) notes.push(`committee ${t.CommitteeID}: D-2 document ${t.FiledDocID} has period ${d.beg}..${d.end} as filed — not placed in a cycle`); continue; }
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
  console.log(new Set(plan.map(e => e.cid)).size, 'candidate committees with D-2 reports ending', FIRST_YEAR, 'or later;', plan.length, 'committee-cycles');

  // itemized receipts and expenditures of the chosen reports
  const add = (map, key, init, amt, upd) => { let e = map.get(key); if (!e) map.set(key, e = init()); e[1] += amt; e[2]++; upd(e); };
  const tally = (e, doc, part, amt, archived) => { const s = e.sums.get(doc)[archived ? 'arch' : 'cur']; s[part] = (s[part] || 0) + amt; };
  const partsSeen = {}; let archRows = 0;
  const rc = await each(big('Receipts.txt'), r => {
    const e = repDoc.get(r('FiledDocID')); if (!e) return;
    const part = r('D2Part'), amt = cents(r('Amount')), archived = r('Archived') === 'True';
    partsSeen[part] = (partsSeen[part] || 0) + 1;
    tally(e, r('FiledDocID'), part, amt, archived);
    if (archived) { archRows++; return; }
    const name = clean([r('FirstName'), r('LastOnlyName')].filter(Boolean).join(' '));
    const place = clean([r('City'), r('State')].filter(Boolean).join(', '));
    const job = clean([r('Employer'), r('Occupation')].filter(Boolean).join(' / '));
    const date = r('RcvDate');
    add(e.con, norm(name) + '|' + norm(place) + '|' + part, () => [name, 0, 0, place, '', (PART[part] || [, part])[1], '', part], amt, x => { if (job && date >= x[6]) { x[4] = job; x[6] = date; } });
  });
  const ec = await each(big('Expenditures.txt'), r => {
    const e = repDoc.get(r('FiledDocID')); if (!e) return;
    const part = r('D2Part'), amt = cents(r('Amount')), archived = r('Archived') === 'True';
    partsSeen[part] = (partsSeen[part] || 0) + 1;
    tally(e, r('FiledDocID'), part, amt, archived);
    if (archived) { archRows++; return; }
    const name = clean([r('FirstName'), r('LastOnlyName')].filter(Boolean).join(' '));
    const purpose = clean(r('Purpose'));
    add(e.pay, norm(name) + '|' + part, () => [name, 0, 0, new Set(), (PART[part] || [, part])[1]], amt, x => { if (purpose) x[3].add(purpose); });
  });
  console.log('Receipts rows', rc.rows, 'Expenditures rows', ec.rows, 'parts', JSON.stringify(partsSeen), 'archived itemized rows on current reports', archRows);
  if (rc.badCols || ec.badCols) notes.push(`rows whose column count differs from the header: Receipts ${rc.badCols}, Expenditures ${ec.badCols}`);
  for (const p of Object.keys(partsSeen)) if (!PART[p]) notes.push(`itemized rows with D-2 part "${p}" (${partsSeen[p]}) have no stated line to check against`);

  // officeholder links: the committee is linked to a candidacy for the roster member's office (and district), and the
  // candidate's surname and first name agree; a committee matching two roster members, or none, stays unlinked
  const rosterHits = new Map();
  for (const o of roster) {
    const offs = ROSTER_OFFICE[o.office]; if (!offs) { notes.push(`roster office "${o.office}" not mapped`); continue; }
    const w = words(o.name), last = w[w.length - 1], first = w[0];
    for (const [cid, cs] of candsOf) {
      const ok = cs.some(c => {
        if (!offs.includes(c.Office.toUpperCase())) return false;
        if (o.district != null && String(+c.District) !== String(+o.district)) return false;
        if (!words(c.LastName).includes(last)) return false;
        const fw = words(c.FirstName);
        return fw.some(f => f === first || (f.length > 1 && first.startsWith(f)) || (first.length > 1 && f.startsWith(first)));
      });
      if (ok) { if (!rosterHits.has(cid)) rosterHits.set(cid, []); rosterHits.get(cid).push(o); }
    }
  }
  const linkOf = cid => { const h = rosterHits.get(cid) || []; return h.length === 1 ? h[0] : null; };
  for (const [cid, h] of rosterHits) if (h.length > 1) notes.push(`committee ${cid} (${cmtes.get(cid).Name}) matches ${h.length} officeholders (${h.map(o => o.name).join(', ')}) — left unlinked`);
  const linkedPeople = new Set(plan.map(e => linkOf(e.cid)).filter(Boolean).map(o => o.id));
  for (const o of roster) if (!linkedPeople.has(o.id)) notes.push(`officeholder ${o.name} (${o.office}${o.district ? ' ' + o.district : ''}): no ISBE candidate committee matched by name + office${o.district ? ' + district' : ''} — not linked`);

  // filer records + checks
  const filers = [], checks = [], keyOf = new Map(), paper = [];
  for (const e of plan) {
    const m = cmtes.get(e.cid), cs = candsOf.get(e.cid), o = linkOf(e.cid);
    // the committee's candidates: candidate records whose surnames share a word are taken as one person, named by the
    // latest record (highest ISBE candidate ID); records with unrelated surnames (joint tickets) are listed side by side
    const ps = [];
    for (const c of [...cs].sort((a, b) => +b.ID - +a.ID)) { const s = words(c.LastName); if (!ps.some(p => words(p.LastName).some(x => s.includes(x)))) ps.push(c); }
    const offs = [...new Set(cs.map(c => officeOf(c) + (c.District ? ' ' + c.District : '')))];
    const single = new Set(cs.map(c => officeOf(c) + '|' + c.District)).size === 1;
    const prefix = `[${e.cycle} · committee ${e.cid}]`;
    const who = o ? o.id : ps.map(c => clean(`${c.FirstName} ${c.LastName}`)).join(' / ');
    for (const r of e.reps) {
      const t = r.t, s = e.sums.get(t.FiledDocID).cur, sa = e.sums.get(t.FiledDocID).arch;
      const tag = `${prefix} ${r.d.DocName}${r.d.Amend ? ' (amended)' : ''} ${r.d.beg}..${r.d.end} (document ${t.FiledDocID}${r.d.paper ? ', filed on paper' : ''})`;
      if (r.d.paper) paper.push({ committee: e.cid, document: t.FiledDocID, report: r.d.DocName, period: `${r.d.beg}..${r.d.end}`, url: `${SITE}D2Quarterly.aspx?id=${t.FiledDocID}` });
      for (const [p, [col, label]] of Object.entries(PART)) {
        const archNote = sa[p] ? ` [archived itemized rows on this report: $${usd(sa[p])}]` : '';
        checks.push({ who, what: `${tag}: itemized ${label} (${p}) = stated itemized line${archNote}`, ours: usd(s[p] || 0), official: usd(t[col]) });
      }
      checks.push({ who, what: `${tag}: stated receipt lines (1A-4A itemized + not itemized) = stated total receipts`, ours: usd(RECEIPT_LINES.reduce((a, k) => a + t[k], 0)), official: usd(t.TotalReceipts) });
      checks.push({ who, what: `${tag}: stated expenditure lines (6B-9B itemized + not itemized) = stated total expenditures`, ours: usd(EXPEND_LINES.reduce((a, k) => a + t[k], 0)), official: usd(t.TotalExpend) });
      checks.push({ who, what: `${tag}: stated in-kind lines = stated total in-kind`, ours: usd(t.InKindI + t.InKindNI), official: usd(t.TotalInKind) });
      checks.push({ who, what: `${tag}: beginning funds + total receipts - total expenditures = stated ending funds`, ours: usd(t.BegFundsAvail + t.TotalReceipts - t.TotalExpend), official: usd(t.EndFundsAvail) });
      if (r.prev) checks.push({ who, what: `${tag}: beginning funds = ending funds of the prior report (${r.prev.d.DocName} ${r.prev.d.beg}..${r.prev.d.end}, document ${r.prev.t.FiledDocID})`, ours: usd(t.BegFundsAvail), official: usd(r.prev.t.EndFundsAvail) });
    }
    const first = e.reps[0], last = e.reps[e.reps.length - 1];
    const contributors = [...e.con.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => [x[0], usd(x[1]), x[2], x[3], x[4], x[5]]);
    const payees = [...e.pay.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => [x[0], usd(x[1]), x[2], [...x[3]].join('; '), x[4]]);
    // top 10: contributions only (individual, transfers in, in-kind), summed per contributor name + place across those lines
    const top = new Map();
    for (const x of e.con.values()) { if (!CONTRIB.has(x[7])) continue; const k = norm(x[0]) + '|' + norm(x[3]); const y = top.get(k) || [x[0], 0]; y[1] += x[1]; top.set(k, y); }
    const f = {
      name: ps.map(c => clean(`${c.FirstName} ${c.LastName}`)).join(' / '),
      office: single ? officeOf(cs[0]) : offs.join('; '), district: single ? (cs[0].District || null) : null,
      party: [...new Set(ps.map(c => c.PartyAffiliation).filter(Boolean))].join(' / ') || null,
      committee: clean(m.Name), committeeId: e.cid, id: o ? o.id : null, cycle: e.cycle, from: first.d.beg, to: last.d.end,
      raised: usd(e.reps.reduce((a, r) => a + r.t.TotalReceipts, 0)), spent: usd(e.reps.reduce((a, r) => a + r.t.TotalExpend, 0)), cash: usd(last.t.EndFundsAvail),
      inKind: usd(e.reps.reduce((a, r) => a + r.t.TotalInKind, 0)), debts: usd(last.t.TotalDebts), investments: usd(last.t.TotalInvest),
      top: [...top.values()].filter(x => x[1] > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(x => [x[0], usd(x[1])]),
      contributors, payees, reports: e.reps.length, offices: offs, committeeStatus: m.Status,
      src: { url: `${SITE}CommitteeDetail.aspx?ID=${e.cid}`, label: `ISBE committee ${e.cid} — ${clean(m.Name)}` },
    };
    filers.push(f); keyOf.set(f, prefix);
  }
  // paper filings (FiledDocs Source "D"): ISBE keys their D-2 totals but publishes no itemized rows for them in Receipts.txt /
  // Expenditures.txt (none of the agency's paper-filed D-2 reports since 2015 has a row); the itemization is in the scanned report
  if (paper.length) {
    notes.push(`${paper.length} of these D-2 reports were filed on paper. ISBE publishes their stated totals in its data files and their itemized receipts and expenditures as the scanned reports.`);
    fs.writeFileSync(path.join(RAW, ST, 'paper_reports.json'), JSON.stringify(paper, null, 1));
  }
  if (docArchUsed) notes.push(`${docArchUsed} D-2 reports are current in D2Totals.txt (not archived) while their filed document is marked archived in FiledDocs.txt; they are used where no other current report covers the same period`);
  for (const [t, s] of Object.entries(otherTypes)) notes.push(`${s.size} committees of type "${t}" are linked to state-office candidates; they are not candidate committees and are not included`);

  const cycles = [...new Set(plan.map(e => e.cycle))].sort();
  const out = write(ST, {
    authority: 'Illinois State Board of Elections',
    cycle: `Two-year election cycles ${cycles[0]} through ${cycles[cycles.length - 1]} (odd + even year). ISBE's data defines no cycle; each D-2 report is placed in the cycle of its period end date. Illinois statewide executive terms are four years.`,
    sources: [
      { label: 'ISBE campaign disclosure data files (Candidates, CmteCandidateLinks, Committees, FiledDocs, D2Totals, Receipts, Expenditures)', url: BASE },
      { label: 'ISBE committee search', url: SITE + 'CommitteeSearch.aspx' },
    ],
    filers, checks,
    notes: [
      'One record per candidate committee per two-year cycle (odd + even year) in which it filed a D-2 report; a report belongs to the cycle in which its period ends.',
      'raised / spent = the D-2 Total Receipts / Total Expenditures summed over the cycle\'s reports (in-kind contributions are stated separately on the D-2 and are in inKind, not raised); cash = Funds Available at the end of the cycle\'s last report.',
      'contributors = every itemized receipt (D-2 lines 1A individual contributions, 2A transfers in, 3A loans received, 4A other receipts, 5A in-kind contributions), summed per name + city/state + line; the sixth field names the line. top = the 10 largest contributors from lines 1A, 2A and 5A.',
      'payees = every itemized expenditure (D-2 lines 6B transfers out, 7B loans made, 8B expenditures, 9B independent expenditures), summed per payee name + line, with every distinct purpose as filed.',
      ...notes,
    ],
  });
  // write() attaches failing checks by id/name, which repeats across a committee's cycles; keep each filer's own
  for (const f of out.filers) { const p = keyOf.get(f); const mine = out.checks.failed.filter(c => c.what.startsWith(p + ' ')); if (mine.length) f.issues = mine.map(c => ({ what: c.what, ours: c.ours, official: c.official })); else delete f.issues; }
  fs.writeFileSync(path.join(__dirname, '..', 'data', ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
  fs.rmSync(path.join(__dirname, '..', 'data', ST + '.json'), { force: true });
  console.log('filer records', filers.length, 'linked', filers.filter(f => f.id).length, 'officeholders linked', linkedPeople.size, '/', roster.length,
    'contributor rows', filers.reduce((a, f) => a + f.contributors.length, 0), 'payee rows', filers.reduce((a, f) => a + f.payees.length, 0), 'cycles', cycles.join(' '));
}
main().catch(e => { console.error(e); process.exit(1); });

