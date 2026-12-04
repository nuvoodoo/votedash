'use strict';
// Texas: Texas Ethics Commission (TEC) campaign finance bulk database (TEC_CF_CSV.zip, all electronically filed reports and
// paper reports keyed by TEC staff). Every candidate/officeholder account (filer types COH and JCOH) whose office in a
// period is a state office: legislature, statewide executive offices, State Board of Education, Supreme Court, Court of
// Criminal Appeals, courts of appeals and state district courts. District attorneys, county offices, senior judges and party
// chairs are not state offices and are left out; specific-purpose committees (e.g. Texans for Greg Abbott) are not
// candidate accounts and are left out.
// Texas defines no election cycle: two-year periods Jan 1 (odd year) – Dec 31 (even year), labeled by the election year,
// 2016 through 2026; each report belongs to the period containing its period end date.
// Per report the cover sheet (cover.csv) states total political contributions, unitemized contributions, total
// expenditures and contributions maintained (cash) at period end. raised/spent = sum of the period's non-superseded reports
// (null when any report in the period states no totals), cash = contributions maintained on the period's latest report.
// Checks per report: sum of itemized contributions (contribs_##.csv) = total − unitemized contributions (cover lines 1–2);
// report periods within a filer's two-year period do not overlap; for 2025–26 the cover totals = the TEC's own "Political
// Contribution and Expenditure Totals" PDFs for the report due dates it publishes.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'TX';
const ZIP_URL = 'https://prd.tecprd.ethicsefile.com/public/cf/public/TEC_CF_CSV.zip';
const DB_PAGE = 'https://www.ethics.texas.gov/data-reports/campaign-finance/downloadable-database/';
const TOT_PAGE = 'https://www.ethics.texas.gov/data-reports/campaign-finance/contribution-expenditure-totals/';
const SEARCH = 'https://www.ethics.texas.gov/data-reports/campaign-finance/search/';
const TOT_PDFS = [ // agency-stated per-report totals (report due date → PDF)
  'https://www.ethics.texas.gov/data/search/cf/2025/CandE072025.pdf',
  'https://www.ethics.texas.gov/data/search/cf/2026/CandE012026.pdf',
  'https://www.ethics.texas.gov/data/search/cf/2026/CandE30020226.pdf',
  'https://www.ethics.texas.gov/data/search/cf/2026/CandE08022326.pdf',
  'https://www.ethics.texas.gov/data/search/cf/2026/CandE072026.pdf',
  'https://www.ethics.texas.gov/data/search/cf/2026/CandE30100526.pdf',
];
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const FIRST = 2016, LAST = 2026; // election years

// roster office → TEC office code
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
// TEC forms (CFS-Codes.txt) for candidate/officeholder reports: regular, judicial, correction affidavits, final report,
// unexpended contributions
const CAND_FORMS = new Set(['COH', 'JCOH', 'CORCOH', 'CORJCOH', 'COHFR', 'COHUC']);
const STATEWIDE =/^(GOVERNOR|LTGOVERNOR|ATTYGEN|COMPTROLLER|LANDCOMM|AGRICULTUR|RRCOMM|RRCOMM_UNEXPIRED|SOS|CHIEFJUSTICE_SC|JUSTICE_SC|PRESIDINGJUDGE_COCA|JUDGE_COCA)$/;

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

// extract named members of the zip once (tar.exe reads zip archives)
function extract(zip, dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  const missing = names.filter(n => !fs.existsSync(path.join(dir, n)));
  if (missing.length) execFileSync('tar.exe', ['-xf', zip, '-C', dir, ...missing], { windowsHide: true, maxBuffer: 1 << 26 });
  return names.map(n => path.join(dir, n));
}
// stream a CSV file row by row (quoted fields may span lines); pre(line) may skip a record before parsing
async function eachRow(f, fn, pre) {
  const rl = readline.createInterface({ input: fs.createReadStream(f, 'utf8'), crlfDelay: Infinity });
  let head = null, buf = '', skip = false;
  for await (const line of rl) {
    if (skip) { if (odd(line)) skip = false; continue; } // rest of a skipped record whose quoted field spans lines
    if (!buf && head && pre && !pre(line)) { if (odd(line)) skip = true; continue; }
    buf = buf ? buf + '\n' + line : line;
    if (odd(buf)) continue;
    const row = L.csv(buf)[0] || []; buf = '';
    if (!head) { head = Object.fromEntries(row.map((k, i) => [k.replace(/^﻿/, ''), i])); continue; }
    fn(row, head);
  }
}

