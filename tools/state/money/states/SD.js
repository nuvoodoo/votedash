'use strict';
// South Dakota: Secretary of State, Campaign Finance Reporting System (sdcfr.sdsos.gov). The committee search (committee type
// All, status All: active and terminated) lists every committee with its candidate; each committee's page lists its filed
// reports, and each report is the filed Campaign Finance Disclosure Report (PDF): itemized contributions by section with each
// section's stated TOTAL, itemized expenditures, and the summary of income and expenditures (beginning balance, total income,
// total expenses, ending balance). The system holds reports filed from 2016 on (two form versions: the 2016-2017 "Disclosure
// Statement" and the later "Disclosure Report"; both are read).
// Filers: every committee the search lists, of every type: candidate committees (legislative, statewide candidate, judicial
// retention), political action committees, ballot question committees, state and county political parties and auxiliary
// party committees. One record per committee per two-year cycle (Jan 1 of the odd year to Dec 31 of the even year).
// A report counts in the cycle of the period it closes: a Year-End report closes Dec 31 of the year before it is filed; the
// pre-primary, post-primary, pre-general and termination reports close in the year they are filed. Supplemental statements
// (pre-election large-contribution notices) repeat items the next regular report itemizes and are not added. Where a committee
// filed the same report more than once (an amendment), the latest filing is used.
// Paper and scanned-image filings ("Uploaded/Paper Filings") are listed on their filer records, and their transcriptions
// (see TRANS) are read: a regular report filed on paper is one of the committee's reports; a paper amendment replaces the
// report it amends; "Supporting Documentation" (an itemization filed separately from its report) joins its report's sections.
// A cycle whose only filings are on paper still gets its record.
// Checks per report: each itemized section = the section's stated TOTAL; beginning + income - expenses = ending balance; and each
// report's beginning balance = the committee's previous report's ending balance.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'SD';
const SITE = 'https://sdcfr.sdsos.gov/';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const TXT = path.join(DIR, 'txt');
const CAND = t => /Candidate Committee|^Legislative Committee/.test(t);

const r2 = n => Math.round(n * 100) / 100;
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const money = s => { const neg = /\(|-/.test(s); const n = Number(String(s).replace(/[^\d.]/g, '')); return neg ? -n : n; };
const AMT = /(-?\(?\$\s*-?[\d,]*\.\d\d\)?)\s*$/;
const flat = s => s.replace(/\s+/g, ' ').trim();
const clean = s => s.replace(/&nbsp;|\u00c2|\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

// every committee in the search (status All)
function committees() {
  const h = fs.readFileSync(L.local(ST, 'committees-all.html'), 'utf8');
  if (!/\\"PageCount\\":1,/.test(h)) throw new Error('committee list not on one page');
  return [...h.matchAll(/<tr class="rg(?:Alt)?Row"[\s\S]*?<\/tr>/g)].map(m => {
    const td = [...m[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => clean(x[1].replace(/<[^>]+>/g, '')));
    const l = /cid=(\d+)&rid=(\d+)/.exec(m[0]);
    return { cid: l[1], rid: l[2], name: td[0], type: td[1], cand: td[2], status: td[7] };
  });
}
function filings(cm) {
  const h = fs.readFileSync(L.local(ST, `committee-${cm.cid}.html`), 'utf8'); const k = h.indexOf('Committee Filings');
  if (k < 0) return [];
  return [...h.slice(k).matchAll(/<tr[\s\S]*?<\/tr>/g)].map(m => {
    const doc = (/DocumentID=(\d+)/.exec(m[0]) || [])[1];
    const t = clean(m[0].replace(/<[^>]+>/g, ' '));
    const d = /(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d\d):(\d\d) ([AP]M)/.exec(t);
    if (!doc || !d) return null;
    const hh = (+d[4] % 12) + (d[7] === 'PM' ? 12 : 0);
    return { doc, type: t.slice(0, d.index).trim(), filed: `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}`, at: `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}T${String(hh).padStart(2, '0')}:${d[5]}` };
  }).filter(Boolean);
}

// text of every report, extracted once into RAW/SD/txt/{doc}.txt (parallel)
async function texts(docs) {
  fs.mkdirSync(TXT, { recursive: true });
  const todo = docs.filter(d => !fs.existsSync(path.join(TXT, d + '.txt')));
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < todo.length) {
      const d = todo[i++];
      const out = await new Promise((res, rej) => execFile('pdftotext', ['-table', '-enc', 'UTF-8', L.local(ST, 'pdf/' + d + '.pdf'), '-'], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 }, (e, o) => e ? rej(e) : res(o)));
      fs.writeFileSync(path.join(TXT, d + '.txt'), out);
    }
  }));
}

