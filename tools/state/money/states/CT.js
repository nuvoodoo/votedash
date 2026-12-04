'use strict';
// Connecticut — State Elections Enforcement Commission (SEEC), eCRIS.
// Itemized receipts: eCRIS bulk download "Receipt Data for Candidate and Exploratory Committees", 2026 election year.
// Report totals: eCRIS Summary Totals Search (one row per filed report, latest version): beginning cash, total monetary
// receipts, expenses paid, ending cash, and the receipts breakdown (contributions from individuals, from other committees).
// raised/spent = sum of the stated per-report totals; cash = the latest report's stated closing balance.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'CT';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/CT.json';
const DL = 'https://seec.ct.gov/ecrisreporting/Data/eCrisDownloads/exportdatafiles/';
const RECEIPTS = DL + 'Receipts2026ElectionYearCandidateExploratoryCommittees.csv';
const DISB = DL + 'Disbursements2026ElectionYearCandidateExploratoryCommittees.csv';
const SUMMARY = 'https://seec.ct.gov/eCrisReporting/SearchingSummaryTotals.aspx';
const REPORT_BASE = 'https://seec.ct.gov/eCrisReporting/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const cents = v => { const n = L.num(String(v).replace(/[$()]/g, '')); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return Math.round(n * 100) * (/^\(.*\)$/.test(String(v).trim()) ? -1 : 1); };
const usd = c => c / 100;
const iso = d => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(d).trim()); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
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

// --- bulk itemized files --------------------------------------------------------------------------------------------
function table(url) {
  const r = L.csv(L.text(L.get(ST, url)));
  const h = r[0].map(s => s.trim());
  return r.slice(1).filter(x => x.length >= h.length - 1).map(x => Object.fromEntries(h.map((k, i) => [k, (x[i] || '').trim()])));
}

