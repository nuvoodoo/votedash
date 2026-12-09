'use strict';
// Arkansas: Secretary of State, Campaign Finance and Ethics Disclosures (ethics-disclosures.sos.arkansas.gov).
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
const SITE = 'https://ethics-disclosures.sos.arkansas.gov';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/AR.json';
const DIR = path.join(L.RAW, ST);
const OFF_NEW = new Set(['State Senate', 'State Representative', 'Governor', 'Lieutenant Governor', 'Secretary Of State', 'State Treasurer', 'Auditor Of State', 'Attorney General', 'State Land Commissioner', 'Supreme Court', 'Court of Appeals', 'Circuit Judge', 'State District Court', 'Prosecuting Attorney']); // prosecuting attorneys are judicial-district officers filed with the Secretary of State
const TYPE = { CAN: 'Candidate', PAC: 'Political Action Committee', CPAC: 'County Political Party Committee', PP: 'Political Party', IEF: 'Independent Expenditure Filer', ECOMM: 'Exploratory Committee' };
// the legacy list prints "Governor" as "vernor"
const OFF_LEG = { 'State Representative': 'State Representative', 'State Senate': 'State Senate', 'vernor': 'Governor', 'Lieutenant vernor': 'Lieutenant Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Treasurer': 'State Treasurer', 'Auditor of State': 'Auditor of State', 'State Land Commissioner': 'State Land Commissioner', 'Supreme Court': 'Supreme Court', 'Court of Appeals': 'Court of Appeals', 'Circuit Judge': 'Circuit Judge', 'State District Court': 'State District Court', 'Prosecuting Attorney': 'Prosecuting Attorney', 'Local District Court': 'Local District Court' };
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
    if (!a) for (let k = i + 1; k < Math.min(i + 4, lines.length) && !a; k++) if (!/^\s*\d+\.\s/.test(lines[k])) a = lines[k].match(MONEY);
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
    const tr = /^(.*?)\s*((?:\(?-?\$-?[\d,]+\.\d\d\)?\s*){1,2})$/.exec(l); // employer text followed by the amounts on the same line
    if (tr && tr[1]) { cur.text.push(tr[1]); cur.money.push(...tr[2].match(MONEY)); continue; }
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

// ---------- bulk export reader ----------
// fields of one record: a quoted field closes at a quote followed by a comma or the end; any other quote is literal
function fields(line) {
  const f = []; let i = 0; const n = line.length;
  for (; ;) {
    let buf = '';
    if (line[i] === '"') {
      i++;
      for (; i < n;) {
        const ch = line[i];
        if (ch === '"') { const nx = line[i + 1]; if (nx === undefined || nx === ',') { i++; break; } if (nx === '"') { if (line[i + 2] === ',' || line[i + 2] === undefined) { buf += '"'; i += 2; break; } buf += '"'; i += 2; continue; } buf += '"'; i++; continue; }
        buf += ch; i++;
      }
      while (i < n && line[i] !== ',') { buf += line[i]; i++; }
    } else while (i < n && line[i] !== ',') { buf += line[i]; i++; }
    f.push(buf); if (i >= n) break; i++; if (i >= n) { f.push(''); break; }
  }
  return f;
}
// the exports break some records over several physical lines; every record starts with its filing entity id
function readExport(file) {
  const s = fs.readFileSync(file, 'utf8').split(/\r?\n/); const h = fields(s[0]); const recs = [];
  for (let i = 1; i < s.length; i++) { const l = s[i]; if (!l) continue; if (/^\d+,/.test(l) || !recs.length) recs.push(l); else recs[recs.length - 1] += ' ' + l; }
  return { h, recs };
}
// a record with an unquoted comma inside an address has extra fields: the extras are folded back into the address column
function fieldsRe(line) { // a quote that closes before the field's end ("Paid for by" Stamp) is part of the text
  const out = [], re = /("(?:[^"]|"")*"(?=,|$)|[^,]*)(,|$)/y; let i = 0, m;
  while (i <= line.length) { re.lastIndex = i; m = re.exec(line); if (!m) break; let f = m[1]; if (f.length > 1 && f[0] === '"' && f[f.length - 1] === '"') f = f.slice(1, -1).replace(/""/g, '"'); out.push(f); i = m.index + m[0].length; if (m[2] === '') break; }
  return out;
}
function exportRow(line, h, I) {
  let x = fields(line); if (x.length === h.length) return x;
  const y = fieldsRe(line); if (y.length === h.length) return y;
  const ad = h.findIndex(n => /Address$/.test(n) && /^(Source|Payee)/.test(n));
  const a = x.findIndex((v, i) => i >= I.amt && /^\(?-?\$-?[\d,]+\.\d\d\)?$/.test(v.trim()));
  if (a > I.amt && ad >= 0) { const extra = a - I.amt; x = [...x.slice(0, ad), x.slice(ad, ad + extra + 1).join(', '), ...x.slice(ad + extra + 1)]; }
  return x.length === h.length ? x : null;
}

