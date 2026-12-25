'use strict';
// California: Secretary of State, Political Reform Division — CAL-ACCESS raw data export (dbwebexport.zip, every
// electronically filed and keyed campaign statement, rebuilt daily).
// Filers: every committee and filer the export publishes, one record per filer per session:
//  - candidate committees: Form 460 committees whose cover names a candidate for a state office (agency office codes GOV, LTG,
//    SOS, CON, ATT, TRE, INS, SUP, SPM, SEN, ASM, BOE, PER, APP; cover office code blank/OTH → the office on the filing's candidate
//    record, CVR2 entity CAO) and, marked local, Form 460 candidate-controlled committees (cover committee type C) for every
//    city, county and local office code (ASR, BED, BSU, CAT, CCB, CCM, COU, CSU, CTR, DAT, MAY, PDR, PLN, SHC, SCJ, TRS, OTH);
//  - every other committee that files campaign statements: general purpose, primarily formed candidate/officeholder, ballot
//    measure and independent-expenditure recipient committees (Forms 460 and 450), major donor and independent expenditure
//    committees (Form 461), slate mailer organizations (Form 401), and committees whose only filings are Forms 425, 465, 496,
//    497 or 498;
//  - every committee, major donor, slate mailer organization, ballot measure proponent, proposition and initiative registered
//    with the agency (FILER_TO_FILER_TYPE_CD, filer types 16, 10, 12, 14, 17, 19, 101) in a session in which it filed no
//    campaign statement in the export.
// Cycles: California's two-year legislative sessions (LEGISLATIVE_SESSIONS_CD: Jan 1 odd year – Dec 31 even year),
// 2015–16 through 2027–28 (the registry's latest session); each statement counts in the session containing its period end date (filing date for the late
// reports). One record per committee per session. Amendments: the latest AMEND_ID of each FILING_ID.
// Totals, as the statements state them (SMRY_CD, column A = this period):
//   Form 460: line 5 total contributions received, line 11 total expenditures made, line 16 ending cash balance
//   Form 450: lines 7 + 8 contributions received (monetary + nonmonetary), line 3 expenditures made, line 15 ending cash
//   Form 461: line 3 total expenditures and contributions made
//   Form 401: line 1 total payments received, line 2 total payments made
// raised/spent = sums over the session's reports, cash = ending cash balance of the latest report. A committee whose only filings
// are late reports (496, 497, 498, 465) states no totals; its raised/spent are the sums of its itemized records (basis 'itemized
// records') and its late-report rows are listed; for every other committee the late reports are re-reported on its regular
// statements and are not listed again.
// contributors: itemized receipts (Form 460 Schedules A and C, Form 401 Schedule A payments received, Form 496 contributions
// received, Form 497 late contributions received, Form 498 late payments received) summed by name + city/state as filed;
// payees: itemized payments (Form 460 Schedule E, Form 450 and 461 Part 5, Form 465 Part 3, Form 401 Schedule B, Form 497
// late contributions made) summed by payee name. Memo entries (MEMO_CODE X) are detail of other entries and are not counted.
// Checks per report: sum of non-memo Schedule A records = Schedule A summary line 1; sum of non-memo Schedule E records =
// Schedule E summary line 1; Form 450 / 461 Part 5 records = summary line 1; Form 401 Schedule A / B records = their summary
// line 1; a committee's Form 460/450 report periods in a session do not overlap.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zl = require('zlib');
const readline = require('readline');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'CA';
const ZIP_URL = 'https://campaignfinance.cdn.sos.ca.gov/dbwebexport.zip';
const RAW_PAGE = 'https://www.sos.ca.gov/campaign-lobbying/cal-access-resources/raw-data-campaign-finance-and-lobbying-activity';
const DETAIL = id => `https://cal-access.sos.ca.gov/Campaign/Committees/Detail.aspx?id=${id}`;
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST = 2015, LAST = 2027; // session start years: 2015–16 … 2027–28 (the registry lists committees registered for the 2027–28 session)
// sessions are read in groups so the contributor lists of one group are in memory at a time
const CHUNKS = [[2015, 2017], [2019, 2021], [2023, 2025, 2027]];
// CAL format 2.01, "Office codes used on forms & schedules"
const STATE_OFFICE = { GOV: 'Governor', LTG: 'Lieutenant Governor', SOS: 'Secretary of State', CON: 'State Controller', ATT: 'Attorney General', TRE: 'State Treasurer',
  INS: 'Insurance Commissioner', SUP: 'Superintendent of Public Instruction', SPM: 'Supreme Court Justice', SEN: 'State Senator', ASM: 'State Assembly Person',
  BOE: 'Board of Equalization Member', PER: 'Public Employees Retirement System', APP: 'State Appellate Court Justice' };
const LOCAL_OFFICE = { ASR: 'Assessor', BED: 'Board of Education', BSU: 'Board of Supervisors', CAT: 'City Attorney', CCB: 'Community College Board', CCM: 'City Council Member',
  COU: 'County Counsel', CSU: 'County Supervisor', CTR: 'Local Controller', DAT: 'District Attorney', MAY: 'Mayor', PDR: 'Public Defender', PLN: 'Planning Commissioner',
  SHC: 'Sheriff-Coroner', SCJ: 'Superior Court Judge', TRS: 'Local Treasurer', OTH: 'Other' };
const DISTRICTED = /^(SEN|ASM|BOE)$/;
const OFFICE = { upper: 'SEN', lower: 'ASM', Governor: 'GOV', 'Lieutenant Governor': 'LTG', 'Secretary of State': 'SOS', 'State Controller': 'CON', 'Attorney General': 'ATT',
  'State Treasurer': 'TRE', 'Insurance Commissioner': 'INS', 'Superintendent of Public Instruction': 'SUP' };
// committee-type labels as the agency publishes them: CAL format 2.01 cover page field Cmtte_Type and Entity_Cd; FILER_TYPES_CD
const CMTTE = { C: 'Candidate/Officeholder Controlled Committee', P: 'Candidate/Officeholder Primarily Formed Committee', B: 'Ballot Measure Committee', G: 'General Purpose Committee' };
const ENTITY = { RCP: 'Recipient Committee', CTL: 'Controlled Committee', BMC: 'Ballot Measure Committee', MDI: 'Major Donor/Independent Expenditure Committee',
  SMO: 'Slate Mailer Organization', CAO: 'Candidate/Officeholder' };
