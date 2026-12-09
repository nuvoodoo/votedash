'use strict';
// Texas: Secretary of State, Elections Division. Every election the SOS publishes results for, 2016 through 2026.
// 2016–2019 (through the early-2019 specials): "HISTORICAL ELECTIONS - OFFICIAL RESULTS" (elections.sos.state.tx.us):
//   statewide race summary pages (candidate canvass votes + a Race Total per race) and, from the 2018 primaries on, the
//   per-county "Local Race Summary" pages (county offices). Check: candidates sum to the printed Race Total.
// 2019–2024: results.texas-election.com canvass reports per election: Official Canvass Report (figures) checked against
//   the County by County Canvass Report (a second official file from the same authority).
// 2025–2026: goelect.txelections.civixapps.com (the SOS results site since 2025). Where the SOS publishes an Official
//   Canvass Report (PDF) its figures ship as official, checked race by race against its printed Total and candidate by
//   candidate against the site's results data; elections with no canvass report published yet ship the site's results
//   data as unofficial, checked against the sum of its county figures.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, xlsx, num, builder, write } = require('../lib');
const ST = 'TX';
const b = builder(ST), checks = [], sources = {}, notes = [];
const addSrc = (y, label, url) => { (sources[y] = sources[y] || []).push({ label, url }); };

const ENT = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
const ws = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const clean = n => ws(String(n).replace(/&(quot|amp|apos|lt|gt|nbsp);/gi, (_, e) => ENT[e.toLowerCase()]).replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c)).replace(/\s*\(I\)\s*$/, '')).toUpperCase();
const isWI = p => /^(W-I|WRI|WRITE-IN)$/i.test(ws(p));
const dnum = s => { const m = /DISTRICT,?\s*(?:NO\.?\s*)?(\d+)/i.exec(s) || /(\d+)(?:ST|ND|RD|TH)\s+(?:JUDICIAL\s+)?DISTRICT/i.exec(s); return m ? String(Number(m[1])) : null; };

