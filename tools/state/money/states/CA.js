'use strict';
// California: Secretary of State, Political Reform Division — CAL-ACCESS raw data export (dbwebexport.zip, every
// electronically filed and keyed campaign statement, rebuilt daily). Filers: every candidate-controlled committee whose
// Form 460 cover sheet names a candidate for a state office (the agency's "statewide" and "state district" office codes:
// GOV, LTG, SOS, CON, ATT, TRE, INS, SUP, SPM, SEN, ASM, BOE, PER, APP; cover office code blank/OTH → the office on the
// filing's candidate record, CVR2 entity CAO). Primarily formed and independent-expenditure committees (cover marks support/
// oppose) are not the candidate's own committees and are not included; Superior Court judges are listed by the agency
// among "City, County and Local Offices" and are not included.
// Cycles: California's two-year legislative sessions (LEGISLATIVE_SESSIONS_CD: Jan 1 odd year – Dec 31 even year),
// 2015–16 through 2025–26; each Form 460 counts in the session containing its period end date. One record per committee
// per session. Amendments: the latest AMEND_ID of each FILING_ID.
// Totals per Form 460 (SMRY_CD, column A = this period): line 5 total contributions received, line 11 total expenditures
// made, line 16 ending cash balance. raised/spent = sums over the session's reports, cash = line 16 of the latest report.
// contributors: every itemized receipt on Schedules A (monetary) and C (nonmonetary), summed by name + city/state as filed;
// payees: every itemized payment on Schedule E, summed by payee name. Memo entries (MEMO_CODE X) are detail of other
// entries and are not counted (FPPC Form 460 instructions).
// Checks per report: sum of non-memo Schedule A records = Schedule A summary line 1 (itemized monetary contributions);
// sum of non-memo Schedule E records = Schedule E summary line 1 (itemized payments); a committee's report periods in a
// session do not overlap.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'CA';
const ZIP_URL = 'https://campaignfinance.cdn.sos.ca.gov/dbwebexport.zip';
const RAW_PAGE = 'https://www.sos.ca.gov/campaign-lobbying/cal-access-resources/raw-data-campaign-finance-and-lobbying-activity';
const DETAIL = id => `https://cal-access.sos.ca.gov/Campaign/Committees/Detail.aspx?id=${id}`;
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST = 2015, LAST = 2025; // session start years: 2015–16 … 2025–26
// CAL format 2.01, "Office codes used on forms & schedules" (statewide + state district offices)
const STATE_OFFICE = { GOV: 'Governor', LTG: 'Lieutenant Governor', SOS: 'Secretary of State', CON: 'State Controller', ATT: 'Attorney General', TRE: 'State Treasurer',
  INS: 'Insurance Commissioner', SUP: 'Superintendent of Public Instruction', SPM: 'Supreme Court Justice', SEN: 'State Senator', ASM: 'State Assembly Person',
  BOE: 'Board of Equalization Member', PER: 'Public Employees Retirement System', APP: 'State Appellate Court Justice' };
const DISTRICTED = /^(SEN|ASM|BOE)$/;
const OFFICE = { upper: 'SEN', lower: 'ASM', Governor: 'GOV', 'Lieutenant Governor': 'LTG', 'Secretary of State': 'SOS', 'State Controller': 'CON', 'Attorney General': 'ATT',
  'State Treasurer': 'TRE', 'Insurance Commissioner': 'INS', 'Superintendent of Public Instruction': 'SUP' };
const TABLES = ['CVR_CAMPAIGN_DISCLOSURE_CD', 'CVR2_CAMPAIGN_DISCLOSURE_CD', 'SMRY_CD', 'RCPT_CD', 'EXPN_CD', 'LEGISLATIVE_SESSIONS_CD'];

