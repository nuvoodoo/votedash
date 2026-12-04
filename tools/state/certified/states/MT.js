'use strict';
// Montana: Secretary of State, Elections and Voter Services. Precinct-by-precinct results files summed to contest totals;
// checked candidate by candidate against the Secretary of State's canvass PDFs ("LEGISLATIVE GENERAL ELECTION CANVASS" and
// "STATEWIDE GENERAL ELECTION CANVASS", county rows with a Total per candidate). Recount canvasses supersede the canvass for
// the districts they cover (2016 SD 26, 2018 HD 22 and HD 51 from the precinct file's "- RECOUNT" races; 2024 HD 57 from the
// recount report, which is not in the precinct file).
const fs = require('fs');
const { execFileSync } = require('child_process');
const { RAW, xlsx, text, csv, builder, write, num, partyOf } = require('../lib');
const st = 'MT';

// sosmt.gov answers bare clients with a 403 / Cloudflare challenge; a normal browser request (language + referer) is served
function fetchMT(url, name) {
  const f = require('path').join(RAW, st, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(require('path').dirname(f), { recursive: true });
  execFileSync('curl.exe', ['-s', '-f', '-L', '--max-time', '300', '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', '-H', 'Accept-Language: en-US,en;q=0.9', '-H', 'Referer: https://sosmt.gov/elections/results/', '-o', f, url], { windowsHide: true });
  return f;
}

const U = 'https://sosmt.gov/';
const YEARS = {
  2016: { pct: ['Portals/142/Elections/archives/2010s/2016/2016-General-Results-by-Precinct.xlsx', '2016-General-Results-by-Precinct.xlsx', '2016 General Election - Results by Precinct'],
    leg: ['wp-content/uploads/attachments/2016LegStatewideCanvass.pdf', '2016LegStatewideCanvass.pdf', '2016 Legislative General Election Canvass'],
    recount: ['wp-content/uploads/attachments/2016SD26RecountCanvass.pdf', '2016SD26RecountCanvass.pdf', '2016 Legislative General Election Recount Canvass (SD 26)'],
    sw: ['wp-content/uploads/attachments/2016GeneralStatewideCanvass.pdf', '2016GeneralStatewideCanvass.pdf', '2016 Statewide General Election Canvass'] },
  2018: { pct: ['wp-content/uploads/2018-GeneralPrecinct-by-Precinct_Votes.xlsx', '2018-GeneralPrecinct-by-Precinct_Votes.xlsx', '2018 General Election - Precinct by Precinct Results'],
    leg: ['wp-content/uploads/wpfd/preview_files/2018-General-Report-State-Canvass-Legislative(75a796c1a072d731e2210427610a52e8).pdf', '2018-leg-canvass.pdf', '2018 Legislative General Election Canvass'],
    recount: ['Portals/142/Elections/Documents/2018-ReportStateCanvassLegislativeRecount.pdf', '2018-ReportStateCanvassLegislativeRecount.pdf', '2018 Legislative General Election Recount Canvass (HD 22, HD 51)'] },
  2020: { pct: ['wp-content/uploads/2020_General_Precinct-by-Precinct.xlsx', '2020_General_Precinct-by-Precinct.xlsx', '2020 General Election - Precinct by Precinct Results'],
    leg: ['wp-content/uploads/State_Canvass_Legislative.pdf', '2020-leg-canvass.pdf', '2020 Legislative General Election Canvass'],
    sw: ['wp-content/uploads/State_Canvass_Report.pdf', '2020-sw-canvass.pdf', '2020 Statewide General Election Canvass'] },
  2022: { pct: ['docs/32/results/66993/2022_general_precinct_by_precinct', '2022-precinct.xlsx', '2022 General Election - Precinct by Precinct Results'],
    leg: ['wp-content/uploads/wpfd/preview_files/2022General-StateCanvassReport-Legislative(c946bc13dbb524aa32e2fc4900143e80).pdf', '2022-leg-canvass.pdf', '2022 Legislative General Election Canvass'] },
  2024: { pct: ['docs/32/results/66992/2024_general_precinct_by_precinct', '2024-precinct.xlsx', '2024 General Election - Precinct by Precinct Results'],
    leg: ['docs/31/post-election/66773/2024-general-election-report-state-canvass-legislative', '2024-leg-canvass.pdf', '2024 Legislative General Election Canvass'],
    hd57: ['docs/31/post-election/66820/2024-general-election-legislative-hd-57-recount-report', '2024-hd57-recount.pdf', '2024 General Election - State Canvass - Recount, House District 57'],
    sw: ['docs/31/post-election/66775/2024-general-election-report-state-canvass', '2024-sw-canvass.pdf', '2024 Statewide General Election Canvass'] },
  2026: { pct: ['docs/31/post-election/78070/2026-general-election-precinct-by-precinct-report', '2026-precinct.txt', '2026 General Election - Precinct by Precinct Report'],
    leg: ['wp-content/uploads/wpfd/preview_files/2026-General-Election-Report-State-Canvass-Legislative(6d13c2f44f841673e9097c2137cf6def).pdf', '2026-leg-canvass.pdf', '2026 Legislative General Election Canvass'] },
};
const EXEC = { 'GOVERNOR & LT. GOVERNOR': 'GOVERNOR', 'SECRETARY OF STATE': 'SECRETARY OF STATE', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE AUDITOR': 'STATE AUDITOR', 'STATE SUPERINTENDENT OF PUBLIC INSTRUCTION': 'STATE SUPERINTENDENT OF PUBLIC INSTRUCTION' };
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const letters = s => sp(s).toUpperCase().replace(/[^A-Z]/g, '');
const PARTY = /^(Democrat(ic)?|Republican|Libertarian|Green|Independent|Non-?Partisan|American Delta|We The People)$/i;

// precinct rows -> [{ county, race, party, votes, name }]
function precinct(f) {
  const rows = /\.txt$/.test(f) ? csv(text(f), '\t') : Object.values(xlsx(f))[0];
  const hi = rows.findIndex(r => r.some(c => /^County(Name)?$/.test(sp(c))));
  const H = rows[hi].map(sp), ix = (...n) => H.findIndex(h => n.includes(h));
  const c = { county: ix('CountyName', 'County'), race: ix('RaceName', 'Race Name', 'Race'), party: ix('PartyCode', 'Party'), votes: ix('Votes'),
    name: ix('NameOnBallot', 'Name On Ballot', 'Full Name On Ballot'), first: ix('First Name'), last: ix('Last Name', 'Candidate Last Name') };
  if ([c.county, c.race, c.party, c.votes].some(i => i < 0) || (c.name < 0 && c.first < 0)) throw new Error('precinct header ' + H);
  return rows.slice(hi + 1).filter(r => sp(r[c.race])).map(r => ({ county: sp(r[c.county]), race: sp(r[c.race]).toUpperCase(), party: sp(r[c.party]),
    votes: r[c.votes], name: c.name >= 0 ? sp(r[c.name]) : sp(r[c.first] + ' ' + r[c.last]), last: c.last >= 0 ? sp(r[c.last]) : '' }));
}
// race name -> contest key
function classify(race) {
  let m;
  if ((m = race.match(/^STATE (SENATOR|REPRESENTATIVE) DISTRICT (\d+)( UNEXPIRED TERM)?( - RECOUNT)?$/)))
    return { o: m[1] === 'SENATOR' ? 'u' : 'l', office: m[1] === 'SENATOR' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: String(+m[2]), sp: !!m[3], recount: !!m[4], key: (m[1] === 'SENATOR' ? 'SD' : 'HD') + (+m[2]) };
  if (/^STATE (SENATOR|REPRESENTATIVE)/.test(race)) throw new Error('unrecognised legislative race ' + race);
  if (EXEC[race]) return { o: 'x', office: EXEC[race], d: null, key: race };
  return null;
}
const pdfT = f => execFileSync('pdftotext', ['-table', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

// legislative canvass: Map('HD12' -> [{ party, total, name }]) (a district appearing twice — 2022 SD15/SD39 — is listed twice in order)
function legCanvass(f) {
  const out = new Map(); let cur = null, cand = null;
  for (const l of pdfT(f).split(/\r?\n/)) {
    let m;
    if ((m = l.match(/^\s*(HD|SD)\s*(\d+)\s+Total\s*$/))) { cur = []; const k = m[1] + (+m[2]); out.set(k, [...(out.get(k) || []), cur]); cand = null; continue; }
    if (!cur) continue;
    if ((m = l.match(/^(\S.*?)\s{2,}([\d,]+(?:\s+[\d,]+)*)\s*$/)) && PARTY.test(sp(m[1]))) { cur.push(cand = { party: sp(m[1]), total: num(m[2].trim().split(/\s+/).pop()), name: '' }); continue; }
    if (cand && /^[A-Z][A-Z.'"\- ]*$/.test(l.trim()) && !/SECRETARY OF STATE|CANVASS/.test(l)) cand.name = sp(cand.name + ' ' + l.trim());
    else if (/of \d+\s*$|SECRETARY OF STATE|CANVASS/.test(l)) cand = null;
  }
  return out;
}
// statewide canvass: Map(office -> [{ party, total }]) in column order
function swCanvass(f) {
  const out = new Map(); let office = null, head = [];
  for (const l of pdfT(f).split(/\r?\n/)) {
    const t = sp(l);
    if (/SECRETARY OF STATE (LINDA|COREY|CHRISTI)|STATEWIDE GENERAL ELECTION CANVASS|of \d+$/.test(t) && !/^(SECRETARY OF STATE)$/.test(t)) { if (/CANVASS|SECRETARY OF STATE \w+ \w+/.test(t)) { office = null; head = []; } continue; }
    if (!t) continue;
    const ofc = Object.keys(EXEC).find(k => sp(t.replace(/\s+/g, ' ')) === k || (k === 'STATE SUPERINTENDENT OF PUBLIC INSTRUCTION' && /^STATE SUPERINTENDENT OF( PUBLIC)?$/.test(t)) || (k === 'STATE AUDITOR' && t === 'STATE AUDITOR'));
    if (ofc && !office) { office = ofc; head = []; continue; }
    if (!office) continue;
    if (/^Total\s+[\d,]/.test(t)) {
      const nums = t.split(' ').slice(1).map(num);
      const parties = head.map(h => [...h.matchAll(/\b(Democrat(?:ic)?|Republican|Libertarian|Green|Independent|Non-Partisan|We The People|American Delta)\b/g)].map(x => ({ p: x[1], i: x.index }))).flat();
      // party labels in column order: sort by horizontal position
      parties.sort((a, b) => a.i - b.i);
      if (parties.length !== nums.length) throw new Error(`${f} ${office}: ${parties.length} party labels vs ${nums.length} totals`);
      out.set(office, parties.map((p, i) => ({ party: p.p, total: nums[i] })));
      office = null; head = []; continue;
    }
    if (!/\d/.test(t)) head.push(l);
  }
  return out;
}
// 2024 HD 57 recount report: [{ party, name, total }] from the Recount columns; checks county sum = stated recount total
function hd57(f, checks) {
  const out = []; let party = null;
  for (const l of pdfT(f).split(/\r?\n/)) {
    const t = sp(l);
    if (PARTY.test(t)) { party = t; continue; }
    const m = t.match(/^([A-Z][A-Z' -]+?) ([\d ]+)$/);
    if (m && party) {
      const n = m[2].split(' ').map(Number); if (n.length !== 6) throw new Error('HD57 row ' + t);
      checks.push({ what: `2024 STATE REPRESENTATIVE HD 57 recount ${m[1]}: Gallatin + Park vs stated recount total`, ours: n[3] + n[4], official: n[5] });
      checks.push({ what: `2024 STATE REPRESENTATIVE HD 57 original ${m[1]}: Gallatin + Park vs stated original total`, ours: n[0] + n[1], official: n[2] });
      out.push({ party, name: m[1], counties: { GALLATIN: n[3], PARK: n[4] }, total: n[5], original: n[2] });
      party = null;
    }
  }
  if (out.length !== 2) throw new Error('HD57 recount report: ' + out.length + ' candidates');
  return out;
}

// match canvass entries to our candidates: party category first, then name when a party has more than one candidate
function match(ours, off) {
  const pairs = [], left = [...ours];
  for (const o of off) {
    const cat = partyOf(o.party);
    let pool = left.filter(c => partyOf(c.party) === cat);
    if (pool.length > 1 && o.name) { const n = letters(o.name); pool = pool.filter(c => letters(c.name) === n || letters(c.last) === n || letters(c.name).endsWith(n)); }
    if (pool.length !== 1) { pairs.push([o, null]); continue; }
    left.splice(left.indexOf(pool[0]), 1); pairs.push([o, pool[0]]);
  }
  return { pairs, left };
}

const b = builder(st), checks = [], sources = {};
for (const [y, Y] of Object.entries(YEARS)) {
  const src = { url: U + Y.pct[0], label: Y.pct[2] };
  sources[y] = ['pct', 'leg', 'recount', 'hd57', 'sw'].filter(k => Y[k]).map(k => ({ url: U + Y[k][0], label: Y[k][2] }));
  const rows = precinct(fetchMT(U + Y.pct[0], Y.pct[1]));
  // contest -> Map(name -> { name, last, party, votes })
  const con = new Map();
  for (const r of rows) {
    const k = classify(r.race); if (!k) continue;
    const ck = [k.key, k.sp ? 'sp' : '', k.recount ? 'recount' : ''].join('|');
    const c = con.get(ck) || con.set(ck, { k, cand: new Map() }).get(ck);
    let name = r.name; if (k.o === 'x') name = name.split(/ AND /)[0];  // joint Governor & Lt. Governor ticket: Governor's name
    const e = c.cand.get(name) || { name, last: r.last, party: r.party, votes: 0 };
    const v = num(r.votes); if (!(v >= 0)) throw new Error(`${y} bad votes ${r.votes}`); e.votes += v; c.cand.set(name, e);
  }
  // a recount race replaces the original race of the same district
  for (const ck of [...con.keys()]) if (ck.endsWith('|recount')) con.delete(ck.replace(/recount$/, ''));
  // 2024 HD 57: recount report
  if (Y.hd57) {
    const rc = hd57(fetchMT(U + Y.hd57[0], Y.hd57[1]), checks), orig = con.get('HD57||');
    const { pairs } = match([...orig.cand.values()], rc.map(r => ({ party: r.party, name: r.name })));
    for (const [o, c] of pairs) {
      const r = rc.find(x => x.name === o.name);
      checks.push({ what: `${y} STATE REPRESENTATIVE HD 57 ${o.name}: sum of precincts vs recount report original total`, ours: c ? c.votes : null, official: r.original });
      if (c) c.votes = r.total;   // recount supersedes
    }
    orig.hd57 = true;
  }
  // checks against the canvass
  const leg = legCanvass(fetchMT(U + Y.leg[0], Y.leg[1]));
  const rec = Y.recount ? legCanvass(fetchMT(U + Y.recount[0], Y.recount[1])) : new Map();
  const sw = Y.sw ? swCanvass(fetchMT(U + Y.sw[0], Y.sw[1])) : new Map();
  const seen = new Map(); let nc = 0;
  for (const [ck, c] of [...con.entries()].sort()) {
    const k = c.k;
    for (const e of c.cand.values()) b.add({ y: +y, o: k.o, office: k.office, d: k.d, sp: k.sp, name: e.name, party: e.party, votes: e.votes, writein: /WRITE.?IN/i.test(e.name) || /^W/i.test(e.party) && !/^WTP$/.test(e.party), src: k.recount ? { url: U + Y.recount[0], label: Y.recount[2] } : c.hd57 ? { url: U + Y.hd57[0], label: Y.hd57[2] } : src });
    if (c.hd57) continue;
    let off;
    if (k.o === 'x') off = sw.get(k.key);
    else {
      const list = (k.recount ? rec : leg).get(k.key) || [];
      // a district listed twice (regular + unexpired term): the precinct file's regular race first, unexpired second; match by party/name
      const i = seen.get((k.recount ? 'r' : '') + k.key) || 0; seen.set((k.recount ? 'r' : '') + k.key, i + 1);
      off = list.length > 1 ? list.find(l => match([...c.cand.values()], l).pairs.every(p => p[1])) : list[0];
    }
    if (!off) { console.error(`  ${y} ${ck}: not in the canvass`); continue; }
    const { pairs, left } = match([...c.cand.values()].filter(e => !/WRITE.?IN/i.test(e.name)), off);
    for (const [o, e] of pairs) { checks.push({ what: `${y} ${k.office} ${k.d || ''}${k.sp ? ' (unexpired term)' : ''} ${o.party} ${e ? e.name : o.name || '?'}: sum of precincts vs canvass total`, ours: e ? e.votes : null, official: o.total }); nc++; }
    for (const e of left) { checks.push({ what: `${y} ${k.office} ${k.d || ''} ${e.name}: in the precinct file, not in the canvass`, ours: e.votes, official: null }); nc++; }
  }
  console.error(`  ${y}: ${con.size} contests, ${nc} candidate checks`);
}

write(st, { authority: 'Montana Secretary of State, Elections and Voter Services', sources, contests: b.contests(), checks });
