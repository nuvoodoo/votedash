'use strict';
// Michigan — Department of State, Bureau of Elections, Michigan Transparency Network (MiTN) campaign finance.
// Sources (public, no login):
//  - the annual all-transaction exports (contributions, other receipts, expenditures) for 2025 and 2026
//    (MiTN "CFR export download" page), which carry every itemized transaction with its statement's sequence number
//  - the MiTN committee search: each committee's filed statements (coverage period, opening and closing balance) and
//    each statement's Report Summary (the summary page as filed)
// Period: Jan 1, 2025 through the end of the latest campaign statement filed (Michigan's candidate committees report on
// their own election cycles, so the 2025-26 window is used), statements whose coverage ends in 2025 or later.
// raised = the statements' "Total Contributions and Other Receipts" plus "In-Kind Contributions" (this period), summed;
// spent = their "Total Expenditures"; cash = the latest statement's "Ending Balance".
// top = itemized direct and in-kind contributions on those statements, summed by contributor name as filed.
// Checks per statement: (a) itemized records in the export = the summary page's itemized lines; (b) the beginning balance
// = the previous statement's ending balance, beginning + received - expended = ending, and the summary page's ending
// balance = the closing balance on the committee's filing list.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');
const { execFile } = require('child_process');
const L = require('../lib');

const ST = 'MI';
const ETK = 'https://mi-boe.entellitrak.com/etk-mi-boe-prod/page.request.do?page=';
const SEARCH = ETK + 'page.miboeCommitteePublicSearch';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/MI.json');
const CACHE = path.join(L.RAW, ST, 'search');
const FROM = '2025-01-01';
// the export files listed on the CFR export download page (id = its download id)
const EXPORTS = [['Contribution', 2025, 24677, '2025_mi_cfr_contributions.zip'], ['Contribution', 2026, 24684, '2026_mi_cfr_contributions.zip'], ['Receipts', 2025, 24676, '2025_mi_cfr_receipts.zip'], ['Receipts', 2026, 24683, '2026_mi_cfr_receipts.zip'], ['Expenditure', 2025, 24673, '2025_mi_cfr_expenditures.zip'], ['Expenditure', 2026, 24682, '2026_mi_cfr_expenditures.zip']];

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
// the result list items (dt/dd pairs) of a search or section fragment
function items(h) {
  const i = h.indexOf('<ul class="block sm:hidden">'); if (i < 0) return [];
  const j = h.indexOf('</ul>', i);
  return h.slice(i, j).split(/<li\b/).slice(1).map(li => { const o = { _html: li }; for (const m of li.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) o[strip(m[1])] = m[2]; return o; });
}

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ');
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const words = s => norm(s).split(/\s+/).filter(w => w && !SUFFIX.has(w));
const NICK = [['william', 'bill', 'will', 'billy'], ['michael', 'mike'], ['james', 'jim', 'jimmy'], ['joseph', 'joe'], ['robert', 'bob', 'rob', 'bobby'], ['thomas', 'tom'], ['nicholas', 'nick'], ['christopher', 'chris'], ['john', 'jack', 'jon'], ['pamela', 'pam'], ['katherine', 'kathy', 'kate', 'katie', 'kathleen'], ['stephen', 'steve', 'steven'], ['matthew', 'matt'], ['joshua', 'josh'], ['jennifer', 'jen', 'jenny'], ['samuel', 'sam'], ['gregory', 'greg'], ['alexander', 'alex'], ['benjamin', 'ben'], ['david', 'dave'], ['richard', 'rick', 'dick', 'rich'], ['edward', 'ed', 'eddie'], ['daniel', 'dan'], ['anthony', 'tony'], ['jeffrey', 'jeff'], ['timothy', 'tim'], ['charles', 'chuck', 'charlie'], ['elizabeth', 'liz', 'beth', 'betsy'], ['deborah', 'debbie', 'deb'], ['susan', 'sue'], ['patricia', 'pat'], ['ronald', 'ron'], ['donald', 'don'], ['kenneth', 'ken'], ['lawrence', 'larry'], ['margaret', 'peggy', 'meg', 'maggie'], ['rebecca', 'becky'], ['nathan', 'nate'], ['randall', 'randy'], ['gerald', 'jerry'], ['frederick', 'fred'], ['raymond', 'ray'], ['andrew', 'andy', 'drew'], ['douglas', 'doug'], ['jonathan', 'jon'], ['abraham', 'abe'], ['phillip', 'phil'], ['philip', 'phil'], ['bradley', 'brad'], ['kimberly', 'kim'], ['jacob', 'jake'], ['william', 'billy'], ['theodore', 'ted'], ['zachary', 'zach'], ['jeremy', 'jerry'], ['vincent', 'vince'], ['emily', 'em'], ['dorothy', 'dot'], ['samantha', 'sam'], ['thomas', 'tommy'], ['timothy', 'timmy']];
const nickOk = (a, b) => NICK.some(g => g.includes(a) && g.includes(b));
const firstOk = (f, first) => f === first || (f.length >= 3 && first.length >= 3 && (f.startsWith(first) || first.startsWith(f))) || nickOk(f, first);
const OFFICE = { lower: 'Representative in State Legislature', upper: 'State Senator', Governor: 'Governor', 'Lieutenant Governor': 'Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State' };
const distNum = s => { const m = /(\d+)/.exec(s || ''); return m ? String(+m[1]) : ''; };

