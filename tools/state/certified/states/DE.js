'use strict';
// Delaware Department of Elections: official general-election results.
// 2016, 2018: "Official Election Results; Statewide Results By Election District" (stwres.txt, semicolon report, one row
//   per election district per office). Checks: each candidate's summed total against the report's own "Cand Tot" row and
//   against the official office summary (election.txt) of the same election.
// 2020-2024: official report page GE{y}.html, "By Election District" tables. Checks: each candidate's summed total against
//   the official results CSV GE{y}.csv (per-candidate totals per office).
// 2026 left out: the department's results page is still headed "Unofficial Results" (no official report page yet).
const { get, text, csv, num, builder, write } = require('../lib');
const st = 'DE';
const b = builder(st), checks = [], sources = {};
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|INSURANCE COMMISSIONER|ATTORNEY GENERAL|STATE TREASURER|AUDITOR OF ACCOUNTS)$/;
const clean = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
function classify(office) {
  const n = clean(office).toUpperCase();
  if (EXEC.test(n)) return { o: 'x', office: n, d: null };
  let m = n.match(/^STATE SENATOR DISTRICT (\d+)$/); if (m) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  m = n.match(/^STATE REPRESENTATIVE DISTRICT (\d+)$/); if (m) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  return null;
}
const key = c => `${c.o}|${c.office}|${c.d}`;
// Contests whose canvass figures were superseded by a recount published only as a scanned court order (no text layer):
// left out rather than shown with the pre-recount numbers. 2022 State Representative District 21: Board of Canvass order
// GE2022_RD21_Recount_Official_Order.pdf (hand recount, certificate issued 11/14/2022).
const SUPERSEDED = new Set(['2022|l|STATE REPRESENTATIVE|21']);
const classifyY = (y, office) => { const c = classify(office); return c && !SUPERSEDED.has(y + '|' + key(c)) ? c : null; };

// ---------- 2016, 2018: stwres.txt + election.txt ----------
for (const y of [2016, 2018]) {
  const base = `https://elections.delaware.gov/elections/resultsarchive/elect${String(y).slice(2)}/elect${String(y).slice(2)}_general/data/`;
  const src = { url: base + 'stwres.txt', label: `Delaware Department of Elections, ${y} General Election Official Results, Statewide Results By Election District` };
  sources[y] = [{ label: src.label, url: src.url }, { label: `Delaware Department of Elections, ${y} General Election Official Results (office summary)`, url: base + 'election.txt' }];
  const lines = text(get(st, src.url, `${y}_stwres.txt`)).split(/\r?\n/);
  // office summary: office -> [{ name, party, total }] in printed order
  const summary = {}; let cur = null, party = '';
  for (const l of text(get(st, base + 'election.txt', `${y}_election.txt`)).split(/\r?\n/)) {
    const f = l.split(';').map(s => s.trim());
    if (/Districts Reported/.test(f[1] || '')) { cur = summary[f[0]] = []; continue; }
    if (!cur) continue;
    if (f.length >= 5 && f[1] === '' && /PARTY|^[A-Z ]+$/.test(f[0]) && !f[2]) { party = f[0]; continue; }
    if (f.length >= 5 && /^\d+$/.test(f[3])) cur.push({ name: f[0], party, total: +f[3] });
  }
  const ours = {}; // key -> { c, office, cand: [{ hdr, party, v }], candTot: [..] }
  let office = null, cands = null, e = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], f = l.split(';').map(s => s.trim());
    if (/^District;Total;/.test(l)) {
      office = lines[i - 1].replace(/;\s*$/, '').trim();
      const parties = lines[i + 1].split(';').map(s => s.trim());
      cands = []; for (let k = 2; k < f.length; k += 3) if (f[k]) cands.push({ hdr: f[k], party: parties[k] || '', col: k + 2 });
      const c = classifyY(y, office); e = null;
      if (c) { e = ours[key(c)] ||= { c, office, cand: cands.map(x => ({ ...x, v: 0 })), candTot: null }; if (e.cand.map(x => x.hdr).join('|') !== cands.map(x => x.hdr).join('|')) throw new Error(`${y} ${office}: candidate header changed mid-office`); }
      i += 2; continue;
    }
    if (!e) continue;
    if (/^\d\d-\d\d$/.test(f[0])) e.cand.forEach(x => { x.v += num(f[x.col] || 0); });
    else if (f[0] === 'Cand Tot') e.candTot = e.cand.map(x => num(f[x.col]));
  }
  for (const e of Object.values(ours)) {
    // full names from the office summary, matched by printed order and checked against the surname in the column header
    const s = summary[e.office.toUpperCase()] || summary[e.office];
    if (!s || s.length !== e.cand.length) throw new Error(`${y} ${e.office}: office summary has ${s ? s.length : 0} candidates, report ${e.cand.length}`);
    e.cand.forEach((x, i) => {
      const az = t => t.toUpperCase().replace(/[^A-Z]/g, ''), sur = az(x.hdr.split(' ')[0]);
      if (!az(s[i].name).includes(sur)) throw new Error(`${y} ${e.office}: ${x.hdr} vs ${s[i].name}`);
      b.add({ y, o: e.c.o, office: e.c.office, d: e.c.d, name: s[i].name, party: x.party, votes: x.v, src });
      checks.push({ what: `${y} ${e.office} ${s[i].name} vs Cand Tot`, ours: x.v, official: e.candTot ? e.candTot[i] : null });
      checks.push({ what: `${y} ${e.office} ${s[i].name} vs office summary`, ours: x.v, official: s[i].total });
    });
  }
}

