'use strict';
// South Dakota: Secretary of State, Campaign Finance Reporting (sdcfr.sdsos.gov). The public committee search lists
// active committees with their candidate; each committee's page lists its filed reports, and each report is the filed
// Campaign Finance Disclosure Report (PDF) with itemized contributions by section, each section's stated TOTAL, and the
// SUMMARY OF INCOME AND EXPENDITURES (beginning balance, total income, total expenses, ending balance).
// Report periods are the Secretary of State's: Year-End = through Dec 31; 2026 Pre-Primary = through May 13, 2026;
// 2026 Pre-General = through Oct 14, 2026; each report starts the day after the committee's previous report.
// Checks per report: each section's itemized contributions = the section's stated TOTAL; beginning + income - expenses
// = ending balance; and each report's ending balance = the next report's beginning balance (from the 2024 Year-End on).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'SD';
const SITE = 'https://sdcfr.sdsos.gov/';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0';
const START = '2025-01-01';
// Secretary of State reporting calendar (sdsos.gov campaign finance "Important Dates")
const END = { 'Pre-Primary 2026': '2026-05-13', 'Pre-General 2026': '2026-10-14', 'Year End 2025': '2025-12-31', 'Year End 2024': '2024-12-31', 'Year End 2026': '2026-12-31' };
const CALENDAR = 'https://sdsos.gov/elections-voting/campaign-finance/important-dates.aspx';

const r2 = n => Math.round(n * 100) / 100;
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const money = s => { const neg = /\(|-/.test(s); const n = Number(String(s).replace(/[^\d.]/g, '')); return neg ? -n : n; };
const AMT = /(-?\(?\$\s*-?[\d,]*\.\d\d\)?)\s*$/;
const next = d => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);

let ck = '';
function jar(r) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); ck = [...m.values()].join('; '); }
const form = h => { const o = {}; for (const m of h.matchAll(/<input[^>]*>/g)) { const t = m[0]; const n = (/name="([^"]+)"/.exec(t) || [])[1]; if (!n) continue; const ty = (/type="([^"]+)"/.exec(t) || [])[1]; if (/submit|button|image|checkbox|radio/.test(ty)) continue; o[n] = ((/value="([^"]*)"/.exec(t) || [])[1] || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"'); } return o; };
async function req(url, body, bin) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, body ? { method: 'POST', headers: { 'User-Agent': UA, Cookie: ck, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) } : { headers: { 'User-Agent': UA, Cookie: ck } });
      jar(r); if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      return bin ? Buffer.from(await r.arrayBuffer()) : await r.text();
    } catch (e) { if (i > 3) throw e; await new Promise(s => setTimeout(s, 3000 * (i + 1))); }
  }
}
function cached(name) { const f = path.join(DIR, name); return { f, ok: fs.existsSync(f) && fs.statSync(f).size > 0 }; }

