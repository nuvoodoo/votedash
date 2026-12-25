'use strict';
// Oklahoma — Oklahoma State Election Board. Every election the Board lists for 2016 through 2026 on its Election Results
// pages (https://oklahoma.gov/elections/elections-results/election-results/{year}-election-results.html), each linking its
// results by date (results.okelections.gov/OKER/?elecDate=YYYYMMDD).
// 2016–2018: the Board's own static result files for every election date,
//   https://oklahoma.gov/content/dam/ok/en/elections/election-results/{year}-election-results/{date}-{state|cnty|prec}-csv.zip
//   (statewide totals per race/candidate, county totals, precinct totals). Contests come from the state file; checks:
//   Σ county rows and Σ precinct rows = the state file's total for each race and candidate, and each candidate's
//   absentee + early + election-day votes = the stated total.
// 2019–2026: the CSV files of the Export button on the Board's results application
//   (results.okelections.gov/OKER/?elecDate=YYYYMMDD: race, county and precinct level), saved from a browser (the site
//   refuses scripts) as RAW/OK/oker/{date}_{state|cnty|prec}.csv; same columns and same checks. A {date}_unofficial file
//   in that folder marks a date the application heads "Unofficial Results".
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
  // the Board's page for this one answers with a server error; the results application has the date
  if (!out.has('20210810')) out.set('20210810', { el: '2021 August Special Elections', page: 'https://results.okelections.gov/OKER/?elecDate=20210810' });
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
  if (/^(ELECTORS FOR )?PRESIDENT\b/.test(office)) return { o: 'f', office: 'PRESIDENT', d: null, sp };
  if (/^UNITED STATES SENATOR/.test(office)) return { o: 'f', office: 'U.S. SENATE', d: null, sp };
  if ((m = /^UNITED STATES REPRESENTATIVE DISTRICT 0*(\d+)/.exec(office))) return { o: 'f', office: 'U.S. HOUSE', d: m[1], sp };
  if ((m = /^STATE SENATOR DISTRICT 0*(\d+)/.exec(office))) return { o: 'u', office: 'STATE SENATE', d: m[1], sp };
  if ((m = /^STATE REPRESENTATIVE DISTRICT 0*(\d+)/.exec(office))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  if (/^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|STATE TREASURER|STATE AUDITOR AND INSPECTOR|SUPERINTENDENT OF PUBLIC INSTRUCTION|COMMISSIONER OF LABOR|INSURANCE COMMISSIONER|CORPORATION COMMISSIONER)\b/.test(office)) return { o: 'x', office, d: null, sp };
  if (/^STATE QUESTION/.test(desc)) return { o: 'b', office: 'STATE QUESTION', d: desc, sp: false };
  // retention ballots: "SUPREME COURT DISTRICT 5 - JAMES R. WINCHESTER" (the judge's name is the contest)
  if (/^(SUPREME COURT|COURT OF CRIMINAL APPEALS|COURT OF CIVIL APPEALS)/.test(desc)) return { o: 'c', office: desc.replace(/\s+/g, ' '), d: null, sp: false };
  if ((m = /^(DISTRICT JUDGE|ASSOCIATE DISTRICT JUDGE|DISTRICT ATTORNEY)\b\s*(.*)$/.exec(office))) return { o: /ATTORNEY/.test(m[1]) ? 'k' : 'c', office: m[1], d: m[2] || null, jur: /COUNTY$/.test(m[2]) ? m[2] : undefined, sp };
  const county = (r.race_county || r.race_county_owner || '').trim();
  const jur = county ? county + ' COUNTY' : (ent && ent !== 'FEDERAL, STATE AND COUNTY' ? ent : (rest.join(' ').trim() || null));
  if (/PROPOS|QUESTION|ORDINANCE|CONSOLIDATION|CHARTER|PROPOSTION/i.test(head) && !/^FOR /.test(head)) return { o: 'b', office: head, d: desc, jur, sp: false };
  if ((m = /^(.*?)\s*(DISTRICT NO\. ?\d+|DISTRICT \d+)$/.exec(office))) return { o: 'k', office: m[1], d: m[2], jur, sp };
  return { o: 'k', office, d: null, jur, sp };
}

