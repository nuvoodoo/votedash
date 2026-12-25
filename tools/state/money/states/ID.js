'use strict';
// Idaho — Idaho Secretary of State, Sunshine campaign finance portal (sunshine.voteidaho.gov, public API, no login).
// Filers: every candidate registration the portal's candidate registry files under the "Idaho State" jurisdiction
// (legislature, statewide executive offices, Supreme Court, Court of Appeals, district judges), one record per
// registration = per candidate per filing cycle. The registry starts with the 2020 filing cycle (registrations carried into
// the current system); its transactions start in 2023.
// Totals: the registry's Total Raised / Total Spent / Balance of Funds for each registration. Each filed disclosure report
// (PDF, latest amended version) states its summary and detailed-summary lines and election-cycle-to-date totals.
// Itemized contributions / expenditures: the portal's public bulk export (TCON "Contributions and Loans", TEXP
// "Expenditures"), one file per transaction year.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, pdf, write } = require('../lib');

const ST = 'ID';
const API = 'https://api-sunshine.voteidaho.gov/api/';
const SITE = 'https://sunshine.voteidaho.gov';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ID.json');
const CFD = 'Campaign Finance Disclosure Report';

// POST to the portal's public API once, cached in RAW/ID/{name}
function post(name, route, body, json = true) {
  const f = path.join(RAW, ST, name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '900', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify(body), '-o', f + '.part', API + route], { windowsHide: true });
    fs.renameSync(f + '.part', f);
  }
  return json ? JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')) : f;
}
// The portal's export writes a few unquoted fields containing a bare double quote (e.g. an address `Couer D"Alene River Rd`).
// A quote therefore opens a quoted field only at the start of a field; elsewhere it is a literal character.
function csvLenient(s) {
  const rows = []; let row = [], f = '', q = false, start = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    // inside a quoted field, a quote closes it only before a delimiter (some descriptions hold bare, undoubled quotes)
    if (q) { if (ch === '"') { if (s[i + 1] === '"' && i + 2 < s.length && !/[,\r\n]/.test(s[i + 2])) { f += '"'; i++; } else if (i + 1 >= s.length || /[,\r\n]/.test(s[i + 1])) q = false; else f += ch; } else f += ch; continue; }
    // a field that starts with a quote but never closes before the next record is unquoted text (`"Liberal Tears" gift basket`)
    if (ch === '"' && start) {
      const re = /"(?=,|\r?\n|$)|\r?\n\d+,(?:"[^\r\n]*?"|[^,\r\n]*),(?:"[^\r\n]*?"|[^,\r\n]*),[^,\r\n]*,\d+,/g; re.lastIndex = i + 1; const m = re.exec(s);
      if (!m || m[0] === '"') { q = true; start = false; continue; }
    }
    if (ch === ',') { row.push(f); f = ''; start = true; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; start = true; continue; }
    f += ch; start = false;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const DATE = /^\d\d\/\d\d\/\d{4}$/, MONEY = /^\(?\$[\d,]+\.\d\d\)?$/;
// one bulk export file (Windows-1252 text) as objects keyed by header; malformed records repaired where the repair is
// unambiguous, the rest returned in `odd`
function exportRows(type, year) {
  const f = post(`${type}-${year}.csv`, 'ExportData/GetExportPublicDownloadData', { transactionTypeCode: type, type: 'CSV', filingYear: year }, false);
  const rows = csvLenient(new TextDecoder('windows-1252').decode(fs.readFileSync(f)).replace(/^﻿/, ''));
  const h = rows[0].map(s => s.trim()); const I = k => h.indexOf(k);
  // a few records carry a bare line break inside an unquoted field (e.g. an address "... Dr \nSte 200"): rejoin them
  for (let i = 1; i < rows.length - 1; i++) {
    while (rows[i].length < h.length && i + 1 < rows.length && rows[i].length + rows[i + 1].length - 1 <= h.length) {
      const nx = rows.splice(i + 1, 1)[0]; rows[i][rows[i].length - 1] += ' ' + nx[0]; rows[i].push(...nx.slice(1));
    }
  }
  // and a few carry bare commas inside one free-text field (an address city, a purpose, a description with undoubled quotes):
  // re-join the surplus fields into the one free-text column for which every typed column then holds its type
  const free = ['Contributor Address City', 'Payee Address City', 'Contributor Address Line 1', 'Payee Address Line 1', 'Purpose', 'Transaction Description'].map(I).filter(i => i >= 0);
  const valid = r => DATE.test(r[I('Transaction Date')]) && MONEY.test(r[I('Transaction Amount')]) && /^[NY]$/.test(r[I('Amended')]) && (!r[I('Report Filed Date')] || DATE.test(r[I('Report Filed Date')]));
  for (let i = 1; i < rows.length; i++) {
    let r = rows[i]; if (r.length === h.length) continue;
    // the export turns a mis-encoded apostrophe's first byte into a delimiter (`D,\u00c4\u00f4Agostino`): rejoin the two halves
    for (let k = r.length - 1; k > 0 && r.length > h.length; k--) if (r[k].startsWith('\u00c4\u00f4')) r.splice(k - 1, 2, r[k - 1] + '\u2019' + r[k].slice(2));
    // an address opened with a quote that only closes after the ZIP holds line 1, line 2, city, state and ZIP: split it
    for (let k = 0; k < r.length && r.length < h.length; k++) { const m = /^(.*,.*),([A-Z]{2}),="(\d[\d-]*)$/.exec(r[k]); if (m) r.splice(k, 1, ...m[1].split(','), m[2], `="${m[3]}"`); }
    rows[i] = r; if (r.length <= h.length) continue; const x = r.length - h.length;
    const fits = free.map(k => [...r.slice(0, k), r.slice(k, k + x + 1).join(','), ...r.slice(k + x + 1)]).filter(valid);
    if (fits.length === 1) rows[i] = fits[0];
  }
  const out = [], odd = [];
  for (const r of rows.slice(1)) {
    if (r.length === 1 && r[0] === '') continue;
    if (r.length !== h.length || !valid(r)) { odd.push(r); continue; }
    out.push(Object.fromEntries(h.map((k, i) => [k, r[i].replace(/ /g, ' ')])));
  }
  return { out, odd };
}
// each filed report's PDF (portal download, latest amended version), cached in RAW/ID/rep/; its summary (page "SECTION 4")
// and detailed summary pages, in cents: line[n] = detailed-summary line n this period; beg/end cash; cycle-to-date totals
function version(r) {
  // an amended report listed without a document: its filed versions are listed separately; use the latest one with a PDF
  if (!r.filePath && r.hasChild) {
    const v = post(`versions-${r.filerReportGuid}.json`, 'PublicFilerDetails/GetPublicFilerProfileChildFilingDetails', { filerReportGuid: r.filerReportGuid }).data.items
      .filter(x => x.filePath).sort((a, b) => b.filerReportVersionID - a.filerReportVersionID)[0];
    if (v) return v;
  }
  return r.filePath ? r : null;
}
function reportText(r) {
  const f = path.join(RAW, ST, 'rep', r.filerReportGuid + '.pdf'), t = f.replace(/\.pdf$/, '.txt');
  if (fs.existsSync(t)) return fs.readFileSync(t, 'utf8');
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '300', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify({ filerReportGuid: r.filerReportGuid, fileName: 'report' }), '-o', f + '.part', API + 'PublicFiledReportAndDownload/DownloadDocument'], { windowsHide: true });
    fs.renameSync(f + '.part', f);
  }
  const s = pdf(f, 1, 4); fs.writeFileSync(t, s); return s;
}
// the same pages in content-stream order (pdftotext -raw): the summary page's amounts follow their own LINE label there,
// while the physical layout interleaves the two columns differently from report to report
function reportRaw(r) {
  const f = path.join(RAW, ST, 'rep', r.filerReportGuid + '.pdf'), t = f.replace(/\.pdf$/, '.raw.txt');
  if (fs.existsSync(t)) return fs.readFileSync(t, 'utf8');
  reportText(r);
  const s = execFileSync('pdftotext', ['-raw', '-f', '1', '-l', '4', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
  fs.writeFileSync(t, s); return s;
}
const AMT = /\(?-?\$[\d,]+\.\d\d\)?/g;
function summary(v) {
  const pages = reportText(v).split('\f');
  const cyc = /Election Cycle:\s+(.+?)\s*$/m.exec(pages[0] || '');
  const p3 = pages.find(p => /DETAILED SUMMARY/.test(p));
  const p2 = reportRaw(v).split('\f').find(p => /SECTION 4: Summary Page/.test(p));
  if (!p2 || !p3) return { cycle: cyc && cyc[1], bad: 'no summary pages in the first 4 pages' };
  const line = {};
  for (const l of p3.split('\n')) { const m = /^\s*(\d+)\.\s/.exec(l); const a = l.match(AMT); if (m && a) line[+m[1]] = cents(a[a.length - 1]); }
  if ([1, 7, 14, 17, 19].some(n => line[n] == null)) return { cycle: cyc && cyc[1], bad: 'detailed summary lines unreadable' };
  // summary page: LINE 1 beginning cash; LINE 2..5 this period + election cycle to date; LINE 6 ending cash; LINE 7 debt
  const at = k => p2.search(new RegExp(`LINE ${k}:`));
  const L = {};
  for (let k = 1; k <= 7; k++) { const a = at(k), b = k < 7 ? at(k + 1) : p2.indexOf('Note:'); if (a < 0 || b < a) return { cycle: cyc && cyc[1], bad: 'summary page unreadable' }; L[k] = (p2.slice(a, b).match(AMT) || []).map(cents); }
  const n = [1, 2, 2, 2, 2, 1, 1];
  if (n.some((x, i) => L[i + 1].length !== x) || L[2][0] !== line[7] || L[3][0] !== line[19] || L[4][0] !== line[17] || L[5][0] !== line[14]) return { cycle: cyc && cyc[1], bad: 'summary page does not match the detailed summary' };
  return { cycle: cyc && cyc[1], line, beg: L[1][0], end: L[6][0], cycleContrib: L[2][1], cycleExp: L[5][1] };
}
const cents = v => { const s = String(v).trim(); const n = Math.abs(Number(s.replace(/[$,()\-]/g, ''))); return Math.round((/^\(|^-/.test(s) ? -n : n) * 100); };
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const day = s => (s || '').slice(0, 10);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = n => norm(n).split(' ').filter(x => x && !SUFFIX.test(x));
const ws = s => String(s || '').replace(/\s+/g, ' ').trim();
// first names that are the same person's name in the registry and the roster: equal, one a prefix of the other
// (Ben/Benjamin, Doug/Douglas), the registry's middle name or quoted nickname, or a short form listed here
const SHORT = { TED: ['EDWARD'], JIM: ['JAMES'], BILL: ['WILLIAM'], BOB: ['ROBERT'], DICK: ['RICHARD'], CHUCK: ['CHARLES'], PEGGY: ['MARGARET'] };
function firstOk(rosterName, c) {
  const r = words(rosterName)[0], names = [...words(c.firstName), ...words(c.middleName)];
  return names.some(n => n === r || (n.length >= 3 && r.length >= 3 && (n.startsWith(r) || r.startsWith(n))) || (SHORT[r] || []).includes(n) || (SHORT[n] || []).includes(r));
}
const OFFICE = { upper: 'State Senator', lower: 'State Representative' };

// ---- 2016 and 2018 election cycles: the Secretary of State's campaign finance archive (archive.sos.idaho.gov/ELECT/Finance),
// one workbook of every candidate's itemized contributions and one of expenditures per election year, as filed. The archive
// states no totals, so these cycles carry no checks. The 2020-2022 cycles' itemized records are only in the state's legacy
// search site, which refuses scripted access (listed in scratchpad/money/blocked/ID.json).
const ARCH = 'https://archive.sos.idaho.gov/ELECT/Finance/';
const LEG = [
  { y: '2016', cont: '2016/2016_cand_cont.xlsx', exp: '2016/2016_cand_expend.xlsx' },
  // 2018: the index's candidate workbooks; the 2018 page's own 2018_cand_cont / 2018_cand_expend (statewide candidates'
  // 2017-2018 records) are read too and only their records the index workbooks do not already hold are added
  { y: '2018', cont: '2018/candidate_contributions.xlsx', exp: '2018/candidate_expenditures.xlsx', cont2: '2018/2018_cand_cont.xlsx', exp2: '2018/2018_cand_expend.xlsx' },
];
function legacyRows(rel) {
  const f = path.join(RAW, ST, 'legacy', rel.replace('/', '_'));
  if (!fs.existsSync(f) || !fs.statSync(f).size) { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-o', f, ARCH + rel], { windowsHide: true }); }
  const X = require(path.join(__dirname, '../../../node_modules/xlsx'));
  const wb = X.readFile(f);
  // header names as printed, trimmed (" Amount ")
  return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { raw: true, defval: '' }).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim(), typeof v === 'string' ? ws(v) : v])));
}
// Excel serial day numbers, or "mm/dd/yyyy" text in some workbooks
const xd = n => { if (typeof n === 'number') { const d = new Date(Math.round((n - 25569) * 864e5)); return isNaN(d) ? null : d.toISOString().slice(0, 10); } return mdy(n); };
const amt = v => Math.round(Number(String(v).replace(/[$,\s]/g, '')) * 100);
// one record of either layout: candidate, office, date, amount, counterparty name, city/state, type, purpose
function legRec(r, kind) {
  const g = (...k) => { for (const x of k) if (r[x] !== undefined && r[x] !== '') return r[x]; return ''; };
  const cand = { last: g('CandLast', 'LastName'), first: g('CandFirst', 'FirstName'), middle: g('CandMiddle', 'MiddleName'), suffix: g('CandSuffix'), party: g('Party', 'PartyName'), office: g('Office', 'OfficeName'), district: g('District') };
  const company = kind === 'c' ? g('Contributor Committee/Company', 'Contributor Committee/Company Name') : g('Recipient Committee/Company', 'Recipient Committee/Company Name');
  let who;
  if (kind === 'c') who = company || (r.ContrCP === 'Company' ? g('ContributorName') : ws([g('ContributorFirstName'), g('ContributorMiddleName'), g('ContributorName', 'ContributorLastName'), g('ContributorSuffix')].filter(Boolean).join(' ')));
  else who = company || (r.ExpenCP === 'Company' ? g('RecipientName') : ws([g('RecipientFirst', 'RecipientFirstName'), g('RecipientMiddle', 'RecipientMiddleName'), g('RecipientName', 'RecipientLastName'), g('RecipientSuffix')].filter(Boolean).join(' ')));
  return {
    cand, who: ws(who), date: kind === 'c' ? g('ContrDate', 'ContributorDate') : g('ExpenDate', 'RecipientDate'),
    cents: amt(kind === 'c' ? g('ContrAmount', 'ContributorAmount') : g('ExpenAmount', 'Amount')),
    place: ws([g('ContributorCity', 'City', 'RecipientCity'), g('ContributorState', 'State', 'RecipientState')].filter(Boolean).join(', ')),
    type: kind === 'c' ? g('ContrType', 'Contribution Type') : g('ExpenType', 'Expenditure Type'),
    purpose: [g('PurposeCodeOneDescription', 'Purpose Code 1 Description'), g('PurposeCodeTwoDescription', 'Purpose Code 2 Description'), g('Purpose Code 3 Description', 'PurposeCodeThreeDescription')].filter(Boolean).join(' / '),
  };
}
// records of the second file that the first does not already hold (as a multiset of candidate|date|amount|counterparty)
function addMissing(a, b) {
  const k = x => [x.cand.last.toUpperCase(), xd(x.date), x.cents, x.who.toUpperCase()].join('|'), n = new Map();
  for (const x of a) n.set(k(x), (n.get(k(x)) || 0) + 1);
  const extra = []; for (const x of b) { const c = n.get(k(x)) || 0; if (c) n.set(k(x), c - 1); else extra.push(x); }
  return extra;
}
function legacy(roster, filers, notes) {
  const years = [];
  for (const L of LEG) {
    let C = legacyRows(L.cont).map(r => legRec(r, 'c')), E = legacyRows(L.exp).map(r => legRec(r, 'e'));
    if (L.cont2) { const x = addMissing(C, legacyRows(L.cont2).map(r => legRec(r, 'c'))); notes.push(`${L.y}: ${x.length} records of ${L.cont2} not in ${L.cont} added`); C = C.concat(x); }
    if (L.exp2) { const x = addMissing(E, legacyRows(L.exp2).map(r => legRec(r, 'e'))); notes.push(`${L.y}: ${x.length} records of ${L.exp2} not in ${L.exp} added`); E = E.concat(x); }
    // rows with no candidate are pieces of a wrapped record in the workbook (a purpose description on its own row)
    const frag = [...C, ...E].filter(x => !x.cand.last);
    if (frag.length) notes.push(`${L.y}: ${frag.length} workbook rows carry no candidate name or amount (continuation pieces of the row above): ${frag.slice(0, 5).map(x => JSON.stringify(x.cand) + ' ' + x.who).join(' | ')}`);
    const by = new Map();
    const keyOf = c => [c.last, c.first, c.middle, c.suffix, c.office, c.district, c.party].map(s => String(s).toUpperCase()).join('|');
    for (const [kind, list] of [['c', C], ['e', E]]) for (const x of list) {
      if (!x.cand.last) continue;
      const k = keyOf(x.cand); if (!by.has(k)) by.set(k, { cand: x.cand, c: [], e: [] }); by.get(k)[kind].push(x);
    }
    for (const { cand, c, e } of by.values()) {
      const name = ws([cand.first, cand.middle, cand.last, cand.suffix].filter(Boolean).join(' '));
      const pm = /^State Representative, Position ([AB])$/.exec(cand.office);
      const office = pm ? 'State Representative' : cand.office;
      const district = pm ? `Legislative District ${cand.district} ${pm[1]}` : office === 'State Senator' && cand.district !== '' ? `Legislative District ${cand.district}` : (cand.district !== '' ? String(cand.district) : null);
      // officeholder link: the roster member holding this same seat whose last and first name match
      const ro = roster.find(o => {
        const off = OFFICE[o.office] || o.office; if (off !== office) return false;
        const m = /^(\d+)([AB])?$/.exec(String(o.district || ''));
        if (m && district !== `Legislative District ${m[1]}${m[2] ? ' ' + m[2] : ''}`) return false;
        return words(o.name).slice(-1)[0] === words(cand.last).slice(-1)[0] && firstOk(o.name, { firstName: cand.first, middleName: cand.middle });
      });
      const sumBy = (list, kind) => {
        const m = new Map();
        for (const x of list) {
          const n = x.who || '(name not filed)', k = n.toUpperCase();
          const v = m.get(k) || m.set(k, kind === 'c' ? [n, 0, 0, x.place || null, null] : [n, 0, 0, {}]).get(k);
          v[1] += x.cents; v[2]++;
          if (kind === 'e' && x.purpose) v[3][x.purpose] = (v[3][x.purpose] || 0) + 1;
        }
        return [...m.values()].sort((a, b) => b[1] - a[1]).map(v => kind === 'c' ? [v[0], v[1] / 100, v[2], v[3], v[4]] : [v[0], v[1] / 100, v[2], Object.keys(v[3]).sort((a, b) => v[3][b] - v[3][a]).join('; ') || null]);
      };
      const contributors = sumBy(c, 'c'), payees = sumBy(e, 'e');
      const dates = [...c, ...e].map(x => xd(x.date)).filter(Boolean).sort();
      const kinds = {}; for (const x of c) { const t = x.type || 'Contribution'; kinds[t] = (kinds[t] || 0) + x.cents; }
      filers.push({
        name, office, district, party: cand.party || null, committee: null, id: ro ? ro.id : null, cycle: L.y,
        from: dates[0] || null, to: dates[dates.length - 1] || null,
        raised: c.reduce((a, x) => a + x.cents, 0) / 100, spent: e.reduce((a, x) => a + x.cents, 0) / 100, cash: null,
        top: contributors.slice(0, 10).map(v => [v[0], v[1]]), contributors, payees,
        kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v / 100])),
        src: { url: `${ARCH}${L.cont}`, label: `Idaho Secretary of State campaign finance archive, ${L.y} candidate contributions and expenditures` },
      });
    }
    years.push(L.y);
  }
  return years;
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const notes = [], checks = [], filers = [];
  // candidate registry (all registrations, every filing cycle the portal holds)
  const cands = [];
  for (let p = 1; ; p++) {
    const r = post(`candidates-p${p}.json`, 'PublicFilerDetails/GetCandidateDetails', { pageNumber: p, pageSize: 2000 });
    cands.push(...r.data.items); if (cands.length >= r.data.totalItems || !r.data.items.length) break;
  }
  if (cands.some(c => c.isLegacyRecord)) throw new Error('registry now lists legacy records — extend the importer');
  const regs = cands.filter(c => c.jurisdiction === 'Idaho State');
  const byEnt = new Map(); for (const c of cands) { const k = String(c.filerEntityID); if (!byEnt.has(k)) byEnt.set(k, []); byEnt.get(k).push(c); }
  const want = new Set(regs.map(c => String(c.filerEntityID)));
  // every report each registration of these filing entities filed (other offices included, to place each transaction)
  const reps = new Map();
  for (const k of want) for (const c of byEnt.get(k)) {
    const d = post(`reports-${c.guid}.json`, 'PublicFilerDetails/GetPublicFilerProfileFiling', { filerRegistrationGuid: c.guid, pageNumber: 1, pageSize: 500, sortBy: '', sortType: '' }).data;
    if (d.totalItems > d.items.length) throw new Error(`reports of ${c.guid}: ${d.totalItems} listed, ${d.items.length} returned`);
    reps.set(c.guid, d.items);
  }
  // bulk exports, every transaction year the portal offers up to the current one
  const years = post('filing-years.json', 'PublicLookup/GetPublicFilingYear', {}).data.map(x => x.value).filter(y => +y <= new Date().getFullYear()).sort();
  const tx = { TCON: new Map(), TEXP: new Map() };
  for (const type of ['TCON', 'TEXP']) for (const y of years) {
    const { out, odd } = exportRows(type, y);
    const mine = odd.filter(r => want.has(r[0]));
    if (mine.length) notes.push(`${type} ${y}: ${mine.length} export records of state candidates could not be parsed: ${mine.map(r => r.join(',').slice(0, 160)).join(' | ')}`);
    for (const t of out) if (want.has(t['Filing Entity ID'])) tx[type].set(t['Transaction Id'], t);
  }
  // place each transaction in the registration whose filed report holds it: by report name (or, for a contribution
  // reported only in a timed report so far, the timed report's filing date), then by election year when names repeat
  const placed = new Map(regs.map(c => [c.guid, { TCON: [], TEXP: [] }])), unplaced = [];
  for (const type of ['TCON', 'TEXP']) for (const t of tx[type].values()) {
    const all = byEnt.get(t['Filing Entity ID']);
    let hits = t['Report Name']
      ? all.filter(c => (reps.get(c.guid) || []).some(r => r.reportName === t['Report Name']))
      : all.filter(c => (reps.get(c.guid) || []).some(r => r.reportName === t['Timed Report Name'] && day(r.filedDate) === mdy(t['Timed Report Date'])));
    if (hits.length > 1 && t['Election Year']) hits = hits.filter(c => c.electionYear === t['Election Year']);
    if (hits.length === 1) { if (placed.has(hits[0].guid)) placed.get(hits[0].guid)[type].push(t); }
    else unplaced.push({ type, t, n: hits.length });
  }
  // registry: Idaho State jurisdiction, but transactions that no listed report of the filer holds
  const orphan = {}; for (const { type, t, n } of unplaced) { const k = `${t['Filing Entity ID']}|${n ? 'ambiguous' : 'unlisted'}`; (orphan[k] = orphan[k] || { type: new Set(), n: 0, amt: 0, ent: t['Filing Entity Name'], rep: new Set() }); orphan[k].n++; orphan[k].amt += cents(t['Transaction Amount']); orphan[k].type.add(type); orphan[k].rep.add(t['Report Name'] || `${t['Timed Report Name']} filed ${t['Timed Report Date']}`); }
  for (const [k, o] of Object.entries(orphan)) notes.push(`${ws(o.ent)} (filing entity ${k.split('|')[0]}): ${o.n} ${[...o.type].join('/')} export transactions ($${(o.amt / 100).toFixed(2)}) are ${k.endsWith('ambiguous') ? 'in a report name two of its registrations share' : 'not in any report the portal lists for the filer'} (${[...o.rep].join('; ')}) — not counted`);

  // officeholders: the roster member's own registration for their seat (office + district + last name, one registration,
  // compatible first name); every other state-office registration of the same filing entity is theirs too
  const link = new Map();
  for (const o of roster) {
    const off = OFFICE[o.office] || o.office, m = /^(\d+)([AB])?$/.exec(String(o.district || ''));
    const last = words(o.name).slice(-1)[0];
    const seat = c => c.office === off && words(`${c.firstName} ${c.lastName}`).slice(-1)[0] === last && (!m || (c.cityDistrict === `Legislative District ${m[1]}` && (c.seatZone || null) === (m[2] || null)));
    let hit = null;
    for (const y of ['2026', '2024']) { const h = regs.filter(c => c.electionYear === y && seat(c)); if (h.length === 1) { hit = h[0]; break; } if (h.length > 1) { notes.push(`${o.name}: ${h.length} ${y} registrations for the seat — not linked`); break; } }
    if (!hit) { notes.push(`${o.name} (${o.office} ${o.district || ''}): no registration for the seat in the 2026 or 2024 filing cycle`); continue; }
    if (!firstOk(o.name, hit)) { notes.push(`${o.name}: seat registration is "${ws(hit.firstName)} ${ws(hit.lastName)}" — not linked`); continue; }
    for (const c of regs) if (String(c.filerEntityID) === String(hit.filerEntityID)) {
      if (link.has(c.guid) && link.get(c.guid) !== o.id) throw new Error(`registration ${c.guid} matches two officeholders`);
      link.set(c.guid, o.id);
    }
  }

  // filing cycle names as the filed reports state them ("Election Cycle: 2026 Candidate Filing Cycle")
  const cycleName = {};
  const work = [];
  for (const c of regs) {
    const list = reps.get(c.guid);
    const cfd = list.filter(r => r.reportType === CFD).sort((a, b) => a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.endDate < b.endDate ? -1 : 1);
    const parsed = cfd.map(r => { const v = version(r); return { r, v, s: v ? summary(v) : null }; });
    for (const p of parsed) if (p.s && p.s.cycle) { const m = /^(\d{4}) /.exec(p.s.cycle); if (m) { if (cycleName[m[1]] && cycleName[m[1]] !== p.s.cycle) notes.push(`reports name the ${m[1]} cycle both ${cycleName[m[1]]} and ${p.s.cycle}`); cycleName[m[1]] = p.s.cycle; } }
    work.push({ c, list, cfd, parsed });
  }
  // a report's "Election Cycle" is the filing cycle of the year it covers; a registration's cycle is its filing year's
  const cycleOf = c => cycleName[c.filingYear] || null;
  for (const c of regs) if (!cycleOf(c)) notes.push(`${c.firstName} ${c.lastName} (${c.office}): no filed report names the ${c.filingYear} filing cycle — cycle left blank`);

  const fmtC = v => v / 100;
  for (const { c, list, cfd, parsed } of work) {
    const id = link.get(c.guid) || null;
    const name = ws([c.firstName, c.middleName, c.lastName, c.suffix].filter(Boolean).join(' '));
    const cycle = cycleOf(c);
    const who = `${id || name} | ${cycle || 'filing cycle ' + c.filingYear} | registration ${c.guid}`;
    const mine = [];
    const chk = (what, ours, official) => { const x = { who, what, ours, official }; checks.push(x); mine.push(x); };
    const tag = r => `${r.reportName} (${day(r.startDate)}..${day(r.endDate)})`;
    const { TCON, TEXP } = placed.get(c.guid);
    let prev = null;
    for (const { r, v, s } of parsed) {
      if (!v) { notes.push(`${name} (${cycle || c.filingYear}): the portal publishes no document for "${tag(r)}"`); prev = null; continue; }
      if (s.bad) { notes.push(`${name} (${cycle || c.filingYear}): "${tag(r)}" ${s.bad} (${SITE}/ report ${v.filerReportGuid})`); prev = null; continue; }
      const item = TCON.filter(t => t['Report Name'] === r.reportName && t['Transaction Type'] === 'Contribution' && t['Transaction Sub Type'] === 'Itemized').reduce((a, t) => a + cents(t['Transaction Amount']), 0);
      chk(`${tag(r)}: itemized contributions in the bulk export = report line 1 (Schedule A total)`, item, s.line[1]);
      chk(`${tag(r)}: beginning cash + contributions + loans - IE/EC - expenditures = stated ending cash`, s.beg + s.line[7] + s.line[19] - s.line[17] - s.line[14], s.end);
      if (prev) chk(`${tag(r)}: beginning cash = prior report's ending cash`, s.beg, prev.end);
      prev = s;
    }
    // the portal's registry totals = the latest disclosure report's election-cycle-to-date figures plus the contributions
    // filed since in timed contribution reports (the portal's own financial summary adds them the same way)
    const lastP = parsed[parsed.length - 1];
    if (lastP && lastP.s && !lastP.s.bad) {
      const end = day(lastP.r.endDate);
      const timed = TCON.filter(t => !t['Report Name'] && t['Transaction Type'] === 'Contribution' && mdy(t['Transaction Date']) > end);
      const tsum = timed.reduce((a, t) => a + cents(t['Transaction Amount']), 0);
      const plus = timed.length ? ` + ${timed.length} contributions filed since in timed reports` : '';
      chk(`latest report's cycle-to-date contributions${plus} = portal's Total Raised`, lastP.s.cycleContrib + tsum, Math.round(c.totalRaised * 100));
      chk(`latest report's cycle-to-date expenditures = portal's Total Spent`, lastP.s.cycleExp, Math.round(c.totalSpent * 100));
      chk(`latest report's ending cash${plus} = portal's Balance of Funds`, lastP.s.end + tsum, Math.round(c.balanceOfFunds * 100));
    }
    // contributors: every itemized and in-kind contribution, summed per contributor as filed; returned contributions net out
    const by = new Map();
    for (const t of TCON) {
      const ty = t['Transaction Type'], sub = t['Transaction Sub Type'];
      const give = ty === 'Contribution' && (sub === 'Itemized' || sub === 'In-Kind'), back = ty === 'Return Contribution';
      if (!give && !back) continue;
      const n = ws(t['Contributor Company Name']) || ws([t['Contributor First Name'], t['Contributor Last Name']].map(ws).filter(Boolean).join(' '));
      if (!n) continue;
      const k = n.toUpperCase();
      const e = by.get(k) || by.set(k, [n, 0, 0, ws([ws(t['Contributor Address City']), ws(t['Contributor Address State'])].filter(Boolean).join(', ')), null]).get(k);
      e[1] += give ? cents(t['Transaction Amount']) : -Math.abs(cents(t['Transaction Amount'])); if (give) e[2]++;
    }
    const contributors = [...by.values()].filter(e => e[2]).sort((a, b) => b[1] - a[1]).map(e => [e[0], fmtC(e[1]), e[2], e[3] || null, e[4]]);
    // payees: every expenditure, independent expenditure, loan and debt payment, summed per payee as filed
    const pb = new Map();
    for (const t of TEXP) {
      const ty = t['Transaction Type']; if (ty === 'Debt') continue;
      const n = ws(t['Payee Company Name']) || ws([t['Payee First Name'], t['Payee Last Name']].map(ws).filter(Boolean).join(' '));
      if (!n) continue;
      const k = n.toUpperCase(), back = ty === 'Return Expenditure';
      const e = pb.get(k) || pb.set(k, [n, 0, 0, {}]).get(k);
      e[1] += back ? -Math.abs(cents(t['Transaction Amount'])) : cents(t['Transaction Amount']);
      if (!back) { e[2]++; const p = ws(t['Purpose']); if (p) e[3][p] = (e[3][p] || 0) + 1; }
    }
    const payees = [...pb.values()].filter(e => e[2]).sort((a, b) => b[1] - a[1]).map(e => [e[0], fmtC(e[1]), e[2], Object.entries(e[3]).sort((a, b) => b[1] - a[1]).map(x => x[0]).join('; ') || null]);
    const kinds = {};
    const KIND = { Person: 'individual', Company: 'other', 'Political Committee': 'committee', 'Central Committee': 'party', Candidate: 'self', Self: 'self' };
    for (const t of TCON) if (t['Transaction Type'] === 'Contribution' && (t['Transaction Sub Type'] === 'Itemized' || t['Transaction Sub Type'] === 'In-Kind')) { const k = KIND[t['Contributor Type']] || 'other'; kinds[k] = (kinds[k] || 0) + cents(t['Transaction Amount']); }
    const all = list.slice().sort((a, b) => a.startDate < b.startDate ? -1 : 1);
    const span = cfd.length ? cfd : all;
    const f = {
      name, office: c.office, district: c.cityDistrict === 'Statewide' ? null : ws(`${c.cityDistrict || ''} ${c.seatZone || ''}`) || null, party: c.politicalParty || null,
      committee: ws(c.committeeName || c.filerName) || null, id, cycle,
      from: span.length ? day(span[0].startDate) : null, to: span.length ? day(span.reduce((a, r) => r.endDate > a ? r.endDate : a, '')) : null,
      raised: c.totalRaised, spent: c.totalSpent, cash: c.balanceOfFunds,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, fmtC(v)])),
      src: { url: `${SITE}/public/cf/candidateprofile?guid=${c.guid}&tabName=Candidate`, label: `Idaho Sunshine portal — ${ws(c.committeeName || c.filerName)}${cycle ? ', ' + cycle : ''}` },
    };
    const bad = mine.filter(x => x.ours !== x.official);
    if (bad.length) f.issues = bad.map(x => ({ what: x.what, ours: x.ours, official: x.official }));
    if (!list.length) notes.push(`${name} (${c.office}, ${cycle || 'filing cycle ' + c.filingYear}): registered, no reports filed`);
    filers.push(f);
  }
  const legacyYears = legacy(roster, filers, notes);
  for (const n of notes) console.log('  note:', n);
  const cyc = [...new Set(regs.map(cycleOf).filter(Boolean))].sort();
  write(ST, {
    authority: 'Idaho Secretary of State (Sunshine campaign finance portal)',
    cycle: cyc.length ? `${legacyYears[0]} – ${cyc[cyc.length - 1]}` : null,
    sources: [
      ...legacyYears.map(y => ({ label: `Idaho Secretary of State, ${y} candidate contributions and expenditures (campaign finance archive)`, url: `${ARCH}${y}/index.html` })),
      { label: 'Idaho Sunshine portal — candidate registry and filed campaign finance disclosure reports (PDF)', url: `${SITE}/` },
      { label: 'Idaho Sunshine portal — public data download (Contributions and Loans; Expenditures), ' + years[0] + '–' + years[years.length - 1], url: `${SITE}/` },
    ],
    filers, checks, notes,
  });
}
main();
