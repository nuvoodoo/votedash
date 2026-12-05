'use strict';
// New Mexico — Secretary of State, Campaign Finance Information System (CFIS), https://login.cfis.sos.state.nm.us
// Everything CFIS publishes for candidates for state office (legislature, statewide executive, Public Education
// Commission, judicial, district attorney), every election year CFIS covers from 2016 on. All sources public, no login:
//   * candidate directory: POST /api/Organization/SearchCandidates (per election year) — candidate, office, district,
//     party, and the agency's TotalContributions / TotalExpenditures for that candidate's election year
//   * cash on hand: GET /api/Organization/GetCandidateSummaryInformation?memberId=…&year=… (TotalCashonHand)
//   * report index: POST /api/Search/SiteReportInformation (per election year) — which reports belong to which election
//     year, and their periods
//   * itemized data: CFIS Data Download, CON_{year}.csv and EXP_{year}.csv (2020–2026, every file CFIS offers)
// One filer record per candidate per election year (CFIS's own cycle). raised / spent = the agency's TotalContributions /
// TotalExpenditures; cash = TotalCashonHand. contributors / payees = every itemized row of that candidate's reports for
// that election year, summed per contributor / payee. Checks per filer: Σ itemized contribution rows = TotalContributions,
// Σ itemized expenditure rows = TotalExpenditures (both as CFIS states them).
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const { RAW, get, csv, write } = require('../lib');

const ST = 'NM';
const BASE = 'https://login.cfis.sos.state.nm.us';
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028];
const DATA_YEARS = [2020, 2021, 2022, 2023, 2024, 2025, 2026]; // the Data Download page's files
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const STATE_OFFICE = /^(State Representative|State Senator|Governor|Lieutenant Governor|Attorney General|Secretary of State|State Auditor|State Treasurer|Commissioner of Public Lands|Public Regulation Commission(er)?|Public Education Commissioner|Justice of the Supreme Court|Judge of the Court of Appeals|District Court Judge|District Attorney|Magistrate Judge|Judge of the Metropolitan Court)$/i;

// POST a JSON body to the CFIS public API once, cached in RAW/NM/{name}
function post(url, body, name) {
  const f = path.join(RAW, ST, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const b = f + '.body'; fs.writeFileSync(b, JSON.stringify(body));
  execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '600', '-A', UA, '-H', 'Content-Type: application/json', '--data-binary', '@' + b, '-o', f, url], { windowsHide: true });
  fs.unlinkSync(b);
  return f;
}
const json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const cents = v => Math.round(Number(v) * 100);
const dollars = c => Math.round(c) / 100;
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ,-]/g, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const periodISO = s => { const m = /^(\w{3})\s+(\d+)\s+(\d{4})/.exec(s || ''); return m ? `${m[3]}-${String(MON[m[1]]).padStart(2, '0')}-${m[2].padStart(2, '0')}` : ''; };
// candidate key: surname | first given name, as CFIS spells them ("Abeyta, Michelle Paulene" / Last "Abeyta", First "Michelle")
const cand = (last, first) => norm(last) + '|' + norm(first).split(' ')[0];
const candOf = fn => { const [l, f = ''] = String(fn).split(','); return cand(l, f); };
// a report as the bulk files name it: report name | year its period ends | candidate (the files' period dates can differ
// by a day from the report index's; the Filed Date there is per transaction)
const rkey = (name, end, c) => [String(name).trim().toLowerCase(), String(end).slice(0, 4), c].join('|');

