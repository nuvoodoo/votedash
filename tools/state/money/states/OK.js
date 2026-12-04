'use strict';
// Oklahoma — Oklahoma Ethics Commission, "The Guardian" electronic reporting system, https://guardian.ok.gov/PublicSite/
// Sources (all public, no login):
//   * bulk data: Download Data page, {year}_ContributionLoanExtract.csv.zip and {year}_ExpenditureExtract.csv.zip
//     (2025, 2026) — itemized receipts with the receiving committee's Org ID
//   * candidate committee page: SearchPages/OrganizationDetail.aspx?OrganizationID={Org ID} (office, district, filing history)
//   * each Contributions and Expenditures Report as filed (PDF from the filing history: Schedule Summary on page 1, with a
//     reporting-period column and an aggregate column for the committee's election cycle)
// Period: Jan 1, 2025 through the latest report filed. raised = Σ line 8 (total funds received) − line 2 (surplus moved in
// from the candidate's prior committee); spent = Σ line 16 (total funds expended) − line 15 (surplus funds paid out / moved
// to a new committee); cash = line 21 ending balance of the latest report.
// Checks per filer: every report's line 1 + line 8 − line 16 = line 21 as stated; each report's beginning balance = the
// previous report's ending balance; Σ itemized monetary receipts dated in each report's period = lines 3 + 4 + 5; and, for
// a committee whose first report is in the period, Σ line 8 over its reports = the aggregate line 8 of its latest report.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, unzip, csv, text, write } = require('../lib');

const ST = 'OK';
const BASE = 'https://guardian.ok.gov/PublicSite';
const FROM = '2025-01-01';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';

const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ,-]/g, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
const cents = s => { const m = /(-)?\(?\$?(-)?([\d,]+\.\d\d)\)?/.exec(s); if (!m) return NaN; const v = Math.round(Number(m[3].replace(/,/g, '')) * 100); return (m[1] || m[2] || /^\(/.test(s)) ? -v : v; };
const dollars = c => Math.round(c) / 100;
const iso = s => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : ''; };
// "Oct 22 2026  8:58AM" -> "20261022-0858"
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const stamp = s => { const m = /(\w{3})\s+(\d+)\s+(\d{4})\s+(\d+):(\d\d)\s*(AM|PM)/.exec(s); if (!m) return ''; const h = (+m[4] % 12) + (m[6] === 'PM' ? 12 : 0); return m[3] + String(MON[m[1]]).padStart(2, '0') + m[2].padStart(2, '0') + '-' + String(h).padStart(2, '0') + m[5]; };
const unhtml = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

