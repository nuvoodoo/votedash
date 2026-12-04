'use strict';
// Alabama: Secretary of State, Elections Division — Fair Campaign Practices Act (FCPA) reporting system (fcpa.alabamavotes.gov).
// Committees: the public Principal Campaign Committee search (JSON). Totals: each filing's own Summary Form 1 (the filed PDF),
// summed over every filing in the cycle. Top contributors: the SoS annual bulk "Cash Contributions" CSV, matched to the
// cycle filings by committee + filed date. Checks per filer, all against figures the filed reports state:
//   a. every filing: beginning balance (line 1) + cash contributions + other receipts − expenditures = ending balance (stated);
//   b. every filing's beginning balance = the previous filing's stated ending balance (including the last pre-cycle filing);
//   c. sum of itemized cash contributions in the bulk file for the cycle filings = sum of those filings' stated itemized lines.
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'AL';
const BASE = 'https://fcpa.alabamavotes.gov';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/AL.json';
const START = '2025-01-01';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
// "$1,234.56", "$-1,234.56", "-$1,234.56" or "($1,234.56)" -> signed cents
const cents = v => { const s = String(v).trim(); const n = Math.round(Math.abs(L.num(s.replace(/[$()\-]/g, ''))) * 100); return /-|^\(/.test(s) ? -n : n; };
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const isoTime = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d) (AM|PM)/.exec(d || ''); if (!m) return iso(d); let h = +m[4] % 12 + (m[6] === 'PM' ? 12 : 0); return `${m[3]}-${m[1]}-${m[2]}T${String(h).padStart(2, '0')}:${m[5]}`; };
const nextDay = s => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

// parallel prefetch into the same cache get() reads (RAW/AL/name), a few at a time
function prefetch(jobs, n = 4) {
  jobs = jobs.filter(j => { const f = path.join(L.RAW, ST, j.name); return !(fs.existsSync(f) && fs.statSync(f).size); });
  if (!jobs.length) return Promise.resolve();
  fs.mkdirSync(path.join(L.RAW, ST), { recursive: true });
  let i = 0, done = 0;
  return new Promise(res => {
    const next = () => {
      if (i >= jobs.length) { if (done === jobs.length) res(); return; }
      const j = jobs[i++];
      execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-o', path.join(L.RAW, ST, j.name), j.url], { windowsHide: true }, () => { done++; if (done % 100 === 0) console.log('  fetched', done, '/', jobs.length); if (done === jobs.length) res(); else next(); });
    };
    for (let k = 0; k < n; k++) next();
  });
}

// The SoS extracts are unquoted comma-separated text: a double quote is literal (BENJAMIN "RUSTY" GLOVER) and a few
// address fields carry a line break, so a record is split on commas and runs until it has the header's field count.
function plainRows(s) {
  const lines = s.split(/\r?\n/); const h = lines[0].split(','); const out = [h]; let buf = null, bad = 0;
  for (const l of lines.slice(1)) {
    buf = buf === null ? l : buf + ' ' + l;
    const n = buf.split(',').length;
    if (n < h.length) continue;
    if (n === h.length) out.push(buf.split(',')); else bad++;
    buf = null;
  }
  if (bad) throw new Error(bad + ' records with more fields than the header');
  return out;
}

// ---------- committees ----------
function committees() {
  const out = [];
  for (const status of ['3', '1']) { // 3 Active, 1 Dissolved
    const crit = encodeURIComponent(JSON.stringify([{ field_key: 'committeeStatus', comparison_type: 'equalTo', comparison_value_1: status }, { field_key: 'committeeType', comparison_type: 'equalTo', comparison_value_1: '1' }]));
    const f = L.get(ST, `${BASE}/page.request.do?page=com.acf.common.page.committeesearchresults&pageNumber=1&pageSize=20000&sortDirection=ASC&sortBy=candidateLastName&criteria=${crit}`, `pcc-status${status}.json`);
    const j = JSON.parse(L.text(f)); if (j.data.list.length !== j.data.totalRecords) throw new Error('committee list truncated');
    out.push(...j.data.list);
  }
  return out;
}