async function stream(f, each) {
  const rl = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity });
  let hdr = null, buf = '', n = 0, bad = 0;
  for await (const line of rl) {
    buf = buf ? buf + '\n' + line : line; n++;
    if (!hdr) { hdr = csv(buf)[0].map(h => h.replace(/^\uFEFF/, '')); buf = ''; n = 0; continue; }
    const r = csv(buf)[0];
    if (r.length < hdr.length && n < 6) continue; // a quoted field spans lines
    buf = ''; n = 0;
    if (r.length !== hdr.length) { bad++; continue; }
    each(Object.fromEntries(hdr.map((h, i) => [h, r[i]])));
  }
  return bad;
}
const add = (m, k, amt, extra) => { const e = m.get(k) || { amt: 0, n: 0, ...extra }; e.amt += amt; e.n++; m.set(k, e); };

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  // candidate directory: one filer per candidate per election year
  const filers = new Map(); // key cand|year|office|district
  for (const y of YEARS) {
    const f = post(`${BASE}/api/Organization/SearchCandidates`, { ElectionYear: String(y), Party: null, OfficeSought: null, JurisdictionType: null, Jurisdiction: null, FinanceType: null, TransactionType: null, TransactionAmount: null, CompllianceStatus: null, pageNumber: '1', pageSize: 100000, sortDir: '', sortedBy: '' }, `candidates-${y}.json`);
    for (const c of json(f)) {
      if (!STATE_OFFICE.test(String(c.OfficeName).trim()) || c.ElectionYear !== y) continue;
      const k = [candOf(c.CandidateName), y, c.OfficeName, c.District || ''].join('|');
      if (!filers.has(k)) filers.set(k, { c, y, reps: [], con: 0, exp: 0, contributors: new Map(), payees: new Map(), orgs: new Set() });
    }
  }
  // report index: which election year (and office) each candidate report belongs to
  const byReport = new Map(); // rkey -> [filer]
  const byCand = new Map(); for (const F of filers.values()) { const k = candOf(F.c.CandidateName) + '|' + F.y; (byCand.get(k) || byCand.set(k, []).get(k)).push(F); }
  for (const y of YEARS) {
    const f = post(`${BASE}/api/Search/SiteReportInformation`, { electionYear: String(y), FilerType: null, ReportType: null, OfficeSought: null, JurisdictionType: null, Jurisdiction: null, District: null, ReportingPeriod: null, pageNumber: 1, pageSize: 100000, sortDir: 'asc', sortedBy: '' }, `reports-${y}.json`);
    for (const r of json(f)) {
      if (r.FilerType !== 'Candidate' || !r.EndOfPeriod) continue;
      const Fs = (byCand.get(candOf(r.FilerName) + '|' + r.ElectionYear) || []).filter(F => F.c.OfficeName === r.Office && (F.c.District || '') === (r.District || ''));
      for (const F of Fs) {
        if (F.reps.some(x => x.ReportId === r.ReportId)) continue;
        F.reps.push(r);
        const k = rkey(r.ReportName, r.EndOfPeriod, candOf(r.FilerName));
        const l = byReport.get(k) || byReport.set(k, []).get(k); if (!l.includes(F)) l.push(F);
      }
    }
  }
  // itemized contributions and expenditures
  // A row names its candidate and report but not the election year. When one candidate has two registrations (two
  // election years / offices) with a report of the same name and period, the row goes to the registration whose own
  // unambiguous rows carry the same OrgID (CFIS's committee id); if that is not exactly one, the row is left unattached.
  let bad = 0;
  const takeCon = (F, o) => {
    const a = cents(o['Transaction Amount']);
    F.con += a; F.orgs.add(o.OrgID);
    if (o['Contribution Type'] === 'Loans Received') return; // lenders are not contributors (the sum above keeps loans: CFIS's total does)
    // organizations are filed in Last Name (First/Middle then hold a contact person); people as First Middle Last Suffix
    const person = /^(Individual|Candidate)/.test(o['Contributor Code']);
    const nm = (person ? [o['First Name'], o['Middle Name'], o['Last Name'], o.Suffix] : [o['Last Name']]).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || '(name not filed)';
    add(F.contributors, nm.toUpperCase(), a, { nm, place: [o['Contributor City'], o['Contributor State']].map(s => String(s || '').trim()).filter(Boolean).join(', '), job: [o['Contributor Employer'], o['Contributor Occupation']].filter(Boolean).join(' / ') });
  };
  const takeExp = (F, o) => {
    const a = cents(o['Expenditure Amount']);
    F.exp += a; F.orgs.add(o.OrgID);
    const nm = [o['Payee First Name'], o['Payee Middle Name'], o['Payee Last Name'], o['Payee Suffix']].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || '(name not filed)';
    add(F.payees, nm.toUpperCase(), a, { nm, purpose: new Set() }); F.payees.get(nm.toUpperCase()).purpose.add(o.Purpose || o['Expenditure Type'] || '');
  };
  const pending = [];
  const route = take => o => {
    if (o['Report Entity Type'] !== 'Candidate') return;
    const Fs = byReport.get(rkey(o['Report Name'], periodISO(o['End of Period']), cand(o['Candidate Last Name'], o['Candidate First Name']))) || [];
    if (Fs.length === 1) take(Fs[0], o); else if (Fs.length > 1) pending.push([Fs, take, o]);
  };
  for (const y of DATA_YEARS) {
    bad += await stream(get(ST, `${BASE}/api/DataDownload/GetCSVDownloadReport?year=${y}&transactionType=CON&reportFormat=csv&fileName=CON_${y}.csv`, `CON_${y}.csv`), route(takeCon));
    bad += await stream(get(ST, `${BASE}/api/DataDownload/GetCSVDownloadReport?year=${y}&transactionType=EXP&reportFormat=csv&fileName=EXP_${y}.csv`, `EXP_${y}.csv`), route(takeExp));
  }
  const owned = new Map(); for (const F of filers.values()) for (const g of F.orgs) owned.set(g, (owned.get(g) || new Set()).add(F));
  let unattached = 0; const unattachedBy = new Map();
  for (const [Fs, take, o] of pending) {
    const hit = Fs.filter(F => (owned.get(o.OrgID) || new Set()).has(F));
    if (hit.length === 1) take(hit[0], o);
    else { unattached++; for (const F of Fs) unattachedBy.set(F, (unattachedBy.get(F) || 0) + 1); }
  }
  console.log('rows whose report matches more than one registration of the candidate:', pending.length, '— unattached:', unattached);

  // officeholders: same office (and district) and surname, given name with the same initial (or, for a legislative
  // seat, the only filer for that seat with that surname); one candidate only, else unlinked
  const OFFICE = { lower: 'State Representative', upper: 'State Senator' };
  const SUF = /\b(jr|sr|ii|iii|iv)\b/g;
  const link = new Map(), loose = [], unlinked = [];
  const ident = n => { const [last, rest = ''] = norm(n).replace(SUF, '').replace(/\s+/g, ' ').split(',').map(s => s.trim()); return last + ', ' + (rest.split(' ')[0] || ''); };
  for (const p of roster) {
    const full = norm(p.name).replace(SUF, '').replace(/\s+/g, ' ').trim(), toks = full.split(' '), first = toks[0], lastTok = toks[toks.length - 1];
    const off = OFFICE[p.office] || p.office, dist = OFFICE[p.office] ? 'DISTRICT ' + Number(p.district) : null;
    const strict = new Set(), seat = new Set(), fullTok = new Map();
    for (const F of filers.values()) {
      if (F.c.OfficeName !== off || (dist && F.c.District !== dist)) continue;
      const [last, rest = ''] = norm(F.c.CandidateName).replace(SUF, '').replace(/\s+/g, ' ').split(',').map(s => s.trim());
      if (!last || !(full === last || full.endsWith(' ' + last) || last.split(' ').includes(lastTok))) continue;
      // one person across election years: CFIS spells the same name in different case / with or without a middle initial
      (rest.split(' ').some(t => t && t[0] === first[0]) ? strict : seat).add(ident(F.c.CandidateName));
      fullTok.set(ident(F.c.CandidateName), [...(fullTok.get(ident(F.c.CandidateName)) || []), ...norm(F.c.CandidateName).replace(',', ' ').split(' ').filter(Boolean)]);
    }
    let nms = strict.size === 1 ? [...strict] : (!strict.size && dist && seat.size === 1 ? [...seat] : null);
    // the same person filed under name orders that differ ("Sena Cortez, Elaine" / "Cortez, Elaine Sena"): accepted only
    // when every variant for the seat contains every word of the officeholder's name
    if (!nms && strict.size > 1 && [...strict].every(v => toks.every(t => v.replace(',', ' ').split(' ').concat(fullTok.get(v) || []).includes(t)))) nms = [...strict];
    if (nms && !strict.size) loose.push(`${p.name} = ${nms[0]} (${off} ${dist})`);
    if (nms && strict.size > 1) loose.push(`${p.name} = ${nms.join(' / ')} (${off}${dist ? ' ' + dist : ''}; name order differs between filings)`);
    if (!nms) { unlinked.push(`${p.name} (${off}${dist ? ' ' + dist : ''}): ${strict.size + seat.size ? 'more than one candidate matches' : 'no CFIS candidate for this office'}`); continue; }
    for (const nm of nms) link.set(nm + '|' + off + '|' + (dist || ''), p);
  }

  const out = [], checks = [];
  for (const F of filers.values()) {
    const c = F.c, y = F.y;
    const p = link.get(ident(c.CandidateName) + '|' + c.OfficeName + '|' + (Object.values(OFFICE).includes(c.OfficeName) ? c.District : ''));
    const id = p ? p.id : null, who = id || c.CandidateName, rec = out.length; // the index this record gets
    const s = json(get(ST, `${BASE}/api/Organization/GetCandidateSummaryInformation?memberId=${c.IDNumber}&year=${y}`, `summary/${y}_${c.IDNumber}.json`))[0] || {};
    const reps = F.reps.slice().sort((a, b) => a.StartofPeriod.localeCompare(b.StartofPeriod));
    const label = `${y} election (${c.OfficeName}${c.District ? ' ' + c.District : ''})`;
    if (c.TotalContributions != null) checks.push({ who, rec, what: `${label}: Σ itemized contribution rows in the CON bulk files = CFIS TotalContributions`, ours: dollars(F.con), official: dollars(cents(c.TotalContributions)) });
    if (c.TotalExpenditures != null) checks.push({ who, rec, what: `${label}: Σ itemized expenditure rows in the EXP bulk files = CFIS TotalExpenditures`, ours: dollars(F.exp), official: dollars(cents(c.TotalExpenditures)) });
    if (F.orgs.size > 1) checks.push({ who, rec, what: `${label}: itemized rows matched by candidate name and report come from one committee (OrgIDs ${[...F.orgs].join(', ')})`, ours: F.orgs.size, official: 1 });
    const contributors = [...F.contributors.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, e.place, e.job]);
    out.push({
      rec, name: c.CandidateName, office: c.OfficeName, district: c.District || null, party: c.Party || null, committee: null, id,
      cycle: `${y} election`, from: reps.length ? reps[0].StartofPeriod.slice(0, 10) : null, to: reps.length ? reps[reps.length - 1].EndOfPeriod.slice(0, 10) : null,
      raised: c.TotalContributions == null ? null : dollars(cents(c.TotalContributions)),
      spent: c.TotalExpenditures == null ? null : dollars(cents(c.TotalExpenditures)),
      cash: s.TotalCashonHand == null ? null : dollars(cents(s.TotalCashonHand)),
      top: contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]),
      contributors,
      payees: [...F.payees.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]),
      reports: reps.length,
      unattached_rows: unattachedBy.get(F) || undefined,
      src: { url: `${BASE}/#/exploreDetails/${c.IDNumber}/${c.OfficeId}/${c.DistrictId || 0}/${c.ElectionId}/${y}`, label: `NM SOS CFIS — ${c.CandidateName}, ${y}` },
    });
  }
  if (bad) console.log('bulk rows with a wrong field count, skipped:', bad);
  if (loose.length) console.log('linked by seat + surname, given name differs (' + loose.length + '):\n  ' + loose.join('\n  '));
  if (unlinked.length) console.log('officeholders not linked (' + unlinked.length + '):\n  ' + unlinked.join('\n  '));
  console.log('linked filer records:', out.filter(f => f.id).length, 'contributor rows:', out.reduce((a, f) => a + f.contributors.length, 0), 'payee rows:', out.reduce((a, f) => a + f.payees.length, 0));
  write(ST, {
    authority: 'New Mexico Secretary of State — Campaign Finance Information System (CFIS)',
    cycle: 'election years ' + [...new Set(out.map(f => f.cycle))].sort().join(', '),
    sources: [
      { label: 'NM SOS CFIS — explore candidates (TotalContributions / TotalExpenditures per election year)', url: `${BASE}/#/explore/candidate` },
      { label: 'NM SOS CFIS public reports', url: `${BASE}/#/publicreports` },
      { label: 'NM SOS CFIS data download — contributions and expenditures (CON_/EXP_2020–2026.csv)', url: `${BASE}/#/dataDownload` },
    ],
    notes: [
      'CFIS itemized bulk files start with 2020; candidates whose election year is earlier carry the agency totals but no itemized rows.',
      'contributors exclude loans received (lenders); the itemized-sum check includes them because CFIS TotalContributions does.',
      'The bulk rows name the candidate and report but not the election year. Where a candidate had two registrations with a report of the same name and period, a row goes to the registration whose other rows carry the same CFIS OrgID; rows that still fit more than one are not attached, and unattached_rows counts them on each registration they could belong to.',
    ],
    filers: out, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
