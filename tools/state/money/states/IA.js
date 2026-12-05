'use strict';
// Iowa — Iowa Ethics and Campaign Disclosure Board (IECDB) Web Reporting System.
// Every candidate committee for state office (legislature + statewide) that filed a DR-2 from 2015 on.
// Filed DR-2 reports (summary page + schedules, PDF) are listed by the Board's public reports API; itemized contributions
// (Schedule A cash + Schedule E in-kind) and itemized expenditures come from the Board's searchable database API. Both are
// the Board's own public, no-login endpoints.
// Cycles: Iowa defines reporting periods, not a multi-year cycle. Records are grouped into two-year election cycles
// (odd + even year: "2015–16" ... "2025–26") by each report's period year as the Board lists it.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, num, write } = require('../lib');

const ST = 'IA';
const API = 'https://webapp.iecdb.iowa.gov/api/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/IA.json');
const FIRST = 2015, LAST = 2026;   // period years kept (2014 reports are read only for the first report's starting-cash check)

// POST to the Board's public API once, cached in RAW/IA/api/{name}.json
function post(name, route, body) {
  const f = path.join(RAW, ST, 'api', name + '.json');
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--retry', '3', '--max-time', '900', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify(body), '-o', f, API + route], { windowsHide: true });
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

const cents = v => Math.round(num(String(v).replace(/[$]/g, '')) * 100);
const usd = c => c == null ? null : c / 100;
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const cycleOf = y => { const a = y % 2 ? y : y - 1; return `${a}–${String(a + 1).slice(2)}`; };

// Period [start|null, end, sure] of a DR-2 from the Board's period description and the report's statutory due date
// (null start = "prior report + 1"). The pre-primary / pre-general reports run through the Tuesday preceding the election;
// they are due the Friday preceding it, so the period ends 3 days before the statutory due date printed on the report.
function period(desc, year, due) {
  const d = desc.replace(/\s+/g, ' ').trim(), Y = year;
  if (/^January 1 through December 31$/i.test(d) || /^Report due Jan\w* 19\w* (whole year )?for ALL (committees )?non-election year/i.test(d)) return [`${Y}-01-01`, `${Y}-12-31`, true];
  if (/^Jan(uary)? 1 through May 14$/i.test(d)) return [`${Y}-01-01`, `${Y}-05-14`, true];
  if (/^May 15 through Tuesday Preceding Primary$/i.test(d)) return due ? [`${Y}-05-15`, addDays(due, -3), true] : [null, null, false];
  // "May 15 ... OR Wed. preceding primary ...": starts the day after the pre-primary report, never before May 15 (the 5th
  // element is that earliest start)
  if (/^May 15 through July 14 OR Wed/i.test(d)) return [null, `${Y}-07-14`, true, null, `${Y}-05-15`];
  if (/^October 15 through December 31$/i.test(d)) return [`${Y}-10-15`, `${Y}-12-31`, true];
  if (/^Oct\. 15 (OR|through) (Dec\. 31 or +)?Wed.*Dec\. 31$/i.test(d)) return [null, `${Y}-12-31`, true, null, `${Y}-10-15`];
  if (/^May 15 through July 14$/i.test(d)) return [`${Y}-05-15`, `${Y}-07-14`, true];
  if (/^July 15 through October 14$/i.test(d)) return [`${Y}-07-15`, `${Y}-10-14`, true];
  if (/^Oct\. 15 through Tuesday Preceding General$/i.test(d)) return due ? [`${Y}-10-15`, addDays(due, -3), true] : [null, null, false];
  // other (special-election and one-off) reports: the regular report due on the 19th of Jan/May/Jul/Oct covers through the
  // usual period end; any other special-election report covers through 5 days before its due date
  if (due) {
    const m = due.slice(5);
    if (m === '01-19' || m === '01-20') return [null, `${+due.slice(0, 4) - 1}-12-31`, true];
    if (m === '05-19') return [null, `${due.slice(0, 4)}-05-14`, true];
    if (m === '07-19' || m === '07-21') return [null, `${due.slice(0, 4)}-07-14`, true];
    if (m === '10-19' || m === '10-20') return [null, `${due.slice(0, 4)}-10-14`, true];
    // pre-election special reports: the period end is not stated anywhere the Board publishes; the items listed on such
    // reports do not follow one rule, so these get no itemized check (sure = false)
    if (/Special Election|Special .*Election|before .*election|Prior to .*Election/i.test(d)) return [null, addDays(due, -5), false];
  }
  return [null, null, false];
}
// the period must end before the report's statutory due date (by at most 45 days); when the description and the printed due
// date disagree (e.g. a report listed under the next year), the due date places the report and it gets no itemized check
function periodOf(desc, year, due) {
  const p = period(desc, year, due);
  if (!p[1] || !due) return p;
  const gap = (Date.parse(due) - Date.parse(p[1])) / 864e5;
  if (gap >= 1 && gap <= 45) return p;
  const q = period('', year, due);
  return [null, q[1], false, `period "${sp(desc)}" ${year} ends ${p[1]} but the report's statutory due date is ${due}`];
}

// page 1 of a DR-2: committee, candidate, office, district, party, statutory due date and the Statement of Cash On Hand.
// Read twice: (1) the PDF's own text order (pdftotext -raw), where each label is followed by its value; (2) the layout
// text, where the amounts come in reading order but not on their labels' lines (positions: start, A, F1, H2, sub-total,
// B, F2, end, loans in place, Sch D, Sch E). Both readings must agree.
const AMT = /^\(?-?\$-?[\d,]+\.\d\d\)?$/;
const amt = a => (/[-(]/.test(a) ? -1 : 1) * cents(a.replace(/[()$-]/g, ''));
const LINES = { start: 'Cash On Hand At Start Of Period', A: 'Schedule A: Cash Contributions Total', F1: 'Schedule F1: Loans Received Total', H2: 'Schedule H2: Campaign Property Sales', sub: 'Sub-Total', B: 'Schedule B: Expenditure Total', F2: 'Schedule F2: Cash Loan Repayments', end: 'Cash on Hand at End of Period', E: 'Schedule E: In-Kind Contributions' };
// page-1 text of a PDF (pdftotext), cached next to the PDF in RAW/IA/txt/{file}.{mode}.txt
function page1(f, mode) {
  const c = path.join(path.dirname(f), 'txt', path.basename(f) + '.' + mode + '.txt');
  if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8');
  const t = execFileSync('pdftotext', ['-enc', 'UTF-8', '-' + mode, '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
  fs.mkdirSync(path.dirname(c), { recursive: true }); fs.writeFileSync(c, t);
  return t;
}
function summary(f) {
  const raw = page1(f, 'raw');
  const lines = raw.split(/\r?\n/).map(sp);
  const val = label => { const l = lines.find(x => x.startsWith(label + ' ') || x === label); if (!l) return undefined; const v = l.slice(label.length).trim(); return AMT.test(v) ? amt(v) : undefined; };
  const field = label => { const l = lines.find(x => x.startsWith(label)); return l ? sp(l.slice(label.length)) || null : null; };
  const o = {};
  for (const [k, label] of Object.entries(LINES)) o[k] = val(label);
  // candidate name: on the "Candidate Name:" line or, when that line also carries "Report Date:", on the next line after the year
  let cand = null; const ci = lines.findIndex(x => x.includes('Candidate Name:'));
  if (ci >= 0) { cand = sp(lines[ci].split('Candidate Name:')[1]); if (!cand && lines[ci + 1]) cand = sp(lines[ci + 1].replace(/^\d{4}\b/, '')); }
  const due = mdy(field('Statutory Due Date') || '');
  const gi = lines.findIndex(x => x.startsWith('Generated On'));
  // the layout reading (positional)
  const t = page1(f, 'layout'), i = t.indexOf('Statement of Cash On Hand');
  const all = i < 0 ? [] : (t.slice(i).match(/\(?-?\$-?[\d,]+\.\d\d\)?/g) || []).map(amt);
  const pos = { start: all[0], A: all[1], F1: all[2], H2: all[3], sub: all[4], B: all[5], F2: all[6], end: all[7], E: all.length > 10 ? all[10] : undefined };
  const missing = Object.keys(LINES).filter(k => o[k] === undefined);
  const disagree = Object.keys(LINES).filter(k => o[k] !== undefined && o[k] !== pos[k]);
  return {
    ...o, n: missing.filter(k => k !== 'E').length ? 0 : 8, missing, disagree,
    cand: cand || null, due, committee: gi >= 0 ? lines[gi + 1] || null : null,
    type: field('Committee Type:'), district: field('District:'), party: field('Political Party:'), county: field('County:'),
  };
}

// the DR-2 "Committee Type" labels that are candidate committees for state office
const STATE_OFFICE = /^(State House|State Senate|Governor|Lieutenant Governor|Lt\.? Governor|Secretary of State|Attorney General|Secretary of Agriculture|Treasurer of State|Auditor of State|Governor\/Lt\. Governor|State Treasurer|State Auditor)$/i;

const OFFICE = { lower: '2', upper: '1', Governor: '3', 'Lieutenant Governor': '9', 'Secretary of State': '4', 'Attorney General': '5', 'Secretary of Agriculture': '6', 'Treasurer of State': '7', 'Auditor of State': '8' };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
function lastFirst(rosterName) { const w = norm(rosterName).split(' ').filter(x => !SUFFIX.test(x)); return { last: w[w.length - 1], first: w[0] }; }

// roster officeholder -> committee code, matched on the committee's registration (office + district) and the candidate
// named on its latest 2025-26 DR-2 (unchanged from the officeholder importer)
function linkRoster(roster, reports, comm, sum, notes) {
  const recent = reports.filter(r => +r.periodYear >= 2025);
  const codes = [...new Set(recent.map(r => r.committeeCode))];
  const latestOf = c => recent.filter(r => r.committeeCode === c).sort((a, b) => a.filedOn < b.filedOn ? 1 : -1)[0];
  const byCode = new Map();
  for (const o of roster) {
    const type = OFFICE[o.office]; if (!type) { notes.push(`${o.name}: roster office ${o.office} not mapped`); continue; }
    const { last, first } = lastFirst(o.name);
    const cand = codes.filter(c => { const m = comm.get(c); return m && String(m.committeeTypeCd) === type && (!['1', '2'].includes(type) || String(m.districtNumber) === String(o.district)); });
    const matched = [];
    for (const c of cand) {
      const s = sum(latestOf(c));
      const [pl, pf] = String(s.cand || '').split(',').map(norm);
      const plast = (pl || '').split(' ').filter(x => !SUFFIX.test(x));
      if (plast[plast.length - 1] === last || norm(pl) === norm(o.name).split(' ').slice(1).join(' ')) matched.push({ code: c, cand: s.cand, firstOk: (pf || '').split(' ')[0] === first || (pf || '').startsWith(first) || first.startsWith((pf || '').split(' ')[0] || '#') });
    }
    // a legislator's committee may still carry the district it was registered under (an earlier district map): accept a
    // committee for the same chamber only when the DR-2 names the same first and last name and it is the only one
    if (!matched.length && ['1', '2'].includes(type)) {
      for (const c of codes) {
        const m = comm.get(c); if (!m || String(m.committeeTypeCd) !== type) continue;
        const latest = latestOf(c);
        if (!norm(latest.candidateName).split(' ').includes(last)) continue;
        const s = sum(latest);
        const [pl, pf] = String(s.cand || '').split(',').map(norm);
        const plast = (pl || '').split(' ').filter(x => !SUFFIX.test(x));
        if ((plast[plast.length - 1] === last || norm(pl) === norm(o.name).split(' ').slice(1).join(' ')) && (pf || '').split(' ')[0] === first) matched.push({ code: c, cand: s.cand, firstOk: true, dist: m.districtNumber });
      }
      if (matched.length === 1) notes.push(`${o.name}: committee ${matched[0].code} ("${matched[0].cand}") is registered for district ${matched[0].dist}, roster district ${o.district} (matched on full name + chamber)`);
    }
    if (!matched.length) { notes.push(`${o.name} (${o.office} ${o.district || ''}): no 2025-26 candidate committee for this office found — not linked`); continue; }
    if (matched.length > 1) { notes.push(`${o.name}: ${matched.length} committees (${matched.map(m => m.code).join(', ')}) — not linked`); continue; }
    const mt = matched[0];
    if (!mt.firstOk) notes.push(`${o.name}: committee ${mt.code} candidate filed as "${mt.cand}" (first name differs; matched on last name + office + district)`);
    byCode.set(mt.code, { o, last });
  }
  return byCode;
}

// sum itemized rows per key: [name as filed, cents, count, place]
function tally(rows, keyOf) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); const e = m.get(k) || [r.who, 0, 0, r.place]; e[1] += r.amt; e[2]++; m.set(k, e); }
  return [...m.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const AGG = new Map();
function agg(text, ex) { const e = AGG.get(text) || { n: 0, ex: [] }; e.n++; if (e.ex.length < 8 && !e.ex.includes(ex)) e.ex.push(ex); AGG.set(text, e); }
function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // every DR-2 filed by a candidate committee, period years 2014-2026 (the API returns every matching row in one response)
  const reports = [];
  for (let y = FIRST - 1; y <= LAST; y++) {
    const r = post(`reports-${y}-p1`, 'publicreports/state', { pageIndex: 1, pageSize: 1000, filters: [{ columnProp: 'periodYear', filter: String(y) }] });
    if (r.results.length !== r.filteredCount) throw new Error(`report list ${y}: ${r.results.length} of ${r.filteredCount}`);
    // every filer type the state route lists: candidate committees (state and local offices), PACs and parties
    reports.push(...r.results.filter(x => x.periodYear === String(y)));
  }
  // local committees (county, city and school candidates, county parties, local PACs and ballot issue committees) are listed
  // by the Board's county route; the same DR-2 summary PDFs and the same searchable database
  const cr = post('countyReports-all', 'publicreports/countyReports', { pageIndex: 1, pageSize: 1000, filters: [] });
  if (cr.results.length !== cr.filteredCount) throw new Error(`county report list: ${cr.results.length} of ${cr.filteredCount}`);
  const LOCALCAT = new Set();
  for (const x of cr.results) if (+x.year >= FIRST - 1) {
    LOCALCAT.add(x.committeeCode);
    reports.push({ id: x.id, periodDescription: x.periodDescription, periodYear: String(x.year), reportType: x.reportType, organizationType: x.categoryType || 'Local', committeeCode: x.committeeCode, committeeName: x.committeeName, filedOn: x.filedDate, fileName: x.fileName, fileUrl: x.fileUrl, county: x.county, local: true });
  }
  { const seenU = new Set(); for (let i = reports.length - 1; i >= 0; i--) { if (seenU.has(reports[i].fileUrl)) reports.splice(i, 1); else seenU.add(reports[i].fileUrl); } }
  const cache = new Map();
  // a report whose PDF the Board's server does not return (or that cannot be read) stays on the filer as an unread report
  const NONE = { n: 0, missing: Object.keys(LINES), disagree: [], cand: null, due: null, committee: null, type: null, district: null, party: null, county: null };
  const sum = r => { if (!cache.has(r.fileUrl)) { let s; try { s = summary(get(ST, r.fileUrl)); } catch (e) { s = { ...NONE, unavailable: true }; } cache.set(r.fileUrl, s); } return cache.get(r.fileUrl); };
  let n = 0;
  for (const r of reports) { sum(r); if (++n % 1000 === 0) console.log('DR-2 read', n, '/', reports.length); }

  // every committee with a DR-2 from FIRST on: state and local candidates, PACs, parties
  const codes = [...new Set(reports.filter(r => +r.periodYear >= FIRST).map(r => r.committeeCode))];
  const types = {}; for (const r of reports) { const t = sum(r).type || '(none)'; types[t] = (types[t] || 0) + 1; }
  console.log('DR-2 committee types:', types);
  const comm = new Map();
  for (const code of codes) {
    const hit = post(`committee-${code}`, 'search/committee', { criteria: code, filerTypeIds: [], filterDissolvedCommittees: false }).find(c => c.committeeCode === code);
    if (hit) comm.set(code, hit);
  }
  const filers = [], checks = [], notes = [];
  const byCode = linkRoster(roster, reports.filter(r => codes.includes(r.committeeCode)), comm, sum, notes);
  let noPeriod = 0;

  for (const code of codes) {
    const info = comm.get(code);
    const reps = reports.filter(r => r.committeeCode === code).map(r => {
      const s = sum(r); const [a, b, sure, why, floor] = periodOf(r.periodDescription, r.periodYear, s.due);
      if (why && +r.periodYear >= FIRST) agg(`period "${sp(r.periodDescription)}" disagrees with the report\u0027s statutory due date; placed by the due date, no itemized check`, code);
      return { r, s, y: +r.periodYear, start: a, end: b, sure, floor, tag: `${r.periodYear} ${sp(r.periodDescription)}` };
    });
    // report order: period end (or, when the period cannot be determined, the statutory due date)
    const key = x => x.end || (x.s.due ? addDays(x.s.due, -1) : `${x.y}-12-31`);
    reps.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
    // "prior report + 1": a start taken from a report whose own end is uncertain is uncertain too
    for (let i = 0; i < reps.length; i++) {
      const x = reps[i]; if (x.start || !x.end) continue;
      const after = i && reps[i - 1].end ? addDays(reps[i - 1].end, 1) : null;
      // no listed report ending right before it: whether a pre-election report (not in the Board's list) came first is
      // unknown, so the start is May 15 / Oct 15 at the earliest but uncertain
      if (x.floor && (!after || after < x.floor)) { x.start = x.floor; x.sure = false; }
      else if (after) { x.start = after; if (!reps[i - 1].sure) x.sure = false; }
    }
    for (const x of reps) if (!x.end && x.y >= FIRST) { noPeriod++; agg(`reporting period not determinable from the Board's description "${sp(x.r.periodDescription)}"; totals kept, no itemized check`, code); }

    // what kind of filer: candidate committee / PAC / party / ballot issue; local = a county, city, school or other local filer
    const orgT = [...reps].reverse().map(x => x.r.organizationType).find(Boolean) || '';
    const ft = String(info && info.filerTypeName || '').toLowerCase();
    const kind = /party/.test(ft) || /party/i.test(orgT) ? 'party' : /ballot/i.test(orgT) ? 'ballot' : /^(pac|candidate)$/.test(ft) ? ft : /PAC/i.test(orgT) ? 'pac' : 'candidate';
    const lastType = [...reps].reverse().map(x => x.s.type).find(Boolean) || '';
    const local = reps.some(x => x.r.local) || (kind === 'candidate' && lastType && !STATE_OFFICE.test(lastType));
    const county = [...reps].reverse().map(x => x.r.county).find(Boolean) || (info && info.county) || null;
    let con = null, exp = null;
    if (info) {
      const body = t => ({ transactionType: t, transactionOption: t === 'CON' ? 1 : 2, primaryCommitteeId: info.id, secondaryCommitteeId: null, dateFrom: '2000-01-01T00:00:00Z', dateTo: '2026-12-31T00:00:00Z', referenceOption: 0, filedOption: 0 });
      con = post(`contributions-${code}`, 'search/table', body('CON')).map(c => ({ d: String(c.date).slice(0, 10), who: sp(c.secondaryName), place: [sp(c.secondaryCity), sp(c.secondaryState)].filter(Boolean).join(', '), amt: Math.round(c.amount * 100) }));
      exp = post(`expenditures-${code}`, 'search/table', body('EXP')).map(c => ({ d: String(c.date).slice(0, 10), who: sp(c.secondaryName), place: [sp(c.secondaryCity), sp(c.secondaryState)].filter(Boolean).join(', '), amt: Math.round(c.amount * 100) }));
    } else notes.push(`${code}: committee not found in the Board's committee search — no itemized records`);

    // itemized rows go to the two-year cycle of their own date (Iowa's periods follow the calendar year), so every row
    // dated from 2015 on lands in exactly one record, also when the report list has no DR-2 covering its date
    const cycOfDate = d => cycleOf(+d.slice(0, 4));
    const rowCycles = [...(con || []), ...(exp || [])].filter(c => c.d >= `${FIRST}-01-01`).map(c => cycOfDate(c.d));
    const cycles = [...new Set([...reps.filter(x => x.y >= FIRST).map(x => cycleOf(x.y)), ...rowCycles])].sort();
    for (const cyc of cycles) {
      const mine = reps.filter(x => x.y >= FIRST && cycleOf(x.y) === cyc);
      const conC = con ? con.filter(c => c.d >= `${FIRST}-01-01` && cycOfDate(c.d) === cyc) : [], expC = exp ? exp.filter(c => c.d >= `${FIRST}-01-01` && cycOfDate(c.d) === cyc) : [];
      const contributors = con ? tally(conC, r => [r.who.toUpperCase(), r.place.toUpperCase()].join('|')).map(e => [e[0], usd(e[1]), e[2], e[3] || null, null]) : null;
      const top = con ? tally(conC, r => r.who.toUpperCase()).slice(0, 10).map(e => [e[0], usd(e[1])]) : null;
      const payees = exp ? tally(expC, r => r.who.toUpperCase()).map(e => [e[0], usd(e[1]), e[2], null]) : null;
      const dates = [...conC, ...expC].map(c => c.d).sort();
      if (!mine.length) { // itemized records in the Board's database, no DR-2 for this cycle in the Board's report list
        const lastRep = reps.filter(x => x.y >= FIRST).slice(-1)[0] || reps.slice(-1)[0];
        agg(`itemized records in the Board's database for a two-year cycle with no DR-2 on the Board's report list (the record shows 0 reports; raised, spent and cash are not stated)`, `${code} ${cyc}`);
        filers.push({
          kind, local, county,
          name: lastRep ? lastRep.s.cand || sp(lastRep.r.candidateName) || (kind !== 'candidate' ? sp(lastRep.r.committeeName) : null) || null : null, office: lastRep ? lastRep.s.type : null, district: lastRep ? lastRep.s.district || null : null, party: lastRep ? lastRep.s.party || null : null,
          committee: lastRep ? lastRep.s.committee || sp(lastRep.r.committeeName) : null, code, id: null, cycle: cyc, from: dates[0], to: dates[dates.length - 1],
          raised: null, spent: null, cash: null, reports: 0, top, contributors, payees,
          src: { url: 'https://webapp.iecdb.iowa.gov/publicReports/searchable-database', label: `IECDB searchable database, committee ${code}` },
          _who: `#${code} ${cyc}`,
        });
        continue;
      }
      const last0 = mine[mine.length - 1], first0 = mine[0];
      const prevAll = reps.slice(0, reps.indexOf(first0));
      const prev = prevAll[prevAll.length - 1];
      const ls = last0.s;
      // the candidate as named on the cycle's latest DR-2; linked to an officeholder only for the matched committee when the
      // same last name is filed
      const lk = byCode.get(code);
      const id = lk && norm(String(ls.cand || '').split(',')[0]).split(' ').filter(w => !SUFFIX.test(w)).includes(lk.last) ? lk.o.id : null;
      const who = `#${code} ${cyc}`;
      const unread = mine.filter(x => x.s.n !== 8 || x.s.E == null);
      for (const x of unread) notes.push(`${code} ${x.tag}: summary page lines not readable (${x.s.missing.join(', ')}) — ${x.r.fileUrl}`);
      for (const x of mine) if (x.s.disagree.length) notes.push(`${code} ${x.tag}: summary page read two ways disagrees on ${x.s.disagree.join(', ')} (labelled values used) — ${x.r.fileUrl}`);
      for (let i = 0; i < mine.length; i++) {
        const x = mine[i], s = x.s; if (s.n !== 8) continue;
        const p = i ? mine[i - 1] : prev;
        checks.push({ who, what: `${x.tag}: start + Sch A + F1 + H2 = stated sub-total`, ours: s.start + s.A + s.F1 + s.H2, official: s.sub });
        checks.push({ who, what: `${x.tag}: sub-total - Sch B - F2 = stated ending cash`, ours: s.sub - s.B - s.F2, official: s.end });
        if (p && p.s.n === 8) {
          const gap = p.end && x.start && addDays(p.end, 1) < x.start ? ` (no report on file for ${addDays(p.end, 1)}..${addDays(x.start, -1)})` : '';
          checks.push({ who, what: `${x.tag}: starting cash = prior filed report (${p.tag}) ending cash${gap}`, ours: s.start, official: p.s.end });
        }
        if (con && x.start && x.end && x.sure && s.E != null) {
          // the searchable database lists both cash (Schedule A) and in-kind (Schedule E) contributions
          checks.push({ who, what: `${x.tag}: itemized contributions ${x.start}..${x.end} = Sch A cash + Sch E in-kind totals`, ours: con.filter(c => c.d >= x.start && c.d <= x.end).reduce((a, c) => a + c.amt, 0), official: s.A + s.E });
        }
        if (exp && x.start && x.end && x.sure) checks.push({ who, what: `${x.tag}: itemized expenditures ${x.start}..${x.end} = Sch B total`, ours: exp.filter(c => c.d >= x.start && c.d <= x.end).reduce((a, c) => a + c.amt, 0), official: s.B });
      }
      // record span: the cycle's reporting periods (after the prior cycle's last report through this cycle's last report),
      // widened to the dates of the cycle's itemized rows
      const lo0 = first0.start || (prev && prev.end ? addDays(prev.end, 1) : null), hi0 = last0.end;
      const from = [lo0, dates[0]].filter(Boolean).sort()[0] || null;
      const hi = [hi0, dates[dates.length - 1]].filter(Boolean).sort().slice(-1)[0] || null;
      const ok = !unread.length;
      filers.push({
        kind, local, county,
        name: ls.cand || sp(last0.r.candidateName) || (kind !== 'candidate' ? sp(last0.r.committeeName) : null) || null, office: ls.type, district: ls.district || null, party: ls.party || null,
        committee: ls.committee || sp(last0.r.committeeName), code, id, cycle: cyc, from, to: hi || null,
        // raised = cash (Schedule A) + in-kind (Schedule E) contributions, as each report states them
        raised: ok ? usd(mine.reduce((a, x) => a + x.s.A + x.s.E, 0)) : null, spent: ok ? usd(mine.reduce((a, x) => a + x.s.B, 0)) : null, cash: last0.s.n === 8 ? usd(last0.s.end) : null,
        reports: mine.length,
        top, contributors, payees,
        src: { url: last0.r.fileUrl, label: `IECDB DR-2, committee ${code}, ${last0.tag}` },
        _who: who,
      });
    }
  }
  // failing checks are published on the record they belong to
  const bad = new Map(); for (const c of checks) if (c.ours !== c.official) { const a = bad.get(c.who) || []; a.push({ what: c.what, ours: c.ours, official: c.official }); bad.set(c.who, a); }
  for (const f of filers) { if (bad.has(f._who)) f.issues = bad.get(f._who); delete f._who; }
  console.log(codes.length, 'committees;', filers.length, 'records;', filers.filter(f => f.id).length, 'linked;', new Set(filers.filter(f => f.id).map(f => f.id)).size, 'officeholders;', noPeriod, 'reports without a determinable period');
  for (const [text, e] of AGG) notes.push(`${e.n} DR-2 reports/records: ${text} (e.g. ${e.ex.join(', ')})`);
  notes.unshift('Iowa defines reporting periods, not a multi-year election cycle: each record covers a two-year election cycle (odd + even year, e.g. 2025–26) made of the DR-2 reports whose period year falls in it.',
    'raised = Schedule A cash + Schedule E in-kind contributions as stated on each DR-2; spent = Schedule B expenditures as stated; cash = ending cash on the cycle\'s latest DR-2.',
    'contributors and payees are summed from the Board\'s searchable database (itemized contributions incl. in-kind; itemized expenditures) dated within the two-year cycle (every itemized row dated from 2015 on is in one record); the database carries no employer/occupation or expenditure purpose.');
  for (const nn of notes.slice(0, 40)) console.log('  note:', nn);
  write(ST, {
    authority: 'Iowa Ethics and Campaign Disclosure Board',
    cycle: 'Two-year election cycles 2015–16 through 2025–26 (Iowa defines reporting periods, not a cycle)',
    sources: [
      { label: 'IECDB Web Reporting System — filed DR-2 reports', url: 'https://webapp.iecdb.iowa.gov/publicReports' },
      { label: 'IECDB searchable campaign finance database (contributions and expenditures)', url: 'https://webapp.iecdb.iowa.gov/publicReports/searchable-database' },
    ],
    filers, checks, notes,
  });
}
main();
