'use strict';
// Connecticut — State Elections Enforcement Commission (SEEC), eCRIS.
// Itemized receipts and disbursements: eCRIS data downloads "Receipts/Disbursements {year} Election Year — Candidate and
// Exploratory Committees", every election year 2016–2026 (odd years carry special elections).
// Report totals: eCRIS Summary Totals Search (one row per filed report, latest version): beginning cash, total monetary
// receipts, expenses paid, ending cash, and the receipts breakdown (contributions from individuals, from other committees).
// One filer record per candidate committee for a state office; Connecticut registers a candidate committee for one
// election, so the cycle is that election year. raised/spent = sum of the stated per-report totals; cash = the latest
// report's stated ending balance.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'CT';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/CT.json';
const DL = 'https://seec.ct.gov/ecrisreporting/Data/eCrisDownloads/exportdatafiles/';
const LIST = 'https://seec.ct.gov/Portal/eCRIS/CurPreYears';
const SUMMARY = 'https://seec.ct.gov/eCrisReporting/SearchingSummaryTotals.aspx';
const REPORT_BASE = 'https://seec.ct.gov/eCrisReporting/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SETS = [
  { tail: 'ElectionYearCandidateExploratoryCommittees', cyc: y => `${y} election`, desc: 'election-year candidate and exploratory committees', cal: false },
  { tail: 'CalendarYearPartyPACCommittees', cyc: y => `${y} calendar year`, desc: 'calendar-year party, PAC and other committees', cal: true },
];
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const STATE_OFFICES = new Set(['State Representative', 'State Senator', 'Governor', 'Lieutenant Governor', 'Attorney General', 'Secretary of the State', 'State Treasurer', 'State Comptroller', 'Judge of Probate']);

