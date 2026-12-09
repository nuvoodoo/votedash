'use strict';
// Rhode Island: Board of Elections, Campaign Finance Electronic Reporting & Tracking System (ERTS) public site
// (ricampaignfinance.com).
// - Organizations: every candidate organization the Filings search lists for a state office (Governor, Lieutenant
//   Governor, Secretary of State, Attorney General, Treasurer, State Senator, State Representative); each organization's
//   page gives its campaigns (election year, party, office) and its filed reports.
// - Reports: each filed report is published as the CF-2 "Summary of Campaign Activity" (PDF), which states the period,
//   the beginning cash balance, total cash and the ending cash balance.
// - Itemized contributions and expenditures: the site's own statewide CSV exports (Contributions / Expenditures
//   reports), quarter by quarter.
// One filer record per organization per election cycle (reports of the odd year and the election year). Check per
// organization: each report's stated ending cash = the next report's stated beginning cash.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'RI';
const SITE = 'https://www.ricampaignfinance.com/RIPublic/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const CODES = ['1', '2', '3', '4', '5', '6', '7']; // ERTS office codes: Governor, Lt Governor, Sec of State, Treasurer, AG, State Senator, State Representative
const RUN = { Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Secretary of State': 'Secretary of State', 'Attorney General': 'Attorney General', Treasurer: 'General Treasurer', 'General Treasurer': 'General Treasurer', 'State Senator': 'upper', 'St Senator': 'upper', 'State Representative': 'lower', 'St Representative': 'lower' };
const FIRST_CYCLE = 2016;
const NOW = new Date().toISOString().slice(0, 10);

const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (hay, w) => (' ' + hay + ' ').includes(' ' + w + ' ');
const r2 = n => Math.round(n * 100) / 100;
const dec = s => String(s).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&#160;/g, ' ');
const txt = h => dec(h.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const iso = d => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const money = s => { s = String(s).replace(/[$\s,]/g, ''); const neg = /^\(.*\)$/.test(s); const n = Number(s.replace(/[()]/g, '')); return neg ? -n : n; };
const cycleOf = d => { const y = +d.slice(0, 4); return y % 2 ? y + 1 : y; };

let ck = '';
function jar(r) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); ck = [...m.values()].join('; '); }
const hidden = h => Object.fromEntries([...h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)].map(m => [m[1], m[2].replace(/&amp;/g, '&')]));
async function req(url, body) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, body ? { method: 'POST', headers: { 'User-Agent': UA, Cookie: ck, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() } : { headers: { 'User-Agent': UA, Cookie: ck } });
      jar(r); if (r.status >= 500) throw new Error('HTTP ' + r.status + ' ' + url); return { r, h: await r.text() };
    } catch (e) { if (i > 7) throw e; await new Promise(s => setTimeout(s, 5000 * (i + 1))); }
  }
}
function cache(name) { const f = path.join(DIR, name); return { f, ok: fs.existsSync(f) && fs.statSync(f).size > 0, get: () => fs.readFileSync(f, 'utf8'), put: v => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); } }; }
const many = async (items, fn, n = 4) => { const q = items.slice(); let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (q.length) { await fn(q.shift()); if (++k % 500 === 0) console.log(k, '/', items.length); } })); };

