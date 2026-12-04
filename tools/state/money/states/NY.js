'use strict';
// New York — NYS Board of Elections (NYSBOE) campaign finance, as published by NYSBOE on data.ny.gov (Socrata, no login):
//  * Campaign Finance Filer Data: Beginning 1974 (7x2g-h32p): every filer with the State Board — committees (filer_id,
//    name, committee type) and candidates (filer_id, name, office, district).
//  * Campaign Finance Disclosure Reports Data: Beginning 1999 (e9ss-239a): every itemized transaction of every disclosure
//    report (schedules A–U), with the election year and report it was filed on; one version per report (the latest).
// Filers here: every State-Board candidate committee (Authorized Single Candidate Committee, Public Campaign Finance
// Committee) and every State-Board candidate for a state office who filed transactions as a candidate, with filings for
// election years 2016 on. One record per filer per NYSBOE election year.
// The open data carries no report summary pages (opening balance, total receipts incl. unitemized, total expenditures,
// closing balance) and no committee-to-candidate link; both are on publicreporting.elections.ny.gov, which is behind a
// Cloudflare challenge (see scratchpad blocked/NY.json). So raised/spent/cash are null and there are no agency-stated totals
// to check against; the itemized sums are published as itemized_* fields. Committees carry no office/district/candidate
// in the open data; they are linked only when one officeholder's full name appears in the committee name. Candidate
// filers are linked to the roster only on office + district + surname + first name.
const fs = require('fs'), path = require('path'), readline = require('readline');
const { get, csv, write } = require('../lib');
const ST = 'NY', API = 'https://data.ny.gov/resource/';
const ROSTER = 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/NY.json';
const FIRST_YEAR = 2016;

const STATE_OFFICES = new Set(['Member of Assembly', 'State Senator', 'Governor', 'Lt. Governor', 'Attorney General', 'State Comptroller', 'Supreme Court Justice', 'State Undeclared']);
const COMMITTEE_TYPES = new Set(['Authorized Single Candidate Committee', 'Public Campaign Finance Committee']);
const RECEIPT = { A: 'Monetary contributions from individuals & partnerships', B: 'Monetary contributions from corporations', C: 'Monetary contributions from all other', D: 'In-kind contributions', E: 'Other receipts', G: 'Transfers in', I: 'Loans received', L: 'Expenditure refunds', S: 'Public fund receipts' };
const CONTRIB = new Set(['A', 'B', 'C', 'D']);
const COLS = ['filer_id', 'election_year', 'filing_desc', 'filing_sched_abbrev', 'sched_date', 'cntrbr_type_desc', 'flng_ent_name', 'flng_ent_first_name', 'flng_ent_middle_name', 'flng_ent_last_name', 'flng_ent_city', 'flng_ent_state', 'purpose_code_desc', 'trans_explntn', 'org_amt', 'employer', 'emp_occupation'];

const q = (ds, params, fmt = 'json') => API + ds + '.' + fmt + '?' + Object.entries(params).map(([k, v]) => '$' + k + '=' + encodeURIComponent(v)).join('&');
const cents = v => Math.round(Number(v || 0) * 100);
const dollars = c => Math.round(c) / 100;
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const add = (m, k, c, init) => { const e = m.get(k) || { ...init, amt: 0, n: 0 }; e.amt += c; e.n++; m.set(k, e); return e; };

