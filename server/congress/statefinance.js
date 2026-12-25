'use strict';
// Campaign money from each state's own campaign finance disclosures (built by tools/state/money/run.js):
// state-finance.json (agency and sources per state, each officeholder's filer records) and state-finance/{XX}.json
// (every filer record of that state, with every contributor). /state/{xx}/money, /state/{xx}/money/{n}, the Campaign
// money section of an officeholder's page and the top fundraisers on a state hub.
const fs = require('fs');
const path = require('path');
const D = require('./data');
const H = require('./html');
const ST = require('./state');
const SP = require('./statepages');
const Q = require('./statedb');
const { esc, layout } = H;
// amounts as filed, to the cent ($1,250.50; whole dollars without cents); the hub's top-ten list keeps the short form ($1K)
const money = n => n == null || n === '' ? '' : typeof n !== 'number' ? esc(n) : (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const { S } = ST;

let F = { people: {}, states: {} }, DIR = null, DB = null;
// state-finance.json, its state-finance/ folder and state-finance.db (built from that folder by tools/state/sqlite.js) are read
// from the same place, the deployed code first: the per-state files hold byte offsets into each other, so a copy of the json on
// the data disk (refreshed nightly) must never pair with another build's folder
function load() {
  const f = [path.join(__dirname, 'data', 'state-finance.json'), path.join(D.dataDir, 'state-finance.json')].find(x => fs.existsSync(x) && fs.existsSync(path.join(path.dirname(x), 'state-finance')) && fs.existsSync(path.join(path.dirname(x), 'state-finance.db')));
  F = f ? JSON.parse(fs.readFileSync(f, 'utf8')) : { people: {}, states: {} };
  DIR = f ? path.join(path.dirname(f), 'state-finance') : null;
  DB = f ? path.join(path.dirname(f), 'state-finance.db') : null;
}
load();
// filer records are read from the database one page at a time
const rowOf = r => r ? JSON.parse(r.j) : null;
const filerAt = (st, i) => DB && Number.isInteger(i) && i >= 0 ? rowOf(Q.get(DB, 'SELECT j FROM filers WHERE st = ? AND i = ?', st, i)) : null;
const hasFilers = st => !!(DB && Q.get(DB, 'SELECT 1 x FROM filers WHERE st = ? LIMIT 1', st));
// every field of one filer beyond its totals: its own gzip member in {ST}.detail.gz (or part {ST}.detail.{n}.gz) at f.at = [offset, length, n]
function detail(st, f) {
  if (!f.at || !DIR) return {};
  const fd = fs.openSync(path.join(DIR, st + (f.at[2] ? `.detail.${f.at[2]}.gz` : '.detail.gz')), 'r');
  try { const b = Buffer.alloc(f.at[1]); fs.readSync(fd, b, 0, f.at[1], f.at[0]); return JSON.parse(require('zlib').gunzipSync(b).toString('utf8')); } finally { fs.closeSync(fd); }
}

const base = st => `/state/${st.toLowerCase()}`;
const titleCase = n => String(n).replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|[\s\-'(&/"])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (m, a) => 'Mc' + a.toUpperCase()).replace(/\b(Llc|Pac|Inc|Lp|Llp|Pc|Pllc|Usa|Afl|Cio|Seiu|Ibew|Uaw|Ufcw|Afscme|Nea|Aft|Ii|Iii|Iv)\b/g, s => s.toUpperCase());
// names filed in capitals are recased; names filed in mixed case are kept as filed
const nm = n => { const s = String(n || '').trim(); return s === s.toUpperCase() ? titleCase(s) : s; };
const day = iso => { const d = new Date(String(iso) + 'T12:00:00Z'); return iso && !isNaN(d) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''; };
const num = n => Number(n).toLocaleString('en-US');
const officeOf = (st, f) => /^(upper|lower|legislature)$/.test(f.office || '') ? ST.chamberName(st, f.office) : nm(f.office || f.type || '');
const KIND = { individual: 'Individuals', committee: 'PACs and committees', party: 'Party committees', self: 'The candidate', other: 'Other' };
const period = f => [f.cycle ? prose(f.cycle) : '', f.from && f.to ? `${day(f.from)} to ${day(f.to)}` : ''].filter(Boolean).join(', ');
const facts = f => [['Raised', f.raised], ['Spent', f.spent], ['Cash on hand', f.cash]].filter(([, v]) => v != null);
// a check's two sides are figures, dates or yes/no
const side = v => typeof v === 'number' ? num(v) : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? day(v) : esc(v == null ? '' : String(v));
const issues = f => f && f.issues && f.issues.length ? `<div class="tbl"><table class="mtable st-iss"><thead><tr><th>Check</th><th class="n">From the records</th><th class="n">As filed</th></tr></thead><tbody>${f.issues.map(x => `<tr><td>${prose(String(x.what).replace(/^\[filer \w+\]\s*/, ''))}</td><td class="n">${side(x.ours)}</td><td class="n">${side(x.official)}</td></tr>`).join('')}</tbody></table></div>` : '';

// ---------------- every other field the state's disclosures carry for a filer (its detail member) ----------------
const LABEL = {
  status: 'Status', filerId: 'Filer ID', filer_id: 'Filer ID', committeeId: 'Committee ID', cfid: 'Filer ID', regnum: 'Registration number', mecid: 'MEC ID',
  sboe: 'Board of Elections ID', campaign_id: 'Campaign ID', candidate_id: 'Candidate ID', acct: 'Account', org: 'Organization ID', code: 'Committee code', key: 'Filer ID',
  file: 'File number', committeeFilerIds: 'Committee filer IDs', type: 'Committee type', committee_type: 'Committee type', committeeType: 'Committee type', ctype: 'Committee type',
  filerType: 'Filer type', filer_type: 'Filer type', subtype: 'Subtype', entityKind: 'Filer type', kind: 'Kind', committeeStatus: 'Committee status', active: 'Status',
  basis: 'Totals from', totals_from: 'Totals from', asOf: 'Totals as of', cycleLabel: 'Cycle', current: 'Current committee', county: 'County', municipality: 'Municipality',
  jurisdiction: 'Jurisdiction', jur: 'Jurisdiction', location: 'Location', beginning: 'Cash at the start', contributions: 'Contributions',
  itemized_contributions: 'Itemized contributions', unitemized_monetary: 'Unitemized contributions', unitemized: 'Unitemized', over200: 'Contributions over $200',
  itemized_in_kind: 'Itemized in-kind contributions', inKind: 'In-kind contributions', in_kind: 'In-kind contributions', inkind: 'In-kind contributions',
  inkindTotal: 'In-kind contributions', itemized_receipts: 'Itemized receipts', other_receipts: 'Other receipts', otherReceipts: 'Other receipts', itemized_spent: 'Itemized spending',
  spentUnitemized: 'Unitemized spending', investments: 'Investments', loaned: 'Loans received', returned: 'Contributions returned', debts: 'Debts',
  debts_outstanding: 'Debts outstanding', debtsOwedBy: 'Debts owed by the committee', debtsOwedTo: 'Debts owed to the committee', ie: 'Independent expenditures',
  bme: 'Ballot measure expenditures', reports: 'Reports', reportsRead: 'Reports with figures', statements: 'Statements', statement: 'Statement', election: 'Election',
  elections: 'Elections', general: 'General election', primary: 'Primary election', candidacy: 'Candidacy', officeFiled: 'Office filed for', offices: 'Offices',
  otherOffices: 'Other offices', supports: 'Supports', linkedCandidates: 'Linked candidates', candidates: 'Candidates', ballot: 'Ballot measure', filed_as: 'Filed as',
  filedName: 'Filed as', financing: 'Public financing', system: 'Program', terminated: 'Terminated', exempt: 'Exempt', documents: 'Documents', received: 'Contributions received',
  // columns of report, filing and check rows
  name: 'Report', from: 'From', to: 'To', due: 'Due', filed: 'Filed', begin: 'Beginning balance', beg: 'Beginning balance', receipts: 'Receipts', spent: 'Spent',
  end: 'Ending balance', amended: 'Amended', termination: 'Termination', superseded: 'Superseded', supersededBy: 'Replaced by', paper: 'Paper filing', pdf: 'Scan',
  other: 'Filing', filing: 'Filing ID', form: 'Form', report: 'Report', keptLaterReport: 'Replaced by', url: 'Link', first: 'First', last: 'Last',
};
const MONEY = new Set(['beginning', 'contributions', 'itemized_contributions', 'unitemized_monetary', 'unitemized', 'over200', 'itemized_in_kind', 'inKind', 'in_kind', 'inkind',
  'inkindTotal', 'itemized_receipts', 'other_receipts', 'otherReceipts', 'itemized_spent', 'spentUnitemized', 'investments', 'loaned', 'returned', 'debts', 'debts_outstanding',
  'debtsOwedBy', 'debtsOwedTo', 'ie', 'bme', 'begin', 'beg', 'receipts', 'spent', 'end', 'expenditures', 'for', 'against']);
// fields shown elsewhere on the page, or bookkeeping of the build that the state does not publish
const SKIP = new Set(['id', 'src', 'top', 'kinds', 'local', 'note', 'rec', 'at', 'contributorsPartial', 'bulkOnOtherEntry', 'unmatched', 'contributors', 'payees', 'issues',
  'unread', 'why', 'notes', 'unreadable', 'scanPages', 'items', 'page', 'basis', 'totals_from']);
const label = k => LABEL[k] != null ? LABEL[k] : String(k).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^\w/, c => c.toUpperCase());
const URL_RE = /https?:\/\/[^\s)<>"]+/g;
// a string with links in it: each link becomes "Open" (the text around it is kept, its ISO dates written out)
const prose = t => esc(t).replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m, d) => day(d) || d);
const linkify = s => { s = String(s); let out = '', i = 0; for (const m of s.matchAll(URL_RE)) { out += prose(s.slice(i, m.index)) + `<a href="${esc(m[0])}" rel="noopener">Open</a>`; i = m.index + m[0].length; } return out + prose(s.slice(i)); };
const dateText = v => /^\d{4}-\d{2}-\d{2}$/.test(v) ? day(v) : /^\d{4}-\d{2}$/.test(v) ? new Date(v + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : esc(v);
// one value of field k, as text
function val(k, v, money_ = MONEY.has(k)) {
  if (v == null || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return money_ ? money(v) : num(v);
  if (typeof v === 'string') return /^\d{4}-\d{2}(-\d{2})?$/.test(v) ? dateText(v) : linkify(v);
  if (Array.isArray(v)) return v.map(x => val(k, x, money_)).filter(Boolean).join('; ');
  if (k === 'election' && v.date) return `${esc(titleCase(v.type || ''))} ${day(v.date)}`.trim();
  if (k === 'ballot') return [esc(v.measure || ''), esc(v.view || '')].filter(Boolean).join(', ');
  if (k === 'received') return [v.first && dateText(v.first), v.last && dateText(v.last)].filter(Boolean).join(' to ');
  if (k === 'pdf' || v.pdf) return v.pdf ? `${v.filed ? esc(v.filed) + ' ' : ''}<a href="${esc(v.pdf)}${v.page ? '#page=' + v.page : ''}" rel="noopener">Scan</a>` : esc(v.filed || '');
  return Object.entries(v).filter(([c, x]) => x != null && x !== '' && !SKIP.has(c)).map(([c, x]) => `${esc(LABEL[c] || c)} ${val(c, x, money_ || MONEY.has(c))}`).join('; ');
}
// positional rows: their columns per field and state, from each importer ('n' a name, '$' money, '#' a count, 'd' a date, 'u' a link, 't' text, 'x' not shown)
const INK5 = [['Contributor', 'n'], ['Amount', '$'], ['Gifts', '#'], ['Location', 't'], ['Employer / occupation', 't']];
const COLS = {
  inkind: { KS: [['Contributor', 'n'], ['Amount', '$'], ['Gifts', '#'], ['Address', 't'], ['Description', 't']], MA: INK5, MD: INK5, WV: INK5,
    SD: [['Contributor', 'n'], ['Amount', '$'], ['Gifts', '#'], ['Description', 't']] },
  loans: { GA: [['Lender', 'n'], ['Amount', '$'], ['', 'x'], ['Location', 't'], ['Type', 't'], ['Date', 'd']],
    KS: [['Name', 'n'], ['Amount or balance', '$'], ['', 'x'], ['Location', 't'], ['Description', 't'], ['Date', 'd']],
    OH: [['Lender', 'n'], ['Amount', '$'], ['Transaction', 't'], ['Date', 'd']],
    SD: [['Name', 'n'], ['Amount', '$'], ['Type', 't'], ['Report', 't'], ['Details', 't']],
    VA: [['Lender', 'n'], ['Date', 'd'], ['Amount', '$'], ['Transaction', 't'], ['Balance', '$'], ['Location', 't'], ['Co-borrower', 't']],
    WV: [['Lender', 'n'], ['Amount', '$'], ['Loans', '#'], ['Location', 't'], ['Repaid or forgiven', 't']] },
  debts: { PA: [['Owed to', 'n'], ['Amount', '$'], ['Date', 'd'], ['Location', 't'], ['Purpose', 't'], ['Report cycle', '#']],
    SD: [['Owed to', 'n'], ['Amount', '$'], ['Type', 't'], ['Report', 't']],
    VA: [['Owed to', 'n'], ['Date', 'd'], ['Amount', '$'], ['Purpose', 't'], ['Location', 't']],
    WV: [['Owed to', 'n'], ['Amount', '$'], ['Entries', '#'], ['Purpose', 't'], ['Paid', 't']] },
  ie: { SD: [['Filed by', 'n'], ['Amount', '$'], ['Candidates named', 't'], ['Description', 't'], ['Filed', 'd'], ['Statement', 'u']] },
  reports: { NC: [['Report', 't'], ['From', 'd'], ['To', 'd'], ['Document ID', 't'], ['Amended', 't']] },
  summary: { NC: [['Report', 't'], ['Line', 't'], ['This period', '$'], ['Cycle to date', '$']] },
  images: { NC: [['Document', 't'], ['Date', 'd'], ['Image', 'u']] },
  other: { GA: [['Name', 'n'], ['Amount', '$'], ['', 'x'], ['Location', 't'], ['Type', 't'], ['Date', 'd']],
    OH: [['Name', 'n'], ['Amount', '$'], ['Transaction', 't'], ['Date', 'd']] },
  rows: { KS:[['Name', 'n'], ['Amount', '$'], ['Location', 't'], ['Occupation or purpose', 't'], ['Date', 'd']] },
};
// a state whose rows are not described above: money in the second column, links, dates and counts by their look
const guess = rows => { const r0 = rows.find(r => Array.isArray(r)) || []; return r0.map((c, i) => typeof c === 'number' ? [i === 1 ? 'Amount' : '', i === 1 ? '$' : '#'] : /^https?:/.test(c || '') ? ['Link', 'u'] : /^\d{4}-\d{2}-\d{2}$/.test(c || '') ? ['Date', 'd'] : [i === 0 ? 'Name' : '', i === 0 ? 'n' : 't']); };
const cell = (t, c) => c == null || c === '' ? '' : t === '$' ? (typeof c === 'number' ? money(c) : esc(c)) : t === '#' ? (typeof c === 'number' ? num(c) : esc(c)) : t === 'd' ? dateText(String(c)) : t === 'u' ? `<a href="${esc(c)}" rel="noopener">Open</a>` : t === 'n' ? esc(nm(c)) : linkify(c);
function rowsTable(st, k, rows) {
  const cols = ((COLS[k] || {})[st] || guess(rows)).map((c, i) => [...c, i]).filter(c => c[1] !== 'x');
  const w = Math.max(...rows.map(r => r.length)); for (let i = cols.length ? cols[cols.length - 1][2] + 1 : 0; i < w; i++) cols.push(['', 't', i]);   // columns past the known ones still show
  return `<div class="tbl"><table class="mtable"><thead><tr>${cols.map(([l, t]) => `<th${t === '$' || t === '#' ? ' class="n"' : ''}>${esc(l)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(([, t, i]) => `<td${t === '$' || t === '#' ? ' class="n"' : ''}>${cell(t, r[i])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const ORDER = ['name', 'report', 'kind', 'form', 'filing', 'from', 'to', 'due', 'filed', 'received', 'begin', 'beg', 'receipts', 'spent', 'end', 'inkind', 'amended', 'termination', 'superseded', 'supersededBy', 'keptLaterReport', 'paper', 'other', 'pdf', 'url'];
const SCHED = { A: 'Contributions', B: 'In-kind contributions', C: 'Expenditures', D: 'Other transactions' };
function objTable(st, rows) {
  const keys = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(k => !SKIP.has(k) && rows.some(r => r[k] != null && r[k] !== ''));
  keys.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const td = (r, k) => k === 'rows' ? Object.entries(r.rows || {}).filter(([, v]) => v && v.length).map(([s, v]) => `<details><summary>${esc(SCHED[s] || s)} (${num(v.length)})</summary>${rowsTable(st, 'rows', v)}</details>`).join('')
    : k === 'pdf' ? (r.pdf ? `<a href="${esc(r.pdf)}${r.page ? '#page=' + r.page : ''}" rel="noopener">Scan</a>` : '') : val(k, r[k]);
  return `<div class="tbl"><table class="mtable"><thead><tr>${keys.map(k => `<th${MONEY.has(k) ? ' class="n"' : ''}>${esc(k === 'rows' ? 'Itemized rows' : label(k))}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${keys.map(k => `<td${MONEY.has(k) ? ' class="n"' : ''}>${td(r, k)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
// list fields with their own section, in page order
const SECTIONS = [['inkind', 'In-kind contributions'], ['loans', 'Loans'], ['debts', 'Debts'], ['ie', 'Independent expenditures'], ['reports', 'Reports'], ['filings', 'Filings'],
  ['images', 'Scanned filings'], ['scanned', 'Scanned filings'], ['summary', 'Report summaries'], ['unread', 'Other filings'], ['samePeriod', 'Reports replaced by a later report for the same period']];
const SEC = new Set(SECTIONS.map(s => s[0]));
function list(st, k, v) {
  if (v.every(x => Array.isArray(x))) return rowsTable(st, k, v);
  if (v.every(x => x && typeof x === 'object' && !Array.isArray(x))) return objTable(st, v);
  return `<ul class="st-docs">${v.map(x => `<li>${val(k, x)}</li>`).join('')}</ul>`;
}
// the filer's other figures and facts, as a definition list
function detailFacts(st, f, dt) {
  const rows = Object.entries(dt).filter(([k, v]) => !SKIP.has(k) && !(SEC.has(k) && Array.isArray(v)) && v != null && v !== '' && !(Array.isArray(v) && !v.length));
  if (f.type && nm(f.type) !== officeOf(st, f)) rows.unshift(['type', f.type]);
  return rows.length ? `<dl class="st-facts">${rows.map(([k, v]) => `<div><dt>${esc(label(k))}</dt><dd>${val(k, v)}</dd></div>`).join('')}</dl>` : '';
}
// the filer's own list sections
// GA and OH list interest, returns and repayments with their loans: only the loans go under "Loans"
const LOAN_TYPE = { GA: 4, OH: 2 };
function detailLists(st, dt) {
  let other = '';
  if (LOAN_TYPE[st] != null && Array.isArray(dt.loans)) {
    const isLoan = r => /loan/i.test(r[LOAN_TYPE[st]] || '') && !/payment/i.test(r[LOAN_TYPE[st]]);
    const rest = dt.loans.filter(r => !isLoan(r));
    if (rest.length) other = `<h2>Other transactions</h2>${rowsTable(st, 'other', rest)}`;
    dt = { ...dt, loans: dt.loans.filter(isLoan) };
  }
  return SECTIONS.filter(([k]) => Array.isArray(dt[k]) && dt[k].length).map(([k, h]) => `<h2>${esc(h)}</h2>${list(st, k, dt[k])}`).join('') + other;
}

// a filer's totals, who gave (kinds), its top contributors and its discrepancies; dt = its detail member
function summary(st, f, i, more, dt) {
  const kt = dt.kinds ? Object.values(dt.kinds).reduce((a, v) => a + (v || 0), 0) : 0;
  const kinds = kt ? Object.entries(dt.kinds).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]) : [];
  return `<h3>${esc(f.committee || f.name)}${f.cycle || f.from ? ` <small>${period(f)}</small>` : ''}</h3>
  ${facts(f).length ? `<ul class="st-fin">${facts(f).map(([l, v]) => `<li>${esc(l)} <b>${money(v)}</b></li>`).join('')}</ul>` : ''}
  ${kinds.length ? `<div class="poll"><ul class="poll-key">${kinds.map(([k, v]) => `<li>${esc(KIND[k] || k)} <b>${Math.round(v / kt * 100)}%</b></li>`).join('')}</ul></div>` : ''}
  ${dt.top && dt.top.length ? `<ol class="rank sm">${dt.top.map(([n, v]) => `<li><span>${esc(nm(n))}</span><b class="amt">${money(v)}</b></li>`).join('')}</ol>` : ''}
  ${issues(dt)}
  ${more ? `<p><a class="more" href="${base(st)}/money/${i}">${f.nc || f.np ? `All ${f.nc ? num(f.nc) + ' contributors' : ''}${f.nc && f.np ? ' and ' : ''}${f.np ? num(f.np) + ' payees' : ''}` : 'Every figure and filing'}</a></p>` : ''}`;
}
const srcLine = (st, src) => { const s = F.states[st] || {}; return `<p class="poll-src">Reports filed with ${src && src.url ? `<a href="${esc(src.url)}" rel="noopener">${esc(s.authority || 'the state')}</a>` : esc(s.authority || 'the state')}.</p>`; };

function record(p) {
  const e = p && F.people[p.id]; if (!e) return '';
  const mine = e.f.map(i => [filerAt(e.st, i), i]).filter(([f]) => f).map(([f, i]) => [f, i, detail(e.st, f)]);
  if (!mine.length) return '';
  return `<section class="sec" id="money"><h2>Campaign money</h2>${mine.map(([f, i, dt]) => summary(e.st, f, i, true, dt)).join('')}${srcLine(e.st, mine[0][2].src)}</section>`;
}

function hubSection(st) {
  const g = S.byState[st]; if (!g) return '';
  if (!DB) return '';
  // each officeholder's latest record with a total (the first in file order), the ten largest
  const rows = Q.all(DB, `SELECT f.j FROM filers f JOIN (SELECT pid, MIN(i) mi FROM filers WHERE st = ? AND pid IS NOT NULL AND raised IS NOT NULL GROUP BY pid) m ON f.st = ? AND f.i = m.mi ORDER BY f.raised DESC, f.i LIMIT 10`, st, st).map(r => [rowOf(r)]);
  if (!rows.length) return '';
  return `<section id="money" class="sec"><h2><a href="${base(st)}/money">Campaign money</a></h2><ol class="rank">${rows.map(([f]) => { const p = S.byId.get(f.id); return `<li>${p ? `<a href="${SP.shref(p)}">${esc(p.name)}</a>` : esc(nm(f.name))} <small>${period(f)}</small><b class="amt">${H.money(f.raised)}</b></li>`; }).join('')}</ol><p><a class="more" href="${base(st)}/money">Every filer</a></p></section>`;
}

// every filer record of the state
function page(st, q) {
  const name = D.STATES[st]; if (!name || !hasFilers(st)) return null;
  const cycles = Q.all(DB, 'SELECT DISTINCT cycle FROM filers WHERE st = ? AND cycle IS NOT NULL', st).map(r => r.cycle).filter(Boolean).sort((a, b) => b.localeCompare(a));
  const cy = cycles.includes(q.get('cycle')) ? q.get('cycle') : null;
  const text = (q.get('q') || '').trim(), terms = D.norm(text).split(' ').filter(Boolean);
  // a term matches a filer's name, committee, office or district (srch), or the name of the officeholder it belongs to
  const w = ['st = ?'], a = [st];
  if (cy) { w.push('cycle = ?'); a.push(cy); }
  for (const t of terms) { w.push('(instr(srch, ?) > 0 OR pid IN (SELECT value FROM json_each(?)))'); a.push(t, JSON.stringify(S.people.filter(p => D.norm(p.name).includes(t)).map(p => p.id))); }
  const where = w.join(' AND '), count = Q.get(DB, `SELECT COUNT(*) n FROM filers WHERE ${where}`, ...a).n;
  const path = `${base(st)}/money`;
  const qs = (k, v) => { const p = new URLSearchParams(q); if (v == null) p.delete(k); else p.set(k, v); if (k !== 'page') p.delete('page'); const s = p.toString(); return path + (s ? '?' + s : ''); };
  const per = 100, pages = Math.max(1, Math.ceil(count / per)), pg = Math.min(Math.max(1, +q.get('page') || 1), pages);
  const rows = Q.all(DB, `SELECT i, j FROM filers WHERE ${where} ORDER BY i LIMIT ? OFFSET ?`, ...a, per, (pg - 1) * per).map(r => [rowOf(r), r.i]);
  const pager = pages > 1 ? `<nav class="pager" aria-label="Pages">${pg > 1 ? `<a href="${qs('page', pg - 1 > 1 ? pg - 1 : null)}">Previous</a>` : '<span></span>'}<span>Page ${num(pg)} of ${num(pages)}</span>${pg < pages ? `<a href="${qs('page', pg + 1)}">Next</a>` : '<span></span>'}</nav>` : '';
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a></p><h1>${esc(name)} campaign money</h1>
  <form class="st-find" action="${path}" method="get" role="search">${cy ? `<input type="hidden" name="cycle" value="${esc(cy)}">` : ''}<label class="vh" for="mq">Search filers</label><input id="mq" name="q" type="search" value="${esc(text)}" placeholder="Candidate, committee, office or district"><button class="btn">Search</button></form>
  ${cycles.length > 1 ? `<div class="filters"><div class="seg sm" role="group" aria-label="Cycle"><a href="${qs('cycle', null)}" aria-pressed="${!cy}">All</a>${cycles.map(c => `<a href="${qs('cycle', c)}" aria-pressed="${c === cy}">${esc(c)}</a>`).join('')}</div></div>` : ''}
  <p class="sub">${num(count)} filer record${count === 1 ? '' : 's'}, latest first.</p>
  ${count ? `<div class="tbl"><table class="mtable"><thead><tr><th>Filer</th><th>Office</th><th>Period</th><th class="n">Raised</th><th class="n">Spent</th><th class="n">Cash on hand</th></tr></thead><tbody>${rows.map(([f, i]) => { const p = f.id && S.byId.get(f.id);
    return `<tr><td><a href="${base(st)}/money/${i}">${esc(p ? p.name : nm(f.name))}</a>${f.ni ? ' <small>discrepancy</small>' : ''}</td><td>${esc(officeOf(st, f))}${f.district ? ' ' + esc(f.district) : ''}</td><td>${period(f)}</td><td class="n">${f.raised != null ? money(f.raised) : ''}</td><td class="n">${f.spent != null ? money(f.spent) : ''}</td><td class="n">${f.cash != null ? money(f.cash) : ''}</td></tr>`; }).join('')}</tbody></table></div>` : ''}${pager}
  ${srcLine(st)}${(F.states[st].sources || []).length ? `<p class="sub">Data: ${F.states[st].sources.map(x => `<a href="${esc(x.url)}" rel="noopener">${esc(x.label)}</a>`).join(', ')}.</p>` : ''}</div>`;
  return layout({ title: `${name} campaign money`, desc: `Every campaign committee's receipts, spending and cash on hand in ${name}, from the state's campaign finance disclosures.`, path: `${base(st)}/money`, body, active: '/states', sub: SP.sub(st, 'money') });
}

// one filer record: totals, every contributor and payee
function filer(st, n, q) {
  const name = D.STATES[st], f = /^\d+$/.test(n) ? filerAt(st, +n) : null; if (!name || !f) return null;
  const p = f.id && S.byId.get(f.id), who = p ? p.name : nm(f.name), dt = detail(st, f);
  // the largest committees name hundreds of thousands of people: a thousand rows to a page
  const paged = (all, key, anchor) => {
    const per = 1000, pages = Math.ceil(all.length / per), pg = Math.min(Math.max(1, Math.floor(+q.get(key)) || 1), pages);
    const to = v => { const u = new URLSearchParams(q); if (v > 1) u.set(key, v); else u.delete(key); const s = u.toString(); return `${base(st)}/money/${n}${s ? '?' + esc(s) : ''}#${anchor}`; };
    return [all.slice((pg - 1) * per, pg * per), pages > 1 ? `<nav class="pager" aria-label="Pages">${pg > 1 ? `<a href="${to(pg - 1)}">Previous</a>` : '<span></span>'}<span>Page ${num(pg)} of ${num(pages)}</span>${pg < pages ? `<a href="${to(pg + 1)}">Next</a>` : '<span></span>'}</nav>` : ''];
  };
  const [cons, consNav] = paged(dt.contributors || [], 'cp', 'contributors'), [pays, paysNav] = paged(dt.payees || [], 'sp', 'spending');
  const body = `<div class="wrap"><p class="crumb"><a href="${base(st)}">${esc(name)}</a> / <a href="${base(st)}/money">Campaign money</a></p><h1>${p ? `<a href="${SP.shref(p)}">${esc(who)}</a>` : esc(who)}</h1>
  <p class="sub">${esc(officeOf(st, f))}${f.district ? ' ' + esc(f.district) : ''}${f.party ? ` · ${esc(f.party)}` : ''}</p>
  ${summary(st, f, +n, false, dt)}
  ${detailFacts(st, f, dt)}
  ${dt.contributors ? `<h2 id="contributors">Contributors</h2><div class="tbl"><table class="mtable"><thead><tr><th>Contributor</th><th>Location</th><th>Employer / occupation</th><th class="n">Gifts</th><th class="n">Total</th></tr></thead><tbody>${cons.map(c =>`<tr><td>${esc(nm(c[0]))}</td><td>${esc(c[3] || '')}</td><td>${esc(c[4] || '')}</td><td class="n">${c[2] != null ? num(c[2]) : ''}</td><td class="n">${money(c[1])}</td></tr>`).join('')}</tbody></table></div>${consNav}` : ''}
  ${dt.payees ? `<h2 id="spending">Spending</h2><div class="tbl"><table class="mtable"><thead><tr><th>Paid to</th><th>Purpose</th><th class="n">Payments</th><th class="n">Total</th></tr></thead><tbody>${pays.map(c =>`<tr><td>${esc(nm(c[0]))}</td><td>${esc(c[3] || '')}</td><td class="n">${c[2] != null ? num(c[2]) : ''}</td><td class="n">${money(c[1])}</td></tr>`).join('')}</tbody></table></div>${paysNav}` : ''}
  ${detailLists(st, dt)}
  ${srcLine(st, dt.src)}</div>`;
  return layout({ title: `${who}: campaign money`, desc: `${who}'s campaign contributions and spending from ${name}'s campaign finance disclosures.`, path: `${base(st)}/money/${n}`, body, active: '/states', sub: SP.sub(st, 'money') });
}

const has = st => !!F.states[st];
module.exports = { load, record, hubSection, page, filer, has };
