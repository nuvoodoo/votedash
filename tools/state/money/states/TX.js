'use strict';
// Texas: Texas Ethics Commission (TEC) campaign finance bulk database (TEC_CF_CSV.zip, all electronically filed reports).
// Officeholder accounts (filer type COH) file their own reports; the cover sheet (cover.csv) states each report's total
// political contributions, unitemized contributions, total expenditures and contributions maintained (cash) at period end.
// Period: every non-superseded COH report whose period ends after Jan 1, 2025 (Texas has no defined cycle).
// Checks per report: sum of itemized contributions (contribs_##.csv) = total contributions − unitemized contributions (cover
// sheet lines 1–2), and the cover totals = the TEC's own "Political Contribution and Expenditure Totals" PDFs for the
// report due dates it publishes.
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
const FROM = '20250101';

const OFFICE = { upper: 'STATESEN', lower: 'STATEREP', 'Governor': 'GOVERNOR', 'Lieutenant Governor': 'LTGOVERNOR', 'Attorney General': 'ATTYGEN', 'Comptroller of Public Accounts': 'COMPTROLLER', 'Commissioner of the General Land Office': 'LANDCOMM', 'Commissioner of Agriculture': 'AGRICULTUR', 'Railroad Commissioner': 'RRCOMM' };

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = n => Math.round(n * 100);
const money = c => c / 100;
const iso = d => d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null;

