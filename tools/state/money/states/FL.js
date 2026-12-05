'use strict';
// Florida â€” Department of State, Division of Elections (dos.elections.myflorida.com).
//  * Candidate list download (candidates/extractCanList.asp): every state candidate's campaign account for an election.
//  * "Campaign Finance Activity" (cgi-bin/TreSel.exe): an account's treasurer's reports, one row per filing period with
//    the stated monetary contributions, loans, in-kind, expenditures, other distributions and fund transfers, plus the
//    stated "All Dates (Totals)" row.
//  * Campaign Finance Database (cgi-bin/contrib.exe, cgi-bin/expend.exe, tab-delimited): itemized contributions and
//    expenditures of every candidate for an office in an election.
// Cycle = the election the account was opened for (Florida's own unit), every election from 2016 on, including specials
// and accounts already open for 2028/2030. Offices: every state office the Division files (legislature, Governor and
// Cabinet, Supreme Court, District Courts of Appeal, circuit judges, state attorneys, public defenders).
// raised = stated monetary + loans + in-kind contributions; spent = stated expenditures; the activity pages state no cash
// balance, so cash is null.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const zlib = require('zlib');
const L = require('../lib');

const ST = 'FL';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/FL.json';
const SITE = 'https://dos.elections.myflorida.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST);
const STATE_OFFICES = new Set(['STR', 'STS', 'GOV', 'LTG', 'ATG', 'CFO', 'AGR', 'CMP', 'TRE', 'EDU', 'SEC', 'SCJ', 'DCA', 'CTJ', 'STA', 'PUB']);
fs.mkdirSync(DIR, { recursive: true });

const cents = v => Math.round(L.num(String(v).replace(/[$]/g, '')) * 100);
const usd = c => c / 100;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(d).trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const form = o => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

// POST requests cached as RAW/FL/{name}, one at a time (the site answers bursts with a bot challenge, which is never
// worked around: on a challenge or error page the request waits and retries)
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const okFile = f => { if (!fs.existsSync(f) || !fs.statSync(f).size) return false; const fd = fs.openSync(f, 'r'), b = Buffer.alloc(1200), n = fs.readSync(fd, b, 0, 1200, 0); fs.closeSync(fd); const head = b.toString('utf8', 0, n); return !/^error code|<title>Just a moment|<H1>Error in|problems encountered while processing/i.test(head); };
let fetched = 0;
function fetchAll(jobs) {
  for (const j of jobs) {
    const f = path.join(DIR, j.name);
    if (okFile(f)) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    for (let attempt = 0; attempt < 4 && !okFile(f); attempt++) {
      sleep(attempt ? 60000 * attempt : 200);
      try { execFileSync('curl.exe', ['-s', '--max-time', '900', '-A', UA, '--data', j.data, '-o', f, j.url], { windowsHide: true }); } catch (e) { /* retried */ }
    }
    if (!okFile(f)) { if (fs.existsSync(f)) fs.unlinkSync(f); throw new Error('download failed (error page or bot challenge): ' + j.name); }
    if (++fetched % 200 === 0) console.log('fetched', fetched);
  }
}
const tsv = f => { const raw = L.text(f).split(/\r?\n/).filter(Boolean), ncol = raw[0].split('\t').length, lines = []; for (let i = 0, cur = ''; i < raw.length; i++) { cur = cur ? cur + ' ' + raw[i] : raw[i]; if (cur.split('\t').length >= ncol) { lines.push(cur.split('\t')); cur = ''; } } const h = lines[0].map(s => s.trim()); return lines.slice(1).map(x => Object.fromEntries(h.map((k, i) => [k, (x[i] || '').trim()]))); };

// ---- elections and candidate accounts
function elections() {
  const h = L.text(L.get(ST, `${SITE}/candidates/downloadcanlist.asp`, 'downloadcanlist.html'));
  const m = new Map(); for (const x of h.matchAll(/value="(\d{8}-(?:GEN|S\d\d))">([^<]+)</g)) if (x[1] >= '20160101') m.set(x[1], x[2].trim());
  return m;
}
const canList = e => ({ name: `candidates/${e}.txt`, url: `${SITE}/candidates/extractCanList.asp`, data: form({ elecID: e, office: 'All', status: 'All', cantype: 'STA', FormSubmit: 'Download Candidate List' }) });

