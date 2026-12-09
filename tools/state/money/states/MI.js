'use strict';
// Michigan — Department of State, Bureau of Elections, Michigan Transparency Network (MiTN) campaign finance.
// Sources (public, no login):
//  - the annual all-transaction exports (contributions, other receipts, expenditures), 2015 through 2026, from the MiTN
//    "CFR export download" page: every itemized transaction of every committee, with its statement year and sequence number
//  - the MiTN committee search: each committee's filed statements (coverage period, opening and closing balance) and
//    each statement's Report Summary (the summary page as filed)
// Filers: every committee the exports type "Candidate" (legislature, statewide offices, judges, the statewide education
// boards), one record per committee per two-year cycle (odd year + election year, by the statement year), 2015–16 on.
// Contributors: every itemized direct and in-kind contribution, summed per contributor name + city/state as filed.
// Payees: every itemized expenditure (the exports' SUPP rows are sub-detail of another expenditure and are not re-counted).
// raised / spent:
//  - committees linked to a current officeholder: the Report Summary of each campaign statement in the cycle,
//    "Total Contributions and Other Receipts" + "In-Kind Contributions" and "Total Expenditures"; cash = the cycle's last
//    statement's "Ending Balance". Checks per statement: beginning balance = previous ending balance, beginning + received
//    - expended = ending, ending = the filing list's closing balance, and the export's itemized records = the summary's
//    itemized lines.
//  - every other committee: the sum of its itemized receipts (contributions, in-kind, other receipts) and itemized
//    expenditures in the exports; the exports state no totals, so no check.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'MI';
const ETK = 'https://mi-boe.entellitrak.com/etk-mi-boe-prod/page.request.do?page=';
const SEARCH = ETK + 'page.miboeCommitteePublicSearch';
const EXPORT_PAGE = ETK + 'gov.mi.boe.component.cfrexport.page.cfrexportdownload';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MI.json');
const CACHE = path.join(L.RAW, ST, 'search');
const YEARS = [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const KINDS = ['contributions', 'receipts', 'expenditures'];

// an htmx POST of the committee search, cached in RAW/MI/search/
function post(action, form) {
  const body = Object.entries(form).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  const f = path.join(CACHE, action + '-' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 16) + '.txt');
  if (fs.existsSync(f) && fs.statSync(f).size) return Promise.resolve(fs.readFileSync(f, 'utf8'));
  fs.mkdirSync(CACHE, { recursive: true });
  return new Promise((res, rej) => {
    const p = execFile('curl.exe', ['-s', '-f', '--max-time', '180', '-A', 'Mozilla/5.0', '-H', 'HX-Request: true', '-X', 'POST', '--data-binary', '@-', '-H', 'Content-Type: application/x-www-form-urlencoded', SEARCH + '&action=' + action], { maxBuffer: 1 << 28, windowsHide: true }, (e, out) => {
      if (e) return rej(new Error(action + ' ' + body + ' ' + e.message));
      if (/System Exception|not allowed/.test(out.slice(0, 5000))) return rej(new Error(action + ' ' + body + ' refused'));
      fs.writeFileSync(f, out); res(out);
    });
    p.stdin.end(body);
  });
}
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