// ---- every organization listed for an office, and each organization's page (postback from the search page)
const SEARCH = code => ({ txtOrgLastName: '', txtOrgFirstName: '', txtOrgCity: '', txtOrgState: '', txtOrgZip: '', lstOffice: code, lstParty: 'All', lstDisplayResults: 'All' });
async function officeOrgs(code) {
  ck = '';
  const { h } = await req(SITE + 'Filings.aspx');
  const res = await req(SITE + 'Filings.aspx', { ...hidden(h), ...SEARCH(code), lnkSubSearchOrg: 'Search' });
  const rows = [...res.h.matchAll(/__doPostBack\('(dgdOrgSearchResults\$ctl\d+\$lnkOrgID)',''\)">([^<]+)<\/a>[\s\S]*?<\/tr>/g)].map(m => {
    const cells = [...m[0].matchAll(/<span>\s*([\s\S]*?)\s*<\/span>/g)].map(c => txt(c[1]));
    return { ev: m[1], name: dec(m[2]).trim(), status: cells[cells.length - 1] };
  });
  return { page: res.h, rows, code };
}
async function orgPage(s, row) {
  for (let i = 0; ; i++) {
    const { h } = await req(SITE + 'Filings.aspx', { ...hidden(s.page), ...SEARCH(s.code), __EVENTTARGET: row.ev, __EVENTARGUMENT: '' });
    if (/Organization Information/.test(h)) return h;
    if (i > 3) throw new Error('org page not returned for ' + row.name);
    Object.assign(s, await officeOrgs(s.code));
  }
}
function parseOrg(h) {
  const t = txt(h);
  const key = (/Key:\s*(\d+)/.exec(t) || [])[1];
  const name = dec((/Name:\s*<\/[^>]+>\s*<[^>]+>\s*([^<]+)/.exec(h) || [])[1] || (/Name:\s*(.+?)\s+Address:/.exec(t) || [])[1] || '').trim();
  const status = (/Status:\s*(\w+)/.exec(t) || [])[1] || '';
  const seg = h.slice(h.indexOf('Campaigns'), h.indexOf('Submitted Filings') > 0 ? h.indexOf('Submitted Filings') : undefined);
  const campaigns = [...seg.matchAll(/<tr class="Grid(?:Alternating)?Item"[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(c => txt(c[1])))
    .map(c => { const m = /(\d{4}) Election; Running for: (.+)$/.exec(c[0] || ''); return m ? { year: +m[1], run: c[2] || m[2], party: c[1] || null } : null; }).filter(Boolean);
  const filings = [...h.matchAll(/<tr class="Grid(?:Alternating)?Item"[^>]*>([\s\S]*?)<\/tr>/g)].map(m => {
    const cells = [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(c => txt(c[1]));
    const id = (/FilingID=(\d+)/.exec(m[1]) || [])[1];
    return { type: cells[0], begin: iso(cells[1]), end: iso(cells[2]), amended: cells[6] === 'Yes', id };
  }).filter(f => f.id && f.begin && f.end && /Qrtly|Quarterly|Days|Election|Primary|Special|Report/i.test(f.type) && !/CF-7|Affidavit|Amendment of Organization/i.test(f.type));
  return { key, name, status, campaigns, filings };
}

// ---- the filed CF-2 for a filing: the amendment page links the published PDF(s); the last one listed is the latest
async function filingPdf(id) {
  const f = path.join(DIR, 'pdf', id + '.pdf');
  if (!fs.existsSync(f)) {
    const { h } = await req(`https://secure.ricampaignfinance.com/RhodeIslandCF/Candidate/FilingAmendmentSelect.aspx?X=T&FilingID=${id}&FormName=RICF2`);
    const links = [...h.matchAll(/href="(https:\/\/ricampaignfinance\.com\/ExportDocs\/[^"]+\.pdf)"/g)].map(m => m[1]);
    if (!links.length) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.none', ''); return null; }
    const { r } = { r: await fetch(links[links.length - 1], { headers: { 'User-Agent': UA } }) };
    const b = Buffer.from(await r.arrayBuffer()); if (b.slice(0, 5).toString() !== '%PDF-') throw new Error('bad PDF ' + id);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b);
  }
  return f;
}
function readPdf(f) {
  const run = mode => execFileSync('pdftotext', [mode, '-enc', 'UTF-8', '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
  const lay = run('-layout'), raw = run('-raw');
  const pick = (t, re) => { const m = re.exec(t); return m ? money(m[1]) : null; };
  return {
    begin: pick(lay, /1\. Beginning Cash Balance\s+\$?\s*([\d,.()\-]+)/),
    total: pick(lay, /3\. Total Cash\s+\$?\s*([\d,.()\-]+)/),
    end: pick(raw, /5\. Ending Cash Balance\s+\$?\s*([\d,.()\-]+)/),
    from: iso((/Period Beginning:\s*(\d\d\/\d\d\/\d{4})/.exec(lay) || [])[1]), to: iso((/Period Ending:\s*(\d\d\/\d\d\/\d{4})/.exec(lay) || [])[1]),
  };
}

// ---- statewide CSV exports, one quarter at a time
async function exportCsv(kind, from, to) {
  const c = cache(`export/${kind}-${from.replace(/\//g, '')}-${to.replace(/\//g, '')}.csv`);
  const fresh = iso(to) >= new Date(Date.now() - 200 * 864e5).toISOString().slice(0, 10);
  if (c.ok && !fresh) return c.get();
  const U = kind === 'Expend'
    ? `${SITE}Reporting/ExpenditureReport.aspx?OrgID=0&BeginDate=${from}&EndDate=${to}&LastName=&FirstName=&ContType=0&State=&City=&ZIPCode=&Amount=0&ReportType=Expend&CFStatus=F&MPFStatus=F&Level=S&SumBy=Type&Sort1=None&Direct1=asc&Sort2=None&Direct2=asc&Sort3=None&Direct3=asc&Site=Public&Incomplete=A&ContSource=CF`
    : `${SITE}Reporting/TransactionReport.aspx?OrgID=0&BeginDate=${from}&EndDate=${to}&LastName=&FirstName=&ContType=0&State=&City=&ZIPCode=&EmployerName=&Amount=0&ReportType=Contrib&CFStatus=F&MPFStatus=A&Level=S&SumBy=Type&Sort1=None&Direct1=desc&Sort2=None&Direct2=asc&Sort3=None&Direct3=asc&Site=Public&Incomplete=A&ContSource=CF`;
  for (let i = 0; ; i++) {
    ck = '';
    const a = await req(U);
    const body = { ...hidden(a.h), __EVENTTARGET: 'lnkExport', __EVENTARGUMENT: '' };
    for (const m of a.h.matchAll(/<select name="(\w+)"[\s\S]*?<\/select>/g)) body[m[1]] = (/<option selected="selected" value="([^"]*)"/.exec(m[0]) || /<option[^>]*value="([^"]*)"/.exec(m[0]))[1];
    const b = await req(U, body);
    const link = (/var txtPage= '([^']+)'/.exec(b.h) || [])[1];
    if (link) {
      const DU = link.replace(/^http:/, 'https:').replace('//ricampaign', '//www.ricampaign');
      const d1 = await req(DU);
      const d2 = await req(DU, { ...hidden(d1.h), __EVENTTARGET: 'hypFileDownload', __EVENTARGUMENT: '' });
      if (/^(ContributionID|OrganizationName),/.test(d2.h)) { c.put(d2.h); return d2.h; }
    } else if (/No records|no records|No Records|No data/i.test(a.h)) { c.put('NONE'); return 'NONE'; }
    if (i > 4) throw new Error(`${kind} export failed ${from}-${to}`);
    await new Promise(s => setTimeout(s, 8000 * (i + 1)));
  }
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const notes = [];

  // ---- organizations
  const orgs = new Map();
  for (const code of CODES) {
    const s = await officeOrgs(code);
    const idx = cache(`orgs-${code}.json`); const known = idx.ok ? JSON.parse(idx.get()) : {};
    console.log('office', code, 'organizations', s.rows.length);
    for (const row of s.rows) {
      const k = row.ev + '|' + row.name; const key = known[k];
      const c = key ? cache(`org/${key}.html`) : null;
      let h;
      if (c && c.ok && row.status !== 'Active') h = c.get();
      else { h = await orgPage(s, row); const o = parseOrg(h); if (!o.key) throw new Error('no key for ' + row.name); known[k] = o.key; cache(`org/${o.key}.html`).put(h); }
      const o = parseOrg(h); o.name = row.name.replace(/\s+/g, ' ');
      if (!orgs.has(o.key)) orgs.set(o.key, o);
    }
    idx.put(JSON.stringify(known));
  }
  console.log('organizations', orgs.size);

  // ---- reports from the 2016 cycle on (the 2016 cycle starts 2015-01-01)
  const start = `${FIRST_CYCLE - 1}-01-01`;
  for (const o of orgs.values()) o.filings = o.filings.filter(f => f.end >= start);
  const all = [...orgs.values()].flatMap(o => o.filings);
  const pdfFile = id => path.join(DIR, 'pdf', id + '.pdf');
  if (process.env.RI_FETCH_PDF !== '0') await many(all.filter(f => !fs.existsSync(pdfFile(f.id)) && !fs.existsSync(pdfFile(f.id) + '.none')).sort((a, b) => a.end < b.end ? 1 : -1), f => filingPdf(f.id), 4);

  // ---- itemized contributions and expenditures (statewide exports by quarter)
  const byOrg = { Contrib: new Map(), Expend: new Map() };
  for (let y = FIRST_CYCLE - 1; y <= +NOW.slice(0, 4); y++) for (const [a, b] of [['01/01', '03/31'], ['04/01', '06/30'], ['07/01', '09/30'], ['10/01', '12/31']]) {
    if (`${y}-${a.replace('/', '-')}` > NOW) continue;
    for (const kind of ['Contrib', 'Expend']) {
      const csv = await exportCsv(kind, `${a}/${y}`, `${b}/${y}`);
      if (csv === 'NONE') continue;
      const rows = L.csv(csv); const H = rows[0]; const I = n => H.indexOf(n);
      for (const r of rows.slice(1)) {
        if (r.length < H.length) continue;
        const k = norm(r[I('OrganizationName')]); const arr = byOrg[kind].get(k) || []; arr.push(kind === 'Contrib'
          ? { date: iso(r[I('ReceiptDate')]), amount: L.num(r[I('Amount')]), desc: r[I('ContDesc')], type: r[I('TransType')], name: r[I('FullName')].trim().replace(/\s+/g, ' '), place: r[I('CityStZip')].replace(/\s+\d{5}(-\d{4})?\s*$/, '').trim(), job: r[I('EmployerName')].trim() }
          : { date: iso(r[I('ExpDate')]), amount: L.num(r[I('Amount')]), desc: r[I('DisbDesc')], name: r[I('FullName')].trim().replace(/\s+/g, ' '), purpose: r[I('ExpDesc')].trim() });
        byOrg[kind].set(k, arr);
      }
    }
  }
  const nameCount = new Map(); for (const o of orgs.values()) nameCount.set(norm(o.name), (nameCount.get(norm(o.name)) || 0) + 1);

  // ---- officeholder links: roster first + last name in the organization name, a 2024 or 2026 campaign for the office
  const link = new Map();
  for (const p of roster) {
    const toks = norm(p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ').filter(t => t.length > 1);
    const first = toks[0], last = toks[toks.length - 1];
    const hits = [...orgs.values()].filter(o => has(norm(o.name), first) && has(norm(o.name), last) && o.campaigns.some(c => c.year >= 2024 && RUN[c.run] === p.office));
    if (hits.length === 1) link.set(hits[0].key, p); else notes.push(`${p.name} (${p.office} ${p.district || ''}): ${hits.length ? 'more than one organization' : 'no organization'} with that name and a 2024/2026 campaign for the office; organizations stay unlinked`);
  }

  // ---- one filer record per organization per cycle
  const filers = [], checks = [];
  const pending = [];
  for (const o of orgs.values()) {
    const p = link.get(o.key);
    const who = p ? p.id : o.name;
    const cycles = new Map();
    for (const f of o.filings) { const c = cycleOf(f.end); const a = cycles.get(c) || []; a.push(f); cycles.set(c, a); }
    const ambiguous = nameCount.get(norm(o.name)) > 1;
    if (ambiguous) notes.push(`${o.name} (key ${o.key}): another organization has the same name; itemized exports (by name) not attributed`);
    for (const [cy, fs_] of [...cycles.entries()].sort((a, b) => a[0] - b[0])) {
      if (cy < FIRST_CYCLE) continue;
      const reps = fs_.sort((a, b) => a.begin < b.begin ? -1 : a.begin > b.begin ? 1 : 0).map(f => {
        const file = pdfFile(f.id);
        if (!fs.existsSync(file)) { if (!fs.existsSync(file + '.none')) pending.push(f.id); return { ...f, read: null }; }
        return { ...f, read: readPdf(file) };
      });
      const tag = `[key ${o.key} cycle ${cy}]`;
      const ok = reps.filter(r => r.read && r.read.begin != null && r.read.total != null && r.read.end != null);
      for (let i = 0; i + 1 < ok.length; i++) checks.push({ who, what: `${tag} ${ok[i].type} ending cash = ${ok[i + 1].type} beginning cash`, ours: r2(ok[i].read.end), official: r2(ok[i + 1].read.begin) });
      for (const r of reps.filter(r => r.read && !ok.includes(r))) notes.push(`${o.name} ${r.type} (filing ${r.id}): summary amounts not readable from the filed CF-2`);
      const camp = o.campaigns.filter(c => c.year === cy)[0] || o.campaigns.filter(c => c.year <= cy).sort((a, b) => b.year - a.year)[0] || o.campaigns[0] || {};
      const from = reps.length ? reps[0].begin : null, to = reps.length ? reps[reps.length - 1].end : null;
      const inRange = x => x.date && x.date >= from && x.date <= to;
      const con = ambiguous ? [] : (byOrg.Contrib.get(norm(o.name)) || []).filter(inRange);
      const exp = ambiguous ? [] : (byOrg.Expend.get(norm(o.name)) || []).filter(inRange);
      const sum = (arr, extra) => {
        const m = new Map();
        for (const d of arr) { if (!d.name) continue; const k = norm(d.name) || d.name; const e = m.get(k) || [d.name, 0, 0, ...extra(d)]; e[1] += d.amount; e[2]++; m.set(k, e); }
        return [...m.values()].map(e => { e[1] = r2(e[1]); return e; }).sort((a, b) => b[1] - a[1]);
      };
      const contributors = sum(con.filter(d => d.type === 'Contribution'), d => [d.place, d.job]);
      const payees = sum(exp, d => [d.purpose]);
      // stated: receipts = total cash - beginning cash; disbursements = total cash - ending cash (CF-2 lines 1, 3, 5)
      const stated = ok.length === reps.length && reps.length > 0;
      const raised = stated ? r2(ok.reduce((s, r) => s + (r.read.total - r.read.begin), 0)) : (reps.length ? r2(con.filter(d => d.type === 'Contribution').reduce((s, d) => s + d.amount, 0)) : null);
      const spent = stated ? r2(ok.reduce((s, r) => s + (r.read.total - r.read.end), 0)) : (reps.length ? r2(exp.reduce((s, d) => s + d.amount, 0)) : null);
      if (!stated && reps.length) notes.push(`${o.name} ${cy}: not every report's CF-2 summary was read; raised/spent are the itemized export sums`);
      const last = ok[ok.length - 1];
      filers.push({
        name: p ? p.name : o.name, filed_as: o.name, key: o.key, office: RUN[camp.run] || camp.run || null, district: p && RUN[camp.run] === p.office ? p.district : null,
        party: p ? p.party : (camp.party || null), id: p && RUN[camp.run] === p.office ? p.id : null,
        committee: o.name, cycle: `${cy} election cycle`, from, to,
        raised, spent, cash: last && last === reps[reps.length - 1] ? r2(last.read.end) : null,
        top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
        src: { url: SITE + 'Filings.aspx', label: `RI Board of Elections ERTS, ${o.name} (key ${o.key})` },
      });
    }
  }
  if (pending.length) notes.push(`CF-2 not yet fetched for ${pending.length} filings: ${pending.join(', ')}`);
  filers.sort((a, b) => ((a.office || '') + a.cycle + a.name).localeCompare((b.office || '') + b.cycle + b.name));
  console.log('filers', filers.length, 'linked', filers.filter(f => f.id).length, 'notes', notes.length);
  console.log(notes.slice(0, 40).join('\n'));
  const out = L.write(ST, {
    authority: 'Rhode Island Board of Elections, Campaign Finance',
    cycle: `election cycles ${FIRST_CYCLE}–${cycleOf(NOW)} (one record per organization per cycle)`,
    sources: [
      { label: 'RI Board of Elections ERTS: organizations and filed reports (CF-2 summaries)', url: SITE + 'Filings.aspx' },
      { label: 'RI Board of Elections ERTS: contributions export', url: SITE + 'Contributions.aspx' },
      { label: 'RI Board of Elections ERTS: expenditures export', url: SITE + 'Expenditures.aspx' },
    ],
    filers, checks, notes,
  });
  // write() attaches failing checks by id/name, shared across one organization's cycles (and by namesakes): keep each
  // record's own
  for (const f of out.filers) { if (f.issues) { f.issues = f.issues.filter(i => i.what.startsWith(`[key ${f.key} cycle ${f.cycle.slice(0, 4)}]`)); if (!f.issues.length) delete f.issues; } }
  fs.writeFileSync(path.join(__dirname, '..', 'data', ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
})();
