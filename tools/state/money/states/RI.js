'use strict';
// Rhode Island: Board of Elections, Campaign Finance Electronic Reporting & Tracking System (ERTS) public site
// (ricampaignfinance.com). For each candidate organization the site lists its filed reports; each report is published
// as the filed CF-2 "Summary of Campaign Activity" (PDF), which states the beginning cash balance, total cash, and the
// ending cash balance for the period. Itemized contributions come from the site's own CSV export of the
// organization's contributions. Check per filer: each report's stated ending cash = the next report's stated
// beginning cash.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'RI';
const SITE = 'https://www.ricampaignfinance.com/RIPublic/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
// ERTS office codes (Filings search)
const OFFICE = { Governor: '1', 'Lieutenant Governor': '2', 'Secretary of State': '3', 'Attorney General': '5', 'General Treasurer': '4', upper: '6', lower: '7' };
const RUN = { Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Secretary of State': 'Secretary of State', 'Attorney General': 'Attorney General', 'General Treasurer': 'Treasurer', upper: 'State Senator', lower: 'State Representative' };

const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (hay, w) => (' ' + hay + ' ').includes(' ' + w + ' ');
const r2 = n => Math.round(n * 100) / 100;
const dec = s => String(s).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ');
const txt = h => dec(h.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const iso = d => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(d); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const money = s => { s = String(s).replace(/[$\s,]/g, ''); const neg = /^\(.*\)$/.test(s); const n = Number(s.replace(/[()]/g, '')); return neg ? -n : n; };

let ck = '';
function jar(r) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); ck = [...m.values()].join('; '); }
const hidden = h => Object.fromEntries([...h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)].map(m => [m[1], m[2].replace(/&amp;/g, '&')]));
async function req(url, body) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, body ? { method: 'POST', headers: { 'User-Agent': UA, Cookie: ck, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() } : { headers: { 'User-Agent': UA, Cookie: ck } });
      jar(r); if (r.status >= 500) throw new Error('HTTP ' + r.status); return { r, h: await r.text() };
    } catch (e) { if (i > 6) throw e; await new Promise(s => setTimeout(s, 5000 * (i + 1))); }
  }
}
function cache(name) { const f = path.join(DIR, name); return { f, ok: fs.existsSync(f) && fs.statSync(f).size > 0, get: () => fs.readFileSync(f, 'utf8'), put: v => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); } }; }