const strip = s => String(s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&ndash;/g, '-').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cents = s => { s = String(s).trim(); const neg = /^\(|^-/.test(s); const v = Math.round(Number(s.replace(/[()$,\s-]/g, '')) * 100); if (!/\d/.test(s) || Number.isNaN(v)) throw new Error('bad amount ' + s); return neg ? -v : v; };
const $ = c => c / 100;
const iso = s => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const cycleOf = y => { const e = y % 2 ? y + 1 : y; return `${e - 1}–${String(e).slice(2)}`; };
const top1 = m => { let k = '', v = -Infinity; for (const [a, b] of m) if (b > v) { k = a; v = b; } return k; };
const bump = (m, k, v = 1) => { if (k) m.set(k, (m.get(k) || 0) + v); };
// the result list items (dt/dd pairs) of a search or section fragment
function items(h) {
  const i = h.indexOf('<ul class="block sm:hidden">'); if (i < 0) return [];
  const j = h.indexOf('</ul>', i);
  return h.slice(i, j).split(/<li\b/).slice(1).map(li => { const o = { _html: li }; for (const m of li.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) o[strip(m[1])] = m[2]; return o; });
}

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ');
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const words = s => norm(s).split(/\s+/).filter(w => w && !SUFFIX.has(w));
const NICK = [['william', 'bill', 'will', 'billy'], ['michael', 'mike'], ['james', 'jim', 'jimmy'], ['joseph', 'joe'], ['robert', 'bob', 'rob', 'bobby'], ['thomas', 'tom', 'tommy'], ['nicholas', 'nick'], ['christopher', 'chris'], ['john', 'jack', 'jon'], ['pamela', 'pam'], ['katherine', 'kathy', 'kate', 'katie', 'kathleen'], ['stephen', 'steve', 'steven'], ['matthew', 'matt'], ['joshua', 'josh'], ['jennifer', 'jen', 'jenny'], ['samuel', 'sam'], ['gregory', 'greg'], ['alexander', 'alex'], ['benjamin', 'ben'], ['david', 'dave'], ['richard', 'rick', 'dick', 'rich'], ['edward', 'ed', 'eddie'], ['daniel', 'dan'], ['anthony', 'tony'], ['jeffrey', 'jeff'], ['timothy', 'tim', 'timmy'], ['charles', 'chuck', 'charlie'], ['elizabeth', 'liz', 'beth', 'betsy'], ['deborah', 'debbie', 'deb'], ['susan', 'sue'], ['patricia', 'pat'], ['ronald', 'ron'], ['donald', 'don'], ['kenneth', 'ken'], ['lawrence', 'larry'], ['margaret', 'peggy', 'meg', 'maggie'], ['rebecca', 'becky'], ['nathan', 'nate'], ['randall', 'randy'], ['gerald', 'jerry'], ['frederick', 'fred'], ['raymond', 'ray'], ['andrew', 'andy', 'drew'], ['douglas', 'doug'], ['jonathan', 'jon'], ['abraham', 'abe'], ['phillip', 'phil'], ['philip', 'phil'], ['bradley', 'brad'], ['kimberly', 'kim'], ['jacob', 'jake'], ['theodore', 'ted'], ['zachary', 'zach'], ['jeremy', 'jerry'], ['vincent', 'vince'], ['emily', 'em'], ['dorothy', 'dot'], ['samantha', 'sam']];
const nickOk = (a, b) => NICK.some(g => g.includes(a) && g.includes(b));
const firstOk = (f, first) => f === first || (f.length >= 3 && first.length >= 3 && (f.startsWith(first) || first.startsWith(f))) || nickOk(f, first);
const OFFICE = { lower: 'Representative in State Legislature', upper: 'State Senator', Governor: 'Governor', 'Lieutenant Governor': 'Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State' };
const distNum = s => { const m = /(\d+)/.exec(s || ''); return m ? String(+m[1]) : ''; };

// every itemized transaction of every candidate committee, 2015-2026, aggregated per committee and cycle
async function exportsRead(notes) {
  const coms = new Map();      // cid -> { cid, cyc: Map(cycle -> acc) }
  const bySeq = new Map();     // cid|seq -> { contrib, inkind, direct } (cents) for the summary checks
  let rows = 0, supp = 0;
  const acc = (cid, y) => {
    let c = coms.get(cid); if (!c) coms.set(cid, c = { cid, cyc: new Map() });
    const cy = cycleOf(y); let a = c.cyc.get(cy);
    if (!a) c.cyc.set(cy, a = { cycle: cy, end: y % 2 ? y + 1 : y, names: new Map(), cand: new Map(), seats: new Map(), party: new Map(), raised: 0, spent: 0, kinds: {}, donors: new Map(), payees: new Map(), lo: null, hi: null, years: new Set() });
    a.years.add(y); return a;
  };
  const seqAcc = (cid, seq) => { const k = cid + '|' + seq; let s = bySeq.get(k); if (!s) bySeq.set(k, s = { contrib: 0, inkind: 0, direct: 0 }); return s; };
  for (const y of YEARS) for (const kind of KINDS) {
    const name = `${y}_mi_cfr_${kind}`;
    const dir = path.join(L.RAW, ST, name);
    if (!fs.existsSync(dir)) L.unzip(L.local(ST, name + '.zip'), name);
    for (const fn of fs.readdirSync(dir).filter(f => /\.txt$/.test(f)).sort()) {
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, fn), 'latin1'), crlfDelay: Infinity });
      let head = null;
      for await (const line of rl) {
        const c = line.split('\t');
        if (!head) { head = Object.fromEntries(c.map((k, i) => [k.trim(), i])); continue; }
        if (c[head.com_type] !== 'Candidate') continue;
        const g = k => sp(c[head[k]]);
        rows++;
        const cid = g('cfr_com_id'), sy = +g('doc_stmnt_year') || y;
        const a = acc(cid, sy);
        bump(a.names, g('com_legal_name'));
        bump(a.cand, [g('can_first_name'), g('can_last_name')].filter(Boolean).join(' '));
        if (g('can_office_sought')) bump(a.seats, g('can_office_sought') + '|' + g('can_district_sought'));
        bump(a.party, g('can_political_party'));
        const amt = cents(g('amount') || '0');
        const d = iso(g(kind === 'expenditures' ? 'exp_date' : 'received_date'));
        if (d && d >= '2000' && d <= '2027') { if (!a.lo || d < a.lo) a.lo = d; if (!a.hi || d > a.hi) a.hi = d; }
        const S = seqAcc(cid, g('doc_seq_no'));
        if (kind === 'expenditures') {
          const type = g('expenditure_type');
          if (type === 'SUPP') { supp++; continue; }   // sub-detail of another expenditure line
          if (/^Direct Expenditures/.test(type)) S.direct += amt;
          if (!/^In-Kind/.test(type)) a.spent += amt;
          const who = [g('payee_f_name'), g('payee_l_name_or_org')].filter(Boolean).join(' ');
          const k = fold(who);
          let p = a.payees.get(k); if (!p) a.payees.set(k, p = { name: who, c: 0, n: 0, pur: new Map() });
          p.c += amt; p.n++; bump(p.pur, g('purpose') || g('exp_desc') || type, amt);
        } else {
          const type = g('contribtype');
          a.raised += amt; a.kinds[type] = (a.kinds[type] || 0) + amt;
          const inkind = kind === 'receipts' && /^In-Kind/.test(type);
          if (kind === 'contributions') S.contrib += amt;
          if (inkind) S.inkind += amt;
          if (kind === 'receipts' && !inkind) continue;  // interest, refunds and other non-contribution receipts: in raised only
          const P = kind === 'contributions' ? 'contributor_' : 'payer_';
          const who = [g(P + 'f_name'), g(P + 'l_name_or_org')].filter(Boolean).join(' ');
          const place = [g(P + 'city'), g(P + 'state')].filter(Boolean).join(', ');
          const k = fold(who) + '|' + fold(place);
          let o = a.donors.get(k); if (!o) a.donors.set(k, o = { name: who, c: 0, n: 0, place, occ: new Map() });
          o.c += amt; o.n++; bump(o.occ, [g(P + 'occupation'), g(P + 'employer')].filter(Boolean).join(', '));
        }
      }
    }
  }
  notes.push(`${rows} itemized candidate-committee transaction rows in the 2015–2026 exports; ${supp} expenditure SUPP rows (sub-detail of another listed expenditure) not counted again`);
  return { coms, bySeq };
}

