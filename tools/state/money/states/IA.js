'use strict';
// Iowa — Iowa Ethics and Campaign Disclosure Board (IECDB) Web Reporting System.
// Filed DR-2 reports (summary page + schedules, PDF) are listed by the public reports API; itemized Schedule A
// contributions come from the Board's searchable database API. Both are the Board's own public, no-login endpoints.
// Period: Jan 1, 2025 through the latest filed report (Iowa defines reporting periods, not a multi-year cycle).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, pdf, num, write } = require('../lib');

const ST = 'IA';
const API = 'https://webapp.iecdb.iowa.gov/api/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/IA.json');

// POST to the Board's public API once, cached in RAW/IA/api/{name}.json
function post(name, route, body) {
  const f = path.join(RAW, ST, 'api', name + '.json');
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '600', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify(body), '-o', f, API + route], { windowsHide: true });
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

const cents = v => Math.round(num(String(v).replace(/[$]/g, '')) * 100);
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };

// 2026 election dates for the "preceding primary/general" reports (primary Jun 2, general Nov 3, 2026)
const TUE_PRE = { primary: { 2026: '2026-05-26' }, general: { 2026: '2026-10-27' } };
// period [start|null, end] of a DR-2 from the Board's period description and statutory due date (null start = "prior report + 1")
function period(desc, year, due) {
  const d = desc.replace(/\s+/g, ' ').trim(), Y = year;
  if (/^(January 1 through December 31|Report due January 19 .*non-election year)/i.test(d)) return [`${Y}-01-01`, `${Y}-12-31`];
  if (/^Jan(uary)? 1 through May 14/i.test(d)) return [`${Y}-01-01`, `${Y}-05-14`];
  if (/^May 15 through Tuesday Preceding Primary/i.test(d)) return [`${Y}-05-15`, TUE_PRE.primary[Y]];
  if (/^May 15 through July 14 OR Wed/i.test(d)) return [null, `${Y}-07-14`];
  if (/^May 15 through July 14$/i.test(d)) return [`${Y}-05-15`, `${Y}-07-14`];
  if (/^July 15 through October 14/i.test(d)) return [`${Y}-07-15`, `${Y}-10-14`];
  if (/^Oct\. 15 through Tuesday Preceding General/i.test(d)) return [`${Y}-10-15`, TUE_PRE.general[Y]];
  if (/^(Oct\. 15 OR Wednesday preceding General.*Dec\. 31|October 15 through December 31|Oct\. 15 through Dec\. 31 or Wed)/i.test(d)) return [null, `${Y}-12-31`];
  // special-election reports: the pre-election report covers through 10 days before the election (= due date - 5)
  if (/Report for (SD|HD)\d+ Special Election/i.test(d) && due) return [null, addDays(due, -5)];
  if (/Report for Special Elections/i.test(d) && due) {
    const m = due.slice(5);
    if (m === '01-19' || m === '01-20') return [null, `${+due.slice(0, 4) - 1}-12-31`];
    if (m === '05-19') return [null, `${due.slice(0, 4)}-05-14`];
    if (m === '07-19' || m === '07-21') return [null, `${due.slice(0, 4)}-07-14`];
    if (m === '10-19' || m === '10-20') return [null, `${due.slice(0, 4)}-10-14`];
  }
  return [null, null];
}