// ---------- roster matching ----------
const NICK = { bill: 'william', will: 'william', billy: 'william', jim: 'james', jimmy: 'james', bob: 'robert', rob: 'robert', bobby: 'robert', mike: 'michael', tom: 'thomas', tommy: 'thomas', dick: 'richard', rick: 'richard', rich: 'richard', ricky: 'richard', chuck: 'charles', charlie: 'charles', joe: 'joseph', joey: 'joseph', ed: 'edward', eddie: 'edward', ted: 'edward', dan: 'daniel', danny: 'daniel', dave: 'david', jack: 'john', johnny: 'john', jon: 'jonathan', ken: 'kenneth', kenny: 'kenneth', larry: 'lawrence', matt: 'matthew', pat: 'patrick', steve: 'steven', tony: 'anthony', andy: 'andrew', drew: 'andrew', chris: 'christopher', greg: 'gregory', jeff: 'jeffrey', jerry: 'gerald', terry: 'terrence', tim: 'timothy', ron: 'ronald', don: 'donald', randy: 'randall', sam: 'samuel', ben: 'benjamin', alex: 'alexander', fred: 'frederick', phil: 'phillip', ray: 'raymond', russ: 'russell', wes: 'wesley', liz: 'elizabeth', beth: 'elizabeth', kate: 'katherine', kathy: 'katherine', cindy: 'cynthia', sue: 'susan', debbie: 'deborah', barb: 'barbara', peggy: 'margaret', nate: 'nathaniel', zach: 'zachary', gil: 'gilbert', jamie: 'james', tj: 'thomas', cj: 'charles', donnie: 'donald', margie: 'margaret' };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z\s'-]/g, ' ').replace(/['-]/g, '').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(jr|sr|ii|iii|iv|v)$/;
function splitName(n) {
  const t = norm(String(n).replace(/"[^"]*"|\([^)]*\)/g, ' ')).split(' ').filter(x => x && !SUFFIX.test(x));
  return { first: t[0] || '', last: t[t.length - 1] || '', all: t };
}
const firstOk = (a, b) => { if (!a || !b) return false; if (a === b) return true; if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) return true; return (NICK[a] || a) === (NICK[b] || b); };
const STATEWIDE = { 'Governor': 'Governor', 'Lieutenant Governor': 'Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'State Auditor': 'State Auditor', 'Commissioner of Agriculture and Industries': 'Commissioner of Agriculture & Industries', 'President, Public Service Commission': 'President of the Public Service Commission' };
function officeMatch(r, c) {
  if (r.office === 'lower') return c.office === 'State Representative' && String(c.jurisdiction || '').toUpperCase() === `HOUSE DISTRICT ${r.district}`;
  if (r.office === 'upper') return c.office === 'State Senator' && String(c.jurisdiction || '').toUpperCase() === `SENATE DISTRICT ${r.district}`;
  const psc = /^Public Service Commissioner, Place (\d)$/.exec(r.office);
  if (psc) return c.office === 'Public Service Commissioner' && [c.place, c.district, c.jurisdiction].some(v => String(v || '').toUpperCase().trim() === `PLACE ${psc[1]}`);
  return STATEWIDE[r.office] && c.office === STATEWIDE[r.office];
}
function nameMatch(r, c) {
  const rn = splitName(r.name);
  const last = norm(c.candidateLastName).split(' ').filter(x => !SUFFIX.test(x));
  if (!last.includes(rn.last)) return false;
  const given = [...norm(c.candidateFirstName).split(' '), ...norm(c.candidateMiddleName).split(' ')].filter(Boolean);
  // initials ("A.J." = Artis J.): the roster's initials are the committee's first + middle initials
  const ini = /^([A-Za-z])\.\s?([A-Za-z])\.?(\s|$)/.exec(String(r.name).trim());
  if (ini && given.length >= 2 && given[0][0] === ini[1].toLowerCase() && given[1][0] === ini[2].toLowerCase()) return true;
  return given.some(g => firstOk(rn.first, g));
}

// ---------- filings ----------
function filings(c) {
  const f = L.get(ST, `${BASE}/page.request.do?page=com.acf.common.page.committeeelectronicfilingsresults&pageNumber=1&pageSize=1000&sortDirection=DESC&sortBy=dueDate&committeeId=${c.id}`, `filings-${c.id}.json`);
  const j = JSON.parse(L.text(f)); if (j.data.list.length !== j.data.totalRecords) throw new Error('filings truncated ' + c.id);
  // 'Pending Amendment' = a filed report whose amendment is still being drafted; the filed original stays the public record
  return j.data.list.filter(x => x.STATUS === 'Filed' || x.STATUS === 'Pending Amendment');
}
const pdfUrl = id => `${BASE}/page.request.do?page=com.acf.committee.reportfiling.page.getcommitteereportfiling&filingId=${id}`;
// Summary Form 1 lines as stated (cents). Weekly/Monthly/Annual: 1, 2a, 2b, 2c, 3a..3c, 4a..4c, 5a..5c, 6a..6c, 7.
// Major Contribution: 1 beginning, 2 cash, 3 in-kind, 4 other receipts, 5 ending.
// Page 1 read with pdftotext -simple2, which keeps each summary line as "<code> <label> <code> <amount>".
const SUMS = new Map();
function summary(id) {
  if (SUMS.has(id)) return SUMS.get(id);
  const f = L.get(ST, pdfUrl(id), `filing-${id}.pdf`);
  let t, s = null;
  try { t = execFileSync('pdftotext', ['-simple2', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true }); } catch (e) { t = null; }
  if (t) {
    s = { major: /MAJOR CONTRIBUTION/i.test(t), daily: /^\s*DAILY\b/m.test(t) };
    // keyed on the code printed beside the amount box; two form versions misprint one code on the total-cash line
    // (older monthly: "2d Total cash ... 2c $x"; annual 1A: "2c Total cash ... 2d $x"), so a box code outside the set falls back to the line's own code
    const CODES = new Set(['1', '2a', '2b', '2c', '3a', '3b', '3c', '4a', '4b', '4c', '5a', '5b', '5c', '6a', '6b', '6c', '7', '2', '3', '4', '5']);
    for (const m of t.matchAll(/^\s*(\d{1,2}[a-d]?)\s.*\s(\d{1,2}[a-d]?)\s+(\(?-?\$-?[\d,]+\.\d\d\)?)\s*$/gm)) {
      const k = CODES.has(m[2]) ? m[2] : CODES.has(m[1]) ? m[1] : null;
      if (k && s[k] === undefined) s[k] = cents(m[3]);
    }
  }
  SUMS.set(id, s); return s;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const all = committees();
  const active = all.filter(c => c.committeeStatus === 'Active');
  const plan = [], left = [];
  for (const r of roster) {
    const m = active.filter(c => officeMatch(r, c) && nameMatch(r, c));
    if (m.length === 1) plan.push({ r, c: m[0] }); else left.push({ name: r.name, office: r.office, district: r.district, why: m.length ? `${m.length} active committees match` : 'no active committee for this office matches the name' });
  }
  console.log('matched', plan.length, 'of', roster.length);

  // filings lists, then the PDFs of every cycle filing (+ the last pre-cycle one, for the opening balance)
  await prefetch(plan.map(p => ({ url: `${BASE}/page.request.do?page=com.acf.common.page.committeeelectronicfilingsresults&pageNumber=1&pageSize=1000&sortDirection=DESC&sortBy=dueDate&committeeId=${p.c.id}`, name: `filings-${p.c.id}.json` })));
  for (const p of plan) {
    // filing order: an original sits at its filed time; an amendment takes the place of the report it replaces, which was
    // filed by that report's due date at the latest (so: the earlier of the amendment's filed time and the end of its due date)
    const list = filings(p.c).map(x => { const filed = isoTime(x.FILEDDATE), due = iso(x.DUEDATE) + 'T23:59'; return { ...x, begin: iso(x.PERIODBEGIN), end: iso(x.PERIODEND), filed, pos: x.AMENDED === 'Yes' && due < filed ? due : filed }; });
    // one filing per report (description + period): the latest filed (an amendment replaces the original)
    // same report type + period with an amendment among them: the latest amendment stands; distinct originals all stand
    const by = new Map(); for (const x of list) { const ty = (/(Monthly|Weekly|Daily|Annual|Major Contribution|Termination) Report/i.exec(x.DESCRIPTION) || [x.DESCRIPTION])[0].toLowerCase(); const k = [ty, x.begin, x.end].join('|'); by.set(k, [...(by.get(k) || []), x]); }
    const uniq = [...by.values()].flatMap(g => g.some(x => x.AMENDED === 'Yes') ? [g.filter(x => x.AMENDED === 'Yes').sort((a, b) => a.filed < b.filed ? 1 : -1)[0]] : g).sort((a, b) => a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.ID - b.ID);
    p.cyc = uniq.filter(x => x.end >= START);
    p.prev = uniq.filter(x => x.end < START).pop() || null;
  }
  await prefetch(plan.flatMap(p => [...p.cyc, ...(p.prev ? [p.prev] : [])].map(x => ({ url: pdfUrl(x.ID), name: `filing-${x.ID}.pdf` }))));
  await prefetch(plan.map(p => ({ url: `${BASE}/page.request.do?page=page.acfPublicCommitteeFinancialSummary&committeeIdStr=${p.c.id}`, name: `summary-${p.c.id}.html` })));

  // bulk itemized cash contributions, 2025 + 2026 (SoS Data Download: page.acfPublicDownloadData)
  const BULK = { 2025: 12, 2026: 54 }; // DOWNLOAD ids of "Cash Contribution" for each year in the download list
  const dl = JSON.parse(L.text(L.get(ST, `${BASE}/page.request.do?page=com.acf.common.page.transactiondatadownloadsresults&pageSize=100&pageNumber=1&sortDirection=ASC&sortBy=state`, 'downloads.json'))).data.list;
  for (const [y, id] of Object.entries(BULK)) if (!dl.some(d => d.DATATYPE === 'Cash Contribution' && String(d.YEAR) === y && d.DOWNLOAD === id)) throw new Error('download list changed for ' + y);
  const wanted = new Set(plan.map(p => p.c.committeeId));
  // contributor name = first, middle, last as filed; the extract's Suffix column is left out: it repeats the committee's
  // candidate's suffix on every row (e.g. "III" on all of a committee's rows, non-itemized and businesses included)
  const contrib = new Map(); // committeeId -> rows
  for (const y of Object.keys(BULK)) {
    const f = L.unzip(L.get(ST, `${BASE}/page.request.do?page=getTransactionData&id=${BULK[y]}`, `${y}_CashContributions.zip`))[0];
    const rows = plainRows(L.text(f)); const h = rows[0]; const ix = n => { const i = h.indexOf(n); if (i < 0) throw new Error('no column ' + n); return i; };
    const I = { id: ix('CommitteeId'), amt: ix('ContributionAmount'), date: ix('ContributionDate'), last: ix('LastName'), first: ix('FirstName'), mi: ix('MI'), suf: ix('Suffix'), filed: ix('FiledDate'), type: ix('ContributionType'), ctype: ix('ContributorType'), am: ix('Amended'), cid: ix('ContributionID') };
    for (const x of rows.slice(1)) {
      if (x.length !== h.length || !wanted.has(x[I.id])) continue;
      const a = contrib.get(x[I.id]) || []; a.push({ amt: cents(x[I.amt]), date: iso(x[I.date]), filed: iso(x[I.filed]), type: x[I.type].trim(), ctype: x[I.ctype].trim(), am: x[I.am], cid: x[I.cid], name: [x[I.first], x[I.mi], x[I.last]].map(s => String(s).trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ') }); contrib.set(x[I.id], a);
    }
  }

  const filers = [], checks = [];
  for (const p of plan) {
    const { r, c } = p;
    if (!p.cyc.length) { left.push({ name: r.name, office: r.office, district: r.district, why: 'no filings in the cycle' }); continue; }
    const who = r.id;
    let raised = 0, spent = 0, item = 0, bad = null, prevEnd = null;
    if (p.prev) { const s = summary(p.prev.ID); prevEnd = s ? (s.major ? s['5'] : s['7']) : undefined; }
    for (const x of p.cyc) {
      const s = summary(x.ID);
      const label = `${x.DESCRIPTION.replace(/^\d{4} /, '')} ${x.begin}..${x.end} (filing ${x.ID})`;
      if (!s) { bad = 'unreadable filing ' + x.ID; checks.push({ who, what: `${label}: filed summary readable`, ours: 0, official: 1 }); continue; }
      const B = s['1'], E = s.major ? s['5'] : s['7'], cash = s.major ? s['2'] : s['2c'], oth = s.major ? s['4'] : s['4c'], exp = s.major ? 0 : s['5c'];
      const itm = s.major ? s['2'] : s['2a'];
      if ([B, E, cash, oth, exp, itm].some(v => v === undefined)) { checks.push({ who, what: `${label}: summary lines present`, ours: 0, official: 1 }); continue; }
      // major contribution form: in-kind (line 3) is not cash, so — as on the regular form — it does not move the balance
      if (s.major) checks.push({ who, what: `${label}: beginning + cash contributions + other receipts = ending balance (major contribution form)`, ours: B + cash + oth, official: E });
      else checks.push({ who, what: `${label}: beginning + cash contributions + other receipts − expenditures = ending balance`, ours: B + cash + oth - exp, official: E });
      if (prevEnd !== null) checks.push({ who, what: `${label}: beginning balance = previous filing's ending balance`, ours: B, official: prevEnd === undefined ? NaN : prevEnd });
      prevEnd = E; raised += cash + oth; spent += exp; item += itm;
    }
    // the committee's Annual Financial Summary page (agency totals by calendar year) vs our 2025 filings
    const fsum = /financialSummaryData = (\{.*?\});/.exec(L.text(L.get(ST, `${BASE}/page.request.do?page=page.acfPublicCommitteeFinancialSummary&committeeIdStr=${c.id}`, `summary-${c.id}.html`)));
    const y25 = fsum && JSON.parse(fsum[1])['2025'];
    if (y25) {
      let c25 = 0, ok = true; for (const x of p.cyc.filter(x => x.end <= '2025-12-31')) { const s = summary(x.ID); if (!s) { ok = false; break; } c25 += s.major ? s['2'] : s['2c']; }
      if (ok) checks.push({ who, what: 'cash contributions on the 2025 filings = the Annual Financial Summary page, year 2025 "Total Cash Contributions"', ours: c25, official: Math.round(y25.cashContributions * 100) });
    }
    const last = p.cyc[p.cyc.length - 1];
    // itemized cash contributions from the bulk file, for the cycle filings (matched on the filing's filed date)
    const filedDays = new Set(p.cyc.map(x => x.filed.slice(0, 10)));
    const rows = (contrib.get(c.committeeId) || []).filter(x => x.type === 'Cash (Itemized)' && filedDays.has(x.filed));
    const bulkSum = rows.reduce((s, x) => s + x.amt, 0);
    checks.push({ who, what: `itemized cash contributions in the SoS bulk file for the ${p.cyc.length} cycle filings = sum of the filings' itemized cash lines (2a / major-contribution line 2)`, ours: bulkSum, official: item });
    const tot = new Map(); for (const x of rows) tot.set(x.name, (tot.get(x.name) || 0) + x.amt);
    const top = [...tot].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, v]) => [n, v / 100]);
    const kinds = {}; for (const x of rows) { const k = /individual/i.test(x.ctype) ? 'individual' : /committee|pac/i.test(x.ctype) ? 'committee' : /party/i.test(x.ctype) ? 'party' : /candidate|self/i.test(x.ctype) ? 'self' : 'other'; kinds[k] = (kinds[k] || 0) + x.amt; }
    for (const k in kinds) kinds[k] /= 100;
    const sLast = summary(last.ID);
    filers.push({
      name: [c.candidateFirstName, c.candidateMiddleName, c.candidateLastName].filter(Boolean).join(' ').replace(/\s+/g, ' '), office: r.office, district: r.district, party: c.party || r.party,
      committee: c.committeeName || `Principal campaign committee of ${[c.candidateFirstName, c.candidateLastName].join(' ')} (FCPA ${c.committeeId})`, id: who,
      from: p.prev ? nextDay(p.prev.end) : p.cyc[0].begin, to: last.end,
      raised: raised / 100, spent: spent / 100, cash: sLast ? (sLast.major ? sLast['5'] : sLast['7']) / 100 : null,
      top, kinds, src: { url: `${BASE}/page.request.do?page=page.acfPublicCommitteeDetails&type=${Buffer.from('pcc').toString('base64')}&id=${encodeURIComponent(Buffer.from(String(c.id)).toString('base64'))}`, label: `Alabama FCPA committee ${c.committeeId}` },
    });
  }
  fs.writeFileSync(path.join(L.RAW, ST, 'left-out.json'), JSON.stringify(left, null, 1));
  console.log('left out', left.length, '(list in', path.join(L.RAW, ST, 'left-out.json') + ')');
  L.write(ST, {
    authority: 'Alabama Secretary of State, Elections Division (Fair Campaign Practices Act reporting system)', cycle: '2025–26',
    sources: [
      { label: 'Alabama FCPA Principal Campaign Committee search', url: `${BASE}/page.request.do?page=page.acfPublicPrincipalCampaignCommitteeSearch` },
      { label: 'Alabama FCPA filed reports (Summary Form 1 of each filing)', url: `${BASE}/page.request.do?page=page.acfPublicSearchTheFcpaReportingSystemDatabase` },
      { label: 'Alabama FCPA Data Download: 2025 and 2026 Cash Contributions', url: `${BASE}/page.request.do?page=page.acfPublicDownloadData` },
    ],
    filers, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
