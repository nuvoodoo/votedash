'use strict';
// New Mexico — Secretary of State, Campaign Finance Information System (CFIS), https://login.cfis.sos.state.nm.us
// Everything CFIS publishes: every candidate committee (state offices, and county / school board / college board / probate
// candidacies as local: true) and every political committee (PACs, party and caucus committees, independent expenditure
// committees and filers), every election year CFIS covers from 2016 on. All sources public, no login:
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
// State-level offices as CFIS names them; every other office CFIS lists (county, school board, college board, probate,
// municipal judge) is a local candidacy: shipped with local: true, never linked to an officeholder
const STATE_OFFICE = /^(State Representative|State Senator|Governor|Lieutenant Governor|Attorney General|Secretary of State|State Auditor|State Treasurer|Commissioner of Public Lands|Public Regulation Commission(er)?|Public Education Commissioner|Justice of the Supreme Court|Judge of the Court of Appeals|District Court Judge|District Attorney|Magistrate Judge|Judge of the Metropolitan Court)( Position \d+)?$/i;
// even election year a report period belongs to: committees report per even election year (a period ending in 2025 is the 2026 cycle)
const evenYear = end => { const y = +/\b(\d{4})\b/.exec(String(end))[1]; return y % 2 ? y + 1 : y; };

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
// the same by the given name's first letter only (the bulk files carry "Debra" where the directory has "Deb"); used only
// when the full given name finds no report
const candI = (last, first) => norm(last) + '|' + norm(first).charAt(0);
const candOf = fn => { const [l, f = ''] = String(fn).split(','); return cand(l, f); };
const candOfI = fn => { const [l, f = ''] = String(fn).split(','); return candI(l, f); };
// a report as the bulk files name it: report name | year its period ends | candidate (the files' period dates can differ
// by a day from the report index's; the Filed Date there is per transaction)
const rkey = (name, end, c) => [String(name).trim().toLowerCase(), String(end).slice(0, 4), c].join('|');

