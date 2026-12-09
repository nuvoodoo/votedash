'use strict';
// Oklahoma — Oklahoma State Election Board. Every election the Board lists for 2016 through 2026 on its Election Results
// pages (https://oklahoma.gov/elections/elections-results/election-results/{year}-election-results.html), each linking its
// results by date (results.okelections.gov/OKER/?elecDate=YYYYMMDD).
// 2016–2018: the Board's own static result files for every election date,
//   https://oklahoma.gov/content/dam/ok/en/elections/election-results/{year}-election-results/{date}-{state|cnty|prec}-csv.zip
//   (statewide totals per race/candidate, county totals, precinct totals). Contests come from the state file; checks:
//   Σ county rows and Σ precinct rows = the state file's total for each race and candidate, and each candidate's
//   absentee + early + election-day votes = the stated total.
// 2019–2026: published only through the OKER results application's Export tab (an API that needs a login); listed in
//   scratchpad/certified/need/OK.json for a browser collection, then read here from RAW/OK/oker/{date}_{kind}.csv.
const fs = require('fs');
const path = require('path');
const { RAW, get, text, csv, unzip, builder, write } = require('../lib');

const ST = 'OK';
const SITE = 'https://oklahoma.gov';
const DAM = `${SITE}/content/dam/ok/en/elections/election-results`;

// the Board's list of elections: date -> { el, page }
function elections() {
  const out = new Map();
  for (let y = 2016; y <= 2026; y++) {
    const idx = `${SITE}/elections/elections-results/election-results/${y}-election-results.html`;
    const h = text(get(ST, idx, `pages/${y}-election-results.html`));
    const subs = [...new Set([...h.matchAll(new RegExp(`href="(/elections/elections-results/election-results/${y}-election-results/[^"]+\\.html)"`, 'g'))].map(m => m[1]))];
    for (const s of subs) {
      const slug = s.split('/').pop().replace(/\.html$/, '');
      let p; try { p = text(get(ST, SITE + s, `pages/${y}-${slug}.html`)); } catch (e) { console.log('page not served:', SITE + s); continue; }
      const words = slug.replace(new RegExp(`^${y}-`), '').split('-').map(w => (w === 'ppp' ? 'PPP' : /^(and|of)$/.test(w) ? w : w[0].toUpperCase() + w.slice(1)));
      for (const d of new Set([...p.matchAll(/elecDate=(\d{8})/g)].map(m => m[1]))) out.set(d, { el: `${y} ${words.join(' ')}`, page: SITE + s });
    }
  }
  return out;
}

const PARTY = { DEM: 'DEMOCRATIC', REP: 'REPUBLICAN', LIB: 'LIBERTARIAN', IND: 'INDEPENDENT' };
// one race of the Board's files -> contest fields
function classify(r) {
  const desc = r.race_description.trim();
  const [head, ...rest] = desc.split(/\s{2,}/);
  const ent = (r.entity_description || '').trim();
  const sp = /UNEXPIRED TERM|SPECIAL/i.test(desc);
  const office = head.replace(/^FOR\s+/, '').replace(/\s*\(UNEXPIRED TERM\)\s*/, ' ').trim();
  let m;
  if (/^PRESIDENT/.test(office)) return { o: 'f', office: 'PRESIDENT', d: null, sp };
  if (/^UNITED STATES SENATOR/.test(office)) return { o: 'f', office: 'U.S. SENATE', d: null, sp };
  if ((m = /^UNITED STATES REPRESENTATIVE DISTRICT 0*(\d+)/.exec(office))) return { o: 'f', office: 'U.S. HOUSE', d: m[1], sp };
  if ((m = /^STATE SENATOR DISTRICT 0*(\d+)/.exec(office))) return { o: 'u', office: 'STATE SENATE', d: m[1], sp };
  if ((m = /^STATE REPRESENTATIVE DISTRICT 0*(\d+)/.exec(office))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  if (/^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|STATE TREASURER|STATE AUDITOR AND INSPECTOR|SUPERINTENDENT OF PUBLIC INSTRUCTION|COMMISSIONER OF LABOR|INSURANCE COMMISSIONER|CORPORATION COMMISSIONER)\b/.test(office)) return { o: 'x', office, d: null, sp };
  if (/^STATE QUESTION/.test(desc)) return { o: 'b', office: 'STATE QUESTION', d: desc, sp: false };
  // retention ballots: "SUPREME COURT DISTRICT 5 - JAMES R. WINCHESTER"
  if (/^(SUPREME COURT|COURT OF CRIMINAL APPEALS|COURT OF CIVIL APPEALS)/.test(desc)) return { o: 'c', office: desc.replace(/\s+-\s+[^-]+$/, ''), d: null, sp: false };
  if ((m = /^(DISTRICT JUDGE|ASSOCIATE DISTRICT JUDGE|DISTRICT ATTORNEY)\b\s*(.*)$/.exec(office))) return { o: /ATTORNEY/.test(m[1]) ? 'k' : 'c', office: m[1], d: m[2] || null, jur: /COUNTY$/.test(m[2]) ? m[2] : undefined, sp };
  const jur = r.race_county ? r.race_county.trim() + ' COUNTY' : (ent && ent !== 'FEDERAL, STATE AND COUNTY' ? ent : (rest.join(' ').trim() || null));
  if (/PROPOS|QUESTION|ORDINANCE|CONSOLIDATION|CHARTER|PROPOSTION/i.test(head) && !/^FOR /.test(head)) return { o: 'b', office: head, d: desc, jur, sp: false };
  if ((m = /^(.*?)\s*(DISTRICT NO\. ?\d+|DISTRICT \d+)$/.exec(office))) return { o: 'k', office: m[1], d: m[2], jur, sp };
  return { o: 'k', office, d: null, jur, sp };
}

