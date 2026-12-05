'use strict';
// Arkansas: Secretary of State, Campaign Finance and Ethics Disclosures (financial-disclosures.sos.arkansas.gov).
// Two agency systems, both public, no login:
//  1. Current system (reports from 2023 on): the public filer list (agency totals raised / spent / balance per candidate
//     registration), each registration's filed reports and their PDFs, and the bulk Contributions / Expenditures exports
//     (filing years 2022–2026). One record per candidate registration (= one election).
//  2. Legacy system (reports filed 2017–2024, periods through 2022): "Legacy Filed Reports", PDF only. Every report of every
//     state-office candidate registration is read: cover summary (lines 4–9), itemized monetary contributions (section 15),
//     itemized non-money contributions (section 13) and itemized expenditures (section 23).
// State offices: Legislature, statewide executive offices, Supreme Court, Court of Appeals, Circuit and State District Courts.
// Checks, all against agency-stated figures:
//   current: filer-list totals = the latest report's cumulative lines 7 / 8 and closing balance (line 9);
//            bulk contributions (itemized + non-itemized monetary) = latest cumulative line 7; bulk expenditures = line 8.
//   legacy:  every report: line 4 + 5 + 6 + 7 − 8 = line 9; line 4 = previous report's line 9;
//            itemized contributions read from the report = its line 16; non-money = line 14; itemized expenditures = line 24;
//            sum of every report's period line 7 / 8 = the last report's cumulative line 7 / 8.
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'AR';
const API = 'https://api-ethics-disclosures.sos.arkansas.gov/api';
const SITE = 'https://financial-disclosures.sos.arkansas.gov';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/AR.json';
const DIR = path.join(L.RAW, ST);
const OFF_NEW = new Set(['State Senate', 'State Representative', 'Governor', 'Lieutenant Governor', 'Secretary Of State', 'State Treasurer', 'Auditor Of State', 'Attorney General', 'State Land Commissioner', 'Supreme Court', 'Court of Appeals', 'Circuit Judge', 'State District Court']);
// the legacy list prints "Governor" as "vernor"
const OFF_LEG = { 'State Representative': 'State Representative', 'State Senate': 'State Senate', 'vernor': 'Governor', 'Lieutenant vernor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'Auditor of State': 'Auditor of State', 'State Land Commissioner': 'State Land Commissioner', 'Supreme Court': 'Supreme Court', 'Court of Appeals': 'Court of Appeals', 'Circuit Judge': 'Circuit Judge', 'State District Court': 'State District Court' };
const MONEY = /\(?-?\$-?[\d,]+\.\d\d\)?/g;
const cents = v => { const s = String(v).trim(); const n = Math.round(Math.abs(L.num(s.replace(/[$()\-,]/g, ''))) * 100); return /-|^\(/.test(s) ? -n : n; };
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const mdy = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : (/^\d{4}-\d\d-\d\d/.test(s || '') ? s.slice(0, 10) : null); };

// ---------- fetching (POST JSON, cached in RAW/AR) ----------
function post(name, ep, body) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const b = f + '.body'; fs.writeFileSync(b, JSON.stringify(body));
  execFileSync('curl.exe', ['-s', '-f', '--max-time', '600', '-H', 'Content-Type: application/json', '--data-binary', '@' + b, '-o', f, `${API}/${ep}`], { windowsHide: true });
  fs.unlinkSync(b); return f;
}
function postMany(jobs, n = 6) { // jobs: {name, ep, body}
  jobs = jobs.filter(j => { const f = path.join(DIR, j.name); return !(fs.existsSync(f) && fs.statSync(f).size); });
  if (!jobs.length) return Promise.resolve();
  console.log('  fetching', jobs.length);
  let i = 0, done = 0;
  return new Promise(res => {
    const next = () => {
      if (i >= jobs.length) { if (done === jobs.length) res(); return; }
      const j = jobs[i++]; const f = path.join(DIR, j.name); fs.mkdirSync(path.dirname(f), { recursive: true });
      const b = f + '.body'; fs.writeFileSync(b, JSON.stringify(j.body));
      execFile('curl.exe', ['-s', '-f', '--max-time', '300', '-H', 'Content-Type: application/json', '--data-binary', '@' + b, '-o', f, `${API}/${j.ep}`], { windowsHide: true }, () => { try { fs.unlinkSync(b); } catch (e) { } done++; if (done % 500 === 0) console.log('  fetched', done, '/', jobs.length); if (done === jobs.length) res(); else next(); });
    };
    for (let k = 0; k < n; k++) next();
  });
}
const pdfText = (f, args) => { try { return execFileSync('pdftotext', [...args, f, '-'], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 }); } catch (e) { return null; } };

