'use strict';
// South Dakota: Secretary of State, Campaign Finance Reporting System (sdcfr.sdsos.gov). The committee search (committee type
// All, status All: active and terminated) lists every committee with its candidate; each committee's page lists its filed
// reports, and each report is the filed Campaign Finance Disclosure Report (PDF): itemized contributions by section with each
// section's stated TOTAL, itemized expenditures, and the summary of income and expenditures (beginning balance, total income,
// total expenses, ending balance). The system holds reports filed from 2016 on (two form versions: the 2016-2017 "Disclosure
// Statement" and the later "Disclosure Report"; both are read).
// Filers: every candidate committee (legislative, statewide candidate, judicial retention, and any other candidate committee
// type the search lists), one record per committee per two-year cycle (Jan 1 of the odd year to Dec 31 of the even year).
// A report counts in the cycle of the period it closes: a Year-End report closes Dec 31 of the year before it is filed; the
// pre-primary, post-primary, pre-general and termination reports close in the year they are filed. Supplemental statements
// (pre-election large-contribution notices) repeat items the next regular report itemizes and are not added. Where a committee
// filed the same report more than once (an amendment), the latest filing is used.
// Paper and scanned-image filings ("Uploaded/Paper Filings") are listed on their filer records; a cycle whose only filings
// are on paper still gets its record.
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
const FIRST_CYCLE = 2015; // the 2015-16 cycle, the first that reaches 2016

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
    const placeholder = x => !x.amount && /^(N\/A\b|NONE$|List a categorical description|[,\s]*(SD)?$)/i.test(x.cells.filter(Boolean).join(' ').trim());
    r.tables.push({ label, dir, items: items.filter(x => (x.amount || x.cells.some(Boolean)) && !placeholder(x)), total });
  }
  return r;
}

const OFFICE = t => t.replace(/^(Legislative Committee - |Statewide Candidate Committee - )/, '') || t;
const cycleOf = y => (y % 2 ? y : y - 1);
const cycleLabel = c => `${c}–${String(c + 1).slice(2)}`;