// active committees (search by type: all types, status Active, one page of up to 1000 rows)
async function committees() {
  const c = cached('committees.html');
  if (!c.ok) {
    const U = SITE + 'Search/Search.aspx';
    let h = await req(U);
    h = await req(U, { ...form(h), __EVENTTARGET: 'ctl00$MainContent$rblCommittee$1', __EVENTARGUMENT: '', 'ctl00$MainContent$rblCommittee': 'Other' });
    h = await req(U, { ...form(h), __EVENTTARGET: '', __EVENTARGUMENT: '', 'ctl00$MainContent$rblCommittee': 'Other', 'ctl00$MainContent$btnSearchCommType': 'Search' });
    h = await req(U, { ...form(h), __EVENTTARGET: 'ctl00$MainContent$rgSearchCommType', __EVENTARGUMENT: 'FireCommand:ctl00$MainContent$rgSearchCommType$ctl00;PageSize;1000', 'ctl00$MainContent$rblCommittee': 'Other' });
    fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(c.f, h);
  }
  const h = fs.readFileSync(c.f, 'utf8');
  const rows = [...h.matchAll(/<tr class="rg(?:Alt)?Row"[\s\S]*?<\/tr>/g)].map(m => {
    const td = [...m[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g, '').replace(/&nbsp;|\u00c2|\u00a0/g, ' ').replace(/&amp;/g, '&').trim());
    const l = /cid=(\d+)&rid=(\d+)/.exec(m[0]);
    return { cid: l[1], rid: l[2], name: td[0], type: td[1], cand: td[2], status: td[7] };
  });
  // the whole list must be on this one page
  if (!/\\"PageSize\\":1000,\\"PageCount\\":1,/.test(h) || !rows.length || rows.length >= 1000) throw new Error(`committee list not on one page (${rows.length} rows)`);
  return rows;
}
async function filings(cm) {
  const c = cached(`committee-${cm.cid}.html`);
  if (!c.ok) fs.writeFileSync(c.f, await req(`${SITE}Search/SearchResults.aspx?cid=${cm.cid}&rid=${cm.rid}`));
  const h = fs.readFileSync(c.f, 'utf8'); const s = h.slice(h.indexOf('Committee Filings'));
  return [...s.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(m => {
    const doc = (/DocumentID=(\d+)/.exec(m[0]) || [])[1];
    const t = m[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const d = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
    return doc && d ? { doc, type: t.slice(0, d.index).trim(), filed: `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}` } : null;
  }).filter(Boolean);
}
async function report(doc) {
  const f = path.join(DIR, 'pdf', doc + '.pdf');
  if (!fs.existsSync(f)) {
    const b = await req(`${SITE}Document.aspx?DocumentID=${doc}&type=doc`, null, true);
    if (b.slice(0, 5).toString() !== '%PDF-') throw new Error('not a PDF: ' + doc);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b);
  }
  const lines = execFileSync('pdftotext', ['-table', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 }).split(/\r?\n/);
  const flat = s => s.replace(/\s+/g, ' ').trim();
  const stated = re => { const l = lines.find(x => re.test(flat(x))); const m = l && AMT.exec(l); return m ? money(m[1]) : null; };
  // itemized sections: header row (name column, then "Mailing Address"), entries ending in an amount, then the TOTAL row
  const SECTIONS = [
    ['Individuals', /^Contributor Name\b/, /^TOTAL of all Itemized Direct Contributions from Individuals/],
    ['Entities', /^Entity name\b/, /^TOTAL of all Itemized Direct Contributions from Entities/],
    ['Political Parties', /^Political Party name\b/, /^TOTAL of all Itemized Direct Contributions from Political Parties/],
    ['In-State PACs', /^In-State PAC name\b/, /^TOTAL of all Itemized Direct Contributions from In-State Political Action Committees/],
    ['Out-of-State or Federal PACs', /^Out-of-State or Federal\b/, /^TOTAL of all Itemized Direct contributions from Out-of-State or Federal Political Action Committees/i],
    ['Ballot Question Committees', /^Ballot Question Committee Name\b/, /^TOTAL of all Itemized Direct Contributions from Ballot Question Committees/],
    ['Candidate Committees', /^Candidate Committee name\b/, /^TOTAL of all Itemized Direct Contributions from Candidate Committees/],
  ];
  const sections = [];
  for (const [label, head, tot] of SECTIONS) {
    const hi = lines.findIndex(x => head.test(flat(x)));
    if (hi < 0) { sections.push({ label, missing: true }); continue; }
    const col = lines[hi].indexOf('Mailing');
    const items = []; let total = null;
    for (let i = hi + 1; i < lines.length; i++) {
      const l = lines[i], fl = flat(l);
      if (tot.test(fl)) { const m = AMT.exec(l); total = m ? money(m[1]) : null; break; }
      if (!fl || /^(PAC Name|Code\)|\d+)$/.test(fl) || head.test(fl)) continue;
      const m = AMT.exec(l);
      const name = flat(l.slice(0, col > 0 ? col : 0));
      if (m) items.push({ name, amount: money(m[1]) });
      else if (items.length && name && !flat(l.slice(col))) items[items.length - 1].name += ' ' + name; // wrapped name
    }
    sections.push({ label, items: items.filter(x => x.name || x.amount), total });
  }
  return {
    begin: stated(/^Beginning Balance\b/), income: stated(/^TOTAL of Income\b/), expenses: stated(/^TOTAL of Expenses\b/), end: stated(/^ENDING BALANCE\b/), sections,
  };
}