// organizations with a last name that ran for an office (fresh session each time: the site keeps page state per
// session), then one organization's page (overview + filed reports) by postback in that same session
async function orgSearch(code, last) {
  ck = '';
  const { h } = await req(SITE + 'Filings.aspx');
  const res = await req(SITE + 'Filings.aspx', { ...hidden(h), txtOrgLastName: last, txtOrgFirstName: '', txtOrgCity: '', txtOrgState: '', txtOrgZip: '', lstOffice: code, lstParty: 'All', lstDisplayResults: 'All', lnkSubSearchOrg: 'Search' });
  const rows = [...res.h.matchAll(/__doPostBack\('(dgdOrgSearchResults\$ctl\d+\$lnkOrgID)',''\)">([^<]+)<\/a>[\s\S]*?<\/tr>/g)].map(m => {
    const cells = [...m[0].matchAll(/<span>\s*([\s\S]*?)\s*<\/span>/g)].map(c => txt(c[1]));
    return { ev: m[1], name: dec(m[2]).trim(), status: cells[cells.length - 1] };
  });
  return { page: res.h, rows, last };
}
async function orgPage(search, row, code) {
  const c = cache(`org-${code}-${norm(row.name).replace(/ /g, '_')}.html`);
  if (c.ok) return c.get();
  const { h } = await req(SITE + 'Filings.aspx', { ...hidden(search.page), __EVENTTARGET: row.ev, __EVENTARGUMENT: '', txtOrgLastName: search.last, txtOrgFirstName: '', txtOrgCity: '', txtOrgState: '', txtOrgZip: '', lstOffice: code, lstParty: 'All', lstDisplayResults: 'All' });
  if (!/Organization Information/.test(h)) throw new Error('org page not returned for ' + row.name);
  c.put(h); return h;
}
// the filed CF-2 for a filing: the amendment page links the published PDF(s); the last one listed is the latest
async function filingPdf(filingId) {
  const f = path.join(DIR, 'pdf', filingId + '.pdf');
  if (!fs.existsSync(f)) {
    const { h } = await req(`https://secure.ricampaignfinance.com/RhodeIslandCF/Candidate/FilingAmendmentSelect.aspx?X=T&FilingID=${filingId}&FormName=RICF2`);
    const links = [...h.matchAll(/href="(https:\/\/ricampaignfinance\.com\/ExportDocs\/[^"]+\.pdf)"/g)].map(m => m[1]);
    if (!links.length) throw new Error('no PDF for filing ' + filingId);
    const r = await fetch(links[links.length - 1], { headers: { 'User-Agent': UA } });
    const b = Buffer.from(await r.arrayBuffer()); if (b.slice(0, 5).toString() !== '%PDF-') throw new Error('bad PDF ' + filingId);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b);
  }
  const run = mode => execFileSync('pdftotext', [mode, '-enc', 'UTF-8', '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
  const lay = run('-layout'), raw = run('-raw');
  const pick = (t, re) => { const m = re.exec(t); return m ? money(m[1]) : null; };
  return {
    begin: pick(lay, /1\. Beginning Cash Balance\s+\$?\s*([\d,.()\-]+)/),
    total: pick(lay, /3\. Total Cash\s+\$?\s*([\d,.()\-]+)/),
    end: pick(raw, /5\. Ending Cash Balance\s+\$?\s*([\d,.()\-]+)/),
    from: iso((/Period Beginning:\s*(\d\d\/\d\d\/\d{4})/.exec(lay) || [])[1] || ''), to: iso((/Period Ending:\s*(\d\d\/\d\d\/\d{4})/.exec(lay) || [])[1] || ''),
  };
}
// the organization's contributions 2025-26, exported as CSV by the site
async function contribCsv(orgId) {
  const c = cache(`contrib-${orgId}.csv`); if (c.ok) return c.get();
  const U = `${SITE}Reporting/TransactionReport.aspx?OrgID=${orgId}&BeginDate=01/01/2025&EndDate=12/31/2026&LastName=&FirstName=&ContType=0&State=&City=&ZIPCode=&EmployerName=&Amount=0&ReportType=Contrib&CFStatus=F&MPFStatus=A&Level=S&SumBy=Type&Sort1=None&Direct1=desc&Sort2=None&Direct2=asc&Sort3=None&Direct3=asc&Site=Public&Incomplete=A&ContSource=CF`;
  const a = await req(U);
  const body = { ...hidden(a.h), __EVENTTARGET: 'lnkExport', __EVENTARGUMENT: '' };
  for (const m of a.h.matchAll(/<select name="(\w+)"[\s\S]*?<\/select>/g)) body[m[1]] = (/<option selected="selected" value="([^"]*)"/.exec(m[0]) || /<option[^>]*value="([^"]*)"/.exec(m[0]))[1];
  const b = await req(U, body);
  const link = (/var txtPage= '([^']+)'/.exec(b.h) || [])[1];
  if (!link) { if (/No records|no records|No Records/.test(a.h)) { c.put('NONE'); return 'NONE'; } throw new Error('no export for org ' + orgId); }
  const DU = link.replace(/^http:/, 'https:').replace('//ricampaign', '//www.ricampaign');
  const d1 = await req(DU);
  const d2 = await req(DU, { ...hidden(d1.h), __EVENTTARGET: 'hypFileDownload', __EVENTARGUMENT: '' });
  if (!/^ContributionID,/.test(d2.h)) throw new Error('export not CSV for org ' + orgId);
  c.put(d2.h); return d2.h;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const matched = [], notes = [];
  for (const p of roster) {
    const code = OFFICE[p.office]; if (!code) { notes.push(`${p.name}: office ${p.office} not mapped`); continue; }
    const toks = norm(p.name).split(' ').filter(t => !/^(JR|SR|II|III|IV)$/.test(t) && t.length > 1);
    const last = toks[toks.length - 1], first = toks[0];
    const rawLast = p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '').trim().split(/\s+/).pop();
    const s = await orgSearch(code, rawLast.normalize('NFD').replace(/[̀-ͯ]/g, ''));
    const byLast = s.rows.filter(r => has(norm(r.name), last));
    // full name (first + last) first; otherwise the only ACTIVE organization with that last name
    let pick = byLast.filter(r => has(norm(r.name), first));
    if (pick.length > 1) pick = pick.filter(r => r.status === 'Active');
    if (!pick.length) { const act = byLast.filter(r => r.status === 'Active'); if (act.length === 1) pick = act; }
    if (pick.length !== 1) { notes.push(`${p.name} (${p.office} ${p.district || ''}): ${pick.length ? 'more than one organization: ' + pick.map(r => r.name).join(' / ') : 'no organization' + (byLast.length ? ' (same last name: ' + byLast.map(r => r.name + ' ' + r.status).join(', ') + ')' : '')}`); continue; }
    const h = await orgPage(s, pick[0], code);
    const t = txt(h);
    // the organization must be running for this office in 2024 or 2026 (the campaigns table on its page)
    if (!new RegExp(`(2024|2026) Election; Running for: ${RUN[p.office]}\\b`).test(t)) { notes.push(`${p.name}: ${pick[0].name} has no 2024/2026 campaign for ${RUN[p.office]}; left out`); continue; }
    const key = (/Key:\s*(\d+)/.exec(t) || [])[1];
    const filings = [...h.matchAll(/<tr class="Grid(?:Alternating)?Item"[^>]*>([\s\S]*?)<\/tr>/g)].map(m => {
      const cells = [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(c => txt(c[1]));
      const id = (/FilingID=(\d+)/.exec(m[1]) || [])[1];
      return { type: cells[0], begin: iso(cells[1] || ''), end: iso(cells[2] || ''), id };
    }).filter(f => f.id && f.begin && /Qrtly|Days|Election|Primary|Special/.test(f.type) && f.end >= '2025-01-01');
    matched.push({ p, org: pick[0].name, key, filings });
  }

  const filers = [], checks = [];
  for (const { p, org, key, filings } of matched) {
    const reps = [];
    for (const f of filings.sort((a, b) => a.begin < b.begin ? -1 : 1)) reps.push({ ...f, ...(await filingPdf(f.id)) });
    const cur = reps.filter(r => r.from >= '2025-01-01' || r.to >= '2025-01-01');
    if (!cur.length) { notes.push(`${p.name}: no 2025-26 report`); continue; }
    if (cur.some(r => r.begin == null || r.total == null || r.end == null)) { notes.push(`${p.name}: a report's summary could not be read; left out`); continue; }
    for (let i = 0; i + 1 < cur.length; i++) checks.push({ who: p.id, what: `${cur[i].type} ending cash = ${cur[i + 1].type} beginning cash`, ours: r2(cur[i].end), official: r2(cur[i + 1].begin) });
    const gap = cur.findIndex((r, i) => i && new Date(Date.parse(cur[i - 1].to) + 864e5).toISOString().slice(0, 10) !== r.from);
    if (gap > 0) { notes.push(`${p.name}: reports not contiguous (${cur[gap - 1].to} then ${cur[gap].from}); left out`); continue; }
    if (cur.length === 1) { notes.push(`${p.name}: one 2025-26 report only, nothing to chain`); continue; }
    const raised = cur.reduce((s, r) => s + (r.total - r.begin), 0), spent = cur.reduce((s, r) => s + (r.total - r.end), 0);
    const from = cur[0].from, to = cur[cur.length - 1].to;
    const tot = new Map();
    const csv = await contribCsv(key);
    if (csv !== 'NONE') {
      const rows = L.csv(csv); const H = rows[0]; const I = n => H.indexOf(n);
      for (const r of rows.slice(1)) {
        if (r.length < H.length || r[I('TransType')] !== 'Contribution') continue;
        if (/Aggregate|Loan|Interest|Refund|Check Off|Matching/i.test(r[I('ContDesc')])) continue;
        const d = iso(r[I('ReceiptDate')]); if (!d || d < from || d > to) continue;
        const n = r[I('FullName')].trim().replace(/\s+/g, ' '); if (!n) continue;
        const k = norm(n); const e = tot.get(k) || [n, 0]; e[1] += L.num(r[I('Amount')]); tot.set(k, e);
      }
    }
    filers.push({
      name: p.name, office: p.office, district: p.district, party: p.party, committee: org, id: p.id, from, to,
      raised: r2(raised), spent: r2(spent), cash: r2(cur[cur.length - 1].end),
      top: [...tot.values()].map(([n, v]) => [n, r2(v)]).sort((a, b) => b[1] - a[1]).slice(0, 10),
      src: { url: SITE + 'Filings.aspx', label: `RI Board of Elections ERTS, ${org} (key ${key})` },
    });
  }
  console.log(notes.join('\n'));
  L.write(ST, {
    authority: 'Rhode Island Board of Elections, Campaign Finance',
    cycle: '2025–26',
    sources: [
      { label: 'RI Board of Elections ERTS: public filings (CF-2 summaries)', url: SITE + 'Filings.aspx' },
      { label: 'RI Board of Elections ERTS: contribution search export', url: SITE + 'Contributions.aspx' },
    ],
    filers, checks,
  });
})();