// ---- a minimal ASP.NET WebForms session (cookies + postbacks); the report PDF is served for the session's last view
const jar = new Map();
const cookie = () => [...jar].map(([k, v]) => k + '=' + v).join('; ');
async function go(url, body) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(url, { method: body ? 'POST' : 'GET', body, redirect: 'manual', headers: { 'User-Agent': UA, Cookie: cookie(), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
    for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0]; const k = kv.indexOf('='); jar.set(kv.slice(0, k), kv.slice(k + 1)); }
    const loc = r.headers.get('location');
    if (loc) { url = new URL(loc, url).href; body = null; continue; }
    if (r.status !== 200) throw new Error(`${r.status} ${url}`);
    return { url, html: await r.text() };
  }
  throw new Error('too many redirects ' + url);
}
const hidden = h => { const f = {}; for (const m of h.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)) f[m[1]] = m[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'); return f; };
const postback = (p, target, extra = {}) => go(p.url, new URLSearchParams({ ...hidden(p.html), __EVENTTARGET: target, __EVENTARGUMENT: '', ...extra }).toString());

// candidate committee page: office, district, and the filing history (all rows on one page)
async function committee(id) {
  let p = await go(`${BASE}/SearchPages/OrganizationDetail.aspx?OrganizationID=${id}`);
  const sel = /name="(ctl00\$Content\$dgdFilingHistory\$ctl\d+\$dgdFilingHistoryPageSizeDropDown)"/.exec(p.html);
  if (sel && /Page\$2/.test(p.html)) p = await postback(p, sel[1], { [sel[1]]: '50' });
  const t = unhtml(p.html);
  const field = re => (re.exec(t) || [])[1] || '';
  const rows = [];
  for (const m of p.html.matchAll(/id="ctl00_Content_dgdFilingHistory_(ctl\d+)_lnkFilingHist"[^>]*>([^<]*)<\/a>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[3].matchAll(/<span>\s*([^<]*?)\s*<\/span>/g)].map(x => x[1]);
    rows.push({ ctl: m[1], desc: unhtml(m[2]), begin: iso(cells[0]), end: iso(cells[1]), filed: iso(cells[3]), amended: cells[4], status: cells[5] });
  }
  if (/Page\$2/.test(p.html) && rows.length >= 50) throw new Error('filing history longer than one page: ' + id);
  return {
    p, id, rows,
    name: field(/Name:\s*(.*?)\s*Candidate ID:/), office: field(/Office:\s*(.*?)\s*Email:/), district: field(/District:\s*(.*?)\s*Party Affiliation:/),
  };
}

// one report as filed (latest amendment), cached as RAW/OK/reports/{FilingID}_{filed}.pdf
async function report(c, row) {
  const amend = await postback(c.p, `ctl00$Content$dgdFilingHistory$${row.ctl}$lnkFilingHist`);
  const fid = (/FilingID=(\d+)/.exec(amend.url) || [])[1];
  const versions = [...amend.html.matchAll(/id="ctl00_Content_grdAmendments_(ctl\d+)_lnkView"[\s\S]*?id="ctl00_Content_grdAmendments_\1_lblFiledDate">([^<]*)</g)].map(m => ({ ctl: m[1], filed: stamp(m[2]) }));
  if (!fid || !versions.length) throw new Error('no filing versions for ' + c.id + ' ' + row.desc);
  const v = versions.reduce((a, b) => (b.filed > a.filed ? b : a));
  const f = path.join(RAW, ST, 'reports', `${fid}_${v.filed}.pdf`);
  if (!fs.existsSync(f)) {
    await postback(amend, `ctl00$Content$grdAmendments$${v.ctl}$lnkView`);
    const r = await fetch(`${BASE}/Reports/FetchReportToPDF.aspx`, { headers: { 'User-Agent': UA, Cookie: cookie() } });
    const b = Buffer.from(await r.arrayBuffer());
    if (r.status !== 200 || b.slice(0, 4).toString() !== '%PDF') throw new Error('no PDF for ' + c.id + ' ' + row.desc);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b);
  }
  return { fid, f };
}

