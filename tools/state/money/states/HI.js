'use strict';
// Hawaii — Campaign Spending Commission (CSC).
//  * csc.hawaii.gov/CFSPublic "List of Candidates" -> "List of Reports Filed" for every candidate committee, and each
//    committee's Organizational Report (office sought, district, party).
//  * Each Disclosure Report (csc.hawaii.gov/Report/...DIS.html) states, for the reporting period (column A) and the
//    election period to date (column B): cash at the beginning, total receipts, total expenditures, cash at the close,
//    contributions itemized on Schedule A, expenditures on Schedule B, other receipts, loans.
//  * hicscdata.hawaii.gov (the CSC's open-data portal): itemized contributions received (Schedule A) and expenditures
//    made (Schedule B) by state and county candidates, and the affidavit / statement-of-intent filer lists (office and
//    district per election period).
// Cycle = the CSC's election period ("2024-2026", "2022-2026" ...) as printed on each Disclosure Report; every election
// period ending 2016 or later. raised/spent = the last report's election-period-to-date total receipts (line 15) and
// expenditures (line 19); cash = that report's cash on hand at the close (line 6).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const L = require('../lib');

const ST = 'HI';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/HI.json';
const B = 'https://csc.hawaii.gov/CFSPublic/';
const OD = 'https://hicscdata.hawaii.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST);
const cj = path.join(os.tmpdir(), 'votedash-hi-cookies.txt');
const STATE_OFFICES = new Set(['House', 'Senate', 'Governor', 'Lt. Governor', 'OHA', 'BOE (Not an elected office)']);
const ROSTER_OFFICE = { House: 'lower', Senate: 'upper', Governor: 'Governor', 'Lt. Governor': 'Lieutenant Governor' };
const FIRST_FILED = '2012-11-01'; // the earliest election period that ends in 2016 ("2012-2016") starts after the 2012 general
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const cents = v => { const s = String(v == null ? '' : v).trim(); if (s === '') return 0; const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[$(]/g, '')); const n = L.num(s.replace(/[$(),\-]/g, '')); if (!Number.isFinite(n)) throw new Error('bad amount ' + v); return Math.round(n * 100) * (neg ? -1 : 1); };
const usd = c => Math.round(c) / 100;
const sp = s => String(s == null ? '' : s).replace(/&nbsp;?/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\([^)]*\)/g, ' ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const txt = h => sp(h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));
const md = s => { const m = /^([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?$/.exec(sp(s)); if (!m) return null; const mo = MONTHS.indexOf(m[1].toLowerCase()); return mo < 0 ? null : { mo: mo + 1, d: +m[2], y: m[3] ? +m[3] : null }; };
const isoOf = o => `${o.y}-${String(o.mo).padStart(2, '0')}-${String(o.d).padStart(2, '0')}`;
// "Preliminary General September 21 - October 20, 2008" -> { from, to }
function period(s) {
  const m = /([A-Za-z]+\s+\d{1,2}(?:,\s*\d{4})?)\s*-\s*([A-Za-z]+\s+\d{1,2},\s*\d{4})\s*$/.exec(sp(s));
  if (!m) return { from: null, to: null };
  const a = md(m[1]), b = md(m[2]); if (!a || !b) return { from: null, to: null };
  if (!a.y) a.y = a.mo > b.mo ? b.y - 1 : b.y;
  return { from: isoOf(a), to: isoOf(b) };
}
const mdy = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(sp(s)); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
fs.mkdirSync(DIR, { recursive: true });

const curl = a => execFileSync('curl.exe', ['-s', '-L', '--max-time', '300', '-A', UA, '-c', cj, '-b', cj, ...a], { maxBuffer: 1 << 30, windowsHide: true }).toString();
const post = (url, o) => curl(['-H', 'Content-Type: application/x-www-form-urlencoded', '--data-binary', Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&'), url]);
const challenged = h => /Just a moment|cf-chl|challenge-platform\/h\//.test(h) && !/STATE OF HAWAII|CAMPAIGN SPENDING/i.test(h);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function cached(name, fetch) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  for (let a = 1; ; a++) {
    const h = fetch();
    if (!challenged(h) && h.length > 200) { fs.writeFileSync(f, h); return h; }
    if (a >= 4) throw new Error('blocked or empty: ' + name);
    console.log('retry', name, a); sleep(60000 * a);
  }
}
// static report pages: fetched a few at a time
function fetchMany(jobs, conc = 4) {
  return new Promise((resolve, reject) => {
    let i = 0, live = 0, done = 0;
    const next = () => {
      if (done === jobs.length) return resolve();
      while (live < conc && i < jobs.length) {
        const { url, file } = jobs[i++]; live++;
        const tmp = file + '.part';
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const run = (a) => execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '120', '-A', UA, '-o', tmp, url], { windowsHide: true }, err => {
          const h = !err && fs.existsSync(tmp) ? fs.readFileSync(tmp, 'utf8') : '';
          // the CSC server answers 200 with a zero-byte body for a few report files; that is its published content
          if (!err && h.length === 0 && a >= 3) { fs.renameSync(tmp, file); live--; done++; return next(); }
          if (err || challenged(h) || h.length < 200) {
            if (a >= 10) return reject(new Error('failed ' + url));
            return setTimeout(() => run(a + 1), 30000 * a);
          }
          fs.renameSync(tmp, file); live--; done++;
          if (done % 500 === 0) console.log('reports fetched', done, 'of', jobs.length);
          next();
        });
        run(1);
      }
    };
    next();
  });
}