const rowsOf = f => { const rows = csv(text(f)); const h = rows[0].map(s => s.trim()); return rows.slice(1).filter(r => r.length >= h.length - 1 && r.some(Boolean)).map(r => Object.fromEntries(h.map((k, i) => [k, (r[i] || '').trim()]))); };
const raceKey = r => [r.race_number, r.race_description, r.race_party].join('|');

const b = builder(ST), checks = [], notes = [], sources = {};
const ELS = elections();
for (const [date, E] of [...ELS].sort()) {
  const y = Number(date.slice(0, 4)), el = E.el;
  (sources[y] ||= []).push({ label: `Oklahoma State Election Board — ${el} (results page)`, url: E.page });
  const files = {};
  if (y <= 2018) {
    for (const k of ['state', 'cnty', 'prec']) {
      const url = `${DAM}/${y}-election-results/${date}-${k}-csv.zip`;
      files[k] = { f: unzip(get(ST, url)).find(x => /\.csv$/i.test(x)), url };
      sources[y].push({ label: `Oklahoma State Election Board — ${el}, ${{ state: 'statewide', cnty: 'county', prec: 'precinct' }[k]} results (CSV)`, url });
    }
  } else {
    // collected from the OKER Export tab into RAW/OK/oker/ (see need/OK.json)
    for (const k of ['state', 'cnty', 'prec']) { const f = path.join(RAW, ST, 'oker', `${date}_${k}.csv`); if (fs.existsSync(f)) files[k] = { f, url: `https://results.okelections.gov/OKER/?elecDate=${date}` }; }
    if (!files.state) continue;
    sources[y].push({ label: `Oklahoma State Election Board — ${el}, results export`, url: `https://results.okelections.gov/OKER/?elecDate=${date}` });
  }
  const st = rowsOf(files.state.f);
  const status = y === 2026 && !fs.existsSync(path.join(RAW, ST, 'oker', `${date}_certified`)) && date >= '20261103' ? 'unofficial' : 'official';
  const sum = k => { const m = new Map(); if (!files[k]) return null; for (const r of rowsOf(files[k].f)) { const key = raceKey(r) + '|' + r.cand_name; m.set(key, (m.get(key) || 0) + Number(r.cand_tot_votes)); } return m; };
  const cn = sum('cnty'), pr = sum('prec');
  const races = new Map();
  for (const r of st) (races.get(raceKey(r)) || races.set(raceKey(r), []).get(raceKey(r))).push(r);
  for (const [k, rs] of races) {
    const r0 = rs[0], C = classify(r0);
    const party = PARTY[r0.race_party] || (r0.race_party ? r0.race_party : null);
    let primary = party, runoff = false;
    if (party && /runoff/i.test(el)) runoff = true;
    if (!party && C.o === 'c' && /primary/i.test(el) && !/^(SUPREME|COURT OF)/.test(r0.race_description)) primary = 'nonpartisan';
    if (!party && C.o === 'k' && /SCHOOL|TECH/i.test(r0.entity_description) && /^FOR /.test(r0.race_description)) {
      if (/February/.test(el) && /primary/i.test(el)) primary = 'nonpartisan';
      if (/April/.test(el) && /runoff/i.test(el)) runoff = true;
    }
    const src = { url: files.state.url, label: `Oklahoma State Election Board — ${el}, statewide results file` };
    for (const c of rs) {
      b.add({ y, el, status, o: C.o, office: C.office, d: C.d, jur: C.jur, sp: C.sp, runoff, primary, name: c.cand_name, party: c.cand_party, votes: c.cand_tot_votes, src });
      const parts = ['cand_absmail_votes', 'cand_early_votes', 'cand_elecday_votes'].reduce((a, x) => a + Number(c[x] || 0), 0);
      if (parts !== Number(c.cand_tot_votes)) checks.push({ what: `${y} ${el}: ${r0.race_description}${party ? ' (' + party + ')' : ''}: ${c.cand_name}: absentee + early + election-day votes = total (statewide file)`, ours: parts, official: Number(c.cand_tot_votes) });
    }
    const off = rs.reduce((a, c) => a + Number(c.cand_tot_votes), 0);
    for (const [m, lab] of [[cn, 'county'], [pr, 'precinct']]) {
      if (!m) continue;
      const ours = rs.reduce((a, c) => a + (m.get(k + '|' + c.cand_name) || 0), 0);
      checks.push({ what: `${y} ${el}: ${r0.race_description}${party ? ' (' + party + ')' : ''}: Σ ${lab} results = statewide file total`, ours, official: off });
      if (ours === off) for (const c of rs) { const v = m.get(k + '|' + c.cand_name) || 0; if (v !== Number(c.cand_tot_votes)) checks.push({ what: `${y} ${el}: ${r0.race_description}: ${c.cand_name}: Σ ${lab} results = statewide file`, ours: v, official: Number(c.cand_tot_votes) }); }
    }
  }
}

write(ST, { authority: 'Oklahoma State Election Board', sources, contests: b.contests(), checks, notes });
