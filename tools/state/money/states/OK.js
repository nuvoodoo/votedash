'use strict';
// Oklahoma — Oklahoma Ethics Commission, "The Guardian" electronic reporting system, https://guardian.ok.gov/PublicSite/
// Every candidate committee in the Commission's bulk data from 2016 on (each Oklahoma candidate committee is formed for one
// election cycle, so a committee = a filer-cycle). All sources public, no login:
//   * bulk data: Download Data page, {year}_ContributionLoanExtract.csv.zip and {year}_ExpenditureExtract.csv.zip
//     (2016–2026) — every itemized receipt and expenditure with the committee's Org ID
//   * candidate committee page: SearchPages/OrganizationDetail.aspx?OrganizationID={Org ID} (candidate, office, district,
//     party, election and election cycle, filing history)
//   * the committee's latest Contributions and Expenditures Report as filed (PDF): its Schedule Summary carries an
//     AGGREGATE column for the committee's election cycle
// raised = aggregate line 8 (total funds received) − line 2 (surplus moved in from the candidate's prior committee);
// spent = aggregate line 16 (total funds expended) − line 15 (surplus funds paid out / moved to a new committee);
// cash = line 21 ending balance of the latest report. contributors / payees = every bulk row of the committee, summed.
// Checks: the latest report's line 1 + line 8 − line 16 = line 21; Σ bulk monetary receipts = aggregate lines 3 + 4 + 5;
// Σ bulk expenditures = aggregate line 12 + 13 + 14 (campaign expenditures, contributions to candidates, officeholder
// expenses).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, unzip, text, write } = require('../lib');

