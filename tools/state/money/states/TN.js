'use strict';
// Tennessee: Registry of Election Finance, Online Campaign Finance (apps.tn.gov/tncamp), public search.
// Candidates are listed by election and office (Search Candidates: name, party, office, district, election year); each
// candidate's report list gives every report with the election it was filed for; each report's public page states the
// beginning balance, every itemized contribution (name, address, occupation, employer) and expenditure (vendor,
// purpose), the unitemized amounts, TOTAL CONTRIBUTIONS, TOTAL RECEIPTS, TOTAL EXPENDITURES, TOTAL DISBURSEMENTS,
// ENDING BALANCE and the in-kind totals.
// Offices: Governor, Senate, House, and the appellate courts (Supreme Court, Court of Appeals, Court of Criminal Appeals).
// Elections 2016 on. One filer record per candidate per election (the Registry's own grouping of reports).
// Checks per report: beginning balance + TOTAL RECEIPTS - TOTAL DISBURSEMENTS = ENDING BALANCE; unitemized + itemized
// monetary contributions = TOTAL CONTRIBUTIONS; unitemized + itemized expenditures + loan payments + obligation
// payments = TOTAL EXPENDITURES; unitemized + itemized in-kind = TOTAL IN-KIND CONTRIBUTIONS; each report's ending
// balance = the next report's beginning balance.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'TN';
const B = 'https://apps.tn.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const OFFICES = { 2: 'Governor', 3: 'upper', 4: 'lower', 5: 'Court of Appeals', 6: 'Court of Criminal Appeals', 7: 'Supreme Court' };
const FIRST_YEAR = 2016;
const THIS_YEAR = new Date().getFullYear();

const r2 = n => Math.round(n * 100) / 100;
const clean = s => String(s == null ? '' : s).replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const amt = s => { s = clean(s); if (!s) return null; const neg = /^\(.*\)$|^-/.test(s); const v = L.num(s.replace(/[()$,\-\s]/g, '')); return neg ? -v : v; };
const mdy = s => { const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };

