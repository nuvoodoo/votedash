'use strict';
// Pennsylvania: Department of State, Bureau of Campaign Finance & Lobbying Disclosure, full campaign finance exports
// (filer / contrib / expense / receipt files per election year, 2016 through 2026). Each report row in the filer file
// states the filer's office/district/party, the committee's BEGINNING balance and its unitemized MONETARY contributions;
// every itemized contribution, expenditure and other receipt is in the detail files, keyed by the report.
// Filers: every filer ID that names an office on any of its reports (candidates, filer type 1, and candidate committees,
// filer type 2; PACs and party committees name no office). One record per filer per election year (EYEAR), built from
// the latest version of each report (cycles 1-7 regular, 8/9 special election) filed for that year.
// Check per report: stated beginning + unitemized monetary + itemized monetary contributions + other receipts
// − expenditures = the next regular report's stated beginning balance (same or next election year).
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const L = require('../lib');

const ST = 'PA';
const YEARS = Array.from({ length: 11 }, (_, i) => String(2016 + i));
const BASE = 'https://www.pa.gov/content/dam/copapwp-pagov/en/dos/resources/voting-and-elections/campaign-finance/campaign-finance-data/';
const PAGE = 'https://www.pa.gov/agencies/dos/resources/voting-and-elections-resources/campaign-finance-data';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const OFFICE = { lower: 'STH', upper: 'STS', Governor: 'GOV', 'Lieutenant Governor': 'LTG', 'Attorney General': 'ATT', 'State Treasurer': 'TRE', 'Auditor General': 'AUD' };

// The export files are comma separated with quoted text, but quotes inside names are not doubled (O"Malley) and
// some text fields hold line breaks. A quote closes a field only when a comma or the end of the record follows it.
function fields(s) {
  const out = []; let cur = '', q = false, i = 0;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"' && (i + 1 === s.length || s[i + 1] === ',')) q = false; else cur += ch; }
    else if (ch === '"' && cur === '') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return { f: out, open: q };
}
// pre: a cheap test on the raw line (the report id is the first field) so unneeded rows are not parsed
async function each(file, want, fn, pre) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'latin1' }), crlfDelay: Infinity });
  let buf = null, first = true, bad = 0;
  for await (const line of rl) {
    if (first) { first = false; continue; }
    if (buf == null && pre && !pre(line.slice(0, line.indexOf(',')))) continue;
    const s = buf == null ? line : buf + '\n' + line;
    const p = fields(s);
    if (p.open || p.f.length < want) { if (s.length < 20000) { buf = s; continue; } bad++; buf = null; continue; }
    buf = null;
    if (p.f.length !== want) { bad++; continue; }
    fn(p.f);
  }
  return bad;
}
const r2 = n => Math.round(n * 100) / 100;
// some names in the export carry HTML entities (&amp; &#39;)
const ent = s => String(s).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const clean = s => ent(s).replace(/\s+/g, ' ').trim();
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (hay, w) => (' ' + hay + ' ').includes(' ' + w + ' ');
const iso = d => /^\d{8}$/.test(d) && d >= '19900101' && d <= '20271231' ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null;

