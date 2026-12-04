'use strict';
// Florida — Department of State, Division of Elections (dos.elections.myflorida.com).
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
const okFile = f => { if (!fs.existsSync(f) || !fs.statSync(f).size) return false; const head = fs.readFileSync(f, 'utf8').slice(0, 400); return !/^error code|<title>Just a moment/.test(head); };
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
const tsv = f => { const lines = L.text(f).split(/\r?\n/).filter(Boolean).map(l => l.split('\t')); const h = lines[0].map(s => s.trim()); return lines.slice(1).map(x => Object.fromEntries(h.map((k, i) => [k, (x[i] || '').trim()]))); };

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
    rows.push({ from: iso(per[1]), to: iso(per[2]), flags: td[1].replace(per[0], '').trim(), ...v });
  }
  if (!rows.total && rows.length) throw new Error('no totals row in ' + f);
  return rows;
}
// itemized contributions / expenditures of every candidate for one office in one election (tab-delimited)
const query = { election: '', search_on: 1, CanFName: '', CanLName: '', CanNameSrch: 2, office: '', cdistrict: '', cgroup: '', party: 'All', ComName: '', ComNameSrch: 2, committee: 'All', cfname: '', clname: '', namesearch: 2, ccity: '', cstate: '', czipcode: '', cdollar_minimum: '', cdollar_maximum: '', rowlimit: '', csort1: 'DAT', csort2: 'CAN', cdatefrom: '', cdateto: '', queryformat: 2, Submit: 'Submit' };
const contribs = (elec, office) => ({ name: `contributions/${elec}-${office}.txt`, url: `${SITE}/cgi-bin/contrib.exe`, data: form({ ...query, election: elec, office, coccupation: '' }) });
const expends = (elec, office) => ({ name: `expenditures/${elec}-${office}.txt`, url: `${SITE}/cgi-bin/expend.exe`, data: form({ ...query, election: elec, office, cpurpose: '' }) });
// the database's candidate label, e.g. "Anderson, Adam C. (REP)(STR)"
const label = c => `${c.NameLast}, ${[c.NameFirst, c.NameMiddle].filter(Boolean).join(' ')} (${c.PartyCode})(${c.OfficeCode})`.replace(/\s+/g, ' ');