// ---- an account's activity page: filing periods and stated totals
const activity = c => ({ name: `activity/${c.AcctNum}.html`, url: `${SITE}/cgi-bin/TreSel.exe`, data: form({ generate: 'Campaign Finance Activity', account: c.AcctNum, CanCom: 'Cand' }) });
function parseActivity(f) {
  const h = L.text(f);
  const cell = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const rows = [];
  for (const tr of h.split(/<\/tr>/i)) {
    const td = [...tr.matchAll(/<TD[^>]*>([\s\S]*?)<\/td>/gi)].map(m => cell(m[1]));
    if (td.length !== 8) continue;
    const v = { mon: cents(td[2]), loa: cents(td[3]), ink: cents(td[4]), exp: cents(td[5]), oth: cents(td[6]), trf: cents(td[7]) };
    if (/All Dates \(Totals\)/.test(td[1])) { rows.total = v; continue; }
    const per = /(\d{2}\/\d{2}\/\d{4}) - (\d{2}\/\d{2}\/\d{4})/.exec(td[1]);
    if (!per) throw new Error('period not read in ' + f + ': ' + td[1]);
    rows.push({ from: iso(per[1]), to: iso(per[2]), flags: (td[0] + ' ' + td[1].replace(per[0], '')).trim(), ...v });
  }
  if (!rows.total && rows.length) throw new Error('no totals row in ' + f);
  return rows;
}
// itemized contributions / expenditures of every candidate for one office in one election (tab-delimited)
const query = { election: '', search_on: 1, CanFName: '', CanLName: '', CanNameSrch: 2, office: '', cdistrict: '', cgroup: '', party: 'All', ComName: '', ComNameSrch: 2, committee: 'All', cfname: '', clname: '', namesearch: 2, ccity: '', cstate: '', czipcode: '', cdollar_minimum: '', cdollar_maximum: '', rowlimit: '', csort1: 'DAT', csort2: 'CAN', cdatefrom: '', cdateto: '', queryformat: 2, Submit: 'Submit' };
const contribs = (elec, office) => ({ name: `contributions/${elec}-${office}.txt`, url: `${SITE}/cgi-bin/contrib.exe`, data: form({ ...query, election: elec, office, coccupation: '' }) });
const expends = (elec, office) => ({ name: `expenditures/${elec}-${office}.txt`, url: `${SITE}/cgi-bin/expend.exe`, data: form({ ...query, election: elec, office, cpurpose: '' }) });
// ---- every committee the Division lists (political committees, ECOs, IXOs, party and affiliated party committees)
const comList = { name: 'committees/list.txt', url: `${SITE}/committees/extractComList.asp`, data: 'FormSubmit=Download' };
const comActivity = a => ({ name: `comm_activity/${a}.html`, url: `${SITE}/cgi-bin/TreSel.exe`, data: form({ generate: 'Campaign Finance Activity', account: a, CanCom: 'Com' }) });
// committee queries have no election: contributions are fetched a month at a time, expenditures a day at a time (the
// expenditure database accepts only a single-day range)
const cquery = { election: 'All', search_on: 4, CanFName: '', CanLName: '', CanNameSrch: 2, office: 'All', cdistrict: '', cgroup: '', party: 'All', ComName: '', ComNameSrch: 2, committee: 'All', cfname: '', clname: '', namesearch: 2, ccity: '', cstate: '', czipcode: '', cdollar_minimum: '', cdollar_maximum: '', rowlimit: '', csort1: 'DAT', csort2: 'CAN', queryformat: 2, Submit: 'Submit' };
const us = d => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;
function commJobs() {
  const jobs = [], end = Date.now();
  for (let y = 2016; y <= 2026; y++) for (let m = 0; m < 12; m++) {
    const a = new Date(Date.UTC(y, m, 1)), b = new Date(Date.UTC(y, m + 1, 0));
    if (a.getTime() > end) continue;
    jobs.push({ name: `comm_contributions/${y}-${String(m + 1).padStart(2, '0')}.txt`, url: `${SITE}/cgi-bin/contrib.exe`, data: form({ ...cquery, coccupation: '', cdatefrom: us(a), cdateto: us(b) }) });
  }
  for (let t = Date.UTC(2016, 0, 1); t <= end; t += 86400000) {
    const d = new Date(t);
    jobs.push({ name: `comm_expenditures/${d.toISOString().slice(0, 10)}.txt`, url: `${SITE}/cgi-bin/expend.exe`, data: form({ ...cquery, cpurpose: '', cdatefrom: us(d), cdateto: us(d) }) });
  }
  return jobs;
}
// the database's candidate label, e.g. "Anderson, Adam C. (REP)(STR)"
const label = c => `${c.NameLast}, ${[c.NameFirst, c.NameMiddle].filter(Boolean).join(' ')} (${c.PartyCode})(${c.OfficeCode})`.replace(/\s+/g, ' ');