const FTYPE = { 16: 'Recipient Committee', 10: 'Major Donor/Independent Expenditure Committee', 12: 'Slate Mailer Organization', 14: 'Proponent', 17: 'Proposition', 19: 'Initiative', 101: 'Individual', 8: 'Candidate/Officeholder' };
const FTYPE_ORDER = [16, 10, 12, 19, 17, 14, 101, 8];
const MAIN = new Set(['F460', 'F450', 'F461', 'F401']), KINDS = new Set(['F460', 'F450', 'F461', 'F401', 'F425', 'F465', 'F496', 'F497', 'F498']);
// every campaign-side form in the agency's filing index (FILER_FILINGS_CD.FORM_ID): statements, registrations and terminations, candidate intention statements
const CAMP_FORMS = new Set([...KINDS, 'F400', 'F402', 'F405', 'F410', 'F410 AT', 'F410AT', 'F410ATR', 'F415', 'F416', 'F470', 'F470S', 'F495', 'F501', 'F502', 'F511', 'E530']);
const LOCAL_CATS = new Set(['LOCAL', 'COUNTY', 'MULTI-COUNTY', 'CITY', 'SUPERIOR COURT JUDGE']); // LOOKUP_CODES_CD 40500, jurisdictions-category types
// agency race/office codes (LOOKUP_CODES_CD 30000) in the labels the committee records use for the same offices
const RACE_LABEL = { 'LIEUTENANT GOVERNOR': 'Lieutenant Governor', GOVERNOR: 'Governor', 'SECRETARY OF STATE': 'Secretary of State', CONTROLLER: 'State Controller', TREASURER: 'State Treasurer',
  'ATTORNEY GENERAL': 'Attorney General', 'SUPERINTENDENT OF PUBLIC INSTRUCTION': 'Superintendent of Public Instruction', 'MEMBER BOARD OF EQUALIZATION': 'Board of Equalization Member',
  'STATE SENATE': 'State Senator', ASSEMBLY: 'State Assembly Person', 'INSURANCE COMMISSIONER': 'Insurance Commissioner', 'SUPREME COURT JUDGE': 'Supreme Court Justice',
  'APPELLATE COURT JUDGE': 'State Appellate Court Justice', 'PUBLIC EMPLOYEES RETIREMENT BOARD': 'Public Employees Retirement System' };
