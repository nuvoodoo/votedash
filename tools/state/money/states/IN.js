'use strict';
// Indiana — Indiana Election Division campaign finance site (campaignfinance.in.gov/PublicSite, no login).
//  * Committee Search (SearchPages/CommitteeSearch.aspx), committee type Candidate, one search per registration year,
//    exported with the page's own CSV button: every candidate committee the Division has registered. The Division's
//    system holds committees for state offices only (its office list: Governor, Lt. Governor, Secretary of State,
//    Attorney General, Auditor/Comptroller, Treasurer, Clerk of the Supreme Court, Supt. of Public Instruction,
//    State Senator, State Representative, Supreme Court, Court of Appeals, Tax Court).
//  * Committee Detail (SearchPages/CommitteeDetail.aspx?OrgId=): candidate, party, district and office as registered,
//    and the Financial Summary of the committee's current Reporting Cycle (beginning balance, total contributions,
//    total expenditures, ending balance) with the period end date of its latest report.
//  * Committee Financial Summary (SearchPages/CommitteeFinancialSummary.aspx?CaOrgId=; the detail page's "Finance
//    History" button): the stated totals of every Reporting Cycle the committee has filed in.
//  * Bulk data downloads (Docs/BulkDataDownloads/{year}_ContributionData.csv.zip and _ExpenditureData.csv.zip): every
//    itemized contribution and expenditure, by transaction date.
// One filer record per committee per Reporting Cycle (Indiana's cycle is the calendar year) from 2016 on.
// raised/spent/cash = the cycle's stated total contributions, total expenditures and ending balance (the current cycle
// from the committee detail page; it is checked against the Financial Summary page's figure for the same cycle).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, unzip, write } = require('../lib');

const ST = 'IN';
const SITE = 'https://campaignfinance.in.gov/PublicSite/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/IN.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(RAW, ST);
const FIRST = 2016, LAST = new Date().getFullYear();

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const cents = v => { const s = String(v).trim(); const n = Math.round(Math.abs(Number(s.replace(/[$,()\-\s]/g, ''))) * 100); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return /^\(|^-|^\$-/.test(s) ? -n : n; };
const usd = c => c / 100;
const text = h => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;?/g, ' ').replace(/&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const dec = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = n => norm(n).split(' ').filter(x => x && !SUFFIX.test(x) && x.length > 1);

// ---- polite fetching: one request at a time, a pause between requests, retries with backoff; pages cached in RAW/IN
let lastNet = 0;
function curl(args, f, ok) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = attempt ? [0, 5000, 20000, 60000, 180000][attempt] : Math.max(0, 800 - (Date.now() - lastNet));
    if (wait) sleep(wait);
    lastNet = Date.now();
    try { execFileSync('curl.exe', ['-s', '-f', '--max-time', '180', '-A', UA, ...args, '-o', f + '.part'], { windowsHide: true }); } catch (e) { continue; }
    if (fs.existsSync(f + '.part') && ok(fs.readFileSync(f + '.part', 'utf8'))) { fs.renameSync(f + '.part', f); return true; }
  }
  if (fs.existsSync(f + '.part')) fs.unlinkSync(f + '.part');
  return false;
}
function page(rel, name, ok) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size && ok(fs.readFileSync(f, 'utf8'))) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!curl([SITE + rel], f, ok)) return null;
  return fs.readFileSync(f, 'utf8');
}