const ROSTER_OFFICE = { lower: 'STR', upper: 'STS', 'Attorney General': 'ATG', 'Chief Financial Officer': 'CFO', 'Commissioner of Agriculture': 'AGR', Governor: 'GOV', 'Lieutenant Governor': 'LTG' };

// ---- output: every filer is serialized as soon as it is built (its own discrepancies attached) and written in gzip parts:
// data/FL.json.gz holds the totals of the checks, the sources and the notes; data/FL.1.json.gz, FL.2.json.gz ... hold the filers
const PART = 120e6;
const stat = { n: 0, failed: [], filers: 0, linked: 0 };
const W = (() => {
  const parts = []; let cur = [], size = 0;
  const flush = () => { if (cur.length) { parts.push(zlib.gzipSync('{"filers":[' + cur.join(',') + ']}', { level: 9 })); cur = []; size = 0; } };
  return { add(s) { cur.push(s); size += s.length; if (size > PART) flush(); }, done() { flush(); return parts; } };
})();
// a check is counted; one whose figures differ is published on the filer as a discrepancy (both figures)
function emit(f, bad) {
  delete f.rec;
  if (bad.length) f.issues = bad.map(c => ({ what: c.what, ours: c.ours, official: c.official }));
  for (const c of bad) stat.failed.push({ who: c.who, cycle: c.cycle, committee: c.committee, what: c.what, ours: c.ours, official: c.official });
  stat.filers++; if (f.id) stat.linked++;
  W.add(JSON.stringify(f));
}
const checker = (own, who, cycle, committee) => (what, ours, official) => { stat.n++; if (ours !== official) own.push({ who, cycle, committee, what, ours, official }); };

// contributor / payee accumulators: every contributor summed by name + city/state as filed, every payee by name
const addContributor = (cm, name, place, occ, c) => { const k = name + '|' + place; let e = cm.get(k); if (!e) { e = [name.replace(/\s+/g, ' '), 0, 0, place, occ || '']; cm.set(k, e); } e[1] += c; e[2]++; if (occ) e[4] = occ; };
const finishContributors = cm => [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
const addPayee = (pm, name, c, purpose) => { const n = name.replace(/\s+/g, ' '); let e = pm.get(n); if (!e) { e = [n, 0, 0, purpose || '']; pm.set(n, e); } e[1] += c; e[2]++; };
const finishPayees = pm => [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3]]);
const placeOf = s => (s || '').replace(/\s+\d{5}(-\d{4})?$/, '').trim();
const topOf = contributors => contributors.filter(x => x[1] > 0).slice(0, 10).map(x => [x[0], x[1]]);

// rows of a name shared by several accounts: a row belongs to an account when that account's report period covering the
// row's date states activity of that kind and no other account of the name does; the rest cannot be told apart
function tie(group, rows, kind) {
  const mine = new Map(group.map(a => [a, []])), amb = [];
  for (const x of rows) {
    const d = iso(x.Date);
    const el = d ? group.filter(a => a.rows.some(r => d >= r.from && d <= r.to && (kind === 'con' ? r.mon + r.loa + r.ink : r.exp) > 0)) : [];
    if (el.length === 1) mine.get(el[0]).push(x); else amb.push(x);
  }
  return { mine, amb };
}