// ---------- cover summary (both systems): lines 4–9, period and cumulative ----------
function cover(t) {
  const lines = t.split(/\r?\n/); const s = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([4-9])\.\s/.exec(lines[i]); if (!m || s[m[1]]) continue;
    let a = lines[i].match(MONEY);
    // final reports print line 9 ("Carryover funds or debt at close of election") with the amount on a following line
    if (!a && m[1] === '9') for (let k = i + 1; k < Math.min(i + 4, lines.length) && !a; k++) if (!/^\s*\d+\.\s/.test(lines[k])) a = lines[k].match(MONEY);
    if (a) s[m[1]] = { p: cents(a[0]), c: a[1] !== undefined ? cents(a[1]) : null };
  }
  const y = /Year of Election:\s*(\d{4})/.exec(t); s.year = y ? y[1] : null;
  const e = /Type of Election:\s*([A-Za-z ]+?)\s+Year of Election/.exec(t); s.election = e ? e[1] : null;
  return s;
}

// ---------- legacy report schedules (pdftotext -raw keeps each entry's text together) ----------
const ADDR = /^(\d|P\.?\s?O\.?\s|PO\s|Post Office|Box\s|HC\s|Rt\.?\s|Route\s|RR\s)/i;
const CITYST = /([A-Za-z][A-Za-z .'-]*?),?\s+([A-Z]{2}),?\s+\d{5}(-\d{4})?\s*$/;
function section(t, start, end) { const i = t.search(start); if (i < 0) return ''; const j = t.slice(i).search(end); return j < 0 ? t.slice(i) : t.slice(i, i + j); }
// all pages of a section (continuation pages repeat the header) joined
function sections(t, start, end) { let out = '', rest = t; for (; ;) { const i = rest.search(start); if (i < 0) break; rest = rest.slice(i); const j = rest.search(end); const k = rest.slice(1).search(start); const stop = [j, k >= 0 ? k + 1 : -1].filter(x => x > 0); const e = stop.length ? Math.min(...stop) : rest.length; out += rest.slice(0, e) + '\n'; rest = rest.slice(e); if (!rest) break; } return out; }
const NOISE = /^(Ark\. Code|Code shall|REVISED|Please Type|\(Use|Date|Of Address|Contributor$|Place Of Business|Employer\/Occupation|Amount Of|From this|Full Name|receipt|nonmoney item|Description of|Value of|Cumulative|15\.|13\.|\(Does not)/i;
function contributions(t, startRe, totalRe) {
  const body = sections(t, startRe, totalRe);
  const lines = body.split(/\r?\n/).map(clean).filter(l => l && !NOISE.test(l));
  const out = []; let cur = null;
  for (const l of lines) {
    const d = /^(\d{1,2}\/\d{1,2}\/\d{4})\s+(.*)$/.exec(l);
    if (d) { if (cur) out.push(cur); cur = { date: d[1], text: [d[2]], money: [] }; continue; }
    if (!cur) continue;
    const m = l.match(MONEY); if (m && clean(l.replace(MONEY, '')) === '') { cur.money.push(...m); continue; }
    cur.text.push(l);
  }
  if (cur) out.push(cur);
  return out.map(e => {
    const tx = e.text.filter(x => !/^[o\W]?\s*Primary|Run-Off|Special Election|oGeneral|General oGen/i.test(x));
    let k = tx.findIndex((x, i) => i > 0 && ADDR.test(x)); if (k < 0) k = 1;
    const name = clean(tx.slice(0, k).join(' '));
    let z = tx.findIndex((x, i) => i >= k && /\b[A-Z]{2},?\s+\d{5}/.test(x)); if (z < 0) z = k;
    const addr = clean(tx.slice(k, z + 1).join(' ')); const cs = CITYST.exec(addr);
    const emp = clean(tx.slice(z + 1).join(' / ')) || null;
    // amounts: the contribution, then the cumulative total from this contributor
    return { name, where: cs ? `${clean(cs[1].split(',').pop())}, ${cs[2]}` : null, emp, amt: e.money.length ? cents(e.money[0]) : null };
  });
}
function expenditures(t, startRe = /23\. ITEMIZED CAMPAIGN EXPENDITURES/, endRe = /24\. TOTAL ITEMIZED/) {
  const body = sections(t, startRe, endRe);
  const lines = body.split(/\r?\n/).map(clean).filter(l => l && !/^(23\.|7\. ITEMIZED|Please Type|\(Use|Name and Address|Ark\. Code|Code shall|REVISED)/i.test(l));
  const out = []; let buf = [];
  for (const l of lines) {
    const m = /^(.*?)\s*(\d{1,2}\/\d{1,2}\/\d{4})\s+(\(?-?\$-?[\d,]+\.\d\d\)?)$/.exec(l);
    if (!m) { buf.push(l); continue; }
    let k = buf.findIndex((x, i) => i > 0 && ADDR.test(x)); if (k < 0) k = 1;
    out.push({ name: clean(buf.slice(0, k).join(' ')), purpose: clean(m[1]) || null, amt: cents(m[3]) }); buf = [];
  }
  return out;
}
const lineAmt = (t, re) => { const m = re.exec(t); if (!m) return null; const a = t.slice(m.index, m.index + 400).split(/\r?\n/).slice(0, 3).join(' ').match(MONEY); return a ? cents(a[0]) : 0; };

// ---------- roster ----------
const NICK = { bill: 'william', will: 'william', jim: 'james', jimmy: 'james', bob: 'robert', bobby: 'robert', mike: 'michael', tom: 'thomas', rick: 'richard', dick: 'richard', chuck: 'charles', joe: 'joseph', ed: 'edward', dan: 'daniel', dave: 'david', jack: 'john', ken: 'kenneth', larry: 'lawrence', matt: 'matthew', pat: 'patrick', steve: 'steven', tony: 'anthony', andy: 'andrew', chris: 'christopher', greg: 'gregory', jeff: 'jeffrey', tim: 'timothy', ron: 'ronald', don: 'donald', sam: 'samuel', ben: 'benjamin', fred: 'frederick', les: 'lester', jon: 'jonathan', josh: 'joshua', zach: 'zachary', nick: 'nicholas', kim: 'kimberly' };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z\s'-]/g, ' ').replace(/['-]/g, '').replace(/\s+/g, ' ').trim();
const firstOk = (a, b) => { if (!a || !b) return false; if (a === b) return true; if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) return true; return (NICK[a] || a) === (NICK[b] || b); };
const RSTATE = { 'Secretary of State': ['Secretary Of State', 'Secretary of State'], 'Auditor of State': ['Auditor Of State', 'Auditor of State'], 'Treasurer of State': ['State Treasurer'], 'Lieutenant Governor': ['Lieutenant Governor'], 'Governor': ['Governor'], 'Attorney General': ['Attorney General'], 'Commissioner of State Lands': ['State Land Commissioner'] };
function rosterMatch(roster, office, district, first, last) {
  const fn = norm(first).split(' ').filter(Boolean), ln = norm(last).split(' ').filter(x => !/^(jr|sr|ii|iii|iv)$/.test(x));
  const hits = roster.filter(r => {
    if (r.office === 'lower' ? office !== 'State Representative' : r.office === 'upper' ? office !== 'State Senate' : !(RSTATE[r.office] || []).includes(office)) return false;
    if ((r.office === 'lower' || r.office === 'upper') && String(+district) !== String(+r.district)) return false;
    const t = norm(r.name.replace(/"[^"]*"|\([^)]*\)/g, ' ')).split(' ').filter(x => x && !/^(jr|sr|ii|iii|iv)$/.test(x));
    return ln.includes(t[t.length - 1]) && fn.some(f => firstOk(t[0], f));
  });
  return hits.length === 1 ? hits[0] : null;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const filers = [], checks = [];
  let contributorRows = 0;
  const top10 = c => c.slice(0, 10).map(x => [x[0], x[1]]);
  const group = (rows, key, val) => { const m = new Map(); for (const r of rows) { const k = key(r); const p = m.get(k); if (p) val(p, r); else { const q = val(null, r); m.set(k, q); } } return [...m.values()]; };

  // ===== 1. current system =====
  const F = JSON.parse(L.text(post('filers.json', 'PublicFilerDetails/GetCandidateCommitteDetails', { pageNumber: 1, pageSize: 100000 }))).data;
  if (F.items.length !== F.totalItems) throw new Error('filer list truncated');
  // one record per candidate registration (filer entity); the list repeats an entity per filing year: the latest year's row
  const ent = new Map();
  for (const x of F.items.filter(x => x.filerTypeCode === 'CAN' && OFF_NEW.has(x.office))) { const p = ent.get(x.filerEntityID); if (!p || +x.filingYear > +p.filingYear) ent.set(x.filerEntityID, x); }
  console.log('current-system state-office candidate registrations', ent.size);
  await postMany([...ent.values()].map(x => ({ name: `profile/${x.guid}.json`, ep: 'PublicFilerDetails/GetPublicFilerProfileFiling', body: { filerRegistrationGuid: x.guid, pageNumber: 1, pageSize: 1000, sortBy: '', sortType: '' } })));
  const latest = new Map(); // entity -> [reports of the latest period]
  for (const x of ent.values()) {
    const j = JSON.parse(L.text(path.join(DIR, `profile/${x.guid}.json`))).data; if (j.items.length && j.items[0].totalRows !== j.items.length) throw new Error('profile truncated ' + x.guid);
    // one version per report: the highest version
    const v = new Map(); for (const r of j.items) { const k = r.reportName + '|' + r.startDate + '|' + r.endDate; const p = v.get(k); if (!p || r.filerReportVersionID > p.filerReportVersionID) v.set(k, r); }
    const reps = [...v.values()].filter(r => r.filePath);
    if (!reps.length) continue;
    const end = reps.map(r => r.endDate).sort().pop();
    latest.set(x.filerEntityID, { reps: reps.filter(r => r.endDate === end), first: reps.map(r => r.startDate).sort()[0], end });
  }
  await postMany([...latest.values()].flatMap(l => l.reps).map(r => ({ name: `pdf/${r.filerReportGuid}.pdf`, ep: 'PublicFiledReportAndDownload/DownloadDocument', body: { filerReportGuid: r.filerReportGuid, fileName: 'x' } })));

  // bulk exports, filing years 2022–2026
  const tx = new Map(); // entity id -> { con, exp, contrib: [], pay: [] }
  const slot = id => { let s = tx.get(id); if (!s) tx.set(id, s = { con: 0, exp: 0, contrib: [], pay: [] }); return s; };
  for (let y = 2022; y <= 2026; y++) {
    for (const t of ['TCON', 'TEXP']) {
      const f = post(`${t}-${y}.csv`, 'ExportData/GetExportPublicDownloadData', { transactionTypeCode: t, type: 'CSV', filingYear: String(y) });
      const rows = L.csv(L.text(f)); const h = rows[0]; const ix = n => { const i = h.indexOf(n); if (i < 0) throw new Error(`no column ${n} in ${t} ${y}`); return i; };
      const I = { id: ix('Filing Entity ID'), type: ix('Transaction Type'), sub: ix('Transaction Sub Type'), amt: ix('Transaction Amount') };
      if (t === 'TCON') Object.assign(I, { name: ix('Source Name'), addr: ix('Source Address'), emp: ix('Employer Name'), occ: ix('Occupation'), occ2: ix('Occupation Other') });
      else Object.assign(I, { name: ix('Payee Name'), cat: ix('Transaction Category'), cat2: ix('Transaction Category Others') });
      for (const x of rows.slice(1)) {
        if (x.length !== h.length || !ent.has(+x[I.id])) continue;
        const s = slot(+x[I.id]), a = cents(x[I.amt]), sub = x[I.sub];
        if (t === 'TCON') {
          if (x[I.type] !== 'Contribution') continue; // loans and returned contributions are reported on other lines
          if (/Monetary/.test(sub)) s.con += a;
          if (/^Itemized/.test(sub)) { const cs = CITYST.exec(clean(x[I.addr])); s.contrib.push({ name: clean(x[I.name]), where: cs ? `${clean(cs[1].split(',').pop())}, ${cs[2]}` : null, emp: [clean(x[I.emp]), clean(x[I.occ] === 'Other' ? x[I.occ2] : x[I.occ])].filter(Boolean).join(' / ') || null, amt: a }); }
        } else {
          if (x[I.type] !== 'Expenditure') continue;
          if (!/Nonmoney/i.test(sub)) s.exp += a;
          if (/^Itemized/.test(sub) && !/Nonmoney/i.test(sub)) s.pay.push({ name: clean(x[I.name]), purpose: clean(x[I.cat] === 'Other' ? x[I.cat2] : x[I.cat]) || null, amt: a });
        }
      }
      console.log('  bulk', t, y, rows.length - 1);
    }
  }
  const sumUp = (list, withEmp) => group(list, r => r.name + '|' + (r.where || ''), (p, r) => { if (!p) return { name: r.name, where: r.where, emp: r.emp, a: r.amt, n: 1 }; p.a += r.amt; p.n++; if (!p.emp && r.emp) p.emp = r.emp; return p; }).sort((a, b) => b.a - a.a).map(p => withEmp ? [p.name, p.a / 100, p.n, p.where || null, p.emp || null] : p);
  const payUp = list => group(list, r => r.name, (p, r) => { if (!p) return { name: r.name, a: r.amt, n: 1, why: { [r.purpose]: 1 } }; p.a += r.amt; p.n++; p.why[r.purpose] = (p.why[r.purpose] || 0) + 1; return p; }).sort((a, b) => b.a - a.a).map(p => [p.name, p.a / 100, p.n, Object.entries(p.why).filter(w => w[0] !== 'null').sort((a, b) => b[1] - a[1]).map(w => w[0])[0] || null]);

  for (const x of ent.values()) {
    const name = clean([x.firstName, x.lastName, x.suffix].join(' ')) || clean(x.filerName);
    const r = rosterMatch(roster, x.office, x.officeDistrictName, x.firstName, x.lastName);
    const key = r ? r.id : name;
    const lt = latest.get(x.filerEntityID), s = tx.get(x.filerEntityID) || { con: 0, exp: 0, contrib: [], pay: [] };
    let cyc = x.electionYear || null;
    if (lt) {
      // the latest period's report(s): a primary and a general track reported side by side are added together
      const cv = lt.reps.map(rp => cover(pdfText(path.join(DIR, `pdf/${rp.filerReportGuid}.pdf`), ['-raw', '-l', '1']) || ''));
      const label = lt.reps.map(rp => rp.reportName).join(' + ');
      if (cv.some(c => !c['7'] || !c['8'] || !c['9'])) checks.push({ who: key, rec: 'e' + x.filerEntityID, what: `${label}: cover summary readable`, ours: 0, official: 1 });
      else {
        const c7 = cv.reduce((a, c) => a + c['7'].c, 0), c8 = cv.reduce((a, c) => a + c['8'].c, 0), b9 = cv.reduce((a, c) => a + c['9'].p, 0);
        checks.push({ who: key, rec: 'e' + x.filerEntityID, what: `filer list "Total Raised" = cumulative monetary contributions (line 7) on ${label}`, ours: Math.round(x.totalRaised * 100), official: c7 });
        checks.push({ who: key, rec: 'e' + x.filerEntityID, what: `filer list "Total Spent" = cumulative expenditures (line 8) on ${label}`, ours: Math.round(x.totalSpent * 100), official: c8 });
        checks.push({ who: key, rec: 'e' + x.filerEntityID, what: `filer list "Balance of Funds" = closing balance (line 9) on ${label}`, ours: Math.round(x.balanceofFunds * 100), official: b9 });
        checks.push({ who: key, rec: 'e' + x.filerEntityID, what: `monetary contributions in the bulk Contributions exports = cumulative line 7 on ${label}`, ours: s.con, official: c7 });
        checks.push({ who: key, rec: 'e' + x.filerEntityID, what: `expenditures in the bulk Expenditures exports = cumulative line 8 on ${label}`, ours: s.exp, official: c8 });
      }
      if (!cyc) cyc = cv.map(c => c.year).filter(Boolean).pop() || null;
    }
    const contributors = sumUp(s.contrib, true); contributorRows += contributors.length;
    filers.push({
      rec: 'e' + x.filerEntityID, name, office: x.office, district: x.officeDistrictName || null, party: x.politicalParty || null, committee: x.committeeName || null, id: r ? r.id : null,
      cycle: cyc ? `${cyc} election` : `registration ${x.filingYear}`, from: lt ? mdy(lt.first) : null, to: lt ? mdy(lt.end) : null,
      raised: x.totalRaised, spent: x.totalSpent, cash: x.balanceofFunds,
      top: top10(contributors), contributors, payees: payUp(s.pay),
      src: { url: `${SITE}/index.html#/publicCandidateProfile?guid=${x.guid}`, label: `Arkansas Secretary of State, filer ${x.filerEntityID}` },
    });
  }
  console.log('current-system records', filers.length);

  // ===== 2. legacy system =====
  const LG = JSON.parse(L.text(post('legacy-reports.json', 'PublicLegacyFiledReport/GetPublicLegacyFiledReport', { pageNumber: 1, pageSize: 100000, moduleName: 'CF' }))).data;
  if (LG.items.length !== LG.totalItems) throw new Error('legacy list truncated');
  const legItems = LG.items.filter(x => x.filerTypeCode === 'CAN' && OFF_LEG[x.officeType]);
  if (!process.env.AR_TEST) await postMany(legItems.map(x => ({ name: `legacy/${x.filerReportGuid}.pdf`, ep: 'PublicFiledReportAndDownload/LegacyDownloadDocument', body: { filerReportGuid: x.filerReportGuid, fileName: 'x' } })));
  const regs = new Map(); for (const x of legItems) { const k = x.legacyFilerRegistrationID; regs.set(k, [...(regs.get(k) || []), x]); }
  let legRecords = 0;
  for (const [rid, items] of process.env.AR_TEST ? [...regs].filter(([, it]) => it.every(x => fs.existsSync(path.join(DIR, `legacy/${x.filerReportGuid}.pdf`)))).slice(0, +process.env.AR_TEST) : regs) {
    // one version per report (name + period): the latest filed; an amendment filed the same day wins
    const v = new Map(); for (const x of items) { const k = [x.fileName, x.reportStartDate, x.reportEndDate].join('|'); const p = v.get(k); const fx = mdy(x.filedDate), fp = p && mdy(p.filedDate); if (!p || fx > fp || (fx === fp && x.reportVersion === 'Amended' && p.reportVersion !== 'Amended')) v.set(k, x); }
    const reps = [...v.values()].sort((a, b) => (mdy(a.reportEndDate) || '').localeCompare(mdy(b.reportEndDate) || '') || (mdy(a.filedDate) || '').localeCompare(mdy(b.filedDate) || ''));
    const x0 = items[0]; const office = OFF_LEG[x0.officeType];
    const nm = clean(x0.filerName); const [ln, fnm] = nm.split(',').map(clean);
    let district = null, year = null, prev = null, prevCo = null, p7 = 0, p8 = 0, lastCv = null;
    const contrib = [], pay = [];
    const who0 = nm;
    const rc = [];
    for (const x of reps) {
      const f = path.join(DIR, `legacy/${x.filerReportGuid}.pdf`);
      const t = fs.existsSync(f) ? pdfText(f, ['-raw']) : null;
      const label = `${x.fileName} ${mdy(x.reportStartDate)}..${mdy(x.reportEndDate)} (legacy report ${x.filerReportGuid})`;
      if (!t) { rc.push({ what: `${label}: report PDF readable`, ours: 0, official: 1 }); continue; }
      const cv = cover(t);
      if (!district) { const d = /District Number:\s*\n\s*(\d+)/.exec(t); if (d) district = String(+d[1]); }
      if (cv.year) year = cv.year;
      // the Carryover Fund Reporting Form (funds kept after an election): its own summary, lines 3–6, and its itemized
      // expenditures (line 7, totals on lines 8–10); its balance chain runs over the carryover reports only
      if (/^\s*CARRYOVER FUND REPORTING FORM/.test(t)) {
        const a = re => lineAmt(t, re);
        const b3 = a(/\n\s*3\. Balance of carryover funds at beginning/), i4 = a(/\n\s*4\. Interest/), e5 = a(/\n\s*5\. Total expenditures/), c6 = a(/\n\s*6\. Balance of carryover funds at close/);
        if ([b3, i4, e5, c6].some(v => v == null)) { rc.push({ what: `${label}: carryover fund summary lines 3–6 readable`, ours: 0, official: 1 }); prevCo = null; continue; }
        rc.push({ what: `${label}: carryover line 3 + 4 − 5 = line 6`, ours: b3 + i4 - e5, official: c6 });
        if (prevCo !== null) rc.push({ what: `${label}: carryover balance at beginning (line 3) = previous carryover report's closing balance`, ours: b3, official: prevCo });
        const l10 = a(/\n\s*10\. TOTAL EXPENDITURES/); if (l10 != null) rc.push({ what: `${label}: carryover line 5 = line 10`, ours: e5, official: l10 });
        const ex = expenditures(t, /7\. ITEMIZED EXPENDITURES/, /8\. TOTAL ITEMIZED EXPENDITURES/);
        const l8 = a(/\n\s*8\. TOTAL ITEMIZED EXPENDITURES/); if (l8 != null) rc.push({ what: `${label}: itemized carryover expenditures read from section 7 = line 8`, ours: ex.reduce((s, c) => s + c.amt, 0), official: l8 });
        pay.push(...ex); prevCo = c6; continue;
      }
      if (!cv['4'] || !cv['7'] || !cv['8'] || !cv['9']) { rc.push({ what: `${label}: cover summary lines 4–9 readable`, ours: 0, official: 1 }); prev = null; continue; }
      const v5 = cv['5'] ? cv['5'].p : 0, v6 = cv['6'] ? cv['6'].p : 0;
      rc.push({ what: `${label}: line 4 + 5 + 6 + 7 − 8 = line 9`, ours: cv['4'].p + v5 + v6 + cv['7'].p - cv['8'].p, official: cv['9'].p });
      if (prev !== null) rc.push({ what: `${label}: beginning balance (line 4) = previous report's closing balance`, ours: cv['4'].p, official: prev });
      prev = cv['9'].p; p7 += cv['7'].p; p8 += cv['8'].p; lastCv = { cv, label };
      const cs = contributions(t, /15\. ITEMIZED MONETARY CONTRIBUTIONS/, /16\. TOTAL ITEMIZED MONETARY/);
      const nmny = contributions(t, /13\. NONMONEY CONTRIBUTIONS/, /14\.\s*TOTAL NONMONEY/);
      const ex = expenditures(t);
      rc.push({ what: `${label}: itemized monetary contributions read from section 15 = line 16`, ours: cs.reduce((a, c) => a + (c.amt || 0), 0), official: lineAmt(t, /16\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS/) });
      if (nmny.length || /14\.\s*TOTAL NONMONEY CONTRIBUTIONS\s+\$/.test(t)) rc.push({ what: `${label}: itemized non-money contributions read from section 13 = line 14`, ours: nmny.reduce((a, c) => a + (c.amt || 0), 0), official: lineAmt(t, /14\.\s*TOTAL NONMONEY CONTRIBUTIONS/) });
      rc.push({ what: `${label}: itemized expenditures read from section 23 = line 24`, ours: ex.reduce((a, c) => a + c.amt, 0), official: lineAmt(t, /24\. TOTAL ITEMIZED EXPENDITURES/) });
      for (const c of [...cs, ...nmny]) if (c.amt !== null) contrib.push(c);
      pay.push(...ex);
    }
    if (lastCv && lastCv.cv['7'].c !== null) rc.push({ what: `sum of every report's period contributions (line 7) = cumulative line 7 on the last report, ${lastCv.label}`, ours: p7, official: lastCv.cv['7'].c });
    if (lastCv && lastCv.cv['8'].c !== null) rc.push({ what: `sum of every report's period expenditures (line 8) = cumulative line 8 on the last report, ${lastCv.label}`, ours: p8, official: lastCv.cv['8'].c });
    const r = rosterMatch(roster, office === 'Secretary of State' ? 'Secretary Of State' : office === 'Auditor of State' ? 'Auditor Of State' : office, district, fnm || '', ln || '');
    const key = r ? r.id : who0;
    for (const c of rc) checks.push({ who: key, rec: 'l' + rid, ...c });
    const contributors = sumUp(contrib, true); contributorRows += contributors.length;
    filers.push({
      rec: 'l' + rid, name: nm, office, district, party: null, committee: null, id: r ? r.id : null,
      cycle: year ? `${year} election` : `registration ${x0.registrationYear}`, from: reps.length ? mdy(reps[0].reportStartDate) : null, to: reps.length ? mdy(reps[reps.length - 1].reportEndDate) : null,
      raised: lastCv ? p7 / 100 : null, spent: lastCv ? p8 / 100 : null, cash: lastCv ? lastCv.cv['9'].p / 100 : null,
      top: top10(contributors), contributors, payees: payUp(pay),
      src: { url: `${SITE}/index.html#/publicLegacyFiledReport`, label: `Arkansas Secretary of State legacy filed reports, registration ${rid}` },
    });
    legRecords++;
  }
  console.log('legacy records', legRecords, 'contributor rows', contributorRows, 'linked', filers.filter(f => f.id).length);
  L.write(ST, {
    authority: 'Arkansas Secretary of State (Campaign Finance and Ethics Disclosures)', cycle: 'elections 2018 through 2026',
    sources: [
      { label: 'Arkansas SoS public filer search and filed reports', url: `${SITE}/index.html#/publicSearch` },
      { label: 'Arkansas SoS Download Data: Contributions and Expenditures, filing years 2022–2026', url: `${SITE}/index.html#/dataDownload` },
      { label: 'Arkansas SoS Legacy Filed Reports (campaign finance, 2017–2024)', url: `${SITE}/index.html#/publicLegacyFiledReport` },
    ],
    notes: ['One record per candidate registration; each registration covers one election.', 'Current-system totals are the agency filer list figures; legacy totals are the sums of the reports\' period lines 7 (monetary contributions) and 8 (expenditures), with cash = the last report\'s closing balance.'],
    filers, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