const ROSTER_OFFICE = { lower: 'STR', upper: 'STS', 'Attorney General': 'ATG', 'Chief Financial Officer': 'CFO', 'Commissioner of Agriculture': 'AGR', Governor: 'GOV', 'Lieutenant Governor': 'LTG' };

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const elecs = elections();
  fetchAll([...elecs.keys()].map(canList));
  const accounts = [];
  for (const [e, desc] of elecs) for (const c of tsv(path.join(DIR, canList(e).name))) if (STATE_OFFICES.has(c.OfficeCode)) accounts.push({ ...c, elec: e, elecDesc: desc });
  console.log(accounts.length, 'state candidate accounts in', elecs.size, 'elections');
  fetchAll(accounts.map(activity));
  for (const c of accounts) c.rows = parseActivity(path.join(DIR, activity(c).name));
  const pairs = [...new Set(accounts.filter(c => c.rows.length).map(c => c.elec + '|' + c.OfficeCode))].map(k => k.split('|'));
  fetchAll(pairs.flatMap(([e, o]) => [contribs(e, o), expends(e, o)]));

  // itemized rows by election + candidate label; a label shared by two accounts in one election can't be split
  const items = (job, key) => { const m = new Map(); for (const x of tsv(path.join(DIR, job.name))) { const k = x[key].replace(/\s+/g, ' ').trim(); const a = m.get(k) || []; a.push(x); m.set(k, a); } return m; };
  const labelCount = new Map(); for (const c of accounts) { const k = c.elec + '|' + label(c); labelCount.set(k, (labelCount.get(k) || 0) + 1); }

  // officeholder links: same office, same district, same surname (and first name when the surname repeats)
  const link = c => {
    const code = c.OfficeCode, dist = (c.Juris1num || '').replace(/^0+/, '');
    const hits = roster.filter(p => ROSTER_OFFICE[p.office] === code && (p.district == null || String(p.district) === dist) &&norm(c.NameLast).split(' ').includes(norm(p.name).split(' ').pop()));
    const strict = hits.filter(p => { const f = norm(p.name).split(' ')[0], g = norm(c.NameFirst).split(' ')[0]; return f === g || f.startsWith(g) || g.startsWith(f); });
    return strict.length === 1 ? strict[0].id : null;
  };
  accounts.sort((a, b) => (a.elec + a.OfficeCode).localeCompare(b.elec + b.OfficeCode));
  const filers = [], checks = [], notes = [];
  let cache = { key: null };
  for (const c of accounts) {
    const rows = c.rows;
    const id = link(c);
    const name = [c.NameFirst, c.NameMiddle, c.NameLast].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const who = id || name;
    const district = (c.Juris1num || '').replace(/^0+/, '') || null;
    const base = { name, office: c.OfficeDesc, district: c.Juris2num ? `${district || ''} group ${c.Juris2num.replace(/^0+/, '')}`.trim() : district, party: c.PartyDesc, committee: `Campaign account ${c.AcctNum}`, id, cycle: c.elecDesc, status: c.StatusDesc,
      src: { url: `${SITE}/candidates/CanDetail.asp?account=${c.AcctNum}`, label: `Florida Division of Elections — ${name}, ${c.elecDesc}` } };
    if (!rows.length) { filers.push({ ...base, from: null, to: null, raised: null, spent: null, cash: null, top: [], contributors: [], payees: [], reports: 0 }); continue; }
    const pk = c.elec + '-' + c.OfficeCode;
    if (cache.key !== pk) cache = { key: pk, con: items(contribs(c.elec, c.OfficeCode), 'Candidate/Committee'), exp: items(expends(c.elec, c.OfficeCode), 'Candidate/Committee') };
    const shared = labelCount.get(c.elec + '|' + label(c)) > 1;
    const con = shared ? [] : (cache.con.get(label(c)) || []), exp = shared ? [] : (cache.exp.get(label(c)) || []);
    if (shared) notes.push(`${name} (${c.elecDesc}, ${c.OfficeDesc}): another account has the same name in this election; itemized records cannot be told apart, so none are attached`);
    const sum = k => rows.reduce((s, r) => s + r[k], 0);
    for (const k of ['mon', 'loa', 'ink', 'exp', 'oth', 'trf']) checks.push({ who, cycle: base.cycle, committee: base.committee, what: `${c.elecDesc}: sum of filing periods = stated All Dates total (${k})`, ours: usd(sum(k)), official: usd(rows.total[k]) });
    if (!shared) {
      for (const r of rows) {
        if (/X/.test(r.flags)) continue; // detail not released for this period
        const inP = con.filter(x => { const d = iso(x.Date); return d && d >= r.from && d <= r.to; });
        const s = t => inP.filter(t).reduce((a, x) => a + cents(x.Amount), 0);
        const tag = `${c.elecDesc} ${r.from}..${r.to}`;
        checks.push({ who, cycle: base.cycle, committee: base.committee, what: `${tag}: itemized monetary contributions = stated monetary`, ours: usd(s(x => x.Typ !== 'LOA' && x.Typ !== 'INK')), official: usd(r.mon) });
        checks.push({ who, cycle: base.cycle, committee: base.committee, what: `${tag}: itemized loans = stated loans`, ours: usd(s(x => x.Typ === 'LOA')), official: usd(r.loa) });
        checks.push({ who, cycle: base.cycle, committee: base.committee, what: `${tag}: itemized in-kind = stated in-kind`, ours: usd(s(x => x.Typ === 'INK')), official: usd(r.ink) });
      }
      checks.push({ who, cycle: base.cycle, committee: base.committee, what: `${c.elecDesc}: all itemized expenditures = stated All Dates expenditures`, ours: usd(exp.reduce((s, x) => s + cents(x.Amount), 0)), official: usd(rows.total.exp) });
    }
    // every contributor, summed by name + city/state as filed (loans and refunds included as filed, typed by the agency)
    const cm = new Map();
    for (const x of con) {
      const place = (x['City State Zip'] || '').replace(/\s+\d{5}(-\d{4})?$/, '').trim();
      const k = x['Contributor Name'] + '|' + place;
      const e = cm.get(k) || [x['Contributor Name'].replace(/\s+/g, ' '), 0, 0, place, x.Occupation || '']; e[1] += cents(x.Amount); e[2]++; if (x.Occupation) e[4] = x.Occupation; cm.set(k, e);
    }
    const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
    const pm = new Map();
    for (const x of exp) { const n = (x['Payee Name'] || x.Payee || '').replace(/\s+/g, ' '); const e = pm.get(n) || [n, 0, 0, x.Purpose || '']; e[1] += cents(x.Amount); e[2]++; pm.set(n, e); }
    const payees = [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3]]);
    filers.push({
      ...base, from: rows[0].from, to: rows[rows.length - 1].to,
      raised: usd(rows.total.mon + rows.total.loa + rows.total.ink), spent: usd(rows.total.exp), cash: null,
      top: contributors.filter(x => x[1] > 0).slice(0, 10).map(x => [x[0], x[1]]), contributors, payees, reports: rows.length,
    });
  }
  for (const n of notes) console.log('note:', n);
  L.write(ST, {
    authority: 'Florida Department of State, Division of Elections',
    cycle: 'Every election from 2016 on (general and special), including accounts open for 2028 and 2030',
    sources: [
      { label: 'Candidate list download', url: `${SITE}/candidates/downloadcanlist.asp` },
      { label: 'Campaign Finance Activity (per account)', url: `${SITE}/cgi-bin/TreSel.exe` },
      { label: 'Campaign Finance Database: contributions', url: `${SITE}/campaign-finance/contributions/` },
      { label: 'Campaign Finance Database: expenditures', url: `${SITE}/campaign-finance/expenditures/` },
    ],
    filers, checks, notes,
  });
}

main();