function candidates(roster) {
  const elecs = elections();
  fetchAll([...elecs.keys()].map(canList));
  const accounts = [];
  for (const [e, desc] of elecs) for (const c of tsv(path.join(DIR, canList(e).name))) if (STATE_OFFICES.has(c.OfficeCode)) accounts.push({ ...c, elec: e, elecDesc: desc });
  console.log(accounts.length, 'state candidate accounts in', elecs.size, 'elections');
  fetchAll(accounts.map(activity));
  for (const c of accounts) c.rows = parseActivity(path.join(DIR, activity(c).name));
  const pairs = [...new Set(accounts.filter(c => c.rows.length).map(c => c.elec + '|' + c.OfficeCode))].map(k => k.split('|'));
  fetchAll(pairs.flatMap(([e, o]) => [contribs(e, o), expends(e, o)]));

  // itemized rows by election + candidate label
  const items = (job, key) => { const m = new Map(); for (const x of tsv(path.join(DIR, job.name))) { const k = x[key].replace(/\s+/g, ' ').trim(); const a = m.get(k) || []; a.push(x); m.set(k, a); } return m; };
  const groups = new Map(); for (const c of accounts) { const k = c.elec + '|' + label(c); (groups.get(k) || groups.set(k, []).get(k)).push(c); }

  // officeholder links: same office, same district, same surname (and first name when the surname repeats)
  const link = c => {
    const code = c.OfficeCode, dist = (c.Juris1num || '').replace(/^0+/, '');
    const hits = roster.filter(p => ROSTER_OFFICE[p.office] === code && (p.district == null || String(p.district) === dist) && norm(c.NameLast).split(' ').includes(norm(p.name).split(' ').pop()));
    const strict = hits.filter(p => { const f = norm(p.name).split(' ')[0], g = norm(c.NameFirst).split(' ')[0]; return f === g || f.startsWith(g) || g.startsWith(f); });
    return strict.length === 1 ? strict[0].id : null;
  };
  accounts.sort((a, b) => (a.elec + a.OfficeCode).localeCompare(b.elec + b.OfficeCode));
  const notes = [], tied = new Map();
  let cache = { key: null };
  const baseOf = (c, id, name) => ({ name, office: c.OfficeDesc, district: c.Juris2num ? `${(c.Juris1num || '').replace(/^0+/, '') || ''} group ${c.Juris2num.replace(/^0+/, '')}`.trim() : ((c.Juris1num || '').replace(/^0+/, '') || null), party: c.PartyDesc, id, cycle: c.elecDesc,
    src: { url: `${SITE}/candidates/CanDetail.asp?account=${c.AcctNum}`, label: `Florida Division of Elections â€” ${name}, ${c.elecDesc}` } });
  for (const c of accounts) {
    const rows = c.rows;
    const id = link(c);
    const name = [c.NameFirst, c.NameMiddle, c.NameLast].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const who = id || name;
    const base = { ...baseOf(c, id, name), committee: `Campaign account ${c.AcctNum}`, status: c.StatusDesc, rec: 'c' + c.AcctNum };
    const own = [], ck = checker(own, who, base.cycle, base.committee);
    if (!rows.length) { emit({ ...base, from: null, to: null, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [], reports: 0 }, own); continue; }
    const pk = c.elec + '-' + c.OfficeCode;
    if (cache.key !== pk) cache = { key: pk, con: items(contribs(c.elec, c.OfficeCode), 'Candidate/Committee'), exp: items(expends(c.elec, c.OfficeCode), 'Candidate/Committee') };
    const gk = c.elec + '|' + label(c), group = groups.get(gk), shared = group.length > 1;
    let con, exp;
    if (!shared) { con = cache.con.get(label(c)) || []; exp = cache.exp.get(label(c)) || []; }
    else {
      let t = tied.get(gk);
      if (!t) {
        const g = group.filter(a => a.rows.length);
        t = { group, con: tie(g, cache.con.get(label(c)) || [], 'con'), exp: tie(g, cache.exp.get(label(c)) || [], 'exp') };
        tied.set(gk, t);
        notes.push(`${name} (${c.elecDesc}, ${c.OfficeDesc}): ${group.length} campaign accounts carry this name and the itemized records name no account; each record is attached to the account whose report period states that activity, and the ones no account's reports single out are published together on a separate record for the name`);
      }
      con = t.con.mine.get(c) || []; exp = t.exp.mine.get(c) || [];
    }
    const sum = k => rows.reduce((s, r) => s + r[k], 0);
    for (const k of ['mon', 'loa', 'ink', 'exp', 'oth', 'trf']) ck(`${c.elecDesc}: sum of filing periods = stated All Dates total (${k})`, usd(sum(k)), usd(rows.total[k]));
    for (const r of rows) {
      if (/X/.test(r.flags)) continue; // detail not released for this period
      const inP = con.filter(x => { const d = iso(x.Date); return d && d >= r.from && d <= r.to; });
      const s = t => inP.filter(t).reduce((a, x) => a + cents(x.Amount), 0);
      const tag = `${c.elecDesc} ${r.from}..${r.to}`;
      ck(`${tag}: itemized monetary contributions = stated monetary`, usd(s(x => x.Typ !== 'LOA' && x.Typ !== 'INK')), usd(r.mon));
      ck(`${tag}: itemized loans = stated loans`, usd(s(x => x.Typ === 'LOA')), usd(r.loa));
      ck(`${tag}: itemized in-kind = stated in-kind`, usd(s(x => x.Typ === 'INK')), usd(r.ink));
    }
    ck(`${c.elecDesc}: all itemized expenditures = stated All Dates expenditures`, usd(exp.reduce((s, x) => s + cents(x.Amount), 0)), usd(rows.total.exp));
    const cm = new Map(); for (const x of con) addContributor(cm, x['Contributor Name'], placeOf(x['City State Zip']), x.Occupation, cents(x.Amount));
    const pm = new Map(); for (const x of exp) addPayee(pm, x['Payee Name'] || x.Payee || '', cents(x.Amount), x.Purpose);
    const contributors = finishContributors(cm);
    emit({ ...base, from: rows[0].from, to: rows[rows.length - 1].to, raised: usd(rows.total.mon + rows.total.loa + rows.total.ink), spent: usd(rows.total.exp), cash: null,
      top: topOf(contributors), contributors, payees: finishPayees(pm), reports: rows.length }, own);
  }
  // records no account's reports single out: one record per shared name
  for (const [gk, t] of tied) {
    if (!t.con.amb.length && !t.exp.amb.length) continue;
    const c = t.group[0], name = [c.NameFirst, c.NameMiddle, c.NameLast].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const cm = new Map(); for (const x of t.con.amb) addContributor(cm, x['Contributor Name'], placeOf(x['City State Zip']), x.Occupation, cents(x.Amount));
    const pm = new Map(); for (const x of t.exp.amb) addPayee(pm, x['Payee Name'] || x.Payee || '', cents(x.Amount), x.Purpose);
    const ds = [...t.con.amb, ...t.exp.amb].map(x => iso(x.Date)).filter(Boolean).sort(), contributors = finishContributors(cm);
    const b = baseOf(c, null, name);
    if (new Set(t.group.map(a => baseOf(a, null, name).district)).size > 1) b.district = null;
    emit({ ...b, committee: `Itemized records filed under this name (${t.group.length} campaign accounts)`, rec: 'cs' + gk, from: ds[0] || null, to: ds[ds.length - 1] || null, raised: null, spent: null, cash: null,
      top: topOf(contributors), contributors, payees: finishPayees(pm), reports: 0 }, []);
  }
  return notes;
}