// a few bulk-file rows state the amount as "N/A": kept as filed, counted as 0 in sums, and reported in notes
const NA = [];
const cents = v => { const s = String(v).trim(); if (s === '') return 0; if (/^n\/a$/i.test(s)) return 0; const n = L.num(s.replace(/[$()]/g, '').replace(/\.+$/, '')); if (!Number.isFinite(n)) { NA.push(`an amount filed as "${s}"`); return 0; } return Math.round(n * 100) * (/^\(.*\)$/.test(s) ? -1 : 1); };
const usd = c => c / 100;
const iso = d => { if (typeof d === 'number') { const t = new Date(Math.round((d - 25569) * 864e5)); return t.toISOString().slice(0, 10); } const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(d).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const decode = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

// --- eCRIS Summary Totals Search (ASP.NET postback form), one cached result page per committee -------------------
const SUMDIR = path.join(L.RAW, ST, 'summary');
function summaryPage(cid, committeeName) {
  const f = path.join(SUMDIR, cid + '.html');
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(SUMDIR, { recursive: true });
  const cj = path.join(SUMDIR, '_cookies.txt'), bf = path.join(SUMDIR, '_body.txt');
  if (fs.existsSync(cj)) fs.unlinkSync(cj);
  const curl = a => execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '120', '-A', UA, '-c', cj, '-b', cj, ...a], { maxBuffer: 1 << 28, windowsHide: true }).toString();
  const hidden = h => Object.fromEntries([...h.matchAll(/<input type="hidden" name="([^"]+)"[^>]*value="([^"]*)"/g)].map(m => [m[1], decode(m[2])]));
  const post = (h, extra) => { fs.writeFileSync(bf, Object.entries({ ...hidden(h), ...extra }).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')); return curl(['-H', 'Content-Type: application/x-www-form-urlencoded', '--data-binary', '@' + bf, SUMMARY]); };
  let h = curl([SUMMARY]);
  h = post(h, { 'ctl00$ucSearchMenu1$rblPageRange': 'C', 'ctl00$ContentPlaceHolder1$txtCommittee': committeeName, 'ctl00$ContentPlaceHolder1$rblCommitteeType': 'All', 'ctl00$ContentPlaceHolder1$rblShowHistory': '0', 'ctl00$ContentPlaceHolder1$lstNoOfRecords': '200', 'ctl00$ContentPlaceHolder1$btnSearch': 'Search' });
  let all = h;
  for (let i = 0; i < 20 && /id="ctl00_ContentPlaceHolder1_cmdNext"(?![^>]*disabled)/.test(h); i++) { h = post(h, { 'ctl00$ContentPlaceHolder1$cmdNext.x': '5', 'ctl00$ContentPlaceHolder1$cmdNext.y': '5' }); all += '\n<!--PAGE-->\n' + h; }
  fs.writeFileSync(f, all);
  return all;
}
function summaryRows(html) {
  const out = [];
  for (const g of html.matchAll(/id="ctl00_ContentPlaceHolder1_gvSearchResult"[\s\S]*?<\/table>/g)) {
    for (const tr of g[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const td = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => decode(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim());
      if (td.length < 25 || !/^\d+$/.test(td[0])) continue;
      const pdf = (/href="(Data\/Attachment\/[^"]+)"/.exec(tr[1]) || [])[1];
      out.push({ cid: td[0], rid: td[1], individuals: cents(td[3]), committees: cents(td[4]), committee: td[10], event: td[11], begin: cents(td[12]), receipts: cents(td[13]), expenses: cents(td[14]), end: cents(td[15]), submitted: iso(td[17]), from: iso(td[18]), to: iso(td[19]), type: td[20], status: td[21], pdf: pdf ? REPORT_BASE + pdf.replace(/ /g, '%20') : null });
    }
  }
  return out;
}

// --- bulk itemized files (CSV where published, otherwise the Excel file) -----------------------------------------------
function listed() { return L.text(L.get(ST, LIST, 'CurPreYears.html')); }
// Some CSVs from the agency contain rows delimited by tabs instead of commas (same columns), and in 2016 one row is split
// across two lines (tab-delimited start, then comma-delimited remainder after a stray quote). Rewrite them as ordinary CSV
// rows so no filed record is lost.
const q = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
let FIXED = 0;
const SHORT = [];
function repairTabRows(t) {
  if (!t.includes('\t')) return t;
  const lines = t.split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if ((ln.match(/\t/g) || []).length < 8) { out.push(ln); continue; }
    let f = ln.split('\t');
    if (/^",?$/.test(f[f.length - 1]) && i + 1 < lines.length) { f = f.slice(0, -1).concat(lines[++i].split(',')); }
    FIXED++;
    out.push(f.map(q).join(','));
  }
  return out.join('\n');
}
function bulk(kind, y, tail) {
  const page = listed();
  const base = `${kind}${y}${tail}`;
  const csvUrl = (new RegExp(`https?://[^"]*${base}\\.csv`, 'i').exec(page) || [])[0];
  const xUrl = (new RegExp(`https?://[^"]*${base}\\.xlsx?`, 'i').exec(page) || [])[0];
  if (csvUrl) {
    const r = L.csv(repairTabRows(L.text(L.get(ST, csvUrl))));
    const h = r[0].map(s => s.trim());
    return { url: csvUrl, rows: r.slice(1).filter(x => { if (x.length >= h.length - 1) return true; if (x.join('').trim()) SHORT.push(`${csvUrl.split('/').pop()}: ${x.join(',').slice(0, 200)}`); return false; }).map(x => Object.fromEntries(h.map((k, i) => [k, sp(x[i])]))) };
  }
  if (xUrl) {
    const sheets = L.xlsx(L.get(ST, xUrl));
    const r = Object.values(sheets)[0]; const h = r[0].map(s => sp(s));
    return { url: xUrl, rows: r.slice(1).map(x => Object.fromEntries(h.map((k, i) => [k, typeof x[i] === 'number' && /Date|Period/.test(k) ? x[i] : sp(x[i])]))) };
  }
  return null;
}

const ROSTER_OFFICE = { lower: 'State Representative', upper: 'State Senator', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Secretary of the State': 'Secretary of the State', 'Attorney General': 'Attorney General', Treasurer: 'State Treasurer', Comptroller: 'State Comptroller' };

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const link = c => {
    const last = norm(c.last).split(' ');
    const hits = roster.filter(p => ROSTER_OFFICE[p.office] === c.office && (!/^State (Representative|Senator)$/.test(c.office) || String(Number(c.district)) === String(Number(p.district))) && last.includes(norm(p.name).split(' ').pop()));
    const strict = hits.length === 1 ? hits : hits.filter(p => norm(p.name).split(' ')[0] === norm(c.first).split(' ')[0]);
    return strict.length === 1 ? strict[0].id : null;
  };
  const filers = [], checks = [], notes = [], sources = [{ label: 'SEEC eCRIS Summary Totals Search', url: SUMMARY }];
  const seen = new Set();
  let nrows = 0;
  for (const set of SETS) for (const y of YEARS) {
    const R = bulk('Receipts', y, set.tail), D = bulk('Disbursements', y, set.tail);
    if (!R) { notes.push(`${y}: no ${set.desc} receipts file listed on ${LIST}`); continue; }
    sources.push({ label: `SEEC eCRIS data download — ${y} ${set.desc} receipts`, url: R.url });
    if (D) sources.push({ label: `SEEC eCRIS data download — ${y} ${set.desc} disbursements`, url: D.url });
    const rec = R.rows, dis = D ? D.rows : [];
    const com = new Map(); // every committee in the file, whatever its type
    const recBy = new Map(), disById = new Map();
    for (const x of rec) (recBy.get(x['Committee ID']) || recBy.set(x['Committee ID'], []).get(x['Committee ID'])).push(x);
    for (const x of dis) (disById.get(x['Committee ID']) || disById.set(x['Committee ID'], []).get(x['Committee ID'])).push(x);
    for (const x of [...rec, ...dis]) {
      const id = x['Committee ID'];
      if (!com.has(id)) com.set(id, { id, name: x['Committee'], type: x['Committee Type'], first: x['Candidate First Name'], last: x['Candidate Last Name'], office: x['Office Sought'] || null, district: x['District'] || null });
      const c = com.get(id); if (!c.office && x['Office Sought']) c.office = x['Office Sought']; if (!c.district && x['District']) c.district = x['District'];
    }
    // The bulk file carries each filed version of a report separately, and an amendment carries only the items it adds,
    // so a report's itemized rows are all versions' rows for that committee + report + period together.
    const repKey = (cid, event, from, to) => [cid, event, from, to].join('|');
    const byRep = new Map(); for (const x of rec) { const k = repKey(x['Committee ID'], x['Report Name'], iso(x['Period Start']), iso(x['Period End'])); (byRep.get(k) || byRep.set(k, []).get(k)).push(x); }
    const disBy = new Map(); for (const x of dis) { const k = repKey(x['Committee ID'], x['Report Name'], iso(x['Period Start']), iso(x['Period End'])); (disBy.get(k) || disBy.set(k, []).get(k)).push(x); }
    for (const c of com.values()) {
      const sk = set.cal ? c.id + '|' + y : c.id;
      if (seen.has(sk)) continue;
      seen.add(sk);
      // office: the office sought for a candidate committee; for every other committee the committee type as the agency names it
      if (c.type !== 'Candidate Committee') c.office = c.type === 'Exploratory Committee' ? (c.office || 'Exploratory Committee') : c.type;
      const id = link(c);
      const name = [c.first, c.last].filter(Boolean).join(' ').replace(/\s+/g, ' ') || c.name;
      const who = id || name, recNo = filers.length;
      const tag0 = `${set.cyc(y)}, ${c.name}`;
      const reps = summaryRows(summaryPage(c.id, c.name)).filter(r => r.cid === c.id && (!set.cal || (r.to || '').slice(0, 4) === String(y))).sort((a, b) => (a.from || '').localeCompare(b.from || '') || (a.to || '').localeCompare(b.to || ''));
      const keys = reps.map(r => repKey(r.cid, r.event, r.from, r.to));
      for (const r of reps) {
        const rows = byRep.get(repKey(r.cid, r.event, r.from, r.to)) || [];
        const ind = rows.filter(x => ['A', 'B'].includes(x['Section Letter'])).reduce((s, x) => s + cents(x['Amount']), 0);
        const cmt = rows.filter(x => x['Section Letter'] === 'C1').reduce((s, x) => s + cents(x['Amount']), 0);
        checks.push({ who, rec: recNo, what: `${tag0}, ${r.event} ${r.to}: contributions from individuals (A+B rows) = stated line`, ours: usd(ind), official: usd(r.individuals) });
        checks.push({ who, rec: recNo, what: `${tag0}, ${r.event} ${r.to}: contributions from other committees (C1 rows) = stated line`, ours: usd(cmt), official: usd(r.committees) });
        checks.push({ who, rec: recNo, what: `${tag0}, ${r.event} ${r.to}: beginning + receipts − expenses = ending`, ours: usd(r.begin + r.receipts - r.expenses), official: usd(r.end) });
      }
      for (let i = 1; i < reps.length; i++) checks.push({ who, rec: recNo, what: `${tag0}, ${reps[i].event} ${reps[i].to}: beginning cash = prior report's ending cash`, ours: usd(reps[i].begin), official: usd(reps[i - 1].end) });
      if (!reps.length) notes.push(`${c.name} (${c.id}, ${y}): no reports in the Summary Totals Search; itemized records only`);
      // every receipt row of the committee in this election-year file (all reports), as filed
      const items = recBy.get(c.id) || [];
      const cm = new Map(), kinds = { individual: 0, committee: 0, self: 0, other: 0 };
      for (const x of items) {
        const nm = sp(x['Contributor Name']), place = [sp(x['City']), sp(x['State'])].filter(Boolean).join(', ');
        if (/^n\/a$/i.test(String(x['Amount']).trim())) NA.push(`${c.name} (${y}): receipt from ${nm}`);
        const e = cm.get(nm + '|' + place) || [nm, 0, 0, place, '']; e[1] += cents(x['Amount']); e[2]++;
        const eo = [sp(x['Employer']), sp(x['Occupation'])].filter(Boolean).join(' / '); if (eo) e[4] = eo;
        cm.set(nm + '|' + place, e);
        const sec = x['Section Letter'], form = x['Form'];
        const cand = c.type === 'Candidate Committee' || c.type === 'Exploratory Committee';
        const kind = (!cand ? { B: 'individual', C1: 'committee' } : String(form) === '30' ? { B: 'individual', C1: 'committee', E: 'self' } : { B: 'individual', C1: 'committee', H: 'self' })[sec] || 'other';
        kinds[kind] += cents(x['Amount']);
      }
      nrows += items.length;
      const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
      const pm = new Map();
      for (const x of disById.get(c.id) || []) { const nm = sp(x['Payee']); if (/^n\/a$/i.test(String(x['Amount']).trim())) NA.push(`${c.name} (${y}): payment to ${nm}`); const e = pm.get(nm) || [nm, 0, 0, sp(x['Purpose of Expenditure'])]; e[1] += cents(x['Amount']); e[2]++; pm.set(nm, e); }
      const payees = [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3]]);
      const last = reps[reps.length - 1];
      const itemFrom = items.map(x => iso(x['Period Start'])).filter(Boolean).sort()[0] || null, itemTo = items.map(x => iso(x['Period End'])).filter(Boolean).sort().pop() || null;
      filers.push({
        rec: recNo, name, office: c.office, district: c.district ? (Number.isFinite(Number(c.district)) ? String(Number(c.district)) : c.district) : null, party: null, committee: c.name, committeeId: c.id, committeeType: c.type, id, cycle: set.cyc(y),
        from: reps.length ? reps[0].from : itemFrom, to: last ? last.to : itemTo,
        raised: reps.length ? usd(reps.reduce((s, r) => s + r.receipts, 0)) : null, spent: reps.length ? usd(reps.reduce((s, r) => s + r.expenses, 0)) : null, cash: last ? usd(last.end) : null,
        reports: reps.length,
        top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
        kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, usd(v)])),
        src: { url: (last && last.pdf) || 'https://seec.ct.gov/Portal/eCRIS/eCrisSearch', label: `SEEC eCRIS — ${c.name}${last ? ` (${last.event}, ${last.to})` : ''}` },
      });
      if (filers.length % 200 === 0) console.log('filers', filers.length);
    }
  }
  console.log('contributor rows', nrows, 'tab rows repaired', FIXED, 'unreadable short rows', SHORT.length);
  for (const s of SHORT) notes.push(`Row in the agency's file could not be split into columns, shown here as filed — ${s}`);
  for (const s of NA) notes.push(s.startsWith('an amount') ? `${s} (counted as 0 in sums)` : `${s}: amount filed as "N/A" (shown, counted as 0 in sums)`);
  L.write(ST, {
    authority: 'Connecticut State Elections Enforcement Commission (eCRIS)',
    cycle: 'Every year 2016–2026: candidate and exploratory committees by election year; party, PAC and every other committee type by calendar year',
    sources, filers, checks, notes,
  });
}
main();
