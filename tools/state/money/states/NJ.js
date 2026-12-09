'use strict';
// New Jersey: Election Law Enforcement Commission (ELEC). Source: ELEC's Reports and Data Search System
// (https://www.njelecefilesearch.com/): the same JSON that the site's own search tables load, saved by the downloader
// as one ndjson per election year in votedash-money-raw/NJ/efile/:
//   entities_{Y}   every filer ELEC lists for election year Y (candidates for every office, joint candidates committees,
//                  party committees, PACs, independent expenditure committees, ballot question committees ...)
//   metrics_{Y}    the same list with ELEC's stated total contributions (TOT_CONT_AMT) and expenditures (TOT_EXP_AMT)
//   contributions_{Y} / expenditures_{Y}   every itemized contribution and expenditure ELEC holds for that election year
// One filer record per ELEC entity (a candidate or committee in one election). Every filer ships; the itemized sums are
// checked against ELEC's stated totals and a difference is published on the filer as a discrepancy with both figures.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const { RAW } = require('../lib');
const st = 'NJ';
const DIR = path.join(RAW, st, 'efile');
const ROSTER = process.env.NJ_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster/NJ.json';
const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const SITE = 'https://www.njelecefilesearch.com/';

const cents = v => Math.round((+v || 0) * 100);
const usd = c => c / 100;
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const day = s => (s ? String(s).slice(0, 10) : null);

async function eachLine(file, cb) {
  if (!fs.existsSync(file)) throw new Error('missing raw file ' + file);
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) if (line) cb(JSON.parse(line));
}

// ---- officeholder links: name + chamber + district (Governor / Lt. Governor by name) ----
const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
const norm = s => sp(s).toLowerCase().replace(/[^a-z ]/g, '');
const lastOf = n => { const t = norm(n).split(' ').filter(w => !/^(jr|sr|ii|iii|iv)$/.test(w)); return t[t.length - 1] || ''; };
const firstOf = n => (norm(n).split(' ')[0] || '');
const R = { lower: new Map(), upper: new Map(), gov: [] };
for (const p of roster) {
  const o = /lieutenant/i.test(p.office) ? 'ltgov' : /governor/i.test(p.office) ? 'gov' : p.office;
  if (o === 'gov' || o === 'ltgov') { (R[o] ||= []).push(p); continue; }
  const k = `${o}|${+p.district}|${lastOf(p.name)}`;
  (R[o].get(k) || R[o].set(k, []).get(k)).push(p);
}
const firstOk = (a, b) => a && b && (a === b || a.startsWith(b) || b.startsWith(a));
function link(office, district, name) {
  // entity names are filed as "LAST, FIRST MI"
  const m = sp(name).split(',');
  const last = lastOf(m[0]), first = firstOf(m.slice(1).join(' '));
  if (!last || !first) return null;
  const d = (/(\d+)(ST|ND|RD|TH) LEGISLATIVE DISTRICT/i.exec(district || '') || [])[1];
  let pool = [];
  if (office === 'STATE ASSEMBLY' && d) pool = R.lower.get(`lower|${+d}|${last}`) || [];
  else if (office === 'STATE SENATE' && d) pool = R.upper.get(`upper|${+d}|${last}`) || [];
  else if (office === 'GOVERNOR') pool = (R.gov || []).filter(p => lastOf(p.name) === last);
  else if (office === 'LIEUTENANT GOVERNOR') pool = (R.ltgov || []).filter(p => lastOf(p.name) === last);
  pool = pool.filter(p => firstOk(firstOf(p.name), first));
  return pool.length === 1 ? pool[0].id : null;
}

const STATE_OFFICES = new Set(['STATE ASSEMBLY', 'STATE SENATE', 'GOVERNOR', 'LIEUTENANT GOVERNOR']);
// local = a county, municipal, school, fire district or other local candidacy or committee
function isLocal(office, location) {
  if (STATE_OFFICES.has(office)) return false;
  if (/STATEWIDE|LEGISLATIVE DISTRICT/i.test(location || '')) return false;
  return /COUNTY|TOWNSHIP|BOROUGH|CITY|TOWN|VILLAGE|MUNICIPAL|SCHOOL|FIRE|MAYOR|CHARTER|REGIONAL|DISTRICT/i.test(office + ' ' + (location || ''));
}
const kindOf = t => /^INDIVIDUAL$/.test(t) ? 'individual' : /POLITICAL PARTY/.test(t) ? 'party' : /PAC|CAMPAIGN FUND/.test(t) ? 'committee' : 'other';