// itemized tables, by the column header line that opens them (both form versions). in = received, out = spent.
const TABLES = [
  [/^Loan Contributor Name\b/, 'Loans made to this committee', 'in'],
  [/^Contributor name\b/i, 'Individuals', 'in'],
  [/^(Entity name Mailing|Organization name\b)/i, 'Entities', 'in'],
  [/^Political Party name\b/i, 'Political parties', 'in'],
  [/^In-State PAC name\b/i, 'In-state PACs', 'in'],
  [/^Out-of-State or Federal\b/i, 'Out-of-state or federal PACs', 'in'],
  [/^Ballot Question Committee Name\b/i, 'Ballot question committees', 'in'],
  [/^Candidate Committee name\b/i, 'Candidate committees', 'in'],
  [/^Source of Income Description\b/i, 'Other income', 'in'],
  [/^(Name and Mailing Address|Name Residence Address)\b/i, 'Donated goods or services received', 'in'],
  [/^(Entity Name|Source of Income) Categorical Description\b/i, 'Establishing and administering costs', 'note'],
  [/^Categorical Description\b/i, 'Operational expenditures', 'out'],
  [/^Name of Candidate or Committee\b/i, 'Contributions to candidates and committees', 'out'],
  [/^Name Candidate, Public Office Holder\b/i, 'Independent communication expenditures', 'out'],
  [/^Owed to\b/i, 'Expenditures incurred but not yet paid', 'note'],
  // the 2016-2017 form's loan balances (amount is the balance at the end of the reporting period)
  [/^Recipient Name Address City and State Amount of loan\b/i, 'Loans owed to this committee', 'note'],
  [/^Lender Name Address City and State\b/i, 'Loans owed by this committee', 'note'],
];
function parse(doc) {
  const lines = fs.readFileSync(path.join(TXT, doc + '.txt'), 'utf8').split(/\r?\n/).map(l => l.replace(/\f/g, ''));
  // a wide amount wrapped in the PDF cell ("$3,756,372.8" / "6"): the last cent digit printed on a line of its own
  for (let i = 0; i < lines.length; i++) if (/\$\s*[\d,]*\.\d\s*$/.test(lines[i])) {
    let j = i + 1; while (j < lines.length && j < i + 3 && !lines[j].trim()) j++;
    if (/^\s*\d\s*$/.test(lines[j] || '')) { lines[i] = lines[i].replace(/\s*$/, '') + lines[j].trim(); lines[j] = ''; }
  }
  const fl = lines.map(flat);
  const stated = re => { const i = fl.findIndex(x => re.test(x)); if (i < 0) return null; for (let j = i; j < i + 3; j++) { const m = AMT.exec(lines[j] || ''); if (m) return money(m[1]); } return null; };
  const r = {
    cand: (fl.find(x => /^Candidate Name:/.test(x)) || '').replace(/^Candidate Name:\s*/, ''),
    begin: stated(/^(Beginning Balance\b|Balance of cash and cash equivalents on hand)/),
    income: stated(/^TOTAL of (cash )?Income\b/i), expenses: stated(/^TOTAL of (cash )?Expenses\b/i),
    end: stated(/^(ENDING BALANCE\b|Amount of cash on hand at the end)/),
    // "N/A - Itemization in Separate Document": the items were filed as a separate (scanned) Supporting Documentation upload
    separate: /Itemization in\s+(\$[\d,.]+\s+)?Separate\s+(\$[\d,.]+\s+)?Document|\bSee attached\b/i.test(fl.join(' ')),
    tables: [],
  };
  let afterExp = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^EXPENDITURES$/.test(fl[i])) afterExp = true;
    const def = TABLES.find(([re]) => re.test(fl[i]));
    if (!def) continue;
    let [, label, dir] = def;
    // the donated-goods table appears twice: received (income part) and given (expenditure part)
    if (label === 'Donated goods or services received' && afterExp) { label = 'Donated goods or services to candidates or committees'; dir = 'out'; }
    // column starts from the header line (a header word run per column); amount is the last column
    const cols = [...lines[i].matchAll(/\S+(?: \S+)*/g)].map(m => m.index);
    const items = []; let total = null, j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j], f = fl[j];
      if (/^TOTAL\b/i.test(f)) { const m = AMT.exec(l); total = m ? money(m[1]) : null; break; }
      if (TABLES.some(([re]) => re.test(f)) || /^(Direct Contributions|Other Income$|SUMMARY OF|EXPENDITURES$)/.test(f)) break;
      if (!f || /^(\d+|Code\)|PAC Name|City, State, Zip Code\)|Committee|\$)$/.test(f)) continue;
      const m = AMT.exec(l);
      const body = (m ? l.slice(0, m.index) : l).replace(/\s\$\s*$/, '');
      const cells = Array(Math.max(cols.length - 1, 1)).fill('');
      for (const fr of body.matchAll(/\S+(?: \S+)*/g)) {
        let c = 0; for (let k = 0; k < cells.length; k++) if (cols[k] <= fr.index + 3) c = k;
        cells[c] = (cells[c] + ' ' + fr[0]).trim();
      }
      if (m) items.push({ cells, amount: money(m[1]) });
      else if (items.length && cells.some(Boolean)) items[items.length - 1].cells = items[items.length - 1].cells.map((x, k) => (x + ' ' + (cells[k] || '')).trim()); // a wrapped row
    }
    i = j;
    // $0.00 placeholder lines ("N/A - Itemization in Separate Document", "NONE", the form's own instruction text) are not items
    const placeholder = x => !x.amount && (/^(N\/A\b|NONE$|List a categorical description|[,\s]*(SD)?$)/i.test(x.cells.filter(Boolean).join(' ').trim()) || !/[A-Za-z]/.test(x.cells.join(' ')));
    r.tables.push({ label, dir, items: items.filter(x => (x.amount || x.cells.some(Boolean)) && !placeholder(x)), total });
  }
  return r;
}

