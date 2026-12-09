'use strict';
// Vermont: Secretary of State, Elections Division campaign finance system (https://campaignfinance.vermont.gov), read
// through the public API its own public pages call (no login, no captcha):
//   PublicFilerDetails/GetCandidateDetails           every candidate registration (office, office type, election cycle,
//                                                    town, party, total raised / spent);
//   PublicFilerDetails/GetFinancialSummaryDetails    the registration's financial summary as of its latest filed report
//                                                    (beginning/ending balance, period and cycle-to-date totals);
//   PublicFilerDetails/GetPublicFilerProfileFiling   the registration's filed reports (periods);
//   PublicTransactionDetails/GetContributionsDetails every itemized contribution, in-kind and loan on those reports;
//   PublicTransactionDetails/GetExpenditureDetails   every itemized expenditure on those reports.
// The agency's bulk Data Download (ExportData/GetExportPublicDownloadData) covers filing years 2014-2025 only and is keyed
// by filing entity and filing year, not by registration (cycle); it carries no employer/occupation either. The per-
// registration search above covers every cycle, so all cycles are read from it.
// Filers: EVERY registration the agency lists whose election cycle (or filing year) is 2016 or later, one record per
// registration, cycle = the registration's election cycle as the agency names it: every candidate registration (General
// Assembly OTGA, Statewide OTSTW, Federal OTFED, and the local OTLOC and county OTCOU candidacies, marked local: true) from
// GetCandidateDetails, and every committee registration (PACs, independent expenditure PACs, legislative leadership PACs,
// public question committees, political party committees) from PublicFilerDetails/GetCommitteeDetails. Nothing is set aside.
// Checks (per registration with a filed report): monetary contributions and loans summed from the itemized transactions =
// stated cycle-to-date monetary contributions; in-kind summed = stated cycle-to-date in-kind contributions; monetary and
// in-kind expenditures likewise; candidate list totals = summary cumulative totals; latest report: beginning balance +
// monetary contributions - monetary expenditures = stated ending balance.
// Matching: the agency publishes no district for a candidate. A roster officeholder is linked on office + first and last
// name (or the filed first name beginning with the roster's short form, Phil -> PHILIP), anchored on the 2024 and 2026
// general election registrations (left unlinked if those give two different towns in one cycle); earlier cycles are
// linked only when the registration gives the same town of residence. Everything else ships with id null.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'VT';
const API = 'https://api.campaignfinance.vermont.gov/api/';
const SITE = 'https://campaignfinance.vermont.gov';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const OFFICE = { upper: ['State Senator'], lower: ['State Representative'], Governor: ['Governor'], 'Lieutenant Governor': ['Lieutenant Governor'], 'Attorney General': ['Attorney General'], 'Secretary of State': ['Secretary of State'], 'State Treasurer': ['State Treasurer', 'Treasurer'], 'Auditor of Accounts': ['Auditor of Accounts'] };
const ANCHOR = /^(2024\s+General|2026 Nov 03 - General Election)/;
// itemized names that are the report's lump of small, unnamed amounts rather than a contributor / payee
const LUMP = /^Under Threshold/i;
const CONC = 4;

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const cents = v => Math.round(Number(v || 0) * 100);
const money = c => c / 100;

function curl(args) { return new Promise((res, rej) => execFile('curl', args, { maxBuffer: 1 << 26 }, (e) => e ? rej(e) : res())); }
// one public API POST, cached in RAW/VT/
async function post(ep, body, name) {
  const f = path.join(L.RAW, ST, name);
  for (let a = 0; !fs.existsSync(f); a++) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { await curl(['-s', '-f', '--max-time', '300', '-X', 'POST', '-H', 'Content-Type: application/json', '-d', JSON.stringify(body), '-o', f + '.part', API + ep]); fs.renameSync(f + '.part', f); }
    catch (e) { if (a >= 3) throw new Error(`${ep} ${JSON.stringify(body)}: ${e.message}`); await new Promise(r => setTimeout(r, 3000 * (a + 1))); }
  }
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!j.succeeded) throw new Error(`${ep} ${JSON.stringify(body)}: ${JSON.stringify(j).slice(0, 300)}`);
  return j.data;
}
async function pages(ep, body, base) {
  const out = []; let page = 1, total;
  do {
    const d = await post(ep, { ...body, pageNumber: page, pageSize: 2000 }, `${base}_${page}.json`);
    const items = (d && d.items) || [];
    out.push(...items); total = d ? d.totalItems : 0; page++;
    if (!items.length) break;
  } while (out.length < total);
  return out;
}
async function pool(list, fn) {
  const res = new Array(list.length); let i = 0, done = 0;
  await Promise.all(Array.from({ length: CONC }, async () => { while (i < list.length) { const k = i++; res[k] = await fn(list[k]); if (++done % 100 === 0) console.log('fetched', done, '/', list.length); } }));
  return res;
}