// Schedule Summary lines of page 1: { n: [period, aggregate] }
function summary(f) {
  const t = execFileSync('pdftotext', ['-raw', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
  const L = {};
  const amt = /\(?-?\$-?[\d,]+\.\d\d\)?/g;
  for (const [n, re] of [['1', /1\. REPORTING PERIOD BEGINNING BALANCE:/], ['2', /2\. Surplus Funds Transferred from Prior Committee[^\n]*/], ['3', /3\. Monetary Contributions from Individuals[^\n]*/], ['4', /4\. Monetary Contributions from PACs[^\n]*/], ['5', /5\. Monetary Contributions from a Political Party[^\n]*/], ['8', /8\. TOTAL FUNDS RECEIVED:[^\n]*/], ['15', /15\. Surplus Funds \[[^\n]*/], ['16', /16\. TOTAL FUNDS EXPENDED:[^\n]*/], ['21', /21\. REPORTING PERIOD ENDING BALANCE:[\s\S]*?\[Line 1 \+ Line 8 - Line 16\]\s*/]]) {
    const m = re.exec(t); if (!m) { L[n] = [NaN, NaN]; continue; }
    const tail = t.slice(m.index + m[0].length - (n === '1' || n === '21' ? 0 : m[0].length));
    const line = n === '1' || n === '21' ? tail.split('\n').slice(0, 2).join(' ') : tail.split('\n')[0];
    const v = (line.match(amt) || []).map(cents);
    L[n] = [v[0], v[1]];
  }
  return L;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  // bulk files
  const rec = [], orgs = new Map();
  for (const y of [2025, 2026]) {
    for (const kind of ['ContributionLoanExtract', 'ExpenditureExtract']) {
      const z = get(ST, `${BASE}/Docs/BulkDataDownloads/${y}_${kind}.csv.zip`);
      const f = unzip(z).find(x => /\.csv$/i.test(x));
      const rows = csv(text(f)); const h = rows[0];
      for (const r of rows.slice(1)) {
        if (r.length !== h.length) continue;
        const o = Object.fromEntries(h.map((k, i) => [k, r[i]]));
        if (o['Committee Type'] !== 'Candidate Committee') continue;
        orgs.set(o['Org ID'], o['Candidate Name']);
        if (kind === 'ContributionLoanExtract') rec.push(o);
      }
    }
  }

  const OFFICE = { lower: 'STATE REPRESENTATIVE', upper: 'STATE SENATOR' };
  const office = s => norm(s).replace(/^state /, '').replace(/^commissioner of labor$/, 'labor commissioner');
  const SUF = /\b(jr|sr|ii|iii|iv)\b/g;
  const pages = new Map();
  async function page(id) { if (!pages.has(id)) pages.set(id, await committee(id)); return pages.get(id); }

  const plan = [], unmatched = [], loose = [];
  for (const p of roster) {
    const full = norm(p.name).replace(SUF, '').replace(/\s+/g, ' ').trim(), toks = full.split(' '), first = toks[0], last = toks[toks.length - 1];
    const strict = [], seat = [];
    for (const [id, cn] of orgs) {
      const ct = norm(cn).replace(SUF, '').replace(/\s+/g, ' ').trim().split(' ');
      if (!ct.includes(last)) continue;
      const c = await page(id);
      if (office(c.office) !== office(OFFICE[p.office] || p.office)) continue;
      if (OFFICE[p.office] && c.district !== 'DISTRICT ' + Number(p.district)) continue;
      (ct[0][0] === first[0] || ct.slice(0, -1).some(t => t[0] === first[0]) ? strict : seat).push(c);
    }
    let cs = strict.length ? strict : (OFFICE[p.office] && new Set(seat.map(c => norm(c.name))).size === 1 ? seat : []);
    if (!strict.length && cs.length) loose.push(`${p.name} = ${cs[0].name} (${cs[0].office} ${cs[0].district})`);
    if (new Set(cs.map(c => norm(c.name))).size > 1) { unmatched.push(`${p.name}: more than one candidate name matches (${cs.map(c => c.name).join(' / ')})`); continue; }
    // reports in the period, Contributions and Expenditures Reports only
    const withReps = cs.map(c => ({ c, rows: c.rows.filter(r => r.begin >= FROM && /REPORT$/.test(r.desc) && !/Registration|Continuing/i.test(r.desc) && r.status === 'Filed') })).filter(x => x.rows.length);
    if (!withReps.length) { unmatched.push(`${p.name} (${p.office} ${p.district || ''}): ${cs.length ? 'no Contributions and Expenditures Report since ' + FROM : 'no candidate committee with 2025-26 activity'}`); continue; }
    // more than one committee for the same office (prior and new election): the one with the latest report
    const pick = withReps.reduce((a, b) => (b.rows[0].end > a.rows[0].end ? b : a));
    plan.push({ p, c: pick.c, rows: pick.rows.slice().reverse(), others: withReps.filter(x => x !== pick).map(x => x.c.id) });
  }

  const filers = [], checks = [];
  for (const { p, c, rows, others } of plan) {
    const reps = [];
    for (const row of rows) { const { fid, f } = await report(c, row); reps.push({ row, fid, s: summary(f) }); }
    const mine = rec.filter(o => o['Org ID'] === c.id);
    let raised = 0, spent = 0, rec8 = 0; const top = new Map(), kinds = {};
    reps.forEach(({ row, s }, i) => {
      const label = `${row.desc} ${row.begin}–${row.end}`;
      raised += s['8'][0] - s['2'][0]; spent += s['16'][0] - s['15'][0]; rec8 += s['8'][0];
      checks.push({ who: p.id, what: `${label}: line 1 + line 8 − line 16 = line 21 ending balance`, ours: dollars(s['1'][0] + s['8'][0] - s['16'][0]), official: dollars(s['21'][0]) });
      if (i) checks.push({ who: p.id, what: `${label}: beginning balance (line 1) = previous report's ending balance (line 21)`, ours: dollars(reps[i - 1].s['21'][0]), official: dollars(s['1'][0]) });
      const inP = mine.filter(o => o['Receipt Type'] === 'Monetary' && iso(o['Receipt Date']) >= row.begin && iso(o['Receipt Date']) <= row.end);
      checks.push({ who: p.id, what: `${label}: itemized monetary receipts in the bulk file = lines 3 + 4 + 5`, ours: dollars(inP.reduce((a, o) => a + Math.round(Number(o['Receipt Amount']) * 100), 0)), official: dollars(s['3'][0] + s['4'][0] + s['5'][0]) });
      for (const o of inP) {
        if (/NON-ITEMIZED/.test(o['Last Name'])) continue;
        const nm = [o['First Name'], o['Middle Name'], o['Last Name'], o.Suffix].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        const k = nm.toUpperCase(); const e = top.get(k) || { nm, v: 0 }; e.v += Math.round(Number(o['Receipt Amount']) * 100); top.set(k, e);
      }
    });
    // committee formed in the period: its cycle aggregate covers exactly these reports
    const firstEver = c.rows.filter(r => /REPORT$/.test(r.desc) && !/Continuing/i.test(r.desc)).every(r => r.begin >= FROM);
    const last = reps[reps.length - 1];
    if (firstEver) checks.push({ who: p.id, what: `Σ line 8 over the committee's reports = aggregate line 8 (election cycle) on ${last.row.desc}`, ours: dollars(rec8), official: dollars(last.s['8'][1]) });
    filers.push({
      name: c.name, office: c.office, district: p.district || null, party: p.party, committee: null, id: p.id,
      from: reps[0].row.begin, to: last.row.end,
      raised: dollars(raised), spent: dollars(spent), cash: dollars(last.s['21'][0]),
      top: [...top.values()].filter(e => e.v > 0).sort((a, b) => b.v - a.v).slice(0, 10).map(e => [e.nm, dollars(e.v)]),
      src: { url: `${BASE}/SearchPages/OrganizationDetail.aspx?OrganizationID=${c.id}`, label: `Oklahoma Ethics Commission Guardian — ${c.name} (ID ${c.id})` },
      note: others.length ? `also has candidate committee(s) ${others.join(', ')} for this office; figures are for ${c.id}` : undefined,
    });
  }
  if (loose.length) console.log('matched by seat + surname, given name differs (' + loose.length + '):\n  ' + loose.join('\n  '));
  if (unmatched.length) console.log('not matched (' + unmatched.length + '):\n  ' + unmatched.join('\n  '));
  write(ST, {
    authority: 'Oklahoma Ethics Commission — The Guardian electronic reporting system',
    cycle: '2025–26',
    sources: [
      { label: 'Oklahoma Ethics Commission — Download Data (contributions/loans and expenditures extracts, 2025 and 2026)', url: `${BASE}/DataDownload.aspx` },
      { label: 'Oklahoma Ethics Commission — candidate committee filings (Contributions and Expenditures Reports)', url: `${BASE}/SearchPages/Search.aspx?SearchTypeCodeHook=1F26BA5E-71EA-48E4-8D50-C1013E9FE0A7` },
    ],
    filers, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