(async () => {
  const dir = {};
  for (const y of YEARS) {
    const files = L.unzip(L.get(ST, BASE + y + '.zip'));
    dir[y] = k => files.find(f => path.basename(f).toLowerCase() === `${k}_${y}.txt`);
  }
  L.get(ST, BASE + 'readme-cf-data.txt');

  // ---- filer rows (one per report filed)
  const rows = [];
  for (const y of YEARS) {
    await each(dir[y]('filer'), 22, f => rows.push({
      cfid: f[0], id: f[1].trim(), y: +f[2], sub: f[3], cyc: +f[4], amend: f[5], term: f[6], type: f[7], name: clean(f[8]),
      office: f[9].trim(), dist: f[10].trim(), party: f[11].trim(), begin: L.num(f[19]), monetary: L.num(f[20]), inkind: L.num(f[21]),
    }));
  }
  const byId = new Map();
  for (const r of rows) { const a = byId.get(r.id) || []; a.push(r); byId.set(r.id, a); }
  const cand = new Set([...byId].filter(([, rs]) => rs.some(r => r.office)).map(([id]) => id));

  // ---- roster -> filer IDs.
  //  committees (filer type 2) with 2025/26 reports whose name carries the officeholder's last name and either their
  //  first name or (on any report) their own office and district;
  //  candidates (filer type 1) filing for the officeholder's own seat under their first and last name.
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const link = new Map(); const unmatched = [];
  for (const p of roster) {
    const oc = OFFICE[p.office]; if (!oc) { unmatched.push([p, 'office not mapped']); continue; }
    const leg = oc === 'STH' || oc === 'STS';
    const toks = norm(p.name).split(' ').filter(t => !/^(JR|SR|II|III|IV)$/.test(t));
    const last = toks[toks.length - 1], firsts = new Set([toks[0]]);
    const key = r => r.office + '|' + (r.office === 'STH' || r.office === 'STS' ? String(Number(r.dist)) : '');
    const home = oc + '|' + (leg ? String(p.district) : '');
    const seats = new Set([home]);
    for (const r of rows) if (r.type === '1' && r.office && has(norm(r.name), last) && (seats.has(key(r)) || has(norm(r.name), toks[0]))) seats.add(key(r));
    const seat = r => seats.has(key(r));
    for (const r of rows) if (r.type === '1' && seat(r) && has(norm(r.name), last)) for (const t of norm(r.name).split(' ')) if (t !== last && t.length > 1) firsts.add(t);
    const cands = [];
    for (const [id, rs] of byId) {
      if (!rs.some(r => r.type === '2')) continue;
      if (!rs.some(r => r.y >= 2025)) continue;
      const nm = norm(rs[rs.length - 1].name);
      if (!has(nm, last)) continue;
      const bySeat = rs.some(seat);
      const byFirst = [...firsts].some(t => has(nm, t));
      const otherSeat = rs.some(r => r.office && !seat(r) && !(leg && (r.office === 'STH' || r.office === 'STS')));
      if ((bySeat || byFirst) && !otherSeat) cands.push({ id, nm, bySeat, byFirst });
    }
    let pick = cands;
    if (pick.length > 1) pick = cands.filter(c => c.bySeat && c.byFirst);
    if (pick.length > 1) pick = pick.filter(c => has(c.nm, toks[0]));
    if (!pick.length && cands.filter(c => c.bySeat).length === 1) pick = cands.filter(c => c.bySeat);
    const got = [];
    if (pick.length === 1) got.push(pick[0].id);
    // candidate filer IDs for the officeholder's own seat, first + last name
    for (const [id, rs] of byId) if (rs.some(r => r.type === '1' && key(r) === home && has(norm(r.name), last) && has(norm(r.name), toks[0]))) got.push(id);
    if (!got.length) unmatched.push([p, cands.length ? 'ambiguous: ' + cands.map(c => c.id + ' ' + c.nm).join(' / ') : 'no committee found']);
    for (const id of got) { const l = link.get(id) || new Set(); l.add(p.id); link.set(id, l); }
  }
  // a filer ID claimed by more than one officeholder is not linked
  const linkOf = id => { const l = link.get(id); return l && l.size === 1 ? [...l][0] : null; };

  // ---- the latest version of each report: filer + election year + cycle
  const reps = new Map();
  for (const r of rows) {
    if (!cand.has(r.id)) continue;
    const k = r.id + '|' + r.y + '|' + r.cyc;
    const o = reps.get(k);
    if (!o || r.sub > o.sub || (r.sub === o.sub && +r.cfid > +o.cfid)) reps.set(k, r);
  }
  const use = new Map([...reps.values()].map(r => [r.cfid, r]));

  // ---- detail files: per report sums, per filer-year contributors / payees / dates
  const agg = new Map(); const A = cf => { let a = agg.get(cf); if (!a) agg.set(cf, a = { contrib: 0, inkind: 0, receipts: 0, spent: 0, n: 0 }); return a; };
  const fy = new Map(); const FY = r => { const k = r.id + '|' + r.y; let e = fy.get(k); if (!e) fy.set(k, e = { contributors: new Map(), payees: new Map(), from: null, to: null }); return e; };
  const span = (e, d) => { if (!d) return; if (!e.from || d < e.from) e.from = d; if (!e.to || d > e.to) e.to = d; };
  const bad = {};
  const pre = cf => use.has(cf);
  for (const y of YEARS) {
    bad['contrib' + y] = await each(dir[y]('contrib'), 26, f => {
      const r = use.get(f[0]); if (!r) return;
      const amt = L.num(f[20] || 0) + L.num(f[22] || 0) + L.num(f[24] || 0);
      const a = A(f[0]); a.n++;
      if (/^II/.test(f[5])) a.inkind += amt;            // Schedule II: in-kind contributions (no cash)
      else a.contrib += amt;
      const e = FY(r);
      for (const d of [f[19], f[21], f[23]]) span(e, iso(d));
      const nm = clean(f[6]) || '(no name filed)', place = [clean(f[9]), clean(f[10])].filter(Boolean).join(', ');
      const job = [clean(f[13]), clean(f[12])].filter(Boolean).join(' / ');
      const k = norm(nm) + '|' + place.toUpperCase();
      const c = e.contributors.get(k) || [nm, 0, 0, place, job];
      c[1] += amt; c[2]++; if (!c[4] && job) c[4] = job;
      e.contributors.set(k, c);
    }, pre);
    bad['receipt' + y] = await each(dir[y]('receipt'), 14, f => { const r = use.get(f[0]); if (!r) return; A(f[0]).receipts += L.num(f[13]); A(f[0]).n++; span(FY(r), iso(f[12])); }, pre);
    bad['expense' + y] = await each(dir[y]('expense'), 14, f => {
      const r = use.get(f[0]); if (!r) return;
      const amt = L.num(f[12]); A(f[0]).spent += amt; A(f[0]).n++;
      const e = FY(r); span(e, iso(f[11]));
      const nm = clean(f[5]) || '(no name filed)', k = norm(nm);
      const p = e.payees.get(k) || [nm, 0, 0, new Set()];
      p[1] += amt; p[2]++; const ds = clean(f[13]); if (ds && p[3].size < 5) p[3].add(ds);
      e.payees.set(k, p);
    }, pre);
    console.log('read', y);
  }

  // ---- checks: chain of regular reports (cycles 1-7) per filer, a report with no balance and no entries skipped
  const checks = [];
  const label = y => `${y} election year`;
  const byFiler = new Map();
  for (const r of reps.values()) { const a = byFiler.get(r.id) || []; a.push(r); byFiler.set(r.id, a); }
  const nameOf = new Map();
  for (const [id, rs] of byFiler) {
    const empty = r => { const a = agg.get(r.cfid); return r.begin === 0 && r.monetary === 0 && (!a || !a.n); };
    const chain = rs.filter(r => r.cyc <= 7 && !empty(r)).sort((a, b) => a.y - b.y || a.cyc - b.cyc);
    for (let i = 0; i + 1 < chain.length; i++) {
      const r = chain[i], n = chain[i + 1]; if (n.y - r.y > 1) continue;
      const a = agg.get(r.cfid) || A(r.cfid);
      const ours = r2(r.begin + r.monetary + a.contrib + a.receipts - a.spent);
      const who = linkOf(id) || recName(rs, r.y);
      checks.push({ who, cycle: label(r.y), committee: recName(rs, r.y) + ` (filer ID ${id})`, what: `${r.y} cycle ${r.cyc} report: beginning ${r.begin} + contributions + receipts − expenditures = beginning of ${n.y} cycle ${n.cyc} report`, ours, official: r2(n.begin) });
    }
  }
  function recName(rs, y) { const k = rs[0].id + '|' + y; if (!nameOf.has(k)) { const ry = rs.filter(r => r.y === y).sort((a, b) => a.cyc - b.cyc); nameOf.set(k, (ry[ry.length - 1] || rs[rs.length - 1]).name); } return nameOf.get(k); }

  // ---- one record per filer per election year
  const filers = [];
  for (const [id, rs] of [...byFiler].sort((a, b) => a[0] < b[0] ? -1 : 1)) {
    const years = [...new Set(rs.map(r => r.y))].sort();
    for (const y of years) {
      const ry = rs.filter(r => r.y === y).sort((a, b) => a.cyc - b.cyc);
      const lastR = ry[ry.length - 1];
      const allY = byId.get(id).filter(r => r.y === y);
      // as filed on that year's reports; a committee that states none that year: the nearest year's report that does
      const near = byId.get(id).slice().sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y) || b.y - a.y);
      const pick = k => { for (let i = ry.length - 1; i >= 0; i--) if (ry[i][k]) return ry[i][k]; const o = allY.find(r => r[k]) || near.find(r => r.office && r[k]); return o ? o[k] : null; };
      let raised = 0, spent = 0, contrib = 0, unit = 0, inkind = 0, receipts = 0;
      for (const r of ry) { const a = agg.get(r.cfid) || { contrib: 0, inkind: 0, receipts: 0, spent: 0 }; unit += r.monetary; contrib += a.contrib; inkind += a.inkind; receipts += a.receipts; spent += a.spent; }
      raised = unit + contrib + receipts;
      const e = fy.get(id + '|' + y) || { contributors: new Map(), payees: new Map(), from: null, to: null };
      const contributors = [...e.contributors.values()].map(c => [c[0], r2(c[1]), c[2], c[3], c[4]]).sort((a, b) => b[1] - a[1]);
      const name = lastR.name;
      const lid = linkOf(id);
      const rp = roster.find(p => p.id === lid);
      filers.push({
        name: rp ? rp.name : name, office: pick('office'), district: pick('dist'), party: pick('party'),
        committee: name + ` (filer ID ${id})`, filer_id: id, filer_type: lastR.type === '1' ? 'Candidate' : lastR.type === '2' ? 'Committee' : lastR.type || null,
        id: lid, cycle: label(y), from: e.from, to: e.to,
        reports: ry.map(r => `cycle ${r.cyc}${r.amend === 'Y' ? ' (amended)' : ''}${r.term === 'Y' ? ' (termination)' : ''}`),
        beginning: ry[0].begin, raised: r2(raised), spent: r2(spent), cash: null,
        unitemized_monetary: r2(unit), itemized_contributions: r2(contrib), in_kind: r2(inkind), other_receipts: r2(receipts),
        top: contributors.filter(c => c[1] > 0).slice(0, 10).map(c => [c[0], c[1]]),
        contributors,
        payees: [...e.payees.values()].map(p => [p[0], r2(p[1]), p[2], [...p[3]].join('; ')]).sort((a, b) => b[1] - a[1]),
        src: { url: 'https://www.campaignfinanceonline.pa.gov/Pages/CFReportSearch.aspx', label: `PA Department of State campaign finance reports, filer ID ${id}, ${y}` },
      });
    }
  }
  const linkedIds = new Set(filers.filter(f => f.id).map(f => f.id));
  console.log('unparsed lines', JSON.stringify(bad));
  console.log('filer records', filers.length, 'filer IDs', byFiler.size, 'linked records', filers.filter(f => f.id).length, 'officeholders linked', linkedIds.size, 'of', roster.length,
    'contributor rows', filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', filers.reduce((s, f) => s + f.payees.length, 0));
  for (const [p, why] of unmatched) console.log('unlinked officeholder:', p.name, p.office, p.district || '', why);
  L.write(ST, {
    authority: 'Pennsylvania Department of State, Bureau of Campaign Finance and Lobbying Disclosure',
    cycle: YEARS.map(label).join(', '),
    sources: [
      { label: `PA Department of State: Full Campaign Finance Report Export (${YEARS[0]}–${YEARS[YEARS.length - 1]})`, url: PAGE },
      ...YEARS.map(y => ({ label: `PA Department of State campaign finance export, ${y}`, url: BASE + y + '.zip' })),
    ],
    filers, checks,
    notes: [
      'Filers: every filer ID in the Department of State export that names an office on any report (candidates and candidate committees), one record per filer per election year 2016–2026.',
      'raised = unitemized monetary contributions stated on each report + itemized monetary contributions + other receipts; spent = itemized expenditures; in-kind contributions are listed separately.',
      'contributors = every itemized contribution (incl. in-kind) summed per contributor name and city/state as filed; payees = every itemized expenditure summed per payee.',
    ],
  });
})();