// ---------- 2020-2024: GE{y}.html by election district + GE{y}.csv ----------
for (const y of [2020, 2022, 2024]) {
  const url = `https://elections.delaware.gov/reports/GE${y}.html`, curl = `https://elections.delaware.gov/reports/GE${y}.csv`;
  const src = { url, label: `Delaware Department of Elections, ${y} General Election Report (official results, by election district)` };
  sources[y] = [{ label: src.label, url }, { label: `Delaware Department of Elections, ${y} General Election official results (CSV)`, url: curl }];
  const h = text(get(st, url));
  const a = h.indexOf('id="byelectiondist"'), z = h.indexOf('id="bycounty"', a);
  const part = h.slice(a, z > a ? z : undefined);
  const ours = {};
  let c = null;
  // each election-district table: columns named by its own <th> row
  for (const m of part.matchAll(/<h3 class="contest-title[^"]*">([^<]*)<\/h3>|<table[^>]*>([\s\S]*?)<\/table>/g)) {
    if (m[1] != null) { c = classifyY(y, m[1]); continue; }
    if (!c) continue;
    const th = [...m[2].matchAll(/<th>([^<]*)<\/th>/g)].map(x => clean(x[1]));
    const iN = th.indexOf('Candidate'), iP = th.indexOf('Party'), iT = th.indexOf('Total Votes');
    if (iN < 0 || iP < 0 || iT < 0) throw new Error(`${y}: table header ${th.join('|')}`);
    for (const r of m[2].matchAll(/<tr>\s*(<td[\s\S]*?)<\/tr>/g)) {
      const td = [...r[1].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(x => x[1]);
      const name = clean(td[iN]), party = clean(td[iP]), v = num(td[iT]);
      b.add({ y, o: c.o, office: c.office, d: c.d, name, party, votes: v, src });
      const e = ours[key(c)] ||= { c, cand: new Map() }; e.cand.set(name, (e.cand.get(name) || 0) + v);
    }
  }
  // official CSV totals
  const rows = csv(text(get(st, curl))); const hd = rows[0];
  const I = k => hd.indexOf(k), off = {};
  for (const r of rows.slice(1)) {
    if (r.length < hd.length) continue;
    const cc = classifyY(y, r[I('office')]); if (!cc) continue;
    const e = off[key(cc)] ||= { c: cc, cand: new Map() }; e.cand.set(clean(r[I('candidatename')]), num(r[I('totalvotessum')]));
  }
  for (const k of new Set([...Object.keys(ours), ...Object.keys(off)])) {
    const o = ours[k], f = off[k];
    if (!o || !f) { checks.push({ what: `${y} ${k} in both report and CSV`, ours: o ? 1 : 0, official: f ? 1 : 0 }); continue; }
    for (const n of new Set([...o.cand.keys(), ...f.cand.keys()])) checks.push({ what: `${y} ${k} ${n}`, ours: o.cand.has(n) ? o.cand.get(n) : null, official: f.cand.has(n) ? f.cand.get(n) : null });
  }
}

write(st, { authority: 'Delaware Department of Elections', sources, contests: b.contests(), checks });