// ---------- legacy report parser (one PDF -> plain object, cached in RAW/AR/parsed/) ----------
const PV = 6; // parser version: bump to re-read every cached report
// lines of the summary box: { n: { p: this period, c: cumulative (when printed) } }; an amount may follow on the next line
function summary(t, nums) {
  const read = text => {
    const s = text.split(/\r?\n/), out = {};
    for (let k = 0; k < s.length; k++) {
      const m = /^\s*(\d{1,2})\.\s?(\S.*)?$/.exec(s[k]); if (!m) continue; const n = +m[1]; if (!nums.includes(n) || out[n]) continue;
      let a = s[k].match(MONEY);
      for (let j = k + 1; j < Math.min(k + 4, s.length) && !a; j++) { if (/^\s*\d{1,2}\.\s?\S/.test(s[j])) break; a = s[j].match(MONEY); }
      if (a) out[n] = { p: cents(a[0]), c: a[1] !== undefined ? cents(a[1]) : null, lab: clean(s[k].replace(MONEY, '')).slice(0, 70) };
    }
    return out;
  };
  const i = t.search(/SUMMARY\s+FOR\s+REPORTING/i);
  let out = read(i >= 0 ? t.slice(i, i + 6000) : t);
  if (nums.some(n => !out[n]) && i >= 0) { const all = read(t); for (const n of nums) if (!out[n] && all[n]) out[n] = all[n]; }
  return out;
}
const FORM = {
  cand: { nums: [4, 5, 6, 7, 8, 9], C: [/15\. ITEMIZED MONETARY CONTRIBUTIONS/, /16\. TOTAL ITEMIZED MONETARY/, /16\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS/], NM: [/13\. NONMONEY CONTRIBUTIONS/, /14\.\s*TOTAL NONMONEY/, /14\.\s*TOTAL NONMONEY CONTRIBUTIONS/], X: [/23\. ITEMIZED CAMPAIGN EXPENDITURES/, /24\. TOTAL ITEMIZED/, /24\. TOTAL ITEMIZED EXPENDITURES/] },
  pac: { nums: [4, 5, 6, 7, 8, 9], C: [/11\. ITEMIZED MONETARY CONTRIBUTIONS RECEIVED/, /12\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS/, /12\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS/], NM: [/15\. ITEMIZED NONMONEY CONTRIBUTIONS RECEIVED/, /16\. TOTAL ITEMIZED NONMONEY/, /16\. TOTAL ITEMIZED NONMONEY CONTRIBUTIONS/], X: [/27\. ITEMIZED ADMINISTRATIVE EXPENSES/, /28\. TOTAL ITEMIZED ADMINISTRATIVE/, /28\. TOTAL ITEMIZED ADMINISTRATIVE EXPENSES/] },
  ief: { nums: [4, 5, 6, 7, 8, 9], C: [/13\. ITEMIZED MONETARY CONTRIBUTIONS OVER/, /14\. Total Itemized Monetary/i, /14\. Total Itemized Monetary Contributions/i], NM: null, X: [/19\. ITEMIZED EXPENDITURES OVER/, /20\. Total Itemized Expenditures/i, /20\. Total Itemized Expenditures/i] },
  ecomm: { nums: [3, 4, 5, 6, 7], C: [/13\. ITEMIZED MONETARY CONTRIBUTIONS OVER/, /14\. TOTAL ITEMIZED MONETARY/, /14\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS OVER \$50/], NM: null, X: [/17\. ITEMIZED EXPENDITURES OVER/, /18\. TOTAL ITEMIZED EXPENDITURES/, /18\. TOTAL ITEMIZED EXPENDITURES THIS REPORT/] },
  debt: { nums: [3, 4, 5, 6, 7, 8], C: [/11\. ITEMIZED MONETARY CONTRIBUTIONS OVER/, /12\. TOTAL ITEMIZED MONETARY/, /12\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS OVER \$50/], NM: null, X: [/15\. ITEMIZED EXPENDITURES OVER/, /16\. TOTAL ITEMIZED EXPENDITURES/, /16\. TOTAL ITEMIZED EXPENDITURES THIS REPORT/] },
  party: { nums: [4, 5], C: null, NM: null, X: null },
};
function formOf(t, ft) {
  if (/^\s*CARRYOVER FUND REPORTING FORM/m.test(t)) return 'carry';
  if (/FOR DEBT RETIREMENT/.test(t.slice(0, 800))) return 'debt';
  return { PAC: 'pac', CPAC: 'pac', PP: 'party', IEF: 'ief', ECOMM: 'ecomm' }[ft] || 'cand';
}
// rows that start with their date, the amount (with or without a dollar sign) closing the row: PAC and county party
// expenditure and contributions-made schedules
const HEADNOISE = /^(Please Type|Use Additional|Date\b|Name\b|of\b|Supplier|Description|Amount|Election|Address|Candidate|To Whom|Value|Cumulative|Nonmoney|Contribution was|\(if applicable\)|Item$|Expenditure$|and Address|Ark\. Code|Code shall|REVISED|\d{1,2}\. [A-Z])/i;
function dateRows(t, startRe, endRe) {
  const lines = sections(t, startRe, endRe).split(/\r?\n/).map(clean).filter(Boolean);
  const out = []; let cur = null;
  for (const l of lines) {
    const d = /^(\d{1,2}\/\d{1,2}\/\d{4})\s+(.*)$/.exec(l);
    if (d) { if (cur) out.push(cur); cur = { l: [d[2]] }; continue; }
    if (!cur || HEADNOISE.test(l)) continue;
    cur.l.push(l);
  }
  if (cur) out.push(cur);
  return out.map(e => {
    let amt = null; const L2 = e.l.slice();
    for (let i = L2.length - 1; i >= 0 && amt === null; i--) { const m = /^(.*?)\s*(\(?-?\$?-?[\d,]*\d\.\d\d\)?)$/.exec(L2[i]); if (m) { amt = cents(m[2]); L2[i] = m[1]; } }
    const tx = L2.filter(Boolean);
    let k = tx.findIndex((x, i) => i > 0 && ADDR.test(x)); if (k < 0) k = Math.min(1, tx.length);
    let z = tx.findIndex((x, i) => i >= k && /\b[A-Z]{2},?\s+\d{5}/.test(x)); if (z < 0) z = k;
    return { name: clean(tx.slice(0, k).join(' ')), purpose: clean(tx.slice(z + 1).join(' ')) || null, amt };
  }).filter(e => e.amt !== null);
}
function parseReport(t, ft) {
  if (!t || !t.trim()) return { v: PV, form: 'scan' };
  const form = formOf(t, ft);
  const P = { v: PV, form };
  const y = /(?:Year of Election:?|Calendar Year)\s*(\d{4})/i.exec(t); P.year = y ? y[1] : null;
  const d = /District Number:\s*\n\s*(\d+)/.exec(t); if (d) P.district = String(+d[1]);
  if (form === 'carry') {
    const a = re => lineAmt(t, re);
    P.carry = { b3: a(/\n\s*3\. Balance of carryover funds at beginning/), i4: a(/\n\s*4\. Interest/), e5: a(/\n\s*5\. Total expenditures/), c6: a(/\n\s*6\. Balance of carryover funds at close/), l10: a(/\n\s*10\. TOTAL EXPENDITURES/), l8: a(/\n\s*8\. TOTAL ITEMIZED EXPENDITURES/) };
    P.x = expenditures(t, /7\. ITEMIZED EXPENDITURES/, /8\. TOTAL ITEMIZED EXPENDITURES/); return P;
  }
  const F = FORM[form];
  P.s = summary(t, F.nums);
  P.fin = !!(P.s[9] && /carryover/i.test(P.s[9].lab));
  if (F.C) { P.c = contributions(t, F.C[0], F.C[1]); P.tc = lineAmt(t, F.C[2]); }
  if (F.NM) { P.nm = contributions(t, F.NM[0], F.NM[1]); P.tnm = lineAmt(t, F.NM[2]); P.hasNm = P.nm.length > 0 || /14\.\s*TOTAL NONMONEY CONTRIBUTIONS\s+\$/.test(t); }
  if (F.X) { P.x = form === 'pac' ? dateRows(t, F.X[0], F.X[1]) : expenditures(t, F.X[0], F.X[1]); P.tx = lineAmt(t, F.X[2]); }
  if (form === 'pac') { P.m = dateRows(t, /19\. ITEMIZED MONETARY CONTRIBUTIONS MADE TO/, /20\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS MADE/).map(c => ({ name: c.name, purpose: c.purpose ? 'contribution to candidate or committee: ' + c.purpose : 'contribution to candidate or committee', amt: c.amt })); P.tm = lineAmt(t, /20\. TOTAL ITEMIZED MONETARY CONTRIBUTIONS MADE/); }
  return P;
}
const PDIR = path.join(DIR, 'parsed');
const parsedFile = g => path.join(PDIR, g + '.json');
const readParsed = g => { try { const p = JSON.parse(fs.readFileSync(parsedFile(g), 'utf8')); return p.v === PV ? p : null; } catch (e) { return null; } };
function parseMany(list) { // [{ guid, ft }]
  fs.mkdirSync(PDIR, { recursive: true });
  const todo = list.filter(j => !readParsed(j.guid));
  if (!todo.length) return Promise.resolve();
  console.log('  parsing', todo.length);
  let i = 0, done = 0;
  return new Promise(res => {
    const next = () => {
      if (i >= todo.length) return; const j = todo[i++]; const f = path.join(DIR, `legacy/${j.guid}.pdf`);
      const fin = P => { fs.writeFileSync(parsedFile(j.guid), JSON.stringify(P)); if (++done % 1000 === 0) console.log('  parsed', done, '/', todo.length); if (done === todo.length) res(); else next(); };
      if (!fs.existsSync(f)) return fin({ v: PV, form: 'missing' });
      execFile('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }, (e, out) => { let P; try { P = parseReport(out, j.ft); } catch (err) { P = { v: PV, form: 'error', err: String(err.message).slice(0, 200) }; } fin(P); });
    };
    for (let k = 0; k < 8; k++) next();
  });
}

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
  // Statement of financial interest filers (SFIFILER) file no campaign finance reports and are not committees.
  const sfi = F.items.filter(x => x.filerTypeCode === 'SFIFILER' && (x.totalRaised || x.totalSpent)).length;
  if (sfi) throw new Error(sfi + ' SFI filers carry money figures');
  const rows = F.items.filter(x => TYPE[x.filerTypeCode]);
  // candidates: one record per candidate registration (filer entity), the latest filing year's list row. Committees (PAC,
  // county party, party, independent expenditure, exploratory): one record per entity and calendar year, from the years of
  // its filed reports and bulk transactions (the list carries a single, often stale, row per registration year).
  const typeOf = new Map(), rowsOf = new Map();
  for (const x of rows) { typeOf.set(x.filerEntityID, x.filerTypeCode); (rowsOf.get(x.filerEntityID) || rowsOf.set(x.filerEntityID, []).get(x.filerEntityID)).push(x); }
  const canRow = new Map(); // entity id -> latest list row
  for (const x of rows.filter(x => x.filerTypeCode === 'CAN')) { const p = canRow.get(x.filerEntityID); if (!p || +x.filingYear > +p.filingYear || (+x.filingYear === +p.filingYear && x.filerEntityVersionID > p.filerEntityVersionID)) canRow.set(x.filerEntityID, x); }
  console.log('current-system candidate registrations', canRow.size, '; committees', [...typeOf.values()].filter(t => t !== 'CAN').length);

  // bulk exports, filing years 2022–2026. The files carry raw line breaks and stray quotes inside fields: records are
  // rebuilt from the physical lines (a record starts with its filing entity id) and read leniently
  const tx = new Map(); // unit key -> { con, ret, nonm, loan, exp, rexp, lpay, contrib: [], pay: [], nonmoney: [] }
  const slot = k => { let s = tx.get(k); if (!s) tx.set(k, s = { con: 0, ret: 0, nonm: 0, loan: 0, exp: 0, rexp: 0, lpay: 0, contrib: [], pay: [], nonmoney: [] }); return s; };
  const seenTx = new Set(); let skippedRows = 0;
  for (let y = 2022; y <= 2026; y++) {
    for (const t of ['TCON', 'TEXP']) {
      const f = post(`${t}-${y}.csv`, 'ExportData/GetExportPublicDownloadData', { transactionTypeCode: t, type: 'CSV', filingYear: String(y) });
      const { h, recs } = readExport(f); const ix = n => { const i = h.indexOf(n); if (i < 0) throw new Error(`no column ${n} in ${t} ${y}`); return i; };
      const I = { id: ix('Filing Entity ID'), type: ix('Transaction Type'), sub: ix('Transaction Sub Type'), amt: ix('Transaction Amount'), tid: ix('Transaction ID'), ey: ix('Election Year'), date: ix('Transaction Date') };
      if (t === 'TCON') Object.assign(I, { name: ix('Source Name'), addr: ix('Source Address'), emp: ix('Employer Name'), occ: ix('Occupation'), occ2: ix('Occupation Other') });
      else Object.assign(I, { name: ix('Payee Name'), cat: ix('Transaction Category'), cat2: ix('Transaction Category Others') });
      let n = 0;
      for (const line of recs) {
        const x = exportRow(line, h, I); if (!x) { skippedRows++; continue; }
        const id = +x[I.id], tc = typeOf.get(id); if (!tc) continue;
        const key = tc === 'CAN' ? 'e' + id : `e${id}-${/^\d{4}$/.test(x[I.ey]) ? x[I.ey] : (mdy(x[I.date]) || '').slice(0, 4)}`;
        const dk = t + '|' + x[I.tid] + '|' + id; if (seenTx.has(dk)) continue; seenTx.add(dk); n++;
        const s = slot(key), a = cents(x[I.amt]), sub = x[I.sub], typ = x[I.type];
        if (t === 'TCON') {
          const cs = CITYST.exec(clean(x[I.addr])), nmc = { name: clean(x[I.name]), where: cs ? `${clean(cs[1].split(',').pop())}, ${cs[2]}` : null, emp: [clean(x[I.emp]), clean(x[I.occ] === 'Other' ? x[I.occ2] : x[I.occ])].filter(Boolean).join(' / ') || null, amt: a };
          if (typ === 'Contribution') {
            if (/Nonmoney/i.test(sub)) { s.nonm += a; if (/^Itemized/.test(sub)) s.nonmoney.push(nmc); }
            else { s.con += a; if (/^Itemized/.test(sub)) s.contrib.push(nmc); else s.contrib.push({ ...nmc, unitemized: true }); }
          } else if (typ === 'Return Contribution') { if (!/Nonmoney/i.test(sub)) s.ret += a; }
          else if (typ === 'Loan') s.loan += a;
        } else {
          if (typ === 'Expenditure') { if (!/Nonmoney/i.test(sub)) { s.exp += a; s.pay.push({ name: clean(x[I.name]), purpose: clean(x[I.cat] === 'Other' ? x[I.cat2] : x[I.cat]) || clean(sub.replace(/^(Non-)?Itemized\s*/i, '')) || null, amt: a, unitemized: !/^Itemized/.test(sub) }); } }
          else if (typ === 'Return Expenditure') { if (!/Nonmoney/i.test(sub)) s.rexp += a; }
          else if (typ === 'Loan Payment' || typ === 'Debt Payment') s.lpay += a;
        }
      }
      console.log('  bulk', t, y, n);
    }
  }
  if (skippedRows) console.log('  export records not readable:', skippedRows);

  // units: candidates by entity; committees by entity + calendar year
  const units = new Map(); // key -> { key, x (list row), isCan, year, guids }
  for (const [id, x] of canRow) units.set('e' + id, { key: 'e' + id, x, isCan: true, year: null, guids: [x.guid] });
  const comYears = new Map(); // key -> { id, year, row }
  for (const [id, rs] of rowsOf) {
    if (typeOf.get(id) === 'CAN') continue;
    const best = rs.slice().sort((a, b) => (+b.filingYear - +a.filingYear) || (b.filerEntityVersionID - a.filerEntityVersionID))[0];
    for (const x of rs) comYears.set(`e${id}-${x.filingYear}`, { id, year: String(x.filingYear), best, guids: new Set(rs.map(q => q.guid)) });
  }
  for (const k of tx.keys()) { const m = /^e(\d+)-(\d{4})$/.exec(k); if (m && !comYears.has(k)) { const rs = rowsOf.get(+m[1]); comYears.set(k, { id: +m[1], year: m[2], best: rs.slice().sort((a, b) => +b.filingYear - +a.filingYear)[0], guids: new Set(rs.map(q => q.guid)) }); } }
  // every guid's profile (filed reports with their PDFs)
  const guidsAll = new Set([...units.values()].flatMap(u => u.guids)); for (const c of comYears.values()) for (const g of c.guids) guidsAll.add(g);
  await postMany([...guidsAll].map(g => ({ name: `profile/${g}.json`, ep: 'PublicFilerDetails/GetPublicFilerProfileFiling', body: { filerRegistrationGuid: g, pageNumber: 1, pageSize: 1000, sortBy: '', sortType: '' } })));
  const profile = g => { const j = JSON.parse(L.text(path.join(DIR, `profile/${g}.json`))).data; if (j.items.length && j.items[0].totalRows !== j.items.length) throw new Error('profile truncated ' + g); return j.items; };
  // one version per report: the highest version
  const reportsOf = guids => { const v = new Map(); for (const g of guids) for (const r of profile(g)) { const kk = r.reportName + '|' + r.startDate + '|' + r.endDate; const p = v.get(kk); if (!p || r.filerReportVersionID > p.filerReportVersionID) v.set(kk, r); } return [...v.values()].filter(r => r.filePath); };
  for (const c of comYears.values()) c.reps = reportsOf(c.guids);
  for (const c of comYears.values()) for (const r of c.reps) { const k = `e${c.id}-${String(r.endDate).slice(0, 4)}`; if (!comYears.has(k)) comYears.set(k, { ...c, year: String(r.endDate).slice(0, 4), reps: c.reps }); }
  for (const [k, c] of comYears) units.set(k, { key: k, x: c.best, isCan: false, year: c.year, guids: [...c.guids], allReps: c.reps, listYear: String(c.best.filingYear) });
  const latest = new Map(); // unit key -> { reps: reports of the latest period, first, end }
  for (const [k, u] of units) {
    let reps = u.isCan ? reportsOf(u.guids) : u.allReps.filter(r => String(r.endDate).slice(0, 4) === u.year);
    if (!reps.length) continue;
    const end = reps.map(r => r.endDate).sort().pop();
    latest.set(k, { reps: reps.filter(r => r.endDate === end), first: reps.map(r => r.startDate).sort()[0], end });
  }
  await postMany([...latest.values()].flatMap(l => l.reps).map(r => ({ name: `pdf/${r.filerReportGuid}.pdf`, ep: 'PublicFiledReportAndDownload/DownloadDocument', body: { filerReportGuid: r.filerReportGuid, fileName: 'x' } })));

  const sumUp = (list, withEmp) => group(list, r => r.name + '|' + (r.where || ''), (p, r) => { if (!p) return { name: r.name, where: r.where, emp: r.emp, a: r.amt, n: 1 }; p.a += r.amt; p.n++; if (!p.emp && r.emp) p.emp = r.emp; return p; }).sort((a, b) => b.a - a.a).map(p => withEmp ? [p.name, p.a / 100, p.n, p.where || null, p.emp || null] : p);
  const payUp = list => group(list, r => r.name, (p, r) => { if (!p) return { name: r.name, a: r.amt, n: 1, why: { [r.purpose]: 1 } }; p.a += r.amt; p.n++; p.why[r.purpose] = (p.why[r.purpose] || 0) + 1; return p; }).sort((a, b) => b.a - a.a).map(p => [p.name, p.a / 100, p.n, Object.entries(p.why).filter(w => w[0] !== 'null').sort((a, b) => b[1] - a[1]).map(w => w[0])[0] || null]);
  const EMPTY = () => ({ con: 0, ret: 0, nonm: 0, loan: 0, exp: 0, rexp: 0, lpay: 0, contrib: [], pay: [], nonmoney: [] });

  for (const [key, u] of units) {
    const x = u.x, isCan = u.isCan, tc = x.filerTypeCode;
    const name = isCan ? (clean([x.firstName, x.lastName, x.suffix].join(' ')) || clean(x.filerName)) : (clean(x.filerName) || clean(x.committeeName) || clean([x.firstName, x.lastName].join(' ')));
    const r = isCan ? rosterMatch(roster, x.office, x.officeDistrictName, x.firstName, x.lastName) : null;
    const who = r ? r.id : name;
    const lt = latest.get(key), s = tx.get(key) || EMPTY();
    const rec = key;
    const ck = (what, ours, official) => checks.push({ who, rec, what, ours, official });
    // list figures: a candidate's row; a committee's row only for its own year
    const listed = isCan || u.listYear === u.year;
    let raised = listed ? x.totalRaised : null, spent = listed ? x.totalSpent : null, cash = listed ? x.balanceofFunds : null, cyc = isCan ? (x.electionYear || null) : u.year;
    if (lt) {
      const label = lt.reps.map(rp => rp.reportName).join(' + ');
      const form = isCan || tc === 'IEF' ? 'cand' : /^(PAC|CPAC)$/.test(tc) ? 'pac' : null;
      const cv = form ? lt.reps.map(rp => cover(pdfText(path.join(DIR, `pdf/${rp.filerReportGuid}.pdf`), ['-raw', '-l', '1']) || '')) : [];
      const nofile = form ? lt.reps.filter(rp => !fs.existsSync(path.join(DIR, `pdf/${rp.filerReportGuid}.pdf`))) : [];
      if (nofile.length) ck(`${label}: the Secretary of State's DownloadDocument service returned no PDF for ${nofile.map(rp => rp.reportName).join(', ')}`, 0, 1);
      else if (form && cv.some(c => !c['7'] || !c['8'] || !c['9'] || (form === 'pac' && !c['6']))) ck(`${label}: cover summary readable`, 0, 1);
      else if (form) {
        const c = cv.reduce((a, q) => { const rs = form === 'pac' ? q['6'] : q['7']; a.raised += rs.c; a.spent += form === 'pac' ? q['7'].c + q['8'].c : q['8'].c; a.bal += q['9'].p; return a; }, { raised: 0, spent: 0, bal: 0 });
        if (listed) {
          ck(`filer list "Total Raised" = cumulative monetary contributions (line ${form === 'pac' ? 6 : 7}) on ${label}`, Math.round(x.totalRaised * 100), c.raised);
          ck(`filer list "Total Spent" = cumulative ${form === 'pac' ? 'contributions made plus administrative expenses (lines 7 + 8)' : 'expenditures (line 8)'} on ${label}`, Math.round(x.totalSpent * 100), c.spent);
          ck(`filer list "Balance of Funds" = closing balance (line 9) on ${label}`, Math.round(x.balanceofFunds * 100), c.bal);
        } else { raised = c.raised / 100; spent = c.spent / 100; cash = c.bal / 100; }
        ck(`monetary contributions in the bulk Contributions exports = cumulative line ${form === 'pac' ? 6 : 7} on ${label}`, s.con - s.ret, c.raised);
        ck(`expenditures in the bulk Expenditures exports = cumulative ${form === 'pac' ? 'lines 7 + 8' : 'line 8'} on ${label}`, s.exp - s.rexp, c.spent);
      } else if (listed) {
        ck(`monetary contributions in the bulk Contributions exports = filer list "Total Raised" (${label})`, s.con - s.ret, Math.round(x.totalRaised * 100));
        ck(`expenditures in the bulk Expenditures exports = filer list "Total Spent" (${label})`, s.exp - s.rexp, Math.round(x.totalSpent * 100));
      }
      if (!cyc && form) cyc = cv.map(c => c.year).filter(Boolean).pop() || null;
    } else if (listed && (s.con || s.exp)) {
      ck(`monetary contributions in the bulk Contributions exports = filer list "Total Raised"`, s.con - s.ret, Math.round(x.totalRaised * 100));
      ck(`expenditures in the bulk Expenditures exports = filer list "Total Spent"`, s.exp - s.rexp, Math.round(x.totalSpent * 100));
    }
    // no agency-stated figure: the exports' sums
    if (raised == null) { raised = (s.con - s.ret) / 100; spent = (s.exp - s.rexp) / 100; }
    const contributors = sumUp([...s.contrib.filter(c => !c.unitemized), ...s.nonmoney], true); contributorRows += contributors.length;
    const unitemizedIn = s.contrib.filter(c => c.unitemized).reduce((a, c) => a + c.amt, 0), unitemizedOut = s.pay.filter(c => c.unitemized).reduce((a, c) => a + c.amt, 0);
    const local = isCan && !OFF_NEW.has(x.office);
    filers.push({
      rec, name, type: TYPE[tc], office: x.office || null, district: x.officeDistrictName || null, party: x.politicalParty || null, committee: x.committeeName || (isCan ? null : name), id: r ? r.id : null, local: local || undefined,
      cycle: isCan ? (cyc ? `${cyc} election` : `registration ${x.filingYear}`) : `${u.year} calendar year`, from: lt ? mdy(lt.first) : null, to: lt ? mdy(lt.end) : null,
      raised, spent, cash, inkind: s.nonm ? s.nonm / 100 : undefined,
      unitemized: unitemizedIn || unitemizedOut ? { contributions: unitemizedIn / 100, expenditures: unitemizedOut / 100 } : undefined,
      top: top10(contributors), contributors, payees: payUp(s.pay.filter(c => !c.unitemized)),
      src: { url: `${SITE}/index.html#/publicCandidateProfile?guid=${x.guid}`, label: `Arkansas Secretary of State, filer ${x.filerEntityID}` },
    });
  }
  console.log('current-system records', filers.length);

  // ===== 2. legacy system =====
  const LG = JSON.parse(L.text(post('legacy-reports.json', 'PublicLegacyFiledReport/GetPublicLegacyFiledReport', { pageNumber: 1, pageSize: 100000, moduleName: 'CF' }))).data;
  if (LG.items.length !== LG.totalItems) throw new Error('legacy list truncated');
  // every report of every filer: state-office candidates and every committee type
  const legItems = LG.items.filter(x => x.filerTypeCode === 'CAN' ? OFF_LEG[x.officeType] : TYPE[x.filerTypeCode]);
  if (!process.env.AR_TEST) await postMany(legItems.map(x => ({ name: `legacy/${x.filerReportGuid}.pdf`, ep: 'PublicFiledReportAndDownload/LegacyDownloadDocument', body: { filerReportGuid: x.filerReportGuid, fileName: 'x' } })));
  await parseMany(legItems.map(x => ({ guid: x.filerReportGuid, ft: x.filerTypeCode })));
  // scanned reports (no text layer): the summary box transcribed from the page image, RAW/AR/transcribed/legacy-scans.json
  const TRANS_F = path.join(DIR, 'transcribed', 'legacy-scans.json');
  const TRANS = fs.existsSync(TRANS_F) ? JSON.parse(fs.readFileSync(TRANS_F, 'utf8')) : {};
  const getP = x => {
    const P = readParsed(x.filerReportGuid) || { form: 'missing' }, T = TRANS[x.filerReportGuid];
    if (P.form === 'scan' && T) return { v: PV, form: T.form, year: T.year || null, district: T.district, s: Object.fromEntries(Object.entries(T.s).map(([n, a]) => [n, { p: cents(a[0]), c: a[1] == null ? null : cents(a[1]), lab: a[2] || '' }])), fin: !!T.fin, transcribed: true, ...(T.carry ? { carry: Object.fromEntries(Object.entries(T.carry).map(([k, v]) => [k, v == null ? null : cents(v)])), x: [] } : {}) };
    if (P.s && P.s[9] && !P.transcribed) P.fin = /carryover/i.test(P.s[9].lab || '');
    return P;
  };
  // the balance forms (candidate, PAC and county party, independent expenditure, exploratory): lines as { b0, add, out, b1, run }
  const BAL = {
    cand: { need: [4, 7, 8, 9], b0: 4, b1: 9, add: [5, 6, 7], out: [8], con: 7, exp: [8], math: '4 + 5 + 6 + 7 − 8 = line 9', l0: 'line 4' },
    ief: { need: [4, 7, 8, 9], b0: 4, b1: 9, add: [5, 6, 7], out: [8], con: 7, exp: [8], math: '4 + 5 + 6 + 7 − 8 = line 9', l0: 'line 4' },
    pac: { need: [4, 6, 7, 8, 9], b0: 4, b1: 9, add: [5, 6], out: [7, 8], con: 6, exp: [7, 8], math: '4 + 5 + 6 − 7 − 8 = line 9', l0: 'line 4' },
    ecomm: { need: [3, 5, 6, 7], b0: 3, b1: 7, add: [4, 5], out: [6], con: 5, exp: [6], math: '3 + 4 + 5 − 6 = line 7', l0: 'line 3' },
  };
  const bal = P => {
    const B = BAL[P.form]; if (!B || !P.s) return null; const s = P.s;
    if (B.need.some(n => !s[n])) return null;
    const v = n => s[n] ? s[n].p : 0, sum = a => a.reduce((t, n) => t + v(n), 0), cum = a => a.every(n => s[n] && s[n].c != null) ? a.reduce((t, n) => t + s[n].c, 0) : null;
    const m = { b0: v(B.b0), add: sum(B.add), out: sum(B.out), b1: v(B.b1), con: v(B.con), exp: sum(B.exp), cc: cum([B.con]), ce: cum(B.exp), B };
    m.run = m.b0 + m.add - m.out; return m;
  };
  const dayBefore = s => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
  let legRecords = 0;
  // a committee is registered again every year under a new registration id: one filer = name + type, keyed by its lowest id; a candidate registration stays on its own id
  const byKey = new Map(); for (const x of legItems) { const k = x.filerTypeCode === 'CAN' ? 'r' + x.legacyFilerRegistrationID : clean(x.filerName).toLowerCase() + '|' + x.filerTypeCode; (byKey.get(k) || byKey.set(k, []).get(k)).push(x); }
  const regs = new Map(); for (const items of byKey.values()) regs.set(Math.min(...items.map(x => x.legacyFilerRegistrationID)), items);
  for (const [rid, items] of process.env.AR_TEST ? [...regs].filter(([, it]) => it.every(x => fs.existsSync(path.join(DIR, `legacy/${x.filerReportGuid}.pdf`)))).slice(0, +process.env.AR_TEST) : regs) {
    const x0 = items[0], ft = x0.filerTypeCode, isCan = ft === 'CAN';
    // one version per report (name + period): the latest filed; an amendment filed the same day wins
    const vers = new Map(); for (const x of items) { const k = [x.fileName, x.reportStartDate, x.reportEndDate].join('|'); (vers.get(k) || vers.set(k, []).get(k)).push(x); }
    const reps = [...vers.values()].map(a => a.slice().sort((p, q) => (mdy(q.filedDate) || '').localeCompare(mdy(p.filedDate) || '') || ((q.reportVersion === 'Amended') - (p.reportVersion === 'Amended')))[0]);
    reps.sort((a, b) => (mdy(a.reportEndDate) || '').localeCompare(mdy(b.reportEndDate) || '') || (mdy(a.filedDate) || '').localeCompare(mdy(b.filedDate) || ''));
    const R = reps.map(x => { const P = getP(x); return { x, g: x.filerReportGuid, s: mdy(x.reportStartDate), e: mdy(x.reportEndDate), f: mdy(x.filedDate), P, m: bal(P), label: `${x.fileName} ${mdy(x.reportStartDate)}..${mdy(x.reportEndDate)} (legacy report ${x.filerReportGuid})` }; });
    const nm0 = clean(x0.filerName); const [ln, fnm, sfx] = isCan ? nm0.split(',').map(clean) : [];
    const name = isCan && fnm ? clean([fnm, ln, sfx].join(' ')) : nm0;
    const office = isCan ? OFF_LEG[x0.officeType] : null;
    let district = null; for (const q of R) if (q.P.district) { district = q.P.district; break; }
    let candYear = null; for (const q of R) if (q.P.year) candYear = q.P.year;
    const r = isCan ? rosterMatch(roster, office === 'Secretary of State' ? 'Secretary Of State' : office === 'Auditor of State' ? 'Auditor Of State' : office, district, fnm || '', ln || '') : null;
    const who = r ? r.id : nm0;
    const rcOf = new Map(); // report -> its checks
    const ckR = (q, what, ours, official) => { (rcOf.get(q) || rcOf.set(q, []).get(q)).push({ what: `${q.label}: ${what}`, ours, official }); };
    // ---- per report ----
    let prevCo = null;
    R.forEach((q, i) => {
      const P = q.P;
      if (P.form === 'missing' || P.form === 'error') { ckR(q, 'report PDF readable', 0, 1); return; }
      if (P.form === 'scan') { ckR(q, 'scanned image without a text layer: summary transcribed from the page image', 0, 1); return; }
      if (P.form === 'carry') {
        // the Carryover Fund Reporting Form (funds kept after an election): its own summary, lines 3–6, itemized expenditures
        // (line 7, totals on lines 8–10); its balance chain runs over the carryover reports only
        const c = P.carry;
        if ([c.b3, c.i4, c.e5, c.c6].some(v => v == null)) { ckR(q, 'carryover fund summary lines 3–6 readable', 0, 1); prevCo = null; return; }
        ckR(q, 'carryover line 3 + 4 − 5 = line 6', c.b3 + c.i4 - c.e5, c.c6);
        if (prevCo !== null) ckR(q, "carryover balance at beginning (line 3) = previous carryover report's closing balance", c.b3, prevCo);
        if (c.l10 != null) ckR(q, 'carryover line 5 = line 10', c.e5, c.l10);
        if (c.l8 != null) ckR(q, 'itemized carryover expenditures read from section 7 = line 8', (P.x || []).reduce((s, e) => s + e.amt, 0), c.l8);
        prevCo = c.c6; return;
      }
      if (P.form === 'debt') {
        const s = P.s, need = [3, 4, 5, 6, 7, 8];
        if (need.some(n => !s[n])) { ckR(q, 'debt retirement summary lines 3–8 readable', 0, 1); return; }
        ckR(q, 'debt retirement line 3 + 4 − 7 = line 8', s[3].p + s[4].p - s[7].p, s[8].p);
        if (P.tc != null) ckR(q, 'itemized monetary contributions read from section 11 = line 12', (P.c || []).reduce((a, c) => a + (c.amt || 0), 0), P.tc);
        if (P.tx != null) ckR(q, 'itemized expenditures read from section 15 = line 16', (P.x || []).reduce((a, c) => a + c.amt, 0), P.tx);
        return;
      }
      if (P.form === 'party') {
        if (!P.s[4] || !P.s[5]) ckR(q, 'political party summary lines 4–5 readable', 0, 1);
        return;
      }
      const B = BAL[P.form];
      if (!q.m) { ckR(q, `summary lines ${B.need.join(', ')} readable`, 0, 1); return; }
      const m = q.m;
      // a final report prints line 9 as carryover funds or debt at the close of the election (after disposal of surplus), not as the running balance
      if (!P.fin) ckR(q, `line ${B.math}`, m.run, m.b1);
      // beginning balance = the closing balance of the report that ends the day before this one starts (else the previous report)
      const adj = R.filter(o => o !== q && o.m && o.e === dayBefore(q.s));
      let prev = adj.length ? adj.sort((a, b) => (a.f || '').localeCompare(b.f || '')).pop() : null;
      if (!prev) for (let j = i - 1; j >= 0; j--) if (R[j].m) { prev = R[j]; break; }
      if (prev) {
        const close = prev.P.fin ? prev.m.run : prev.m.b1;
        let what = `beginning balance (${B.l0}) = previous report's closing balance`;
        if (q.m.b0 !== close) {
          // a report built on a superseded version of the previous report
          const old = items.filter(o => o !== prev.x && o.fileName === prev.x.fileName && o.reportStartDate === prev.x.reportStartDate && o.reportEndDate === prev.x.reportEndDate).map(o => ({ o, mm: bal(getP(o)) })).find(a => a.mm && (getP(a.o).fin ? a.mm.run : a.mm.b1) === q.m.b0);
          if (old) what += ` (this report's figure equals the closing balance on the superseded ${old.o.reportVersion === 'Amended' ? 'amended' : 'original'} version of ${prev.x.fileName} ${prev.s}..${prev.e}, filed ${mdy(old.o.filedDate)}; the version in force states ${close / 100})`;
        }
        ckR(q, what + (prev.P.fin ? ' (a final report: the running balance, lines 4 + 5 + 6 + 7 − 8, since its line 9 is carryover funds or debt)' : ''), q.m.b0, close);
      }
      if (P.c && P.tc != null) ckR(q, `itemized monetary contributions read from the report = stated total itemized (${P.form === 'cand' ? 'line 16' : P.form === 'pac' ? 'line 12' : 'line 14'})`, P.c.reduce((a, c) => a + (c.amt || 0), 0), P.tc);
      if (P.nm && P.hasNm && P.tnm != null) ckR(q, 'itemized non-money contributions read from section 13 = line 14', P.nm.reduce((a, c) => a + (c.amt || 0), 0), P.tnm);
      if (P.x && P.tx != null) ckR(q, `itemized expenditures read from the report = stated total itemized${P.form === 'cand' ? ' (line 24)' : ''}`, P.x.reduce((a, c) => a + c.amt, 0), P.tx);
      if (P.m && P.tm != null) ckR(q, 'itemized contributions made to candidates and committees read from section 19 = line 20', P.m.reduce((a, c) => a + c.amt, 0), P.tm);
    });
    // ---- records: a candidate registration is one record; a committee is one record per calendar year ----
    const groups = isCan ? [[null, R]] : [...new Set(R.map(q => (q.e || '').slice(0, 4)))].sort().map(y => [y, R.filter(q => (q.e || '').slice(0, 4) === y)]);
    for (const [yr, RR] of groups) {
      const BR = RR.filter(q => q.m), rcs = RR.flatMap(q => rcOf.get(q) || []);
      let p7 = 0, p8 = 0; for (const q of BR) { p7 += q.m.con; p8 += q.m.exp; }
      // the last report's cumulative lines (a committee's restart every calendar year)
      const last = BR[BR.length - 1];
      if (last && last.m.cc != null) rcs.push({ what: `sum of every report's period contributions (line ${last.m.B.con}) = cumulative line ${last.m.B.con} on the last report, ${last.label}`, ours: p7, official: last.m.cc });
      if (last && last.m.ce != null) rcs.push({ what: `sum of every report's period expenditures (line${last.m.B.exp.length > 1 ? 's ' + last.m.B.exp.join(' + ') : ' ' + last.m.B.exp[0]}) = cumulative ${last.m.B.exp.length > 1 ? 'lines' : 'line'} ${last.m.B.exp.join(' + ')} on the last report, ${last.label}`, ours: p8, official: last.m.ce });
      // debt retirement reports: contributions received and expenditures made while retiring campaign debt
      let dR = 0, dS = 0, anyDebt = false; for (const q of RR) if (q.P.form === 'debt' && q.P.s[5] && q.P.s[6]) { dR += q.P.s[5].p; dS += q.P.s[6].p; anyDebt = true; }
      let pr = 0, pd = 0, anyParty = false; for (const q of RR) if (q.P.form === 'party' && q.P.s[4] && q.P.s[5]) { pr += q.P.s[4].p; pd += q.P.s[5].p; anyParty = true; }
      const rec = 'l' + rid + (yr ? '-' + yr : '');
      for (const c of rcs) checks.push({ who, rec, ...c });
      const contrib = [], pay = [];
      for (const q of RR) { for (const c of [...(q.P.c || []), ...(q.P.nm || [])]) if (c.amt !== null) contrib.push(c); pay.push(...(q.P.x || []), ...(q.P.m || [])); }
      const contributors = sumUp(contrib, true); contributorRows += contributors.length;
      const have = BR.length > 0 || anyDebt || anyParty;
      const years = RR.map(q => q.P.year).filter(Boolean);
      filers.push({
        rec, name, type: TYPE[ft], office, district: isCan ? district : null, party: null, committee: isCan ? null : nm0, id: r ? r.id : null, local: isCan && office === 'Local District Court' ? true : undefined,
        cycle: isCan ? (candYear ? `${candYear} election` : `registration ${x0.registrationYear}`) : `${yr} calendar year`, from: RR.length ? RR.map(q => q.s).filter(Boolean).sort()[0] : null, to: RR.length ? RR.map(q => q.e).filter(Boolean).sort().pop() : null,
        raised: have ? (p7 + dR + pr) / 100 : null, spent: have ? (p8 + dS + pd) / 100 : null, cash: last ? last.m.b1 / 100 : null,
        top: top10(contributors), contributors, payees: payUp(pay),
        src: { url: `${SITE}/index.html#/publicLegacyFiledReport`, label: `Arkansas Secretary of State legacy filed reports, registration ${rid}` },
      });
      legRecords++;
    }
  }
  console.log('legacy records', legRecords, 'contributor rows', contributorRows, 'linked', filers.filter(f => f.id).length);
  L.write(ST, {
    authority: 'Arkansas Secretary of State (Campaign Finance and Ethics Disclosures)', cycle: 'elections 2018 through 2026',
    sources: [
      { label: 'Arkansas SoS public filer search and filed reports', url: `${SITE}/index.html#/publicSearch` },
      { label: 'Arkansas SoS Download Data: Contributions and Expenditures, filing years 2022–2026', url: `${SITE}/index.html#/dataDownload` },
      { label: 'Arkansas SoS Legacy Filed Reports (campaign finance, 2017–2024)', url: `${SITE}/index.html#/publicLegacyFiledReport` },
    ],
    notes: [
      'Every filer type the agency publishes is included: candidates for state and local office, political action committees, county and state political parties, independent expenditure filers and exploratory committees. A candidate registration is one record (one election); a committee is one record per calendar year.',
      'Candidates of the current system: totals are the agency filer list figures. Committees of the current system: totals are the latest report\'s cumulative lines for the year (PAC and county party reports) or the sums of the bulk exports. Legacy records: totals are the sums of the reports\' period lines (monetary contributions and expenditures), cash = the last report\'s closing balance.',
    ],
    filers, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