// Judicial retention, 2022 on: the export's race title is only the court and district; the judge is named in the question
// the results application shows with the race ("Show/Hide Text": "Shall ... of the OKLAHOMA ... be retained in office?").
// Earlier years print the name in the title.
const SC = 'SUPREME COURT DISTRICT ', CR = 'COURT OF CRIMINAL APPEALS DISTRICT ', CV = 'COURT OF CIVIL APPEALS DISTRICT ';
const JUDGES = {
  20221108: { [SC + 2]: 'DUSTIN P. ROWE', [SC + 5]: 'JAMES R. WINCHESTER', [SC + 6]: 'DANA KUEHN', [SC + 8]: 'DOUGLAS L. COMBS',
    [CV + '1 - OFFICE 1']: 'STACIE L. HIXON', [CV + '3 - OFFICE 1']: 'GREGORY C. BLACKWELL', [CV + '3 - OFFICE 2']: 'JOHN F. FISCHER', [CV + '4 - OFFICE 1']: 'BARBARA G. SWINTON', [CV + '5 - OFFICE 1']: 'THOMAS E. PRINCE' },
  20241105: { [SC + 3]: 'NOMA D. GURICH', [SC + 4]: 'YVONNE KAUGER', [SC + 7]: 'JAMES E. EDMONDSON', [CR + 1]: 'WILLIAM J. MUSSEMAN', [CR + 4]: 'SCOTT ROWLAND', [CR + 5]: 'DAVID B. LEWIS',
    [CV + '2 - OFFICE 2']: 'JAMES R. HUBER', [CV + '4 - OFFICE 2']: 'TIMOTHY J. DOWNING', [CV + '5 - OFFICE 1']: 'THOMAS E. PRINCE', [CV + '5 - OFFICE 2']: 'ROBERT BOBBY BELL', [CV + '6 - OFFICE 1']: 'E. BAY MITCHELL, III', [CV + '6 - OFFICE 2']: 'BRIAN JACK GOREE' },
  20261103: { [SC + 1]: 'M. JOHN KANE IV', [SC + 4]: 'TRAVIS V. JETT', [SC + 6]: 'DANA KUEHN', [SC + 9]: 'RICHARD B. DARBY', [CR + 2]: 'ROBERT L. HUDSON',
    [CV + '1 - OFFICE 1']: 'STACIE L. HIXON', [CV + '1 - OFFICE 2']: 'JANE P. WISEMAN', [CV + '2 - OFFICE 1']: 'DEBORAH B. BARNES', [CV + '2 - OFFICE 2']: 'JAMES R. HUBER' },
};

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
    // the OKER Export files in RAW/OK/oker/
    for (const k of ['state', 'cnty', 'prec']) { const f = path.join(RAW, ST, 'oker', `${date}_${k}.csv`); if (fs.existsSync(f)) files[k] = { f, url: `https://results.okelections.gov/OKER/?elecDate=${date}` }; }
    if (!files.state) { console.log('no export collected for', date, el); continue; }
    sources[y].push({ label: `Oklahoma State Election Board — ${el}, results export`, url: `https://results.okelections.gov/OKER/?elecDate=${date}` });
  }
  const st = rowsOf(files.state.f);
  const status = fs.existsSync(path.join(RAW, ST, 'oker', `${date}_unofficial`)) ? 'unofficial' : 'official';
  const sum = k => { const m = new Map(); if (!files[k]) return null; for (const r of rowsOf(files[k].f)) { const key = raceKey(r) + '|' + r.cand_name; m.set(key, (m.get(key) || 0) + Number(r.cand_tot_votes)); } return m; };
  const cn = sum('cnty'), pr = sum('prec');
  const races = new Map();
  for (const r of st) (races.get(raceKey(r)) || races.set(raceKey(r), []).get(raceKey(r))).push(r);
  const seen = new Map();
  for (const [k, rs] of races) {
    const r0 = rs[0], C = classify(r0);
    const judge = (JUDGES[date] || {})[C.office];
    if (judge) C.office += ' - ' + judge;
    const party = PARTY[r0.race_party] || (r0.race_party ? r0.race_party : null);
    let primary = party, runoff = false;
    if (party && /runoff/i.test(el)) runoff = true;
    if (!party && C.o === 'c' && /primary/i.test(el) && !/^(SUPREME|COURT OF)/.test(r0.race_description)) primary = 'nonpartisan';
    if (!party && C.o === 'k' && /SCHOOL|TECH/i.test(r0.entity_description) && /^FOR /.test(r0.race_description)) {
      if (date.slice(4, 6) === '02') primary = 'nonpartisan';
      if (/April/.test(el) && /runoff/i.test(el)) runoff = true;
    }
    // two races of one date that read the same (two county propositions) stay two contests
    const ck = [C.o, C.office, C.d, C.jur, C.sp, runoff, primary].join('|'), n = (seen.get(ck) || 0) + 1;
    seen.set(ck, n);
    if (n > 1) { console.log('same title:', date, ck, n); C.d = [C.d, 'RACE ' + n].filter(Boolean).join(' '); }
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

// Municipal runoffs: neither the files' columns nor the election titles identify them. A later date of the same year with
// the same seat, whose two candidates both ran in a field of three or more where nobody had a majority, is its runoff
// (so the first round's leader is not shown as the winner).
const contests = b.contests();
const seats = new Map();
for (const c of contests) if (c.o === 'k' && !c.primary) { // contests are in date order
  const k = [c.y, c.office, c.d, c.jur, c.sp].join('|'), first = seats.get(k);
  if (first && first.el !== c.el && c.c.length === 2 && first.c.length > 2 && first.c[0][2] * 2 <= first.c.reduce((a, x) => a + x[2], first.w || 0)
    && c.c.every(x => first.c.some(z => z[0] === x[0]))) c.runoff = true;
  else if (!first) seats.set(k, c);
}

write(ST, { authority: 'Oklahoma State Election Board', sources, contests, checks, notes });