(async () => {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filersAll = JSON.parse(fs.readFileSync(get(ST, q('7x2g-h32p', { where: "filer_type_desc='State'", limit: 1000000 }), 'filers_state.json'), 'utf8'));
  const active = JSON.parse(fs.readFileSync(get(ST, q('e9ss-239a', { select: 'filer_id,election_year,count(*) as n', group: 'filer_id,election_year', where: `election_year>='${FIRST_YEAR}'`, limit: 1000000 }), `active_${FIRST_YEAR}.json`), 'utf8'));
  const byId = new Map(filersAll.map(f => [f.filer_id, f]));
  const want = f => f && (f.compliance_type_desc === 'COMMITTEE' ? COMMITTEE_TYPES.has(f.committee_type_desc) : STATE_OFFICES.has(f.office_desc));
  const ids = [...new Set(active.filter(a => want(byId.get(a.filer_id))).map(a => a.filer_id))].sort((a, b) => a - b);
  console.log('state candidate filers with filings since', FIRST_YEAR, ':', ids.length);

  // transactions, in chunks of filer ids
  const recs = new Map(); // filer_id|year
  const CH = 150;
  for (let i = 0; i < ids.length; i += CH) {
    const chunk = ids.slice(i, i + CH);
    const f = get(ST, q('e9ss-239a', { select: COLS.join(','), where: `election_year>='${FIRST_YEAR}' AND filer_id in(${chunk.map(x => `'${x}'`).join(',')})`, limit: 50000000 }, 'csv'), `tx/${FIRST_YEAR}_${String(i / CH).padStart(3, '0')}.csv`);
    const rl = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity });
    let h, buf = '', parts = 0, n = 0;
    for await (const line of rl) {
      buf = buf ? buf + '\n' + line : line; parts++;
      const r = csv(buf)[0];
      if (!h) { h = r; buf = ''; parts = 0; continue; }
      if (r.length < h.length && parts < 8) continue;
      buf = ''; parts = 0;
      if (r.length !== h.length) { console.log('bad row in', f); continue; }
      const o = Object.fromEntries(h.map((k, j) => [k, r[j]])); n++;
      const k = o.filer_id + '|' + o.election_year;
      let R = recs.get(k);
      if (!R) recs.set(k, R = { id: o.filer_id, y: o.election_year, reports: new Set(), sched: {}, from: null, to: null, contributors: new Map(), payees: new Map() });
      const sc = o.filing_sched_abbrev, c = cents(o.org_amt);
      R.reports.add(o.filing_desc);
      R.sched[sc] = R.sched[sc] || { c: 0, n: 0 }; R.sched[sc].c += c; R.sched[sc].n++;
      const d = (o.sched_date || '').slice(0, 10);
      if (d) { if (!R.from || d < R.from) R.from = d; if (!R.to || d > R.to) R.to = d; }
      const person = [o.flng_ent_first_name, o.flng_ent_middle_name, o.flng_ent_last_name].map(clean).filter(Boolean).join(' ');
      const nm = clean(o.flng_ent_name) || person || '(no name filed)';
      if (CONTRIB.has(sc)) {
        add(R.contributors, nm.toUpperCase(), c, { nm, place: [clean(o.flng_ent_city), clean(o.flng_ent_state)].filter(Boolean).join(', '), job: [clean(o.employer), clean(o.emp_occupation)].filter(Boolean).join(' / ') });
      } else if (sc === 'F') {
        const e = add(R.payees, nm.toUpperCase(), c, { nm, purpose: new Set() });
        e.purpose.add(clean(o.purpose_code_desc) + (clean(o.trans_explntn) && /other/i.test(o.purpose_code_desc || '') ? ': ' + clean(o.trans_explntn) : ''));
      }
    }
    console.log('chunk', i / CH, 'rows', n);
  }

  // roster links: candidate filers only (office + district + surname + first name)
  const norm = s => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const OFF = { 'Member of Assembly': 'lower', 'State Senator': 'upper', Governor: 'Governor', 'Lt. Governor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'State Comptroller': 'Comptroller' };
  // committees: the open data has no candidate link, so a committee is linked only when an officeholder's full roster name
  // (first name, optional middle name/initial, rest of name) appears in the committee name and exactly one roster person matches.
  const rx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rosterRx = roster.map(p => { const t = norm(p.name).split(' '); return { id: p.id, re: new RegExp(`(^| )${rx(t[0])}( [a-z]+)? ${rx(t.slice(1).join(' '))}( |$)`) }; });
  const linkCommittee = f => { const n = norm(f.filer_name), hits = rosterRx.filter(p => p.re.test(n)); return hits.length === 1 ? hits[0].id : null; };
  const link = f => {
    if (f.compliance_type_desc === 'COMMITTEE') return linkCommittee(f);
    if (f.compliance_type_desc !== 'CANDIDATE') return null;
    const o = OFF[f.office_desc]; if (!o) return null;
    const fn = norm(f.filer_name).split(' ');
    const hits = roster.filter(p => p.office === o && String(p.district || '') === String(f.district || '') && (() => { const pn = norm(p.name).split(' '); return pn[pn.length - 1] === fn[fn.length - 1] && pn[0] === fn[0]; })());
    return hits.length === 1 ? hits[0].id : null;
  };

  const out = [];
  for (const R of [...recs.values()].sort((a, b) => a.id - b.id || a.y - b.y)) {
    const f = byId.get(R.id), isCand = f.compliance_type_desc === 'CANDIDATE';
    const S = k => R.sched[k] ? dollars(R.sched[k].c) : 0;
    const contributors = [...R.contributors.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, e.place, e.job]);
    out.push({
      name: clean(f.filer_name), office: isCand ? f.office_desc : null, district: isCand ? (f.district || null) : null, party: null,
      committee: isCand ? null : clean(f.filer_name), committee_type: isCand ? 'Candidate (files as candidate)' : f.committee_type_desc,
      filer_id: R.id, status: f.filer_status, id: link(f),
      cycle: `${R.y} election year`, from: R.from, to: R.to,
      raised: null, spent: null, cash: null,
      itemized_contributions: dollars(['A', 'B', 'C'].reduce((s, k) => s + (R.sched[k] ? R.sched[k].c : 0), 0)),
      itemized_in_kind: S('D'),
      itemized_receipts: Object.fromEntries(Object.keys(RECEIPT).filter(k => R.sched[k]).map(k => [RECEIPT[k], S(k)])),
      itemized_spent: S('F'),
      top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]),
      contributors,
      payees: [...R.payees.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]),
      reports: [...R.reports],
      src: 'https://publicreporting.elections.ny.gov/',
    });
  }
  const years = [...new Set(out.map(f => f.cycle))].sort();
  console.log('filer records', out.length, 'linked', out.filter(f => f.id).length, 'contributor rows', out.reduce((a, f) => a + f.contributors.length, 0), 'payee rows', out.reduce((a, f) => a + f.payees.length, 0));
  write(ST, {
    authority: 'New York State Board of Elections',
    cycle: years.join(', '),
    sources: [
      { label: 'NYSBOE Campaign Finance Disclosure Reports Data: Beginning 1999 (data.ny.gov)', url: 'https://data.ny.gov/d/e9ss-239a' },
      { label: 'NYSBOE Campaign Finance Filer Data: Beginning 1974 (data.ny.gov)', url: 'https://data.ny.gov/d/7x2g-h32p' },
      { label: 'NYSBOE Public Reporting (report summaries)', url: 'https://publicreporting.elections.ny.gov/' },
    ],
    filers: out,
    checks: [],
    notes: [
      'Filers: every State Board Authorized Single Candidate Committee and Public Campaign Finance Committee, and every State Board candidate for a state office filing as a candidate, with transactions for NYSBOE election years 2016 on; one record per filer per election year.',
      'Amounts are sums of itemized transactions (Schedules A–D, E, G, I, L, S for receipts; F for expenditures). Report summary pages (unitemized receipts, totals, cash on hand) are not in the open data, so raised, spent and cash are not stated.',
      'Committees are published under the committee name as filed; a committee is linked to an officeholder when the officeholder\'s full name appears in the committee name.',
      'contributors = Schedules A–D (monetary and in-kind) summed per contributor name as filed; Schedule O (LLC/partnership attribution) rows are not counted as contributions.',
      'from/to = earliest and latest transaction date filed for that election year.',
    ],
  });
})();