const SMALL = new Set(['of', 'and', 'the', 'at', 'for']);
const title = s => ws(s).toLowerCase().split(' ').map((w, i) => i && SMALL.has(w) ? w : w.replace(/(^|[\/(-])([a-z])/g, (m, a, c) => a + c.toUpperCase())).join(' ');
const CTRIB_KIND = { IND: 'individual', COM: 'committee', RCP: 'committee', SCC: 'committee', PTY: 'party', SLF: 'self' };
const TABLES = ['CVR_CAMPAIGN_DISCLOSURE_CD', 'CVR2_CAMPAIGN_DISCLOSURE_CD', 'SMRY_CD', 'RCPT_CD', 'EXPN_CD', 'LEGISLATIVE_SESSIONS_CD', 'S401_CD', 'S497_CD', 'S498_CD',
  'FILER_TO_FILER_TYPE_CD', 'FILERNAME_CD', 'FILER_XREF_CD', 'FILER_FILINGS_CD', 'LOOKUP_CODES_CD', 'NAMES_CD', 'F501_502_CD', 'FILER_LINKS_CD'];

const cents = n => Math.round(n * 100);
const money = c => c / 100;
const ws = s => String(s || '').replace(/\s+/g, ' ').trim();
// the export is Windows-1252; a few filers' text arrives as UTF-8 read byte by byte ("LimÃ³n"): re-decode those
const fix = s => /[ÃÂ][\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s;
const fold = s => fix(String(s || '')).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const date = s => { const m = /^(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const distNorm = d => { d = ws(d); return /^\d+$/.test(d) && +d > 0 ? String(+d) : null; };
const person = (f, l, t, s) => fix(ws([t, f, l, s].filter(x => ws(x)).join(' ')));
const tabs = s => { let n = 0; for (let i = s.indexOf('\t'); i >= 0; i = s.indexOf('\t', i + 1)) n++; return n; };

// stream a tab-separated table; a record whose text fields carry line breaks arrives over several lines and is rejoined.
// pre(firstField) lets a caller skip the records of other filings without splitting them.
async function eachRow(f, fn, pre) {
  const rl = readline.createInterface({ input: fs.createReadStream(f, 'latin1'), crlfDelay: Infinity });
  let h = null, n = 0, buf = null, joined = 0, bad = 0, skipAcc = -1;
  for await (const line of rl) {
    if (!h) { h = Object.fromEntries(line.split('\t').map((k, i) => [k.trim(), i])); n = line.split('\t').length; continue; }
    if (skipAcc >= 0) { skipAcc += tabs(line); if (skipAcc >= n - 1) skipAcc = -1; continue; }
    if (!buf && pre) {
      const e = line.indexOf('\t');
      if (!pre(e < 0 ? line : line.slice(0, e))) { const t = tabs(line); if (t < n - 1) skipAcc = t; continue; }
    }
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
  const sessionOf = d => d && sessions.find(s => d >= s.from && d <= s.to);
  const label = s => `${s.y}–${String(s.y + 1).slice(2)} session (${s.from} – ${s.to})`;

  // the agency's identity cross-reference (FILER_XREF_CD): older statements carry a legacy filer ID, the committee's current filer ID is the one the agency lists
  const canonMap = new Map();
  await eachRow(T('FILER_XREF_CD'), (r, h) => { const x = ws(r[h.XREF_ID]), f = ws(r[h.FILER_ID]); if (x && x !== f && !canonMap.has(x)) canonMap.set(x, f); });
  const canon = id => canonMap.get(id) || id;

  // 2. cover sheets of every campaign statement, latest amendment of each filing, period ending in a session 2015–16 … 2025–26
  const cvr = new Map(), coverIds = new Map(); // filing ID -> the committee-session its cover sheet is counted in
  parse.cvr = await eachRow(T('CVR_CAMPAIGN_DISCLOSURE_CD'), (r, h) => {
    const kind = r[h.FORM_TYPE]; if (!KINDS.has(kind)) return;
    const thru = date(r[h.THRU_DATE]) || date(r[h.RPT_DATE]); if (!sessionOf(thru)) return;
    const id = r[h.FILING_ID], a = +r[h.AMEND_ID], x = cvr.get(id); if (x && x.a >= a) return;
    cvr.set(id, { id, a, kind, late: !MAIN.has(kind), filer: canon(ws(r[h.FILER_ID])), cname: fix(ws(r[h.FILER_NAML])), pname: person(r[h.FILER_NAMF], r[h.FILER_NAML], r[h.FILER_NAMT], r[h.FILER_NAMS]),
      from: date(r[h.FROM_DATE]) || thru, thru, rpt: date(r[h.RPT_DATE]) || '', stmt: ws(r[h.STMT_TYPE]),
      ent: ws(r[h.ENTITY_CD]).toUpperCase(), type: ws(r[h.CMTTE_TYPE]).toUpperCase(), supopp: ws(r[h.SUP_OPP_CD]), off: ws(r[h.OFFICE_CD]).toUpperCase(), offDscr: ws(r[h.OFFIC_DSCR]),
      juris: ws(r[h.JURIS_CD]).toUpperCase(), jdscr: fix(ws(r[h.JURIS_DSCR])), dist: ws(r[h.DIST_NO]),
      cand: person(r[h.CAND_NAMF], r[h.CAND_NAML], '', r[h.CAND_NAMS]), last: fold(r[h.CAND_NAML]), first: fold(r[h.CAND_NAMF]),
      item: 0, itemE: 0, raised: ['F460', 'F450', 'F401'].includes(kind) ? null : undefined, spent: ['F460', 'F450', 'F461', 'F401'].includes(kind) ? null : undefined,
      cash: kind === 'F460' || kind === 'F450' ? null : undefined });
  });
  // candidate record on the filing's second cover page (used when the cover's own office code is blank or OTH)
  parse.cvr2 = await eachRow(T('CVR2_CAMPAIGN_DISCLOSURE_CD'), (r, h) => {
    const x = cvr.get(r[h.FILING_ID]); if (!x || x.kind !== 'F460' || +r[h.AMEND_ID] !== x.a || r[h.ENTITY_CD] !== 'CAO' || x.cvr2) return;
    const off = ws(r[h.OFFICE_CD]).toUpperCase(); if (!STATE_OFFICE[off]) return;
    x.cvr2 = { off, dist: ws(r[h.DIST_NO]), cand: person(r[h.ENTY_NAMF], r[h.ENTY_NAML], '', r[h.ENTY_NAMS]), last: fold(r[h.ENTY_NAML]), first: fold(r[h.ENTY_NAMF]) };
  });

  // 3. which reports name a candidate: state offices (any committee type but primarily formed, not support/oppose, as before) and local offices (candidate-controlled)
  for (const x of cvr.values()) {
    if (x.kind !== 'F460' || x.supopp) continue;
    let off = x.off, dist = x.dist, cand = x.cand, last = x.last, first = x.first;
    if (x.type !== 'P') {
      if (!STATE_OFFICE[off] && x.cvr2) ({ off, dist } = x.cvr2), x.cand || ({ cand, last, first } = x.cvr2);
      if (STATE_OFFICE[off] && last && last !== 'NA') { Object.assign(x, { off, d: DISTRICTED.test(off) ? distNorm(dist) : null, cand, last, first, cq: 'state' }); continue; }
    }
    if (x.type === 'C' && x.off && !STATE_OFFICE[x.off] && x.last && x.last !== 'NA') Object.assign(x, { d: distNorm(x.dist), cq: 'local' });
  }

  // 4. groups: committee × session
  const groups = new Map();
  for (const x of cvr.values()) {
    const s = sessionOf(x.thru), k = x.filer + '|' + s.y;
    let g = groups.get(k); if (!g) { g = { filer: x.filer, s, reps: [] }; groups.set(k, g); }
    g.reps.push(x); x.g = g;
  }
  for (const [id, x] of cvr) coverIds.set(id, x.filer + '|' + sessionOf(x.thru).y);
  cvr.clear();
  let lateOnly = 0;
  for (const g of groups.values()) {
    g.late = g.reps.every(r => r.late); if (g.late) lateOnly++;
    if (!g.late) g.reps = g.reps.filter(r => !r.late);
    g.sr = g.reps.filter(r => r.cq === 'state'); g.lr = g.reps.filter(r => r.cq === 'local');
  }
  const byId = new Map();
  for (const g of groups.values()) for (const x of g.reps) byId.set(x.id, x);
  console.log('committee-sessions with statements', groups.size, '(late reports only:', lateOnly + ')', 'reports', byId.size, parse);

  // 5. summary page and schedule summaries
  parse.smry = await eachRow(T('SMRY_CD'), (r, h) => {
    const x = byId.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a) return;
    const ft = r[h.FORM_TYPE], li = r[h.LINE_ITEM], v = r[h.AMOUNT_A] === '' ? null : cents(L.num(r[h.AMOUNT_A]));
    if (x.kind === 'F460') {
      if (ft === 'F460') { if (li === '5') x.raised = v; else if (li === '11') x.spent = v; else if (li === '16') x.cash = v; }
      else if (ft === 'A' && li === '1') x.statedA = v; else if (ft === 'E' && li === '1') x.statedE = v;
    } else if (x.kind === 'F450' && ft === 'F450') {
      if (li === '7') x.m7 = v; else if (li === '8') x.m8 = v; else if (li === '3') x.spent = v; else if (li === '15') x.cash = v; else if (li === '1') x.statedE = v;
    } else if (x.kind === 'F461' && ft === 'F461') {
      if (li === '3') x.spent = v; else if (li === '1') x.statedE = v;
    } else if (x.kind === 'F401') {
      if (ft === 'F401') { if (li === '1') x.raised = v; else if (li === '2') x.spent = v; }
      else if (ft === '401A' && li === '1') x.statedA = v; else if (ft === '401B' && li === '1') x.statedE = v;
    }
  }, id => byId.has(id));
  for (const x of byId.values()) if (x.kind === 'F450' && (x.m7 != null || x.m8 != null)) x.raised = (x.m7 || 0) + (x.m8 || 0);

  // 6. officeholder links: roster office (+ district) and surname; when several candidates share them, first name too
  const stateGroups = [...groups.values()].filter(g => g.sr.length);
  const linkOf = new Map(), unmatched = [];
  for (const p of roster) {
    const code = OFFICE[p.office]; if (!code) { unmatched.push(`${p.name} (office ${p.office})`); continue; }
    const words = fold(p.name.replace(/,.*$/, '').replace(/\b(Jr|Sr|II|III|IV)\b\.?/g, '')).split(' ');
    const lastTok = words[words.length - 1], firstTok = words[0];
    const cands = stateGroups.filter(g => { const x = g.sr[0]; return x.off === code && (!DISTRICTED.test(code) || g.sr.some(r => r.d === String(Number(p.district)))) && g.sr.some(r => r.last.split(' ').includes(lastTok) || r.last.replace(/ /g, '') === words.slice(1).join('')); });
    const people = new Set(cands.map(g => g.sr[g.sr.length - 1].first.split(' ')[0]));
    const pick = people.size > 1 ? cands.filter(g => g.sr.some(r => r.first.split(' ').includes(firstTok))) : cands;
    if (pick.length) for (const g of pick) linkOf.set(g, p); else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${cands.length} committee-sessions, ${people.size} first names)`);
  }

  // 7. registrations without a statement in the session (agency filer types 16, 10, 12, 14, 17, 19, 101 and 8, candidate/officeholder)
  // the agency's own code tables (LOOKUP_CODES_CD) decode race/office, party, category, sub-category and jurisdiction-category codes
  const LK = new Map();
  await eachRow(T('LOOKUP_CODES_CD'), (r, h) => { LK.set(r[h.CODE_TYPE] + '|' + r[h.CODE_ID], ws(r[h.CODE_DESC])); });
  const lk = (type, id) => { const v = LK.get(type + '|' + ws(id)); return v && v !== 'N/A' ? v : null; };
  const DISTRICTED_RACE = new Set(['STATE SENATE', 'ASSEMBLY', 'MEMBER BOARD OF EQUALIZATION']);
  // local when any of the registry's jurisdiction-category rows for the filer in the session is a local category
  const regLocal = e => !!(e && e.cats && [...e.cats].some(c => LOCAL_CATS.has(c)));
  const reg = new Map(), regTypes = {}, campFilers = new Set(), cand8 = new Set();
  await eachRow(T('FILER_TO_FILER_TYPE_CD'), (r, h) => {
    const ft = +r[h.FILER_TYPE]; if (!FTYPE[ft]) return;
    const fid = canon(ws(r[h.FILER_ID])); campFilers.add(fid); if (ft === 8) cand8.add(fid);
    const y = +r[h.SESSION_ID]; if (y < FIRST || y > LAST) return;
    const k = fid + '|' + y; let e = reg.get(k); if (!e) reg.set(k, e = { filer: fid, y, types: new Set(), eff: '' }); e.types.add(ft);
    // jurisdiction category, category, sub-category and (for candidates) race, party, district: from the latest-effective row
    const eff = date(r[h.EFFECT_DT]) || '';
    const cat = lk(40500, r[h.CATEGORY_TYPE]);
    if (cat) (e.cats || (e.cats = new Set())).add(cat);
    if (cat && eff >= (e.catEff || '')) { e.catType = cat; e.catEff = eff; }
    if (ft === 8) {
      const race = lk(30000, r[h.RACE]), party = lk(16000, r[h.PARTY_CD]), dist = lk(17000, r[h.DISTRICT_CD]);
      const o = e.c, nw = { race, party, dist };
      if (!o) e.c = { eff, ...nw };
      else if (eff >= o.eff) e.c = { eff, race: race || o.race, party: party || o.party, dist: dist || o.dist };
      else for (const q of ['race', 'party', 'dist']) o[q] = o[q] || nw[q];
    } else {
      const c1 = lk(40000, r[h.CATEGORY]), c2 = lk(40100, r[h.SUB_CATEGORY]);
      if (eff >= (e.subEff || '') && (c1 || c2)) { e.cat = c1; e.sub = c2; e.subEff = eff; }
    }
  });
  // candidate intention statements (Forms 501 / 502): the office a candidate/officeholder registrant states, by filing date
  const f501 = new Map();
  await eachRow(T('F501_502_CD'), (r, h) => {
    const fid = canon(ws(r[h.FILER_ID])); if (!cand8.has(fid)) return;
    const rpt = date(r[h.RPT_DATE]); if (!rpt || !sessionOf(rpt)) return;
    const code = lk(30000, r[h.OFFICE_CD]), dscr = fix(ws(r[h.OFFIC_DSCR]));
    if (!code && !dscr) return;
    const a = f501.get(fid) || f501.set(fid, []).get(fid);
    a.push({ rpt, office: code || dscr, dist: lk(17000, r[h.DISTRICT_CD]) || distNorm(r[h.DIST_NO]), agency: fix(ws(r[h.AGENCY_NAM])) || fix(ws(r[h.JURIS_DSCR])) || null, cat: lk(40500, r[h.JURIS_CD]) });
  });
  // a candidate's committees as the agency links them (link type 12011, candidate controls this committee)
  const controls = new Map();
  await eachRow(T('FILER_LINKS_CD'), (r, h) => {
    if (r[h.LINK_TYPE] !== '12011') return;
    const y = +r[h.SESSION_ID], a = canon(ws(r[h.FILER_ID_A])), b = canon(ws(r[h.FILER_ID_B])); if (y < FIRST || y > LAST || !cand8.has(a)) return;
    const k = a + '|' + y; (controls.get(k) || controls.set(k, new Set()).get(k)).add(b);
  });
  // the agency's filing index (FILER_FILINGS_CD): filings it lists whose cover sheet and schedules are not in the export. Each filing counts in the
  // session containing its period end date (as the statements do), else in the session the agency files it under.
  const idx = new Map(); let idxFilings = 0;
  await eachRow(T('FILER_FILINGS_CD'), (r, h) => {
    const form = r[h.FORM_ID], at = coverIds.get(r[h.FILING_ID]);
    const camp = CAMP_FORMS.has(form); if (!camp && !campFilers.has(canon(ws(r[h.FILER_ID])))) return;
    const fid = canon(ws(r[h.FILER_ID])), to = date(r[h.RPT_END]), filedY = +r[h.SESSION_ID], periodY = (sessionOf(to) || {}).y;
    // listed under the session the agency files it in and, when its period ends in another session, under that session as well
    for (const y of new Set([filedY, periodY])) {
      if (!(y >= FIRST && y <= LAST)) continue;
      const k = fid + '|' + y; if (at === k) continue; let e = idx.get(k); if (!e) idx.set(k, e = { filer: fid, y, forms: new Set(), rows: new Map(), camp: false });
      if (camp) e.camp = true;
      e.forms.add(form); const seq = +r[h.FILING_SEQUENCE] || 0, o = e.rows.get(r[h.FILING_ID]);
      if (!o || seq >= o.seq) e.rows.set(r[h.FILING_ID], { seq, filing: r[h.FILING_ID], form, from: date(r[h.RPT_START]), to, filed: date(r[h.FILING_DATE]) });
    }
  });
  const filingsOf = k => { const e = idx.get(k); return e ? [...e.rows.values()].sort((a, b) => (a.to || a.filed || '').localeCompare(b.to || b.filed || '') || a.filing - b.filing).map(({ seq, ...o }) => o) : null; };
  for (const e of idx.values()) idxFilings += e.rows.size;
  const stubs = new Map(), stubIds = new Set();
  for (const [k, e] of reg) { if (groups.has(k)) continue; stubs.set(k, e); stubIds.add(e.filer); }
  for (const g of groups.values()) if (!g.reps.some(r => r.pname || r.cname)) stubIds.add(g.filer);
  let indexOnly = 0;
  for (const [k, e] of idx) { if (groups.has(k) || (!e.camp && !reg.has(k))) continue; let s = stubs.get(k); if (!s) { s = { filer: e.filer, y: e.y, types: new Set() }; stubs.set(k, s); indexOnly++; } s.forms = e.forms; stubIds.add(e.filer); }
  const nameRows = new Map();
  await eachRow(T('FILERNAME_CD'), (r, h) => {
    if (!stubIds.has(r[h.FILER_ID])) return;
    const nm = person(r[h.NAMF], r[h.NAML], r[h.NAMT], r[h.NAMS]); if (!nm) return;
    const a = nameRows.get(r[h.FILER_ID]) || nameRows.set(r[h.FILER_ID], []).get(r[h.FILER_ID]);
    a.push({ eff: date(r[h.EFFECT_DT]) || '', nm, ft: ws(r[h.FILER_TYPE]).toUpperCase() });
  });
  // filers with no name row of their own: the agency's identity cross-reference (FILER_XREF_CD) names the filer record they were merged into
  const xref = new Map(), unnamed = new Set([...stubIds].filter(id => !nameRows.has(id)));
  if (unnamed.size) {
    await eachRow(T('FILER_XREF_CD'), (r, h) => { const x = ws(r[h.XREF_ID]); if (x && x !== '0') xref.set(r[h.FILER_ID], x); }, id => unnamed.has(id));
    const want = new Set(xref.values());
    await eachRow(T('FILERNAME_CD'), (r, h) => {
      if (!want.has(r[h.FILER_ID])) return;
      const nm = person(r[h.NAMF], r[h.NAML], r[h.NAMT], r[h.NAMS]); if (!nm) return;
      const a = nameRows.get(r[h.FILER_ID]) || nameRows.set(r[h.FILER_ID], []).get(r[h.FILER_ID]);
      a.push({ eff: date(r[h.EFFECT_DT]) || '', nm, ft: ws(r[h.FILER_TYPE]).toUpperCase() });
    });
    for (const id of unnamed) if (xref.has(id) && nameRows.has(xref.get(id))) nameRows.set(id, nameRows.get(xref.get(id)));
    // still unnamed: the agency's names table (NAMES_CD, keyed by filer ID)
    const left = new Set([...unnamed].filter(id => !nameRows.has(id)));
    if (left.size) await eachRow(T('NAMES_CD'), (r, h) => {
      const nm = person(r[h.NAMF], r[h.NAML], r[h.NAMT], r[h.NAMS]); if (!nm) return;
      const a = nameRows.get(r[h.NAMID]) || nameRows.set(r[h.NAMID], []).get(r[h.NAMID]);
      a.push({ eff: '', nm, ft: '' });
    }, id => left.has(id));
  }
  // the agency's own category and sub-category of a registered committee (LOOKUP_CODES_CD 40000, 40100)
  const subtype = re => [re.sub, re.cat].filter(Boolean).map(title).join(', ');
  const stubName = (e, s) => {
    const a = nameRows.get(e.filer); if (!a) return null;
    const rows = a.filter(z => !/^(TREASURER|LOBBYIST|EMPLOYER|CLIENT|FIRM)/.test(z.ft)); const use = rows.length ? rows : a;
    const upto = use.filter(z => z.eff <= s.to).sort((p, q) => q.eff.localeCompare(p.eff));
    return (upto[0] || use.sort((p, q) => p.eff.localeCompare(q.eff))[0]).nm;
  };
  for (const e of reg.values()) for (const t of e.types) regTypes[FTYPE[t]] = (regTypes[FTYPE[t]] || new Set()).add(e.filer);

  // output: gzip parts, like VA.js (header + {XX}.N.json.gz), staged then moved into place
  const DIRD = path.join(__dirname, '../data'); fs.mkdirSync(DIRD, { recursive: true });
  const stage = fs.mkdtempSync(path.join(process.env.CA_STAGE || os.tmpdir(), 'ca-money-'));
  let size = 0, pn = 0, cur = [], cl = 0;
  const writeGz = (file, strings) => { const fd = fs.openSync(file, 'w'); let buf = [], bl = 0; const flush = () => { if (!bl) return; const s = Buffer.from(buf.join(''), 'utf8'); size += s.length; fs.writeSync(fd, zl.gzipSync(s, { level: 6 })); buf = []; bl = 0; };
    for (const s of strings) { buf.push(s); bl += s.length; if (bl > 16e6) flush(); } flush(); fs.closeSync(fd); };
  const closePart = () => { if (!cur.length) return; pn++; writeGz(path.join(stage, `${ST}.${pn}.json.gz`), ['{"filers":[', ...cur.map((s, i) => (i ? ',' : '') + s), ']}']); cur = []; cl = 0; };
  const emit = f => { const s = JSON.stringify(f); cur.push(s); cl += s.length; if (cl > 120e6) closePart(); };

  // 8. per chunk of sessions: itemized receipts and payments, then the filer records + checks
  const failed = [], tally = { filers: 0, candidate: 0, local: 0, nonCandidate: 0, stubs: 0, checks: 0, contribRows: 0, payeeRows: 0, linked: 0, withIssues: 0, nullTotals: 0, stubCandidate: 0, itemizedBasis: 0, stubFilings: 0, groupFilings: 0 };
  const byCycle = {}, byType = {}, linkedPeople = new Set(), unknownEntity = new Set();
  let rowsA = 0, rowsC = 0, rowsE = 0, memo = 0, rec = 0;
  for (const ch of CHUNKS) {
    const gs = [...groups.values()].filter(g => ch.includes(g.s.y)).sort((a, b) => a.s.y - b.s.y || a.filer.localeCompare(b.filer));
    const ids = new Set();
    for (const g of gs) { g.con = new Map(); g.exp = new Map(); g.kinds = {}; for (const x of g.reps) ids.add(x.id); }
    const addCon = (x, nm, place, work, amt, ent) => {
      const k = nm.toUpperCase() + '|' + place.toUpperCase();
      let e = x.g.con.get(k); if (!e) { e = [nm, 0, 0, place, '']; x.g.con.set(k, e); }
      e[1] += amt; e[2]++; if (work) e[4] = work;
      const kd = CTRIB_KIND[ent] || 'other'; if (!CTRIB_KIND[ent] && ent) unknownEntity.add(ent); x.g.kinds[kd] = (x.g.kinds[kd] || 0) + amt;
    };
    const addExp = (x, nm, amt, purpose) => {
      const k = nm.toUpperCase();
      let e = x.g.exp.get(k); if (!e) { e = [nm, 0, 0, purpose, -Infinity]; x.g.exp.set(k, e); }
      e[1] += amt; e[2]++; if (amt > e[4]) { e[4] = amt; e[3] = purpose; } // purpose of the largest payment
    };
    // Form 496 Part 3 lists the contributions behind each independent expenditure, so one contribution is repeated on every 496
    // filed (and on the Form 497 that reported it): contributor + amount + date counts once, or as many times as one 496 lists it
    const conKey = (x, nm, amt, d) => nm.toUpperCase() + '|' + amt + '|' + String(d || '').split(' ')[0];
    const nameOf = (ent, f, l, t, s) => ent === 'IND' ? person(f, l, t, s) : fix(ws([l, f].filter(z => ws(z)).join(' ')));
    parse.rcpt = await eachRow(T('RCPT_CD'), (r, h) => {
      const x = byId.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a) return;
      const ft = r[h.FORM_TYPE];
      if (!(x.kind === 'F460' ? ft === 'A' || ft === 'C' : x.kind === 'F401' ? ft === 'F401A' : x.kind === 'F496' ? ft === 'F496P3' : false)) return;
      if (ws(r[h.MEMO_CODE]).toUpperCase() === 'X') { memo++; return; }
      const amt = cents(L.num(r[h.AMOUNT]) || 0);
      if (ft === 'A' || ft === 'F401A') { x.item += amt; rowsA++; } else if (ft === 'C') rowsC++;
      const ent = r[h.ENTITY_CD];
      const nm = nameOf(ent, r[h.CTRIB_NAMF], r[h.CTRIB_NAML], r[h.CTRIB_NAMT], r[h.CTRIB_NAMS]), place = [fix(ws(r[h.CTRIB_CITY])), ws(r[h.CTRIB_ST])].filter(Boolean).join(', '),
        work = [fix(ws(r[h.CTRIB_EMP])), fix(ws(r[h.CTRIB_OCC]))].filter(Boolean).join(' / ');
      if (ft !== 'F496P3') return addCon(x, nm, place, work, amt, ent);
      const k = conKey(x, nm, amt, r[h.RCPT_DATE]), m = x.g.p3 || (x.g.p3 = new Map());
      let e = m.get(k); if (!e) m.set(k, e = { x, nm, place, work, amt, ent, per: new Map() });
      e.per.set(x.id, (e.per.get(x.id) || 0) + 1);
    }, id => ids.has(id));
    parse.expn = await eachRow(T('EXPN_CD'), (r, h) => {
      const x = byId.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a) return;
      const ft = r[h.FORM_TYPE];
      if (!(x.kind === 'F460' ? ft === 'E' : x.kind === 'F450' ? ft === 'F450P5' : x.kind === 'F461' ? ft === 'F461P5' : x.kind === 'F465' ? ft === 'F465P3' : false)) return;
      if (ws(r[h.MEMO_CODE]).toUpperCase() === 'X') { memo++; return; }
      const amt = cents(L.num(r[h.AMOUNT]) || 0); if (x.kind !== 'F465') x.itemE += amt; rowsE++;
      addExp(x, nameOf(r[h.ENTITY_CD], r[h.PAYEE_NAMF], r[h.PAYEE_NAML], r[h.PAYEE_NAMT], r[h.PAYEE_NAMS]), amt, [ws(r[h.EXPN_CODE]), fix(ws(r[h.EXPN_DSCR]))].filter(Boolean).join(' — '));
    }, id => ids.has(id));
    // slate mailer payments made, late contributions (Form 497) and late payments received (Form 498)
    parse.s401 = await eachRow(T('S401_CD'), (r, h) => {
      const x = byId.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a || x.kind !== 'F401' || r[h.FORM_TYPE] !== 'F401B' || ws(r[h.MEMO_CODE]).toUpperCase() === 'X') return;
      const amt = cents(L.num(r[h.AMOUNT]) || 0); x.itemE += amt; rowsE++;
      addExp(x, fix(ws([r[h.PAYEE_NAML], r[h.PAYEE_NAMF]].filter(z => ws(z)).join(' '))), amt, fix(ws(r[h.EXPN_DSCR])));
    }, id => ids.has(id));
    parse.s497 = await eachRow(T('S497_CD'), (r, h) => {
      const x = byId.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a || x.kind !== 'F497' || ws(r[h.MEMO_CODE]).toUpperCase() === 'X') return;
      const ft = r[h.FORM_TYPE], amt = cents(L.num(r[h.AMOUNT]) || 0), ent = r[h.ENTITY_CD];
      const nm = nameOf(ent, r[h.ENTY_NAMF], r[h.ENTY_NAML], r[h.ENTY_NAMT], r[h.ENTY_NAMS]);
      if (ft === 'F497P1') { rowsA++; const k = conKey(x, nm, amt, r[h.CTRIB_DATE]), m = x.g.p497 || (x.g.p497 = new Map()); m.set(k, (m.get(k) || 0) + 1); addCon(x, nm, [fix(ws(r[h.ENTY_CITY])), ws(r[h.ENTY_ST])].filter(Boolean).join(', '), [fix(ws(r[h.CTRIB_EMP])), fix(ws(r[h.CTRIB_OCC]))].filter(Boolean).join(' / '), amt, ent); }
      else if (ft === 'F497P2') { rowsE++; addExp(x, nm, amt, fix(ws(r[h.BAL_NAME])) || person(r[h.CAND_NAMF], r[h.CAND_NAML], '', r[h.CAND_NAMS])); }
    }, id => ids.has(id));
    parse.s498 = await eachRow(T('S498_CD'), (r, h) => {
      const x = byId.get(r[h.FILING_ID]); if (!x || +r[h.AMEND_ID] !== x.a || x.kind !== 'F498' || r[h.FORM_TYPE] !== 'F498-R' || ws(r[h.MEMO_CODE]).toUpperCase() === 'X') return;
      const amt = cents(L.num(r[h.AMT_RCVD]) || 0), ent = r[h.ENTITY_CD]; rowsA++;
      addCon(x, nameOf(ent, r[h.PAYOR_NAMF], r[h.PAYOR_NAML], r[h.PAYOR_NAMT], r[h.PAYOR_NAMS]), [fix(ws(r[h.PAYOR_CITY])), ws(r[h.PAYOR_ST])].filter(Boolean).join(', '),
        [fix(ws(r[h.EMPLOYER])), fix(ws(r[h.OCCUPATION]))].filter(Boolean).join(' / '), amt, ent);
    }, id => ids.has(id));
    console.log('chunk', ch.join(','), 'groups', gs.length, 'Schedule A-type rows', rowsA, 'Schedule C rows', rowsC, 'payment rows', rowsE, 'memo entries not counted', memo, { rcpt: parse.rcpt, expn: parse.expn });

    for (const g of gs) {
      for (const [k, e] of g.p3 || []) for (let n = Math.max(...e.per.values()) - ((g.p497 && g.p497.get(k)) || 0); n > 0; n--) { rowsA++; addCon(e.x, e.nm, e.place, e.work, e.amt, e.ent); }
      g.p3 = g.p497 = null;
      const rep = ++rec;
      g.reps.sort((a, b) => a.from.localeCompare(b.from) || a.thru.localeCompare(b.thru));
      const key = r => r.thru + '|' + r.rpt;
      const latest = g.reps.reduce((m, r) => key(r) > key(m) ? r : m, g.reps[0]);
      const cqs = g.sr.length ? g.sr : g.lr, isCand = cqs.length > 0, isLocal = isCand && !g.sr.length;
      const latestC = isCand ? cqs.reduce((m, r) => key(r) > key(m) ? r : m, cqs[0]) : null;
      const p = linkOf.get(g), cyc = label(g.s);
      const id = isCand && !isLocal && p && latestC.off === OFFICE[p.office] && (!DISTRICTED.test(latestC.off) || g.sr.some(r => r.d === String(Number(p.district)))) ? p.id : null;
      if (id) { tally.linked++; linkedPeople.add(id); }
      const main = g.reps.filter(r => MAIN.has(r.kind));
      const nameRep = main.length ? main.reduce((m, r) => key(r) > key(m) ? r : m, main[0]) : latest;
      const cname = (isCand ? latestC.cname : nameRep.pname) || stubName({ filer: g.filer }, g.s);
      const name = isCand ? (latestC.cand || latestC.cvr2?.cand) : cname;
      const committee = `${isCand ? latestC.cname : cname} (CAL-ACCESS filer ID ${g.filer})`;
      const issues = [];
      const chk = (what, ours, official) => { tally.checks++; if (ours !== official) { issues.push({ what, ours, official }); failed.push({ who: id || name, cycle: cyc, committee, what, ours, official }); } };
      const per = g.reps.filter(r => r.kind === 'F460' || r.kind === 'F450');
      let overlap = 0; for (let i = 1; i < per.length; i++) if (per[i].from <= per[i - 1].thru) overlap++;
      if (per.length) chk(`${cyc}: committee ${g.filer} Form 460/450 report periods do not overlap`, overlap, 0);
      for (const r of g.reps) {
        const tag = `${cyc}: ${r.kind.replace('F', 'Form ')} filing ${r.id}${r.a ? ' amendment ' + r.a : ''} (${r.from} – ${r.thru})`;
        if (r.kind === 'F460') {
          if (r.statedA != null) chk(`${tag} itemized monetary contributions (Schedule A records) = Schedule A summary line 1`, money(r.item), money(r.statedA));
          if (r.statedE != null) chk(`${tag} itemized payments (Schedule E records) = Schedule E summary line 1`, money(r.itemE), money(r.statedE));
        } else if (r.kind === 'F450' || r.kind === 'F461') {
          if (r.statedE != null) chk(`${tag} itemized payments (Part 5 records) = summary line 1 (expenditures and contributions of $100 or more)`, money(r.itemE), money(r.statedE));
        } else if (r.kind === 'F401') {
          if (r.statedA != null) chk(`${tag} payments received of $100 or more (Schedule A records) = Schedule A summary line 1`, money(r.item), money(r.statedA));
          if (r.statedE != null) chk(`${tag} payments made of $100 or more (Schedule B records) = Schedule B summary line 1`, money(r.itemE), money(r.statedE));
        }
      }
      const conE = [...g.con.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const contributors = conE.map(e => [e[0], money(e[1]), e[2], e[3], e[4]]);
      const top = conE.filter(e => e[1] > 0).slice(0, 10).map(e => [e[0], money(e[1])]);
      const payees = [...g.exp.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], money(e[1]), e[2], e[3]]);
      const conSum = conE.reduce((s, e) => s + e[1], 0), expSum = [...g.exp.values()].reduce((s, e) => s + e[1], 0);
      let basis;
      const total = (k, itemized) => {
        const v = g.reps.map(r => r[k]).filter(z => z !== undefined);
        if (v.length) return v.some(z => z == null) ? null : money(v.reduce((s, z) => s + z, 0));
        if (g.late && itemized.n) { basis = 'itemized records'; return money(itemized.sum); }
        return null;
      };
      const raised = total('raised', { n: conE.length, sum: conSum }), spent = total('spent', { n: g.exp.size, sum: expSum });
      if (basis) tally.itemizedBasis++;
      if (raised == null && spent == null) tally.nullTotals++;
      const cashRep = per.length ? per.reduce((m, r) => key(r) > key(m) ? r : m, per[0]) : null;
      const kinds = Object.fromEntries(Object.entries(g.kinds).map(([k, v]) => [k, money(v)]));
      const typeLabel = isCand ? null : MAIN.has(nameRep.kind) && nameRep.kind === 'F461' ? ENTITY.MDI : nameRep.kind === 'F401' ? ENTITY.SMO
        : CMTTE[nameRep.type] || ENTITY[nameRep.ent] || FTYPE[16];
      const re = reg.get(g.filer + '|' + g.s.y) || {};
      const local = isLocal || (!isCand && (['CIT', 'CTY', 'LOC'].includes(nameRep.juris) || regLocal(re))) ? true : null;
      const base = { name, office: isCand ? (isLocal ? (latestC.off === 'OTH' && latestC.offDscr ? latestC.offDscr : LOCAL_OFFICE[latestC.off] || latestC.off) : STATE_OFFICE[latestC.off]) : typeLabel,
        district: isCand ? (isLocal ? latestC.d || null : latestC.d) : null, party: id ? p.party : null, committee, id, filerId: g.filer, cycle: cyc };
      if (!isCand) { base.type = typeLabel; const sub = subtype(re); if (sub) base.subtype = sub; }
      if (isLocal) { base.local = true; base.jurisdiction = latestC.jdscr || null; } else if (!isCand) base.local = local;
      const f = Object.assign(base, { from: g.reps[0].from, to: latest.thru, raised, spent, cash: cashRep && cashRep.cash != null ? money(cashRep.cash) : null });
      if (basis) f.basis = basis;
      Object.assign(f, { top, contributors, payees, kinds, reports: g.reps.length, src: { url: DETAIL(g.filer), label: `California Secretary of State, CAL-ACCESS committee ${g.filer}` } });
      const filings = filingsOf(g.filer + '|' + g.s.y); if (filings) { f.filings = filings; tally.groupFilings++; }
      if (issues.length) { f.issues = issues; tally.withIssues++; }
      g.con = g.exp = null;
      tally.filers++; tally.contribRows += contributors.length; tally.payeeRows += payees.length;
      if (isCand) { tally.candidate++; if (isLocal) tally.local++; } else { tally.nonCandidate++; byType[typeLabel] = (byType[typeLabel] || 0) + 1; }
      byCycle[cyc] = (byCycle[cyc] || 0) + 1;
      emit(f);
    }
    // registrations without a statement in these sessions
    for (const e of [...stubs.values()].filter(e => ch.includes(e.y)).sort((a, b) => a.y - b.y || a.filer.localeCompare(b.filer))) {
      const s = sessions.find(z => z.y === e.y), t = FTYPE_ORDER.find(z => e.types.has(z)), cyc = label(s);
      const nm = stubName(e, s), fm = e.forms || new Set();
      const has = (...f) => f.some(z => fm.has(z));
      const lab = t ? FTYPE[t] : has('F461') ? ENTITY.MDI : has('F401', 'F400', 'F402', 'F405') ? ENTITY.SMO : has('F460', 'F450', 'F425', 'F410', 'F410 AT', 'F410AT', 'F410ATR', 'F415', 'F416') ? FTYPE[16]
        : has('F501', 'F502', 'F470', 'F470S') ? FTYPE[8]
        : ((nameRows.get(e.filer) || []).map(z => z.ft).find(z => /COMMITTEE|ORGANIZATION|INITIATIVE|PROPOSITION|PROPONENT|INDIVIDUAL/.test(z)) || '').toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) || null;
      const filings = filingsOf(e.filer + '|' + e.y);
      const rec = { name: nm || `CAL-ACCESS filer ID ${e.filer}`, office: lab, district: null, party: null, committee: nm ? `${nm} (CAL-ACCESS filer ID ${e.filer})` : `CAL-ACCESS filer ID ${e.filer}`, id: null, filerId: e.filer, cycle: cyc, type: lab, local: regLocal(e) ? true : null,
        from: s.from, to: s.to, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [], kinds: {}, reports: 0 };
      let candidacy = false;
      if (t === 8 && e.c) {
        // candidate/officeholder registration: race, party and district from the agency's registry, else the candidate intention statement filed in the session
        const f5 = (f501.get(e.filer) || []).filter(z => z.rpt >= s.from && z.rpt <= s.to).sort((a, b) => b.rpt.localeCompare(a.rpt))[0];
        const race = e.c.race, off = race ? (RACE_LABEL[race] || title(race)) : f5 ? (/^[A-Z ]+$/.test(f5.office) ? (RACE_LABEL[f5.office] || title(f5.office)) : f5.office) : null;
        const rc = race || (f5 && /^[A-Z ]+$/.test(f5.office) ? f5.office : null);
        if (off) { candidacy = true; rec.office = off; rec.district = rc && DISTRICTED_RACE.has(rc) ? distNorm(race ? e.c.dist : f5.dist) : null; }
        if (e.c.party) rec.party = title(e.c.party);
        if (f5 && !race && f5.agency) rec.jurisdiction = f5.agency;
        const ctl = controls.get(e.filer + '|' + e.y); if (ctl) rec.committeeFilerIds = [...ctl].sort();
        if (!rec.local && !race && f5 && LOCAL_CATS.has(f5.cat)) rec.local = true;
      } else { const sub = subtype(e); if (sub) rec.subtype = sub; }
      if (filings) rec.filings = filings;
      rec.src = { url: DETAIL(e.filer), label: `California Secretary of State, CAL-ACCESS committee ${e.filer}` };
      emit(rec);
      tally.filers++; tally.stubs++; if (filings) tally.stubFilings++; byCycle[cyc] = (byCycle[cyc] || 0) + 1;
      if (candidacy) { tally.candidate++; tally.stubCandidate++; if (rec.local) tally.local++; } else { tally.nonCandidate++; byType[lab] = (byType[lab] || 0) + 1; }
    }
    for (const g of gs) for (const x of g.reps) byId.delete(x.id);
  }
  closePart();
  if (unmatched.length) console.log('roster not linked:', unmatched.join('; '));

  const notes = ['Filers: every committee and filer in the CAL-ACCESS export. Candidate committees: Form 460 committees whose cover names a candidate for a state office (Governor, Lieutenant Governor, Secretary of State, Controller, Attorney General, Treasurer, Insurance Commissioner, Superintendent of Public Instruction, Supreme Court, appellate courts, State Senate, Assembly, Board of Equalization, Public Employees\' Retirement System board), including officeholder accounts and candidate-controlled ballot measure committees, and candidate-controlled committees for city, county and local offices (marked local). Every other committee type is listed with the agency\'s own label: general purpose, candidate/officeholder primarily formed, ballot measure, candidate/officeholder controlled, major donor/independent expenditure, slate mailer organization, recipient committee, proponent, proposition and initiative. Office and district are as filed on the committee\'s latest report in the session.',
    'raised: sum of Form 460 summary line 5 (total contributions received), Form 450 lines 7 + 8, Form 401 line 1 (total payments received) over the session\'s reports; spent: Form 460 line 11, Form 450 line 3, Form 461 line 3, Form 401 line 2; cash: ending cash balance of the latest Form 460 or 450 report. Amended reports replace the original. Where a committee filed separate reports whose periods overlap, every report is counted as filed and the overlap is shown as a discrepancy on that committee. For committees whose only filings are late reports (Forms 496, 497, 498, 465), raised and spent are the sums of their itemized records (basis: itemized records).',
    'contributors: every itemized contribution on Schedule A (monetary) and Schedule C (nonmonetary) of Form 460, payments received on Form 401, contributions received on Forms 496, 497 and 498, summed by name + city/state as filed. payees: every itemized payment on Form 460 Schedule E, Form 450 and 461 Part 5, Form 465 Part 3, Form 401 Schedule B and Form 497 contributions made, summed by payee; purpose = expense code and description of the largest payment. Memo entries are not counted. A contribution listed again on further Form 496 reports, or on both Form 496 and Form 497 (same contributor, amount and date), is counted once. kinds: itemized receipts by the agency\'s contributor entity code (IND individual, COM, RCP and SCC committee, PTY party, SLF self, other).',
    'Registered committees, major donors, slate mailer organizations, proponents, propositions, initiatives and candidate/officeholder registrants are listed for each session in which the agency registers them (CAL-ACCESS filer-type registry), with the registry\'s own category and sub-category (subtype) and jurisdiction category (local: city, county, multi-county, local or superior court). Candidate/officeholder registrants carry the race, district and party the registry states, or the office on the candidate intention statement (Form 501 or 502) filed in the session; committeeFilerIds are the committees the agency links to the candidate (candidate controls this committee). filings: every filing the agency\'s filing index lists for the filer in the session without an itemized statement here (statements, registrations, terminations and candidate intention statements, by form, period and date filed); each counts in the session containing its period end date. Older statements filed under a legacy filer ID are counted under the committee\'s current filer ID (agency identity cross-reference).',
    'Party: the registry party of candidate/officeholder registrants, and the roster party of linked officeholders.'];  const head = { state: ST, authority: 'California Secretary of State (Political Reform Division, CAL-ACCESS)',
    cycle: `California two-year legislative sessions (Jan 1 odd year – Dec 31 even year), ${FIRST}–${String(FIRST + 1).slice(2)} through ${LAST}–${String(LAST + 1).slice(2)}; each statement counts in the session containing its period end date.`,
    built: new Date().toISOString().slice(0, 10), sources: [{ label: `CAL-ACCESS raw data export (dbwebexport.zip, downloaded ${exportDate})`, url: RAW_PAGE }],
    checks: { n: tally.checks, failed }, notes };
  writeGz(path.join(stage, ST + '.json.gz'), [JSON.stringify(head).slice(0, -1) + ',"filers":[],"dropped":[]}']);
  for (const p of fs.readdirSync(DIRD)) if (p.startsWith(ST + '.') && /\.json(\.gz)?(\.part)?$/.test(p)) fs.rmSync(path.join(DIRD, p), { force: true });
  for (const p of fs.readdirSync(stage)) fs.copyFileSync(path.join(stage, p), path.join(DIRD, p));
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(ST, tally.filers, 'filers;', tally.checks, 'checks,', failed.length, 'failed; parts', pn, 'uncompressed bytes', size);
  console.log('records', tally.filers, 'candidate records', tally.candidate, '(local', tally.local + ')', 'non-candidate records', tally.nonCandidate, '(registration only', tally.stubs + ')',
    'linked records', tally.linked, 'officeholders linked', linkedPeople.size, '/', roster.length, 'records with no totals', tally.nullTotals, 'itemized-basis totals', tally.itemizedBasis,
    'records listing filings the export holds no statement data for', tally.stubFilings + tally.groupFilings, '(index-only records', indexOnly + ', filings', idxFilings + ')', 'records with issues', tally.withIssues, 'contributor rows', tally.contribRows, 'payee rows', tally.payeeRows);
  console.log('by cycle', JSON.stringify(byCycle), 'by type', JSON.stringify(byType), 'registered filers by type', JSON.stringify(Object.fromEntries(Object.entries(regTypes).map(([k, v]) => [k, v.size]))),
    'other contributor entity codes', [...unknownEntity].join(','));
}
main().catch(e => { console.error(e); process.exit(1); });