const OFFICE = { lower: 'State Representative', upper: 'State Senator', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Secretary of the State': 'Secretary of the State', 'Attorney General': 'Attorney General', Treasurer: 'State Treasurer', Comptroller: 'State Comptroller' };

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const rec = table(RECEIPTS), dis = table(DISB);
  // candidate committees in the 2026 election-year files
  const com = new Map();
  for (const x of [...rec, ...dis]) {
    if (x['Committee Type'] !== 'Candidate Committee') continue;
    const id = x['Committee ID'];
    if (!com.has(id)) com.set(id, { id, name: x['Committee'], first: x['Candidate First Name'], last: x['Candidate Last Name'], office: x['Office Sought'] || null, district: x['District'] || null });
    const c = com.get(id); if (!c.office && x['Office Sought']) c.office = x['Office Sought']; if (!c.district && x['District']) c.district = x['District'];
  }
  // The bulk file carries each filed version of a report separately, and an amendment carries only the items it adds,
  // so a report's itemized receipts are all versions' rows for that committee + report + period together.
  const repKey = (cid, event, from, to) => [cid, event, from, to].join('|');
  const byRep = new Map(); for (const x of rec) { const k = repKey(x['Committee ID'], x['Report Name'], iso(x['Period Start']), iso(x['Period End'])); (byRep.get(k) || byRep.set(k, []).get(k)).push(x); }

  const filers = [], checks = [], skipped = [];
  for (const p of roster) {
    const office = OFFICE[p.office];
    const last = norm(p.name).split(' ').pop();
    const first = norm(p.name).split(' ')[0];
    const cands = [...com.values()].filter(c => c.office === office && (office === 'State Representative' || office === 'State Senator' ? String(Number(c.district)) === String(Number(p.district)) : true) && norm(c.last).split(' ').includes(last));
    let pick = cands.length === 1 ? cands[0] : cands.filter(c => norm(c.first) === first);
    if (Array.isArray(pick)) pick = pick.length === 1 ? pick[0] : null;
    if (!pick) { skipped.push(`${p.name} (${p.office} ${p.district || ''}): ${cands.length ? cands.length + ' possible committees' : 'no 2026 candidate committee for this office/district'}`); continue; }

    const reps = summaryRows(summaryPage(pick.id, pick.name)).filter(r => r.cid === pick.id).sort((a, b) => (a.from || '').localeCompare(b.from || '') || (a.to || '').localeCompare(b.to || ''));
    if (!reps.length) { skipped.push(`${p.name}: committee ${pick.id} ${pick.name} has no reports in the Summary Totals Search`); continue; }
    const keys = new Set(reps.map(r => repKey(r.cid, r.event, r.from, r.to)));
    // checks: each report's itemized contributions from individuals (sections A+B) and from committees (C1) = the
    // report's stated lines; ending cash chains into the next report's beginning cash; beginning + receipts − expenses = ending
    for (const r of reps) {
      const rows = byRep.get(repKey(r.cid, r.event, r.from, r.to)) || [];
      const ind = rows.filter(x => ['A', 'B'].includes(x['Section Letter'])).reduce((s, x) => s + cents(x['Amount']), 0);
      const cmt = rows.filter(x => x['Section Letter'] === 'C1').reduce((s, x) => s + cents(x['Amount']), 0);
      checks.push({ who: p.id, what: `${r.event} ${r.to}: contributions from individuals (A+B rows) = stated line`, ours: usd(ind), official: usd(r.individuals) });
      checks.push({ who: p.id, what: `${r.event} ${r.to}: contributions from other committees (C1 rows) = stated line`, ours: usd(cmt), official: usd(r.committees) });
      checks.push({ who: p.id, what: `${r.event} ${r.to}: beginning + receipts − expenses = ending`, ours: usd(r.begin + r.receipts - r.expenses), official: usd(r.end) });
    }
    for (let i = 1; i < reps.length; i++) checks.push({ who: p.id, what: `${reps[i].event} ${reps[i].to}: beginning cash = prior report's ending cash`, ours: usd(reps[i].begin), official: usd(reps[i - 1].end) });

    const items = [...keys].flatMap(k => byRep.get(k) || []);
    const tot = new Map(), kinds = { individual: 0, committee: 0, self: 0 };
    for (const x of items) {
      const sec = x['Section Letter'], form = x['Form'];
      const kind = form === '30' ? { B: 'individual', C1: 'committee', E: 'self' }[sec] : { B: 'individual', C1: 'committee', H: 'self' }[sec];
      if (!kind) continue;
      const a = cents(x['Amount']); kinds[kind] += a;
      const n = x['Contributor Name'].replace(/\s+/g, ' ').trim(); tot.set(n, (tot.get(n) || 0) + a);
    }
    const last_ = reps[reps.length - 1];
    filers.push({
      name: [pick.first, pick.last].filter(Boolean).join(' ').replace(/\s+/g, ' '), office: pick.office, district: pick.district, party: p.party, committee: pick.name, id: p.id,
      from: reps[0].from, to: last_.to,
      raised: usd(reps.reduce((s, r) => s + r.receipts, 0)), spent: usd(reps.reduce((s, r) => s + r.expenses, 0)), cash: usd(last_.end),
      top: [...tot].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([n, a]) => [n, usd(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, usd(v)])),
      src: { url: last_.pdf || 'https://seec.ct.gov/Portal/eCRIS/eCrisSearch', label: `SEEC eCRIS — ${pick.name} (${last_.event}, ${last_.to})` },
    });
  }
  if (skipped.length) console.log('not matched / left out:\n  ' + skipped.join('\n  '));
  L.write(ST, {
    authority: 'Connecticut State Elections Enforcement Commission (eCRIS)',
    cycle: '2026 election',
    sources: [
      { label: 'SEEC eCRIS data downloads — 2026 election-year receipts, candidate and exploratory committees', url: RECEIPTS },
      { label: 'SEEC eCRIS data downloads — 2026 election-year disbursements, candidate and exploratory committees', url: DISB },
      { label: 'SEEC eCRIS Summary Totals Search', url: SUMMARY },
    ],
    filers, checks,
  });
}
main();