// ---- Disclosure Report: Section III and IV amounts, in form order ----
// 1B 2A 3A 3B 4A 4B 5A 5B 6A 6B 7 8 9 10 11a(i)AB 11a(ii)AB 11a(iii)AB 11b(i)AB 11b(ii)AB 11b(iii)AB 12AB 13AB 14AB 15AB 16AB 17AB 18AB 19AB 20AB [21AB]
function readDis(h) {
  const t = txt(h);
  const name = /Report Name:\s*(\d{4}-\d{4})\s+(.*?)\s+Type:/.exec(t);
  const cand = /Candidate Name:\s*(.*?)\s+\(b\)/.exec(t), com = /Committee Name:\s*(.*?)\s+\(c\)/.exec(t);
  const s3 = t.indexOf('Section III');
  if (!name || s3 < 0) return { bad: 'no report name / Section III' };
  const amts = [...t.slice(s3).matchAll(/\(?-?\$\s*-?[\d,]*\.\d{2}\)?/g)].map(m => cents(m[0].replace(/\s/g, '')));
  if (amts.length !== 44 && amts.length !== 46) return { bad: `${amts.length} amounts in Sections III-IV`, ep: name[1], rname: name[2] };
  const a = amts, R = {
    ep: name[1], rname: sp(name[2]), cand: cand ? sp(cand[1]) : null, committee: com ? sp(com[1]) : null,
    begEP: a[0], beg: a[1], recA: a[2], recB: a[3], sub4A: a[4], sub4B: a[5], expA: a[6], expB: a[7], endA: a[8], endB: a[9],
    loans: a[10], unpaid: a[11], debts: a[12], surplus: a[13],
    schAA: a[16] + a[22], schAB: a[17] + a[23], contA: a[26], contB: a[27], otherA: a[28], otherB: a[29], loanA: a[30], loanB: a[31],
    l15A: a[32], l15B: a[33], schBA: a[34], schBB: a[35], l17A: a[36], l17B: a[37], l18A: a[38], l18B: a[39], l19A: a[40], l19B: a[41],
    l11aiiiA: a[18], l11biiiA: a[24],
  };
  return R;
}