const ST = 'OK';
const BASE = 'https://guardian.ok.gov/PublicSite';
const YEARS = [2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const WORKERS = 6;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';

const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ,-]/g, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
const cents = s => { const m = /(-)?\(?\$?(-)?([\d,]+\.\d\d)\)?/.exec(s); if (!m) return NaN; const v = Math.round(Number(m[3].replace(/,/g, '')) * 100); return (m[1] || m[2] || /^\(/.test(s)) ? -v : v; };
const dollars = c => (Number.isFinite(c) ? Math.round(c) / 100 : null);
const iso = s => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : ''; };
// "Oct 22 2026  8:58AM" -> "20261022-0858"
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const stamp = s => { const m = /(\w{3})\s+(\d+)\s+(\d{4})\s+(\d+):(\d\d)\s*(AM|PM)/.exec(s); if (!m) return ''; const h = (+m[4] % 12) + (m[6] === 'PM' ? 12 : 0); return m[3] + String(MON[m[1]]).padStart(2, '0') + m[2].padStart(2, '0') + '-' + String(h).padStart(2, '0') + m[5]; };
const unhtml = s => s.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const hidden = h => { const f = {}; for (const m of h.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)) f[m[1]] = m[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'); return f; };

// the extracts quote every field but do not escape quotes inside a field (KEEP OKLAHOM"S PROMISES), so a record is read as
// the text between its outer quotes split on '","'; a line that does not open a new record ("{ID}","{Org ID}",...)
// continues the previous one (a line break inside a field)
function records(f) {
  const out = []; let cur = null;
  for (const line of text(f).split(/\r?\n/)) {
    if (/^"[^"]*","\d*",/.test(line) || out.length === 0 && cur === null) { if (cur !== null) out.push(cur); cur = line; }
    else if (cur !== null && line !== '') cur += '\n' + line;
  }
  if (cur !== null) out.push(cur);
  return out.map(r => r.replace(/^"/, '').replace(/"$/, '').split('","'));
}

function parseCommittee(id, html) {
  const t = unhtml(html);
  const field = re => ((re.exec(t) || [])[1] || '').trim();
  const rows = [];
  for (const m of html.matchAll(/id="ctl00_Content_dgdFilingHistory_(ctl\d+)_lnkFilingHist"[^>]*>([^<]*)<\/a>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[3].matchAll(/<span>\s*([^<]*?)\s*<\/span>/g)].map(x => x[1]);
    rows.push({ ctl: m[1], desc: unhtml(m[2]), begin: iso(cells[0]), end: iso(cells[1]), filed: iso(cells[3]), status: cells[5] });
  }
  // Campaigns table: Election | Election Cycle | Campaign Status (a committee may carry more than one campaign)
  const span = k => [...html.matchAll(new RegExp(`id="ctl00_Content_dgdCampaigns_ctl\\d+_lbl${k}"[^>]*>([^<]*)<`, 'g'))].map(m => unhtml(m[1]));
  const els = span('Election'), cycs = span('ElectionCycle');
  return {
    id, rows, name: field(/Name:\s*(.*?)\s*Candidate ID:/), office: field(/Office:\s*(.*?)\s*Email:/), district: field(/District:\s*(.*?)\s*Party Affiliation:/),
    party: field(/Party Affiliation:\s*(.*?)\s*Agencies/), election: els.join(' / '), cycle: cycs.join(' / '),
    status: field(/Candidate Status:\s*(.*?)\s*Phone:/),
  };
}

// an ASP.NET WebForms session (cookies + postbacks); the report PDF is served for the session's last viewed filing
class Session {
  constructor() { this.jar = new Map(); }
  cookie() { return [...this.jar].map(([k, v]) => k + '=' + v).join('; '); }
  async go(url, body) {
    for (let i = 0; i < 6; i++) {
      let r;
      for (let t = 0; ; t++) {
        try { r = await fetch(url, { method: body ? 'POST' : 'GET', body, redirect: 'manual', headers: { 'User-Agent': UA, Cookie: this.cookie(), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } }); break; }
        catch (e) { if (t >= 3) throw e; await new Promise(res => setTimeout(res, 3000 * (t + 1))); }
      }
      for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0]; const k = kv.indexOf('='); this.jar.set(kv.slice(0, k), kv.slice(k + 1)); }
      const loc = r.headers.get('location');
      if (loc) { url = new URL(loc, url).href; body = null; continue; }
      if (r.status !== 200) throw new Error(`${r.status} ${url}`);
      return { url, html: await r.text() };
    }
    throw new Error('too many redirects ' + url);
  }
  postback(p, target, extra = {}) { return this.go(p.url, new URLSearchParams({ ...hidden(p.html), __EVENTTARGET: target, __EVENTARGUMENT: '', ...extra }).toString()); }

  // candidate committee page: candidate, office, district, party, election cycle, filing history (one page of up to 50);
  // the page as served is kept in RAW/OK/committees/{id}.html
  async committee(id) {
    let p = await this.go(`${BASE}/SearchPages/OrganizationDetail.aspx?OrganizationID=${id}`);
    const sel = /name="(ctl00\$Content\$dgdFilingHistory\$ctl\d+\$dgdFilingHistoryPageSizeDropDown)"/.exec(p.html);
    if (sel && /dgdFilingHistory&#39;,&#39;Page\$2/.test(p.html)) p = await this.postback(p, sel[1], { [sel[1]]: '50' });
    fs.mkdirSync(path.join(RAW, ST, 'committees'), { recursive: true });
    fs.writeFileSync(path.join(RAW, ST, 'committees', id + '.html'), p.html);
    return { p, ...parseCommittee(id, p.html) };
  }

  // one report as filed (latest amendment), cached as RAW/OK/reports/{FilingID}_{filed}.pdf
  async report(c, row) {
    const amend = await this.postback(c.p, `ctl00$Content$dgdFilingHistory$${row.ctl}$lnkFilingHist`);
    const fid = (/FilingID=(\d+)/.exec(amend.url) || [])[1];
    const versions = [...amend.html.matchAll(/id="ctl00_Content_grdAmendments_(ctl\d+)_lnkView"[\s\S]*?id="ctl00_Content_grdAmendments_\1_lblFiledDate">([^<]*)</g)].map(m => ({ ctl: m[1], filed: stamp(m[2]) }));
    if (!fid || !versions.length) return null;
    const v = versions.reduce((a, b) => (b.filed > a.filed ? b : a));
    const f = path.join(RAW, ST, 'reports', `${fid}_${v.filed}.pdf`);
    if (!fs.existsSync(f)) {
      await this.postback(amend, `ctl00$Content$grdAmendments$${v.ctl}$lnkView`);
      const r = await fetch(`${BASE}/Reports/FetchReportToPDF.aspx`, { headers: { 'User-Agent': UA, Cookie: this.cookie() } });
      const b = Buffer.from(await r.arrayBuffer());
      if (r.status !== 200 || b.slice(0, 4).toString() !== '%PDF') return null;
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b);
    }
    return { fid, f };
  }
}

