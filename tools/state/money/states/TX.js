'use strict';
// Texas: Texas Ethics Commission (TEC) campaign finance bulk database (TEC_CF_CSV.zip, all electronically filed reports and
// paper reports keyed by TEC staff) plus the TEC's own published filer lists and totals.
// Filers: EVERY filer type in the TEC filer index with a report in the cycles 2016-2026:
//  - candidate/officeholder accounts (filer types COH, JCOH): every office, state and local (district attorneys, county and
//    statutory county judges, senior judges ...); state/county party chairs (SCC); Speaker candidates (SPK);
//  - committees: general-purpose (GPAC), monthly general-purpose (MPAC), specific-purpose (SPAC), judicial and state/county
//    specific-purpose (JSPC, SCPC), county executive committees (CEC, MCEC), political parties (PTYCORP), direct campaign
//    expenditure filers (DCE), legislative caucuses (LEG), as-if specific-purpose committees (ASIFSPAC);
//  - filers on the TEC's active lists (candidates/officeholders, political committees, legislative caucuses) or registered
//    in 2015-2026 that have filed no report yet; the TEC's list of out-of-state committees.
// Texas defines no election cycle: two-year periods Jan 1 (odd year) - Dec 31 (even year), labeled by the election year,
// 2016 through 2026; each report belongs to the period containing its period end date. One record per filer, role and period.
// Per report the cover sheet (cover.csv) states total political contributions, unitemized contributions, total
// expenditures and contributions maintained (cash) at period end. raised/spent = sum of the period's non-superseded reports
// (a blank cover total is 0.00, as the C&E totals PDFs state; Speaker candidate reports have no cover totals: the sum of the
// report's itemized records, basis 'itemized records'), cash = contributions maintained on the period's latest report.
// Checks per report: itemized contributions = total - unitemized (cover lines 1-2); report periods within a filer's two-year
// period do not overlap; cover totals = the TEC's "Political Contribution and Expenditure Totals" PDFs for the due dates it
// publishes (2020-2026); contributions maintained = the TEC's "Total Contributions Maintained" PDFs (2020-2026); per
// calendar year, PAC contributions and expenditures = the TEC's "Cumulative PAC Only Yearly Totals" workbooks (2020-2026).

