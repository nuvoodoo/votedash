'use strict';
// New York â€” NYS Board of Elections (NYSBOE) campaign finance, as published by NYSBOE on data.ny.gov (Socrata, no login):
//  * Campaign Finance Filer Data: Beginning 1974 (7x2g-h32p): every filer registered with the Board â€” State and County filer
//    types, candidates and committees of every kind (candidate committees, PACs, independent expenditure, ballot issue, party,
//    constituted and housekeeping committees).
//  * Campaign Finance Disclosure Reports Data: Beginning 1999 (e9ss-239a): every itemized transaction of every disclosure
//    report (schedules A-U) with its election year; read here for election years 2016 through 2027 (all filers).
//  * Campaign Finance Disclosure Reports Contributions (4j2b-6a2j) and Expenditures (ajsb-8pni): NYSBOE's own published
//    extracts of the same reports; used for the stated-total checks below.
// One record per filer per NYSBOE election year, for every filer with transactions in that year: State candidates (state
// legislature, statewide, judicial, party offices), County-type (local) candidates marked local:true, and every committee.
// The open data carries no report summary pages (opening balance, unitemized receipts, closing balance) and no
// committee-to-candidate link; those are on publicreporting.elections.ny.gov, behind a Cloudflare challenge (blocked/NY.json),
// so raised/spent/cash are null and itemized sums are published as itemized_* fields.
// Checks (all in the agency's own published figures; a mismatch ships as a discrepancy on that filer-year):
//  1. per filer and election year, Schedules A-D + G in the disclosure data vs the same filer's total in the Contributions extract;
//  2. per filer and election year, Schedule F in the disclosure data vs the Expenditures extract;
//  3. per election year, rows read vs the row count the portal states for that year.
// Linking to the officeholder roster: candidate filers on office + district + surname + first name (a first-name variant is
// accepted only when one roster person fits); candidate committees only when exactly one officeholder's full name is in the
// committee name. Anything uncertain ships unlinked (id null).
const fs = require('fs'), path = require('path'), readline = require('readline'), zlib = require('zlib');
const { get, csv, write, RAW } = require('../lib');
const ST = 'NY', API = 'https://data.ny.gov/resource/';
const ROSTER = 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/NY.json';
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027];
const CAND_COMMITTEE = new Set(['Authorized Single Candidate Committee', 'Public Campaign Finance Committee']);
const RECEIPT = { A: 'Monetary contributions from individuals & partnerships', B: 'Monetary contributions from corporations', C: 'Monetary contributions from all other', D: 'In-kind contributions', E: 'Other receipts', G: 'Transfers in', I: 'Loans received', L: 'Expenditure refunds', S: 'Public fund receipts' };
const CONTRIB = new Set(['A', 'B', 'C', 'D', 'G']);

const q = (ds, params, fmt = 'json') => API + ds + '.' + fmt + '?' + Object.entries(params).map(([k, v]) => '$' + k + '=' + encodeURIComponent(v)).join('&');
const cents = v => Math.round(Number(v || 0) * 100);
const dollars = c => Math.round(c) / 100;
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const add = (m, k, c, init) => { const e = m.get(k) || { ...init, amt: 0, n: 0 }; e.amt += c; e.n++; m.set(k, e); return e; };
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));

async function eachRow(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  let h, buf = '', qs = 0;
  for await (const line of rl) {
    buf = buf ? buf + '\n' + line : line;
    for (let i = line.indexOf('"'); i >= 0; i = line.indexOf('"', i + 1)) qs++;
    if (qs % 2) continue;
    const r = qs || buf.includes('"') ? csv(buf)[0] : buf.split(',');
    buf = ''; qs = 0;
    if (!h) { h = r; continue; }
    if (r.length !== h.length) { console.log('bad row in', file); continue; }
    const o = {}; for (let j = 0; j < h.length; j++) o[h[j]] = r[j];
    fn(o);
  }
}

