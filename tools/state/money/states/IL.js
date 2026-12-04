'use strict';
// Illinois — Illinois State Board of Elections (ISBE) campaign disclosure bulk data files (no login):
// Candidates, CmteCandidateLinks, Committees, FiledDocs (report periods/amendments), D2Totals (each D-2 report's stated
// totals) and Receipts (itemized receipts, ~1 GB, streamed). Illinois defines no multi-year cycle, so the period is
// Jan 1, 2025 through the latest D-2 quarterly report on file.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { get, write } = require('../lib');

const ST = 'IL';
const BASE = 'https://www.elections.il.gov/campaigndisclosuredatafiles/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/IL.json');

// tab-delimited file -> array of objects (Illinois files use bare tabs; quotes are literal characters)
function tsv(f) {
  const lines = fs.readFileSync(f, 'latin1').split(/\r?\n/); const h = lines[0].split('\t');
  return lines.slice(1).filter(Boolean).map(l => { const v = l.split('\t'); return Object.fromEntries(h.map((k, i) => [k, (v[i] || '').trim()])); });
}
const cents = v => Math.round(Number(v || 0) * 100);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/"[^"]*"/g, ' ').replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = n => norm(n).split(' ').filter(x => x && !SUFFIX.test(x));

const OFFICE = { upper: ['State Senator', 'Senate'], lower: ['State Representative', 'Representative'], Governor: ['Governor'], 'Lieutenant Governor': ['Lieutenant Governor'], 'Attorney General': ['Attorney General'], Comptroller: ['Comptroller'], Treasurer: ['Treasurer'], 'Secretary of State': ['Secretary of State'] };

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const cands = tsv(get(ST, BASE + 'Candidates.txt'));
  const links = tsv(get(ST, BASE + 'CmteCandidateLinks.txt'));
  const cmtes = new Map(tsv(get(ST, BASE + 'Committees.txt')).map(c => [c.ID, c]));
  const docs = new Map(tsv(get(ST, BASE + 'FiledDocs.txt')).map(d => [d.ID, d]));
  const d2 = tsv(get(ST, BASE + 'D2Totals.txt'));
  const cmteOf = new Map(); for (const l of links) { if (!cmteOf.has(l.CandidateID)) cmteOf.set(l.CandidateID, []); cmteOf.get(l.CandidateID).push(l.CommitteeID); }

  // current (non-archived) D-2 reports whose period ends on or after Jan 1, 2025, by committee
  const reps = new Map();
  for (const t of d2) {
    if (t.Archived === 'True') continue;
    const doc = docs.get(t.FiledDocID); if (!doc || doc.Archived === 'True' || !doc.RptPdEndDate) continue;
    if (doc.RptPdEndDate.slice(0, 10) < '2025-01-01') continue;
    if (!reps.has(t.CommitteeID)) reps.set(t.CommitteeID, []);
    reps.get(t.CommitteeID).push({ t, doc, beg: doc.RptPdBegDate.slice(0, 10), end: doc.RptPdEndDate.slice(0, 10) });
  }
  // last report ending before 2025, for the starting-cash check of the first 2025 report
  const filers = [], checks = [], notes = [], picked = [];
  for (const o of roster) {
    const off = OFFICE[o.office]; if (!off) { notes.push(`${o.name}: office ${o.office} not mapped`); continue; }
    const w = words(o.name), last = w[w.length - 1], first = w[0];
    const same = c => { const cl = words(c.LastName); return cl[cl.length - 1] === last || norm(c.LastName) === w.slice(1).join(' '); };
    const firstOk = c => { const f = words(c.FirstName)[0] || ''; return f === first || f.startsWith(first) || first.startsWith(f); };
    const here = cands.filter(c => same(c) && c.Office === off[0] && (!off[1] || String(+c.District) === String(+o.district)));
    if (!here.length) { notes.push(`${o.name} (${o.office} ${o.district || ''}): no ISBE candidate record for this office`); continue; }
    const candCmtes = ids => [...new Set(ids.flatMap(id => cmteOf.get(id) || []))].filter(id => { const c = cmtes.get(id); return c && c.TypeOfCommittee === 'Candidate' && reps.has(id); });
    let ids = candCmtes(here.map(c => c.ID));
    if (!ids.length) { // the same person's committee may be linked to another office record (same full name)
      const fn = norm(here[0].FirstName);
      ids = candCmtes(cands.filter(c => same(c) && norm(c.FirstName) === fn).map(c => c.ID));
    }
    if (!ids.length) { notes.push(`${o.name}: no candidate committee with 2025-26 D-2 reports`); continue; }
    if (ids.length > 1) { notes.push(`${o.name}: ${ids.length} candidate committees with 2025-26 reports (${ids.map(i => cmtes.get(i).Name).join('; ')}) — left out`); continue; }
    if (!here.some(firstOk)) notes.push(`${o.name}: ISBE candidate record "${here[0].FirstName} ${here[0].LastName}" (matched on last name + office + district)`);
    picked.push({ o, cid: ids[0] });
  }
  const wantDocs = new Map();
  for (const p of picked) {
    const list = reps.get(p.cid).sort((a, b) => a.end < b.end ? -1 : a.end > b.end ? 1 : a.doc.RcvdDateTime < b.doc.RcvdDateTime ? -1 : 1);
    // one report per period: the latest filed version
    const byPd = new Map(); for (const r of list) byPd.set(r.beg + '|' + r.end, r);
    p.list = [...byPd.values()].sort((a, b) => a.end < b.end ? -1 : 1);
    for (const r of p.list) wantDocs.set(r.t.FiledDocID, { cid: p.cid, sum: { '1A': 0, '2A': 0, '3A': 0, '4A': 0 }, rows: [] });
  }
  // stream itemized receipts for the chosen reports
  const rl = readline.createInterface({ input: fs.createReadStream(get(ST, BASE + 'Receipts.txt'), { encoding: 'latin1' }), crlfDelay: Infinity });
  let H = null;
  for await (const line of rl) {
    const v = line.split('\t');
    if (!H) { H = Object.fromEntries(v.map((k, i) => [k.trim(), i])); continue; }
    const w = wantDocs.get((v[H.FiledDocID] || '').trim()); if (!w) continue;
    const part = (v[H.D2Part] || '').trim(), amt = cents(v[H.Amount]);
    if (w.sum[part] != null) w.sum[part] += amt;
    if (part === '1A' || part === '2A') w.rows.push({ part, who: [v[H.FirstName], v[H.LastOnlyName]].map(s => (s || '').trim()).filter(Boolean).join(' '), amt });
  }
  for (const { o, cid, list } of picked) {
    const c = cmtes.get(cid);
    // the 2025-26 window: reports from the first one beginning on/after Jan 1, 2025 (or the one spanning it)
    const tag = r => `${r.doc.DocName} ${r.beg}..${r.end}`;
    let bad = false;
    for (let i = 0; i < list.length; i++) {
      const r = list[i], t = r.t, s = wantDocs.get(t.FiledDocID).sum;
      if (i && list[i - 1].end >= r.beg) { notes.push(`${o.name}: overlapping report periods (${tag(list[i - 1])} / ${tag(r)}) — left out`); bad = true; break; }
      checks.push({ who: o.id, what: `${tag(r)}: itemized receipts (1A-4A) = stated itemized lines`, ours: s['1A'] + s['2A'] + s['3A'] + s['4A'], official: cents(t.IndivContribI) + cents(t.XferInI) + cents(t.LoanRcvI) + cents(t.OtherRctI) });
      checks.push({ who: o.id, what: `${tag(r)}: beginning funds + receipts - expenditures = stated ending funds`, ours: cents(t.BegFundsAvail) + cents(t.TotalReceipts) - cents(t.TotalExpend), official: cents(t.EndFundsAvail) });
      if (i) checks.push({ who: o.id, what: `${tag(r)}: beginning funds = prior report ending funds`, ours: cents(t.BegFundsAvail), official: cents(list[i - 1].t.EndFundsAvail) });
    }
    if (bad) continue;
    const first = list[0], last = list[list.length - 1];
    const tot = {}; const kinds = { individual: 0, committee: 0 };
    for (const r of list) for (const x of wantDocs.get(r.t.FiledDocID).rows) {
      const k = norm(x.who); (tot[k] = tot[k] || [x.who.replace(/\s+/g, ' '), 0])[1] += x.amt;
      kinds[x.part === '1A' ? 'individual' : 'committee'] += x.amt;
    }
    filers.push({
      name: o.name, office: o.office, district: o.district || null, party: o.party, committee: c.Name, id: o.id,
      from: first.beg, to: last.end,
      raised: list.reduce((a, r) => a + cents(r.t.TotalReceipts), 0) / 100, spent: list.reduce((a, r) => a + cents(r.t.TotalExpend), 0) / 100, cash: cents(last.t.EndFundsAvail) / 100,
      top: Object.values(tot).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, v]) => [n, v / 100]),
      kinds: { individual: kinds.individual / 100, committee: kinds.committee / 100 },
      src: { url: `https://www.elections.il.gov/CampaignDisclosure/CommitteeDetail.aspx?ID=${cid}`, label: `ISBE committee ${cid} — ${c.Name}` },
    });
  }
  for (const n of notes) console.log('  note:', n);
  write(ST, {
    authority: 'Illinois State Board of Elections',
    cycle: '2025–26',
    sources: [
      { label: 'ISBE campaign disclosure data files (Candidates, Committees, FiledDocs, D2Totals, Receipts)', url: 'https://www.elections.il.gov/CampaignDisclosure/DownloadCampaignDisclosureData.aspx' },
    ],
    filers, checks,
  });
}
main();