// the full-universe run holds every filer's contributor list at once: re-run this file with a larger heap
if (!process.env.TX_CHILD) {
  const r = require('child_process').spawnSync(process.execPath, ['--max-old-space-size=22000', __filename], { stdio: 'inherit', env: { ...process.env, TX_CHILD: '1' }, windowsHide: true });
  process.exit(r.status == null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const L = require('../lib');
const { readXlsx } = require('./TX-xlsx');

const ST = 'TX';
const ZIP_URL = 'https://prd.tecprd.ethicsefile.com/public/cf/public/TEC_CF_CSV.zip';
const DB_PAGE = 'https://www.ethics.texas.gov/data-reports/campaign-finance/downloadable-database/';
const TOT_PAGE = 'https://www.ethics.texas.gov/data-reports/campaign-finance/contribution-expenditure-totals/';
const COH_PAGE = 'https://www.ethics.texas.gov/data-reports/campaign-finance/contributions-maintained/';
const LISTS_PAGE = 'https://www.ethics.texas.gov/data-reports/campaign-finance/active-filer-lists/';
const SEARCH = 'https://www.ethics.texas.gov/data-reports/campaign-finance/search/';
const SITE = 'https://www.ethics.texas.gov';
const CF = SITE + '/data/search/cf/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST = 2016, LAST = 2026; // election years
const PART = 120e6; // uncompressed JSON bytes per output part

// roster office -> TEC office code
const OFFICE = { upper: 'STATESEN', lower: 'STATEREP', 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LTGOVERNOR', 'Attorney General': 'ATTYGEN', 'Comptroller of Public Accounts': 'COMPTROLLER', 'Commissioner of the General Land Office': 'LANDCOMM', 'Commissioner of Agriculture': 'AGRICULTUR', 'Railroad Commissioner': 'RRCOMM' };
// TEC office codes for state offices (descriptions from CFS-Codes.txt in the zip)
const STATE_OFFICE = {
  GOVERNOR: 'Governor', LTGOVERNOR: 'Lieutenant Governor', ATTYGEN: 'Attorney General', COMPTROLLER: 'Comptroller', LANDCOMM: 'Land Commissioner',
  AGRICULTUR: 'Agriculture Commissioner', RRCOMM: 'Railroad Commissioner', RRCOMM_UNEXPIRED: 'Railroad Commissioner, Unexpired Term', SOS: 'Secretary of State',
  STATESEN: 'State Senator', STATEREP: 'State Representative', STATEEDU: 'State Board of Education',
  CHIEFJUSTICE_SC: 'Supreme Court Chief Justice', JUSTICE_SC: 'Supreme Court Justice',
  PRESIDINGJUDGE_COCA: 'Court of Criminal Appeals, Presiding Judge', JUDGE_COCA: 'Court of Criminal Appeals, Judge',
  CHIEFJUSTICE_COA: 'Court of Appeals, Chief Justice', JUSTICE_COA: 'Court of Appeals, Justice',
  JUDGEDIST: 'District Judge', JUDGEDIST_MULTI: 'District Judge', JUDGEDIST_FAMILY: 'Family District Court Judge', JUDGE_BUS: 'Business District Court Judge',
  CRIMINAL_JUDGEDIST: 'Criminal District Court Judge', CRIMINAL_JUDGEDIST_DAL: 'Criminal District Court Judge, Dallas Co.',
  CRIMINAL_JUDGEDIST_JEF: 'Criminal District Court Judge, Jefferson Co.', CRIMINAL_JUDGEDIST_TAR: 'Criminal District Court Judge, Tarrant Co.',
};
// office codes that are neither in STATE_OFFICE nor local (senior judges, the state party chair; unspecified offices)
const NOT_LOCAL = new Set(['JUDGE_SENIOR', 'STATE_CHAIR', 'OTHER', 'NONE']);
// TEC forms (CFS-Codes.txt) for candidate/officeholder reports: regular, judicial, correction affidavits, final report,
// unexpended contributions
const CAND_FORMS = new Set(['COH', 'JCOH', 'CORCOH', 'CORJCOH', 'COHFR', 'COHUC']);
const SCC_FORMS = new Set(['SCCOH', 'SCCOHFR']);
const SPK_FORMS = new Set(['SPK', 'SPKUC', 'CORSPK']);
// forms whose cover sheet has no contribution / expenditure total (a blank is then not a stated 0.00)
const STATEWIDE = /^(GOVERNOR|LTGOVERNOR|ATTYGEN|COMPTROLLER|LANDCOMM|AGRICULTUR|RRCOMM|RRCOMM_UNEXPIRED|SOS|CHIEFJUSTICE_SC|JUSTICE_SC|PRESIDINGJUDGE_COCA|JUDGE_COCA)$/;
// filer type (filers.csv, cover.csv) -> the form code whose description in CFS-Codes.txt names that filer type
const TYPE_FORM = { COH: 'COH', JCOH: 'JCOH', SCC: 'SCCOH', SPK: 'SPK', GPAC: 'GPAC', MPAC: 'MPAC', SPAC: 'SPAC', JSPC: 'JSPAC', SCPC: 'SCSPAC', CEC: 'CEC', MCEC: 'MCEC', PTYCORP: 'PTYCORP', DCE: 'DCE', LEG: 'LEG', ASIFSPAC: 'ASIFSPAC' };
const FORM_TYPE = Object.fromEntries(Object.entries(TYPE_FORM).map(([t, f]) => [f, t]));
const COMMITTEE_TYPES = new Set(['GPAC', 'MPAC', 'SPAC', 'JSPC', 'SCPC', 'CEC', 'MCEC', 'PTYCORP', 'DCE', 'LEG', 'ASIFSPAC']);
const PARTY = { DEM: 'Democratic', REP: 'Republican', LIB: 'Libertarian' };

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = n => Math.round(n * 100);
const money = c => c / 100;
const iso = d => d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null;
const ws = s => String(s || '').replace(/\s+/g, ' ').trim();
const odd = s => { let n = 0; for (let i = s.indexOf('"'); i !== -1; i = s.indexOf('"', i + 1)) n++; return n % 2 === 1; };
const electionYear = end => { const y = Number(end.slice(0, 4)); return y % 2 ? y + 1 : y; };
const cycleLabel = y => `${y} (Jan 1, ${y - 1} – Dec 31, ${y})`;
const distNorm = d => { d = ws(d); return /^\d+$/.test(d) ? String(Number(d)) : d; };
const personName = (first, last, suffix, org, type) => ws(type === 'ENTITY' ? org : [first, last, suffix].filter(Boolean).join(' ')) || ws(org || [first, last].join(' '));
const dollars = v => { const n = L.num(String(v).replace(/[$]/g, '')); return Number.isFinite(n) ? cents(n) : null; };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pad8 = s => String(s || '').trim().padStart(8, '0');

// extract named members of the zip once (tar.exe reads zip archives)
function extract(zip, dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  const missing = names.filter(n => !fs.existsSync(path.join(dir, n)));
  if (missing.length) execFileSync('tar.exe', ['-xf', zip, '-C', dir, ...missing], { windowsHide: true, maxBuffer: 1 << 26 });
  return names.map(n => path.join(dir, n));
}
const parseLine = s => s.indexOf('"') === -1 ? s.split(',') : (L.csv(s)[0] || []);
// stream a CSV file row by row (quoted fields may span lines); pre(line) may skip a record before parsing
async function eachRow(f, fn, pre) {
  let head = null, buf = '', skip = false, rem = '';
  const handle = line => {
    if (skip) { if (odd(line)) skip = false; return; } // rest of a skipped record whose quoted field spans lines
    if (!buf && head && pre && !pre(line)) { if (odd(line)) skip = true; return; }
    buf = buf ? buf + '\n' + line : line;
    if (odd(buf)) return;
    const row = parseLine(buf); buf = '';
    if (!head) { head = Object.fromEntries(row.map((k, i) => [k.replace(/^﻿/, ''), i])); return; }
    fn(row, head);
  };
  for await (const chunk of fs.createReadStream(f, { encoding: 'utf8', highWaterMark: 1 << 24 })) {
    const t = rem + chunk; let i = 0, j;
    while ((j = t.indexOf('\n', i)) !== -1) { handle(t.charCodeAt(j - 1) === 13 ? t.slice(i, j - 1) : t.slice(i, j)); i = j + 1; }
    rem = t.slice(i);
  }
  if (rem) handle(rem.endsWith('\r') ? rem.slice(0, -1) : rem);
}
// reportInfoIdent = 4th field of contribs_##.csv / expend_##.csv lines (the first three are never quoted)
const repOf = line => { let a = -1; for (let k = 0; k < 3; k++) { a = line.indexOf(',', a + 1); if (a < 0) return ''; } const b = line.indexOf(',', a + 1); return line.slice(a + 1, b < 0 ? undefined : b); };

const pdfText = (f, args) => execFileSync('pdftotext', [...args, f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
const getPaced = (url, name) => { const f = path.join(L.RAW, ST, name || decodeURIComponent(new URL(url).pathname.split('/').pop())); const had = fs.existsSync(f) && fs.statSync(f).size; const r = L.get(ST, url, name); if (!had) sleep(400); return r; };
const links = (page, re) => [...new Set([...fs.readFileSync(page, 'utf8').matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')).filter(h => re.test(h)))].map(h => new URL(h, SITE).href);

async function main() {
  const t0 = Date.now(); const tick = m => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${m}`);
  const zip = L.get(ST, ZIP_URL);
  const dir = path.join(path.dirname(zip), 'TEC_CF_CSV');
  const members = execFileSync('tar.exe', ['-tf', zip], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 }).split(/\r?\n/).filter(Boolean);
  const contribFiles = members.filter(n => /^contribs_\d+\.csv$/.test(n));
  const expendFiles = members.filter(n => /^expend_\d+\.csv$/.test(n));
  extract(zip, dir, ['filers.csv', 'cover.csv', 'expn_catg.csv', 'CFS-Codes.txt', ...contribFiles, ...expendFiles]);
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));

  // codes published by the TEC (CFS-Codes.txt): form descriptions (= committee/filer type labels), office descriptions, schedules
  const codes = fs.readFileSync(path.join(dir, 'CFS-Codes.txt'), 'utf8');
  const section = (a, b) => { const i = codes.indexOf(a), j = codes.indexOf(b, i); return codes.slice(i, j < 0 ? undefined : j); };
  const FORM_DESC = {}; for (const m of section('Form Type Codes used', 'Report Type Codes used').matchAll(/^([A-Z0-9]+) {2,}(\S.*?)\s*$/gm)) FORM_DESC[m[1]] = ws(m[2]);
  const OFFICE_DESC = {}; for (const m of section('Description of the different Office Codes', 'Description of the different Expenditure category codes').matchAll(/^([A-Z0-9_]+) {2,}(\S.*?)\s*$/gm)) OFFICE_DESC[m[1]] = ws(m[2]);
  const typeLabel = t => FORM_DESC[TYPE_FORM[t]] || t;

  // 1. the TEC filer index: every filer, every row (a filer may be indexed under several filer types)
  const idx = new Map(); // ident -> rows
  const acct = new Map(); // candidate/officeholder accounts (COH, JCOH): last row wins
  // office description as filed, by office code (the code table in CFS-Codes.txt lacks some codes the filings use)
  const descSeen = {};
  const offTuple = (r, h, pre) => { const c = r[h[pre + 'OfficeCd']], d = ws(r[h[pre + 'OfficeDescr']]); if (c && d && !descSeen[c]) descSeen[c] = d; return [c, r[h[pre + 'OfficeDistrict']], r[h[pre + 'OfficePlace']], d, r[h[pre + 'OfficeCountyDescr']]]; };
  await eachRow(path.join(dir, 'filers.csv'), (r, h) => {
    const row = { ident: r[h.filerIdent], type: r[h.filerTypeCd], filerName: ws(r[h.filerName]),
      name: personName(r[h.filerNameFirst], r[h.filerNameLast], r[h.filerNameSuffixCd], r[h.filerNameOrganization], r[h.filerPersentTypeCd]),
      last: fold(r[h.filerNameLast]), status: r[h.filerFilerpersStatusCd], cstatus: r[h.committeeStatusCd], start: r[h.filerEffStartDt], stop: r[h.filerEffStopDt],
      offices: [offTuple(r, h, 'contestSeek'), offTuple(r, h, 'ctaSeek'), offTuple(r, h, 'filerHold')] };
    (idx.get(row.ident) || idx.set(row.ident, []).get(row.ident)).push(row);
    if (/^J?COH$/.test(row.type)) acct.set(row.ident, row);
  });
  const rowOf = (ident, type) => { const rows = idx.get(ident) || []; return [...rows].reverse().find(r => r.type === type) || rows[rows.length - 1] || null; };
  const hasType = (ident, type) => (idx.get(ident) || []).some(r => r.type === type);
  const cat = new Map();
  await eachRow(path.join(dir, 'expn_catg.csv'), (r, h) => cat.set(r[h.expendCategoryCodeValue], ws(r[h.expendCategoryCodeLabel])));
  // schedule code -> [description, category] from the TEC's CFS-Codes.txt. contribs_##.csv also carries records filed under
  // schedules that are not political contributions (F1 expenditures, K credits/refunds); those are not part of the cover
  // sheet's "total political contributions"
  const sched = new Map();
  for (const m of codes.matchAll(/^([A-Z0-9]+) {2,}(\S.*?\S) {2,}(CONTRIBUTION|CREDIT|EXPENDITURE|LOAN|PLEDGE)\s*$/gm)) sched.set(m[1], [m[2], m[3]]);
  tick(`filer index: ${idx.size} filers, ${acct.size} candidate/officeholder accounts`);

  // 2. non-superseded cover sheets whose period ends Jan 1, 2015 - Dec 31, 2026, grouped by filer + role + two-year period
  const groups = new Map(); // ident|year|role -> { ident, year, role, reps: [] }
  const stat = { reports: 0, blankContrib: 0, keyed: 0 };
  // special-session (cover_ss.csv) and special pre-election/telegram (cover_t.csv) cover sheets: the TEC re-reports them on the
  // next regular report, so they are added to a filer's period only when the filer has no regular report in it
  const xgroups = new Map();
  const onCover = (extra) => (r, h) => {
    if (r[h.infoOnlyFlag] === 'Y') return;
    const end = r[h.periodEndDt];
    if (!(end >= `${FIRST - 1}0101` && end <= `${LAST}1231`)) return;
    const ident = r[h.filerIdent], form = r[h.formTypeCd];
    // role: candidate/officeholder account reports | state/county chair | Speaker candidate | committee
    let role = 'COMM';
    const ft = r[h.filerTypeCd];
    const candRole = () => acct.has(ident) ? 'CAND' : hasType(ident, 'SCC') ? 'SCC' : hasType(ident, 'SPK') ? 'SPK' : 'CAND';
    if (SPK_FORMS.has(form)) role = 'SPK';
    else if (SCC_FORMS.has(form)) role = 'SCC';
    else if (CAND_FORMS.has(form)) role = candRole();
    else if (extra && /^J?COH$/.test(ft)) role = candRole();
    else if (extra && ft === 'SCC') role = 'SCC';
    else if (extra && ft === 'SPK') role = 'SPK';
    // a blank contribution/expenditure total on a candidate account report is 0.00: every blank total on a report the TEC's C&E
    // totals PDFs list (2025-26, ~2,900 cases) is stated there as 0.00. A blank contributions-maintained line has no figure in
    // those PDFs -> null.
    const blank = k => r[h[k]] === '';
    const amt = (k, z) => blank(k) ? z : cents(L.num(r[h[k]]));
    const rep = { id: r[h.reportInfoIdent], ident, start: r[h.periodStartDt], end, recv: r[h.receivedDt], form, role, src: r[h.sourceCategoryCd], ctype: r[h.filerTypeCd], cname: ws(r[h.filerName]),
      types: Array.from({ length: 10 }, (_, i) => r[h['reportTypeCd' + (i + 1)]]).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join('/'),
      unit: amt('unitemizedContribAmount', 0), total: amt('totalContribAmount', 0), spent: amt('totalExpendAmount', 0), cash: amt('contribsMaintainedAmount', null),
      tb: blank('totalContribAmount'), sb: blank('totalExpendAmount'),
      party: r[h.politicalPartyCd], other: ws(r[h.politicalPartyOtherDescr]), division: r[h.politicalDivisionCd],
      hold: offTuple(r, h, 'filerHold'), seek: offTuple(r, h, 'filerSeek'),
      item: 0, itemN: 0, expSum: 0, expN: 0, x: !!extra };
    const year = electionYear(end), k = ident + '|' + year + '|' + role;
    const into = extra ? xgroups : groups;
    const g = into.get(k) || { ident, year, role, reps: [], extra: !!extra }; g.reps.push(rep); into.set(k, g);
    if (extra) { stat.special++; return; }
    stat.reports++;
    if (rep.tb) stat.blankContrib++;
    if (rep.src === 'KEYED') stat.keyed++;
  };
  stat.special = 0;
  await eachRow(path.join(dir, 'cover.csv'), onCover(false));
  for (const f of ['cover_ss.csv', 'cover_t.csv']) await eachRow(path.join(dir, f), onCover(true));
  let xonly = 0; for (const [k, g] of xgroups) if (!groups.has(k)) { groups.set(k, g); xonly++; }
  tick(`cover sheets: ${stat.reports} reports in ${groups.size - xonly} filer-role-periods; ${stat.special} special-session/special pre-election reports, ${xonly} filer-role-periods with only those`);

  // 3. per group: duplicate periods, office / committee type
  const officeLabel = t => STATE_OFFICE[t[0]] || OFFICE_DESC[t[0]] || descSeen[t[0]] || null;
  // an office code the TEC describes nowhere (its code table or the filings) is not an office
  const usable = t => t && t[0] && t[0] !== 'NONE' && officeLabel(t);
  const districtOf = (t, county) => {
    const d = distNorm(t[1]), p = ws(t[2]);
    const core = d ? d + (p ? ', place ' + distNorm(p) : '') : (p ? 'place ' + distNorm(p) : null);
    return [county ? ws(t[4]) : '', core].filter(Boolean).join(', ') || null;
  };
  const records = [];
  for (const g of groups.values()) {
    const byTime = (a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.recv.localeCompare(b.recv) || Number(a.id) - Number(b.id);
    g.reps.sort(byTime);
    // two non-superseded reports for the identical period and report type that are the same filing again (a correction form
    // of the same filer type, or another form carrying identical cover figures): the overlap check counts both; totals and
    // itemized records use only the later-received one. Reports of the same period that differ (another report type, another
    // form with different figures: e.g. a direct campaign expenditure report and a general-purpose committee report) are
    // separate filings and are all kept.
    g.all = g.reps;
    const fam = r => /^COR/.test(r.form) ? r.ctype : r.form;
    const same = (a, b) => a.start === b.start && a.end === b.end && a.types === b.types
      && (fam(a) === fam(b) || (a.total === b.total && a.spent === b.spent && a.unit === b.unit && a.cash === b.cash));
    const finalOf = new Map();
    if (!g.extra) {
      const kept = [];
      for (const r of g.reps) { // oldest first: a later same-period filing replaces the earlier one
        const i = kept.findIndex(k => same(k, r));
        if (i >= 0) { finalOf.set(kept[i], r); kept[i] = r; } else kept.push(r);
      }
      g.reps = kept; // special-session / special pre-election reports are all kept: each covers its own days and the cover sheets carry no totals
    }
    const lastOf = r => { while (finalOf.has(r)) r = finalOf.get(r); return r; };
    g.samePeriod = g.all.filter(r => !g.reps.includes(r)).map(r => ({ report: r.id, keptLaterReport: lastOf(r).id }));
    const desc = [...g.reps].reverse();
    // latest report: latest period end; among reports of the identical period, the one stating contributions maintained, then the later-received
    const later = (x, r) => r.end !== x.end ? r.end > x.end : r.start !== x.start ? false : (x.cash == null) !== (r.cash == null) ? r.cash != null : r.recv !== x.recv ? r.recv > x.recv : Number(r.id) > Number(x.id);
    g.last = g.reps.reduce((x, r) => later(x, r) ? r : x, g.reps[0]);
    if (g.role === 'COMM') {
      // committee type: the latest report on a committee form; a dissolution/correction report names its filer type on the cover sheet
      const main = desc.find(r => FORM_TYPE[r.form] && COMMITTEE_TYPES.has(FORM_TYPE[r.form]));
      const ct = main ? FORM_TYPE[main.form] : COMMITTEE_TYPES.has(g.last.ctype) ? g.last.ctype : ((idx.get(g.ident) || []).map(r => r.type).reverse().find(t => COMMITTEE_TYPES.has(t)) || g.last.ctype);
      g.ctype = ct; g.label = typeLabel(ct);
      const pr = desc.find(r => r.party || r.division);
      g.party = pr ? (PARTY[pr.party] || (pr.party === 'OTHER' ? pr.other || null : pr.party) || null) : null;
      g.local = /^M?CEC$/.test(ct) || desc.some(r => r.division === 'COUNTY') ? true : null;
    } else {
      const a = g.role === 'CAND' ? (acct.get(g.ident) || rowOf(g.ident, 'COH') || rowOf(g.ident, 'JCOH') || rowOf(g.ident, null)) : (rowOf(g.ident, g.role) || acct.get(g.ident) || rowOf(g.ident, null));
      g.acct = a;
      const frow = (idx.get(g.ident) || []);
      const o = desc.map(r => r.seek).find(usable) || desc.map(r => r.hold).find(usable) || (a && a.offices.find(usable)) || frow.flatMap(r => r.offices).find(usable) || null;
      g.code = o ? o[0] : null;
      if (g.role === 'SPK') { g.officeLabel = typeLabel('SPK'); g.district = o && STATE_OFFICE[o[0]] && !STATEWIDE.test(o[0]) ? districtOf(o, false) : null; g.dnum = o ? distNorm(o[1]) : ''; }
      else if (o) {
        g.officeLabel = officeLabel(o);
        g.district = STATE_OFFICE[o[0]] ? (STATEWIDE.test(o[0]) ? null : districtOf(o, false)) : districtOf(o, true);
        g.dnum = distNorm(o[1]);
        g.local = (g.role === 'SCC' ? (desc.some(r => r.division === 'COUNTY') || o[0] === 'PARTYCHAIRCO') : !STATE_OFFICE[o[0]] && !NOT_LOCAL.has(o[0])) ? true : null;
      } else { g.officeLabel = null; g.district = null; g.dnum = ''; }
      if (g.role === 'SCC') { const pr = desc.find(r => r.party); g.party = pr ? (PARTY[pr.party] || (pr.party === 'OTHER' ? pr.other || null : pr.party)) : null; }
    }
    records.push(g);
  }
  const reports = new Map();
  for (const g of records) for (const r of g.reps) { r.g = g; reports.set(r.id, r); }
  tick(`records ${records.length}, reports ${reports.size}`);

  // 4. officeholder links: roster office + district + surname against the account's offices (candidate accounts, state offices)
  const linkOf = new Map(); const unmatched = [];
  const offsOf = new Map();
  for (const a of acct.values()) offsOf.set(a.ident, a.offices.map(([c, d]) => [c, distNorm(d)]));
  for (const g of records) if (g.role === 'CAND' && STATE_OFFICE[g.code] && offsOf.has(g.ident)) offsOf.get(g.ident).push([g.code, g.dnum]);
  for (const p of roster) {
    const code = OFFICE[p.office]; if (!code) { unmatched.push(p.name + ' (office ' + p.office + ')'); continue; }
    const words = fold(p.name.replace(/,.*$/, '')).split(' ');
    const lastTok = words[words.length - 1];
    const cands = [...acct.values()].filter(f => offsOf.get(f.ident).some(([o, d]) => o === code && (!/^(STATESEN|STATEREP)$/.test(code) || d === String(Number(p.district))))
      && (f.last.split(' ').includes(lastTok) || f.last.replace(/ /g, '') === words.slice(1).join('')));
    let pick = cands;
    if (pick.length > 1) pick = cands.filter(f => f.status === 'CURRENT_OFFICEHOLDER');
    if (pick.length === 1) linkOf.set(pick[0].ident, p); else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${cands.length} candidates)`);
  }

  // 5. itemized contributions and expenditures on those reports, summed per record
  let xInRegular = 0;
  const isRep = line => { const r = reports.get(repOf(line)); if (r && r.x) xInRegular++; return !!r; };
  let rowsC = 0, rowsE = 0; const itemFlag = new Map(), schedN = new Map();
  const isX = line => { const r = reports.get(repOf(line)); return !!r && r.x; };
  const onContrib = (r, h) => {
      const rep = reports.get(r[h.reportInfoIdent]); if (!rep) return;
      const amt = cents(L.num(r[h.contributionAmount]));
      const sc = r[h.schedFormTypeCd], [sdesc, scat] = sched.get(sc) || [sc, 'CONTRIBUTION'];
      schedN.set(sc + ' ' + scat, (schedN.get(sc + ' ' + scat) || 0) + 1);
      rowsC++;
      itemFlag.set(r[h.itemizeFlag], (itemFlag.get(r[h.itemizeFlag]) || 0) + 1);
      const g = rep.g;
      const nm = personName(r[h.contributorNameFirst], r[h.contributorNameLast], r[h.contributorNameSuffixCd], r[h.contributorNameOrganization], r[h.contributorPersentTypeCd]);
      if (scat === 'EXPENDITURE') { // filed in the contribution records under an expenditure schedule: published as a payment
        rep.expSum += amt; rep.expN++;
        const m = g.exp || (g.exp = new Map()); const purpose = [ws(r[h.contributionDescr]), `Schedule ${sc}: ${sdesc}`].filter(Boolean).join(' — ');
        let e = m.get(nm.toUpperCase()); if (!e) { e = [nm, 0, 0, purpose, -Infinity]; m.set(nm.toUpperCase(), e); }
        e[1] += amt; e[2]++; if (amt > e[4]) { e[4] = amt; e[3] = purpose; }
        return;
      }
      const isCon = scat === 'CONTRIBUTION';
      if (isCon) { rep.item += amt; rep.itemN++; }
      const m = g.con || (g.con = new Map());
      const place = [ws(r[h.contributorStreetCity]), ws(r[h.contributorStreetStateCd]) || ws(r[h.contributorStreetCountryCd])].filter(Boolean).join(', ');
      // credits/refunds (schedule K) are listed apart from contributions, labeled with the TEC's schedule description
      const work = isCon ? [ws(r[h.contributorEmployer]), ws(r[h.contributorOccupation])].filter(Boolean).join(' / ') : `Schedule ${sc}: ${sdesc}`;
      const k = nm.toUpperCase() + '|' + place.toUpperCase() + (isCon ? '' : '|' + sc);
      let e = m.get(k); if (!e) { e = [nm, 0, 0, place, '', isCon]; m.set(k, e); }
      e[1] += amt; e[2]++; if (work) e[4] = work;
  };
  for (const f of process.env.TX_FILES ? contribFiles.slice(0, Number(process.env.TX_FILES)) : contribFiles) {
    await eachRow(path.join(dir, f), onContrib, isRep);
    if (/0$/.test(f)) tick(`${f} contribution rows ${rowsC}`);
  }
  const rowsCReg = rowsC;
  for (const f of ['cont_ss.csv', 'cont_t.csv']) { extract(zip, dir, [f]); await eachRow(path.join(dir, f), onContrib, isX); }
  tick(`contribution rows ${rowsC} (${rowsC - rowsCReg} from special-session / special pre-election reports); itemizeFlag ${JSON.stringify([...itemFlag])}`);
  const onExpend = (r, h) => {
      const rep = reports.get(r[h.reportInfoIdent]); if (!rep) return;
      const amt = cents(L.num(r[h.expendAmount])); rowsE++;
      rep.expSum += amt; rep.expN++;
      const g = rep.g; const m = g.exp || (g.exp = new Map());
      const nm = personName(r[h.payeeNameFirst], r[h.payeeNameLast], r[h.payeeNameSuffixCd], r[h.payeeNameOrganization], r[h.payeePersentTypeCd]);
      const purpose = [ws(r[h.expendDescr]), cat.get(r[h.expendCatCd]) || ws(r[h.expendCatDescr])].filter(Boolean).join(' — ');
      const k = nm.toUpperCase();
      let e = m.get(k); if (!e) { e = [nm, 0, 0, purpose, -Infinity]; m.set(k, e); }
      e[1] += amt; e[2]++; if (amt > e[4]) { e[4] = amt; e[3] = purpose; } // purpose of the largest payment
  };
  for (const f of process.env.TX_FILES ? expendFiles.slice(0, Number(process.env.TX_FILES)) : expendFiles) await eachRow(path.join(dir, f), onExpend, isRep);
  const rowsEReg = rowsE;
  extract(zip, dir, ['expn_t.csv']); await eachRow(path.join(dir, 'expn_t.csv'), onExpend, isX);
  tick(`expenditure rows ${rowsE} (${rowsE - rowsEReg} from special pre-election reports); rows of special reports found in the regular files: ${xInRegular}`);

  // 6. agency-stated figures
  // 6a. per-report totals (TEC C&E totals PDFs, every due date the TEC lists for 2020-2026)
  fs.mkdirSync(path.join(L.RAW, ST), { recursive: true });
  const totPdfs = links(getPaced(TOT_PAGE, 'totals-page.html'), /\/data\/search\/cf\/\d{4}\/CandE[^/]*\.pdf$/i);
  const stated = new Map();
  for (const u of totPdfs) {
    let f; try { f = getPaced(u); } catch (e) { console.log('no PDF', u); continue; }
    // -layout misaligns this PDF's value column; -table keeps each value on its label's line
    const t = pdfText(f, ['-table']);
    let blocks = 0, got = 0;
    for (const blk of t.split(/(?=Report Number:)/).slice(1)) {
      const no = /^Report Number:\s*(\d+)/.exec(blk); if (!no) continue; blocks++;
      const v = re => { const m = re.exec(blk); return m ? cents(L.num(m[1])) : null; };
      const c = v(/^Total Political Contributions\s{2,}(-?[\d,]+\.\d\d)\s*$/m), e = v(/^Total Political Expenditures\s{2,}(-?[\d,]+\.\d\d)\s*$/m), m = v(/^Total Political Contributions Maintained.*?Period\s+(-?[\d,]+\.\d\d)\s*$/m);
      if (c != null && e != null) { stated.set(no[1], { c, e, m, url: u }); got++; }
    }
    console.log('C&E totals', path.basename(u), blocks, 'reports,', got, 'read');
  }
  // 6b. per-report contributions maintained (TEC "Total Contributions Maintained" PDFs: monthly PAC, pre-election, semiannual)
  const cohPdfs = links(getPaced(COH_PAGE, 'contributions-maintained-page.html'), /\/data\/search\/cf\/\d{4}\/(MPAC_)?CashOnHand_[^/]*\.pdf$/i);
  const coh = new Map();
  for (const u of cohPdfs) {
    let f; try { f = getPaced(u); } catch (e) { console.log('no PDF', u); continue; }
    let n = 0;
    for (const line of pdfText(f, ['-raw']).split(/\r?\n/)) {
      const m = /^\s*(\d{8})\s+(\d{6,})\b(.*)$/.exec(line); if (!m) continue; n++;
      const c = /\$([\d,]+\.\d\d)/.exec(m[3]);
      coh.set(m[2], { cash: c ? cents(L.num(c[1])) : null, url: u, ident: m[1] });
    }
    console.log('contributions maintained', path.basename(u), n);
  }
  // 6c. calendar-year PAC totals (TEC "Cumulative PAC Only Yearly Totals" workbooks)
  const pacYear = new Map();
  const yearBooks = [];
  for (const u of links(path.join(L.RAW, ST, 'totals-page.html'), /\/data\/search\/cf\/\d{4}\/\d{4}_PACs_By_Total_Contribs\.xlsx$/i)) {
    const y = Number(/\/(\d{4})_PACs/.exec(u)[1]); const f = getPaced(u);
    const rows = readXlsx(f); const h = rows[0].map(x => x.toLowerCase());
    const ci = h.indexOf('contributions received'), ei = h.indexOf('political expenditures'), ii = h.indexOf('filer id');
    let n = 0; for (const r of rows.slice(1)) { if (!r[ii]) continue; pacYear.set(pad8(r[ii]) + '|' + y, { c: dollars(r[ci]), e: dollars(r[ei]), url: u }); n++; }
    yearBooks.push(u); console.log('PAC yearly totals', y, n);
  }

  // 7. filer records + checks
  fs.mkdirSync(path.join(__dirname, '../data'), { recursive: true });
  const dd = path.join(__dirname, '../data');
  for (const f of fs.readdirSync(dd)) if (/^TX(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  const parts = []; let cur = [], size = 0;
  const flushPart = () => { if (cur.length) { parts.push(zlib.gzipSync('{"filers":[' + cur.join(',') + ']}', { level: 9 })); cur = []; size = 0; } };
  const S = { n: 0, failed: [], filers: 0, linked: 0, cand: 0, nonCand: 0, local: 0, contribRows: 0, payeeRows: 0, byType: {}, byCycle: {}, itemizedBasis: 0, noReports: 0, outOfState: 0 };
  // a record is serialized as soon as it is built; each failing check is attached to it as a published discrepancy
  const emit = (rec, chks) => {
    S.n += chks.length;
    const bad = chks.filter(c => c.ours !== c.official);
    if (bad.length) { rec.issues = bad.map(c => ({ what: c.what, ours: c.ours, official: c.official })); for (const c of bad) S.failed.push({ who: rec.id || rec.name, cycle: rec.cycle, committee: rec.committee, what: c.what, ours: c.ours, official: c.official }); }
    const s = JSON.stringify(rec); cur.push(s); size += s.length; if (size > PART) flushPart();
    S.filers++; S.byCycle[rec.cycle] = (S.byCycle[rec.cycle] || 0) + 1;
    if (rec.type) { S.nonCand++; S.byType[rec.type] = (S.byType[rec.type] || 0) + 1; } else S.cand++;
    if (rec.local) S.local++;
    if (rec.id) S.linked++;
    S.contribRows += (rec.contributors || []).length; S.payeeRows += (rec.payees || []).length;
    if (rec.basis) S.itemizedBasis++;
  };
  const rank = { CAND: 0, SCC: 1, SPK: 2, COMM: 3 };
  records.sort((a, b) => a.year - b.year || rank[a.role] - rank[b.role] || a.ident.localeCompare(b.ident));
  const have = new Set(); // ident|year|role built from reports
  for (const g of records) {
    have.add(g.ident + '|' + g.year + '|' + g.role);
    const p = g.role === 'CAND' ? linkOf.get(g.ident) : null;
    const a = g.acct;
    const id = p && STATE_OFFICE[g.code] && g.code === OFFICE[p.office] && (!/^(STATESEN|STATEREP)$/.test(g.code) || g.dnum === String(Number(p.district))) ? p.id : null;
    const isC = g.role !== 'COMM';
    const name = isC ? (a ? a.name : g.last.cname) : (g.last.cname || (rowOf(g.ident, g.ctype) || {}).filerName || g.ident);
    const filerName = isC ? (a ? a.filerName : g.last.cname) : name;
    const cyc = cycleLabel(g.year), reps = g.reps;
    const committee = g.role === 'CAND' ? `${filerName} (candidate/officeholder account ${g.ident})`
      : g.role === 'SCC' ? `${filerName} (state/county chair candidate/officeholder account ${g.ident})`
      : g.role === 'SPK' ? `${filerName} (Speaker candidate account ${g.ident})`
      : `${filerName} (${g.label}, filer ID ${g.ident})`;
    const chks = []; const chk = (what, ours, official) => chks.push({ what, ours, official });
    // the unexpended-contributions reports cover a whole year by design; the overlap check is for the regular reports
    const seq = g.all.filter(r => r.form !== 'COHUC' && r.form !== 'SPKUC');
    let overlap = 0; for (let i = 1; i < seq.length; i++) if (seq[i].start <= seq[i - 1].end) overlap++;
    if (!g.extra) chk(`${cyc}: account ${g.ident} report periods do not overlap`, overlap, 0);
    // values the record publishes for a report: a blank cover total is 0.00 (every blank total on a report the TEC's C&E totals PDFs list is stated there as 0.00); Speaker candidate reports, whose cover sheets have no totals, take the report's itemized sum
    const useItem = g.role === 'SPK' || g.extra; // special-session / special pre-election reports: cover sheets carry no totals
    const effC = r => useItem && r.tb ? r.item : r.total, effS = r => useItem && r.sb ? r.expSum : r.spent;
    let basis = !!g.extra;
    for (const r of reps) {
      const tag = `${cyc}: report ${r.id} (${r.types || r.form} ${iso(r.end)})`;
      if (useItem && ((r.tb && r.item) || (r.sb && r.expSum))) basis = true;
      if (!useItem || !r.tb) chk(`${tag} itemized contributions (schedules A/AJ/C) = total − unitemized`, money(r.item), money(r.total - r.unit));
      const s = stated.get(r.id);
      if (s) {
        chk(`${tag} total contributions = TEC C&E totals`, money(effC(r)), money(s.c));
        chk(`${tag} total expenditures = TEC C&E totals`, money(effS(r)), money(s.e));
        if (s.m != null) chk(`${tag} contributions maintained = TEC C&E totals`, r.cash == null ? null : money(r.cash), money(s.m));
      }
      const c = coh.get(r.id);
      if (c && c.cash != null) chk(`${tag} contributions maintained = TEC total contributions maintained list`, r.cash == null ? null : money(r.cash), money(c.cash));
    }
    // PAC totals per calendar year: reports by period end year; the 2025 and 2026 workbooks count only reports that also
    // start in that year (2025: 4,998 of 5,032 figures agree that way, 4,694 by end year; 2020-2024 agree by end year)
    if (g.role === 'COMM') for (const y of [g.year - 1, g.year]) {
      const o = pacYear.get(g.ident + '|' + y); if (!o) continue;
      const inY = reps.filter(r => Number(r.end.slice(0, 4)) === y && (y < 2025 || Number(r.start.slice(0, 4)) === y));
      if (o.c != null) chk(`${y}: calendar-year contributions received = TEC cumulative PAC yearly totals`, money(inY.reduce((s, r) => s + effC(r), 0)), money(o.c));
      if (o.e != null) chk(`${y}: calendar-year political expenditures = TEC cumulative PAC yearly totals`, money(inY.reduce((s, r) => s + effS(r), 0)), money(o.e));
    }
    const last = g.last;
    const sum = f => money(reps.reduce((s, r) => s + f(r), 0));
    const conE = [...(g.con ? g.con.values() : [])].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
    const contributors = conE.map(e => [e[0], money(e[1]), e[2], e[3], e[4]]);
    const top = conE.filter(e => e[5] && e[1] > 0).slice(0, 10).map(e => [e[0], money(e[1])]);
    const payees = [...(g.exp ? g.exp.values() : [])].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(e => [e[0], money(e[1]), e[2], e[3]]);
    g.con = g.exp = null;
    const rec = isC
      ? { name, office: g.officeLabel, district: g.district, party: g.role === 'SCC' ? g.party || null : (p && id ? p.party : null), committee, id, cycle: cyc }
      : { name, office: g.label, type: g.label, district: null, party: g.party, committee, id: null, cycle: cyc };
    Object.assign(rec, { from: iso(reps[0].start), to: iso(last.end), raised: sum(effC), spent: sum(effS), cash: last.cash == null ? null : money(last.cash),
      top, contributors, payees, reports: reps.length, src: { url: SEARCH, label: `Texas Ethics Commission campaign finance search, filer ID ${g.ident}` } });
    if (basis) rec.basis = 'itemized records';
    if (g.local) rec.local = true;
    if (g.samePeriod.length) rec.samePeriod = g.samePeriod;
    emit(rec, chks);
  }
  tick(`${S.filers} records written from reports`);

  // 8. filers with no report in a period: the TEC's active lists (current period) and filers registered 2015-2026
  const lists = {};
  const readList = (name) => readXlsx(getPaced(CF + name));
  lists.pac = readList('PacList.xlsx'); lists.leg = readList('LEG_List.xlsx'); lists.cta = readList('CTA_Office_Sought.xlsx');
  const want = []; // { ident, role, year, name, type, src, office... }
  const listed = new Map(); // ident|role -> list entry (for the current period)
  for (const r of lists.pac.slice(1)) { const id = pad8(r[0]); listed.set(id + '|COMM', { ident: id, role: 'COMM', ctype: r[1], name: r[3], list: 'PacList.xlsx', since: r[5] }); }
  for (const r of lists.leg.slice(1)) { const id = pad8(r[0]); listed.set(id + '|COMM', { ident: id, role: 'COMM', ctype: 'LEG', name: r[1], list: 'LEG_List.xlsx' }); }
  for (const r of lists.cta.slice(1)) {
    const id = pad8(r[0]); const role = r[1] === 'SCC' ? 'SCC' : 'CAND';
    listed.set(id + '|' + role, { ident: id, role, ctype: r[1], name: r[2], list: 'CTA_Office_Sought.xlsx', officeHeld: r[3], dist: r[4], place: r[5], officeSought: r[7], county: r[8], dist2: r[9], place2: r[10] });
  }
  for (const e of listed.values()) if (!have.has(e.ident + '|' + LAST + '|' + e.role)) { want.push({ ...e, year: LAST }); }
  const hasAny = new Set(); for (const k of have) hasAny.add(k.split('|')[0]);
  const listedIds = new Set([...listed.values()].map(e => e.ident));
  for (const [ident, rows] of idx) {
    if (hasAny.has(ident) || listedIds.has(ident)) continue;
    const row = rows[rows.length - 1];
    const start = rows.map(r => r.start).filter(Boolean).sort().pop();
    const stop = rows.map(r => r.stop).filter(Boolean).sort().pop() || null;
    // registered in 2015-2026, or registered earlier and terminated in 2015-2026 (its registration falls in that period)
    const inR = d => d && d >= '20150101' && d <= `${LAST}1231`;
    // a filer the TEC's filer index flags ACTIVE (committee status or filer status) belongs to the current period
    const active = rows.some(r => r.cstatus === 'ACTIVE' || r.status === 'ACTIVE');
    if (!inR(start) && !inR(stop) && !active) continue;
    const role = rows.some(r => /^J?COH$/.test(r.type)) ? 'CAND' : rows.some(r => r.type === 'SCC') ? 'SCC' : rows.some(r => r.type === 'SPK') ? 'SPK' : 'COMM';
    want.push({ ident, role, year: inR(start) || inR(stop) ? electionYear(inR(start) ? start : stop) : LAST, name: null, ctype: null, regStart: start, regStop: stop });
  }
  want.sort((a, b) => a.year - b.year || rank[a.role] - rank[b.role] || a.ident.localeCompare(b.ident));
  for (const w of want) {
    const rows = idx.get(w.ident) || [];
    const isC = w.role !== 'COMM';
    const row = isC ? (w.role === 'CAND' ? acct.get(w.ident) : rowOf(w.ident, w.role)) || rows[rows.length - 1] : rowOf(w.ident, w.ctype) || [...rows].reverse().find(r => COMMITTEE_TYPES.has(r.type)) || rows[rows.length - 1];
    const ctype = w.ctype && COMMITTEE_TYPES.has(w.ctype) ? w.ctype : (row && COMMITTEE_TYPES.has(row.type) ? row.type : w.ctype);
    const label = typeLabel(ctype);
    const nm = isC ? (row ? row.name : w.name) : (w.name || (row ? row.filerName : w.ident));
    const filerName = isC ? (row ? row.filerName : w.name) : nm;
    const cyc = cycleLabel(w.year);
    const committee = w.role === 'CAND' ? `${filerName} (candidate/officeholder account ${w.ident})` : w.role === 'SCC' ? `${filerName} (state/county chair candidate/officeholder account ${w.ident})` : w.role === 'SPK' ? `${filerName} (Speaker candidate account ${w.ident})` : `${filerName} (${label}, filer ID ${w.ident})`;
    let rec;
    if (isC) {
      // a filer on the TEC's active candidate/officeholder list: office sought (else held) as that list states it; otherwise the filer index
      const listText = w.list ? ws(w.officeSought || w.officeHeld) : '';
      const o = listText ? ['', w.dist2 || w.dist, w.place2 || w.place, '', w.county] : row ? row.offices.find(usable) : null;
      const norm = s => s.toLowerCase().replace(/,\s*/g, ', ');
      const code = listText ? Object.keys(STATE_OFFICE).find(k => norm(STATE_OFFICE[k]) === norm(listText)) || Object.keys(OFFICE_DESC).find(k => norm(OFFICE_DESC[k]) === norm(listText)) || null : o ? o[0] : null;
      const officeLabelTxt = w.role === 'SPK' ? typeLabel('SPK') : listText || (o ? officeLabel(o) : null);
      rec = { name: nm, office: officeLabelTxt, district: o ? (STATE_OFFICE[code] ? (STATEWIDE.test(code) ? null : districtOf(o, false)) : districtOf(o, true)) : null, party: null, committee, id: null, cycle: cyc };
      if (w.role === 'SCC' ? code === 'PARTYCHAIRCO' : code && !STATE_OFFICE[code] && !NOT_LOCAL.has(code)) rec.local = true;
    } else {
      rec = { name: nm, office: label, type: label, district: null, party: null, committee, id: null, cycle: cyc };
      if (/^M?CEC$/.test(ctype || '')) rec.local = true;
    }
    Object.assign(rec, { from: w.regStart ? iso(w.regStart) : null, to: w.regStop ? iso(w.regStop) : null, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [], reports: 0,
      src: w.list ? { url: CF + w.list, label: `Texas Ethics Commission active filer list ${w.list}, filer ID ${w.ident}` } : { url: SEARCH, label: `Texas Ethics Commission campaign finance search, filer ID ${w.ident}` } });
    S.noReports++;
    emit(rec, []);
  }
  tick(`${S.noReports} filers listed or registered without a report`);

  // 9. out-of-state committees (the TEC's list of committees that sent it out-of-state reports; one record per committee and period)
  const fecFile = getPaced(CF + 'FEC_List.pdf');
  const fec = []; let curC = null;
  const MONTHS = 'January February March April May June July August September October November December'.split(' ');
  for (const line of pdfText(fecFile, ['-layout']).replace(/\f/g, '').split(/\r?\n/)) {
    const m = /^(\S.*?)\s*\[([A-Za-z0-9]+)\]\s*$/.exec(line);
    if (m) { curC = { name: ws(m[1]), fecId: m[2], dates: [] }; fec.push(curC); continue; }
    const d = /^\s+([A-Z][a-z]+) (\d{4})\s*$/.exec(line);
    if (d && curC && MONTHS.includes(d[1])) curC.dates.push([Number(d[2]), MONTHS.indexOf(d[1]) + 1]);
  }
  const oosLabel = 'Out-of-State Committee';
  for (const c of fec) {
    const byY = new Map();
    for (const [y, mo] of c.dates) { const ey = y % 2 ? y + 1 : y; if (ey < FIRST || ey > LAST) continue; const e = byY.get(ey) || { n: 0, min: null, max: null }; e.n++; const k = `${y}-${String(mo).padStart(2, '0')}`; if (!e.min || k < e.min) e.min = k; if (!e.max || k > e.max) e.max = k; byY.set(ey, e); }
    for (const [ey, e] of [...byY].sort((a, b) => a[0] - b[0])) {
      S.outOfState++;
      emit({ name: c.name, office: oosLabel, type: oosLabel, district: null, party: null, committee: `${c.name} (${oosLabel}, ${c.fecId})`, id: null, cycle: cycleLabel(ey), from: null, to: null,
        raised: null, spent: null, cash: null, top: [], contributors: [], payees: [], reports: e.n, received: { first: e.min, last: e.max },
        src: { url: CF + 'FEC_List.pdf', label: `Texas Ethics Commission out-of-state committees list, ${c.fecId}` } }, []);
    }
  }
  tick(`${S.outOfState} out-of-state committee records from ${fec.length} committees`);
  flushPart();

  if (unmatched.length) console.log('roster not linked:', unmatched.join('; '));
  const out = { state: ST, authority: 'Texas Ethics Commission',
    cycle: `Two-year periods Jan 1 (odd year) – Dec 31 (even year), labeled by the election year, ${FIRST}–${LAST}; Texas defines no election cycle. Each report counts in the period containing its period end date.`,
    built: (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date()),
    sources: [{ label: 'TEC campaign finance downloadable database (TEC_CF_CSV.zip)', url: DB_PAGE }, { label: 'TEC political contribution and expenditure totals', url: TOT_PAGE }, { label: 'TEC total contributions maintained', url: COH_PAGE }, { label: 'TEC active campaign filer lists', url: LISTS_PAGE }],
    checks: { n: S.n, failed: S.failed },
    notes: ['Filers: every filer in the TEC filer index with a report in the periods 2016–2026, one record per filer, role and period. Candidate/officeholder accounts (TEC filer types COH and JCOH) for every office, state and local; state/county party chairs; candidates for Speaker of the Texas House; and every committee type the TEC lists: general-purpose committees, monthly filing general-purpose committees, specific-purpose committees (also judicial and state/county), county executive committees, political parties, direct campaign expenditure filers, legislative caucuses and as-if specific-purpose committees. Filers on the TEC\'s active lists, filers the TEC\'s filer index flags ACTIVE, and filers registered or terminated in 2015–2026 appear with their registration dates where it states them; the out-of-state committees on the TEC\'s list appear with the months of their reports.',
      'Candidate office = office sought on the period\'s latest report, else office held, else the TEC filer index (as filed). Committees: office and type = the TEC\'s own description of the committee form. Candidate account reports: COH, JCOH, CORCOH, CORJCOH, COHFR, COHUC; chair reports: SCCOH, SCCOHFR; Speaker reports: SPK, SPKUC, CORSPK; all other forms are committee reports.',
      'raised/spent: sums of the cover-sheet totals of the period\'s non-superseded reports (a blank total on the cover sheet is 0.00, as the TEC\'s own C&E totals state it). Speaker candidate reports, and filers whose reports in a period are all special-session or special pre-election reports (cover_ss.csv, cover_t.csv), take the sum of the reports\' itemized records, basis \'itemized records\'. cash: contributions maintained on the period\'s latest report. Where two non-superseded reports of the same report type cover the identical period and are the same filing again (a correction form of the same filer type, or identical cover figures), the later-received one supplies the totals; reports of the same period that differ (another report type, another form with different figures) are all counted.',
      'contributors: every itemized contribution (contribs_##.csv, cont_ss.csv, cont_t.csv, schedules A/AJ/C) on those reports, summed by name + city/state as filed; schedule K records (interest, credits, refunds, contributions returned to filer) carry their schedule\'s name. payees: every itemized expenditure (expend_##.csv, expn_t.csv, schedules F–I, plus contribution records filed under an expenditure schedule) summed by payee name; purpose = description and category of the largest payment.',
      'Special-session and special pre-election reports are the TEC\'s separate files; the TEC re-reports their contents on the next regular report, so they are counted for a filer only in periods without a regular report.',
      'Party is shown for linked officeholders and where the TEC states it on a chair or party report.'],
    filers: [], dropped: [] };
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `TX.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, 'TX.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(`TX ${S.filers} filers (${S.cand} candidate, ${S.nonCand} non-candidate, ${S.linked} linked, ${S.local} local); ${S.contribRows} contributor rows, ${S.payeeRows} payee rows; ${S.n} checks, ${S.failed.length} failed; ${parts.length} parts`);
  console.log('by type', JSON.stringify(S.byType)); console.log('by cycle', JSON.stringify(S.byCycle)); console.log('no-report records', S.noReports, 'out-of-state', S.outOfState, 'itemized basis', S.itemizedBasis);
}
main().catch(e => { console.error(e); process.exit(1); });