(async () => {
  const roster = readJson(ROSTER);
  const filersAll = readJson(get(ST, q('7x2g-h32p', { limit: 1000000 }), 'filers_all.json'));
  const byId = new Map(filersAll.map(f => [f.filer_id, f]));
  console.log('filers in the Filer Data:', filersAll.length);

  // ---- transactions, one election year file at a time
  const records = []; // finished per filer-year records
  const sumBy = {}; // `${year}|${filer}` -> { c: cents A-D+G, f: cents F }
  const missing = new Set(); const rowCounts = {};
  for (const y of YEARS) {
    const file = path.join(RAW, ST, 'txall', `tx_${y}.csv`);
    if (!fs.existsSync(file)) { console.log('no file for', y); continue; }
    const recs = new Map(); let n = 0;
    await eachRow(file, o => {
      n++;
      const id = o.filer_id; let R = recs.get(id);
      if (!R) recs.set(id, R = { id, y, reports: new Set(), sched: {}, from: null, to: null, contributors: new Map(), payees: new Map(), offices: new Set(), types: new Set() });
      const sc = o.filing_sched_abbrev, c = cents(o.org_amt);
      R.reports.add(o.filing_desc); if (o.election_type) R.types.add(o.election_type);
      if (o.office_desc) R.offices.add(clean(o.office_desc) + (o.district ? ' ' + clean(o.district) : ''));
      R.sched[sc] = R.sched[sc] || { c: 0, n: 0 }; R.sched[sc].c += c; R.sched[sc].n++;
      const d = (o.sched_date || '').slice(0, 10);
      if (d) { if (!R.from || d < R.from) R.from = d; if (!R.to || d > R.to) R.to = d; }
      const person = [o.flng_ent_first_name, o.flng_ent_middle_name, o.flng_ent_last_name].map(clean).filter(Boolean).join(' ');
      const nm = clean(o.flng_ent_name) || person || '(no name filed)';
      if (CONTRIB.has(sc)) {
        add(R.contributors, nm.toUpperCase(), c, { nm, place: [clean(o.flng_ent_city), clean(o.flng_ent_state)].filter(Boolean).join(', '), job: sc === 'G' ? 'Transfer in' : [clean(o.employer), clean(o.emp_occupation)].filter(Boolean).join(' / ') });
      } else if (sc === 'F') {
        const e = add(R.payees, nm.toUpperCase(), c, { nm, purpose: new Set() });
        e.purpose.add(clean(o.purpose_code_desc) + (clean(o.trans_explntn) && /other/i.test(o.purpose_code_desc || '') ? ': ' + clean(o.trans_explntn) : ''));
      }
    });
    rowCounts[y] = n;
    for (const R of recs.values()) {
      if (!byId.has(R.id)) missing.add(R.id);
      const S = k => R.sched[k] ? dollars(R.sched[k].c) : 0;
      const contribs = ['A', 'B', 'C', 'D', 'G'].reduce((s, k) => s + (R.sched[k] ? R.sched[k].c : 0), 0);
      sumBy[`${y}|${R.id}`] = { c: contribs, f: R.sched.F ? R.sched.F.c : 0 };
      const contributors = [...R.contributors.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, e.place, e.job]);
      records.push({
        id: R.id, y, reports: [...R.reports], from: R.from, to: R.to, offices: [...R.offices], types: [...R.types],
        itemized_contributions: dollars(['A', 'B', 'C'].reduce((s, k) => s + (R.sched[k] ? R.sched[k].c : 0), 0)),
        itemized_in_kind: S('D'),
        itemized_receipts: Object.fromEntries(Object.keys(RECEIPT).filter(k => R.sched[k]).map(k => [RECEIPT[k], S(k)])),
        itemized_spent: S('F'),
        top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]),
        contributors,
        payees: [...R.payees.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]),
      });
    }
    console.log(y, 'rows', n, 'filer records', recs.size);
  }

  // ---- stated-total checks against NYSBOE's own extracts, grouped on the portal per filer
  const checks = [];
  for (const y of YEARS) {
    if (!rowCounts[y]) continue;
    const stated = readJson(get(ST, q('e9ss-239a', { select: 'count(*) as n', where: `election_year='${y}'` }), `count_${y}.json`))[0].n;
    checks.push({ who: 'NYSBOE', what: `${y} disclosure transactions read vs rows the portal states for election year ${y}`, ours: rowCounts[y], official: Number(stated) });
    const cx = new Map(readJson(get(ST, q('4j2b-6a2j', { select: 'filer_id,sum(org_amt) as t', where: `election_year='${y}'`, group: 'filer_id', limit: 1000000 }), `contrib_${y}.json`)).map(r => [r.filer_id, cents(r.t)]));
    const ex = new Map(readJson(get(ST, q('ajsb-8pni', { select: 'filer_id,sum(org_amt) as t', where: `election_year='${y}'`, group: 'filer_id', limit: 1000000 }), `expend_${y}.json`)).map(r => [r.filer_id, cents(r.t)]));
    for (const r of records) {
      if (r.y !== y) continue;
      const s = sumBy[`${y}|${r.id}`];
      r.rec = `${r.id}|${y}`;
      checks.push({ rec: r.rec, who: r.id, what: `${y} contributions: Schedules A-D and G itemized sum vs NYSBOE Contributions extract (4j2b-6a2j) total`, ours: dollars(s.c), official: dollars(cx.get(r.id) || 0) });
      checks.push({ rec: r.rec, who: r.id, what: `${y} expenditures: Schedule F itemized sum vs NYSBOE Expenditures extract (ajsb-8pni) total`, ours: dollars(s.f), official: dollars(ex.get(r.id) || 0) });
    }
  }

  // ---- roster linking
  const norm = s => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const OFF = { 'Member of Assembly': 'lower', 'State Senator': 'upper', Governor: 'Governor', 'Lt. Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'State Comptroller': 'Comptroller' };
  const rx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rosterRx = roster.map(p => { const t = norm(p.name).split(' '); return { id: p.id, re: new RegExp(`(^| )${rx(t[0])}( [a-z]+)? ${rx(t.slice(1).join(' '))}( |$)`) }; });

  const rosterOf = f => roster.filter(p => p.office === OFF[f.office_desc] && String(p.district || '') === String(f.district || ''));
  const split = s => { const t = norm(s).split(' '); return { first: t[0], last: t[t.length - 1] }; };
  const NICK = { mike: 'michael', jim: 'james', joe: 'joseph', dan: 'daniel', dave: 'david', ed: 'edward', pat: 'patrick', tom: 'thomas', bill: 'william', tony: 'anthony', rob: 'robert', chris: 'christopher', steve: 'steven', ben: 'benjamin', nick: 'nicholas', matt: 'matthew', jeff: 'jeffrey', ken: 'kenneth', ron: 'ronald', sam: 'samuel', tim: 'timothy', andy: 'andrew', al: 'albert', maryjane: 'mary jane' };
  const full = a => NICK[a] || a;
  const variant = (a, b) => a === b || full(a) === full(b) || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) || a[0] === b[0] && (a.length === 1 || b.length === 1);
  // second rule for committees named by surname only ("Gallivan for Senate", "DiNapoli for New York"): the surname must be in
  // the name as a word, the name's chamber word (Senate / Assembly) or its absence (statewide office) must agree with the
  // officeholder's office, and the Filer Data must hold exactly one person (surname + first initial) who ever filed as a
  // State candidate for that kind of office, so the committee cannot belong to anyone else.
  const KIND = o => o === 'lower' || o === 'upper' ? o : 'statewide';
  const STATEWIDE = new Set(['Governor', "Lt. Governor", 'Attorney General', 'State Comptroller']);
  const people = new Map();
  for (const f of filersAll) { if (f.compliance_type_desc !== 'CANDIDATE' || f.filer_type_desc !== 'State') continue; const k = OFF[f.office_desc] ? KIND(OFF[f.office_desc]) : null; if (!k) continue; const t = split(f.filer_name); const key = k + '|' + t.last + '|' + t.first[0]; people.set(key, true); }
  const linkCommittee = f => {
    if (!CAND_COMMITTEE.has(f.committee_type_desc)) return null;
    const n = norm(f.filer_name), hits = rosterRx.filter(p => p.re.test(n));
    if (hits.length === 1) return hits[0].id;
    if (hits.length > 1 || f.filer_type_desc !== 'State') return null;
    const words = n.split(' '), hint = /senat/.test(n) ? 'upper' : /assembl/.test(n) ? 'lower' : 'statewide';
    const c = roster.filter(p => { const t = split(p.name); return words.includes(t.last) && KIND(p.office) === hint; });
    if (c.length !== 1) return null;
    const t = split(c[0].name), same = [...people.keys()].filter(k => k.startsWith(hint + '|' + t.last + '|'));
    return same.length === 1 && same[0] === hint + '|' + t.last + '|' + t.first[0] ? c[0].id : null;
  };
  const link = f => {
    if (f.compliance_type_desc === 'COMMITTEE') return linkCommittee(f);
    if (f.compliance_type_desc !== 'CANDIDATE' || f.filer_type_desc !== 'State' || !OFF[f.office_desc]) return null;
    const fn = split(f.filer_name), pool = rosterOf(f);
    let hits = pool.filter(p => { const pn = split(p.name); return pn.last === fn.last && pn.first === fn.first; });
    if (hits.length !== 1) hits = pool.filter(p => { const pn = split(p.name); return pn.last === fn.last && variant(pn.first, fn.first); });
    return hits.length === 1 ? hits[0].id : null;
  };

  const out = [];
  for (const R of records.sort((a, b) => Number(a.id) - Number(b.id) || a.y - b.y)) {
    const f = byId.get(R.id) || { filer_id: R.id, filer_name: '(filer not in the Filer Data)', compliance_type_desc: 'COMMITTEE' };
    const isCand = f.compliance_type_desc === 'CANDIDATE', local = f.filer_type_desc === 'County';
    out.push({
      name: clean(f.filer_name), office: isCand ? f.office_desc || null : null, district: isCand ? (f.district || null) : null, party: null,
      committee: isCand ? null : clean(f.filer_name), committee_type: isCand ? 'Candidate (files as candidate)' : f.committee_type_desc || null,
      type: isCand ? 'Candidate' : f.committee_type_desc || null, local: local || null,
      county: clean(f.county_desc) || null, municipality: clean(f.municipality_desc_subdivision) || null,
      filer_type: f.filer_type_desc || null, filer_id: R.id, status: f.filer_status || null, id: link(f),
      cycle: `${R.y} election year`, from: R.from, to: R.to,
      raised: null, spent: null, cash: null,
      itemized_contributions: R.itemized_contributions, itemized_in_kind: R.itemized_in_kind, itemized_receipts: R.itemized_receipts, itemized_spent: R.itemized_spent,
      supports: R.offices.length ? R.offices : undefined,
      top: R.top, contributors: R.contributors, payees: R.payees, reports: R.reports, rec: R.rec,
      src: 'https://publicreporting.elections.ny.gov/',
    });
  }

  // roster verification
  const linked = out.filter(f => f.id);
  const unlinkedCand = out.filter(f => !f.id && f.filer_type === 'State' && OFF[f.office]).length;
  const rosterNoFiler = roster.filter(p => !linked.some(f => f.id === p.id));
  console.log('roster', roster.length, 'with a filer', roster.length - rosterNoFiler.length, 'without:', rosterNoFiler.map(p => `${p.name} (${p.office} ${p.district || ''})`).join('; '));
  console.log('state-office candidate records not linked:', unlinkedCand, '; filer ids with transactions but absent from Filer Data:', missing.size);

  // discrepancies on the filer records (all of them, including those in shards)
  const bad = checks.filter(c => c.ours !== c.official);
  const issues = new Map();
  for (const c of bad) if (c.rec) { if (!issues.has(c.rec)) issues.set(c.rec, []); issues.get(c.rec).push({ what: c.what, ours: c.ours, official: c.official }); }
  for (const f of out) { if (issues.has(f.rec)) f.issues = issues.get(f.rec); delete f.rec; }
  for (const c of checks) delete c.rec;

  const years = [...new Set(out.map(f => f.cycle))].sort();
  console.log('filer records', out.length, 'linked', linked.length, 'local', out.filter(f => f.local).length, 'contributor rows', out.reduce((a, f) => a + f.contributors.length, 0), 'payee rows', out.reduce((a, f) => a + f.payees.length, 0), 'failed checks', bad.length, 'of', checks.length);

  // shards: a state with more filers than one JSON string holds ships in NY.1.json.gz, NY.2.json.gz, ...
  const DATA = path.join(__dirname, '../data');
  fs.mkdirSync(DATA, { recursive: true });
  for (const f of fs.readdirSync(DATA)) if (/^NY\.\d+\.json\.gz$/.test(f)) fs.rmSync(path.join(DATA, f));
  const chunks = [[]]; let size = 0;
  for (const f of out) { const s = JSON.stringify(f).length; if (size + s > 120e6) { chunks.push([]); size = 0; } chunks[chunks.length - 1].push(f); size += s; }
  for (let i = 1; i < chunks.length; i++) fs.writeFileSync(path.join(DATA, `NY.${i}.json.gz`), zlib.gzipSync(JSON.stringify({ filers: chunks[i] }), { level: 6 }));
  write(ST, {
    authority: 'New York State Board of Elections',
    cycle: years.join(', '),
    sources: [
      { label: 'NYSBOE Campaign Finance Disclosure Reports Data: Beginning 1999 (data.ny.gov)', url: 'https://data.ny.gov/d/e9ss-239a' },
      { label: 'NYSBOE Campaign Finance Filer Data: Beginning 1974 (data.ny.gov)', url: 'https://data.ny.gov/d/7x2g-h32p' },
      { label: 'NYSBOE Campaign Finance Disclosure Reports Contributions: Beginning 1999 (data.ny.gov)', url: 'https://data.ny.gov/d/4j2b-6a2j' },
      { label: 'NYSBOE Campaign Finance Disclosure Reports Expenditures: Beginning 1999 (data.ny.gov)', url: 'https://data.ny.gov/d/ajsb-8pni' },
      { label: 'NYSBOE Public Reporting (report summaries)', url: 'https://publicreporting.elections.ny.gov/' },
    ],
    filers: chunks[0],
    checks,
    notes: [
      'Filers: every filer with transactions in NYSBOE election years 2016 on: State and County (local) candidates, and every committee type (candidate committees, political action, independent expenditure, ballot issue, party and constituted committees and their housekeeping accounts); one record per filer per election year.',
      'Amounts are sums of itemized transactions (Schedules A-D, E, G, I, L, S for receipts; F for expenditures). Report summary pages (unitemized receipts, totals, cash on hand) are not in the open data, so raised, spent and cash are not stated.',
      'contributors = Schedules A-D (monetary and in-kind) and G (transfers in) summed per contributor name as filed; Schedule O (LLC/partnership attribution) rows are not counted as contributions. payees = Schedule F summed per payee.',
      'Committees are published under the committee name as filed; a candidate committee is linked to an officeholder when exactly one officeholder\'s full name appears in the committee name.',
      'from/to = earliest and latest transaction date filed for that election year.',
    ],
  });
})();