const OFFICE = t => t.replace(/^(Legislative Committee - |Statewide Candidate Committee - )/, '') || t;
const cycleOf = y => (y % 2 ? y : y - 1);
const cycleLabel = c => `${c}–${String(c + 1).slice(2)}`;

// "Uploaded/Paper Filings" on each committee page (img-docs.json, files in pdf-img/): reports filed on paper or uploaded as
// scanned images (2012-2018, plus the itemization attachments some committees file as "Supporting Documentation", and paper
// amendments). Each is listed on its filer record.
// Transcriptions of those scans (RAW/SD/transcribed/{doc}.json, made from the page images and verified against them; schema
// in tools/state/money/scan/BRIEF.md): the summary figures and every itemized row as printed.
const TDIR = path.join(L.local(ST, ''), 'transcribed');
const sumOf = items => r2(items.reduce((a, x) => a + (x.amount || 0), 0));
function TRANS(doc) {
  const f = path.join(TDIR, doc + '.json'); if (!fs.existsSync(f)) return null;
  const T = JSON.parse(fs.readFileSync(f, 'utf8'));
  const tables = (T.tables || []).map(t => {
    // a pre-printed line with nothing written on it but its printed name (an expenditure category left blank or 0.00) is not an item
    let items = (t.items || []).filter(x => x.amount || ((x.amount != null || x.name) && (x.date || x.address)));
    // a lump total written on a single row of its own (unitemized contributions) is the table's total, not a contributor
    const one = items.length === 1 ? items[0] : null;
    const lump = !!one && (!one.name || /unitemized/i.test(one.name)) && /unitemized/i.test(`${t.label} ${one.name || ''} ${one.description || ''}`) && (t.total_printed == null || Math.abs(one.amount - t.total_printed) < 0.005);
    const total = lump ? (t.total_printed != null ? t.total_printed : one.amount) : t.total_printed;
    if (lump) items = [];
    return { label: t.label, dir: t.dir, total, unitemized: lump || (/unitemized/i.test(t.label) && !items.length),
      items: items.map(x => ({ cells: [x.name || '', x.description || x.address || ''], name: x.name || '', city: x.address || '', purpose: x.description || '', amount: x.amount || 0 })) };
  });
  return { header: T.header || {}, begin: T.begin, income: T.income, expenses: T.expenses, end: T.end, tables, transcribed: true, separate: false };
}
const hasContent = T => [T.begin, T.income, T.expenses, T.end].some(v => v != null) || T.tables.some(t => t.items.length);
const PAPER = (() => { const m = new Map(); for (const d of JSON.parse(fs.readFileSync(L.local(ST, 'img-docs.json'), 'utf8'))) (m.get(d.cid) || m.set(d.cid, []).get(d.cid)).push(d); return m; })();
function paper(cm) {
  return (PAPER.get(cm.cid) || []).map(d => {
    const t = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(d.filed);
    return { doc: d.doc, type: d.kind, title: d.title, filed: `${t[3]}-${t[1].padStart(2, '0')}-${t[2].padStart(2, '0')}`, url: `${SITE}Document.aspx?DocumentID=${d.doc}&type=img` };
  });
}