// --- a public search session (no login; the report pages need the session cookie the search sets)
let ck = '';
function jar(r) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); ck = [...m.values()].join('; '); }
async function req(u, body) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(B + u, body ? { method: 'POST', headers: { 'User-Agent': UA, Cookie: ck, 'Content-Type': 'application/x-www-form-urlencoded' }, body, redirect: 'manual' } : { headers: { 'User-Agent': UA, Cookie: ck }, redirect: 'manual' });
      jar(r);
      if (r.status >= 300 && r.status < 400) { await r.text(); return req(r.headers.get('location').replace(B, '')); }
      if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`);
      return await r.text();
    } catch (e) { if (i > 5) throw e; await new Promise(s => setTimeout(s, 4000 * (i + 1))); }
  }
}
async function candidates(office, year) {
  await req('/tncamp/public/cpsearch.htm');
  const p = new URLSearchParams({ searchType: 'candidate', name: '', officeSelection: office, districtSelection: '', electionYearSelection: year, partySelection: '', nameField: 'true', partyField: 'true', officeField: 'true', districtField: 'true', primaryField: 'true', generalField: 'true', electionYearField: 'true', _continue: 'Continue' });
  const h = await req('/tncamp/public/cpsearch.htm', p.toString());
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
const cached = async (name, fn, fresh) => {
  const f = path.join(DIR, name);
  if (!fresh && fs.existsSync(f) && fs.statSync(f).size > 0) return fs.readFileSync(f, 'utf8');
  const v = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); return v;
};
const isReport = h => /ENDING BALANCE/.test(h) && /Beginning Balance/.test(h);
async function reportPage(id, fresh) {
  return cached(`report/${id}.html`, async () => {
    for (let i = 0; ; i++) {
      const h = await req('/tncamp/search/pub/report_full.htm?reportId=' + id);
      if (isReport(h)) return h;
      if (i > 3) throw new Error('report page not returned ' + id);
      await candidates('3', '230'); // re-open a search session
    }
  }, fresh);
}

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
  const ink = between(h, 'In-Kind Contributions are not included', 'TOTAL IN-KIND CONTRIBUTIONS');
  v.inkUnitem = value(ink, '> Unitemized') ?? value(ink, 'Unitemized');
  const money = s => amt(s);
  v.items = rows(between(between(h, 'Monetary Contributions, Itemized', 'TOTAL CONTRIBUTIONS'), '<table', '</table>')).map(td => ({ ...party(td[0]), amount: money(td[4]) }));
  v.inkind = rows(between(ink, '<table', '</table>')).map(td => ({ ...party(td[0]), amount: money(td[td.length - 2]) }));
  v.paid = rows(between(between(h, 'Expenditures, Itemized', 'Loan Payments'), '<table', '</table>')).map(td => ({ ...party(td[0]), purpose: clean(td[2]), amount: money(td[4]) }));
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
  const ids = [...new Set(cands.map(c => c.cid))];
  const many = async (items, fn, n = 4) => { const q = items.slice(); let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (q.length) { await fn(q.shift()); if (++k % 500 === 0) console.log(k, '/', items.length); } })); };
  await many(ids, async id => {
    const c = cands.find(x => x.cid === id);
    const fresh = cands.some(x => x.cid === id && x.eyear >= THIS_YEAR - 2);
    const h = await cached(`replist/${id}.html`, () => req(`/tncamp/public/replist.htm?id=${id}&owner=${encodeURIComponent(c.name)}`), fresh);
    const banner = (/<span class="pagebanner">([^<]+)/.exec(h) || [])[1] || '';
    if (/results found/.test(banner) && !/displaying all results/.test(banner)) throw new Error('report list paged for ' + id + ': ' + banner);
    lists.set(id, rows(between(h, 'id="results"', '</table>')).map(td => ({ election: clean(td[0]), id: (/reportId=(\d+)/.exec(td[1]) || [])[1], name: clean(td[1]), amended: clean(td[2]) === 'Y', submitted: mdy(clean(td[3])) })).filter(r => r.id));
  });

  // one filer record per candidate per election year: a candidacy row (office, district, party) and the reports the
  // Registry files under that election. A person in two races in one year (a special and a regular election) shares
  // that year's reports: both candidacies are kept and the reports go to each.
  const groups = new Map();
  for (const c of cands) { const k = c.cid + '|' + c.eyear + '|' + c.office + '|' + c.district; if (!groups.has(k)) groups.set(k, { ...c, elections: new Set([c.election]) }); else groups.get(k).elections.add(c.election); }
  const all = [...groups.values()];
  for (const g of all) g.reports = (lists.get(g.cid) || []).filter(r => +r.election === g.eyear);
  const need = [...new Set(all.flatMap(g => g.reports.map(r => r.id)))];
  console.log('filer records', all.length, 'reports', need.length);
  await candidates('3', '230');
  const parsed = new Map();
  const byId = new Map([...lists.values()].flat().map(x => [x.id, x]));
  await many(need, async id => { const r = byId.get(id); parsed.set(id, parse(await reportPage(id, r && r.submitted && r.submitted >= `${THIS_YEAR - 1}-01-01`))); });

  const filers = [], checks = [], notes = [];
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
    const who = p ? p.id : g.name;
    const reps = g.reports.map(r => ({ ...r, v: parsed.get(r.id) })).sort((a, b) => (a.submitted || '') < (b.submitted || '') ? -1 : (a.submitted || '') > (b.submitted || '') ? 1 : +a.id - +b.id);
    for (const [i, r] of reps.entries()) {
      const v = r.v, tag = tagOf(r), S = a => r2(a.reduce((s, x) => s + (x.amount || 0), 0));
      if (v.begin == null || v.end == null || v.receipts == null || v.disb == null) { notes.push(`${g.name} ${tag}: report summary not stated`); continue; }
      checks.push({ who, what: `${tag}: beginning balance + TOTAL RECEIPTS - TOTAL DISBURSEMENTS = ENDING BALANCE`, ours: r2(v.begin + v.receipts - v.disb), official: r2(v.end) });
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
    const last_ = ok[ok.length - 1];
    filers.push({
      name: p ? p.name : g.name, filed_as: g.name, candidate_id: g.cid, office: g.office, district, party: p ? p.party : (g.party || null), id: p ? p.id : null,
      committee: g.name, cycle: [...g.elections].join(' / '), from: ok.length ? ok[0].submitted : null, to: ok.length ? last_.submitted : null,
      primary: g.primary || null, general: g.general || null,
      raised: ok.length ? r2(ok.reduce((s, r) => s + r.v.receipts, 0)) : null, spent: ok.length ? r2(ok.reduce((s, r) => s + r.v.disb, 0)) : null,
      cash: ok.length && last_.v.end != null ? r2(last_.v.end) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      src: { url: `${B}/tncamp/public/replist.htm?id=${g.cid}&owner=${encodeURIComponent(g.name)}`, label: `Tennessee Registry of Election Finance, reports for ${g.name} (${g.officeName}${district ? ' ' + district : ''}, ${[...g.elections].join(' / ')})` },
      _reports: reps.map(r => r.id),
    });
  }
  notes.push('from/to are the submission dates of the first and last report of the election (the report pages state no period dates).');
  filers.sort((a, b) => (a.office + (a.district || '') + a.cycle + a.name).localeCompare(b.office + (b.district || '') + b.cycle + b.name));
  const out = L.write(ST, {
    authority: 'Tennessee Registry of Election Finance',
    cycle: `elections ${FIRST_YEAR}–${THIS_YEAR + 4} (one record per candidate per election)`,
    sources: [{ label: 'Tennessee Online Campaign Finance: candidate search, report lists and reports', url: B + '/tncamp/public/cpsearch.htm' }],
    filers, checks, notes,
  });
  // write() attaches failing checks by id/name, shared by one person's records for different elections (and by
  // namesakes): keep on each filer only the checks of its own reports
  for (const f of out.filers) { if (f.issues) { f.issues = f.issues.filter(i => f._reports.some(id => i.what.startsWith(`[report ${id}] `))); if (!f.issues.length) delete f.issues; } delete f._reports; }
  fs.writeFileSync(path.join(__dirname, '..', 'data', ST + '.json'), JSON.stringify(out));
  console.log('filers', filers.length, 'linked', filers.filter(f => f.id).length, 'people linked', new Set(filers.filter(f => f.id).map(f => f.id)).size, '/', roster.length,
    'contributor rows', filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', filers.reduce((s, f) => s + f.payees.length, 0));
  console.log(notes.slice(0, 20).join('\n'));
})();