const cents = n => Math.round(n * 100);
const money = c => c / 100;
const ws = s => String(s || '').replace(/\s+/g, ' ').trim();
// the export is Windows-1252; a few filers' text arrives as UTF-8 read byte by byte ("LimÃ³n"): re-decode those
const fix = s => /[ÃÂ][\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s;
const fold = s => fix(String(s || '')).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const date = s => { const m = /^(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const distNorm = d => { d = ws(d); return /^\d+$/.test(d) && +d > 0 ? String(+d) : null; };
const person = (f, l, t, s) => fix(ws([t, f, l, s].filter(x => ws(x)).join(' ')));

// stream a tab-separated table; a record whose text fields carry line breaks arrives over several lines and is rejoined
async function eachRow(f, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(f, 'latin1'), crlfDelay: Infinity });
  let h = null, n = 0, buf = null, joined = 0, bad = 0;
  for await (const line of rl) {
    if (!h) { h = Object.fromEntries(line.split('\t').map((k, i) => [k.trim(), i])); n = line.split('\t').length; continue; }
    let r = line.split('\t');
    if (buf) { const last = buf.pop(); r = [...buf, last + ' ' + r[0], ...r.slice(1)]; buf = null; joined++; }
    if (r.length < n) { buf = r; continue; }
    if (r.length > n) { bad++; continue; }
    fn(r, h);
  }
  return { joined, bad };
}

async function main() {
  const zip = L.get(ST, ZIP_URL);
  const dir = path.join(path.dirname(zip), 'x');
  const want = TABLES.map(t => `CalAccess/DATA/${t}.TSV`).filter(m => !fs.existsSync(path.join(dir, m)));
  if (want.length) { fs.mkdirSync(dir, { recursive: true }); execFileSync('tar.exe', ['-xf', zip, '-C', dir, ...want], { windowsHide: true }); }
  const T = t => path.join(dir, 'CalAccess/DATA', t + '.TSV');
  const exportDate = fs.statSync(zip).mtime.toISOString().slice(0, 10);
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const parse = {};

  // 1. sessions as the agency defines them
  const sessions = [];
  await eachRow(T('LEGISLATIVE_SESSIONS_CD'), (r, h) => { const y = +r[h.SESSION_ID]; if (y >= FIRST && y <= LAST) sessions.push({ y, from: date(r[h.BEGIN_DATE]), to: date(r[h.END_DATE]) }); });
  const sessionOf = d => sessions.find(s => d >= s.from && d <= s.to);
  const label = s => `${s.y}–${String(s.y + 1).slice(2)} session (${s.from} – ${s.to})`;

  // 2. Form 460 cover sheets, latest amendment of each filing, period ending in a session 2015–16 … 2025–26
  const cvr = new Map();
  parse.cvr = await eachRow(T('CVR_CAMPAIGN_DISCLOSURE_CD'), (r, h) => {
    if (r[h.FORM_TYPE] !== 'F460') return;
    const thru = date(r[h.THRU_DATE]); if (!thru || !sessionOf(thru)) return;
    const id = r[h.FILING_ID], a = +r[h.AMEND_ID], x = cvr.get(id); if (x && x.a >= a) return;
    cvr.set(id, { id, a, filer: ws(r[h.FILER_ID]), cname: fix(ws(r[h.FILER_NAML])), from: date(r[h.FROM_DATE]), thru, rpt: date(r[h.RPT_DATE]), stmt: ws(r[h.STMT_TYPE]),
      type: ws(r[h.CMTTE_TYPE]), supopp: ws(r[h.SUP_OPP_CD]), off: ws(r[h.OFFICE_CD]).toUpperCase(), offDscr: ws(r[h.OFFIC_DSCR]), dist: ws(r[h.DIST_NO]),
      cand: person(r[h.CAND_NAMF], r[h.CAND_NAML], '', r[h.CAND_NAMS]), last: fold(r[h.CAND_NAML]), first: fold(r[h.CAND_NAMF]) });
  });
  // candidate record on the filing's second cover page (used when the cover's own office code is blank or OTH)
  parse.cvr2 = await eachRow(T('CVR2_CAMPAIGN_DISCLOSURE_CD'), (r, h) => {
    const x = cvr.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a || r[h.ENTITY_CD] !== 'CAO' || x.cvr2) return;
    const off = ws(r[h.OFFICE_CD]).toUpperCase(); if (!STATE_OFFICE[off]) return;
    x.cvr2 = { off, dist: ws(r[h.DIST_NO]), cand: person(r[h.ENTY_NAMF], r[h.ENTY_NAML], '', r[h.ENTY_NAMS]), last: fold(r[h.ENTY_NAML]), first: fold(r[h.ENTY_NAMF]) };
  });
  // candidate-controlled committees for a state office
  const reports = new Map();
  for (const x of cvr.values()) {
    if (x.type === 'P' || x.supopp) continue;
    let off = x.off, dist = x.dist, cand = x.cand, last = x.last, first = x.first;
    if (!STATE_OFFICE[off] && x.cvr2) ({ off, dist } = x.cvr2), x.cand || ({ cand, last, first } = x.cvr2);
    if (!STATE_OFFICE[off] || !last || last === 'NA') continue;
    Object.assign(x, { off, d: DISTRICTED.test(off) ? distNorm(dist) : null, cand, last, first, item: 0, itemE: 0 });
    reports.set(x.id, x);
  }
  cvr.clear();
  console.log('state-office candidate committee reports', reports.size, parse);

  // 3. summary page and schedule summaries of those reports
  parse.smry = await eachRow(T('SMRY_CD'), (r, h) => {
    const x = reports.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a) return;
    const ft = r[h.FORM_TYPE], li = r[h.LINE_ITEM], v = r[h.AMOUNT_A] === '' ? null : cents(L.num(r[h.AMOUNT_A]));
    if (ft === 'F460') { if (li === '5') x.raised = v; else if (li === '11') x.spent = v; else if (li === '16') x.cash = v; }
    else if (ft === 'A' && li === '1') x.statedA = v; else if (ft === 'E' && li === '1') x.statedE = v;
  });

  // 4. groups: committee × session
  const groups = new Map();
  for (const x of reports.values()) {
    const s = sessionOf(x.thru), k = x.filer + '|' + s.y;
    let g = groups.get(k); if (!g) { g = { filer: x.filer, s, reps: [], con: new Map(), exp: new Map() }; groups.set(k, g); }
    g.reps.push(x); x.g = g;
  }

  // 5. itemized receipts (Schedules A, C) and payments (Schedule E)
  let rowsA = 0, rowsC = 0, rowsE = 0, memo = 0;
  parse.rcpt = await eachRow(T('RCPT_CD'), (r, h) => {
    const x = reports.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a) return;
    const ft = r[h.FORM_TYPE]; if (ft !== 'A' && ft !== 'C') return;
    if (ws(r[h.MEMO_CODE]).toUpperCase() === 'X') { memo++; return; }
    const amt = cents(L.num(r[h.AMOUNT]) || 0);
    if (ft === 'A') { x.item += amt; rowsA++; } else rowsC++;
    const nm = r[h.ENTITY_CD] === 'IND' ? person(r[h.CTRIB_NAMF], r[h.CTRIB_NAML], r[h.CTRIB_NAMT], r[h.CTRIB_NAMS]) : fix(ws([r[h.CTRIB_NAML], r[h.CTRIB_NAMF]].filter(z => ws(z)).join(' ')));
    const place = [fix(ws(r[h.CTRIB_CITY])), ws(r[h.CTRIB_ST])].filter(Boolean).join(', ');
    const work = [fix(ws(r[h.CTRIB_EMP])), fix(ws(r[h.CTRIB_OCC]))].filter(Boolean).join(' / ');
    const k = nm.toUpperCase() + '|' + place.toUpperCase();
    let e = x.g.con.get(k); if (!e) { e = [nm, 0, 0, place, '']; x.g.con.set(k, e); }
    e[1] += amt; e[2]++; if (work) e[4] = work;
  });
  parse.expn = await eachRow(T('EXPN_CD'), (r, h) => {
    const x = reports.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a || r[h.FORM_TYPE] !== 'E') return;
    if (ws(r[h.MEMO_CODE]).toUpperCase() === 'X') { memo++; return; }
    const amt = cents(L.num(r[h.AMOUNT]) || 0); x.itemE += amt; rowsE++;
    const nm = r[h.ENTITY_CD] === 'IND' ? person(r[h.PAYEE_NAMF], r[h.PAYEE_NAML], r[h.PAYEE_NAMT], r[h.PAYEE_NAMS]) : fix(ws([r[h.PAYEE_NAML], r[h.PAYEE_NAMF]].filter(z => ws(z)).join(' ')));
    const purpose = [ws(r[h.EXPN_CODE]), fix(ws(r[h.EXPN_DSCR]))].filter(Boolean).join(' — ');
    const k = nm.toUpperCase();
    let e = x.g.exp.get(k); if (!e) { e = [nm, 0, 0, purpose, -Infinity]; x.g.exp.set(k, e); }
    e[1] += amt; e[2]++; if (amt > e[4]) { e[4] = amt; e[3] = purpose; } // purpose of the largest payment
  });
  console.log('Schedule A rows', rowsA, 'Schedule C rows', rowsC, 'Schedule E rows', rowsE, 'memo entries not counted', memo, parse);

  // 6. officeholder links: roster office (+ district) and surname; when several candidates share them, first name too
  const linkOf = new Map(), unmatched = [];
  for (const p of roster) {
    const code = OFFICE[p.office]; if (!code) { unmatched.push(`${p.name} (office ${p.office})`); continue; }
    const words = fold(p.name.replace(/,.*$/, '').replace(/\b(Jr|Sr|II|III|IV)\b\.?/g, '')).split(' ');
    const lastTok = words[words.length - 1], firstTok = words[0];
    const cands = [...groups.values()].filter(g => { const x = g.reps[0]; return x.off === code && (!DISTRICTED.test(code) || g.reps.some(r => r.d === String(Number(p.district)))) && g.reps.some(r => r.last.split(' ').includes(lastTok) || r.last.replace(/ /g, '') === words.slice(1).join('')); });
    const people = new Set(cands.map(g => g.reps[g.reps.length - 1].first.split(' ')[0]));
    const pick = people.size > 1 ? cands.filter(g => g.reps.some(r => r.first.split(' ').includes(firstTok))) : cands;
    if (pick.length) for (const g of pick) linkOf.set(g, p); else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${cands.length} committee-sessions, ${people.size} first names)`);
  }

  // 7. filer records + checks
  const filers = [], checks = [];
  let linked = 0, contribRows = 0, payeeRows = 0, nullTotals = 0;
  const linkedPeople = new Set();
  for (const g of [...groups.values()].sort((a, b) => a.s.y - b.s.y || a.filer.localeCompare(b.filer))) {
    g.reps.sort((a, b) => a.from.localeCompare(b.from) || a.thru.localeCompare(b.thru));
    const latest = g.reps.reduce((m, r) => (r.thru > m.thru || (r.thru === m.thru && r.rpt > m.rpt)) ? r : m, g.reps[0]);
    const p = linkOf.get(g), cyc = label(g.s);
    const id = p && latest.off === OFFICE[p.office] && (!DISTRICTED.test(latest.off) || g.reps.some(r => r.d === String(Number(p.district)))) ? p.id : null;
    if (id) { linked++; linkedPeople.add(id); }
    const name = latest.cand || latest.cvr2?.cand;
    const committee = `${latest.cname} (CAL-ACCESS filer ID ${g.filer})`;
    const who = id || name;
    const chk = (what, ours, official) => checks.push({ who, cycle: cyc, committee, what, ours, official });
    let overlap = 0; for (let i = 1; i < g.reps.length; i++) if (g.reps[i].from <= g.reps[i - 1].thru) overlap++;
    chk(`${cyc}: committee ${g.filer} Form 460 report periods do not overlap`, overlap, 0);
    for (const r of g.reps) {
      const tag = `${cyc}: Form 460 filing ${r.id}${r.a ? ' amendment ' + r.a : ''} (${r.from} – ${r.thru})`;
      if (r.statedA != null) chk(`${tag} itemized monetary contributions (Schedule A records) = Schedule A summary line 1`, money(r.item), money(r.statedA));
      if (r.statedE != null) chk(`${tag} itemized payments (Schedule E records) = Schedule E summary line 1`, money(r.itemE), money(r.statedE));
    }
    const sum = k => g.reps.some(r => r[k] == null) ? null : money(g.reps.reduce((s, r) => s + r[k], 0));
    const raised = sum('raised'), spent = sum('spent');
    if (raised == null) nullTotals++;
    const conE = [...g.con.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const contributors = conE.map(e => [e[0], money(e[1]), e[2], e[3], e[4]]);
    const top = conE.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], money(e[1])]);
    const payees = [...g.exp.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], money(e[1]), e[2], e[3]]);
    g.con = g.exp = null;
    contribRows += contributors.length; payeeRows += payees.length;
    filers.push({ name, office: STATE_OFFICE[latest.off], district: latest.d, party: id ? p.party : null, committee, id, cycle: cyc,
      from: g.reps[0].from, to: latest.thru, raised, spent, cash: latest.cash == null ? null : money(latest.cash),
      top, contributors, payees, reports: g.reps.length,
      src: { url: DETAIL(g.filer), label: `California Secretary of State, CAL-ACCESS committee ${g.filer}` } });
  }
  if (unmatched.length) console.log('roster not linked:', unmatched.join('; '));
  console.log('records', filers.length, 'linked records', linked, 'officeholders linked', linkedPeople.size, '/', roster.length, 'records with a report stating no totals', nullTotals, 'contributor rows', contribRows, 'payee rows', payeeRows);
  L.write(ST, { authority: 'California Secretary of State (Political Reform Division, CAL-ACCESS)',
    cycle: `California two-year legislative sessions (Jan 1 odd year – Dec 31 even year), ${FIRST}–${String(FIRST + 1).slice(2)} through ${LAST}–${String(LAST + 1).slice(2)}; each Form 460 counts in the session containing its period end date.`,
    sources: [{ label: `CAL-ACCESS raw data export (dbwebexport.zip, downloaded ${exportDate})`, url: RAW_PAGE }],
    filers, checks,
    notes: ['Filers: every candidate-controlled committee whose Form 460 cover names a candidate for a state office (Governor, Lieutenant Governor, Secretary of State, Controller, Attorney General, Treasurer, Insurance Commissioner, Superintendent of Public Instruction, Supreme Court, appellate courts, State Senate, Assembly, Board of Equalization, Public Employees\' Retirement System board), including officeholder accounts and candidate-controlled ballot measure committees. Office and district are as filed on the committee\'s latest report in the session.',
      'raised: sum of Form 460 summary line 5 (total contributions received) over the session\'s reports; spent: sum of line 11 (total expenditures made); cash: line 16 (ending cash balance) of the latest report. Amended reports replace the original. Where a committee filed separate reports whose periods overlap, every report is counted as filed and the overlap is shown as a discrepancy on that committee.',
      'contributors: every itemized contribution on Schedule A (monetary) and Schedule C (nonmonetary), summed by name + city/state as filed. payees: every itemized payment on Schedule E, summed by payee; purpose = expense code and description of the largest payment. Memo entries are not counted.',
      'Party is not stated on CAL-ACCESS campaign statements; it is shown only for linked officeholders.'] });
}
main().catch(e => { console.error(e); process.exit(1); });