// every itemized transaction of a candidate committee in the 2025 and 2026 exports
async function exportsRead() {
  const coms = new Map(), tx = [];
  for (const [kind, year, id, name] of EXPORTS) {
    const zip = L.get(ST, `${ETK}gov.mi.boe.component.cfrexport.page.cfrexportfile&id=${id}`, name);
    const dir = path.join(L.RAW, ST, name.replace(/\.zip$/, ''));
    if (!fs.existsSync(dir)) L.unzip(zip, dir);
    for (const fn of fs.readdirSync(dir).filter(f => /\.txt$/.test(f)).sort()) {
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, fn), 'latin1'), crlfDelay: Infinity });
      let head = null;
      for await (const line of rl) {
        const c = line.split('\t');
        if (!head) { head = Object.fromEntries(c.map((k, i) => [k.trim(), i])); continue; }
        if (c[head.com_type] !== 'Candidate') continue;
        const g = k => (c[head[k]] || '').trim();
        const cid = g('cfr_com_id');
        if (!coms.has(cid)) coms.set(cid, { cid, name: g('com_legal_name'), first: g('can_first_name'), last: g('can_last_name'), offices: new Set() });
        if (g('can_office_sought')) coms.get(cid).offices.add(g('can_office_sought') + '|' + distNum(g('can_district_sought')));
        if (kind === 'Expenditure') tx.push({ kind, cid, seq: g('doc_seq_no'), type: g('expenditure_type'), amount: cents(g('amount') || '0') });
        else tx.push({ kind, cid, seq: g('doc_seq_no'), type: g('contribtype'), who: [g(kind === 'Contribution' ? 'contributor_f_name' : 'payer_f_name'), g(kind === 'Contribution' ? 'contributor_l_name_or_org' : 'payer_l_name_or_org')].filter(Boolean).join(' '), amount: cents(g('amount') || '0'), rtype: g('receipttype') });
      }
    }
  }
  return { coms, tx };
}