// extract named members of the zip once (tar.exe reads zip archives)
function extract(zip, dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  const missing = names.filter(n => !fs.existsSync(path.join(dir, n)));
  if (missing.length) execFileSync('tar.exe', ['-xf', zip, '-C', dir, ...missing], { windowsHide: true, maxBuffer: 1 << 26 });
  return names.map(n => path.join(dir, n));
}
// stream a CSV file row by row (quoted fields may span lines)
async function eachRow(f, fn, pre) {
  const rl = readline.createInterface({ input: fs.createReadStream(f, 'utf8'), crlfDelay: Infinity });
  let head = null, buf = '';
  for await (const line of rl) {
    if (!buf && head && pre && !pre(line)) continue;
    buf = buf ? buf + '\n' + line : line;
    if ((buf.match(/"/g) || []).length % 2) continue;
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
  extract(zip, dir, ['filers.csv', 'cover.csv', ...contribFiles]);
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));

  // 1. officeholder accounts (COH) by office held / sought
  const coh = new Map();
  await eachRow(path.join(dir, 'filers.csv'), (r, h) => {
    if (r[h.filerTypeCd] !== 'COH') return;
    coh.set(r[h.filerIdent], { ident: r[h.filerIdent], name: r[h.filerName], last: fold(r[h.filerNameLast]), first: fold(r[h.filerNameFirst]), status: r[h.filerFilerpersStatusCd],
      offices: [[r[h.filerHoldOfficeCd], r[h.filerHoldOfficeDistrict]], [r[h.ctaSeekOfficeCd], r[h.ctaSeekOfficeDistrict]], [r[h.contestSeekOfficeCd], r[h.contestSeekOfficeDistrict]]] });
  });
  const match = new Map(); const unmatched = [];
  for (const p of roster) {
    const code = OFFICE[p.office]; if (!code) { unmatched.push(p.name + ' (office ' + p.office + ')'); continue; }
    const words = fold(p.name.replace(/,.*$/, '')).split(' ');
    const lastTok = words[words.length - 1];
    const cands = [...coh.values()].filter(f => f.offices.some(([o, d]) => o === code && (!/^(STATESEN|STATEREP)$/.test(code) || String(Number(d)) === String(Number(p.district))))
      && (f.last.split(' ').includes(lastTok) || f.last.replace(/ /g, '') === words.slice(1).join('')));
    let pick = cands;
    if (pick.length > 1) pick = cands.filter(f => f.status === 'CURRENT_OFFICEHOLDER');
    if (pick.length === 1) match.set(pick[0].ident, p); else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${cands.length} candidates)`);
  }

  // 2. cover sheets in the period
  const reports = new Map();
  await eachRow(path.join(dir, 'cover.csv'), (r, h) => {
    if (!match.has(r[h.filerIdent]) || r[h.filerTypeCd] !== 'COH' || r[h.infoOnlyFlag] === 'Y') return;
    if (!(r[h.periodEndDt] > FROM)) return;
    reports.set(r[h.reportInfoIdent], { id: r[h.reportInfoIdent], ident: r[h.filerIdent], start: r[h.periodStartDt], end: r[h.periodEndDt], due: r[h.dueDt],
      types: [1, 2, 3].map(i => r[h['reportTypeCd' + i]]).filter(Boolean).join('/'),
      unit: cents(L.num(r[h.unitemizedContribAmount] || 0)), total: cents(L.num(r[h.totalContribAmount] || 0)), spent: cents(L.num(r[h.totalExpendAmount] || 0)),
      cash: r[h.contribsMaintainedAmount] === '' ? null : cents(L.num(r[h.contribsMaintainedAmount])), item: 0, itemN: 0 });
  });

  // 3. itemized contributions on those reports
  const donors = new Map(); // ident → Map(name → cents)
  for (const f of contribFiles) {
    await eachRow(path.join(dir, f), (r, h) => {
      const rep = reports.get(r[h.reportInfoIdent]); if (!rep) return;
      const amt = cents(L.num(r[h.contributionAmount]));
      rep.item += amt; rep.itemN++;
      const nm = (r[h.contributorPersentTypeCd] === 'ENTITY' ? r[h.contributorNameOrganization] : [r[h.contributorNameFirst], r[h.contributorNameLast], r[h.contributorNameSuffixCd]].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim();
      const m = donors.get(rep.ident) || new Map(); donors.set(rep.ident, m);
      const k = nm.toUpperCase(); const e = m.get(k) || { name: nm, c: 0 }; e.c += amt; m.set(k, e);
    }, line => { const id = line.split(',', 5)[3]; return reports.has(id); });
  }

  // 4. agency-stated per-report totals (TEC C&E PDFs)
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

  // 5. filers + checks
  const filers = [], checks = [];
  for (const [ident, p] of match) {
    const reps = [...reports.values()].filter(r => r.ident === ident).sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    if (!reps.length) { unmatched.push(`${p.name} (no report in period)`); continue; }
    let overlap = 0; for (let i = 1; i < reps.length; i++) if (reps[i].start <= reps[i - 1].end) overlap++;
    checks.push({ who: p.id, what: 'report periods do not overlap', ours: overlap, official: 0 });
    for (const r of reps) {
      checks.push({ who: p.id, what: `report ${r.id} (${r.types} ${iso(r.end)}) itemized contributions = total − unitemized`, ours: money(r.item), official: money(r.total - r.unit) });
      const s = stated.get(r.id);
      if (s) {
        checks.push({ who: p.id, what: `report ${r.id} total contributions = TEC C&E totals`, ours: money(r.total), official: money(s.c) });
        checks.push({ who: p.id, what: `report ${r.id} total expenditures = TEC C&E totals`, ours: money(r.spent), official: money(s.e) });
        if (r.cash != null && s.m != null) checks.push({ who: p.id, what: `report ${r.id} contributions maintained = TEC C&E totals`, ours: money(r.cash), official: money(s.m) });
      }
    }
    const last = reps[reps.length - 1];
    const top = [...(donors.get(ident) || new Map()).values()].sort((a, b) => b.c - a.c).slice(0, 10).map(e => [e.name, money(e.c)]);
    filers.push({ name: coh.get(ident).name, office: p.office, district: p.district || null, party: p.party, committee: coh.get(ident).name + ' (officeholder account ' + ident + ')', id: p.id,
      from: iso(reps[0].start), to: iso(last.end), raised: money(reps.reduce((s, r) => s + r.total, 0)), spent: money(reps.reduce((s, r) => s + r.spent, 0)), cash: last.cash == null ? null : money(last.cash),
      top, src: { url: SEARCH, label: `Texas Ethics Commission campaign finance search, filer ID ${ident}` } });
  }
  if (unmatched.length) console.log('left out:', unmatched.join('; '));
  L.write(ST, { authority: 'Texas Ethics Commission', cycle: '2025–26',
    sources: [{ label: 'TEC campaign finance downloadable database (TEC_CF_CSV.zip)', url: DB_PAGE }, { label: 'TEC political contribution and expenditure totals', url: TOT_PAGE }],
    filers, checks });
}
main().catch(e => { console.error(e); process.exit(1); });