// ---- every committee the Division lists, one record per committee per calendar year (committees have no election)
const COM_TYPE = { PAC: 'Political Committee', PAP: 'Affiliated Party Committee', PTY: 'Party Executive Committee', ECO: 'Electioneering Communications Organization', IXO: 'Independent Expenditures Organization', CCE: 'Committee of Continuous Existence' };
const BUCKETS = 8;
const bucketOf = s => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % BUCKETS; };
const nonzero = (r, kind) => (kind === 'c' ? r.mon + r.loa + r.ink : r.exp) > 0;
function periodIdx(a, d) { // last period starting on or before d, if it covers d
  const s = a.sorted; let lo = 0, hi = s.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m].from <= d) { i = m; lo = m + 1; } else hi = m - 1; }
  while (i >= 0 && s[i].to < d) i--; // overlapping periods
  return i;
}
function committees() {
  const list = tsv(path.join(DIR, comList.name));
  const lab = (n, t) => `${n.replace(/\s+/g, ' ').trim()} (${t})`;
  const accts = list.map(r => {
    const rows = parseActivity(path.join(DIR, comActivity(r.AcctNum).name));
    return { acct: r.AcctNum, name: r.Name.replace(/\s+/g, ' ').trim(), type: r.Type, typeDesc: r.TypeDesc, label: lab(r.Name, r.Type), rows, sorted: rows.slice().sort((a, b) => a.from.localeCompare(b.from)) };
  });
  console.log(accts.length, 'committees,', accts.filter(a => a.rows.length).length, 'with reports');
  const labelAccts = new Map(); for (const a of accts) (labelAccts.get(a.label) || labelAccts.set(a.label, []).get(a.label)).push(a);
  const conFiles0 = fs.readdirSync(path.join(DIR, 'comm_contributions')).sort().map(f => path.join(DIR, 'comm_contributions', f));
  const expFiles0 = fs.readdirSync(path.join(DIR, 'comm_expenditures')).sort().map(f => path.join(DIR, 'comm_expenditures', f));
  // the database labels a committee with its name cut to 40 characters, and closed committees are not in the Division's
  // downloadable list: every other label is looked up by name in the Division's committee search (which lists closed ones too)
  const dbLabels = new Set();
  for (const f of [...conFiles0, ...expFiles0]) { const t = L.text(f); let p = t.indexOf('\n') + 1; while (p < t.length) { let e = t.indexOf('\n', p); if (e < 0) e = t.length; const tab = t.indexOf('\t', p); if (tab > 0 && tab < e) dbLabels.add(t.slice(p, tab).replace(/\s+/g, ' ').trim()); p = e + 1; } }
  dbLabels.delete('Candidate/Committee');
  const need = [...dbLabels].filter(l => !labelAccts.has(l) && /^(.*) \(([A-Z]{3})\)$/.test(l));
  const sha = s => require('crypto').createHash('sha1').update(s).digest('hex');
  const lkJob = l => ({ name: `committees/lookup/${sha(l)}.html`, url: `${SITE}/committees/ComLkupByName.asp`, data: form({ searchtype: 1, LkupTypeName: 'L', comName: /^(.*) \(([A-Z]{3})\)$/.exec(l)[1].slice(0, 30), NameSearchBtn: 'Search by Name' }) });
  fetchAll(need.map(lkJob));
  const byAcct = new Map(accts.map(a => [a.acct, a])), found = [];
  for (const l of need) {
    const [, nm, ty] = /^(.*) \(([A-Z]{3})\)$/.exec(l), hits = [];
    for (const m of L.text(path.join(DIR, lkJob(l).name)).matchAll(/ComDetail\.asp\?account=(\d+)"[^>]*>\s*([^<]*?)\s*<\/a>[\s\S]*?<font[^>]*>\s*([A-Z]{3})\s*<\/font>[\s\S]*?<font[^>]*>\s*([^<]*?)\s*<\/font>/g)) {
      const full = m[2].replace(/\s+/g, ' ');
      if (m[3] === ty && full.toLowerCase().startsWith(nm.toLowerCase())) hits.push({ acct: m[1], name: full, type: ty, status: m[4] });
    }
    if (hits.length) found.push([l, hits]);
  }
  const extra = [...new Map(found.flatMap(([, h]) => h).filter(h => !byAcct.has(h.acct)).map(h => [h.acct, h])).values()];
  fetchAll(extra.map(h => comActivity(h.acct)));
  for (const h of extra) { const rows = parseActivity(path.join(DIR, comActivity(h.acct).name)); const a = { acct: h.acct, name: h.name, type: h.type, typeDesc: COM_TYPE[h.type] || h.type, label: `${h.name} (${h.type})`, status: h.status, rows, sorted: rows.slice().sort((x, y) => x.from.localeCompare(y.from)) }; accts.push(a); byAcct.set(a.acct, a); }
  for (const [l, hits] of found) labelAccts.set(l, hits.map(h => byAcct.get(h.acct)));
  console.log(need.length, 'database labels not in the downloadable list;', found.length, 'found in the committee search;', extra.length, 'more committee accounts');
  // each committee's records are built in one pass: labels and accounts that belong together share a pass
  const uf = new Map(), find = k => { let r = k; while (uf.has(r) && uf.get(r) !== r) r = uf.get(r); uf.set(k, r); return r; }, uni = (x, y) => { const rx = find(x), ry = find(y); if (rx !== ry) uf.set(rx, ry); };
  for (const [l, as] of labelAccts) for (const a of as) uni('l:' + l, 'a:' + a.acct);
  const lblBucket = l => bucketOf(find('l:' + l)), acctBucket = a => bucketOf(find('a:' + a.acct));  const notes = [];
  for (const [l, as] of labelAccts) if (as.length > 1) notes.push(`${l}: ${as.length} committee accounts carry this name and the itemized records name no account; each record is attached to the account whose report period states that activity, and the ones no account's reports single out are published together on a separate record for the name`);
  const conFiles = fs.readdirSync(path.join(DIR, 'comm_contributions')).sort().map(f => ['c', path.join(DIR, 'comm_contributions', f)]);
  const expFiles = fs.readdirSync(path.join(DIR, 'comm_expenditures')).sort().map(f => ['e', path.join(DIR, 'comm_expenditures', f)]);
  for (let b = 0; b < BUCKETS; b++) {
    const S = new Map();
    const T = (key, acct, label) => { let t = S.get(key); if (!t) { t = { acct, label, yr: new Map(), per: new Map() }; S.set(key, t); } return t; };
    const Y = (t, y) => { let v = t.yr.get(y); if (!v) { v = { cm: new Map(), pm: new Map() }; t.yr.set(y, v); } return v; };
    for (const [kind, f] of [...conFiles, ...expFiles]) {
      const text = L.text(f); let pos = text.indexOf('\n') + 1;
      const head = text.slice(0, pos).split('\t').map(s => s.trim()), col = n => head.indexOf(n);
      if (head[0] !== 'Candidate/Committee') continue;
      const cDate = col('Date'), cAmt = col('Amount'), cTyp = col('Typ'), cName = col('Contributor Name'), cPlace = col('City State Zip'), cOcc = col('Occupation'), cPay = col('Payee Name'), cPur = col('Purpose');
      while (pos < text.length) {
        let end = text.indexOf('\n', pos); if (end < 0) end = text.length;
        let line = text.slice(pos, end).replace(/\r$/, ''); pos = end + 1;
        if (!line) continue;
        // an address broken across lines: the record is complete once it has every column
        while (line.split('\t').length < head.length && pos < text.length) { let e2 = text.indexOf('\n', pos); if (e2 < 0) e2 = text.length; line += ' ' + text.slice(pos, e2).replace(/\r$/, ''); pos = e2 + 1; }
        const tab = line.indexOf('\t'), lbl = line.slice(0, tab).replace(/\s+/g, ' ').trim();
        if (lblBucket(lbl) !== b) continue;
        const x = line.split('\t'), d = iso(x[cDate]), amt = cents(x[cAmt]);
        if (!d) throw new Error('date not read in ' + f + ': ' + line.slice(0, 120));
        const as = labelAccts.get(lbl);
        let acct = null, key;
        if (!as) key = 'u|' + lbl;
        else if (as.length === 1) { acct = as[0]; key = 'a' + acct.acct; }
        else {
          const el = as.filter(a => { const i = periodIdx(a, d); return i >= 0 && nonzero(a.sorted[i], kind); });
          if (el.length === 1) { acct = el[0]; key = 'a' + acct.acct; } else key = 'm|' + lbl;
        }
        const t = T(key, acct, lbl);
        let y = +d.slice(0, 4);
        if (acct) { const i = periodIdx(acct, d); if (i >= 0) { y = +acct.sorted[i].to.slice(0, 4); const p = t.per.get(i) || t.per.set(i, [0, 0, 0, 0]).get(i); if (kind === 'e') p[3] += amt; else if (x[cTyp] === 'LOA') p[1] += amt; else if (x[cTyp] === 'INK') p[2] += amt; else p[0] += amt; } }
        const v = Y(t, y);
        if (kind === 'c') addContributor(v.cm, x[cName] || '', placeOf(x[cPlace]), x[cOcc], amt); else addPayee(v.pm, x[cPay] || '', amt, x[cPur]);
      }
    }
    // records of this bucket
    for (const a of accts) {
      if (acctBucket(a) !== b) continue;
      const t = S.get('a' + a.acct);
      const yrs = new Set(); for (const r of a.rows) if (r.to >= '2016-01-01') yrs.add(+r.to.slice(0, 4)); if (t) for (const y of t.yr.keys()) yrs.add(y);
      const base = { name: a.name, office: a.typeDesc, district: null, party: null, committee: `Committee account ${a.acct}`, id: null, src: { url: `${SITE}/committees/ComDetail.asp?account=${a.acct}`, label: `Florida Division of Elections â€” ${a.name}` } };
      if (!yrs.size) { if (!a.rows.length) emit({ ...base, rec: 'm' + a.acct, cycle: null, from: null, to: null, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [], reports: 0 }, []); continue; }
      const ys = [...yrs].sort();
      for (const y of ys) {
        const rec = `m${a.acct}-${y}`, cycle = String(y), own = [], ck = checker(own, a.name, cycle, base.committee);
        const ps = a.sorted.map((r, i) => [r, i]).filter(([r]) => +r.to.slice(0, 4) === y);
        if (y === ys[ys.length - 1] && a.rows.length) for (const k of ['mon', 'loa', 'ink', 'exp', 'oth', 'trf']) ck(`sum of filing periods = stated All Dates total (${k})`, usd(a.rows.reduce((s, r) => s + r[k], 0)), usd(a.rows.total[k]));
        // reports whose periods overlap (amended or catch-up filings) are checked together, as one span
        if (!a.clusters) { a.clusters = []; let hi = ''; a.sorted.forEach((r, i) => { const c = a.clusters[a.clusters.length - 1]; if (c && r.from <= hi) { c.idx.push(i); if (r.to > hi) hi = r.to; } else { a.clusters.push({ idx: [i] }); hi = r.to; } }); }
        for (const cl of a.clusters) {
          const rs = cl.idx.map(i => a.sorted[i]), to = rs.reduce((m, r) => r.to > m ? r.to : m, ''), from = rs[0].from;
          if (+to.slice(0, 4) !== y || from < '2016-01-01' || rs.some(r => /X/.test(r.flags))) continue; // before the itemized data / detail not released
          const p = [0, 0, 0, 0]; if (t) for (const i of cl.idx) { const q = t.per.get(i); if (q) for (let j = 0; j < 4; j++) p[j] += q[j]; }
          const st = k => rs.reduce((s, r) => s + r[k], 0), tag = `${from}..${to}`;
          ck(`${tag}: itemized monetary contributions = stated monetary`, usd(p[0]), usd(st('mon')));
          ck(`${tag}: itemized loans = stated loans`, usd(p[1]), usd(st('loa')));
          ck(`${tag}: itemized in-kind = stated in-kind`, usd(p[2]), usd(st('ink')));
          ck(`${tag}: itemized expenditures = stated expenditures`, usd(p[3]), usd(st('exp')));
        }
        const v = t && t.yr.get(y), contributors = v ? finishContributors(v.cm) : [];
        const sum = k => ps.reduce((s, [r]) => s + r[k], 0);
        emit({ ...base, rec, cycle, from: ps.length ? ps[0][0].from : null, to: ps.length ? ps[ps.length - 1][0].to : null, raised: ps.length ? usd(sum('mon') + sum('loa') + sum('ink')) : null, spent: ps.length ? usd(sum('exp')) : null, cash: null,
          top: topOf(contributors), contributors, payees: v ? finishPayees(v.pm) : [], reports: ps.length }, own);
      }
    }
    // records of names the Division's list does not give one account (unlisted, or shared)
    for (const [key, t] of S) {
      if (t.acct) continue;
      const m = /^(.*) \(([A-Z]{3})\)$/.exec(t.label) || [, t.label, '']; const shared = key.startsWith('m|');
      for (const y of [...t.yr.keys()].sort()) {
        const v = t.yr.get(y), contributors = finishContributors(v.cm);
        emit({ name: m[1], office: COM_TYPE[m[2]] || m[2], district: null, party: null, id: null, committee: shared ? `Itemized records filed under this name (${labelAccts.get(t.label).length} committee accounts)` : `Committee ${m[1]}`, rec: `${key}-${y}`, cycle: String(y),
          from: null, to: null, raised: null, spent: null, cash: null, top: topOf(contributors), contributors, payees: finishPayees(v.pm), reports: 0, src: { url: `${SITE}/campaign-finance/contributions/`, label: `Florida Division of Elections â€” ${m[1]}` } }, []);
      }
    }
    console.log('committee bucket', b + 1, 'of', BUCKETS, 'done;', stat.filers, 'filer records');
  }
  return notes;
}

function main() {
  if (process.env.FETCH_COMMITTEES) {
    fetchAll([comList]);
    const accts = L.text(path.join(DIR, comList.name)).split(/\r?\n/).filter(Boolean).slice(1).map(l => l.split('\t')[0].trim());
    fetchAll(accts.map(comActivity));
    fetchAll(commJobs());
    console.log('committee files fetched');
    return;
  }
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const notes = candidates(roster);
  notes.push(...committees());
  for (const n of notes) console.log('note:', n);
  const out = {
    state: ST, authority: 'Florida Department of State, Division of Elections',
    cycle: 'Every election from 2016 on (general and special) for candidates, and every calendar year from 2016 on for every committee the Division lists',
    built: new Date().toISOString().slice(0, 10),
    sources: [
      { label: 'Candidate list download', url: `${SITE}/candidates/downloadcanlist.asp` },
      { label: 'Committee list download', url: `${SITE}/committees/downloadcomlist.asp` },
      { label: 'Campaign Finance Activity (per account)', url: `${SITE}/cgi-bin/TreSel.exe` },
      { label: 'Campaign Finance Database: contributions', url: `${SITE}/campaign-finance/contributions/` },
      { label: 'Campaign Finance Database: expenditures', url: `${SITE}/campaign-finance/expenditures/` },
    ],
    checks: { n: stat.n, failed: stat.failed }, notes, filers: [], dropped: [],
  };
  const dd = path.join(__dirname, '../data');
  fs.mkdirSync(dd, { recursive: true });
  for (const f of fs.readdirSync(dd)) if (/^FL(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  const parts = W.done();
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `FL.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, 'FL.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(`FL ${stat.filers} filers (${stat.linked} linked); ${stat.n} checks, ${stat.failed.length} failed; ${parts.length} parts`);
}

main();