// ---- every candidate committee: Committee Search by registration date, exported as CSV
function searchCsv(b, e, { office = '-32768', district = '', cname = '', begins = false, type = 1 } = {}) {
  const fn = cname.replace(/[^A-Z0-9]/g, c => '_' + c.charCodeAt(0).toString(16));
  const name = `search/${type === 1 ? '' : 't' + type + '-'}reg-${b.replace(/\//g, '-')}_${e.replace(/\//g, '-')}${office !== '-32768' ? '-o' + office : ''}${district ? '-d' + district : ''}${cname ? (begins ? '-b' : '-n') + fn : ''}.csv`;
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const url = `${SITE}SearchPages/CommitteeSearch.aspx?results=true&CommitteeName=${encodeURIComponent(cname)}&NameSearchType=${begins ? 0 : 1}&CommitteeType=${type}&FileNumber=&Purpose=&PurposeType=1&ContributionFromAmount=-32768&ContributionToAmount=-32768&ExpenditureFromAmount=-32768&ExpenditureToAmount=-32768&SearchLifetimeTotals=0&CommitteePartySelectedValue=-32768&CommitteeOfficeSelectedValue=${office}&CommitteeDistrictNumber=${district}&RegDateBegin=${encodeURIComponent(b)}&RegDateEnd=${encodeURIComponent(e)}&Exploratory=`;
  const jar = path.join(DIR, 'search/jar.txt'), res = path.join(DIR, 'search/results.html'), body = path.join(DIR, 'search/body.txt');
  if (fs.existsSync(jar)) fs.unlinkSync(jar); // a fresh session per search (the site keeps the previous search's results in the session)
  if (!curl(['-c', jar, '-b', jar, url], res, h => /matching record|too many|No committees|no records|CommitteeDetail\.aspx%3fOrgID%3d\d+/i.test(h))) throw new Error('committee search failed ' + b);
  const t = text(fs.readFileSync(res, 'utf8'));
  // a search with a single result answers with a redirect to that committee's detail page
  const one = /CommitteeDetail\.aspx%3fOrgID%3d(\d+)/i.exec(fs.readFileSync(res, 'utf8'));
  if (one && !/matching record/.test(t)) { fs.writeFileSync(f, `"CommitteeName","CommitteeID","CommitteeType","DateRegistered","StatusDesc","IsCandidateComm"\r\n"","${one[1]}","Candidate","${b}","",""\r\n`); return fs.readFileSync(f, 'utf8'); }
  if (/too many committees/i.test(t)) return null;
  if (!/matching record/.test(t)) { fs.writeFileSync(f, '"CommitteeName","CommitteeID","CommitteeType","DateRegistered","StatusDesc","IsCandidateComm"\r\n'); return fs.readFileSync(f, 'utf8'); }
  const h = fs.readFileSync(res, 'utf8');
  fs.writeFileSync(body, [...h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)].map(m => encodeURIComponent(m[1]) + '=' + encodeURIComponent(dec(m[2]))).concat(['_ctl0%3AContent%3AucExport%3AibtnCSV.x=10', '_ctl0%3AContent%3AucExport%3AibtnCSV.y=10']).join('&'));
  if (!curl(['-c', jar, '-b', jar, '--data-binary', '@' + body, '-H', 'Content-Type: application/x-www-form-urlencoded', url], f, s => s.startsWith('"CommitteeName"'))) throw new Error('committee search export failed ' + b);
  const n = +/(\d+) matching record/.exec(t)[1], got = qcsv(fs.readFileSync(f, 'utf8')).length - 1;
  if (n !== got) throw new Error(`committee search ${b}..${e}: ${n} matching records but the export has ${got}`);
  return fs.readFileSync(f, 'utf8');
}
function committees(type = 1) {
  const all = new Map();
  const take = c => { const r = qcsv(c); const h = r[0]; for (const x of r.slice(1)) { const o = Object.fromEntries(h.map((k, i) => [k, x[i]])); all.set(o.CommitteeID, o); } };
  const s = d => `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
  const range = (b, e) => { // b, e as Date; end exclusive (searches use midnight boundaries, overlapping ids are merged)
    const c = searchCsv(s(b), s(e), { type });
    if (c != null) return take(c);
    const mid = new Date((b.getTime() + e.getTime()) / 2); mid.setHours(0, 0, 0, 0);
    if (mid > b) { range(b, mid); range(mid, e); return; }
    // one registration day with too many committees for one search (the site's party filter fails with an error, so it is
    // not used): search that day by office, then district, then the name's leading characters; and separately by the
    // name's leading characters alone (committees with no office or district)
    const OFFICES = ['3', '10', '9', '7', '6', '8', '4', '5', '2', '1', '11', '12', '13'], CH = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
    // names that BEGIN with each prefix (an exact partition of the day's committees by their leading characters; the
    // children of a prefix are prefix + one character, and prefix + space + one character since the site trims a
    // trailing space)
    const PUN = [...".-'&,()/#"]; // punctuation as it appears in committee names
    const byName = flt => {
      const p = flt.cname || '', kids = [...CH, ...PUN].map(c => p + c).concat(p ? CH.map(c => p + ' ' + c) : []);
      for (const nm of kids) { const x = searchCsv(s(b), s(e), { ...flt, cname: nm, begins: true, type }); if (x != null) take(x); else if (nm.length < 60) byName({ ...flt, cname: nm }); else throw new Error('too many committees on ' + s(b) + ' ' + JSON.stringify(flt)); }
    };
    for (const o of type === 1 ? OFFICES : []) {
      const x = searchCsv(s(b), s(e), { office: o, type }); if (x != null) { take(x); continue; }
      const n = o === '1' ? 100 : o === '2' ? 50 : 0;
      for (let dd = 1; dd <= n; dd++) { const y = searchCsv(s(b), s(e), { office: o, district: String(dd), type }); if (y != null) take(y); else byName({ office: o, district: String(dd) }); }
      if (!n) byName({ office: o });
    }
    byName({});
  };
  for (let y = 1970; y <= LAST; y++) range(new Date(y, 0, 1), new Date(y + 1, 0, 1));
  return all;
}
// plain quoted CSV (the Division's search export)
function qcsv(s) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else if (s[i + 1] === ',' || s[i + 1] === '\r' || s[i + 1] === '\n' || i + 1 === s.length) q = false; else cur += ch; } else cur += ch; }
    else if (ch === '"' && cur === '') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.length > 1 || r[0]);
}

// ---- committee detail and financial summary pages
const isDetail = h => /Committee Type:/.test(text(h));
const isSummary = h => /File Number:/.test(text(h)) && /Lifetime Summary|Election Summary|Reporting Cycle/.test(text(h));
const AMT = '(\\(?-?\\$-?[\\d,]+\\.\\d\\d\\)?)';
function detail(id) {
  const h = page(`SearchPages/CommitteeDetail.aspx?OrgId=${id}`, `cmte/${id}.html`, isDetail);
  if (!h) return null;
  // the page's labelled fields (span ids)
  const g = k => { const m = new RegExp(`<span[^>]*id="_ctl0_Content_${k}"[^>]*>([\\s\\S]*?)</span>`).exec(h); return m ? text(m[1]).trim() || null : null; };
  const cyc = /^(\d{4})/.exec(g('lblElectionCycleName') || '');
  const amts = ['lblBeginningBalance_EC', 'lblTotalExp_EC', 'lblTotalCont_EC', 'lblEndingBalance_EC'].map(g);
  return {
    id: g('lblCommitteeID'), type: g('lblCommitteeType'), name: g('lblCommName'), party: g('lblCommParty'), status: g('lblCommStatus'),
    org: mdy(g('lblCommDateOrganized')), disband: mdy(g('lblCommDateTerminated')), cand: g('lblCandidateName'), district: g('lblDistrict'), office: g('lblCandidateOffice'),
    asOf: g('lblFilingName'), end: mdy(g('lblFilingPeriodEndDate')), filed: mdy(g('lblFilingFiledDate')),
    cur: cyc && amts.every(Boolean) ? { cycle: +cyc[1], beg: cents(amts[0]), exp: cents(amts[1]), con: cents(amts[2]), end: cents(amts[3]) } : null,
  };
}
function summary(id, fallbackYear) {
  const h = page(`SearchPages/CommitteeFinancialSummary.aspx?CaOrgId=${id}`, `cmte/${id}-summary.html`, isSummary);
  if (!h) return null;
  const t = text(h);
  const out = [];
  // (a cycle listed without a year, e.g. "Statewide not on ballot", takes the year after the next older cycle: the list runs newest first)
  const re = new RegExp(`Reporting Cycle:\\s*(\\d{4}|\\d\\d/\\d\\d)?\\s*(.*?)\\s*Beginning Balance:\\s*${AMT}\\s*Less Total Expenditures:\\s*${AMT}\\s*Plus Total Contributions:\\s*${AMT}\\s*Ending Balance:\\s*${AMT}\\s*Debts Owed By Balance:\\s*${AMT}\\s*Debts Owed To Balance:\\s*${AMT}`, 'g');
  for (const m of t.matchAll(re)) out.push({ cycle: m[1] ? +m[1].replace('/', '') : null, printed: m[1] && m[1].includes('/') ? m[1] : undefined, label: m[2], beg: cents(m[3]), exp: cents(m[4]), con: cents(m[5]), end: cents(m[6]), debtBy: cents(m[7]), debtTo: cents(m[8]) });
  for (let i = 0; i < out.length; i++) if (out[i].cycle == null) {
    const prev = out[i - 1], next = out[i + 1];
    if (prev && next && prev.cycle - 2 === next.cycle) out[i].cycle = prev.cycle - 1;
    else if (prev && next) out[i].cycle = prev.cycle; // no year free between its neighbours: listed beside the newer one
    else if (prev && !next) out[i].cycle = prev.cycle - 1;
    else if (!prev && next && next.cycle != null) out[i].cycle = next.cycle + 1;
    else if (!prev && !next && fallbackYear) out[i].cycle = fallbackYear; // the only cycle listed: the year its last report's period ended
    else throw new Error(`financial summary ${id}: a cycle with no year that cannot be placed`);
    out[i].inferred = true;
  }
  const n = (t.match(/Reporting Cycle:/g) || []).length;
  if (n !== out.length) throw new Error(`financial summary ${id}: ${n} cycles on the page, ${out.length} read`);
  return out;
}

// ---- bulk files. The Division's CSV is irregular: most records quote every field (with quotes inside fields left
// undoubled), some quote nothing (an empty field then appears as a lone "), and free-text fields can hold line breaks.
// A record starts at a line beginning with FileNumber,CommitteeType.
const START = /^"?\d+"?,"?(Candidate|Regular Party|Political Action|Legislative Caucus)"?,/;
function bulk(kind, y) {
  const zip = get(ST, `${SITE}Docs/BulkDataDownloads/${y}_${kind}Data.csv.zip`);
  const f = unzip(zip, `x${kind[0]}${y}`).find(p => /\.csv$/i.test(p));
  const lines = new TextDecoder('windows-1252').decode(fs.readFileSync(f)).split(/\r\n/);
  const h = lines[0].replace(/^"|"$/g, '').split('","');
  const recs = [];
  for (const l of lines.slice(1)) { if (START.test(l)) recs.push(l); else if (recs.length) recs[recs.length - 1] += '\n' + l; else if (l) throw new Error('text before first record'); }
  const rows = [], bad = [];
  for (const r0 of recs) {
    const r = r0.replace(/\n+$/, '');
    let x = null;
    if (r.startsWith('"') && r.endsWith('"')) { x = r.slice(1, -1).split('","'); if (x.length !== h.length) x = null; }
    if (!x && !r.startsWith('"')) { x = r.split(',').map(v => v === '"' ? '' : v); if (x.length !== h.length) x = null; }
    if (!x) { x = qcsv(r)[0]; if (!x || x.length !== h.length) x = null; }
    if (!x) { bad.push(r); continue; }
    rows.push(Object.fromEntries(h.map((k, i) => [k, x[i].trim()])));
  }
  return { rows, bad };
}

const STATEWIDE = { 'Secretary of State': ['SECRETARY OF STATE'], 'Lieutenant Governor': ['LT. GOVERNOR', 'LIEUTENANT GOVERNOR'], Governor: ['GOVERNOR'], 'Attorney General': ['ATTORNEY GENERAL'], 'Treasurer of State': ['STATE TREASURER', 'TREASURER OF STATE'], 'State Comptroller (constitutional Auditor of State)': ['STATE AUDITOR', 'AUDITOR OF STATE', 'STATE COMPTROLLER'] };
const rosterOffice = o => o.office === 'upper' ? ['STATE SENATOR'] : o.office === 'lower' ? ['STATE REPRESENTATIVE'] : STATEWIDE[o.office] || [];

// Receipt types counted as contributions, decided from the data: on the 381 committees with a 2025 or 2026 current-cycle
// summary, Direct + Unitemized + In-Kind + Interest + Misc + Loan rows equal the stated Total Contributions for 298;
// without Loan for 261, and with the Debt rows (a loan is also filed as a "Debt - Debts Owed by this Committee" of the
// same amount) for 267. Debt rows and any other type are listed per filer as otherReceipts.
// Expenditures: every row except ExpenditureCode "Loan Payment" equals the stated Total Expenditures for 313 of the 381;
// all rows for 300. Payees list every expenditure row as filed (loan payments included).
// Over 2016-2025 cycles a "Missing" receipt type (a row filed with no type) is part of the stated total wherever it occurs and
// moves no total away from a match, so it counts too.
const CONTRIB = new Set(['Direct', 'Unitemized', 'In-Kind', 'Interest', 'Misc', 'Loan', 'Missing']);
const SPENT = r => r.ExpenditureCode !== 'Loan Payment';

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const notes = [];
  // committees
  const cm = new Map(); // every committee type the Division's search lists: Candidate, Political Action, Regular Party, Legislative Caucus
  for (const t of [1, 2, 3, 4]) { const m = committees(t); console.log('committee type', t, m.size); for (const [k, v] of m) cm.set(k, v); }
  console.log(cm.size, 'committees registered');
  // bulk files
  const con = new Map(), exp = new Map(); let nCon = 0, nExp = 0;
  const add = (m, r, k) => { const a = m.get(r.FileNumber) || []; a.push(r); m.set(r.FileNumber, a); };
  for (let y = FIRST; y <= LAST; y++) {
    for (const [kind, m] of [['Contribution', con], ['Expenditure', exp]]) {
      const { rows, bad } = bulk(kind, y);
      for (const r of rows) add(m, r);
      if (kind === 'Contribution') nCon += rows.length; else nExp += rows.length;
      if (bad.length) notes.push(`${y} ${kind.toLowerCase()} file: ${bad.length} record(s) could not be split into the file's ${kind === 'Contribution' ? 17 : 18} columns and are not attached: ${bad.slice(0, 3).map(b => JSON.stringify(b.slice(0, 160))).join(' | ')}`);
    }
  }
  console.log('bulk rows', nCon, 'contributions', nExp, 'expenditures');
  for (const id of new Set([...con.keys(), ...exp.keys()])) if (!cm.has(id)) cm.set(id, { CommitteeID: id, CommitteeName: (con.get(id) || exp.get(id))[0].Committee, fromBulk: true });
  // pages: every committee that is not known to have disbanded before 2016 (the detail page states the disband date)
  const ids = [...cm.keys()].sort((a, b) => a - b);
  let k = 0;
  const filers = [], checks = [], missing = [];
  for (const id of ids) {
    if (++k % 100 === 0) console.log('committee', k, 'of', ids.length);
    const d = detail(id);
    if (!d) { missing.push(id + ' (detail page)'); continue; }
    if (d.disband && d.disband < `${FIRST}-01-01` && !con.has(id) && !exp.has(id)) continue;
    const cyc = summary(id, d.end ? +d.end.slice(0, 4) : null);
    if (!cyc) { missing.push(id + ' (financial summary page)'); continue; }
    const mine = cyc.filter(c => c.cycle >= FIRST);
    if (!mine.length) continue;
    const name = d.cand || cm.get(id).CommitteeName;
    // officeholder link: same office, same district, roster surname among the candidate's names and first name agreeing
    const cw = words(d.cand), off = String(d.office || '').toUpperCase();
    const hits = roster.filter(o => rosterOffice(o).includes(off) && (!['upper', 'lower'].includes(o.office) || String(+d.district) === String(+o.district)) && (() => {
      const w = words(o.name), last = w[w.length - 1], first = w[0];
      return cw.includes(last) && cw.some(x => x === first || (x.length > 1 && (x.startsWith(first) || first.startsWith(x))));
    })());
    const rid = hits.length === 1 ? hits[0].id : null;
    if (hits.length > 1) notes.push(`committee ${id} (${d.cand}): ${hits.length} officeholders match — left unlinked`);
    const who = rid || name;
    const C = con.get(id) || [], E = exp.get(id) || [];
    // the page lists cycles newest first, and where it lists two entries for one year ("2016 Election" and "2016 Statewide not on
    // ballot") the older entry's ending balance carries into the newer one: the carry-forward chain follows the page's order
    const sorted = [...cyc].reverse();
    for (const c of mine) {
      const y = c.cycle, isCur = d.cur && d.cur.cycle === y, rec = filers.length, c0 = checks.length;
      if (c.inferred) notes.push(`committee ${id} (${d.cand || d.name}): the Financial Summary lists a reporting cycle with no year ("${c.label}"); shown as ${y} (the year after the next older listed cycle, or for a sole cycle the year its last report ended)`);
      if (c.printed) notes.push(`committee ${id} (${d.cand || d.name}): the Financial Summary lists a reporting cycle as "${c.printed}" (${c.label}); it is shown as the ${y} cycle, beside the cycle the page also lists as ${y}`);
      const tag = `${y} reporting cycle, ${d.name || cm.get(id).CommitteeName} (file ${id})`;
      const fig = isCur ? d.cur : c;
      const from = `${y}-01-01` < (d.org || '') ? d.org : `${y}-01-01`;
      let to = isCur && d.end ? d.end : `${y}-12-31`;
      if (!isCur && d.disband && d.disband < to && d.disband >= from) to = d.disband;
      // The Financial Summary page's Total Contributions leaves out unitemized receipts (its expenditures include unitemized ones;
      // the committee page's contribution total includes them): on 2016-2025 cycles, dropping Unitemized rows from the bulk sum matches
      // the stated total for most committee-cycles that have them, and keeping them for almost none.
      // two Summary entries for one year share that year's bulk rows (the bulk file has no cycle on its rows): the rows and their
      // checks go to the entry with the most activity, compared with the entries' summed figures; the other entry carries its stated figures
      const grp = mine.filter(x => x.cycle === y), primary = grp.reduce((a, x) => x.con + x.exp > a.con + a.exp ? x : a, grp[0]), dup = grp.length > 1 && !isCur, isPrimary = c === primary;
      const sumFig = k => grp.reduce((a, x) => a + x[k], 0);
      const inC = isPrimary ? C.filter(r => r.ContributionDate.slice(0, 10) >= from && r.ContributionDate.slice(0, 10) <= to) : [];
      const inE = isPrimary ? E.filter(r => r.Expenditure_Date.slice(0, 10) >= from && r.Expenditure_Date.slice(0, 10) <= to) : [];
      const unit = inC.filter(r => r.Type === 'Unitemized').reduce((a, r) => a + cents(r.Amount), 0);
      // checks
      checks.push({ who, cycle: String(y), committee: d.name || cm.get(id).CommitteeName, what: `${tag}: beginning balance + contributions (Financial Summary, which leaves out unitemized receipts) + unitemized receipts in the bulk download dated ${from}..${to} - expenditures = stated ending balance (Financial Summary)`, ours: usd(c.beg + c.con + unit - c.exp), official: usd(c.end) });
      const prev = sorted[sorted.indexOf(c) - 1];
      if (prev) checks.push({ who, cycle: String(y), committee: d.name || cm.get(id).CommitteeName, what: `${tag}: beginning balance = ending balance of the ${prev.cycle} reporting cycle (Financial Summary)`, ours: usd(c.beg), official: usd(prev.end) });
      if (isCur) for (const [f, l] of [['beg', 'beginning balance'], ['con', 'total contributions'], ['exp', 'total expenditures'], ['end', 'ending balance']])
        checks.push({ who, cycle: String(y), committee: d.name || cm.get(id).CommitteeName, what: `${tag}: committee page ${l} (through ${d.asOf}) = Financial Summary page ${l}${f === 'con' ? ' + unitemized receipts in the bulk download (the Summary page leaves them out)' : ''}`, ours: usd(d.cur[f]), official: usd(c[f] + (f === 'con' ? unit : 0)) });
      const counted = inC.filter(r => CONTRIB.has(r.Type)), matchSet = inC.filter(r => CONTRIB.has(r.Type) && (isCur || r.Type !== 'Unitemized')), other = inC.filter(r => !CONTRIB.has(r.Type));
      const otherTypes = [...new Set(other.map(r => r.Type))];
      const ofEntries = dup ? ` (summed over the ${grp.length} Financial Summary entries listed for ${y})` : '';
      if (isPrimary) {
        checks.push({ who, cycle: String(y), committee: d.name || cm.get(id).CommitteeName, what: `${tag}: contributions in the bulk download dated ${from}..${to} (${[...CONTRIB].filter(t => isCur || t !== 'Unitemized').join(', ')}) = stated total contributions${ofEntries}${otherTypes.length ? `; not counted: ${otherTypes.join(', ')}` : ''}`, ours: usd(matchSet.reduce((a, r) => a + cents(r.Amount), 0)), official: usd(dup ? sumFig('con') : fig.con) });
        checks.push({ who, cycle: String(y), committee: d.name || cm.get(id).CommitteeName, what: `${tag}: expenditures in the bulk download dated ${from}..${to} (all but Loan Payment) = stated total expenditures${ofEntries}`, ours: usd(inE.filter(SPENT).reduce((a, r) => a + cents(r.Amount), 0)), official: usd(dup ? sumFig('exp') : fig.exp) });
      }
      // every contributor (receipts of the counted types), summed by name + city/state as filed
      const cmap = new Map();
      for (const r of counted) {
        const nm = r.Name.replace(/\s+/g, ' ') || `(${r.Type})`, place = [r.City, r.State].filter(Boolean).join(', ');
        const key = nm.toUpperCase() + '|' + place.toUpperCase();
        const e = cmap.get(key) || [nm, 0, 0, place, '']; e[1] += cents(r.Amount); e[2]++; if (r.Occupation) e[4] = r.Occupation; cmap.set(key, e);
      }
      const contributors = [...cmap.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
      const pmap = new Map();
      for (const r of inE) {
        const nm = r.Name.replace(/\s+/g, ' ') || `(${r.ExpenditureCode})`;
        const e = pmap.get(nm.toUpperCase()) || [nm, 0, 0, r.Purpose || r.ExpenditureCode]; e[1] += cents(r.Amount); e[2]++; pmap.set(nm.toUpperCase(), e);
      }
      const payees = [...pmap.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3]]);
      const receipts = {}; for (const r of other) receipts[r.Type] = usd((receipts[r.Type] ? Math.round(receipts[r.Type] * 100) : 0) + cents(r.Amount));
      filers.push({
        name, office: d.office || d.type, type: d.type, district: d.district, party: d.party, committee: d.name || cm.get(id).CommitteeName, file: id, id: rid,
        cycle: String(y), cycleLabel: c.label || undefined, from, to, current: isCur || undefined, asOf: isCur ? d.asOf : undefined,
        bulkOnOtherEntry: !isPrimary && grp.length > 1 ? true : undefined, raised: usd(fig.con), unitemized: isCur ? undefined : usd(unit), spent: usd(fig.exp), cash: usd(fig.end), beginning: usd(fig.beg), debtsOwedBy: usd(c.debtBy), debtsOwedTo: usd(c.debtTo),
        top: contributors.filter(x => x[1] > 0 && !/^\(/.test(x[0])).slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
        otherReceipts: Object.keys(receipts).length ? receipts : undefined,
        status: d.status, src: { url: `${SITE}SearchPages/CommitteeFinancialSummary.aspx?CaOrgId=${id}`, label: `Indiana Election Division — ${d.name || cm.get(id).CommitteeName} (file ${id}), ${y} reporting cycle` },
        rec,
      });
      for (let i = c0; i < checks.length; i++) checks[i].rec = rec;
    }
  }
  if (missing.length) notes.push(`pages the site did not return after retries (left out): ${missing.join(', ')}`);
  for (const n of notes) console.log('note:', n);
  console.log(filers.length, 'filer records;', filers.filter(f => f.id).length, 'linked;', new Set(filers.filter(f => f.id).map(f => f.id)).size, 'officeholders');
  write(ST, {
    authority: 'Indiana Election Division',
    cycle: `Every Indiana reporting cycle (calendar year) from ${FIRST} through ${LAST}`,
    sources: [
      { label: 'Committee Search (candidate committees, CSV export)', url: `${SITE}SearchPages/CommitteeSearch.aspx` },
      { label: 'Committee Detail and Financial Summary (per committee)', url: `${SITE}SearchPages/CommitteeDetail.aspx` },
      { label: 'Bulk contribution and expenditure data downloads', url: `${SITE}Reporting/DataDownload.aspx` },
    ],
    filers, checks, notes,
  });
}

module.exports = { bulk, detail, summary, committees, qcsv, cents };
if (require.main === module) main();