// a statement's Report Summary (summary page) as filed
async function summary(committee, id) {
  const f = path.join(L.RAW, ST, 'summary', id + '.pdf');
  if (!fs.existsSync(f)) {
    const b64 = await post('showFilingSummaryReport', { parameters: JSON.stringify({ committee, id }) });
    if (!/^JVBER/.test(b64.trim())) throw new Error('summary report ' + id + ' not a PDF');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(b64.trim(), 'base64'));
  }
  const raw = require('child_process').execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const pages = raw.split('\f'); const spg = pages.find(p => /^\s*Summary Page/m.test(p));
  if (!spg) throw new Error('no summary page in ' + id);
  const o = {};
  for (const line of spg.split('\n')) { const m = /^([A-Za-z][A-Za-z ()$.,'\/-]*?[A-Za-z)])\s+(-?\(?[\d,]*\.\d\d\)?)(?:\s+(-?\(?[\d,]*\.\d\d\)?))?\s*$/.exec(line.trim()); if (m) o[m[1]] = cents(m[2]); }
  for (const k of ['Total Contributions and Other Receipts', 'Total Expenditures', 'Ending Balance', 'Ending Balance of Last Report Filed', 'Amount Received During Reporting Period', 'Amount Expended During Reporting Period']) if (o[k] == null) throw new Error(`summary ${id}: no "${k}" line`);
  return o;
}

// a committee's campaign statements from the MiTN filing list (amended statements replace the ones they refer to)
const sform = { option: 'committee', sortColumn: 'committeeId', sortDirection: 'asc', perPage: '100' };
for (const k of ['committeeId', 'committeeType', 'committeeStatus', 'committeeName', 'committeeAcronym']) sform['form.' + k] = '';
async function statements(cid) {
  const n0 = s => String(s).replace(/^0+/, '');
  let rec = [];
  for (const q of [...new Set([cid, n0(cid)])]) {
    const res = items(await post('search', { ...sform, 'form.committeeId': q }));
    rec = res.map(r => ({ id: +((/id&quot; : (\d+)/.exec(r._html) || /id: (\d+)/.exec(r._html) || [])[1]), cid: strip(r['Committee ID'] || '') })).filter(r => n0(r.cid) === n0(cid));
    if (rec.length) break;
  }
  if (rec.length !== 1) throw new Error('committee search returned ' + rec.length);
  const fl = items(await post('showCommitteeSection', { section: 'filings', parameters: JSON.stringify({ id: rec[0].id }) }));
  let st = fl.filter(r => strip(r['Document Type'] || '') === 'Campaign Statements').map(r => {
    const per = strip(r['Coverge Period'] || r['Coverage Period'] || ''); const d = per.split(' - ').map(iso);
    return { year: +strip(r['Statement Year'] || ''), name: strip(r['Statement Year'] || '') + ' ' + strip(r['Document Name'] || ''), from: d[0], to: d[1], close: strip(r['Closing Balance'] || ''), seq: strip(r['Sequence Number'] || ''), refers: strip(r['Refers to Seq No'] || ''), sid: +((/data-filing-summary-report-download="(\d+)"/.exec(r._html) || [])[1] || 0) };
  });
  const replaced = new Set(st.map(s => s.refers).filter(Boolean));
  st = st.filter(s => !replaced.has(s.seq) && s.to && s.year >= YEARS[0]).sort((a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from));
  return { mid: rec[0].id, st };
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const notes = [];
  const { coms, bySeq } = await exportsRead(notes);
  console.log(coms.size, 'candidate committees;', [...coms.values()].reduce((a, c) => a + c.cyc.size, 0), 'committee-cycles');

  // roster links: candidate name and a filed office/district matching the officeholder's current seat (any cycle);
  // else, if exactly one committee of that name sought one of the roster offices, that one
  const cand = [...coms.values()].map(c => {
    const offices = new Set(), firsts = new Set(), lasts = new Set(), recent = new Set(), names = new Set();
    for (const a of c.cyc.values()) { for (const k of a.seats.keys()) { const [o, d] = k.split('|'); const leg = /State Senator|State Legislature/.test(o); offices.add(o + '|' + distNum(d)); if (a.end >= 2024) recent.add(o + '|' + (leg ? distNum(d) : '')); } for (const n of a.cand.keys()) { names.add(n); const w = words(n); if (w.length) { firsts.add(w[0]); lasts.add(w[w.length - 1]); for (const x of w.slice(1)) lasts.add(x); if (w.length > 2) lasts.add(w[w.length - 2] + w[w.length - 1]); } } }   // "DE BOER" = DeBoer
    return { cid: c.cid, offices, firsts, lasts, recent, names };
  });
  const link = new Map(), unmatched = [], lastOnly = [];
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1];
    const off = OFFICE[p.office];
    const nameOk = c => c.lasts.has(last) && [...c.firsts].some(f => firstOk(f, first));
    const seat = c => [...c.offices].some(x => { const [o, d] = x.split('|'); return o === off && (p.office !== 'lower' && p.office !== 'upper' || d === String(+p.district)); });
    let hits = cand.filter(c => nameOk(c) && seat(c));
    // first name filed differently (e.g. "RACHELLLE", "KARROLL", "JASPER" for Jaz): same last name and the same seat in
    // the current or previous cycle, when exactly one committee fits
    if (!hits.length) { const h3 = cand.filter(c => c.lasts.has(last) && c.recent.has(off + '|' + (p.office === 'lower' || p.office === 'upper' ? String(+p.district) : ''))); if (h3.length === 1) { hits = h3; lastOnly.push(`${p.name} → committee ${h3[0].cid} (${[...h3[0].names].join(', ')})`); } }
    if (!hits.length) { const h2 = cand.filter(c => nameOk(c) && [...c.offices].some(x => Object.values(OFFICE).includes(x.split('|')[0]))); if (h2.length === 1) hits = h2; else { unmatched.push(`${p.name} (${p.office} ${p.district || ''}): ${h2.length ? h2.length + ' committees of that name for other offices' : 'no candidate committee of that name'}`); continue; } }
    for (const c of hits) { if (link.has(c.cid) && link.get(c.cid).id !== p.id) { unmatched.push(`${p.name}: committee ${c.cid} also matches ${link.get(c.cid).name}`); link.delete(c.cid); continue; } link.set(c.cid, p); }
  }
  console.log(link.size, 'committees linked to', new Set([...link.values()].map(p => p.id)).size, 'officeholders;', unmatched.length, 'officeholders not linked');
  for (const u of unmatched) console.log('  ' + u);

  // linked committees: filed statements + report summaries
  const official = new Map(), checks = [], errors = [];
  await pool([...link.keys()], 4, async cid => {
    const p = link.get(cid); const who = p.id;
    try {
      const { mid, st } = await statements(cid);
      let prevEnd = null; const per = new Map();
      for (const s of st) {
        const cy = cycleOf(s.year);
        let o = per.get(cy); if (!o) per.set(cy, o = { raised: 0, spent: 0, cash: null, from: s.from, to: s.to, ok: true, why: '' });
        if (!s.sid) { o.ok = false; o.why = 'no Report Summary listed for ' + s.name; continue; }
        let S; try { S = await summary(mid, s.sid); } catch (e) { o.ok = false; o.why = e.message; continue; }
        const T = bySeq.get(cid + '|' + s.seq) || { contrib: 0, inkind: 0, direct: 0 };
        const nm = `${cy} · committee ${cid} ${s.name} (${s.seq})`;
        // scoped to this committee's record for this cycle (the filer record's committee label)
        const ca = coms.get(cid).cyc.get(cy);
        const chk = (what, ours, off) => checks.push({ who, cycle: cy, committee: ca ? `${top1(ca.names)} (${cid})` : undefined, what: nm + ': ' + what, ours: $(ours), official: $(off) });
        const begin = S['Ending Balance of Last Report Filed'], end = S['Ending Balance'];
        if (prevEnd != null) chk('beginning balance = previous statement ending balance', begin, prevEnd);
        chk('beginning + received − expended = ending balance', begin + S['Amount Received During Reporting Period'] - S['Amount Expended During Reporting Period'], end);
        if (s.close) chk('ending balance = filing list closing balance', end, cents(s.close));
        chk('itemized contribution records in the export = summary itemized contributions', T.contrib, S['Itemized Contributions'] || 0);
        chk('in-kind contribution records in the export = summary in-kind contributions', T.inkind, S['In-Kind Contributions'] || 0);
        chk('direct expenditure records in the export = summary itemized expenditure', T.direct, S['Itemized Expenditure'] || 0);
        prevEnd = end;
        o.raised += S['Total Contributions and Other Receipts'] + (S['In-Kind Contributions'] || 0); o.spent += S['Total Expenditures'];
        o.cash = end; if (s.from < o.from) o.from = s.from; o.to = s.to;
      }
      official.set(cid, per);
    } catch (e) { errors.push(`${p.name} committee ${cid}: ${e.message}`); }
  });
  for (const e of errors) console.log('  statements not read: ' + e);

  const now = new Date().toISOString().slice(0, 10);
  const filers = []; let contribRows = 0, payeeRows = 0, fromSummary = 0, partial = [];
  for (const c of coms.values()) {
    const p = link.get(c.cid) || null;
    for (const a of [...c.cyc.values()].sort((x, y) => x.end - y.end)) {
      const seat = top1(a.seats); const [off, dist] = seat ? seat.split('|') : [null, null];
      const leg = /State Senator|State Legislature/.test(off || '');
      const contributors = [...a.donors.values()].sort((x, y) => y.c - x.c).map(d => [d.name, $(d.c), d.n, d.place, top1(d.occ)]);
      const payees = [...a.payees.values()].sort((x, y) => y.c - x.c).map(x => [x.name, $(x.c), x.n, top1(x.pur)]);
      contribRows += contributors.length; payeeRows += payees.length;
      const O = p && official.has(c.cid) ? official.get(c.cid).get(a.cycle) : null;
      if (O && !O.ok) partial.push(`${p.name} ${a.cycle}: ${O.why}`);
      const use = O && O.ok;
      if (use) fromSummary++;
      const cname = top1(a.names);
      filers.push({
        name: top1(a.cand) || cname, office: p ? p.office : off || null, district: p ? (p.district || null) : (dist ? (leg ? distNum(dist) : dist) : null),
        party: p ? p.party : top1(a.party) || null, committee: `${cname} (${c.cid})`, id: p ? p.id : null, cycle: a.cycle,
        from: use ? O.from : `${a.end - 1}-01-01`, to: use ? O.to : (a.end * 1 >= +now.slice(0, 4) ? (a.hi && a.hi < now ? a.hi : now) : `${a.end}-12-31`),
        raised: $(use ? O.raised : a.raised), spent: $(use ? O.spent : a.spent), cash: use ? $(O.cash) : null,
        top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees,
        kinds: Object.fromEntries(Object.entries(a.kinds).map(([k, v]) => [k, $(v)])),
        src: { url: SEARCH, label: `Michigan Transparency Network: ${cname} (committee ID ${c.cid})` },
      });
    }
  }
  notes.push('Totals for committees of current officeholders are the filed Report Summaries; for every other committee, raised and spent are the sums of the itemized transactions in the MiTN exports (contributions of $50 or less need not be itemized).');
  if (partial.length) notes.push('Report Summaries not read (itemized sums used for that cycle): ' + partial.join('; '));
  if (errors.length) notes.push('Filing lists not read: ' + errors.join('; '));
  if (lastOnly.length) notes.push('Linked by last name and the same seat (first name filed differently): ' + lastOnly.join('; '));
  if (unmatched.length) notes.push('Officeholders with no candidate committee matched by name and office: ' + unmatched.join('; '));
  console.log(notes.join('\n'));
  console.log('filer records', filers.length, '· from summaries', fromSummary, '· contributor rows', contribRows, '· payee rows', payeeRows, '· linked records', filers.filter(f => f.id).length);
  L.write(ST, {
    authority: 'Michigan Department of State, Bureau of Elections (Michigan Transparency Network)',
    cycle: `2015–16 to ${cycleOf(+now.slice(0, 4))}`,
    sources: [{ url: EXPORT_PAGE, label: 'MiTN campaign finance exports: contributions, other receipts and expenditures, 2015–2026' }, { url: SEARCH, label: 'MiTN committee search: filed campaign statements and report summaries' }],
    filers, checks, notes,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
