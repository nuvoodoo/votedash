'use strict';
// Alabama: Secretary of State, Elections Division — Fair Campaign Practices Act (FCPA) reporting system (fcpa.alabamavotes.gov).
// Every principal campaign committee (active and dissolved) for a state office: Legislature, statewide executive offices,
// Public Service Commission, State Board of Education, and the state courts (Supreme Court, Courts of Civil and Criminal
// Appeals, Circuit and District Courts). One record per committee per election cycle from 2016 on. The FCPA system files
// reports under "<election year> ELECTION CYCLE", a cycle being the election year and the year before it (2025–26 = the
// 2026 election cycle), so cycles here are 2015–16, 2017–18, ... 2025–26.
// Totals: the committee's Annual Financial Summary page (agency totals per calendar year: beginning balance, cash
// contributions, other receipts, expenditures, ending balance). The current year (2026) has no annual summary yet: cash on
// hand = the ending balance stated on the committee's latest filed report (Summary Form 1 of the filed PDF); 2026 receipts
// and expenditures = the SoS 2026 bulk transaction files.
// Contributors and payees: the SoS annual bulk files (Cash Contributions, In-Kind Contributions, Expenditures).
// Checks, all against figures the agency states:
//   a. each year on the summary page: beginning + cash contributions + other receipts − expenditures = ending balance;
//   b. each year's beginning balance = the previous year's ending balance;
//   c. each year: the bulk file's cash contributions / other receipts / expenditures for the committee = the summary page's;
//   d. 2026: last annual ending balance + 2026 bulk receipts − 2026 bulk expenditures = latest filed report's ending balance.
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'AL';
const BASE = 'https://fcpa.alabamavotes.gov';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/AL.json';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const OFFICES = new Set(['State Representative', 'State Senator', 'Governor', 'Lt. Governor', 'Attorney General', 'Secretary of State', 'State Treasurer', 'State Auditor', 'Commissioner of Agriculture & Industries', 'Public Service Commissioner', 'President of the Public Service Commission', 'State Board of Education', 'Supreme Court Chief Justice', 'Supreme Court Associate Justice', 'Court of Civil Appeals Judge', 'Court of Criminal Appeals Judge', 'Circuit Court Judge', 'District Court Judge']);
const CYCLES = [2016, 2018, 2020, 2022, 2024, 2026]; // election year; the cycle is that year and the one before
const CUR = 2026;
const cents = v => { const s = String(v).trim(); const n = Math.round(Math.abs(L.num(s.replace(/[$()\-]/g, ''))) * 100); return /-|^\(/.test(s) ? -n : n; };
const r2 = v => Math.round(v * 100);
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const isoTime = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d) (AM|PM)/.exec(d || ''); if (!m) return iso(d); let h = +m[4] % 12 + (m[6] === 'PM' ? 12 : 0); return `${m[3]}-${m[1]}-${m[2]}T${String(h).padStart(2, '0')}:${m[5]}`; };
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