async function main() {
  const zip = L.get(ST, ZIP_URL);
  const dir = path.join(path.dirname(zip), 'TEC_CF_CSV');
  const members = execFileSync('tar.exe', ['-tf', zip], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 }).split(/\r?\n/).filter(Boolean);
  const contribFiles = members.filter(n => /^contribs_\d+\.csv$/.test(n));
  const expendFiles = members.filter(n => /^expend_\d+\.csv$/.test(n));
  extract(zip, dir, ['filers.csv', 'cover.csv', 'expn_catg.csv', ...contribFiles, ...expendFiles]);
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));

  // 1. candidate/officeholder accounts (COH, JCOH)
  const acct = new Map();
  await eachRow(path.join(dir, 'filers.csv'), (r, h) => {
    if (!/^J?COH$/.test(r[h.filerTypeCd])) return;
    acct.set(r[h.filerIdent], { ident: r[h.filerIdent], type: r[h.filerTypeCd], filerName: ws(r[h.filerName]),
      name: personName(r[h.filerNameFirst], r[h.filerNameLast], r[h.filerNameSuffixCd], r[h.filerNameOrganization], r[h.filerPersentTypeCd]),
      last: fold(r[h.filerNameLast]), status: r[h.filerFilerpersStatusCd],
      offices: [[r[h.contestSeekOfficeCd], r[h.contestSeekOfficeDistrict], r[h.contestSeekOfficePlace]], [r[h.ctaSeekOfficeCd], r[h.ctaSeekOfficeDistrict], r[h.ctaSeekOfficePlace]], [r[h.filerHoldOfficeCd], r[h.filerHoldOfficeDistrict], r[h.filerHoldOfficePlace]]] });
  });
  const cat = new Map();
  await eachRow(path.join(dir, 'expn_catg.csv'), (r, h) => cat.set(r[h.expendCategoryCodeValue], ws(r[h.expendCategoryCodeLabel])));
  // schedule code → [description, category] from the TEC's CFS-Codes.txt. contribs_##.csv also carries records filed under
  // schedules that are not political contributions (F1 expenditures, K credits/refunds); those are not part of the cover
  // sheet's "total political contributions"
  const sched = new Map();
  for (const m of fs.readFileSync(path.join(dir, 'CFS-Codes.txt'), 'utf8').matchAll(/^([A-Z0-9]+) {2,}(\S.*?\S) {2,}(CONTRIBUTION|CREDIT|EXPENDITURE|LOAN|PLEDGE)\s*$/gm)) sched.set(m[1], [m[2], m[3]]);

  // 2. non-superseded cover sheets whose period ends Jan 1, 2015 – Dec 31, 2026, grouped by account + two-year period
  const groups = new Map(); // ident|year → { ident, year, reps: [] }
  const stat = { reports: 0, blankContrib: 0, blankByKeyed: 0, keyed: 0 };
  await eachRow(path.join(dir, 'cover.csv'), (r, h) => {
    if (!acct.has(r[h.filerIdent]) || r[h.infoOnlyFlag] === 'Y') return;
    // candidate/officeholder report forms only: the same account also files Speaker-race reports (SPK, BRSSPK…) and, after
    // leaving office, "as-if specific-purpose committee" reports (ASIFSPAC); those are not candidate-account reports
    if (!CAND_FORMS.has(r[h.formTypeCd])) return;
    const end = r[h.periodEndDt];
    if (!(end >= `${FIRST - 1}0101` && end <= `${LAST}1231`)) return;
    // a blank contribution/expenditure total is 0.00: every blank total on a report the TEC's C&E totals PDFs list (2025–26,
    // ~2,900 cases) is stated there as 0.00. A blank contributions-maintained line has no figure in those PDFs → null.
    const amt = (k, z) => r[h[k]] === '' ? z : cents(L.num(r[h[k]]));
    const rep = { id: r[h.reportInfoIdent], ident: r[h.filerIdent], start: r[h.periodStartDt], end, recv: r[h.receivedDt], form: r[h.formTypeCd], src: r[h.sourceCategoryCd],
      types: Array.from({ length: 10 }, (_, i) => r[h['reportTypeCd' + (i + 1)]]).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join('/'),
      unit: amt('unitemizedContribAmount', 0), total: amt('totalContribAmount', 0), spent: amt('totalExpendAmount', 0), cash: amt('contribsMaintainedAmount', null),
      hold: [r[h.filerHoldOfficeCd], r[h.filerHoldOfficeDistrict], r[h.filerHoldOfficePlace]], seek: [r[h.filerSeekOfficeCd], r[h.filerSeekOfficeDistrict], r[h.filerSeekOfficePlace]],
      item: 0, itemN: 0 };
    stat.reports++;
    if (r[h.totalContribAmount] === '') { stat.blankContrib++; if (rep.src === 'KEYED') stat.blankByKeyed++; }
    if (rep.src === 'KEYED') stat.keyed++;
    const year = electionYear(end), k = rep.ident + '|' + year;
    const g = groups.get(k) || { ident: rep.ident, year, reps: [] }; g.reps.push(rep); groups.set(k, g);
  });

  // 3. office per account + period: latest report's office sought, else office held, else the filer index (as filed)
  const usable = ([c]) => c && c !== 'NONE';
  const records = [];
  for (const g of groups.values()) {
    g.reps.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    // two non-superseded reports for the identical period (e.g. a correction the TEC did not mark as superseding the
    // earlier one): the overlap check counts both; totals and itemized records use only the later-received report
    g.all = g.reps;
    const byPeriod = new Map();
    for (const r of g.reps) { const k = r.start + r.end, x = byPeriod.get(k); if (!x || r.recv > x.recv || (r.recv === x.recv && Number(r.id) > Number(x.id))) byPeriod.set(k, r); }
    g.reps = g.reps.filter(r => byPeriod.get(r.start + r.end) === r);
    g.samePeriod = g.all.filter(r => !g.reps.includes(r)).map(r => ({ report: r.id, keptLaterReport: byPeriod.get(r.start + r.end).id }));
    const desc = [...g.reps].reverse();
    const o = desc.map(r => r.seek).find(usable) || desc.map(r => r.hold).find(usable) || acct.get(g.ident).offices.find(usable);
    if (!o || !STATE_OFFICE[o[0]]) continue;
    g.code = o[0];
    g.district = STATEWIDE.test(o[0]) ? null : (distNorm(o[1]) ? distNorm(o[1]) + (ws(o[2]) ? ', place ' + distNorm(o[2]) : '') : (ws(o[2]) ? 'place ' + distNorm(o[2]) : null));
    g.dnum = distNorm(o[1]);
    records.push(g);
  }
  const reports = new Map();
  for (const g of records) for (const r of g.reps) { r.g = g; reports.set(r.id, r); }
  console.log('accounts', acct.size, 'state-office account-periods', records.length, 'reports', reports.size, stat);

  // 4. officeholder links: roster office + district + surname against the account's offices
  const linkOf = new Map(); const unmatched = [];
  const offsOf = new Map();
  for (const a of acct.values()) offsOf.set(a.ident, a.offices.map(([c, d]) => [c, distNorm(d)]));
  for (const g of records) offsOf.get(g.ident).push([g.code, g.dnum]);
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

  // 5. itemized contributions and expenditures on those reports, summed per account-period
  const isRep = line => reports.has(line.split(',', 5)[3]);
  let rowsC = 0, rowsE = 0; const itemFlag = new Map(), schedN = new Map();
  for (const f of contribFiles) {
    await eachRow(path.join(dir, f), (r, h) => {
      const rep = reports.get(r[h.reportInfoIdent]); if (!rep) return;
      const amt = cents(L.num(r[h.contributionAmount]));
      const sc = r[h.schedFormTypeCd], [sdesc, scat] = sched.get(sc) || [sc, 'CONTRIBUTION'];
      schedN.set(sc + ' ' + scat, (schedN.get(sc + ' ' + scat) || 0) + 1);
      rowsC++;
      itemFlag.set(r[h.itemizeFlag], (itemFlag.get(r[h.itemizeFlag]) || 0) + 1);
      const g = rep.g;
      const nm = personName(r[h.contributorNameFirst], r[h.contributorNameLast], r[h.contributorNameSuffixCd], r[h.contributorNameOrganization], r[h.contributorPersentTypeCd]);
      if (scat === 'EXPENDITURE') { // filed in the contribution records under an expenditure schedule: published as a payment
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
    }, isRep);
    process.stdout.write(`${f} ${rowsC}\r`);
  }
  console.log('\ncontribution rows', rowsC, 'itemizeFlag', [...itemFlag], 'schedules', [...schedN]);
  for (const f of expendFiles) {
    await eachRow(path.join(dir, f), (r, h) => {
      const rep = reports.get(r[h.reportInfoIdent]); if (!rep) return;
      const amt = cents(L.num(r[h.expendAmount])); rowsE++;
      const g = rep.g; const m = g.exp || (g.exp = new Map());
      const nm = personName(r[h.payeeNameFirst], r[h.payeeNameLast], r[h.payeeNameSuffixCd], r[h.payeeNameOrganization], r[h.payeePersentTypeCd]);
      const purpose = [ws(r[h.expendDescr]), cat.get(r[h.expendCatCd]) || ws(r[h.expendCatDescr])].filter(Boolean).join(' — ');
      const k = nm.toUpperCase();
      let e = m.get(k); if (!e) { e = [nm, 0, 0, purpose, -Infinity]; m.set(k, e); }
      e[1] += amt; e[2]++; if (amt > e[4]) { e[4] = amt; e[3] = purpose; } // purpose of the largest payment
    }, isRep);
    process.stdout.write(`${f} ${rowsE}\r`);
  }
  console.log('\nexpenditure rows', rowsE);

  // 6. agency-stated per-report totals (TEC C&E PDFs, 2025–26 due dates)
  const stated = new Map();
  for (const u of TOT_PDFS) {
    let f; try { f = L.get(ST, u); } catch (e) { console.log('no PDF', u); continue; }
    // -layout misaligns this PDF's value column; -table keeps each value on its label's line
    const t = execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
    for (const blk of t.split(/(?=Report Number:)/).slice(1)) {
      const no = /^Report Number:\s*(\d+)/.exec(blk); if (!no) continue;
      const v = re => { const m = re.exec(blk); return m ? cents(L.num(m[1])) : null; };
      const c = v(/^Total Political Contributions\s{2,}(-?[\d,]+\.\d\d)\s*$/m), e = v(/^Total Political Expenditures\s{2,}(-?[\d,]+\.\d\d)\s*$/m), m = v(/^Total Political Contributions Maintained.*?Period\s+(-?[\d,]+\.\d\d)\s*$/m);
      if (c != null && e != null) stated.set(no[1], { c, e, m, url: u });
    }
  }

  // 7. filer records + checks
  const filers = [], checks = [];
  let linked = 0, nullRaised = 0, contribRows = 0, payeeRows = 0;
  records.sort((a, b) => a.year - b.year || a.ident.localeCompare(b.ident));
  for (const g of records) {
    const a = acct.get(g.ident), p = linkOf.get(g.ident);
    const id = p && g.code === OFFICE[p.office] && (!/^(STATESEN|STATEREP)$/.test(g.code) || g.dnum === String(Number(p.district))) ? p.id : null;
    if (id) linked++;
    const who = id || a.name, cyc = cycleLabel(g.year), reps = g.reps;
    const committee = `${a.filerName} (candidate/officeholder account ${g.ident})`;
    // cycle + committee tie each check to this one record (lib.write attaches by who, which repeats across cycles and namesakes)
    const chk = (what, ours, official) => checks.push({ who, cycle: cyc, committee, what, ours, official });
    // the unexpended-contributions report (COHUC) covers a whole year by design; the overlap check is for the regular reports
    const seq = g.all.filter(r => r.form !== 'COHUC');
    let overlap = 0; for (let i = 1; i < seq.length; i++) if (seq[i].start <= seq[i - 1].end) overlap++;
    chk(`${cyc}: account ${g.ident} report periods do not overlap`, overlap, 0);
    for (const r of reps) {
      const tag = `${cyc}: report ${r.id} (${r.types || r.form} ${iso(r.end)})`;
      if (r.total != null && r.unit != null) chk(`${tag} itemized contributions (schedules A/AJ/C) = total − unitemized`, money(r.item), money(r.total - r.unit));
      const s = stated.get(r.id);
      if (s) {
        chk(`${tag} total contributions = TEC C&E totals`, r.total == null ? null : money(r.total), money(s.c));
        chk(`${tag} total expenditures = TEC C&E totals`, r.spent == null ? null : money(r.spent), money(s.e));
        if (s.m != null) chk(`${tag} contributions maintained = TEC C&E totals`, r.cash == null ? null : money(r.cash), money(s.m));
      }
    }
    const last = reps.reduce((x, r) => r.end > x.end ? r : x, reps[0]);
    const sum = k => money(reps.reduce((s, r) => s + r[k], 0));
    const conE = [...(g.con ? g.con.values() : [])].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
    const contributors = conE.map(e => [e[0], money(e[1]), e[2], e[3], e[4]]);
    const top = conE.filter(e => e[5] && e[1] > 0).slice(0, 10).map(e => [e[0], money(e[1])]);
    const payees = [...(g.exp ? g.exp.values() : [])].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(e => [e[0], money(e[1]), e[2], e[3]]);
    g.con = g.exp = null;
    contribRows += contributors.length; payeeRows += payees.length;
    const raised = sum('total'); if (last.cash == null) nullRaised++;
    const rec = { name: a.name, office: STATE_OFFICE[g.code], district: g.district, party: p && id ? p.party : null,
      committee, id, cycle: cyc,
      from: iso(reps[0].start), to: iso(last.end), raised, spent: sum('spent'), cash: last.cash == null ? null : money(last.cash),
      top, contributors, payees, reports: reps.length,
      src: { url: SEARCH, label: `Texas Ethics Commission campaign finance search, filer ID ${g.ident}` } };
    if (g.samePeriod.length) rec.samePeriod = g.samePeriod;
    filers.push(rec);
  }
  if (unmatched.length) console.log('roster not linked:', unmatched.join('; '));
  console.log('records', filers.length, 'linked', linked, 'cash null (latest report states none)', nullRaised, 'contributor rows', contribRows, 'payee rows', payeeRows);
  L.write(ST, { authority: 'Texas Ethics Commission',
    cycle: `Two-year periods Jan 1 (odd year) – Dec 31 (even year), labeled by the election year, ${FIRST}–${LAST}; Texas defines no election cycle. Each report counts in the period containing its period end date.`,
    sources: [{ label: 'TEC campaign finance downloadable database (TEC_CF_CSV.zip)', url: DB_PAGE }, { label: 'TEC political contribution and expenditure totals', url: TOT_PAGE }],
    filers, checks,
    notes: ['Filers: every candidate/officeholder account (TEC filer types COH and JCOH) whose office in the period is a state office (legislature, statewide executive, State Board of Education, Supreme Court, Court of Criminal Appeals, courts of appeals, state district courts). Office = office sought on the period\'s latest report, else office held, else the TEC filer index. Reports: candidate/officeholder forms only (COH, JCOH, CORCOH, CORJCOH, COHFR, COHUC); Speaker-race and as-if specific-purpose committee reports filed under the same account are not included.',
      'raised/spent: sums of the cover-sheet totals of the period\'s non-superseded reports (a blank total on the cover sheet is 0.00, as the TEC\'s own C&E totals state it). cash: contributions maintained on the period\'s latest report (null when that report states none). Where two non-superseded reports cover the identical period, only the later-received one is counted (listed in samePeriod) and the overlap check is published as a discrepancy.',
      'contributors: every itemized contribution (contribs_##.csv, schedules A/AJ/C) on those reports, summed by name + city/state as filed; records the same files carry under schedule K (interest, credits, refunds, contributions returned to filer) are listed separately with that schedule named. payees: every itemized expenditure (expend_##.csv, schedules F–I, plus contribution records filed under an expenditure schedule) summed by payee name; purpose = description and category of the largest payment.',
      'Party is not stated on TEC candidate reports; it is shown only for linked officeholders.'] });
}
main().catch(e => { console.error(e); process.exit(1); });