function rosterLink(roster, f) {
  const ro = ROSTER_OFFICE[f.office]; if (!ro) return null;
  const parts = f.filedName.split(','), last = norm(parts[0]), first = norm(parts.slice(1).join(' ')).split(' ')[0] || '';
  const hits = roster.filter(p => {
    if (p.office !== ro) return false;
    if (['lower', 'upper'].includes(ro) && String(p.district) !== String(f.district)) return false;
    const n = norm(p.name); if (!(' ' + n + ' ').includes(' ' + last + ' ') || !n.endsWith(last.split(' ').pop())) return false;
    const pf = n.split(' ')[0];
    return first && (pf.startsWith(first) || first.startsWith(pf));
  });
  return hits.length === 1 ? hits[0].id : null;
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const sources = [], checks = [], notes = [], filers = [];
  // ---- open data: itemized contributions + expenditures, affidavit / statement-of-intent filers ----
  const od = (id, label) => {
    const meta = JSON.parse(fs.readFileSync(L.get(ST, `${OD}/api/views/${id}.json`, `od/${id}.meta.json`), 'utf8'));
    const f = L.get(ST, `${OD}/resource/${id}.csv?$limit=5000000&$order=:id`, `od/${id}.csv`);
    const rows = L.csv(L.text(f)); const hd = rows.shift();
    sources.push({ label: `Hawaii Campaign Spending Commission open data — ${meta.name}`, url: `${OD}/d/${id}` });
    return { name: meta.name, rows: rows.filter(r => r.length === hd.length).map(r => Object.fromEntries(hd.map((k, i) => [k, r[i]]))), bad: rows.filter(r => r.length !== hd.length && r.join('') !== '').length };
  };
  const CON = od('jexd-xbcg'), EXP = od('3maa-4fgr');
  for (const d of [CON, EXP]) if (d.bad) notes.push(`${d.name}: ${d.bad} CSV rows with a wrong field count`);
  const cutoff = (() => { const m = /Through ([A-Za-z]+ \d{1,2}, \d{4})/.exec(CON.name); return m ? isoOf(md(m[1])) : null; })();
  const perEP = new Map(); // reg|ep -> { office, district } from the agency's per-election filer lists
  for (const id of ['3fbc-bviy', 'ha8b-4qf5', 'hu4k-gbmm', 'mwc8-qk2a', 'cejk-iti6', '649t-kcuf', 'jhx5-mkrc', 'hc7x-8745', '7krq-2nu8', 'cndt-buci', 'xpx5-e8se', '9x3f-ew8x', 'bjpa-bhdm', 'j66h-nnv2']) {
    for (const r of od(id).rows) { const k = r.reg_no + '|' + r.election_period; if (!perEP.has(k)) perEP.set(k, { office: sp(r.office), district: sp(r.district) || null }); }
  }
  const conBy = new Map(), expBy = new Map();
  for (const r of CON.rows) { const k = r.reg_no + '|' + r.election_period; (conBy.get(k) || conBy.set(k, []).get(k)).push(r); }
  for (const r of EXP.rows) { const k = r.reg_no + '|' + r.election_period; (expBy.get(k) || expBy.set(k, []).get(k)).push(r); }

  // ---- candidate list, report lists, organizational reports ----
  if (fs.existsSync(cj)) fs.unlinkSync(cj);
  let h = curl([B + 'report_list/']);
  const init = /name="script_case_init" value="(\d+)"/.exec(h)[1];
  h = post(B + 'report_list/', { nmgp_opcao: 'muda_qt_linhas', nmgp_quant_linhas: '5000', script_case_init: init });
  fs.writeFileSync(path.join(DIR, 'report_list.html'), h);
  const total = +(/\[\s*1 to \d+ of (\d+)\s*\]/.exec(txt(h)) || [])[1];
  // a grid cell: the element carrying id_sc_field_{fld}_{row} (a link or a span), its attributes and its text
  const cell = (fld, i) => { const m = new RegExp(`<(a|span) id="id_sc_field_${fld}_${i}"([^>]*)>([\\s\\S]*?)</\\1>`).exec(h); return m ? { attr: m[2], text: txt(m[3]) } : { attr: '', text: '' }; };
  const list = [];
  for (let i = 1; i <= total; i++) {
    const c = cell('or_cc_candidate_name', i), o = cell('org_rpt', i);
    const pd = /nm_gp_submit5\('\/CFSPublic\/report_detail\/', '[^']*', '([^']*)'/.exec(c.attr), po = /nm_gp_submit5\('\/CFSPublic\/cc_xorg_report\/', '[^']*', '([^']*)'/.exec(o.attr);
    list.push({ name: c.text, office: cell('of_office', i).text, terminated: cell('inactive', i).text, pd: pd && pd[1], po: po && po[1] });
  }
  if (list.length !== total || list.some(x => !x.pd)) throw new Error(`candidate list: ${list.length} rows of ${total}`);
  console.log(total, 'candidate committees listed');
  sources.push({ label: 'Hawaii Campaign Spending Commission — List of Candidates / List of Reports Filed', url: B + 'report_list/' });
  const seenKey = new Map();
  const dis = [];
  const orgs = new Map();
  for (const c of list) {
    const base = norm(c.name).replace(/ /g, '-') + '_' + norm(c.office).replace(/ /g, '-');
    const n = (seenKey.get(base) || 0) + 1; seenKey.set(base, n); const key = `${base}_${n}`;
    const d = cached(`detail/${key}.html`, () => {
      let x = post(B + 'report_detail/', { nmgp_opcao: 'grid', nmgp_url_saida: '/CFSPublic/report_list/', nmgp_parms: c.pd, SC_lig_apl_orig: 'report_list', script_case_init: init });
      const i2 = /name="script_case_init" value="(\d+)"/.exec(x);
      if (i2 && /\[\s*1 to \d+ of \d+\s*\]/.test(txt(x)) && !/\[\s*1 to (\d+) of \1\s*\]/.test(txt(x))) x = post(B + 'report_detail/', { nmgp_opcao: 'muda_qt_linhas', nmgp_quant_linhas: '5000', script_case_init: i2[1] });
      return x;
    });
    const dname = (/Candidate Name:\s*([^<]*)/.exec(d.replace(/&nbsp;/g, ' ')) || [])[1];
    if (sp(dname) !== c.name) throw new Error(`report list for ${c.name} came back as ${dname}`);
    const nrep = +(/\[\s*1 to (\d+) of (\d+)\s*\]/.exec(txt(d)) || [0, 0, 0])[2], shown = +(/\[\s*1 to (\d+) of (\d+)\s*\]/.exec(txt(d)) || [0, 0])[1];
    if (nrep && shown !== nrep) throw new Error(`report list for ${c.name}: ${shown} of ${nrep}`);
    const rows = [];
    for (let i = 1; ; i++) {
      const t = new RegExp(`id="id_sc_field_report_file_rpt_type_${i}"[^>]*>([^<]*)<`).exec(d); if (!t) break;
      const g = f => sp((new RegExp(`id="id_sc_field_${f}_${i}"[^>]*>([\\s\\S]*?)</span>`).exec(d) || [])[1] || '');
      const link = /href="(https:\/\/csc\.hawaii\.gov\/Report\/[^"]+)"/.exec(g('vreport'));
      rows.push({ type: sp(t[1]), period: txt(g('report_period')), amended: txt(g('report_file_rpt_amend')), filed: mdy(txt(g('report_file_rpt_date_file'))), url: link && link[1] });
    }
    if (nrep && rows.length !== nrep) throw new Error(`report list for ${c.name}: parsed ${rows.length} of ${nrep}`);
    c.key = key; c.committee = sp(((/Committee Name:\s*([^<]*)/.exec(d.replace(/&nbsp;/g, ' '))) || [])[1] || '') || null;
    c.reports = rows.filter(r => r.type === 'Disclosure' && r.filed && r.filed >= FIRST_FILED);
    for (const r of c.reports) { if (!r.url) throw new Error(`no link: ${c.name} ${r.period}`); r.file = path.join(DIR, 'dis', r.url.split('/').pop()); dis.push({ url: r.url, file: r.file }); }
    c.reg = (rows.map(r => r.url && /(CC\d+)/.exec(r.url)).find(Boolean) || [])[1] || null;
    if (c.po) {
      const o = cached(`org/${key}.html`, () => post(B + 'cc_xorg_report/', { nmgp_opcao: 'grid', nmgp_url_saida: '/CFSPublic/report_list/', nmgp_parms: c.po, SC_lig_apl_orig: 'report_list', script_case_init: init }));
      const after = lbl => { const m = new RegExp(lbl + '[\\s\\S]*?</td>\\s*<td[^>]*>([\\s\\S]*?)</td>').exec(o); return m ? txt(m[1]) : ''; };
      c.org = { office: after('Office Sought:') || null, district: sp(after('District / County:').split('/')[0]) || null, party: after('Party Affiliation:') || null };
    }
    if (list.indexOf(c) % 200 === 0) console.log('candidates read', list.indexOf(c));
  }
  const todo = dis.filter(j => !fs.existsSync(j.file));
  console.log(dis.length, 'disclosure reports since', FIRST_FILED, ';', todo.length, 'to fetch');
  await fetchMany(todo);

  // ---- per candidate committee, per election period ----
  const regs = new Map(); // reg -> list row (the open data keys on reg_no)
  let nrows = 0;
  for (const c of list) {
    const reps = [];
    for (const r of c.reports) {
      const R = readDis(fs.readFileSync(r.file, 'utf8'));
      const p = period(r.period);
      reps.push({ ...R, ...p, filed: r.filed, url: r.url, stamp: r.url.split('/').pop().slice(0, 14), periodText: r.period, amended: r.amended });
    }
    const byEP = new Map();
    for (const r of reps) { if (!r.ep) { notes.push(`${c.name} (${c.reg}): Disclosure Report ${r.url} could not be read (${r.bad})`); continue; } (byEP.get(r.ep) || byEP.set(r.ep, []).get(r.ep)).push(r); }
    // election periods with open-data rows but no Disclosure Report in the list
    for (const k of [...conBy.keys(), ...expBy.keys()]) { const [rg, ep] = k.split('|'); if (rg === c.reg && !byEP.has(ep)) byEP.set(ep, []); }
    if (c.reg) regs.set(c.reg, (regs.get(c.reg) || 0) + 1);
    const eps = [...byEP.keys()].filter(ep => +ep.split('-')[1] >= 2016).sort();
    for (const ep of eps) {
      const pe = perEP.get(c.reg + '|' + ep);
      const office = pe ? pe.office : (c.org && c.org.office) || c.office;
      if (!STATE_OFFICES.has(office)) continue;
      const district = pe ? pe.district : (c.org && c.org.office === office ? c.org.district : null);
      // the latest filed version of each report (amendments replace the original)
      const latest = new Map();
      for (const r of byEP.get(ep)) { const k = r.rname; const o = latest.get(k); if (!o || r.stamp > o.stamp) latest.set(k, r); }
      const all = [...latest.values()];
      const ok = all.filter(r => !r.bad).sort((a, b) => (a.to || '').localeCompare(b.to || '') || (a.from || '').localeCompare(b.from || '') || a.stamp.localeCompare(b.stamp));
      const badReps = all.filter(r => r.bad);
      const filedName = c.name;
      const nm = filedName.includes(',') ? sp(filedName.split(',').slice(1).join(',') + ' ' + filedName.split(',')[0]) : filedName;
      const isLatestEP = ep === eps[eps.length - 1];
      const id = (pe || isLatestEP) ? rosterLink(roster, { office, district, filedName }) : null;
      const who = id || nm, tag = `${ep} election period, ${c.committee || c.name} (${c.reg})`, rec = filers.length; // the index this record gets
      for (const r of badReps) notes.push(`${tag}: Disclosure Report ${r.url} could not be read (${r.bad}); its figures are not in the totals`);
      for (const r of ok) {
        const at = `${tag}, ${r.rname}`;
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${at}: cash at beginning + receipts − expenditures = cash at close (line 2 + 3 − 5 = 6)`, ours: usd(r.beg + r.recA - r.expA), official: usd(r.endA) });
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${at}: contributions + other receipts + loans = total receipts (lines 12 + 13 + 14 = 15)`, ours: usd(r.contA + r.otherA + r.loanA), official: usd(r.l15A) });
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${at}: expenditures + loans repaid + unpaid paid = subtotal (lines 16 + 17 + 18 = 19)`, ours: usd(r.schBA + r.l17A + r.l18A), official: usd(r.l19A) });
      }
      for (let i = 1; i < ok.length; i++) checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${tag}, ${ok[i].rname}: cash at beginning = prior report's cash at close`, ours: usd(ok[i].beg), official: usd(ok[i - 1].endA) });
      const last = ok[ok.length - 1];
      if (last && !badReps.length) {
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${tag}: election-period receipts to date (line 3, column B) = sum of the period's reports`, ours: usd(ok.reduce((s, r) => s + r.recA, 0)), official: usd(last.recB) });
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${tag}: election-period expenditures to date (line 5, column B) = sum of the period's reports`, ours: usd(ok.reduce((s, r) => s + r.expA, 0)), official: usd(last.expB) });
      }
      const con = conBy.get(c.reg + '|' + ep) || [], exp = expBy.get(c.reg + '|' + ep) || [];
      // itemized Schedule A / B against the last report the open data covers
      const ref = cutoff ? [...ok].reverse().find(r => r.filed <= cutoff) : null;
      if (ref && !badReps.length) {
        const sa = con.filter(x => x.date.slice(0, 10) <= ref.to).reduce((s, x) => s + cents(x.amount), 0);
        const sb = exp.filter(x => x.date.slice(0, 10) <= ref.to).reduce((s, x) => s + cents(x.amount), 0);
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${tag}: itemized contributions (Schedule A, open data) through ${ref.rname} = stated election-period Schedule A total (lines 11(a)(ii) + 11(b)(ii), column B)`, ours: usd(sa), official: usd(ref.schAB) });
        checks.push({ who, cycle: ep, committee: c.committee, rec, what: `${tag}: itemized expenditures (Schedule B, open data) through ${ref.rname} = stated election-period expenditures (line 16, column B)`, ours: usd(sb), official: usd(ref.schBB) });
      }
      const cm = new Map();
      for (const x of con) {
        const n = sp(x.contributor_name), place = [sp(x.city), sp(x.state)].filter(Boolean).join(', ');
        const e = cm.get(n + '|' + place) || [n, 0, 0, place, '']; e[1] += cents(x.amount); e[2]++;
        const eo = [sp(x.employer), sp(x.occupation)].filter(Boolean).join(' / '); if (eo) e[4] = eo; cm.set(n + '|' + place, e);
      }
      nrows += con.length;
      const contributors = [...cm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], e[3], e[4]]);
      const pm = new Map();
      for (const x of exp) { const n = sp(x.vendor_name); const e = pm.get(n) || [n, 0, 0, new Set()]; e[1] += cents(x.amount); e[2]++; if (sp(x.expenditure_category)) e[3].add(sp(x.expenditure_category)); pm.set(n, e); }
      const payees = [...pm.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => [e[0], usd(e[1]), e[2], [...e[3]].join('; ')]);
      const dates = [...con, ...exp].map(x => x.date.slice(0, 10)).sort();
      filers.push({
        rec, name: nm, filedName, office, district, party: (c.org && c.org.party) || null, committee: c.committee, committeeId: c.reg, id,
        cycle: ep, from: ok.length ? ok[0].from : dates[0] || null, to: last ? last.to : dates[dates.length - 1] || null,
        raised: last && !badReps.length ? usd(last.recB) : null, spent: last && !badReps.length ? usd(last.l19B) : null, cash: last && !badReps.length ? usd(last.endA) : null,
        reports: ok.length, terminated: c.terminated === 'Yes',
        top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
        src: { url: last ? last.url : B + 'report_list/', label: `Hawaii Campaign Spending Commission — ${c.committee || c.name}${last ? ` (${ep} ${last.rname})` : ''}` },
      });
      if (!ok.length) notes.push(`${tag}: no Disclosure Report in the CSC report list for this election period; itemized open-data records only`);
    }
  }
  for (const [rg, n] of regs) if (n > 1) notes.push(`${rg}: listed ${n} times in the CSC candidate list`);
  console.log('contributor rows', nrows);
  L.write(ST, {
    authority: 'Hawaii Campaign Spending Commission',
    cycle: 'Every election period ending 2016 or later (one filer record per candidate committee per election period, state offices)',
    sources, filers, checks, notes,
  });
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { readDis, period };