// page 1 of a DR-2: candidate name, statutory due date and the eight Statement of Cash On Hand lines
function summary(f) {
  const t = pdf(f, 1, 1);
  const cand = (/Candidate Name:\s*([^\n]+)/.exec(t) || [])[1];
  const due = mdy((/Statutory Due Date\s+([\d/]+)/.exec(t) || [])[1] || '');
  const i = t.indexOf('Statement of Cash On Hand');
  // the page's amounts in reading order: the eight cash lines, then Additional Assets and Liabilities (loans in place at
  // start, Sch D unpaid bills, Sch E in-kind contributions, ...). The layout text does not keep each label on its value's line.
  const all = i < 0 ? [] : (t.slice(i).match(/\(?-?\$-?[\d,]+\.\d\d\)?/g) || []).map(a => (/[-(]/.test(a) ? -1 : 1) * cents(a.replace(/[()$-]/g, '')));
  const amts = all.slice(0, 8);
  const [start, A, F1, H2, sub, B, F2, end] = amts;
  return { cand: cand ? cand.trim().replace(/\s+/g, ' ') : null, due, n: amts.length, start, A, F1, H2, sub, B, F2, end, E: all.length > 10 ? all[10] : null };
}

const OFFICE = { lower: '2', upper: '1', Governor: '3', 'Lieutenant Governor': '9', 'Secretary of State': '4', 'Attorney General': '5', 'Secretary of Agriculture': '6', 'Treasurer of State': '7', 'Auditor of State': '8' };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
function lastFirst(rosterName) { const w = norm(rosterName).split(' ').filter(x => !SUFFIX.test(x)); return { last: w[w.length - 1], first: w[0] }; }

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // every DR-2 filed for 2025 and 2026
  const reports = [];
  for (const y of ['2025', '2026']) {   // the API returns every matching row in one response
    const r = post(`reports-${y}-p1`, 'publicreports/state', { pageIndex: 1, pageSize: 1000, filters: [{ columnProp: 'periodYear', filter: y }] });
    if (r.results.length !== r.filteredCount) throw new Error(`report list ${y}: ${r.results.length} of ${r.filteredCount}`);
    reports.push(...r.results.filter(x => x.periodYear === y));
  }
  const codes = [...new Set(reports.filter(r => r.organizationType === 'Candidate').map(r => r.committeeCode))];
  // committee type and district as registered with the Board
  const comm = new Map();
  for (const code of codes) {
    const hit = post(`committee-${code}`, 'search/committee', { criteria: code, filerTypeIds: [], filterDissolvedCommittees: false }).find(c => c.committeeCode === code);
    if (hit) comm.set(code, hit);
  }
  const filers = [], checks = [], notes = [];
  for (const o of roster) {
    const type = OFFICE[o.office]; if (!type) { notes.push(`${o.name}: office ${o.office} not mapped`); continue; }
    const { last, first } = lastFirst(o.name);
    const cand = codes.filter(c => { const m = comm.get(c); return m && String(m.committeeTypeCd) === type && (!['1', '2'].includes(type) || String(m.districtNumber) === String(o.district)); });
    // confirm the candidate named on the committee's latest DR-2
    const matched = [];
    for (const c of cand) {
      const latest = reports.filter(r => r.committeeCode === c).sort((a, b) => a.filedOn < b.filedOn ? 1 : -1)[0];
      const s = summary(get(ST, latest.fileUrl));
      const [pl, pf] = String(s.cand || '').split(',').map(norm);
      const plast = (pl || '').split(' ').filter(x => !SUFFIX.test(x));
      if (plast[plast.length - 1] === last || norm(pl) === norm(o.name).split(' ').slice(1).join(' ')) matched.push({ code: c, cand: s.cand, firstOk: (pf || '').split(' ')[0] === first || (pf || '').startsWith(first) || first.startsWith((pf || '').split(' ')[0] || '#') });
    }
    // a legislator's committee may still carry the district it was registered under (an earlier district map): accept a
    // committee for the same chamber only when the DR-2 names the same first and last name and it is the only one
    if (!matched.length && ['1', '2'].includes(type)) {
      for (const c of codes) {
        const m = comm.get(c); if (!m || String(m.committeeTypeCd) !== type) continue;
        const latest = reports.filter(r => r.committeeCode === c).sort((a, b) => a.filedOn < b.filedOn ? 1 : -1)[0];
        if (!norm(latest.candidateName).split(' ').includes(last)) continue;
        const s = summary(get(ST, latest.fileUrl));
        const [pl, pf] = String(s.cand || '').split(',').map(norm);
        const plast = (pl || '').split(' ').filter(x => !SUFFIX.test(x));
        if ((plast[plast.length - 1] === last || norm(pl) === norm(o.name).split(' ').slice(1).join(' ')) && (pf || '').split(' ')[0] === first) matched.push({ code: c, cand: s.cand, firstOk: true, dist: m.districtNumber });
      }
      if (matched.length === 1) notes.push(`${o.name}: committee ${matched[0].code} ("${matched[0].cand}") is registered for district ${matched[0].dist}, roster district ${o.district} (matched on full name + chamber)`);
    }
    if (!matched.length) { notes.push(`${o.name} (${o.office} ${o.district || ''}): no 2025-26 candidate committee for this office found`); continue; }
    if (matched.length > 1) { notes.push(`${o.name}: ${matched.length} committees (${matched.map(m => m.code).join(', ')}) — left out`); continue; }
    const mt = matched[0];
    if (!mt.firstOk) notes.push(`${o.name}: committee ${mt.code} candidate filed as "${mt.cand}" (first name differs; matched on last name + office + district)`);
    const code = mt.code, info = comm.get(code);
    // every report this committee ever filed, in period order
    const all = post(`committee-reports-${code}`, 'publicreports/state', { pageIndex: 1, pageSize: 1000, filters: [{ columnProp: 'committeeCode', filter: code }] }).results.filter(r => r.committeeCode === code);
    const reps = all.filter(r => +r.periodYear >= 2024).map(r => { const s = summary(get(ST, r.fileUrl)); const [a, b] = period(r.periodDescription, r.periodYear, s.due); return { r, s, start: a, end: b }; });
    const unknown = reps.filter(x => !x.end && +x.r.periodYear >= 2025);
    if (unknown.length) { notes.push(`${o.name}: period of "${unknown[0].r.periodDescription}" not determinable — left out`); continue; }
    const dated = reps.filter(x => x.end).sort((a, b) => a.end < b.end ? -1 : 1);
    for (let i = 0; i < dated.length; i++) if (!dated[i].start) dated[i].start = i ? addDays(dated[i - 1].end, 1) : null;
    const cyc = dated.filter(x => x.end >= '2025-01-01');
    if (!cyc.length) { notes.push(`${o.name}: no report ending in 2025-26`); continue; }
    // itemized Schedule A contributions to the committee (Board searchable database)
    const con = post(`contributions-${code}`, 'search/table', { transactionType: 'CON', transactionOption: 1, primaryCommitteeId: info.id, secondaryCommitteeId: null, dateFrom: '2000-01-01T00:00:00Z', dateTo: '2026-12-31T00:00:00Z', referenceOption: 0, filedOption: 0 })
      .map(c => ({ d: String(c.date).slice(0, 10), who: String(c.secondaryName || '').replace(/\s+/g, ' ').trim(), amt: Math.round(c.amount * 100) }));
    const first0 = cyc[0], last0 = cyc[cyc.length - 1];
    const from = first0.start && first0.start > '2025-01-01' ? first0.start : (first0.start || (con.filter(c => c.d <= first0.end).map(c => c.d).sort()[0] || first0.end));
    const to = last0.end;
    const tag = x => `${x.r.periodYear} ${x.r.periodDescription.trim()}`;
    let bad = false;
    for (let i = 0; i < cyc.length; i++) {
      const x = cyc[i], s = x.s;
      if (s.n !== 8) { bad = true; notes.push(`${o.name}: summary page of ${tag(x)} unreadable`); break; }
      checks.push({ who: o.id, what: `${tag(x)}: start + Sch A + F1 + H2 = stated sub-total`, ours: s.start + s.A + s.F1 + s.H2, official: s.sub });
      checks.push({ who: o.id, what: `${tag(x)}: sub-total - Sch B - F2 = stated ending cash`, ours: s.sub - s.B - s.F2, official: s.end });
      if (i) checks.push({ who: o.id, what: `${tag(x)}: starting cash = prior report ending cash`, ours: s.start, official: cyc[i - 1].s.end });
      // the searchable database lists both cash (Schedule A) and in-kind (Schedule E) contributions
      if (s.E == null) { bad = true; notes.push(`${o.name}: Schedule E total of ${tag(x)} unreadable`); break; }
      if (x.start) checks.push({ who: o.id, what: `${tag(x)}: itemized contributions ${x.start}..${x.end} = Sch A cash + Sch E in-kind totals`, ours: con.filter(c => c.d >= x.start && c.d <= x.end).reduce((a, c) => a + c.amt, 0), official: s.A + s.E });
    }
    if (bad) continue;
    const tot = {}; for (const c of con) if (c.d >= from && c.d <= to) { const k = c.who.toUpperCase(); (tot[k] = tot[k] || [c.who, 0])[1] += c.amt; }
    filers.push({
      name: o.name, office: o.office, district: o.district || null, party: o.party, committee: info.name.trim(), id: o.id, from, to,
      // raised = cash (Schedule A) + in-kind (Schedule E) contributions, as each report states them
      raised: cyc.reduce((a, x) => a + x.s.A + x.s.E, 0) / 100, spent: cyc.reduce((a, x) => a + x.s.B, 0) / 100, cash: last0.s.end / 100,
      top: Object.values(tot).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, v]) => [n, v / 100]),
      src: { url: last0.r.fileUrl, label: `IECDB DR-2, committee ${code}, ${tag(last0)}` },
    });
  }
  for (const n of notes) console.log('  note:', n);
  write(ST, {
    authority: 'Iowa Ethics and Campaign Disclosure Board',
    cycle: '2025–26',
    sources: [
      { label: 'IECDB Web Reporting System — filed DR-2 reports', url: 'https://webapp.iecdb.iowa.gov/publicReports' },
      { label: 'IECDB searchable campaign finance database (Schedule A contributions)', url: 'https://webapp.iecdb.iowa.gov/publicReports/searchable-database' },
    ],
    filers, checks,
  });
}
main();