// "Uploaded/Paper Filings" on each committee page (img-docs.json, files in pdf-img/): reports filed on paper or uploaded as
// scanned images (mostly 2015-2018, plus the itemization attachments some committees file as "Supporting Documentation").
// Their figures are handwritten or typed on scanned pages and are not read here; each is listed on its filer record.
const PAPER = (() => { const m = new Map(); for (const d of JSON.parse(fs.readFileSync(L.local(ST, 'img-docs.json'), 'utf8'))) (m.get(d.cid) || m.set(d.cid, []).get(d.cid)).push(d); return m; })();
function paper(cm) {
  return (PAPER.get(cm.cid) || []).map(d => {
    const t = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(d.filed);
    return { doc: d.doc, type: d.kind, title: d.title, filed: `${t[3]}-${t[1].padStart(2, '0')}-${t[2].padStart(2, '0')}`, url: `${SITE}Document.aspx?DocumentID=${d.doc}&type=img` };
  });
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const notes = [], filers = [], checks = [];
  // the search lists some committees more than once (same cid and rid): each committee is one set of records
  const all = [], seenCm = new Set();
  for (const c of committees().filter(c => /Candidate Committee|^Legislative Committee/.test(c.type))) { const k = c.cid + '|' + c.rid; if (seenCm.has(k)) { notes.push(`${c.name} (committee ${c.cid}) is listed more than once in the committee search`); continue; } seenCm.add(k); all.push(c); }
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

  let nItems = 0;
  for (const { cm, fl } of per) {
    const p = link(cm);
    // issues attach to the records whose id (linked) or name (unlinked) is the check's who
    const fname = p ? p.name : (cm.cand.replace(/\s+(Mr|Mrs|Ms|Miss|Dr)\.?\s*$/i, '').trim() || cm.name);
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
    // paper/scanned filings: a regular report filed only on paper joins the committee's reports (its figures unread); every
    // other paper filing (amendments, itemization attachments, supplemental statements, statements of organization) is listed
    const extra = [];
    for (const f of paper(cm)) {
      const yr = +f.filed.slice(0, 4), ye = /Year[- ]?End/i.test(f.type), py = ye ? yr - 1 : yr;
      const regular = /^(Pre-General|Pre-Primary|Pre-Convention|Year[- ]End|Termination|Post-Primary.*)$/i.test(f.type);
      const key = /^Year[- ]End$/i.test(f.type) ? `${py} Year-End` : /^Termination/i.test(f.type) ? `Termination ${f.filed}` : `${yr} ${f.type}`;
      if (regular && !byKey.has(key)) byKey.set(key, { ...f, key, py, to: ye ? `${py}-12-31` : f.filed, at: f.filed + 'T00:00', scanned: true });
      else extra.push({ ...f, py, report: `${f.title}, filed ${f.filed}` });
    }
    const reps = [...byKey.values()].sort((a, b) => a.to.localeCompare(b.to) || a.at.localeCompare(b.at));
    let prev = null;
    for (const r of reps) {
      const cycle = cycleLabel(cycleOf(r.py)), committee = cm.name;
      if (r.scanned) { Object.assign(r, { begin: null, income: null, expenses: null, end: null, tables: [] }); prev = r; continue; }
      Object.assign(r, parse(r.doc));
      const lab = `${cm.name}, ${r.key}`;
      if (prev && r.begin != null && prev.end != null) checks.push({ who, cycle, committee, rec: cm.cid + '|' + cycleOf(r.py), what: `${lab}: beginning balance = ${prev.key} ending balance`, ours: r2(prev.end), official: r2(r.begin) });
      if ([r.begin, r.income, r.expenses, r.end].every(v => v != null)) checks.push({ who, cycle, committee, rec: cm.cid + '|' + cycleOf(r.py), what: `${lab}: beginning + income - expenses = ending balance`, ours: r2(r.begin + r.income - r.expenses), official: r2(r.end) });
      else checks.push({ who, cycle, committee, rec: cm.cid + '|' + cycleOf(r.py), what: `${lab}: summary of income and expenditures read`, ours: 0, official: 1 });
      // a section with no stated TOTAL line has no figure to check against
      for (const t of r.tables) if (t.total != null) checks.push({ who, cycle, committee, rec: cm.cid + '|' + cycleOf(r.py), what: `${lab}: itemized ${t.label} = stated TOTAL${r.separate ? ' (the report refers its itemization to a separately filed document)' : ''}`, ours: r2(t.items.reduce((a, x) => a + x.amount, 0)), official: r2(t.total) });
      prev = r;
    }
    // one record per cycle
    const cyc = new Map();
    for (const r of reps) { const c = cycleOf(r.py); if (c < FIRST_CYCLE) continue; (cyc.get(c) || cyc.set(c, []).get(c)).push(r); }
    // a cycle with only listed paper filings (no regular report) still gets its record
    for (const f of extra) { const c = cycleOf(f.py); if (c >= FIRST_CYCLE && !cyc.has(c) && !/^Statement of Organization/i.test(f.type)) cyc.set(c, []); }
    const orgs = [...fl, ...paper(cm)].filter(f => /^Statement of Organization/i.test(f.type)).map(f => f.filed).sort();
    for (const [c, rs] of [...cyc].sort((a, b) => a[0] - b[0])) {
      const others = extra.filter(f => cycleOf(f.py) === c);
      const end0 = rs.length ? rs[0].to : others.map(f => f.filed).sort()[0];
      const start = `${c}-01-01`, org = orgs.find(d => d >= start && d <= end0);
      const con = new Map(), pay = new Map();
      for (const r of rs) for (const t of r.tables) for (const x of t.items) {
        nItems++;
        if (t.dir === 'in') {
          let [name, , city] = x.cells; if (x.cells.length === 2 || t.label === 'Other income') city = '';
          if (t.label === 'Donated goods or services received' && x.cells.length === 2) { const m = /^(.*?),\s*(\d.*)$/.exec(x.cells[0]); name = m ? m[1] : x.cells[0]; city = m ? m[2] : ''; }
          if (t.label === 'Out-of-state or federal PACs') city = '';
          if (!name) name = x.cells.filter(Boolean).join(' ');
          const k = norm(name) + '|' + norm(city || '');
          const e = con.get(k) || [name, 0, 0, city || null, null]; e[1] = r2(e[1] + x.amount); e[2]++; con.set(k, e);
        } else if (t.dir === 'out') {
          const [a, b] = x.cells;
          const [payee, purpose] = t.label === 'Operational expenditures' ? [b || a, a] : [a, t.label + (b ? ': ' + b : '')];
          const k = norm(payee) + '|' + norm(purpose || '');
          const e = pay.get(k) || [payee, 0, 0, purpose || null]; e[1] = r2(e[1] + x.amount); e[2]++; pay.set(k, e);
        }
      }
      const contributors = [...con.values()].sort((a, b) => b[1] - a[1]);
      const last = rs[rs.length - 1] || { to: others.map(f => f.filed).sort().pop(), end: null };
      const num = v => v == null ? null : v;
      const sum = k => !rs.length || rs.some(r => r[k] == null) ? null : r2(rs.reduce((a, r) => a + r[k], 0));
      filers.push({
        rec: cm.cid + '|' + c, name: fname, office: p ? p.office : OFFICE(cm.type),
        district: p ? p.district : ((/\bDist(?:rict|\.)?\s*#?\s*(\d+[AB]?)\b/i.exec(cm.name) || [])[1] || null), party: p ? p.party : null, id: p ? p.id : null,
        committee: cm.name, cycle: cycleLabel(c), from: org && org > start ? org : start, to: last.to,
        raised: sum('income'), spent: sum('expenses'), cash: num(last.end),
        reports: rs.map(r => r.scanned ? `${r.key} (scanned image: ${r.url})` : r.key),
        scanned: others.length ? others.map(f => `${f.report}: ${f.url}`) : undefined,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: [...pay.values()].sort((a, b) => b[1] - a[1]),
        src: { url: `${SITE}Search/SearchResults.aspx?cid=${cm.cid}&rid=${cm.rid}`, label: `South Dakota Secretary of State campaign finance, ${cm.name}` },
      });
    }
  }
  const nPaper = all.reduce((a, cm) => a + paper(cm).length, 0);
  notes.push(`${nPaper} filings of these committees are paper or scanned-image uploads ("Uploaded/Paper Filings"); they are listed on their filer records with their links, and their figures and itemized contributors are not included in the totals and contributor lists. A cycle whose regular reports include one has no raised/spent total.`);
  console.log('committees', all.length, 'records', filers.length, 'linked', new Set(filers.filter(f => f.id).map(f => f.id)).size, 'items', nItems);
  L.write(ST, {
    authority: 'South Dakota Secretary of State, Campaign Finance',
    cycle: null,
    sources: [
      { label: 'South Dakota Secretary of State Campaign Finance Reporting System: committee search (all committee types, active and terminated) and filed disclosure reports', url: SITE + 'Search/Search.aspx' },
    ],
    filers, checks, notes,
  });
})();