// ---- output in gzip parts, as FL.js does ----
const PART = 120e6;
const parts = []; let cur = [], size = 0;
const flush = () => { if (cur.length) { parts.push(zlib.gzipSync('{"filers":[' + cur.join(',') + ']}', { level: 9 })); cur = []; size = 0; } };
const stat = { n: 0, failed: [], filers: 0, linked: 0, placeholders: 0, contribRows: 0, expRows: 0, contribAmt: 0 };
const check = (own, who, cycle, committee, what, ours, official) => { stat.n++; if (ours !== official) own.push({ who, cycle, committee, what, ours, official }); };

async function year(y) {
  // filers: metrics (with ELEC's stated totals), then any entity-list row not in it
  const ents = new Map();
  await eachLine(path.join(DIR, `metrics_${y}.ndjson`), r => ents.set(String(r.ENTITY_S), { ...r, stated: true }));
  await eachLine(path.join(DIR, `entities_${y}.ndjson`), r => { if (!ents.has(String(r.ENTITY_S))) ents.set(String(r.ENTITY_S), { ...r, stated: false }); });
  const agg = new Map(); // entity -> contributions
  const exp = new Map(); // entity -> expenditures
  const get = (m, k, mk) => { let e = m.get(k); if (!e) m.set(k, e = mk()); return e; };
  await eachLine(path.join(DIR, `contributions_${y}.ndjson`), r => {
    stat.contribRows++;
    const k = String(r.ENTITY_S);
    if (!ents.has(k)) ents.set(k, { ENTITY_S: k, ENTITYNAME: r.CAND_NAME, OFFICE: r.OFFICE, PARTY: r.PARTY, LOCATION: r.LOCATION, ELECTIONYEAR: String(y), ELECTIONTYPE: r.ELECTIONTYPE, stated: false });
    const a = get(agg, k, () => ({ cm: new Map(), sum: 0, n: 0, from: null, to: null, kinds: {} }));
    const c = cents(r.CONT_AMT);
    a.sum += c; a.n++; stat.contribAmt += c;
    const d = day(r.CONT_DATE); if (d) { if (!a.from || d < a.from) a.from = d; if (!a.to || d > a.to) a.to = d; }
    const kd = kindOf(sp(r.ContributorType)); a.kinds[kd] = (a.kinds[kd] || 0) + c;
    const name = sp(r.CONTRIBUTOR) || sp(r.NON_IND_NAME) || '';
    if (!name) { stat.placeholders++; return; } // "NO CONTRIBUTIONS RECEIVED THIS QUARTER" report lines carry no contributor
    const place = [sp(r.CITY), sp(r.STATE)].filter(Boolean).join(', ');
    const occ = [sp(r.EMP_NAME), sp(r.OccupationName)].filter(Boolean).join(' / ');
    const key = name + '|' + sp(r.Address);
    const e = get(a.cm, key, () => [name, 0, 0, place, occ]);
    e[1] += c; e[2]++; if (occ) e[4] = occ;
  });
  await eachLine(path.join(DIR, `expenditures_${y}.ndjson`), r => {
    stat.expRows++;
    const k = String(r.ENTITY_S);
    if (!ents.has(k)) ents.set(k, { ENTITY_S: k, ENTITYNAME: r.CAND_NAME, OFFICE: null, PARTY: null, LOCATION: null, ELECTIONYEAR: String(y), ELECTIONTYPE: null, stated: false });
    const a = get(exp, k, () => ({ pm: new Map(), sum: 0, n: 0, from: null, to: null }));
    const c = cents(r.CK_AMT);
    a.sum += c; a.n++;
    const d = day(r.CK_DATE); if (d) { if (!a.from || d < a.from) a.from = d; if (!a.to || d > a.to) a.to = d; }
    const name = sp(r.PAYEE) || sp(r.NON_IND_NAME) || '(no payee named)';
    const place = [sp(r.CITY), sp(r.STATE)].filter(Boolean).join(', ');
    const e = get(a.pm, name + '|' + place, () => [name, 0, 0, [], place]);
    e[1] += c; e[2]++; const ds = sp(r.EXPENSE_DESC); if (ds && e[3].length < 3 && !e[3].includes(ds)) e[3].push(ds);
  });

  let nlinked = 0;
  for (const [k, e] of ents) {
    const a = agg.get(k), x = exp.get(k);
    const office = sp(e.OFFICE) || null, district = sp(e.LOCATION) || null;
    const cm = a ? [...a.cm.values()].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0])).map(v => [v[0], usd(v[1]), v[2], v[3], v[4]]) : [];
    const pm = x ? [...x.pm.values()].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0])).map(v => [v[0], usd(v[1]), v[2], v[3].join('; '), v[4]]) : [];
    const froms = [a && a.from, x && x.from].filter(Boolean).sort(), tos = [a && a.to, x && x.to].filter(Boolean).sort();
    const id = link(office, district, e.ENTITYNAME);
    const f = {
      name: sp(e.ENTITYNAME), office, district, party: sp(e.PARTY) || null, committee: sp(e.ELECTIONTYPE) || null, id,
      cycle: String(y), from: froms[0] || null, to: tos[tos.length - 1] || null,
      raised: e.stated ? +e.TOT_CONT_AMT : null, spent: e.stated ? +e.TOT_EXP_AMT : null, cash: null,
      top: cm.slice(0, 10).map(v => [v[0], v[1]]),
      kinds: a ? Object.fromEntries(Object.entries(a.kinds).map(([q, v]) => [q, usd(v)])) : null,
      type: office, local: isLocal(office, district) || undefined,
      contributors: cm.length ? cm : null, payees: pm.length ? pm : null,
      src: { url: SITE + 'SearchCandidateReports', label: `NJ ELEC Reports and Data Search System, election year ${y}, entity ${k}` },
    };
    if (f.local === undefined) delete f.local;
    const own = [];
    if (e.stated) {
      check(own, f.id || f.name, f.cycle, f.committee, `${y} itemized contributions vs ELEC's stated total contributions`, usd(a ? a.sum : 0), cents(e.TOT_CONT_AMT) / 100);
      check(own, f.id || f.name, f.cycle, f.committee, `${y} itemized expenditures vs ELEC's stated total expenditures`, usd(x ? x.sum : 0), cents(e.TOT_EXP_AMT) / 100);
    }
    if (own.length) { f.issues = own.map(c => ({ what: c.what, ours: c.ours, official: c.official })); stat.failed.push(...own); }
    stat.filers++; if (id) { stat.linked++; nlinked++; }
    const s = JSON.stringify(f); cur.push(s); size += s.length; if (size > PART) flush();
  }
  console.log(y, ents.size, 'filers,', nlinked, 'linked');
}

(async () => {
  for (const y of YEARS) await year(y);
  flush();
  const out = {
    state: st, authority: 'New Jersey Election Law Enforcement Commission (ELEC)', cycle: null, built: new Date().toISOString().slice(0, 10),
    sources: YEARS.map(y => ({ label: `ELEC Reports and Data Search System: election year ${y} candidates, committees, contributions and expenditures`, url: SITE })),
    checks: { n: stat.n, failed: stat.failed }, notes: [], filers: [], dropped: [],
  };
  const dd = path.join(__dirname, '../data');
  fs.mkdirSync(dd, { recursive: true });
  for (const f of fs.readdirSync(dd)) if (/^NJ(\.\d+)?\.json(\.gz)?$/.test(f)) fs.rmSync(path.join(dd, f));
  parts.forEach((z, i) => fs.writeFileSync(path.join(dd, `NJ.${i + 1}.json.gz`), z));
  fs.writeFileSync(path.join(dd, 'NJ.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(`NJ ${stat.filers} filers (${stat.linked} linked); ${stat.contribRows} contribution rows (${stat.placeholders} no-contribution report lines), ${stat.expRows} expenditure rows; ${stat.n} checks, ${stat.failed.length} failed; ${parts.length} parts`);
})();