// Schedule Summary lines of page 1: { line: [reporting period, aggregate] }
function summary(f) {
  const t = execFileSync('pdftotext', ['-raw', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
  const L = {};
  const amt = /\(?-?\$-?[\d,]+\.\d\d\)?/g;
  // matched by label, not by line number: the form before 2017 numbers its lines differently (no "Transfer of Assets"
  // lines; expenditures are lines 11–15 and the ending balance line 19). Keys are the current form's line numbers.
  const lines = [['1', /\d+\. REPORTING PERIOD BEGINNING BALANCE:[^\n]*/], ['2', /\d+\. Surplus Funds Transferred from Prior Committee[^\n]*/], ['3', /\d+\. Monetary Contributions from Individuals[^\n]*/], ['4', /\d+\. Monetary Contributions from PACs[^\n]*/], ['5', /\d+\. Monetary Contributions from a Political Party[^\n]*/], ['8', /\d+\. TOTAL FUNDS RECEIVED:[^\n]*/], ['12', /\d+\. Campaign Expenditures Made[^\n]*/], ['13', /\d+\. Contributions to Candidate Committees[^\n]*/], ['14', /\d+\. Officeholder Expenses[^\n]*/], ['15', /\d+\. Surplus Funds \[[^\n]*/], ['16', /\d+\. TOTAL FUNDS EXPENDED:[^\n]*/]];
  for (const [n, re] of lines) {
    const m = re.exec(t); if (!m) { L[n] = [NaN, NaN]; continue; }
    const v = (m[0].match(amt) || []).map(cents);
    L[n] = [v.length ? v[0] : NaN, v.length > 1 ? v[1] : NaN];
  }
  // ending balance: the first amount after the ending-balance label (current form) or after the last numbered line that
  // follows "Debt from Prior Committee" (earlier form, whose label is not in the text layer)
  const e = /REPORTING PERIOD ENDING BALANCE:/.exec(t) || /Debt from Prior Committee[^\n]*\n\d+\.[^\n]*\n/.exec(t);
  const ev = e ? (t.slice(e.index + e[0].length).match(amt) || [])[0] : null;
  L['21'] = [ev ? cents(ev) : NaN, NaN];
  return L;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  // bulk files: every candidate committee row, summed per committee
  const orgs = new Map();
  const org = (id, o) => orgs.get(id) || orgs.set(id, { id, cand: o['Candidate Name'], committee: o['Committee Name'], mon: 0, rec: 0, exp: 0, contributors: new Map(), payees: new Map(), first: '9999', last: '0000' }).get(id);
  let bad = 0;
  for (const y of YEARS) {
    for (const kind of ['ContributionLoanExtract', 'ExpenditureExtract']) {
      const z = get(ST, `${BASE}/Docs/BulkDataDownloads/${y}_${kind}.csv.zip`);
      const f = unzip(z).find(x => /\.csv$/i.test(x));
      const rows = records(f); const h = rows[0];
      for (const r of rows.slice(1)) {
        if (r.length !== h.length) { bad++; console.log('row not read (' + r.length + ' fields):', r.join('|').slice(0, 200)); continue; }
        const o = Object.fromEntries(h.map((k, i) => [k, r[i]]));
        if (o['Committee Type'] !== 'Candidate Committee') continue;
        const O = org(o['Org ID'], o);
        if (kind === 'ContributionLoanExtract') {
          const a = Math.round(Number(o['Receipt Amount']) * 100), d = iso(o['Receipt Date']);
          O.rec += a; if (o['Receipt Type'] === 'Monetary') O.mon += a;
          if (d < O.first) O.first = d; if (d > O.last) O.last = d;
          const nm = [o['First Name'], o['Middle Name'], o['Last Name'], o.Suffix].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || '(name not filed)';
          const k = nm.toUpperCase();
          const e = O.contributors.get(k) || { nm, amt: 0, n: 0, place: [o.City, o.State].filter(Boolean).join(', '), job: [o.Employer, o.Occupation].filter(Boolean).join(' / '), type: o['Receipt Type'] };
          e.amt += a; e.n++; O.contributors.set(k, e);
        } else {
          const a = Math.round(Number(o['Expenditure Amount']) * 100), d = iso(o['Expenditure Date']);
          // lines 12–14 exclude surplus / transfers to a new committee (line 15), in-kind (17) and asset transfers (18)
          O.exp += a; if (!/^Surplus Funds$|to New Candidate Committee|Transfer of Assets|^In-Kind$/.test(o['Expenditure Type'])) O.exp1214 = (O.exp1214 || 0) + a;
          if (d < O.first) O.first = d; if (d > O.last) O.last = d;
          (O.expRows || (O.expRows = {}))[o['Expenditure Type']] = ((O.expRows || {})[o['Expenditure Type']] || 0) + a;
          const nm = [o['First Name'], o['Middle Name'], o['Last Name'], o.Suffix].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || '(name not filed)';
          const k = nm.toUpperCase();
          const e = O.payees.get(k) || { nm, amt: 0, n: 0, purpose: new Set() };
          e.amt += a; e.n++; e.purpose.add(o.Purpose && o.Purpose !== 'Unknown' ? o.Purpose : o['Expenditure Type']); O.payees.set(k, e);
        }
      }
    }
  }
  // committees with activity from 2016 on (their 2014-15 rows are kept so their sums cover the whole committee)
  for (const [id, O] of orgs) if (O.last < '2016-01-01') orgs.delete(id);
  console.log('candidate committees in bulk data:', orgs.size, bad ? `(rows with a wrong field count skipped: ${bad})` : '');

  // committee pages + latest report, in parallel sessions
  // pages and the latest report's location are cached in RAW/OK (committees/{id}.html, reports.json); a committee is
  // fetched again only when either is missing
  const ids = [...orgs.keys()];
  const IDX = path.join(RAW, ST, 'reports.json');
  const idx = fs.existsSync(IDX) ? JSON.parse(fs.readFileSync(IDX, 'utf8')) : {};
  const pick = c => {
    const ce = c.rows.filter(r => /REPORT$/.test(r.desc) && !/Continuing|Registration/i.test(r.desc) && r.status === 'Filed' && r.end);
    return { ce, latest: ce.reduce((a, b) => (!a || b.end > a.end || (b.end === a.end && b.filed > a.filed) ? b : a), null) };
  };
  const same = (x, l) => x && l && x.desc === l.desc && x.end === l.end && x.filed === l.filed;
  const info = new Map(); let done = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    const s = new Session();
    while (ids.length) {
      const id = ids.shift();
      try {
        const page = path.join(RAW, ST, 'committees', id + '.html');
        let c = fs.existsSync(page) ? parseCommittee(id, fs.readFileSync(page, 'utf8')) : null;
        let { ce, latest } = c ? pick(c) : {};
        let rep = null;
        if (c && (!latest || (same(idx[id], latest) && fs.existsSync(path.join(RAW, ST, 'reports', idx[id].file))))) rep = latest ? { fid: idx[id].fid, f: path.join(RAW, ST, 'reports', idx[id].file) } : null;
        else {
          c = await s.committee(id); ({ ce, latest } = pick(c));
          rep = latest ? await s.report(c, latest) : null;
          if (rep) idx[id] = { desc: latest.desc, end: latest.end, filed: latest.filed, fid: rep.fid, file: path.basename(rep.f) };
        }
        info.set(id, { c, ce, latest, rep, sum: rep ? summary(rep.f) : null });
      } catch (e) { info.set(id, { err: String(e.message || e) }); }
      if (++done % 100 === 0) console.error('committees', done, '/', orgs.size);
    }
  }));
  fs.writeFileSync(IDX, JSON.stringify(idx));

  // officeholders: same office (and district), surname, given-name initial; for a legislative seat the only candidate for
  // the seat with the surname is accepted (listed); a person links to every one of their committees for that office
  const OFFICE = { lower: 'STATE REPRESENTATIVE', upper: 'STATE SENATOR' };
  const office = s => norm(s).replace(/^state /, '');
  const SUF = /\b(jr|sr|ii|iii|iv)\b/g;
  // given names agree: same name, one a prefix of the other (Chris/Christopher), a common short form (Andy/Andrew), or an
  // initial matching a name; the candidate filed under several spellings across committees (Cyndi Munson / Cyndi Ann
  // Munson) links when every spelling agrees with the roster name
  const NICK = { andy: 'andrew', dave: 'david', mike: 'michael', jim: 'james', josh: 'joshua', gabe: 'gabriel', danny: 'daniel', dan: 'daniel', cindy: 'cynthia', ronny: 'ronald', ron: 'ronald', dusty: 'dustin', tom: 'thomas', ken: 'kenneth', rick: 'richard', bill: 'william', bob: 'robert', stan: 'stanley' };
  const given = (a, b) => a === b || a.startsWith(b) || b.startsWith(a) || (NICK[a] && NICK[a] === b) || (NICK[b] && NICK[b] === a) || ((a.length === 1 || b.length === 1) && a[0] === b[0]);
  const link = new Map(), loose = [], unlinked = [];
  for (const p of roster) {
    const full = norm(p.name).replace(/[,.]/g, ' ').replace(SUF, '').replace(/\s+/g, ' ').trim(), toks = full.split(' '), last = toks[toks.length - 1], G = toks.slice(0, -1);
    const strict = [], seat = [];
    for (const [id, I] of info) {
      if (!I.c || office(I.c.office) !== office(OFFICE[p.office] || p.office)) continue;
      if (OFFICE[p.office] && I.c.district !== 'DISTRICT ' + Number(p.district)) continue;
      const ct = norm(I.c.name).replace(SUF, '').replace(/\s+/g, ' ').trim().split(' ');
      const at = ct.indexOf(last); if (at < 0) continue;
      (ct.slice(0, at).some(h => G.some(g => given(g, h))) ? strict : seat).push(id);
    }
    const nameSet = l => new Set(l.map(id => norm(info.get(id).c.name)));
    let got = strict.length ? strict : (OFFICE[p.office] && seat.length && nameSet(seat).size === 1 ? seat : null);
    if (!got) { unlinked.push(`${p.name} (${p.office} ${p.district || ''}): ${strict.length + seat.length ? 'more than one candidate matches: ' + [...nameSet(strict.concat(seat))].join(' | ') : 'no candidate committee for this office in the 2016–2026 bulk data'}`); continue; }
    if (!strict.length) loose.push(`${p.name} = ${info.get(got[0]).c.name} (${info.get(got[0]).c.office} ${info.get(got[0]).c.district})`);
    for (const id of got) link.set(id, p);
  }

  const filers = [], checks = [], missing = [];
  for (const [id, O] of orgs) {
    const I = info.get(id) || {};
    const c = I.c || {};
    if (I.err) missing.push(`${id} ${O.cand}: committee page/report could not be read (${I.err})`);
    const p = link.get(id), who = `committee ${id}`;
    const S = I.sum, A = n => (S ? S[n][1] : NaN), P = n => (S ? S[n][0] : NaN);
    const label = `${c.name || O.cand} committee ${id}${c.cycle ? ' (' + c.cycle + ')' : ''}`;
    const mine = [];
    if (S) {
      mine.push({ who, what: `${label}: latest report ${I.latest.desc}: line 1 + line 8 − line 16 = line 21`, ours: dollars(P('1') + P('8') - P('16')), official: dollars(P('21')) });
      mine.push({ who, what: `${label}: Σ itemized monetary receipts in the bulk files = aggregate lines 3 + 4 + 5 on ${I.latest.desc}`, ours: dollars(O.mon), official: dollars(A('3') + A('4') + A('5')) });
      mine.push({ who, what: `${label}: Σ itemized expenditures in the bulk files = aggregate lines 12 + 13 + 14 on ${I.latest.desc} (surplus, new-committee transfers, in-kind and asset transfers excluded)`, ours: dollars(O.exp1214 || 0), official: dollars(A('12') + A('13') + A('14')) });
    }
    // a check needs a figure the report states (a summary line missing from the report's text layer is not compared)
    for (let i = mine.length - 1; i >= 0; i--) if (mine[i].official == null || mine[i].ours == null) mine.splice(i, 1);
    checks.push(...mine);
    // a committee's discrepancies stay on that committee (one candidate can have several committees under one name)
    const issues = mine.filter(x => x.ours !== x.official).map(x => ({ what: x.what, ours: x.ours, official: x.official }));
    const contributors = [...O.contributors.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, e.place, e.job]);
    const ce = (I.ce || []).slice().sort((a, b) => a.begin.localeCompare(b.begin));
    filers.push({
      name: c.name || O.cand, office: c.office || null, district: c.district || null, party: c.party || null, committee: O.committee || null, id: p ? p.id : null,
      cycle: c.cycle || c.election || null, election: c.election || null,
      from: ce.length ? ce[0].begin : (O.first !== '9999' ? O.first : null), to: ce.length ? ce[ce.length - 1].end : (O.last !== '0000' ? O.last : null),
      raised: S ? dollars(A('8') - A('2')) : null, spent: S ? dollars(A('16') - A('15')) : null, cash: S ? dollars(P('21')) : null,
      top: contributors.filter(e => e[1] > 0 && !/NON-ITEMIZED/.test(e[0])).slice(0, 10).map(e => [e[0], e[1]]),
      contributors,
      payees: [...O.payees.values()].sort((a, b) => b.amt - a.amt).map(e => [e.nm, dollars(e.amt), e.n, [...e.purpose].filter(Boolean).join('; ')]),
      totals_from: S ? `${I.latest.desc} (${I.latest.begin}–${I.latest.end}), aggregate column` : null,
      src: { url: `${BASE}/SearchPages/OrganizationDetail.aspx?OrganizationID=${id}`, label: `Oklahoma Ethics Commission Guardian — ${c.name || O.cand} (ID ${id})` },
      ...(issues.length ? { issues } : {}),
    });
  }
  if (loose.length) console.log('linked by seat + surname, given name differs (' + loose.length + '):\n  ' + loose.join('\n  '));
  if (unlinked.length) console.log('officeholders not linked (' + unlinked.length + '):\n  ' + unlinked.join('\n  '));
  if (missing.length) console.log('committees without page/report (' + missing.length + '):\n  ' + missing.slice(0, 50).join('\n  '));
  console.log('filers', filers.length, 'with stated totals', filers.filter(f => f.raised != null).length, 'linked', filers.filter(f => f.id).length, 'contributor rows', filers.reduce((a, f) => a + f.contributors.length, 0), 'payee rows', filers.reduce((a, f) => a + f.payees.length, 0));
  write(ST, {
    authority: 'Oklahoma Ethics Commission — The Guardian electronic reporting system',
    cycle: 'candidate committee election cycles with activity 2016–2026',
    sources: [
      { label: 'Oklahoma Ethics Commission — Download Data (contributions/loans and expenditures extracts, 2016–2026)', url: `${BASE}/DataDownload.aspx` },
      { label: 'Oklahoma Ethics Commission — candidate committees and their Contributions and Expenditures Reports', url: `${BASE}/SearchPages/Search.aspx?SearchTypeCodeHook=1F26BA5E-71EA-48E4-8D50-C1013E9FE0A7` },
    ],
    notes: [
      'raised / spent / cash come from the Schedule Summary of each committee\'s latest Contributions and Expenditures Report (aggregate column = the committee\'s election cycle); committees whose only filings are registrations or continuing reports carry no stated totals.',
      'Committees with any bulk activity from 2016 on are included, with all of their bulk rows (the extracts start in 2014).',
    ],
    filers, checks,
  });
})().catch(e => { console.error(e); process.exit(1); });