const WANT = {
  upper: 'Legislative Committee - SD Senate', lower: 'Legislative Committee - SD House of Representatives',
  Governor: 'Statewide Candidate Committee - Governor', 'Attorney General': 'Statewide Candidate Committee - Attorney General',
  'Secretary of State': 'Statewide Candidate Committee - Secretary of State', 'Lieutenant Governor': 'Statewide Candidate Committee - Lt. Governor',
  'State Auditor': 'Statewide Candidate Committee - State Auditor', 'State Treasurer': 'Statewide Candidate Committee - State Treasurer',
  'Commissioner of School and Public Lands': 'Statewide Candidate Committee - Commissioner of School and Public Lands',
  'Public Utilities Commissioner': 'Statewide Candidate Committee - Public Utilities Commissioner',
};

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const all = await committees();
  const notes = [], filers = [], checks = [];
  for (const p of roster) {
    const want = WANT[p.office]; if (!want) { notes.push(`${p.name}: office ${p.office} not mapped`); continue; }
    const t = norm(p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ');
    // agency candidate with the same last name and the same first name (or the roster name in the committee's own
    // name, e.g. James Halverson / "Jim Halverson for House"), on a candidate committee for that office; a legislator
    // keeps one legislative committee whichever chamber it now names, and one running statewide files under that office
    const same = c => { const a = norm(c.cand).split(' '); return a[a.length - 1] === t[t.length - 1] && (a.includes(t[0]) || (' ' + norm(c.name) + ' ').includes(' ' + t.join(' ') + ' ')); };
    const legis = p.office === 'upper' || p.office === 'lower';
    let hits = all.filter(c => c.cand.trim() && same(c) && (legis ? /^Legislative Committee/.test(c.type) : c.type === want));
    if (!hits.length && legis) hits = all.filter(c => c.cand.trim() && same(c) && /^Statewide Candidate Committee/.test(c.type));
    if (hits.length !== 1) { const same = all.filter(c => norm(c.cand).split(' ').pop() === t[t.length - 1]); notes.push(`${p.name}: ${hits.length ? 'more than one committee' : 'no committee'}${same.length ? ' (same last name: ' + same.map(c => `${c.cand} / ${c.name} / ${c.type}`).join('; ') + ')' : ''}`); continue; }
    const cm = hits[0];
    const fl = await filings(cm);
    // disclosure reports with their Secretary of State period end; supplemental statements repeat later reports' items
    const reps = [];
    let bad = null;
    for (const f of fl) {
      if (/^(Statement of Organization|Supplemental Statement)/i.test(f.type)) continue;
      const yr = +f.filed.slice(0, 4), m = +f.filed.slice(5, 7);
      const key = /^Year[- ]End$/i.test(f.type) ? `Year End ${m <= 6 ? yr - 1 : yr}` : `${f.type} ${yr}`;
      if (!END[key]) { if (yr >= 2025) bad = `report type "${f.type}" filed ${f.filed} has no known period`; continue; }
      reps.push({ ...f, key, to: END[key] });
    }
    if (bad) { notes.push(`${p.name}: ${bad}; left out`); continue; }
    const dup = reps.find((r, i) => reps.findIndex(x => x.key === r.key) !== i);
    if (dup) { notes.push(`${p.name}: two filings for ${dup.key}; left out`); continue; }
    reps.sort((a, b) => a.to < b.to ? -1 : 1);
    const cur = reps.filter(r => r.to >= START);
    if (!cur.length) { notes.push(`${p.name}: no 2025-26 report`); continue; }
    const prev = reps.filter(r => r.to < START).pop();
    // the period starts the day after the previous report (2024 Year-End), or with a committee organized since
    const orgs = fl.filter(f => /^Statement of Organization/i.test(f.type)).map(f => f.filed).sort();
    let from;
    if (prev && prev.key === 'Year End 2024') from = START;
    else if (!prev && orgs[0] >= START) from = orgs[0];
    else { notes.push(`${p.name}: report before the period is ${prev ? prev.key : 'missing'}; left out`); continue; }
    const chain = prev ? [prev, ...cur] : cur;
    for (const r of chain) Object.assign(r, await report(r.doc));
    if (chain.some(r => [r.begin, r.income, r.expenses, r.end].some(v => v == null))) { notes.push(`${p.name}: a report's summary could not be read; left out`); continue; }
    if (!prev) checks.push({ who: p.id, what: `${cur[0].key}: new committee beginning balance = 0`, ours: 0, official: r2(cur[0].begin) });
    for (const [i, r] of chain.entries()) {
      if (i) checks.push({ who: p.id, what: `${chain[i - 1].key} ending balance = ${r.key} beginning balance`, ours: r2(chain[i - 1].end), official: r2(r.begin) });
      if (r === prev) continue;
      checks.push({ who: p.id, what: `${r.key}: beginning + income - expenses = ending balance`, ours: r2(r.begin + r.income - r.expenses), official: r2(r.end) });
      for (const s of r.sections) {
        if (s.missing) { checks.push({ who: p.id, what: `${r.key}: section ${s.label} found`, ours: 0, official: 1 }); continue; }
        checks.push({ who: p.id, what: `${r.key}: itemized ${s.label} = stated TOTAL`, ours: r2(s.items.reduce((a, x) => a + x.amount, 0)), official: s.total == null ? null : r2(s.total) });
      }
    }
    const tot = new Map();
    for (const r of cur) for (const s of r.sections) for (const x of s.items || []) {
      if (!x.name) continue; const k = norm(x.name); const e = tot.get(k) || [x.name, 0]; e[1] += x.amount; tot.set(k, e);
    }
    filers.push({
      name: p.name, office: p.office, district: p.district, party: p.party, id: p.id, committee: cm.name, from, to: cur[cur.length - 1].to,
      raised: r2(cur.reduce((a, r) => a + r.income, 0)), spent: r2(cur.reduce((a, r) => a + r.expenses, 0)), cash: r2(cur[cur.length - 1].end),
      top: [...tot.values()].map(([n, v]) => [n, r2(v)]).sort((a, b) => b[1] - a[1]).slice(0, 10),
      src: { url: `${SITE}Search/SearchResults.aspx?cid=${cm.cid}&rid=${cm.rid}`, label: `SD Secretary of State campaign finance, ${cm.name}` },
    });
  }
  console.log(notes.join('\n'));
  L.write(ST, {
    authority: 'South Dakota Secretary of State, Campaign Finance',
    cycle: '2025–26',
    sources: [
      { label: 'SD Secretary of State Campaign Finance Reporting: committee search and filed disclosure reports', url: SITE + 'Search/Search.aspx' },
      { label: 'SD Secretary of State: campaign finance reporting periods', url: CALENDAR },
    ],
    filers, checks,
  });
})();
