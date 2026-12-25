'use strict';
// Tennessee: Registry of Election Finance, Online Campaign Finance (apps.tn.gov/tncamp), public search.
// Candidates are listed by election and office (Search Candidates: name, party, office, district, election year); each
// candidate's report list gives every report with the election it was filed for; each report's public page states the
// beginning balance, every itemized contribution (name, address, occupation, employer) and expenditure (vendor,
// purpose), the unitemized amounts, TOTAL CONTRIBUTIONS, TOTAL RECEIPTS, TOTAL EXPENDITURES, TOTAL DISBURSEMENTS,
// ENDING BALANCE and the in-kind totals.
// Offices: every office in the Search Candidates form: Governor, Senate, House, the appellate courts (Supreme Court, Court of
// Appeals, Court of Criminal Appeals) and the judicial-district offices (District Attorney, Public Defender, Circuit, Criminal,
// Chancery and Probate Court; local: true).
// Elections 2016 on. One filer record per candidate per election (the Registry's own grouping of reports).
// PACs: Search Candidates & PACs, Find PACs, lists every PAC and party committee (names beginning A-Z, 0-9); each one's report list
// names the year of every report; one filer record per PAC per report year 2016 on (office/type = Political Action Committee).
// Referendum (single-measure) committees: published by the Registry on tn.gov as PDF reports (TN-ref.js): one record per committee
// per year with the cover-page totals of every report.
// Checks per report: beginning balance + TOTAL RECEIPTS - TOTAL DISBURSEMENTS = ENDING BALANCE; unitemized + itemized
// monetary contributions = TOTAL CONTRIBUTIONS; unitemized + itemized expenditures + loan payments + obligation
// payments = TOTAL EXPENDITURES; unitemized + itemized in-kind = TOTAL IN-KIND CONTRIBUTIONS; each report's ending
// balance = the next report's beginning balance.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const L = require('../lib');

const ST = 'TN';
const partyName = c => ({ D: 'Democratic', R: 'Republican', I: 'Independent' })[c] || c;
const B = 'https://apps.tn.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const OFFICES = { 2: 'Governor', 3: 'upper', 4: 'lower', 5: 'Court of Appeals', 6: 'Court of Criminal Appeals', 7: 'Supreme Court', 8: 'District Attorney', 9: 'Public Defender', 10: 'Circuit Court', 11: 'Criminal Court', 12: 'Chancery Court', 13: 'Probate Court' };
// judicial-district offices filed in the same system outside the statewide, legislative and appellate offices
const LOCAL_OFFICES = new Set(['District Attorney', 'Public Defender', 'Circuit Court', 'Criminal Court', 'Chancery Court', 'Probate Court']);
const PAC_LABEL = 'Political Action Committee';
const REF = require('./TN-ref');
const FIRST_YEAR = 2016;
const THIS_YEAR = new Date().getFullYear();

const r2 = n => Math.round(n * 100) / 100;
const clean = s => String(s == null ? '' : s).replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const amt = s => { s = clean(s); if (!s) return null; const neg = /^\(.*\)$|^-/.test(s); const v = L.num(s.replace(/[()$,\-\s]/g, '')); return neg ? -v : v; };
const mdy = s => { const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };

// --- public search sessions (no login; the report pages need the session cookie the search sets). The server keeps
// page state in the session (a report page fetched while another request runs in the same session can come back with
// parts of the other report), so every concurrent worker has a session of its own.
const G = { ck: '' };
function jar(r, S) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(S.ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); S.ck = [...m.values()].join('; '); }
// TN_BUDGET_MS stops a run after that many milliseconds (exit code 3); run the same command again to continue from the cache
const BUDGET = +process.env.TN_BUDGET_MS || 0, T0 = Date.now();
async function req(u, body, S = G) {
  if (BUDGET && Date.now() - T0 > BUDGET) { console.log('TN: time budget for this run reached; run the same command again to continue'); process.exit(3); }
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(B + u, body ? { method: 'POST', headers: { 'User-Agent': UA, Cookie: S.ck, 'Content-Type': 'application/x-www-form-urlencoded' }, body, redirect: 'manual' } : { headers: { 'User-Agent': UA, Cookie: S.ck }, redirect: 'manual' });
      jar(r, S);
      if (r.status >= 300 && r.status < 400) { await r.text(); return req(r.headers.get('location').replace(B, ''), null, S); }
      if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`);
      return await r.text();
    } catch (e) { if (i > 5) throw e; await new Promise(s => setTimeout(s, 4000 * (i + 1))); }
  }
}
const searchBody = (office, year) => new URLSearchParams({ searchType: 'candidate', name: '', officeSelection: office, districtSelection: '', electionYearSelection: year, partySelection: '', nameField: 'true', partyField: 'true', officeField: 'true', districtField: 'true', primaryField: 'true', generalField: 'true', electionYearField: 'true', _continue: 'Continue' }).toString();
async function openSession(S) { S.ck = ''; await req('/tncamp/public/cpsearch.htm', null, S); await req('/tncamp/public/cpsearch.htm', searchBody('3', '230'), S); }
async function candidates(office, year) {
  await req('/tncamp/public/cpsearch.htm');
  const h = await req('/tncamp/public/cpsearch.htm', searchBody(office, year));
  if (/Please provide/.test(h)) throw new Error('candidate search refused');
  // results come 50 to a page
  const banner = (/<span class="pagebanner">([^<]+)/.exec(h) || [])[1] || '';
  const total = +((/([\d,]+) results found/.exec(banner) || [])[1] || '0').replace(/,/g, '');
  const pages = [h];
  if (/displaying \d+ to \d+/.test(banner)) for (let pg = 2; pg <= Math.ceil(total / 50); pg++) pages.push(await req('/tncamp/public/cpresults.htm?d-1341904-p=' + pg));
  const tb = pages.map(x => (/<table[^>]*id="results"[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/.exec(x) || [])[1] || '').join('');
  const out = [...tb.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => {
    const td = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1]);
    const id = (/replist\.htm\?id=(\d+)/.exec(m[1]) || [])[1];
    return { cid: id, name: clean(td[0]), party: clean(td[1]), officeName: clean(td[2]), district: clean(td[3]), primary: clean(td[4]), general: clean(td[5]), year: clean(td[6]) };
  }).filter(x => x.cid);
  if (total && out.length !== total) throw new Error(`candidate search returned ${out.length} of ${total}`);
  return out;
}
// PACs: the search matches names (and committee affiliation) by their first characters; every first character is searched
async function pacList() {
  const rows = new Map();
  const parse = h => [...h.matchAll(/<tr class="(?:odd|even)">([\s\S]*?)<\/tr>/g)].map(m => {
    const td = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1]);
    return { cid: (/replist\.htm\?id=(\d+)/.exec(td[td.length - 1] || '') || [])[1], name: clean(td[0]), contact: clean((td[1] || '').replace(/<br\s*\/?>/g, ', ')), affiliation: clean(td[2]), created: mdy(clean(td[3])), closed: mdy(clean(td[4])) };
  }).filter(x => x.cid);
  for (const ch of [''].concat('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split(''))) {
    await req('/tncamp/public/cpsearch.htm');
    const body = new URLSearchParams({ searchType: 'pac', name: ch, officeSelection: '', districtSelection: '', electionYearSelection: '', partySelection: '', nameField: 'true', contactField: 'true', committeeField: 'true', createdField: 'true', closedField: 'true', _continue: 'Continue' }).toString();
    const h = await req('/tncamp/public/cpsearch.htm', body);
    const banner = (/<span class="pagebanner">([^<]+)/.exec(h) || [])[1] || '';
    const total = /^One result/i.test(banner.trim()) ? 1 : +((/([\d,]+) results found/.exec(banner) || [])[1] || '0').replace(/,/g, '');
    const pages = [h];
    if (/displaying \d+ to \d+/.test(banner)) for (let pg = 2; pg <= Math.ceil(total / 50); pg++) pages.push(await req('/tncamp/public/cpresults.htm?d-1341904-p=' + pg));
    const got = pages.flatMap(parse);
    if (got.length !== total) throw new Error(`PAC search ${ch}: ${got.length} of ${total}`);
    for (const x of got) if (!rows.has(x.cid)) rows.set(x.cid, x);
  }
  return [...rows.values()];
}
const cached = async (name, fn, fresh) => {
  const f = path.join(DIR, name);
  // a list fetched in the last 12 hours is current enough (a run continued after a time budget does not fetch it again)
  if (fs.existsSync(f) && fs.statSync(f).size > 0 && (!fresh || Date.now() - fs.statSync(f).mtimeMs < 43200e3)) return fs.readFileSync(f, 'utf8');
  const v = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); return v;
};
const isReport = h => /ENDING BALANCE/.test(h) && /Beginning Balance/.test(h);
// report pages are kept gzipped (about 12,000 of them, ~100 KB each)
// a report page is accepted only when its heading names the report's submission date from the report list
const reportOk = (h, r) => isReport(h) && (!r || !r.submitted || clean((/<h1>([\s\S]*?)<\/h1>/.exec(h) || [])[1]).includes('submitted on ' + r.submitted.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1')));
async function reportPage(id, r, fresh, S) {
  const f = path.join(DIR, 'report', id + '.html.gz');
  if (!fresh && fs.existsSync(f) && fs.statSync(f).size > 0) return zlib.gunzipSync(fs.readFileSync(f)).toString('utf8');
  if (!S.ck) await openSession(S);
  for (let i = 0; ; i++) {
    const h = await req('/tncamp/search/pub/report_full.htm?reportId=' + id, null, S);
    if (reportOk(h, r)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, zlib.gzipSync(h)); return h; }
    // the Registry answers some reports only with its own error page ("An unexpected error occurred"): reported as such
    if (i > 3 && /An unexpected error occurred/.test(h)) return null;
    if (i > 3) throw new Error('report page not returned ' + id);
    await openSession(S);
  }
}

// position of a report in time from its name: year, then its place in that year
const PERIOD = [[/^1st Quarter/, 1], [/Mid Year Supplemental/, 2], [/^2nd Quarter/, 2], [/^Pre-Primary/, 3], [/^Post-Primary/, 3.5], [/^3rd Quarter/, 4], [/^Pre-General/, 5], [/^Post-General/, 5.5], [/^4th Quarter/, 6], [/Year End Supplemental/, 6]];
function periodKey(name) { const y = /(\d{4})\s*$/.exec(name), p = PERIOD.find(([re]) => re.test(name)); return y && p ? +y[1] * 10 + p[1] : null; }

// ---- report page parsing
function value(h, label) {
  const i = h.indexOf(label); if (i < 0) return null;
  const m = /text-right[^>]*>\s*(?:<strong>)?\s*([^<]*?)\s*(?:<\/strong>)?\s*<\/div>/.exec(h.slice(i, i + 800));
  return m ? amt(m[1]) : null;
}
function rows(seg) {
  const tb = (/<tbody>([\s\S]*?)<\/tbody>/.exec(seg) || [])[1] || '';
  return [...tb.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1]));
}
const between = (h, a, b) => { const i = h.indexOf(a); if (i < 0) return ''; const j = h.indexOf(b, i + a.length); return h.slice(i, j < 0 ? undefined : j); };
function party(td) { // "NAME <br/> address <br/> CITY , ST 12345 <br/> occupation <br/> employer"
  const lines = td.split(/<br\s*\/?>/i).map(clean).filter(Boolean);
  const ci = lines.findIndex((l, k) => k > 0 && /,\s*[A-Z]{2}\s+\d{5}/.test(l));
  const place = ci > 0 ? lines[ci].replace(/\s+,/g, ',').replace(/\s+\d{5}(-\d{4})?$/, '') : '';
  const job = ci > 0 ? lines.slice(ci + 1).join(' / ') : '';
  return { name: lines[0] || '', place, job };
}
function parse(h) {
  const title = clean((/<h1>([\s\S]*?)<\/h1>/.exec(h) || [])[1]);
  const v = {
    title,
    begin: value(h, '>Beginning Balance</label>'),
    unitem: value(h, 'Monetary Contributions, Unitemized'), contribs: value(h, 'TOTAL CONTRIBUTIONS'), receipts: value(h, 'TOTAL RECEIPTS'),
    expUnitem: value(h, 'Expenditures, Unitemized'), loanPay: value(h, 'Loan Payments'), oblPay: value(h, 'Obligation Payments'),
    expenditures: value(h, 'TOTAL EXPENDITURES'), disb: value(h, 'TOTAL DISBURSEMENTS'), end: value(h, 'ENDING BALANCE'),
    totalInkind: value(h, 'TOTAL IN-KIND CONTRIBUTIONS'),
  };
  // unitemized expenditures are stated either as one amount or as a table of amounts by purpose
  if (v.expUnitem == null) { const t = between(between(h, 'Expenditures, Unitemized', 'Expenditures, Itemized'), '<table', '</table>'); if (t) v.expUnitem = r2(rows(t).reduce((s, td) => s + (amt(td[1]) || 0), 0)); }
  // loan and obligation payments are stated either as one amount or as a table of payments (source, payment)
  for (const [k, a, z] of [['loanPay', 'Loan Payments', 'Obligation Payments'], ['oblPay', 'Obligation Payments', 'TOTAL EXPENDITURES']]) if (v[k] == null) { const t = between(between(h, a, z), '<table', '</table>'); if (t) v[k] = r2(rows(t).reduce((s, td) => s + (amt(td[1]) || 0), 0)); }
  const ink = between(h, 'In-Kind Contributions are not included', 'TOTAL IN-KIND CONTRIBUTIONS');
  v.inkUnitem = value(ink, '> Unitemized') ?? value(ink, 'Unitemized');
  const money = s => amt(s);
  // columns differ between candidate and PAC reports: each table's own headings place them
  const itemized = seg => {
    const t = between(seg, '<table', '</table>'), th = [...t.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(x => clean(x[1]));
    return rows(t).map(td => {
      if (th.indexOf('Amount') < 0) throw new Error('itemized table without an Amount column: ' + th.join('|'));
      return { ...party(td[0]), purpose: clean(td[th.indexOf('Purpose')]), amount: money(td[th.indexOf('Amount')]) };
    });
  };
  v.items = itemized(between(h, 'Monetary Contributions, Itemized', 'TOTAL CONTRIBUTIONS'));
  v.inkind = itemized(ink);
  v.paid = itemized(between(h, 'Expenditures, Itemized', 'Loan Payments'));
  return v;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  // election year codes from the search form (each regular and special election has its own code)
  const form = await req('/tncamp/public/cpsearch.htm');
  const sel = (/id="electionYearSelection"[\s\S]*?<\/select>/.exec(form) || [''])[0];
  const years = [...sel.matchAll(/<option value="(\d+)"[^>]*>\s*([\s\S]*?)\s*<\/option>/g)].map(m => ({ code: m[1], label: clean(m[2]), year: +(/\d{4}/.exec(m[2]) || [0])[0] })).filter(y => y.year >= FIRST_YEAR);
  console.log('elections', years.map(y => y.label).join('; '));

  const cands = [];
  for (const y of years) for (const [code, office] of Object.entries(OFFICES)) {
    const list = JSON.parse(await cached(`cand/${y.code}-${code}.json`, async () => JSON.stringify(await candidates(code, y.code)), y.year >= THIS_YEAR - 1));
    for (const c of list) cands.push({ ...c, office, election: y.label, eyear: y.year });
  }
  console.log('candidacies', cands.length);

  // each candidate's report list (one list per candidate id, all elections)
  const lists = new Map();
  // every PAC and party committee the search lists (searched afresh each run)
  const pacs = JSON.parse(await cached('pac/list.json', async () => JSON.stringify(await pacList()), true));
  const pacByCid = new Map(pacs.map(p => [p.cid, p]));
  console.log('PACs', pacs.length);
  const ids = [...new Set(cands.map(c => c.cid).concat(pacs.map(p => p.cid)))];
  const many = async (items, fn, n = 6) => { const q = items.slice(); let k = 0; await Promise.all(Array.from({ length: n }, async () => { const S = { ck: '' }; while (q.length) { await fn(q.shift(), S); if (++k % 500 === 0) console.log(k, '/', items.length); } })); };
  await many(ids, async (id, S) => {
    const c = cands.find(x => x.cid === id) || pacByCid.get(id);
    const pc = pacByCid.get(id);
    const fresh = cands.some(x => x.cid === id && x.eyear >= THIS_YEAR - 2) || (!!pc && (!pc.closed || +pc.closed.slice(0, 4) >= THIS_YEAR - 2));
    // the report list comes 50 to a page: every page, kept as one JSON list
    const list = JSON.parse(await cached(`replist/${id}.json`, async () => {
      const all = [];
      for (let pg = 1; ; pg++) {
        const h = await req(`/tncamp/public/replist.htm?id=${id}&owner=${encodeURIComponent(c.name)}${pg > 1 ? '&d-1341904-p=' + pg : ''}`, null, S);
        const banner = (/<span class="pagebanner">([^<]+)/.exec(h) || [])[1] || '';
        all.push(...rows(between(h, 'id="results"', '</table>')).map(td => ({ election: clean(td[0]), id: (/reportId=(\d+)/.exec(td[1]) || [])[1], name: clean(td[1]), amended: clean(td[2]) === 'Y', submitted: mdy(clean(td[3])) })).filter(r => r.id));
        const m = /([\d,]+) results found, displaying \d+ to (\d+)/.exec(banner);
        if (!m || +m[2] >= +m[1].replace(/,/g, '')) { const tot = +((/([\d,]+) results found/.exec(banner) || [])[1] || '0').replace(/,/g, ''); if (tot && all.length !== tot) throw new Error(`report list ${id}: ${all.length} of ${tot}`); break; }
      }
      return JSON.stringify(all);
    }, fresh));
    lists.set(id, list);
  });
  if (process.env.MONEY_DRY) { const n = new Set(cands.flatMap(c => (lists.get(c.cid) || []).filter(r => +r.election === c.eyear).map(r => r.id))); console.log('reports needed', n.size); return; }

  // one filer record per candidate per election year: a candidacy row (office, district, party) and the reports the
  // Registry files under that election. A person in two races in one year (a special and a regular election) shares
  // that year's reports: both candidacies are kept and the reports go to each.
  const groups = new Map();
  for (const c of cands) { const k = c.cid + '|' + c.eyear + '|' + c.office + '|' + c.district; if (!groups.has(k)) groups.set(k, { ...c, elections: new Set([c.election]) }); else groups.get(k).elections.add(c.election); }
  const all = [...groups.values()];
  for (const g of all) { g.reports = (lists.get(g.cid) || []).filter(r => +r.election === g.eyear); if (LOCAL_OFFICES.has(g.office)) g.local = true; }
  // PACs: reports carry no election; a PAC's record for a year holds the reports whose names state that year
  let undated = 0;
  for (const p of pacs) {
    const byYear = new Map();
    for (const r of lists.get(p.cid) || []) { const y = +((/(\d{4})\s*$/.exec(r.name) || [])[1] || 0); if (!y) { undated++; continue; } if (y >= FIRST_YEAR) { if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(r); } }
    for (const [y, reports] of byYear) all.push({ cid: p.cid, name: p.name, office: PAC_LABEL, officeName: PAC_LABEL, district: '', party: '', primary: '', general: '', eyear: y, elections: new Set([String(y)]), pac: true, reports });
  }
  console.log('PAC reports with no year in the name', undated);
  let need = [...new Set(all.flatMap(g => g.reports.map(r => r.id)))];
  if (process.env.MONEY_SAMPLE) { need = need.slice(0, +process.env.MONEY_SAMPLE); const s = new Set(need); for (const g of all) g.reports = g.reports.filter(r => s.has(r.id)); }
  console.log('filer records', all.length, 'reports', need.length);
  const parsed = new Map();
  const byId = new Map([...lists.values()].flat().map(x => [x.id, x]));
  await many(need, async (id, S) => { const h = await reportPage(id, byId.get(id), !!process.env.MONEY_FRESH, S); parsed.set(id, h == null ? null : parse(h)); });

  const filers = [], allChecks = [], notes = [];
  for (const g of all) {
    const district = /^\d+$/.test(g.district) ? String(+g.district) : (g.district || null);
    // officeholder link: same office and seat, same last name, roster first name = the filed first name
    const [last, rest = ''] = g.name.split(/\s*,\s*(?=[^,]+$)/).length === 2 ? g.name.split(/\s*,\s*(?=[^,]+$)/) : [g.name, ''];
    const lastN = norm(last.replace(/,?\s*(JR|SR|II|III|IV)\.?$/i, '')).split(' ').pop(), firstN = norm(rest).split(' ');
    const hits = roster.filter(p => {
      if (p.office !== g.office) return false;
      if (g.office !== 'Governor' && String(p.district) !== String(district)) return false;
      const t = norm(p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ');
      return t[t.length - 1] === lastN && firstN.includes(t[0]);
    });
    const p = hits.length === 1 ? hits[0] : null;
    const tagOf = r => `[report ${r.id}] ${r.name}`;
    const who = p ? p.id : g.name, cycle = [...g.elections].join(' / ');
    const rec = filers.length; // the index this record gets
    const checks = { push: c => allChecks.push({ ...c, cycle, committee: g.name, rec }) }; // a check belongs to this record only
    for (const r of g.reports) if (parsed.get(r.id) === null) notes.push(`${g.name} ${tagOf(r)} (submitted ${r.submitted}): the Registry's report page returns its error page ("An unexpected error occurred"), so this report's figures are not included`);
    // balance chain in period order, from the period the report's name states (an amendment is filed long after its
    // period, so submission dates do not order them); where a name states no position in the year ("Supplemental 2017"),
    // the Registry's own list order is kept
    const reps = g.reports.filter(r => parsed.get(r.id)).map(r => ({ ...r, v: parsed.get(r.id) }));
    // special elections (the Registry labels them "2023 (HOUSE 51)") run their own calendar (e.g. a Pre-Primary before the
    // 2nd Quarter): their reports go in submission order
    const special = [...g.elections].every(e => /\(/.test(e));
    if (special) reps.sort((a, b) => (a.submitted || '').localeCompare(b.submitted || '') || +a.id - +b.id);
    else if (reps.every(r => periodKey(r.name) != null)) { const ix = new Map(reps.map((r, i) => [r, i])); reps.sort((a, b) => periodKey(a.name) - periodKey(b.name) || ix.get(a) - ix.get(b)); }
    for (const [i, r] of reps.entries()) {
      const v = r.v, tag = tagOf(r), S = a => r2(a.reduce((s, x) => s + (x.amount || 0), 0));
      if (v.begin == null || v.end == null) { notes.push(`${g.name} ${tag}: report summary not stated`); continue; }
      // a report with no Receipts and Disbursements sections states its balances only
      if (v.receipts != null && v.disb != null) checks.push({ who, what: `${tag}: beginning balance + TOTAL RECEIPTS - TOTAL DISBURSEMENTS = ENDING BALANCE`, ours: r2(v.begin + v.receipts - v.disb), official: r2(v.end) });
      if (v.contribs != null) checks.push({ who, what: `${tag}: unitemized + itemized monetary contributions = TOTAL CONTRIBUTIONS`, ours: r2((v.unitem || 0) + S(v.items)), official: r2(v.contribs) });
      if (v.expenditures != null) checks.push({ who, what: `${tag}: unitemized + itemized expenditures + loan and obligation payments = TOTAL EXPENDITURES`, ours: r2((v.expUnitem || 0) + S(v.paid) + (v.loanPay || 0) + (v.oblPay || 0)), official: r2(v.expenditures) });
      if (v.totalInkind != null) checks.push({ who, what: `${tag}: unitemized + itemized in-kind = TOTAL IN-KIND CONTRIBUTIONS`, ours: r2((v.inkUnitem || 0) + S(v.inkind)), official: r2(v.totalInkind) });
      const prev = reps[i - 1];
      if (prev && prev.v.end != null) checks.push({ who, what: `${tag}: previous report (${prev.name}) ending balance = this beginning balance`, ours: r2(prev.v.end), official: r2(v.begin) });
    }
    const ok = reps.filter(r => r.v.receipts != null);
    const sum = (arr, extra) => {
      const m = new Map();
      for (const d of arr) { const n = clean(d.name); if (!n) continue; const k = norm(n) || n; const e = m.get(k) || [n, 0, 0, ...extra(d)]; e[1] += d.amount || 0; e[2]++; m.set(k, e); }
      return [...m.values()].map(e => { e[1] = r2(e[1]); return e; }).sort((a, b) => b[1] - a[1]);
    };
    const contributors = sum(ok.flatMap(r => [...r.v.items, ...r.v.inkind]), d => [d.place, d.job]);
    const payees = sum(ok.flatMap(r => r.v.paid), d => [d.purpose]);
    const last_ = reps.filter(r => r.v.end != null).pop(), subs = reps.map(r => r.submitted).filter(Boolean).sort();
    filers.push({
      rec, name: p ? p.name : g.name, filed_as: g.name, candidate_id: g.cid, office: g.office, district, party: p ? partyName(p.party) : (g.party || null), id: p ? p.id : null,
      committee: g.name, cycle, from: subs[0] || null, to: subs[subs.length - 1] || null,
      primary: g.primary || null, general: g.general || null,
      raised: ok.length ? r2(ok.reduce((s, r) => s + r.v.receipts, 0)) : null, spent: ok.length ? r2(ok.reduce((s, r) => s + r.v.disb, 0)) : null,
      cash: last_ ? r2(last_.v.end) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      ...(g.pac ? { type: PAC_LABEL } : {}), ...(g.local ? { local: true } : {}),
      src: { url: `${B}/tncamp/public/replist.htm?id=${g.cid}&owner=${encodeURIComponent(g.name)}`, label: `Tennessee Registry of Election Finance, reports for ${g.name} (${g.officeName}${district ? ' ' + district : ''}, ${cycle})` },
    });
  }
  notes.push('from/to are the submission dates of the first and last report of the election or, for a PAC, of the year (the report pages state no period dates).');

  // referendum (single-measure) committees: the Registry's published list and the cover page of each report (Form SS-1140)
  const REF_LABEL = 'Referendum Committee';
  const refs = await REF.load();
  const norms = l => l.replace(/[-:]?\s*Amended( I+)?:?/ig, '').replace(/\(.*\)/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const c of refs) {
    const reps = c.reports.filter(r => !r.treasurer && r.sum);
    // where a period has amended reports, the last one filed for it is the period's figures
    const last = new Map(); for (const r of reps) last.set(norms(r.label), r);
    const use = reps.filter(r => last.get(norms(r.label)) === r);
    const rec = filers.length, cycle = c.year;
    const chk = (what, ours, official) => allChecks.push({ who: c.name, what, ours: r2(ours), official: r2(official), cycle, committee: c.name, rec });
    const tag = r => r.label;
    for (const r of use) { const [a, b, cc, d] = r.sum; if ([a, b, cc, d].every(x => x != null)) chk(`${tag(r)}: balance on hand last report + total receipts - total disbursements = balance on hand`, a + b - cc, d); }
    for (let i = 1; i < use.length; i++) if (use[i - 1].sum[3] != null && use[i].sum[0] != null) chk(`${use[i].label}: balance on hand of the previous report (${use[i - 1].label}) = balance on hand last report`, use[i - 1].sum[3], use[i].sum[0]);
    const dates = use.flatMap(r => [r.from, r.to]).filter(Boolean).sort();
    const rs = use.filter(r => r.sum[1] != null), ds = use.filter(r => r.sum[2] != null), cashR = [...use].reverse().find(r => r.sum[3] != null);
    filers.push({
      rec, name: c.name, filed_as: c.name, candidate_id: null, office: REF_LABEL, type: REF_LABEL, district: null, party: null, id: null,
      committee: c.name, cycle, from: dates[0] || null, to: dates[dates.length - 1] || null,
      raised: rs.length ? r2(rs.reduce((s, r) => s + r.sum[1], 0)) : null, spent: ds.length ? r2(ds.reduce((s, r) => s + r.sum[2], 0)) : null,
      cash: cashR ? r2(cashR.sum[3]) : null,
      top: [], contributors: [], payees: [],
      src: { url: REF.HOST + REF.PAGE, label: `Tennessee Registry of Election Finance, Registered Referendum Committees (${c.year}${c.measure ? ': ' + c.measure : ''}), ${c.name}, ${c.address}` },
    });
  }
  notes.push('Referendum committees: totals are the cover-page figures (balance on hand last report, total receipts, total disbursements, balance on hand) of each filed report; where a period has amended reports, the last one filed is used.');
  filers.sort((a, b) => (a.office + (a.district || '') + a.cycle + a.name).localeCompare(b.office + (b.district || '') + b.cycle + b.name));
  const out = L.write(ST, {
    authority: 'Tennessee Registry of Election Finance',
    cycle: `elections ${FIRST_YEAR}–${THIS_YEAR + 4} (one record per candidate per election; per PAC and referendum committee per year)`,
    sources: [{ label: 'Tennessee Online Campaign Finance: candidate and PAC search, report lists and reports', url: B + '/tncamp/public/cpsearch.htm' }, { label: 'Registered Referendum Committees and their reports', url: REF.HOST + REF.PAGE }],
    filers, checks: allChecks, notes,
  });
  console.log('filers', filers.length, 'linked', filers.filter(f => f.id).length, 'people linked', new Set(filers.filter(f => f.id).map(f => f.id)).size, '/', roster.length,
    'contributor rows', filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', filers.reduce((s, f) => s + f.payees.length, 0));
  console.log(notes.slice(0, 20).join('\n'));
})();