// a statement's Report Summary (summary page) as filed
async function summary(committee, id) {
  const f = path.join(L.RAW, ST, 'summary', id + '.pdf');
  if (!fs.existsSync(f)) {
    const b64 = await post('showFilingSummaryReport', { parameters: JSON.stringify({ committee, id }) });
    if (!/^JVBER/.test(b64.trim())) throw new Error('summary report ' + id + ' not a PDF');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(b64.trim(), 'base64'));
  }
  const raw = require('child_process').execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  const pages = raw.split('\f'); const sp = pages.find(p => /^\s*Summary Page/m.test(p));
  if (!sp) throw new Error('no summary page in ' + id);
  const o = {};
  for (const line of sp.split('\n')) { const m = /^([A-Za-z][A-Za-z ()$.,'\/-]*?[A-Za-z)])\s+(-?\(?[\d,]*\.\d\d\)?)(?:\s+(-?\(?[\d,]*\.\d\d\)?))?\s*$/.exec(line.trim()); if (m) o[m[1]] = cents(m[2]); }
  return o;
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const { coms, tx } = await exportsRead();
  console.log(coms.size, 'candidate committees with itemized transactions in 2025-26;', tx.length, 'transactions');
  const cand = [...coms.values()];
  const match = [], unmatched = [];
  for (const p of roster) {
    const w = words(p.name), first = w[0], last = w[w.length - 1];
    const off = OFFICE[p.office];
    const nameOk = c => { const cl = words(c.last); if (!cl.length || cl[cl.length - 1] !== last && !cl.includes(last)) return false; return words(c.first).some(f => firstOk(f, first)); };
    const seat = c => [...c.offices].some(x => { const [o, d] = x.split('|'); return o === off && (p.office !== 'lower' && p.office !== 'upper' || d === String(+p.district)); });
    let hits = cand.filter(c => nameOk(c) && seat(c)), how = 'same';
    if (!hits.length) { how = 'other office'; hits = cand.filter(c => nameOk(c) && [...c.offices].some(x => Object.values(OFFICE).includes(x.split('|')[0]))); }
    if (hits.length === 1) match.push({ p, c: hits[0], how });
    else unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${hits.length ? hits.map(c => c.name + ' [' + [...c.offices].join(', ') + ']').join('; ') : 'no candidate committee with 2025-26 transactions'})`);
  }
  const seen = new Map(); for (const m of match) seen.set(m.c.cid, (seen.get(m.c.cid) || 0) + 1);
  const uniq = match.filter(m => seen.get(m.c.cid) === 1);
  for (const m of match.filter(m => seen.get(m.c.cid) > 1)) unmatched.push(`${m.p.name}: committee shared with another officeholder`);
  console.log(uniq.length, 'matched;', unmatched.length, 'not matched');
  for (const u of unmatched) console.log('  ' + u);
  for (const m of uniq.filter(m => m.how !== 'same')) console.log(`  ${m.how}: ${m.p.name} (${m.p.office} ${m.p.district}) -> ${m.c.name} [${[...m.c.offices].join(', ')}]`);

  const bySeq = new Map(); for (const t of tx) { const k = t.cid + '|' + t.seq; if (!bySeq.has(k)) bySeq.set(k, []); bySeq.get(k).push(t); }
  const only = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null;
  const filers = [], checks = [], errors = [];
  const sform = { option: 'committee', sortColumn: 'committeeId', sortDirection: 'asc', perPage: '100' };
  for (const k of ['committeeId', 'committeeType', 'committeeStatus', 'committeeName', 'committeeAcronym']) sform['form.' + k] = '';
  await pool(uniq.filter(m => !only || only.test(m.p.name)), 4, async m => { try { await one(m); } catch (e) { errors.push(`${m.p.name} ${m.c.cid}: ${e.message}`); } });
  async function one({ p, c }) {
    const who = p.id, mine = [];
    const chk = (what, ours, official) => mine.push({ who, what, ours: $(ours), official: $(official) });
    // the committee's MiTN record (internal id) by its committee ID
    // (the exports zero-pad committee IDs to 7 digits; older committees are listed unpadded)
    const n0 = s => String(s).replace(/^0+/, '');
    let rec = [];
    for (const q of [...new Set([c.cid, n0(c.cid)])]) {
      const res = items(await post('search', { ...sform, 'form.committeeId': q }));
      rec = res.map(r => ({ id: +((/id&quot; : (\d+)/.exec(r._html) || /id: (\d+)/.exec(r._html) || [])[1]), cid: strip(r['Committee ID'] || '') })).filter(r => n0(r.cid) === n0(c.cid));
      if (rec.length) break;
    }
    if (rec.length !== 1) throw new Error('committee search returned ' + rec.length);
    const fl = items(await post('showCommitteeSection', { section: 'filings', parameters: JSON.stringify({ id: rec[0].id }) }));
    let st = fl.filter(r => strip(r['Document Type'] || '') === 'Campaign Statements').map(r => {
      const per = strip(r['Coverge Period'] || r['Coverage Period'] || ''); const d = per.split(' - ').map(iso);
      return { name: strip(r['Statement Year'] || '') + ' ' + strip(r['Document Name'] || ''), from: d[0], to: d[1], open: strip(r['Opening Balance'] || ''), close: strip(r['Closing Balance'] || ''), seq: strip(r['Sequence Number'] || ''), refers: strip(r['Refers to Seq No'] || ''), status: strip(r['Status'] || ''), sid: +((/data-filing-summary-report-download="(\d+)"/.exec(r._html) || [])[1] || 0) };
    });
    // an amended statement replaces the one it refers to
    const replaced = new Set(st.map(s => s.refers).filter(Boolean));
    st = st.filter(s => !replaced.has(s.seq) && s.to && s.to >= FROM).sort((a, b) => a.to.localeCompare(b.to));
    if (process.env.DEBUG) console.log(p.name, c.cid, rec[0].id, st.map(s => [s.name, s.from, s.to, s.seq, s.refers, s.status, s.sid, s.open, s.close]));
    if (!st.length) throw new Error('no campaign statement covering 2025-26');
    let prevEnd = null, raised = 0, spent = 0; const tally = new Map();
    for (const s of st) {
      if (!s.sid) throw new Error('no summary report for ' + s.name);
      const S = await summary(rec[0].id, s.sid);
      const T = bySeq.get(c.cid + '|' + s.seq) || [];
      const sum = f => T.filter(f).reduce((a, t) => a + t.amount, 0);
      if (process.env.DEBUG) { const by = {}; for (const t of T) { const k = t.kind + ':' + t.type + (t.rtype ? ':' + t.rtype : ''); by[k] = $((by[k] || 0) * 100 + t.amount); } console.log(' ', s.name, s.seq, S, by); }
      const nm = s.name + ' (' + s.seq + ')';
      const begin = S['Ending Balance of Last Report Filed'], end = S['Ending Balance'];
      if (prevEnd != null) chk('chain ' + nm, begin, prevEnd);
      chk('begin+received-expended=end ' + nm, begin + S['Amount Received During Reporting Period'] - S['Amount Expended During Reporting Period'], end);
      chk('ending balance = filing list closing balance ' + nm, end, cents(s.close));
      chk('itemized contributions ' + nm, sum(t => t.kind === 'Contribution'), S['Itemized Contributions'] || 0);
      chk('in-kind contributions ' + nm, sum(t => t.kind === 'Receipts' && /In-Kind/i.test(t.type)), S['In-Kind Contributions'] || 0);
      chk('direct expenditure records = total expenditures ' + nm, sum(t => t.kind === 'Expenditure' && t.type === 'Direct Expenditures'), S['Total Expenditures']);
      prevEnd = end;
      raised += S['Total Contributions and Other Receipts'] + (S['In-Kind Contributions'] || 0); spent += S['Total Expenditures'];
      for (const t of T) if (t.kind === 'Contribution' || (t.kind === 'Receipts' && /In-Kind/i.test(t.type))) tally.set(t.who, (tally.get(t.who) || 0) + t.amount);
    }
    const nm = c.first + ' ' + c.last;
    filers.push({ name: nm, office: p.office, district: p.district, party: p.party, committee: c.name, id: p.id, from: st[0].from < FROM ? FROM : st[0].from, to: st[st.length - 1].to, raised: $(raised), spent: $(spent), cash: $(prevEnd), top: [...tally].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => [k, $(v)]), src: { url: SEARCH, label: `Michigan Transparency Network committee search: ${c.name} (committee ID ${c.cid})` } });
    checks.push(...mine);
  }
  for (const e of errors) console.log('  not read: ' + e);
  const order = new Map(roster.map((p, i) => [p.id, i])); filers.sort((a, b) => order.get(a.id) - order.get(b.id));
  if (process.env.DEBUG) { for (const c of checks.filter(c => c.ours !== c.official)) console.log('FAIL', roster.find(p => p.id === c.who).name, c.what, c.ours, c.official); return; }
  const out = L.write(ST, {
    authority: 'Michigan Department of State, Bureau of Elections (Michigan Transparency Network)',
    cycle: '2025–26',
    sources: [{ url: ETK + 'gov.mi.boe.component.cfrexport.page.cfrexportdownload', label: 'MiTN campaign finance exports: contributions, other receipts and expenditures, 2025 and 2026' }, { url: SEARCH, label: 'MiTN committee search: filed campaign statements and report summaries' }],
    filers, checks,
  });
  for (const d of out.dropped) console.log('  dropped ' + d.name + ': ' + d.why);
  for (const c of out.checks.failed) console.log('  FAIL ' + roster.find(p => p.id === c.who).name + ' ' + c.what + ': ours ' + c.ours + ' vs ' + c.official);
}
main().catch(e => { console.error(e); process.exit(1); });