function prefetch(jobs, n = 4) {
  jobs = jobs.filter(j => { const f = path.join(L.RAW, ST, j.name); return !(fs.existsSync(f) && fs.statSync(f).size); });
  if (!jobs.length) return Promise.resolve();
  console.log('  fetching', jobs.length);
  fs.mkdirSync(path.join(L.RAW, ST), { recursive: true });
  let i = 0, done = 0;
  return new Promise(res => {
    const next = () => {
      if (i >= jobs.length) { if (done === jobs.length) res(); return; }
      const j = jobs[i++];
      execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', UA, '-o', path.join(L.RAW, ST, j.name), j.url], { windowsHide: true }, () => { done++; if (done % 200 === 0) console.log('  fetched', done, '/', jobs.length); if (done === jobs.length) res(); else next(); });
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

// ---------- roster matching (officeholder -> their one active committee for that office) ----------
const NICK = { bill: 'william', will: 'william', billy: 'william', jim: 'james', jimmy: 'james', bob: 'robert', rob: 'robert', bobby: 'robert', mike: 'michael', tom: 'thomas', tommy: 'thomas', dick: 'richard', rick: 'richard', rich: 'richard', ricky: 'richard', chuck: 'charles', charlie: 'charles', joe: 'joseph', joey: 'joseph', ed: 'edward', eddie: 'edward', ted: 'edward', dan: 'daniel', danny: 'daniel', dave: 'david', jack: 'john', johnny: 'john', jon: 'jonathan', ken: 'kenneth', kenny: 'kenneth', larry: 'lawrence', matt: 'matthew', pat: 'patrick', steve: 'steven', tony: 'anthony', andy: 'andrew', drew: 'andrew', chris: 'christopher', greg: 'gregory', jeff: 'jeffrey', jerry: 'gerald', terry: 'terrence', tim: 'timothy', ron: 'ronald', don: 'donald', randy: 'randall', sam: 'samuel', ben: 'benjamin', alex: 'alexander', fred: 'frederick', phil: 'phillip', ray: 'raymond', russ: 'russell', wes: 'wesley', liz: 'elizabeth', beth: 'elizabeth', kate: 'katherine', kathy: 'katherine', cindy: 'cynthia', sue: 'susan', debbie: 'deborah', barb: 'barbara', peggy: 'margaret', nate: 'nathaniel', zach: 'zachary', gil: 'gilbert', jamie: 'james', tj: 'thomas', cj: 'charles', donnie: 'donald', margie: 'margaret' };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z\s'-]/g, ' ').replace(/['-]/g, '').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(jr|sr|ii|iii|iv|v)$/;
function splitName(n) { const t = norm(String(n).replace(/"[^"]*"|\([^)]*\)/g, ' ')).split(' ').filter(x => x && !SUFFIX.test(x)); return { first: t[0] || '', last: t[t.length - 1] || '' }; }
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
  const ini = /^([A-Za-z])\.\s?([A-Za-z])\.?(\s|$)/.exec(String(r.name).trim());
  if (ini && given.length >= 2 && given[0][0] === ini[1].toLowerCase() && given[1][0] === ini[2].toLowerCase()) return true;
  return given.some(g => firstOk(rn.first, g));
}

// ---------- filings + Summary Form 1 of a filed report ----------
const filingsUrl = id => `${BASE}/page.request.do?page=com.acf.common.page.committeeelectronicfilingsresults&pageNumber=1&pageSize=1000&sortDirection=DESC&sortBy=dueDate&committeeId=${id}`;
function filings(c) {
  const j = JSON.parse(L.text(L.get(ST, filingsUrl(c.id), `filings-${c.id}.json`))); if (j.data.list.length >= 1000) throw new Error('filings truncated ' + c.id); // (totalRecords can count one more than the public list returns at any page size)
  // 'Pending Amendment' = a filed report whose amendment is still being drafted; the filed original stays the public record
  const list = j.data.list.filter(x => x.STATUS === 'Filed' || x.STATUS === 'Pending Amendment').map(x => { const filed = isoTime(x.FILEDDATE), due = iso(x.DUEDATE) + 'T23:59'; return { ...x, begin: iso(x.PERIODBEGIN), end: iso(x.PERIODEND), filed, pos: x.AMENDED === 'Yes' && due < filed ? due : filed }; });
  // one filing per report type + period: with an amendment among them the latest amendment stands; distinct originals all stand.
  // Order: an original sits at its filed time; an amendment at the earlier of its filed time and its due date.
  const by = new Map(); for (const x of list) { const ty = (/(Monthly|Weekly|Daily|Annual|Major Contribution|Termination) Report/i.exec(x.DESCRIPTION) || [x.DESCRIPTION])[0].toLowerCase(); const k = [ty, x.begin, x.end].join('|'); by.set(k, [...(by.get(k) || []), x]); }
  return [...by.values()].flatMap(g => g.some(x => x.AMENDED === 'Yes') ? [g.filter(x => x.AMENDED === 'Yes').sort((a, b) => a.filed < b.filed ? 1 : -1)[0]] : g).sort((a, b) => a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.ID - b.ID);
}
const pdfUrl = id => `${BASE}/page.request.do?page=com.acf.committee.reportfiling.page.getcommitteereportfiling&filingId=${id}`;
// ending balance stated on Summary Form 1 (line 7; Major Contribution form: line 5), page 1 via pdftotext -simple2
function endingBalance(id) {
  let t; try { t = execFileSync('pdftotext', ['-simple2', '-l', '1', L.get(ST, pdfUrl(id), `filing-${id}.pdf`), '-'], { encoding: 'utf8', windowsHide: true }); } catch (e) { return undefined; }
  const s = { major: /MAJOR CONTRIBUTION/i.test(t) };
  const CODES = new Set(['1', '2a', '2b', '2c', '3a', '3b', '3c', '4a', '4b', '4c', '5a', '5b', '5c', '6a', '6b', '6c', '7', '2', '3', '4', '5']);
  for (const m of t.matchAll(/^\s*(\d{1,2}[a-d]?)\s.*\s(\d{1,2}[a-d]?)\s+(\(?-?\$-?[\d,]+\.\d\d\)?)\s*$/gm)) { const k = CODES.has(m[2]) ? m[2] : CODES.has(m[1]) ? m[1] : null; if (k && s[k] === undefined) s[k] = cents(m[3]); }
  return s.major ? s['5'] : s['7'];
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const all = committees().filter(c => OFFICES.has(c.office));
  console.log('state-office committees', all.length);
  const active = all.filter(c => c.committeeStatus === 'Active');
  const link = new Map(), unlinked = [];
  for (const r of roster) {
    const m = active.filter(c => officeMatch(r, c) && nameMatch(r, c));
    if (m.length === 1) link.set(m[0].id, r); else unlinked.push({ name: r.name, office: r.office, district: r.district, why: m.length ? `${m.length} active committees match` : 'no active committee for this office matches the name' });
  }
  console.log('officeholders linked', link.size, 'of', roster.length);

  // annual financial summaries
  const sumUrl = id => `${BASE}/page.request.do?page=page.acfPublicCommitteeFinancialSummary&committeeIdStr=${id}`;
  await prefetch(all.map(c => ({ url: sumUrl(c.id), name: `summary-${c.id}.html` })));
  const years = new Map(); // internal id -> { year: {...} }
  for (const c of all) {
    const m = /financialSummaryData = (\{.*?\});/.exec(L.text(L.get(ST, sumUrl(c.id), `summary-${c.id}.html`)));
    const d = m ? JSON.parse(m[1]) : {}; const y = {}; for (const k of Object.keys(d)) if (/^\d{4}$/.test(k)) y[k] = d[k];
    years.set(c.id, y);
  }

  // bulk files, every year 2015..2026 (ids looked up in the SoS download list)
  const dl = JSON.parse(L.text(L.get(ST, `${BASE}/page.request.do?page=com.acf.common.page.transactiondatadownloadsresults&pageSize=100&pageNumber=1&sortDirection=ASC&sortBy=state`, 'downloads.json'))).data.list;
  const KIND = { 'Cash Contribution': 'CashContributions', 'In-Kind Contribution': 'InKind', 'Other Receipts': 'OtherReceipts', 'Expenditure': 'Expenditures' };
  const byFcpa = new Map(all.map(c => [c.committeeId, c]));
  const T = new Map(); // fcpa id -> year -> { cash, other, exp, contrib: Map, pay: Map, kinds }
  const slot = (cid, y) => { let a = T.get(cid); if (!a) T.set(cid, a = {}); return a[y] || (a[y] = { cash: 0, other: 0, exp: 0, contrib: new Map(), pay: new Map(), kinds: {} }); };
  for (let y = CYCLES[0] - 1; y <= CUR; y++) for (const [dt, kind] of Object.entries(KIND)) {
    const d = dl.find(x => x.DATATYPE === dt && x.YEAR === y); if (!d) throw new Error(`no ${dt} download for ${y}`);
    const rows = plainRows(L.text(L.unzip(L.get(ST, `${BASE}/page.request.do?page=getTransactionData&id=${d.DOWNLOAD}`, `${y}_${kind}.zip`))[0]));
    const h = rows[0]; const ix = n => { const i = h.indexOf(n); if (i < 0) throw new Error(`no column ${n} in ${y} ${kind}`); return i; };
    const I = { id: ix('CommitteeId'), last: ix('LastName'), first: ix('FirstName'), mi: ix('MI'), city: ix('City'), st: ix('State') };
    if (kind === 'Expenditures') { I.amt = ix('ExpenditureAmount'); I.type = ix('ExpenditureType'); I.purpose = ix('Purpose'); }
    else if (kind === 'OtherReceipts') { I.amt = ix('ReceiptAmount'); I.type = ix('ReceiptType'); }
    else { I.amt = ix('ContributionAmount'); I.type = ix('ContributionType'); I.ctype = ix('ContributorType'); }
    for (const x of rows.slice(1)) {
      if (!byFcpa.has(x[I.id])) continue;
      const s = slot(x[I.id], y), a = cents(x[I.amt]), ty = x[I.type].trim();
      // contributor / payee name as filed: first, middle, last (the Suffix column repeats the committee candidate's suffix on every row, so it is left out)
      const name = clean([x[I.first], x[I.mi], x[I.last]].join(' ')), where = clean([clean(x[I.city]), clean(x[I.st])].filter(Boolean).join(', '));
      if (kind === 'OtherReceipts') { s.other += a; continue; }
      if (kind === 'Expenditures') {
        if (/Line of Credit/i.test(ty)) continue; // the summary page carries line-of-credit expenditures separately, outside "expenditures"
        s.exp += a;
        if (ty === 'Itemized') { const p = s.pay.get(name) || { a: 0, n: 0, why: {} }; p.a += a; p.n++; const w = clean(x[I.purpose]); if (w) p.why[w] = (p.why[w] || 0) + 1; s.pay.set(name, p); }
        continue;
      }
      // the Cash Contributions file also carries in-kind rows; cash totals count only the cash types
      if (kind === 'CashContributions' && !/^Cash/i.test(ty)) continue;
      if (kind === 'CashContributions') s.cash += a;
      if (/Itemized\)?$/.test(ty) && !/Non-Itemized/i.test(ty)) {
        const k = name + '|' + where; const p = s.contrib.get(k) || { name, where, a: 0, n: 0 }; p.a += a; p.n++; s.contrib.set(k, p);
        const ct = x[I.ctype].trim(); const kk = /individual/i.test(ct) ? 'individual' : /committee|pac/i.test(ct) ? 'committee' : /party/i.test(ct) ? 'party' : /candidate|self/i.test(ct) ? 'self' : 'other'; s.kinds[kk] = (s.kinds[kk] || 0) + a;
      }
    }
    console.log('  bulk', y, kind, rows.length - 1);
  }

  // current year: latest filed report (for committees that filed this year or are still active)
  const cur = all.filter(c => c.committeeStatus === 'Active' || (T.get(c.committeeId) || {})[CUR]);
  await prefetch(cur.map(c => ({ url: filingsUrl(c.id), name: `filings-${c.id}.json` })));
  const latest = new Map();
  for (const c of cur) { const f = filings(c).filter(x => x.end >= `${CUR}-01-01`); if (f.length) latest.set(c.id, f[f.length - 1]); }
  await prefetch([...latest.values()].map(x => ({ url: pdfUrl(x.ID), name: `filing-${x.ID}.pdf` })));

  const filers = [], checks = [];
  let contributorRows = 0;
  for (const c of all) {
    const r = link.get(c.id) || null, Y = years.get(c.id), tx = T.get(c.committeeId) || {};
    const who = r ? r.id : null;
    const name = clean([c.candidateFirstName, c.candidateMiddleName, c.candidateLastName].join(' '));
    const key = who || name; // lib.write attaches failed checks by id, or by name for unlinked filers
    for (const E of CYCLES) {
      const ys = [E - 1, E].filter(y => Y[y] || (y === CUR && (latest.has(c.id) || tx[y])));
      if (!ys.length) continue;
      const label = `${E - 1}–${String(E).slice(2)}`;
      let raised = 0, spent = 0, cash = null, to = null; const lastY = Object.keys(Y).filter(y => +y < CUR).sort().pop();
      for (const y of ys) {
        const d = Y[y];
        if (d) {
          const b = r2(d.beginningBalance), ca = r2(d.cashContributions), o = r2(d.otherReceipts), e = r2(d.expenditures), en = r2(d.endingBalance);
          raised += ca + o; spent += e; cash = en; to = `${y}-12-31`;
          checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle, ${y} Annual Financial Summary: beginning + cash contributions + other receipts − expenditures = ending balance`, ours: b + ca + o - e, official: en });
          const p = Y[y - 1]; if (p) checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle, ${y} Annual Financial Summary: beginning balance = ${y - 1} ending balance`, ours: b, official: r2(p.endingBalance) });
          const t = tx[y] || { cash: 0, other: 0, exp: 0 };
          checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle, ${y}: cash contributions in the SoS ${y} bulk file = Annual Financial Summary "Total Cash Contributions"`, ours: t.cash, official: ca });
          checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle, ${y}: other receipts in the SoS ${y} bulk file = Annual Financial Summary "Total Other Receipts"`, ours: t.other, official: o });
          checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle, ${y}: expenditures in the SoS ${y} bulk file = Annual Financial Summary "Total Expenditures"`, ours: t.exp, official: e });
        } else { // the current year: bulk transactions, cash on hand from the latest filed report
          const t = tx[y] || { cash: 0, other: 0, exp: 0 }; raised += t.cash + t.other; spent += t.exp;
          const lf = latest.get(c.id);
          if (lf) {
            const en = endingBalance(lf.ID); cash = en === undefined ? null : en; to = lf.end;
            const open = lastY ? r2(Y[lastY].endingBalance) : 0;
            if (en === undefined) checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle: latest filed report (filing ${lf.ID}) summary readable`, ours: 0, official: 1 });
            else checks.push({ who: key, cycle: label, rec: c.committeeId + '|' + label, what: `${label} cycle: ${lastY ? lastY + ' ending balance' : 'opening balance 0'} + ${y} cash contributions + other receipts − expenditures (SoS ${y} bulk files) = ending balance on the latest filed report (${lf.DESCRIPTION.replace(/^\d{4} /, '')} ${lf.begin}..${lf.end}, filing ${lf.ID})`, ours: open + t.cash + t.other - t.exp, official: en });
          } else to = `${y}-12-31`;
        }
      }
      const merge = (k) => { const m = new Map(); for (const y of ys) for (const [kk, v] of (tx[y] || {})[k] || []) { const p = m.get(kk); if (p) { p.a += v.a; p.n += v.n; if (v.why) for (const w in v.why) p.why[w] = (p.why[w] || 0) + v.why[w]; } else m.set(kk, { ...v, why: v.why ? { ...v.why } : undefined }); } return [...m.values()].sort((a, b) => b.a - a.a); };
      const contributors = merge('contrib').map(p => [p.name, p.a / 100, p.n, p.where || null, null]);
      const payees = merge('pay').map(p => [p.name, p.a / 100, p.n, Object.entries(p.why || {}).sort((a, b) => b[1] - a[1]).map(w => w[0])[0] || null]);
      const kinds = {}; for (const y of ys) for (const [k, v] of Object.entries((tx[y] || {}).kinds || {})) kinds[k] = (kinds[k] || 0) + v; for (const k in kinds) kinds[k] /= 100;
      contributorRows += contributors.length;
      filers.push({
        name, office: c.office, district: clean(c.jurisdiction || c.district) || null, party: c.party || null,
        committee: `Principal campaign committee of ${name} (FCPA ${c.committeeId}, ${c.committeeStatus.toLowerCase()})`, id: who,
        cycle: label, rec: c.committeeId + '|' + label, from: `${ys[0]}-01-01`, to,
        raised: raised / 100, spent: spent / 100, cash: cash === null ? null : cash / 100,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees, kinds,
        src: { url: `${BASE}/page.request.do?page=page.acfPublicCommitteeDetails&type=${Buffer.from('pcc').toString('base64')}&id=${encodeURIComponent(Buffer.from(String(c.id)).toString('base64'))}`, label: `Alabama FCPA committee ${c.committeeId}` },
      });
    }
  }
  fs.writeFileSync(path.join(L.RAW, ST, 'unlinked-officeholders.json'), JSON.stringify(unlinked, null, 1));
  console.log('records', filers.length, 'linked records', filers.filter(f => f.id).length, 'contributor rows', contributorRows, 'officeholders not linked', unlinked.length);
  L.write(ST, {
    authority: 'Alabama Secretary of State, Elections Division (Fair Campaign Practices Act reporting system)', cycle: '2015–16 through 2025–26',
    sources: [
      { label: 'Alabama FCPA Principal Campaign Committee search', url: `${BASE}/page.request.do?page=page.acfPublicPrincipalCampaignCommitteeSearch` },
      { label: 'Alabama FCPA committee Annual Financial Summary pages', url: `${BASE}/page.request.do?page=page.acfPublicSearchTheFcpaReportingSystemDatabase` },
      { label: 'Alabama FCPA filed reports (Summary Form 1 of the latest 2026 filing)', url: `${BASE}/page.request.do?page=page.acfPublicSearchTheFcpaReportingSystemDatabase` },
      { label: 'Alabama FCPA Data Download: Cash Contributions, In-Kind Contributions, Other Receipts, Expenditures, 2015–2026', url: `${BASE}/page.request.do?page=page.acfPublicDownloadData` },
    ],
    notes: ['Cycles follow the FCPA "election cycle": the election year and the year before it.', 'Raised = cash contributions + other receipts; spent = expenditures (line-of-credit expenditures are reported separately by the agency and not included).'],
    filers, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