// rows of an attachment that repeat rows its report already itemizes (same name and amount, one for one) are not added again
function minus(rows, have) {
  const pool = have.map(x => ({ names: (x.name !== undefined ? [x.name] : x.cells.filter(Boolean)).map(norm), c: Math.round(x.amount * 100), used: false }));
  return rows.filter(x => {
    const n = norm(x.name !== undefined ? x.name : x.cells.join(' ')), c = Math.round(x.amount * 100);
    const h = pool.find(p => !p.used && p.c === c && p.names.includes(n)); if (h) { h.used = true; return false; } return true;
  });
}
// the fewest of an attachment's tables whose rows add up to a figure (cents)
function pickTables(tabs, cents) {
  const n = Math.min(tabs.length, 12), s = tabs.slice(0, n).map(t => Math.round(sumOf(t.items) * 100));
  let best = null;
  for (let m = 1; m < 1 << n; m++) { let v = 0, c = 0; for (let i = 0; i < n; i++) if (m >> i & 1) { v += s[i]; c++; } if (v === cents && (!best || c < best.c)) best = { m, c }; }
  return best && tabs.filter((_, i) => i < n && best.m >> i & 1);
}
// Supporting Documentation: the itemization a report refers to a separately filed document. A report section whose stated TOTAL
// exceeds its itemized rows takes the attachment tables whose rows add up to the difference (or to the whole TOTAL, the rows it
// already itemizes then not counted twice); the attachment's remaining tables join the report as tables of their own.
function attach(R, tabs, doc) {
  const pool = tabs.filter(t => t.items.length && sumOf(t.items));
  const used = new Set();
  for (const sec of R.tables) {
    if (sec.total == null) continue;
    const gap = r2(sec.total - sumOf(sec.items)); if (gap < 0.005) continue;
    const free = pool.filter(t => !used.has(t));
    let pick = pickTables(free, Math.round(gap * 100)), whole = false;
    if (!pick && sec.items.length) { pick = pickTables(free, Math.round(sec.total * 100)); whole = !!pick; }
    if (!pick) continue;
    pick.forEach(t => used.add(t));
    const rows = pick.flatMap(t => t.items);
    sec.items.push(...(whole ? minus(rows, sec.items) : rows));
    (sec.attached = sec.attached || []).push(doc);
  }
  for (const t of tabs.filter(t => !used.has(t) && (t.items.length || t.total != null)))
    R.tables.push({ ...t, label: t.label || 'Itemization', own: sumOf(t.items), attachedDoc: doc, items: minus(t.items, R.tables.filter(s => s.dir === t.dir).flatMap(s => s.items)) });
}
// note tables (neither received nor spent): loan balances, debts and obligations, and the establishing and administering costs
// of a political committee paid by its sponsoring organization
const NOTE = label => /loan/i.test(label) ? 'loans' : /establishing|administering/i.test(label) ? 'inkind' : /debt|obligation|owed|incurred|not yet paid|unpaid/i.test(label) ? 'debts' : null;

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const notes = [], filers = [], checks = [];
  // the search lists some committees more than once (same cid and rid): each committee is one set of records
  const all = [], seenCm = new Set();
  for (const c of committees()) { const k = c.cid + '|' + c.rid; if (seenCm.has(k)) { notes.push(`${c.name} (committee ${c.cid}) is listed more than once in the committee search`); continue; } seenCm.add(k); all.push(c); }
  const per = all.map(cm => ({ cm, fl: filings(cm) }));
  const docs = [];
  for (const { fl } of per) for (const f of fl) if (!/^(Statement of Organization|Supplemental Statement)/i.test(f.type)) docs.push(f.doc);
  await texts(docs);

  // roster links: legislators to a legislative committee, statewide officers to their office's committee, by first + last name
  const rkey = p => { const t = norm(p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' '); return [t[0], t[t.length - 1]]; };
  const STATEWIDE = { Governor: 'Governor', 'Lieutenant Governor': 'Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Auditor': 'State Auditor', 'State Treasurer': 'State Treasurer', 'Commissioner of School and Public Lands': 'Commissioner of School and Public Lands', 'Public Utilities Commissioner': 'Public Utilities Commissioner' };
  function link(cm) {
    // the search lists the candidate with a courtesy title after the name ("Carl Perry Mr.", "Erin Healy Ms.")
    const a = norm(cm.cand.replace(/\s+(Mr|Mrs|Ms|Miss|Dr)\.?\s*$/i, '').replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ').filter(Boolean); if (!a.length) return null;
    const legis = /^Legislative Committee/.test(cm.type);
    const hits = roster.filter(p => {
      const [f, l] = rkey(p);
      if (a[a.length - 1] !== l || !(a.includes(f) || (' ' + norm(cm.name) + ' ').includes(' ' + f + ' '))) return false;
      return legis ? (p.office === 'upper' || p.office === 'lower') : OFFICE(cm.type) === STATEWIDE[p.office];
    });
    return hits.length === 1 ? hits[0] : null;
  }

  let nItems = 0, nAttached = 0, nLoose = 0, nAmended = 0; const unrouted = [], unresolved = [];
  for (const { cm, fl } of per) {
    const cand = CAND(cm.type), p = cand ? link(cm) : null;
    // issues attach to the records whose id (linked) or name (unlinked) is the check's who
    const fname = !cand ? cm.name : p ? p.name : (cm.cand.replace(/\s+(Mr|Mrs|Ms|Miss|Dr)\.?\s*$/i, '').trim() || cm.name);
    const who = p ? p.id : fname;
    // regular reports; an amended report (same report, filed again) replaces the earlier filing
    const byKey = new Map();
    for (const f of fl) {
      if (/^(Statement of Organization|Supplemental Statement)/i.test(f.type)) continue;
      const yr = +f.filed.slice(0, 4);
      const ye = /^Year[- ]End$/i.test(f.type), py = ye ? yr - 1 : yr;
      const key = ye ? `${py} Year-End` : /^Termination/i.test(f.type) ? `Termination ${f.filed}` : `${yr} ${f.type}`;
      const r = { ...f, key, py, to: ye ? `${py}-12-31` : f.filed };
      const o = byKey.get(key);
      if (o) notes.push(`${cm.name}: ${key} filed more than once (${o.filed}, ${f.filed}); the later filing is used`);
      if (!o || o.at < r.at) byKey.set(key, r);
    }
    // paper/scanned filings: a regular report filed only on paper is one of the committee's reports; amendments, itemization
    // attachments (Supporting Documentation), supplemental statements, statements of organization and other statements are listed
    const extra = [], att = [], amend = [], ie = [];
    const listed = r => ({ ...r, report: `${r.title}, filed ${r.filed}` });
    for (const f of paper(cm)) {
      const yr = +f.filed.slice(0, 4), y4 = /^(\d{4}) Year-End/i.exec(f.type), ye = !!y4 || /Year[- ]?End/i.test(f.type), py = y4 ? +y4[1] : ye ? yr - 1 : yr;
      const key = ye ? `${py} Year-End` : /^Termination/i.test(f.type) ? `Termination ${f.filed}` : `${yr} ${f.type}`;
      const rec = { ...f, key, py, to: ye ? `${py}-12-31` : f.filed, at: f.filed + 'T00:00', scanned: true };
      if (/^(Pre-General|Pre-Primary|Pre-Convention|Year[- ]End|\d{4} Year-End|Termination|Post-Primary.*)$/i.test(f.type)) {
        const o = byKey.get(key);
        if (!o) byKey.set(key, rec);
        else if (o.scanned) {
          notes.push(`${cm.name}: ${key} filed more than once on paper (${o.filed}, ${f.filed}); the later filing is used`);
          if (o.at <= rec.at) { byKey.set(key, rec); extra.push(listed(o)); } else extra.push(listed(rec));
        } else extra.push(listed(rec)); // a paper copy of a report also filed electronically
        continue;
      }
      extra.push(listed(rec));
      if (/^Supporting Documentation/i.test(f.type)) att.push(rec);
      else if (/Amend/i.test(f.type)) amend.push(rec);
      else if (/Communication/i.test(f.type)) ie.push(rec);
    }
    const load = r => Object.assign(r, !r.scanned ? parse(r.doc) : (TRANS(r.doc) || { begin: null, income: null, expenses: null, end: null, tables: [], untranscribed: true }));
    for (const r of byKey.values()) load(r);
    // a paper amendment names the report it amends (in its kind or on its cover). It either restates that report (it begins from
    // the report's beginning balance, or states every summary figure: it replaces the report, unless the report was filed again
    // later) or reports activity after it (it begins from the report's ending balance: it follows the report as a report of its own)
    const addenda = [], tail = new Map(), eq = (x, y) => x != null && y != null && Math.abs(x - y) < 0.005;
    for (const a of amend.sort((x, y) => x.filed.localeCompare(y.filed))) {
      const T = TRANS(a.doc); if (!T || !hasContent(T)) continue;
      const h = `${a.type} ${T.header.report || ''}`;
      const kind = /pre-?\s?general/i.test(h) ? 'Pre-General' : /pre-?\s?primary/i.test(h) ? 'Pre-Primary' : /year[- ]?end/i.test(h) ? 'Year-End' : /termination/i.test(h) ? 'Termination' : /pre-?\s?convention/i.test(h) ? 'Pre-Convention' : null;
      // the form's box reads "Amendment (for most recent report filed)": one that names no report amends the latest report filed before it
      const latest = kind ? null : [...byKey.values()].filter(r => r.at < a.at).sort((x, y) => x.at.localeCompare(y.at)).pop();
      if (!kind && !latest) { unresolved.push([cm.name, a.doc, a.type, T.header.report, 'names no report, and no report was filed before it']); continue; }
      const yr = +a.filed.slice(0, 4), y4 = /(\d{4}) Year-End/i.exec(a.type), pt = /^(\d{4})-\d\d-\d\d$/.exec(T.header.period_to || '');
      let key;
      if (latest) key = latest.key;
      else if (kind === 'Termination') { const t = [...byKey.values()].filter(r => /^Termination/.test(r.key) && r.filed <= a.filed).sort((x, y) => x.filed.localeCompare(y.filed)).pop(); key = t ? t.key : `Termination ${a.filed}`; }
      else {
        const ys = y4 ? [+y4[1]] : pt ? [+pt[1]] : kind === 'Year-End' ? [yr - 1, yr - 2] : [yr, yr - 1];
        const ks = ys.map(y => kind === 'Year-End' ? `${y} Year-End` : `${y} ${kind}`);
        key = ks.find(k => byKey.has(k)) || ks[0];
      }
      const o = byKey.get(key), last = tail.get(key) || o;
      if (o && o.at > a.at) continue;
      const full = [T.begin, T.income, T.expenses, T.end].every(v => v != null);
      const how = !o ? 'report' : eq(T.begin, last.end) && !eq(T.begin, o.begin) ? 'addendum' : eq(T.begin, o.begin) || o.untranscribed || full ? 'restates' : null;
      if (!how) { unresolved.push([cm.name, a.doc, a.type, T.header.report, `amendment begins ${T.begin}; ${key} begins ${o.begin}, ends ${last.end}`]); continue; }
      extra.splice(extra.findIndex(x => x.doc === a.doc), 1);
      nAmended++;
      if (how === 'addendum') {
        const rec = load({ ...a, key: `${key}, amendment filed ${a.filed}`, base: key, py: o.py, to: o.to, addendum: true });
        addenda.push(rec); tail.set(key, rec);
        notes.push(`${cm.name}: the paper amendment to the ${key} report filed ${a.filed} reports activity after that report (it begins from the report's ending balance) and is counted as a report of its own`);
        continue;
      }
      const py = kind === 'Year-End' ? +key.slice(0, 4) : o ? o.py : yr;
      const rec = load({ ...a, key, py, to: o ? o.to : kind === 'Year-End' ? `${py}-12-31` : a.filed, amended: true });
      byKey.set(key, rec); tail.set(key, rec);
      if (o && o.scanned) extra.push(listed(o));
      for (let i = addenda.length - 1; i >= 0; i--) if (addenda[i].base === key) extra.push(listed(addenda.splice(i, 1)[0]));
      notes.push(`${cm.name}: ${key} ${o ? 'amended' : 'filed'} on paper (${a.title}, filed ${a.filed}); ${o ? 'the amendment is used' : 'it is the report used'}`);
    }
    const reps = [...byKey.values(), ...addenda].sort((a, b) => a.to.localeCompare(b.to) || a.at.localeCompare(b.at));
    // Supporting Documentation joins the report it itemizes (same committee: Pre-Primary / Pre-General of the year filed, the
    // Year-End of the year before); one that matches no report adds its rows to the cycle it was filed in
    const loose = [];
    for (const a of att) {
      const T = TRANS(a.doc); if (!T) continue;
      const k = /Pre[- ]?General/i.test(a.type) ? 'Pre-General' : /Pre[- ]?Primary/i.test(a.type) ? 'Pre-Primary' : /Year[- ]?End/i.test(a.type) ? 'Year-End' : null;
      const yr = +a.filed.slice(0, 4), R = k && byKey.get(k === 'Year-End' ? `${yr - 1} Year-End` : `${yr} ${k}`);
      if (R) { attach(R, T.tables, a.doc); nAttached++; }
      else { loose.push({ ...a, py: k === 'Year-End' ? yr - 1 : yr, tables: T.tables, transcribed: true }); nLoose++; }
    }
    let prev = null;
    for (const r of reps) {
      const cycle = cycleLabel(cycleOf(r.py)), committee = cm.name, rec = cm.cid + '|' + cycleOf(r.py);
      if (r.untranscribed) { prev = r; continue; }
      const lab = `${cm.name}, ${r.key}`;
      if (prev && r.begin != null && prev.end != null) checks.push({ who, cycle, committee, rec, what: `${lab}: beginning balance = ${prev.key} ending balance`, ours: r2(prev.end), official: r2(r.begin) });
      if ([r.begin, r.income, r.expenses, r.end].every(v => v != null)) checks.push({ who, cycle, committee, rec, what: `${lab}: beginning + income - expenses = ending balance`, ours: r2(r.begin + r.income - r.expenses), official: r2(r.end) });
      else if (!r.scanned) checks.push({ who, cycle, committee, rec, what: `${lab}: summary of income and expenditures read`, ours: 0, official: 1 });
      // a section with no stated TOTAL line has no figure to check against; an unitemized lump has no rows
      for (const t of r.tables) if (t.total != null && !t.unitemized) checks.push({ who, cycle, committee, rec,
        what: t.attachedDoc ? `${lab}: separately filed itemization (scan ${t.attachedDoc}), ${t.label}: rows = printed total`
          : `${lab}: itemized ${t.label}${t.attached ? ` (with the separately filed itemization, scan ${t.attached.join(', ')})` : ''} = stated TOTAL${r.separate && !t.attached ? ' (the report refers its itemization to a separately filed document)' : ''}`,
        ours: r2(t.own != null ? t.own : sumOf(t.items)), official: r2(t.total) });
      prev = r;
    }
    for (const a of loose) for (const t of a.tables) if (t.total != null && !t.unitemized)
      checks.push({ who, cycle: cycleLabel(cycleOf(a.py)), committee: cm.name, rec: cm.cid + '|' + cycleOf(a.py), what: `${cm.name}, ${a.title} filed ${a.filed}: ${t.label} rows = printed total`, ours: sumOf(t.items), official: r2(t.total) });
    // one record per cycle
    const cyc = new Map();
    for (const r of reps) { const c = cycleOf(r.py); (cyc.get(c) || cyc.set(c, []).get(c)).push(r); }
    // a cycle with only listed paper filings (no regular report) still gets its record
    for (const f of extra) { const c = cycleOf(f.py); if (!cyc.has(c) && !/^Statement of Organization/i.test(f.type)) cyc.set(c, []); }
    const orgs = [...fl, ...paper(cm)].filter(f => /^Statement of Organization/i.test(f.type)).map(f => f.filed).sort();
    for (const [c, rs] of [...cyc].sort((a, b) => a[0] - b[0])) {
      const others = extra.filter(f => cycleOf(f.py) === c);
      const end0 = rs.length ? rs[0].to : others.map(f => f.filed).sort()[0];
      const start = `${c}-01-01`, org = orgs.find(d => d >= start && d <= end0);
      const con = new Map(), pay = new Map(), ink = new Map(), loans = [], debts = [];
      for (const r of [...rs, ...loose.filter(a => cycleOf(a.py) === c)]) for (const t of r.tables) {
        const route = t.dir === 'note' ? NOTE(t.label) : t.dir;
        for (const x of t.items) {
          nItems++;
          let name, city = '', purpose = '';
          if (x.name !== undefined) { name = x.name; city = x.city; purpose = x.purpose; }
          else if (t.dir === 'in') {
            [name, , city] = x.cells; if (x.cells.length === 2 || t.label === 'Other income') city = '';
            if (t.label === 'Donated goods or services received' && x.cells.length === 2) { const m = /^(.*?),\s*(\d.*)$/.exec(x.cells[0]); name = m ? m[1] : x.cells[0]; city = m ? m[2] : ''; }
            if (t.label === 'Out-of-state or federal PACs') city = '';
            if (!name) name = x.cells.filter(Boolean).join(' ');
          } else if (t.dir === 'out') {
            const [a, b] = x.cells;
            [name, purpose] = t.label === 'Operational expenditures' ? [b || a, a] : [a, b];
          } else { name = x.cells[0] || x.cells.filter(Boolean).join(' '); purpose = x.cells.slice(1).filter(Boolean).join('; '); }
          if (route === 'in') {
            const k = norm(name) + '|' + norm(city || '');
            const e = con.get(k) || [name, 0, 0, city || null, null]; e[1] = r2(e[1] + x.amount); e[2]++; con.set(k, e);
          } else if (route === 'out') {
            const pp = x.name !== undefined || t.label !== 'Operational expenditures' ? (purpose ? t.label + ': ' + purpose : t.label) : purpose, k = norm(name) + '|' + norm(pp || '');
            const e = pay.get(k) || [name, 0, 0, pp || null]; e[1] = r2(e[1] + x.amount); e[2]++; pay.set(k, e);
          } else if (route === 'inkind') {
            const k = norm(name) + '|' + norm(purpose || '');
            const e = ink.get(k) || [name, 0, 0, purpose || t.label]; e[1] = r2(e[1] + x.amount); e[2]++; ink.set(k, e);
          } else if (route === 'loans') loans.push([name, x.amount, t.label, r.key || `${r.title}, filed ${r.filed}`, purpose || null]);
          else if (route === 'debts') debts.push([name, x.amount, purpose || t.label, r.key || `${r.title}, filed ${r.filed}`]);
          else unrouted.push([cm.name, r.key || r.title, t.label, name, x.amount]);
        }
      }
      // independent communication statements filed on this committee's page by another person or organization
      const ies = [];
      for (const s of ie.filter(f => cycleOf(f.py) === c)) { const T = TRANS(s.doc); if (T) for (const t of T.tables) if (t.dir === 'out') for (const x of t.items) ies.push([T.header.filer || '', x.amount, x.name, x.purpose, s.filed, s.url]); }
      const contributors = [...con.values()].sort((a, b) => b[1] - a[1]);
      const last = rs[rs.length - 1] || { to: others.map(f => f.filed).sort().pop(), end: null };
      const num = v => v == null ? null : v;
      // a figure left blank on an amendment that reports later activity is activity it does not report
      const sum = k => !rs.length || rs.some(r => !r.addendum && r[k] == null) ? null : r2(rs.reduce((a, r) => a + (r[k] || 0), 0));
      filers.push({
        rec: cm.cid + '|' + c, name: fname, office: !cand ? cm.type : p ? p.office : OFFICE(cm.type),
        district: !cand ? null : p ? p.district : ((/\bDist(?:rict|\.)?\s*#?\s*(\d+[AB]?)\b/i.exec(cm.name) || [])[1] || null), party: p ? p.party : null, id: p ? p.id : null,
        type: !cand ? cm.type : undefined, local: cm.type === 'County Political Party' ? true : undefined,
        committee: cm.name, cycle: cycleLabel(c), from: org && org > start ? org : start, to: last.to,
        raised: sum('income'), spent: sum('expenses'), cash: num(last.end),
        reports: rs.map(r => r.scanned ? `${r.key} (${r.amended ? 'paper amendment, ' : ''}scanned image: ${r.url})` : r.key),
        scanned: others.length ? others.map(f => `${f.report}: ${f.url}`) : undefined,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: [...pay.values()].sort((a, b) => b[1] - a[1]),
        inkind: ink.size ? [...ink.values()].sort((a, b) => b[1] - a[1]) : undefined, loans: loans.length ? loans : undefined, debts: debts.length ? debts : undefined, ie: ies.length ? ies : undefined,
        src: { url: `${SITE}Search/SearchResults.aspx?cid=${cm.cid}&rid=${cm.rid}`, label: `South Dakota Secretary of State campaign finance, ${cm.name}` },
      });
    }
  }
  const nPaper = all.reduce((a, cm) => a + paper(cm).length, 0);
  const nT = all.reduce((a, cm) => a + paper(cm).filter(f => fs.existsSync(path.join(TDIR, f.doc + '.json'))).length, 0);
  notes.push(`${nPaper} filings of these committees are paper or scanned-image uploads ("Uploaded/Paper Filings"), each listed on its filer record with its link. ${nT} of them are transcribed from the page images; their figures and itemized rows are included.`);
  console.log(JSON.stringify({ committees: all.length, records: filers.length, linked: new Set(filers.filter(f => f.id).map(f => f.id)).size, nonCandidate: filers.filter(f => f.type).length, items: nItems, attached: nAttached, loose: nLoose, amended: nAmended, transcribed: nT, paper: nPaper, unrouted: unrouted.length, unresolvedAmendments: unresolved.length }));
  if (unresolved.length) console.log(unresolved);
  if (unrouted.length) console.log(unrouted.slice(0, 20));
  L.write(ST, {
    authority: 'South Dakota Secretary of State, Campaign Finance',
    cycle: null,
    sources: [
      { label: 'South Dakota Secretary of State Campaign Finance Reporting System: committee search (all committee types, active and terminated), filed disclosure reports, and uploaded/paper filings', url: SITE + 'Search/Search.aspx' },
    ],
    filers, checks, notes,
  });
})();