// short forms the roster uses for the full first name a registration is filed under (matched with the same last name, office and town rules)
const NICK = { DAVE: ['DAVID'], DEBBIE: ['DEBORAH', 'DEBRA'], TOM: ['THOMAS'], MIKE: ['MICHAEL'], JOE: ['JOSEPH'], BECCA: ['REBECCA'], KATE: ['KATHERINE', 'KATHRYN', 'CATHERINE'], SANDY: ['SANDRA'], BOB: ['ROBERT'], BILL: ['WILLIAM'], TEDDY: ['EDWARD', 'THEODORE'], JACK: ['JOHN'], MARTY: ['MARTHA', 'MARTIN'], GINNY: ['VIRGINIA'], TONY: ['ANTHONY'], CHARLIE: ['CHARLES'], KEVIN: ['KEVIN'] };
// roster links: registration guid -> roster member
function links(roster, regs) {
  const byGuid = new Map(), notes = [];
  const nameKey = p => { const w = fold(p.name.replace(/,.*$/, '').replace(/"[^"]*"/g, '').replace(/\b[A-Z]\.\s*/g, '').replace(/\b(Jr|Sr|II|III|IV)\b\.?/g, '')).split(' '); return { first: w[0], last: w[w.length - 1] }; };
  const claims = new Map();
  for (const p of roster) {
    const { first, last } = nameKey(p), offs = OFFICE[p.office] || [];
    // first name as filed, or the filed first name beginning with the roster's short form (Phil -> PHILIP)
    const hits = regs.filter(c => { const f = fold(c.firstName).split(' ')[0]; return offs.includes(c.office) && fold(c.lastName).split(' ').includes(last) && (f === first || (first.length >= 3 && f.startsWith(first)) || (NICK[first] || []).includes(f)); });
    const anchors = hits.filter(c => ANCHOR.test(c.electionCycle));
    const towns = new Set(anchors.map(c => fold(c.town)).filter(Boolean));
    // two different towns of residence in the same cycle under one name and office could be two people
    const perCycle = new Map(); for (const c of anchors) if (fold(c.town)) (perCycle.get(c.electionCycle) || perCycle.set(c.electionCycle, new Set()).get(c.electionCycle)).add(fold(c.town));
    if (!anchors.length || [...perCycle.values()].some(s => s.size > 1)) { notes.push(`${p.name} (${p.office}${p.district ? ' ' + p.district : ''}): ${anchors.length} 2024/2026 registrations by name and office${anchors.length ? ', different towns in one cycle' : ''}`); continue; }
    // every 2024/2026 registration under that name and office, and earlier ones from the same town(s)
    for (const c of hits.filter(c => ANCHOR.test(c.electionCycle) || towns.has(fold(c.town)))) (claims.get(c.registrationGuid) || claims.set(c.registrationGuid, []).get(c.registrationGuid)).push(p);
  }
  for (const [g, ps] of claims) if (ps.length === 1) byGuid.set(g, ps[0]); else notes.push(`registration ${g} matches ${ps.map(p => p.name).join(' / ')}: left unlinked`);
  return { byGuid, notes };
}

function addTo(map, key, rec, amt) { const e = map.get(key) || { ...rec, c: 0, n: 0 }; e.c += amt; e.n++; map.set(key, e); return e; }
const place = t => [t.city || t.sourceCity, t.stateCode || t.sourceState].filter(Boolean).join(', ') || null;

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const all = await pages('PublicFilerDetails/GetCandidateDetails', {}, 'candidates');
  const inScope = c => +String(c.electionCycle).slice(0, 4) >= 2016 || +c.filingYear >= 2016;
  const cands = all.filter(inScope).map(c => ({ ...c, kind: 'cand', name: c.filerName, officeLabel: c.office, local: /^(OTLOC|OTCOU)$/.test(c.officeType) || undefined }));
  const allCom = await pages('PublicFilerDetails/GetCommitteeDetails', {}, 'committees');
  const comms = allCom.filter(inScope).map(c => ({ ...c, kind: 'comm', name: c.committeeName, officeLabel: [c.filerTypeDesc, c.committeeSubType].filter(Boolean).join(' - ') }));
  const regs = [...cands, ...comms];
  console.log(all.length, 'candidate and', allCom.length, 'committee registrations;', cands.length, 'candidate and', comms.length, 'committee registrations for cycles 2016+');
  const { byGuid, notes: linkNotes } = links(roster, cands.filter(c => /^(OTGA|OTSTW)$/.test(c.officeType)));

  const data = await pool(regs, async c => {
    const g = c.registrationGuid;
    const sum = await post('PublicFilerDetails/GetFinancialSummaryDetails', { filerRegistrationGuid: g, filingStatusCode: 'Filed' }, `summary_${g}.json`);
    const reps = await pages('PublicFilerDetails/GetPublicFilerProfileFiling', { filerRegistrationGuid: g }, `filings_${g}`);
    const con = await pages('PublicTransactionDetails/GetContributionsDetails', { transactionTypeCode: 'TCON', filerRegistrationGuid: g }, `contribs_${g}`);
    const exp = await pages('PublicTransactionDetails/GetExpenditureDetails', { transactionTypeCode: 'TEXP', filerRegistrationGuid: g }, `exps_${g}`);
    return { sum, reps, con, exp };
  });

  // subtype codes seen, with the agency's own descriptions
  const subs = {};
  for (const d of data) for (const t of [...d.con, ...d.exp]) { const k = `${t.transactionTypeCode}/${t.transactionSubTypeCode}`; subs[k] = subs[k] || { desc: t.transactionSubTypeDescription, n: 0 }; subs[k].n++; }
  console.log('subtypes', JSON.stringify(subs));
  if (process.env.VT_SURVEY) return;

  const INKIND = /in-?kind|non-?money/i;
  const filers = [], checks = [];
  let nCon = 0, nPay = 0;
  regs.forEach((c, i) => {
    const { sum, reps, con, exp } = data[i], g = c.registrationGuid, p = byGuid.get(g);
    const cyc = String(c.electionCycle).replace(/\s+/g, ' ').trim();
    const who = p ? p.id : c.name, tag = `${c.name} (${c.officeLabel}, ${cyc})`;
    let disc = reps.filter(r => r.reportType === 'Campaign Finance Disclosure Report'); if (!disc.length) disc = reps.filter(r => r.startDate && r.endDate);
    const latest = sum && sum.filerReportGuid ? reps.find(r => r.filerReportGuid === sum.filerReportGuid) : null;

    let mon = 0, ink = 0, emon = 0, eink = 0;
    const donors = new Map(), payees = new Map();
    for (const t of con) {
      const a = cents(t.transactionAmount);
      if (INKIND.test(t.transactionSubTypeDescription || '')) ink += a; else mon += a;
      if (LUMP.test(t.sourceName || '')) continue;
      const pl = place(t);
      addTo(donors, fold(t.sourceName) + '|' + fold(pl), { name: t.sourceName, pl }, a);
    }
    for (const t of exp) {
      const a = cents(t.transactionAmount);
      if (INKIND.test(t.transactionSubTypeDescription || '')) eink += a; else emon += a;
      if (LUMP.test(t.sourceName || '')) continue;
      const e = addTo(payees, fold(t.sourceName), { name: t.sourceName, purp: new Set() }, a);
      if (t.expenditurePurpose) e.purp.add(t.expenditurePurpose);
    }
    if (sum && sum.filerReportGuid) {
      checks.push({ who, rec: g, what: `${tag}: monetary contributions and loans summed from itemized transactions = stated cycle-to-date monetary contributions`, ours: money(mon), official: money(cents(sum.monetaryContributionCumulative)) });
      checks.push({ who, rec: g, what: `${tag}: in-kind contributions summed from itemized transactions = stated cycle-to-date in-kind contributions`, ours: money(ink), official: money(cents(sum.inKindContributionCumulative)) });
      checks.push({ who, rec: g, what: `${tag}: monetary expenditures summed from itemized transactions = stated cycle-to-date monetary expenditures`, ours: money(emon), official: money(cents(sum.monetaryExpenditureCumulative)) });
      checks.push({ who, rec: g, what: `${tag}: in-kind expenditures summed from itemized transactions = stated cycle-to-date in-kind expenditures`, ours: money(eink), official: money(cents(sum.inKindExpenditureCumulative)) });
      checks.push({ who, rec: g, what: `${tag}: total raised on the candidate list = stated cycle-to-date monetary + in-kind contributions`, ours: money(cents(sum.monetaryContributionCumulative) + cents(sum.inKindContributionCumulative)), official: money(cents(c.totalRaised)) });
      checks.push({ who, rec: g, what: `${tag}: total spent on the candidate list = stated cycle-to-date monetary + in-kind expenditures`, ours: money(cents(sum.monetaryExpenditureCumulative) + cents(sum.inKindExpenditureCumulative)), official: money(cents(c.totalSpent)) });
      checks.push({ who, rec: g, what: `${tag} latest report${latest ? ' ' + latest.reportName : ''}: beginning balance + monetary contributions - monetary expenditures = stated ending balance`, ours: money(cents(sum.startBalance) + cents(sum.monetaryContribution) - cents(sum.monetaryExpenditure)), official: money(cents(sum.endBalance)) });
    }
    const contributors = [...donors.values()].sort((a, b) => b.c - a.c).map(e => [e.name, money(e.c), e.n, e.pl, null]);
    const pay = [...payees.values()].sort((a, b) => b.c - a.c).map(e => [e.name, money(e.c), e.n, [...e.purp].join('; ') || null]);
    nCon += contributors.length; nPay += pay.length;
    const starts = disc.map(r => String(r.startDate || '').slice(0, 10)).filter(Boolean).sort();
    const ends = disc.map(r => String(r.endDate || '').slice(0, 10)).filter(Boolean).sort();
    filers.push({ rec: g, name: c.name, office: c.officeLabel, district: p ? p.district || null : null, party: c.party || null,
      ...(c.kind === 'comm' ? { type: c.officeLabel } : {}), ...(c.local ? { local: true } : {}),
      committee: `${c.name} (${c.kind === 'cand' ? 'candidate' : c.officeLabel}, ${cyc})`, id: p ? p.id : null, cycle: cyc,
      from: starts[0] || null, to: latest && latest.endDate ? latest.endDate.slice(0, 10) : (ends[ends.length - 1] || null),
      raised: money(cents(c.totalRaised)), spent: money(cents(c.totalSpent)), cash: sum && sum.filerReportGuid ? money(cents(sum.endBalance)) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees: pay,
      src: { url: `${SITE}/public/cf/candidateprofile?guid=${g}`, label: `Vermont Secretary of State campaign finance, ${c.name} (${c.officeLabel}, ${cyc})` } });
  });

  const notes = [
    'The agency publishes no legislative district for a candidate registration; district is filled only for registrations linked to a current officeholder.',
    'Officeholder links: office + first and last name, anchored on the 2024 and 2026 general election registrations; earlier cycles linked only with the same town of residence.',
    'Contributors exclude the agency\'s "Under Threshold - Name Withheld" lump lines (still counted in raised). Loans are listed under the lender. The agency publishes no employer or occupation.',
    'Every registration in the agency\'s candidate and committee lists for cycles 2016 and later ships: state, federal, county and local candidates (local and county candidacies marked local), PACs, independent expenditure PACs, legislative leadership PACs, public question committees and political party committees.',
    'Officeholder roster names are matched to filed first names also through common short forms (Dave/David, Mike/Michael, Tom/Thomas and the like), with the same last name, office and town rules.',
    'cash = ending balance on the registration\'s latest filed report; null when no report is filed.',
  ];
  if (linkNotes.length) console.log('not linked:', linkNotes.join('; '));
  console.log('linked registrations', byGuid.size, '; officeholders linked', new Set([...byGuid.values()].map(p => p.id)).size, '/', roster.length, '; contributor rows', nCon, '; payee rows', nPay);
  L.write(ST, { authority: 'Vermont Secretary of State, Elections Division', cycle: 'Election cycles 2016 through 2028 (each registration\'s own cycle)',
    sources: [
      { label: 'Vermont campaign finance system: candidate registrations, filed reports, financial summaries, contributions and expenditures (public search)', url: SITE },
      { label: 'Vermont campaign finance public API used by those pages', url: API },
    ], filers, checks, notes });
}
main().catch(e => { console.error(e); process.exit(1); });