// office name as printed -> contest fields. jur: the county of a county "Local Race Summary" page.
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|COMPTROLLER OF PUBLIC ACCOUNTS|COMMISSIONER OF THE GENERAL LAND OFFICE|COMMISSIONER OF AGRICULTURE|RAILROAD COMMISSIONER)\b/;
function classify(raw, jur, special, measures) {
  const o = ws(raw).toUpperCase().replace(/\s*-\s*$/, '');
  if (measures) return { o: 'b', office: 'PROPOSITION', d: o }; // constitutional amendment elections: every item is a proposition
  const sp = /UNEXPIRED/.test(o) || !!special;
  if (jur) return /PROPOSITION|REFERENDUM/.test(o) ? { o: 'b', office: 'PROPOSITION', d: o, jur } : { o: 'k', office: o, d: null, jur, sp: /UNEXPIRED/.test(o) };
  if (/^(STATE OF TEXAS )?PROPOSITION|CONSTITUTIONAL AMENDMENT/.test(o)) return { o: 'b', office: 'PROPOSITION', d: o };
  // primaries also report the presidential vote per state senate / congressional district (delegate allocation): its own contest per district
  if (/^PRESIDENT/.test(o)) { const s = /,\s*(.*DISTRICT \d+)$/.exec(o); return { o: 'f', office: 'PRESIDENT/VICE-PRESIDENT', d: s ? s[1] : null, sp }; }
  if (/^(U\. ?S\. ?|UNITED STATES )SENATOR/.test(o)) return { o: 'f', office: 'U. S. SENATOR', d: null, sp };
  if (/^(U\. ?S\. ?|UNITED STATES )REPRESENTATIVE/.test(o)) return { o: 'f', office: 'U. S. REPRESENTATIVE', d: dnum(o), sp };
  if (/^STATE SENATOR/.test(o)) return { o: 'u', office: 'STATE SENATOR', d: dnum(o), sp };
  if (/^STATE REPRESENTATIVE/.test(o)) return { o: 'l', office: 'STATE REPRESENTATIVE', d: dnum(o), sp };
  let m = EXEC.exec(o); if (m) return { o: 'x', office: m[1], d: null, sp };
  if (/STATE BOARD OF EDUCATION/.test(o)) return { o: 'x', office: 'MEMBER, STATE BOARD OF EDUCATION', d: dnum(o), sp };
  if (/JUSTICE|JUDGE|COURT/.test(o) && !/ATTORNEY/.test(o)) return { o: 'c', office: o.replace(/\s*-\s*UNEXPIRED TERM$/, ''), d: null, sp };
  // district and county attorneys and other offices elected by district/county on the state ballot
  m = /\b([A-Z][A-Z .'-]*?) COUNTY\b/.exec(o);
  return { o: 'k', office: o.replace(/\s*-\s*UNEXPIRED TERM$/, ''), d: dnum(o), jur: m ? m[1].trim() : undefined, sp };
}
// every raw office name that lands in one contest (two different printed offices merging into one contest is an importer bug)
const rawOf = new Map();
const track = (y, el, c, raw) => { const k = [y, el, c.o, c.office, c.d, c.jur, c.sp].join('|'); const s = rawOf.get(k) || new Set(); s.add(ws(raw).toUpperCase()); rawOf.set(k, s); };
const kindOf = name => { const n = ws(name).toUpperCase(); return {
  primary: /DEMOCRATIC/.test(n) ? 'Democratic' : /REPUBLICAN/.test(n) ? 'Republican' : null,
  runoff: /RUNOFF|RUN-OFF/.test(n), special: /SPECIAL/.test(n) && !/CONSTITUTIONAL/.test(n), measures: /CONSTITUTIONAL/.test(n) }; };

// ---------- 2016–2019: historical race summary HTML ----------
const OLD = [ // id, election as the SOS names it (election list on https://elections.sos.state.tx.us/index.htm)
  [233, '2016 Democratic Party Primary Election'], [273, '2016 Republican Party Primary Election'], [292, '2016 Special Runoff Election, House District 118'],
  [312, '2016 Special Election, House District 120'], [314, '2016 Special Election, House District 139'], [316, '2016 Republican Party Primary Runoff'],
  [317, '2016 Democratic Party Primary Runoff'], [318, '2016 Special Runoff Election, House District 120'], [319, '2016 General Election'],
  [320, '2017 Constitutional Amendment Election'], [324, '2018 Democratic Party Primary Election'], [325, '2018 Republican Party Primary Election'],
  [326, '2018 Republican Party Primary Runoff'], [327, '2018 Democratic Party Primary Runoff'], [328, '2018 Special Election House District 13'],
  [329, '2018 Special Election, US Representative, District 27'], [330, '2018 Special Election, Senate District 19'], [331, '2018 General Election'],
  [332, '2018 Special Runoff Election, Senate District 19'], [333, '2018 Special Election House District 52'], [335, '2018 Special Election House District 62'],
  [337, '2018 Special Election Senate District 6'], [338, '2019 Special Election House District 145'], [339, '2019 Special Election House District 79'],
  [340, '2019 Special Election House District 125'], [341, '2019 Special Runoff Election House District 145'], [342, '2019 Special Runoff Election House District 125'],
];
const OLDDIR = path.join(RAW, ST, 'elchist');
const oldFile = (id, page) => { const n = `elchist${id}_${page}.htm`; const f = path.join(OLDDIR, n); if (fs.existsSync(f) && fs.statSync(f).size) return f;
  const g = path.join(RAW, ST, 'elections.sos.state.tx.us_' + n); if (fs.existsSync(g)) return g; return get(ST, 'https://elections.sos.state.tx.us/' + n, path.join('elchist', n)); };
function parseSummary(h, onRace) { // rows: race header (first cell), candidate rows, a "Race Total" row per race
  const rows = h.split(/<tr>/i).slice(1).map(r => [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()));
  let cur = null;
  for (const c of rows) {
    if (c.length >= 1 && c[0] && !/^-+$/.test(c[0])) { if (cur) onRace(cur); cur = { name: c[0], cands: [], total: null }; continue; }
    if (!cur) continue;
    if (c[2] === 'Race Total') { cur.total = num(c[3]); onRace(cur); cur = null; continue; }
    if (/^-+$/.test(c[3] || '') || !/\d/.test(c[3] || '')) continue;
    cur.cands.push({ name: c[1], party: c[2], votes: num(c[3]) }); // a row may print no candidate name; it still ships
  }
  if (cur) onRace(cur);
}
for (const [id, el] of OLD) {
  const y = Number(el.slice(0, 4)), k = kindOf(el);
  const url = `https://elections.sos.state.tx.us/elchist${id}_state.htm`;
  const src = { url, label: `Texas SOS, ${el} Race Summary Report (official results)` };
  addSrc(y, src.label, url);
  const add = (race, jur) => {
    const c = classify(race.name, jur, k.special, k.measures); track(y, el, c, (jur || '') + race.name);
    const label = (jur ? jur + ' County: ' : '') + ws(race.name).replace(/\s*-\s*$/, '');
    let sum = 0;
    for (const x of race.cands) { sum += x.votes; if (!ws(x.name)) notes.push({ y, text: `${el}: the Race Summary Report prints a ${x.party || ''} candidate for ${label} with ${x.votes.toLocaleString('en-US')} votes and no candidate name.` }); b.add({ y, el, ...c, sp: c.o === 'b' ? false : c.sp, primary: k.primary, runoff: k.runoff, name: clean(x.name), party: isWI(x.party) ? '' : x.party, votes: x.votes, writein: isWI(x.party), src }); }
    if (race.total == null) checks.push({ what: `${y} ${el}: ${label} has a printed Race Total`, ours: 0, official: 1 });
    else checks.push({ what: `${y} ${el}: ${label} race total`, ours: sum, official: race.total });
  };
  parseSummary(fs.readFileSync(oldFile(id, 'state'), 'latin1'), r => add(r, null));
  if (id >= 324) { // county offices, one Local Race Summary page per county
    const sel = path.join(OLDDIR, `elchist${id}_localselect.htm`);
    // special elections have no county page list (the SOS returns 404 for elchist{id}_localselect.htm)
    if (!fs.existsSync(sel)) continue;
    const counties = [...fs.readFileSync(sel, 'latin1').matchAll(/<OPTION value="(\d+)"[^>]*>([^<\r\n]+)/gi)].map(m => [m[1], ws(m[2]).toUpperCase()]);
    let pages = 0;
    for (const [cid, county] of counties) {
      const f = path.join(OLDDIR, `elchist${id}_local${cid}.htm`);
      if (!fs.existsSync(f)) throw new Error('missing ' + f);
      pages++; parseSummary(fs.readFileSync(f, 'latin1'), r => add(r, county));
    }
    addSrc(y, `Texas SOS, ${el} Local Race Summary pages (${pages} counties)`, `https://elections.sos.state.tx.us/elchist${id}_localselect.htm`);
  }
}

// ---------- 2019–2024: results.texas-election.com canvass reports ----------
const NEWBASE = 'https://results.texas-election.com/static/data';
const constants = JSON.parse(fs.readFileSync(get(ST, NEWBASE + '/ElectionConstants_404.json', 'results.texas-election.com_ElectionConstants_404.json'), 'utf8'));
const norm = s => ws(s).toUpperCase().replace(/\s+/g, ' ');
for (const [yr, types] of Object.entries(constants.electionInfo)) for (const [et, els] of Object.entries(types)) for (const [id, e] of Object.entries(els)) {
  const y = Number(yr), el = ws(e.N), k = kindOf(el);
  const base = `${NEWBASE}/Reports/${id}/`;
  const canvass = Object.values(xlsx(get(ST, base + 'OfficialCanvassReport.xlsx', `${id}_OfficialCanvassReport.xlsx`)))[0];
  const county = Object.values(xlsx(get(ST, base + 'CountybyCountyCanvassReport.xlsx', `${id}_CountybyCountyCanvassReport.xlsx`)))[0];
  if (!/ELECTION DATE/.test(String(canvass[0][0])) || !/ELECTION DATE/.test(String(county[0][0]))) throw new Error(`${id}: not a canvass report`);
  const src = { url: base + 'OfficialCanvassReport.xlsx', label: `Texas SOS, ${el} Official Canvass Report` };
  addSrc(y, src.label, src.url); addSrc(y, `Texas SOS, ${el} County by County Canvass Report`, base + 'CountybyCountyCanvassReport.xlsx');
  // canvass: one row per office + candidate (official figures)
  // a proposition's text is sometimes cut differently on its YES and NO rows: one proposition, shown with its longest text
  const pnum = o => { const m = /^(.*?PROPOSITION (?:NUMBER )?\d+)(?!\d)/.exec(o); return m ? m[1] : null; }, longest = new Map();
  for (const r of canvass.slice(1)) { const o = norm(r[1]), p = pnum(o); if (p && (!longest.has(p) || o.length > longest.get(p).length)) longest.set(p, o); }
  const canon = o => { const p = pnum(o); return p && longest.has(p) ? longest.get(p) : o; };
  const off = new Map(), offices = new Set();
  for (const r of canvass.slice(1)) {
    if (!ws(r[1]) && !ws(r[2])) continue;
    if (!ws(r[2]) && !ws(r[4])) continue; // a wrapped line of a long proposition text: no candidate, no votes
    const o = canon(norm(r[1])), key = o + '|' + clean(r[2]);
    offices.add(o);
    if (off.has(key)) { // the same office + candidate printed twice
      const p = off.get(key); notes.push({ y, text: `${el}: the Official Canvass Report lists ${clean(r[2])} for ${o} twice (${p.votes.toLocaleString('en-US')} and ${num(r[4]).toLocaleString('en-US')}); the later row is shown.` });
      p.votes = num(r[4]); p.party = ws(r[3]); continue;
    }
    off.set(key, { office: o, name: clean(r[2]), party: ws(r[3]), votes: num(r[4]), sum: 0 });
  }
  // county report: office names are cut to the first ~50 characters; match by prefix
  const resolve = new Map();
  const officeOf = s => { const o = norm(s); if (resolve.has(o)) return resolve.get(o); const hits = offices.has(canon(o)) ? [canon(o)] : [...offices].filter(x => x.startsWith(o)); const v = hits.length === 1 ? hits[0] : null; resolve.set(o, v); return v; };
  let unmatched = 0; const extra = new Map();
  for (const r of county.slice(1)) {
    if (!ws(r[1]) && !ws(r[2])) continue;
    // the county report labels a proposition's choices Yes / No where the canvass report prints FOR / AGAINST
    const o = officeOf(r[1]), cn = clean(r[2]), e = o && (off.get(o + '|' + cn) || off.get(o + '|' + ({ YES: 'FOR', NO: 'AGAINST' })[cn]));
    if (!e) { unmatched++; const kk = (o || norm(r[1])) + '|' + clean(r[2]); extra.set(kk, (extra.get(kk) || 0) + num(r[4])); continue; }
    e.sum += num(r[4]);
  }
  // candidates the county report lists that the canvass report does not: the canvass figures ship, the county report's are quoted
  for (const [kk, v] of extra) { const [o, n] = kk.split('|'); notes.push({ y, text: `${el}: the County by County Canvass Report lists ${n || '(no name)'} for ${o} with ${v.toLocaleString('en-US')} votes in total; the Official Canvass Report does not list this candidate for that office.` }); if (process.env.TXDBG) console.log('EXTRA', id, kk, v); }
  if (unmatched) checks.push({ what: `${y} ${el}: County by County Canvass Report rows matched to an office + candidate in the Official Canvass Report`, ours: county.length - 1 - unmatched, official: county.length - 1 });
  for (const e of off.values()) {
    const c = classify(e.office, null, k.special, k.measures); track(y, el, c, e.office);
    b.add({ y, el, ...c, sp: c.o === 'b' ? false : c.sp, primary: k.primary, runoff: k.runoff, name: e.name, party: isWI(e.party) ? '' : e.party, votes: e.votes, writein: isWI(e.party), src });
    checks.push({ what: `${y} ${el}: ${e.office} | ${e.name} county by county sum = canvass votes`, ours: e.sum, official: e.votes });
  }
}

// ---------- 2025–2026: goelect.txelections.civixapps.com ----------
const CIV = 'https://goelect.txelections.civixapps.com/api-ivis-system/api/s3/enr';
const CIVUI = 'https://goelect.txelections.civixapps.com/ivis-enr-ui/races';
const civ = (p, name) => JSON.parse(fs.readFileSync(get(ST, `${CIV}/${p}`, path.join('civix', name)), 'utf8'));
const dec = s => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
const civConst = dec(civ('electionConstants', 'electionConstants.json').upload);
const PARTY = /^(DEM|REP|LIB|GRN|GRE|IND|W-I|WRI)$/;
const joinWrap = parts => parts.reduce((s, p) => !s ? p : /-$/.test(s) ? s + p : s + ' ' + p, ''); // a name cut after a hyphen joins without a space
function canvassPdf(f) { // pdftotext -raw: office line, candidate lines "NAME PARTY votes pct %", then the race total and "Total"
  const t = execFileSync('pdftotext', ['-raw', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  const HEAD = /^(OFFICE NAME CANVASS|VOTES|CANVASS|PERCENT|VOTER|REGISTRATION|COUNT|TURNOUT|Texas Secretary of State|Official Canvass Report|Page \d+ of \d+|\d\d\/\d\d\/\d{4} \d\d:\d\d [AP]M|[A-Z][a-z]+ \d\d, \d{4})$/;
  const races = []; let cur = null, pend = [], lastNum = null, expect = true; const lines = t.split(/\r?\n/).map(ws).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (HEAD.test(l) || (i + 1 < lines.length && /^[A-Z][a-z]+ \d\d, \d{4}$/.test(lines[i + 1]) && lines[i - 1] === 'Official Canvass Report')) continue;
    if (/^[\d,]+$/.test(l) && lines[i + 1] === 'Total') { lastNum = num(l); continue; }
    if (l === 'Total') { if (cur) { cur.total = lastNum; races.push(cur); } cur = null; expect = true; pend = []; continue; }
    if (expect) { const m = /^(.*?)\s*([\d,]+) ([\d.]+) %$/.exec(l); if (m) { cur = { office: ws(pend.concat(m[1]).join(' ')), cands: [] }; expect = false; pend = []; } else pend.push(l); continue; }
    // a long candidate name wraps: its first part stands on its own line(s)
    let m = /^(.*?) ?(\S+) ([\d,]+) ([\d.]+) %$/.exec(l);
    if (m && (m[1] || pend.length) && PARTY.test(m[2])) { cur.cands.push({ name: ws(joinWrap(pend.concat(m[1] ? [m[1]] : []))), party: m[2], votes: num(m[3]) }); pend = []; continue; }
    m = /^(.*\S) ([\d,]+) ([\d.]+) %$/.exec(l);
    if (m) { cur.cands.push({ name: ws(joinWrap(pend.concat(m[1]))), party: '', votes: num(m[2]) }); pend = []; continue; }
    pend.push(l);
  }
  return races;
}
for (const [yr, types] of Object.entries(civConst.electionInfo)) for (const [et, els] of Object.entries(types)) for (const [id, e] of Object.entries(els)) {
  const y = Number(yr), el = ws(e.N), k = kindOf(el);
  const d = civ(`election/${id}`, `election_${id}.json`);
  const reports = dec(d.ReportList), home = dec(d.Home);
  // results data: every race in the site's FEDERAL / STATEWIDE / DISTRICT offices and STATEWIDE PROPOSITIONS files
  const enr = new Map();
  for (const part of ['Federal', 'StateWide', 'Districted', 'StateWideQ']) { const p = d[part] && dec(d[part]); if (!p) continue; for (const r of p.Races || []) for (const c of r.Candidates || []) enr.set(norm(r.N) + '|' + clean(c.N), { office: norm(r.N), name: clean(c.N), party: ws(c.P), votes: Number(c.V) }); }
  const official = reports.OfficialCanvassReport && reports.OfficialCanvassReport.view;
  if (official) {
    const pdf = path.join(RAW, ST, 'civix', `${id}_OfficialCanvassReport.pdf`);
    if (!fs.existsSync(pdf)) { const j = civ(`electionReports/${id}/OfficialCanvassReport/pdf`, `${id}_OfficialCanvassReport.json`); fs.writeFileSync(pdf, Buffer.from(j.upload, 'base64')); }
    const src = { url: CIVUI, label: `Texas SOS, ${el} Official Canvass Report` };
    addSrc(y, src.label, CIVUI);
    for (const r of canvassPdf(pdf)) {
      const c = classify(r.office, null, k.special, k.measures); track(y, el, c, r.office); let sum = 0;
      for (const x of r.cands) {
        sum += x.votes; const name = clean(x.name);
        b.add({ y, el, ...c, sp: c.o === 'b' ? false : c.sp, primary: k.primary, runoff: k.runoff, name, party: isWI(x.party) ? '' : x.party, votes: x.votes, writein: isWI(x.party), src });
        // the results site names an unexpired-term race without the " - UNEXPIRED TERM" suffix; a candidate whose name differs
        // between the two files is matched by office + surname and the two spellings are noted
        const ro = norm(r.office), ro2 = ro.replace(/\s*-\s*UNEXPIRED TERM$/, '');
        let n = enr.get(ro + '|' + name) || enr.get(ro2 + '|' + name);
        if (!n) { const sur = s => s.replace(/,?\s+(JR\.?|SR\.?|II|III|IV)$/, '').split(' ').pop(); const h = [...enr.values()].filter(v => (v.office === ro || v.office === ro2) && sur(v.name) === sur(name)); if (h.length === 1) { n = h[0]; notes.push({ y, text: `${el}: ${ro}: the Official Canvass Report prints ${name}; the SOS results site prints ${n.name}.` }); } }
        checks.push({ what: `${y} ${el}: ${norm(r.office)} | ${name} canvass votes = SOS results site`, ours: n ? n.votes : null, official: x.votes });
      }
      checks.push({ what: `${y} ${el}: ${norm(r.office)} candidates sum to the canvass Total`, ours: sum, official: r.total });
    }
  } else {
    const src = { url: CIVUI, label: `Texas SOS election results site, ${el} (unofficial; last updated ${home.LastUpdatedTime})` };
    addSrc(y, src.label, CIVUI);
    const ci = dec(civ(`election/countyInfo/${id}`, `countyInfo_${id}.json`).upload);
    const sums = new Map();
    for (const cty of Object.values(ci)) for (const r of Object.values(cty.Races || {})) for (const c of Object.values(r.C || {})) { const kk = norm(r.N || r.ON) + '|' + clean(c.N); sums.set(kk, (sums.get(kk) || 0) + Number(c.V)); }
    for (const [kk, x] of enr) {
      const c = classify(x.office, null, k.special, k.measures); track(y, el, c, x.office);
      b.add({ y, el, status: 'unofficial', ...c, sp: c.o === 'b' ? false : c.sp, primary: k.primary, runoff: k.runoff, name: x.name, party: isWI(x.party) ? '' : x.party, votes: x.votes, writein: isWI(x.party), src });
      checks.push({ what: `${y} ${el}: ${x.office} | ${x.name} county sum = statewide figure (unofficial)`, ours: sums.has(kk) ? sums.get(kk) : null, official: x.votes });
    }
  }
}

for (const [k, s] of rawOf) if (s.size > 1) console.log('MERGED', k, [...s].join(' || ').slice(0, 300));
write(ST, { authority: 'Texas Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