// One physical line, a stray quote read as part of the field (the files carry unescaped quotes inside values such as
// 11" wire ties, Frankie"s, RET"D, so a strict CSV reader runs several records together): a quote opens a quoted field
// only at the start of a field and closes it only before a comma or the end of the line.
function lenient(s) {
  const out = []; let i = 0;
  for (;;) {
    let cur = '';
    if (s[i] === '"') {
      let j = i + 1, ok = false, t = '';
      for (; j < s.length; j++) {
        if (s[j] === '"') { if (s[j + 1] === '"') { t += '"'; j++; } else if (j + 1 === s.length || s[j + 1] === ',') { ok = true; break; } else t += '"'; } else t += s[j];
      }
      if (ok) { out.push(t); i = j + 1; if (i >= s.length) return out; i++; if (i >= s.length) { out.push(''); return out; } continue; }
    }
    const k = s.indexOf(',', i);
    if (k < 0) { out.push(s.slice(i)); return out; }
    cur = s.slice(i, k); out.push(cur); i = k + 1;
    if (i >= s.length) { out.push(''); return out; }
  }
}
let badRows = 0, rescuedRows = 0;
async function stream(f, each) {
  const rl = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity });
  const it = rl[Symbol.asyncIterator](), back = [];
  const next = async () => back.length ? { value: back.shift(), done: false } : it.next();
  let hdr = null, bad = 0;
  for (;;) {
    const { value: line, done } = await next(); if (done) break;
    if (!hdr) { hdr = csv(line)[0].map(h => h.replace(/^\uFEFF/, '')); continue; }
    const emit = r => each(Object.fromEntries(hdr.map((h, i) => [h, r[i]])));
    let r = csv(line)[0];
    if (r.length === hdr.length) { emit(r); continue; }
    // a stray quote: the line alone, read leniently, has all its fields
    const l = lenient(line);
    if (l.length === hdr.length) { emit(l); rescuedRows++; continue; }
    // a quoted field that spans lines: read on (up to 5 more lines) until the record has its fields
    let buf = line, got = [], hit = false;
    while (got.length < 5) {
      const n = await next(); if (n.done) break;
      got.push(n.value); buf += '\n' + n.value;
      r = csv(buf)[0];
      if (r.length === hdr.length) { hit = true; break; }
    }
    if (hit) { emit(r); continue; }
    back.unshift(...got);
    bad++; badRows++; console.log('row skipped (fields', l.length, 'of', hdr.length + '):', line.slice(0, 160));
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
      if (c.ElectionYear !== y) continue;
      const k = [candOf(c.CandidateName), y, c.OfficeName, c.District || '', c.Jurisdiction || ''].join('|');
      if (!filers.has(k)) filers.set(k, { c, y, local: !STATE_OFFICE.test(String(c.OfficeName).trim()), reps: [], con: 0, exp: 0, contributors: new Map(), payees: new Map(), orgs: new Set() });
    }
  }
  // political committees (PACs, parties, caucus, independent expenditure committees and filers): one record per committee per
  // election year, from the explore-committees directory (agency totals), plus any committee whose itemized rows name a year
  // the directory does not list; StateID there = the OrgID of the bulk files
  const pacs = new Map(), blankPac = new Map(), aliasPac = new Map(); // StateID|year -> filer
  const newPac = (id, y, c) => { const k = id + '|' + y; if (!pacs.has(k)) pacs.set(k, { pac: true, c, id, y, reps: [], con: 0, exp: 0, contributors: new Map(), payees: new Map(), orgs: new Set(), names: new Map(), cnames: new Map(), from: null, to: null }); return pacs.get(k); };
  for (const y of YEARS) {
    const f = post(`${BASE}/api/Organization/SearchCommittees?electionYear=${y}&party=&committeeType=&transactionType=&transactionAmount=&ballotQuestions=&stance=&pacType=&status=&BallotQuestionOnly=`, { ElectionYear: String(y), party: null, committeeType: null, transactionType: null, transactionAmount: null, IsCompliance: null, ballotQuestions: null, stance: null, pacType: null, status: null, BallotQuestionOnly: null, pageNumber: 1, pageSize: 100000, sortDir: '', sortedBy: '' }, `committees-${y}.json`);
    // a committee with no StateID (CFIS leaves it blank for individual independent expenditure filers and some committees) is kept
    // by its MemberID, and the bulk rows (which carry OrgID and the committee's name) find it by name and year
    for (const c of json(f)) if (c.ElectionYear === y) { const F = newPac(c.StateID ? String(c.StateID) : 'M:' + (c.MemberID || c.RegistrationId), y, c); if (!c.StateID) { const k = norm(c.CommitteeName) + '|' + y; (blankPac.get(k) || blankPac.set(k, []).get(k)).push(F); } }
  }
  // report index: which election year (and office) each candidate report belongs to
  const byReport = new Map(), byReportI = new Map(); // rkey -> [filer]
  const byNameF = new Map(), byNameI = new Map();
  for (const F of filers.values()) { const a = candOf(F.c.CandidateName), b = candOfI(F.c.CandidateName); (byNameF.get(a) || byNameF.set(a, []).get(a)).push(F); (byNameI.get(b) || byNameI.set(b, []).get(b)).push(F); }
  const byCand = new Map(); for (const F of filers.values()) { const k = candOf(F.c.CandidateName) + '|' + F.y; (byCand.get(k) || byCand.set(k, []).get(k)).push(F); }
  for (const y of YEARS) {
    const f = post(`${BASE}/api/Search/SiteReportInformation`, { electionYear: String(y), FilerType: null, ReportType: null, OfficeSought: null, JurisdictionType: null, Jurisdiction: null, District: null, ReportingPeriod: null, pageNumber: 1, pageSize: 100000, sortDir: 'asc', sortedBy: '' }, `reports-${y}.json`);
    for (const r of json(f)) {
      if (r.FilerType !== 'Candidate' || !r.EndOfPeriod) continue;
      const Fs = (byCand.get(candOf(r.FilerName) + '|' + r.ElectionYear) || []).filter(F => F.c.OfficeName === r.Office && (F.c.District || '') === (r.District || '') && (F.c.Jurisdiction || '') === (r.Jurisdiction || ''));
      for (const F of Fs) {
        if (F.reps.some(x => x.ReportId === r.ReportId)) continue;
        F.reps.push(r);
        const k = rkey(r.ReportName, r.EndOfPeriod, candOf(r.FilerName));
        const l = byReport.get(k) || byReport.set(k, []).get(k); if (!l.includes(F)) l.push(F);
        const ki = rkey(r.ReportName, r.EndOfPeriod, candOfI(r.FilerName));
        const li = byReportI.get(ki) || byReportI.set(ki, []).get(ki); if (!li.includes(F)) li.push(F);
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
  // every row belongs somewhere: a political committee's rows to that committee's record for the even election year its report
  // period falls in; a candidate row to the candidate's registration (below); a candidate row naming a candidate the CFIS
  // directory and report index do not list for that report goes to a record of its own (OrgID, period year), never dropped
  const orphans = new Map(); let orphanRows = 0;
  const seen = (F, o) => {
    const nm = o['Report Entity Type'] === 'Candidate' ? (o['Candidate Last Name'] ? [o['Candidate Last Name'], [o['Candidate First Name'], o['Candidate Middle Name'], o['Candidate Suffix']].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '') : '';
    const c = o['Committee Name']; F.names.set(c, (F.names.get(c) || 0) + 1); if (nm) F.cnames.set(nm, (F.cnames.get(nm) || 0) + 1);
    F.etype = o['Report Entity Type'];
    const s = periodISO(o['Start of Period']), e = periodISO(o['End of Period']);
    if (s && (!F.from || s < F.from)) F.from = s; if (e && (!F.to || e > F.to)) F.to = e;
  };
  const route = take => o => {
    const end = periodISO(o['End of Period']);
    if (o['Report Entity Type'] !== 'Candidate') {
      const ev = evenYear(end), k = o.OrgID + '|' + ev;
      let F = pacs.get(k) || aliasPac.get(k);
      if (!F) { const L = blankPac.get(norm(o['Committee Name']) + '|' + ev) || [], H = L.find(x => x.c.CommitteeType === 'Political Committee') || L[0]; if (H) { L.splice(L.indexOf(H), 1); aliasPac.set(k, H); F = H; } else F = newPac(o.OrgID, ev, null); }
      seen(F, o); take(F, o); return;
    }
    const Fs = byReport.get(rkey(o['Report Name'], end, cand(o['Candidate Last Name'], o['Candidate First Name']))) || byReportI.get(rkey(o['Report Name'], end, candI(o['Candidate Last Name'], o['Candidate First Name']))) || [];
    if (Fs.length === 1) take(Fs[0], o); else pending.push([Fs, take, o]);
  };
  for (const y of DATA_YEARS) {
    bad += await stream(get(ST, `${BASE}/api/DataDownload/GetCSVDownloadReport?year=${y}&transactionType=CON&reportFormat=csv&fileName=CON_${y}.csv`, `CON_${y}.csv`), route(takeCon));
    bad += await stream(get(ST, `${BASE}/api/DataDownload/GetCSVDownloadReport?year=${y}&transactionType=EXP&reportFormat=csv&fileName=EXP_${y}.csv`, `EXP_${y}.csv`), route(takeExp));
  }
  const owned = new Map(); for (const F of filers.values()) for (const g of F.orgs) owned.set(g, (owned.get(g) || new Set()).add(F));
  // rows the report index does not tie to exactly one registration (no listing for the report, the candidate's given name
  // spelled differently, or several registrations): the registrations whose own unambiguous rows carry the row's OrgID
  // (CFIS's committee id), for the row's election year (the even year its period leads to, or the period's own year for a
  // local election); exactly one is the row's registration, otherwise the row goes to a record of its own
  const unattachedBy = new Map(), byOrg = { matched: 0, own: 0 };
  for (const [Fs, take, o] of pending) {
    const end = periodISO(o['End of Period']), ey = evenYear(end), ny = +end.slice(0, 4), own = [...(owned.get(o.OrgID) || [])];
    const yr0 = F => F.y === ey || F.y === ny;
    let pool = Fs.length ? Fs.filter(F => own.includes(F)) : own.filter(yr0);
    if (Fs.length && !pool.length) pool = Fs;
    if (!pool.length) { // the report index lists no such report: the directory's candidate of that name for that election year
      const L = o['Candidate Last Name'], G = o['Candidate First Name'];
      pool = (byNameF.get(cand(L, G)) || []).filter(yr0);
      if (!pool.length) pool = (byNameI.get(candI(L, G)) || []).filter(yr0);
    }
    if (pool.length > 1) { const yr = pool.filter(F => F.y === ey || F.y === ny); if (yr.length) pool = yr; }
    if (pool.length === 1) { take(pool[0], o); byOrg.matched++; continue; }
    const k = o.OrgID + '|' + ny;
    if (!orphans.has(k)) orphans.set(k, { orphan: true, y: ny, id: o.OrgID, reps: [], con: 0, exp: 0, contributors: new Map(), payees: new Map(), orgs: new Set(), names: new Map(), cnames: new Map(), from: null, to: null });
    const F = orphans.get(k); seen(F, o); take(F, o); orphanRows++;
  }
  console.log('rows not tied to one registration by the report index:', pending.length, '— placed by OrgID + election year:', byOrg.matched, '— own record:', orphanRows);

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

  // cash on hand for every candidate registration: the summary endpoint, fetched 8 at a time into the cache
  {
    const todo = [...filers.values()].map(F => [`${BASE}/api/Organization/GetCandidateSummaryInformation?memberId=${F.c.IDNumber}&year=${F.y}`, path.join(RAW, ST, 'summary', `${F.y}_${F.c.IDNumber}.json`)]).filter(([, f]) => !(fs.existsSync(f) && fs.statSync(f).size));
    fs.mkdirSync(path.join(RAW, ST, 'summary'), { recursive: true });
    console.log('candidate summaries to fetch:', todo.length);
    let i = 0, done = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (i < todo.length) {
        const [u, f] = todo[i++];
        await new Promise(res => require('child_process').execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '120', '-A', UA, '-o', f, u], { windowsHide: true }, err => { if (err) fs.rmSync(f, { force: true }); res(); }));
        if (++done % 500 === 0) console.log('  fetched', done);
      }
    }));
  }
  const out = [], checks = [];
  const top10 = contributors => contributors.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], e[1]]);
  const lists = F => {
    const contributors = [...F.contributors.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, e.place, e.job]);
    return { top: top10(contributors), contributors, payees: [...F.payees.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]) };
  };
  const mode = m => [...m].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  // political committees: one record per committee per election year
  const nameOf = F => F.c ? F.c.CommitteeName : (mode(F.names) || '');
  for (const F of [...pacs.values()].sort((a, b) => a.y - b.y || nameOf(a).localeCompare(nameOf(b)))) {
    const c = F.c, y = F.y, rec = out.length, name = c ? c.CommitteeName : mode(F.names) || `(committee ${F.id})`;
    const type = c ? [c.CommitteeType, c.CommitteeSubtype].filter(Boolean).join(' - ') : F.etype;
    const label = `${y} election (${name})`;
    if (y >= DATA_YEARS[0] && c && c.TotalContributions != null) checks.push({ who: name, rec, what: `${label}: Σ itemized contribution rows in the CON bulk files = CFIS TotalContributions`, ours: dollars(F.con), official: dollars(cents(c.TotalContributions)) });
    if (y >= DATA_YEARS[0] && c && c.TotalExpenditures != null) checks.push({ who: name, rec, what: `${label}: Σ itemized expenditure rows in the EXP bulk files = CFIS TotalExpenditures`, ours: dollars(F.exp), official: dollars(cents(c.TotalExpenditures)) });
    if (F.orgs.size > 1) checks.push({ who: name, rec, what: `${label}: itemized rows come from one committee (OrgIDs ${[...F.orgs].join(', ')})`, ours: F.orgs.size, official: 1 });
    out.push({
      rec, name, office: type, district: null, party: c && c.Party ? c.Party : null, committee: name, type, id: null,
      cycle: `${y} election`, from: F.from, to: F.to,
      raised: c && c.TotalContributions != null ? dollars(cents(c.TotalContributions)) : null,
      spent: c && c.TotalExpenditures != null ? dollars(cents(c.TotalExpenditures)) : null,
      cash: null, status: c ? c.Status || null : null, ...lists(F),
      src: { url: `${BASE}/#/explore/committee`, label: `NM SOS CFIS — ${name}, ${y}` },
    });
  }
  // candidate rows whose candidate neither the directory nor the report index lists for that report
  for (const F of orphans.values()) {
    const rec = out.length, name = mode(F.cnames) || mode(F.names) || `(committee ${F.id})`;
    out.push({ rec, name, office: null, district: null, party: null, committee: mode(F.names), type: 'Candidate (itemized rows, not in the CFIS candidate directory)', id: null, cycle: `${F.y} (period end year)`, from: F.from, to: F.to, raised: null, spent: null, cash: null, ...lists(F),
      src: { url: `${BASE}/#/dataDownload`, label: `NM SOS CFIS data download — ${name}, rows with period ending ${F.y}` } });
  }
  for (const F of filers.values()) {
    const c = F.c, y = F.y;
    const p = link.get(ident(c.CandidateName) + '|' + c.OfficeName + '|' + (Object.values(OFFICE).includes(c.OfficeName) ? c.District : ''));
    const id = p ? p.id : null, who = id || c.CandidateName, rec = out.length; // the index this record gets
    const s = json(get(ST, `${BASE}/api/Organization/GetCandidateSummaryInformation?memberId=${c.IDNumber}&year=${y}`, `summary/${y}_${c.IDNumber}.json`))[0] || {};
    const reps = F.reps.slice().sort((a, b) => a.StartofPeriod.localeCompare(b.StartofPeriod));
    const label = `${y} election (${c.OfficeName}${c.District ? ' ' + c.District : ''})`;
    // the bulk files start with 2020: an earlier election year has no itemized rows to check against
    if (y >= DATA_YEARS[0] && c.TotalContributions != null) checks.push({ who, rec, what: `${label}: Σ itemized contribution rows in the CON bulk files = CFIS TotalContributions`, ours: dollars(F.con), official: dollars(cents(c.TotalContributions)) });
    if (y >= DATA_YEARS[0] && c.TotalExpenditures != null) checks.push({ who, rec, what: `${label}: Σ itemized expenditure rows in the EXP bulk files = CFIS TotalExpenditures`, ours: dollars(F.exp), official: dollars(cents(c.TotalExpenditures)) });
    if (F.orgs.size > 1) checks.push({ who, rec, what: `${label}: itemized rows matched by candidate name and report come from one committee (OrgIDs ${[...F.orgs].join(', ')})`, ours: F.orgs.size, official: 1 });
    const contributors = [...F.contributors.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, e.place, e.job]);
    out.push({
      rec, name: c.CandidateName, office: c.OfficeName, district: c.District || null, jurisdiction: c.Jurisdiction || null, party: c.Party || null, committee: null, local: F.local || undefined, id,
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
  console.log('bulk rows read leniently (stray quote in a value):', rescuedRows, '; unreadable rows skipped:', badRows, '; candidate rows with no registration (own record each):', orphanRows, 'in', orphans.size, 'records');
  console.log('filer records: candidates', filers.size, '(local', [...filers.values()].filter(F => F.local).length + '), committees', pacs.size, ', orphan records', orphans.size);
  console.log('linked filer records:', out.filter(f => f.id).length, 'contributor rows:', out.reduce((a, f) => a + f.contributors.length, 0), 'payee rows:', out.reduce((a, f) => a + f.payees.length, 0));
  write(ST, {
    authority: 'New Mexico Secretary of State — Campaign Finance Information System (CFIS)',
    cycle: 'election years ' + [...new Set(out.map(f => f.cycle))].sort().join(', '),
    sources: [
      { label: 'NM SOS CFIS — explore candidates (TotalContributions / TotalExpenditures per election year)', url: `${BASE}/#/explore/candidate` },
      { label: 'NM SOS CFIS — explore committees (political committees, parties, caucus and independent expenditure filers; totals per election year)', url: `${BASE}/#/explore/committee` },
      { label: 'NM SOS CFIS public reports', url: `${BASE}/#/publicreports` },
      { label: 'NM SOS CFIS data download — contributions and expenditures (CON_/EXP_2020–2026.csv)', url: `${BASE}/#/dataDownload` },
    ],
    notes: [
      'CFIS itemized bulk files start with 2020; candidates and committees whose election year is earlier carry the agency totals but no itemized rows.',
      'Political committee records (PACs, party committees, legislative caucus committees, independent expenditure committees and filers) are one per committee per even election year; the bulk files name the committee (OrgID) and report but not the election year, so a committee row goes to the even year its report period ends in or leads up to (a period ending in 2025 is the 2026 election year). CFIS TotalContributions / TotalExpenditures include contributions and expenditures it does not itemize, so an itemized sum below the agency total is published as a discrepancy.',
      'Bulk rows carry stray quote characters inside some values (for example 11" wire ties, Frankie"s); those rows are read one line at a time with the quote kept as part of the value.',
      'contributors exclude loans received (lenders); the itemized-sum check includes them because CFIS TotalContributions does.',
      'The bulk rows name the candidate and report but not the election year. Where a candidate had two registrations with a report of the same name and period, a row goes to the registration whose other rows carry the same CFIS OrgID; rows that still fit more than one are not attached, and unattached_rows counts them on each registration they could belong to.',
    ],
    filers: out, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
