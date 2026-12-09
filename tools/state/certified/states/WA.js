'use strict';
// Washington: every contest in the Secretary of State's results exports, every election 2016-2026.
//  2016-2025 (results.vote.wa.gov): for each election date the SoS export page lists AllState.csv (state-level contests,
//    statewide/district totals) and AllCounties.csv (every contest, by county; it is exactly the union of the per-county
//    exports). State-level contests are summed from the AllCounties rows and checked candidate by candidate against
//    AllState. Every other AllCounties row is a county-run contest (local office, local measure, district/municipal
//    court, precinct committee officer) and ships as the county reports it (jur = the county as printed).
//  2026 (results.votewa.gov): per election, the SoS 'All Results' workbook (state-level and multi-county contests:
//    'Summary Results' totals + 'Precinct Results' rows per county) and the 'Summary and Precinct Results' workbook (every
//    contest per county; its 'Summary Results' sheet). Same treatment.
//  Recounts: the SoS amended canvasses (scanned, read and transcribed to RAW/WA/transcribed/amended_canvasses.csv) and the
//    SoS county-by-county recount totals for the 2024 primary (TotalsforWeb_AllCandidates.xlsx) supersede the exports.
const fs = require('fs');
const path = require('path');
const { RAW, get, text: rawText, csv, xlsx, num, builder, write } = require('../lib');
const X = require(path.join(__dirname, '../../../node_modules/xlsx'));
const ST = 'WA';
const b = builder(ST), checks = [], sources = {}, notes = [];
const src = (y, s) => { (sources[y] = sources[y] || []).push(s); return s; };

// HTML entities appear inside CSV cells; decode per cell after parsing
const dec = s => String(s).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const parse = f => csv(rawText(f)).filter(r => r.length > 3).map(r => r.map(dec));
const sp1 = s => String(s).replace(/\s+/g, ' ').trim();
// race-name key used to match the county-row name of a state-level contest to its AllState name
const N = s => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
  .replace(/^(STATE MEASURES|ADVISORY VOTES|PROPOSED CONSTITUTIONAL AMENDMENTS?|PROPOSED AMENDMENTS? TO THE CONSTITUTION|UNITED STATES|WASHINGTON STATE|STATEWIDE|STATE OF WASHINGTON)\s+/, '')
  .replace(/^(.+?) \1 /, '$1 ');   // "SNOHOMISH SUPERIOR COURT - SNOHOMISH SUPERIOR COURT - Judge Position 17" (2023 primary AllState)
const title = s => sp1(s).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
// "(Prefers Democratic Party)" -> "Democratic"; "(States No Party Preference)" -> NPA (no party preference)
const party = p => { p = sp1(p); if (!p || /^non-?partisan$/i.test(p)) return ''; if (/no party preference/i.test(p)) return 'NPA'; return p.replace(/^\(?\s*Prefers\s+/i, '').replace(/\s*Party\s*\)?$/i, '').replace(/\)$/, '').trim(); };
const WRITE = /^\s*write[- ]?ins?\s*$/i, NAMEDWRITE = /^\s*write[- ]?in\s*:\s*/i;
const NONCAND = /^\s*(rejected write-?ins|ballots cast|over ?votes|under ?votes|total|registered voters|times counted|blank votes?)\s*$/i;

const EXEC = { 'GOVERNOR': 1, 'LT. GOVERNOR': 'LIEUTENANT GOVERNOR', 'SECRETARY OF STATE': 1, 'STATE TREASURER': 1, 'STATE AUDITOR': 1, 'ATTORNEY GENERAL': 1, 'COMMISSIONER OF PUBLIC LANDS': 1, 'SUPERINTENDENT OF PUBLIC INSTRUCTION': 1, 'INSURANCE COMMISSIONER': 1 };
// a state-level race name (any of the spellings the SoS has used 2016-2026) -> { o, office, d, jur, primary } or null
function stateRace(raw) {
  const s = sp1(raw).replace(/^(STATEWIDE|WASHINGTON STATE) - /i, '').replace(/\s*\((\d+)-year term\)$/i, '');
  const U = s.toUpperCase(); let m;
  if ((m = /^PRESIDENT\s*-?\s*(DEMOCRATIC|REPUBLICAN) PARTY$/.exec(U))) return { o: 'f', office: 'PRESIDENT', primary: title(m[1]) };
  if (U === 'PRESIDENT/VICE PRESIDENT') return { o: 'f', office: 'PRESIDENT/VICE PRESIDENT' };
  if (U === 'U.S. SENATOR') return { o: 'f', office: 'U.S. SENATOR' };
  if ((m = /^CONGRESSIONAL DISTRICT (\d+) - U\.S\. REPRESENTATIVE$/.exec(U) || /^U\.S\. REPRESENTATIVE - CONGRESSIONAL DISTRICT (\d+)$/.exec(U))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: m[1] };
  if ((m = /^LEGISLATIVE DISTRICT (\d+) - STATE SENATOR$/.exec(U) || /^STATE SENATOR - LEGISLATIVE DISTRICT (\d+)$/.exec(U))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = /^LEGISLATIVE DISTRICT (\d+) - (?:STATE )?REPRESENTATIVE,? POS(?:ITION|\.)? ?(\d)$/.exec(U))) return { o: 'l', office: 'STATE REPRESENTATIVE POS. ' + m[2], d: m[1] };
  if ((m = /^STATE REPRESENTATIVE POS\. ?(\d) - LEGISLATIVE DISTRICT (\d+)$/.exec(U))) return { o: 'l', office: 'STATE REPRESENTATIVE POS. ' + m[1], d: m[2] };
  if (EXEC[U]) return { o: 'x', office: EXEC[U] === 1 ? U : EXEC[U] };
  if ((m = /^SUPREME COURT - JUSTICE POSITION #?0*(\d+)$/.exec(U) || /^JUSTICE POSITION #?0*(\d+) - SUPREME COURT$/.exec(U))) return { o: 'c', office: 'SUPREME COURT JUSTICE', d: 'POSITION ' + m[1] };
  if ((m = /^COURT OF APPEALS, DIVISION (\d+), DISTRICT (\d+) - JUDGE POSITION (?:NO\. )?#?0*(\d+)$/.exec(U))) return { o: 'c', office: 'COURT OF APPEALS JUDGE', d: `DIVISION ${m[1]}, DISTRICT ${m[2]}, POSITION ${m[3]}` };
  if ((m = /^(.+?) SUPERIOR COURT - (?:JUDGE POSITION (?:NO\. )?#?0*(\d+)|JUDGE, DEPARTMENT (\d+)|SUPERIOR COURT JUDGE)$/.exec(U)))
    return { o: 'c', office: 'SUPERIOR COURT JUDGE', jur: title(m[1].replace(/ COUNTY$/, '')), d: m[2] ? 'POSITION ' + m[2] : m[3] ? 'DEPARTMENT ' + m[3] : null };
  if (/^(INITIATIVE|REFERENDUM|ADVISORY VOTE|SENATE JOINT|HOUSE JOINT|ENGROSSED (SENATE|HOUSE) JOINT|PROPOSED AMENDMENT)/.test(U) && !/\b(COUNTY|CITY|TOWN) CHARTER\b/.test(U)) return { o: 'b', office: 'STATE BALLOT MEASURE', d: s };
  return null;
}
// a county-run contest: o and office from the race name and its choices
const MEAS = /^\W*(levy|bonds?|tax|proposition|annexation|charter amendment)?\W*(yes|no|approved?|rejected?|for|against|maintain(ed)?|repeal(ed)?|adopt(ed)?|retain(ed)?|shall)\b/i;
function localRace(race, jurName, cands, jcat) {
  const r = sp1(race); let m;
  if ((m = /precinct committee officer\W*(democratic|republican)/i.exec(r))) return { o: 'k', office: r, primary: title(m[1]) };
  const names = cands.filter(n => !WRITE.test(n) && !NAMEDWRITE.test(n));
  if (names.length && names.every(n => MEAS.test(n))) return { o: 'b', office: 'LOCAL BALLOT MEASURE', d: r };
  if (jcat === 'Judicial' || /\b(court|judge|justice)\b/i.test(r)) return { o: 'c', office: r };
  return { o: 'k', office: r };
}

// sp: seats the SoS's own certifications label unexpired / short / short & full / initial partial term. The exports never
// carry the term in the race name, so they are listed here with the record that labels them (pages read from the scans).
// Each entry flags that year's general and primary contests for the seat.
const SP = [
  // 2020 State Candidate Certification--signed.pdf (text layer): "(4 Year Short & Full Term)", "(2 Year Short & Full Term)", "(6 Year Short & Full Term)", "(2 Year Unexpired Term)"
  [2020, 'u', 'STATE SENATOR', '1'], [2020, 'l', 'STATE REPRESENTATIVE POS. 1', '1'], [2020, 'u', 'STATE SENATOR', '10'],
  [2020, 'l', 'STATE REPRESENTATIVE POS. 2', '30'], [2020, 'l', 'STATE REPRESENTATIVE POS. 2', '40'],
  [2020, 'c', 'SUPREME COURT JUSTICE', 'POSITION 3'], [2020, 'c', 'SUPREME COURT JUSTICE', 'POSITION 6'],
  // 2021 Certification of Candidates to General Election.pdf p1: "(3-year unexpired, Nonpartisan)"
  [2021, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 2, DISTRICT 3, POSITION 1'], [2021, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 3', 'Ferry, Pend Oreille, Stevens'],
  // 2022 certification of candidates to the general election final.pdf p2 "Secretary of State (2-year unexpired term)"; p9 "(4-year unexpired term)", "(2-year unexpired term)"
  [2022, 'x', 'SECRETARY OF STATE', null], [2022, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 2, DISTRICT 2, POSITION 1'],
  [2022, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 4', 'Benton, Franklin'], [2022, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 6', 'Benton, Franklin'],
  // 2023 Certification of Candidates to General.pdf p1-2: "(n-year unexpired term)", "(1-year initial partial term)"
  [2023, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 1, DISTRICT 1, POSITION 3'], [2023, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 1, DISTRICT 1, POSITION 4'],
  [2023, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 2, DISTRICT 1, POSITION 2'], [2023, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 3', 'Benton, Franklin'],
  [2023, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 1', 'Jefferson'], [2023, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 1', 'Mason'],
  [2023, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 16', 'Snohomish'], [2023, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 17', 'Snohomish'],
  // Certification of Candidates to 2024 General Election FINAL.pdf p8, p13-16: "(n-year short & full term)"
  [2024, 'u', 'STATE SENATOR', '23'], [2024, 'l', 'STATE REPRESENTATIVE POS. 2', '23'], [2024, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 3, DISTRICT 1, POSITION 1'],
  [2024, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 1', 'Adams'], [2024, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 2', 'Grays Harbor'],
  [2024, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 41', 'King'], [2024, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 1', 'Okanogan'],
  [2024, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 12', 'Snohomish'],
  // 2025 Certification of Candidates to General Election.pdf (text layer): "(3-year unexpired term)", "(1-year unexpired term)"
  [2025, 'u', 'STATE SENATOR', '5'], [2025, 'u', 'STATE SENATOR', '26'], [2025, 'u', 'STATE SENATOR', '33'], [2025, 'l', 'STATE REPRESENTATIVE POS. 1', '33'],
  [2025, 'u', 'STATE SENATOR', '34'], [2025, 'l', 'STATE REPRESENTATIVE POS. 1', '34'], [2025, 'l', 'STATE REPRESENTATIVE POS. 1', '41'],
  // 2026 Certification of Candidates to General Election.pdf p3, p15-17: "(2-year short & full term)", "(2-year unexpired term)"
  [2026, 'l', 'STATE REPRESENTATIVE POS. 1', '5'], [2026, 'c', 'SUPREME COURT JUSTICE', 'POSITION 1'], [2026, 'c', 'SUPREME COURT JUSTICE', 'POSITION 5'],
  [2026, 'c', 'COURT OF APPEALS JUDGE', 'DIVISION 3, DISTRICT 2, POSITION 1'], [2026, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 4', 'Cowlitz'],
  [2026, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 2', 'Ferry, Pend Oreille, Stevens'], [2026, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 3', 'Grant'],
  [2026, 'c', 'SUPERIOR COURT JUDGE', 'POSITION 2', 'Okanogan'],
];
const spUsed = new Set();
const isSP = (y, r) => { const i = SP.findIndex(([sy, o, office, d, jur]) => sy === y && o === r.o && office === r.office && (d || null) === (r.d || null) && (!jur || jur === r.jur)); if (i >= 0) spUsed.add(i); return i >= 0; };
// a county-run contest: unexpired / short term when its printed name says so, or (single-county superior court seats the
// county reports itself, 2026) when the SP list flags that county's position
const spLocal = (y, kind, cls, race) => {
  if (kind === 'special' && cls.o !== 'b') return true;
  const m = /superior court.*?position\s*#?0*(\d+)/i.exec(race);
  const listed = !!m && cls.o === 'c' && isSP(y, { o: 'c', office: 'SUPERIOR COURT JUDGE', d: 'POSITION ' + m[1], jur: cls.jur });
  return listed || /unexpired|short\s*(&|and)\s*full|short term|partial term/i.test(race);
};

// recounts: amended canvass figures read from the scans, keyed by election date + contest classification
const ckey = cls => [cls.o, cls.office, cls.d || '', cls.jur || ''].join('|');
const AMEND = new Map();
{
  const rows = csv(rawText(path.join(RAW, ST, 'transcribed', 'amended_canvasses.csv'))).filter(r => r.length > 5);
  const h = rows[0];
  for (const r of rows.slice(1)) {
    const o = Object.fromEntries(h.map((k, i) => [k, r[i]]));
    const k = o.date + '|' + ckey(stateRace(o.race));
    if (!AMEND.has(k)) AMEND.set(k, { doc: o.doc, url: o.url, signed: o.signed, page: o.page, race: o.race, cand: [] });
    AMEND.get(k).cand.push([o.candidate, o.party, num(o.votes)]);
  }
}
const amendUsed = new Set();
const fmt = n => Number(n).toLocaleString('en-US');

// one contest's figures, written to the builder; key fields from the classification
function put(y, el, status, cls, sp, primary, name, partyName, votes, writein, s) {
  b.add({ y, el, status, o: cls.o, office: cls.office, d: cls.d ?? null, jur: cls.jur || null, sp, primary, name, party: partyName, votes, writein, src: s });
}
// primary flag: the August primary is Washington's Top 2 primary, open to all voters and not a party nomination
// (RCW 29A.52.112), so its candidate contests are 'nonpartisan'; presidential primaries and precinct committee officer
// races are party contests (party name); ballot measures are never primaries.
const primaryOf = (kind, cls) => cls.primary || (cls.o === 'b' ? null : kind === 'top2' ? 'nonpartisan' : null);

// ---------------------------------------------------------------- 2016-2025
const DATES = ['20160209', '20160426', '20160524', '20160802', '20161108', '20170214', '20170425', '20170801', '20171107', '20180213', '20180424', '20180807', '20181106',
  '20190212', '20190423', '20190806', '20191105', '20200211', '20200310', '20200428', '20200804', '20201103', '20210209', '20210427', '20210803', '20211102',
  '20220208', '20220426', '20220802', '20221108', '20230214', '20230425', '20230801', '20231107', '20240213', '20240312', '20240423', '20240806', '20241105',
  '20250211', '20250422', '20250805', '20251104'];   // every 2016-2025 "Results" link on the SoS election results index
for (const D of DATES) {
  const y = +D.slice(0, 4), base = `https://results.vote.wa.gov/results/${D}/`;
  const page = rawText(get(ST, base + 'export.html', `pages/${D}_export.html`));
  const el = sp1((/<h1[^>]*>([^<]+)<\/h1>/i.exec(page) || /<h[12][^>]*>([^<]*(?:Election|Primary)[^<]*)</i.exec(page))[1]).replace(/\s+Results$/i, '');
  const kind = /presidential primary/i.test(el) ? 'pres' : /primary/i.test(el) ? 'top2' : /general/i.test(el) ? 'general' : 'special';
  const sC = src(y, { label: `Washington SoS, ${el} results by county (AllCounties.csv)`, url: base + `export/${D}_AllCounties.csv` });
  const sS = src(y, { label: `Washington SoS, ${el} state-level results (AllState.csv)`, url: base + `export/${D}_AllState.csv` });
  // official state-level totals
  const off = new Map();
  for (const r of parse(get(ST, sS.url)).slice(1)) {
    const [race, cand, p, v, , jcat] = r;
    const k = N(race); let o = off.get(k);
    if (!o) { const cls = stateRace(race); if (!cls) throw new Error(`${D} unclassified state race ${race}`); off.set(k, o = { race: sp1(race), cls, jcat, cand: new Map(), w: 0 }); }
    if (WRITE.test(cand)) o.w += num(v); else if (!NONCAND.test(cand)) o.cand.set(sp1(cand.replace(NAMEDWRITE, '')), { v: num(v), p: party(p) });
  }
  const ours = new Map(), local = new Map(), seen = new Set(), dup = new Map();
  for (const r of parse(get(ST, sC.url)).slice(1)) {
    const [county, race, cand, p, v, , jcat] = r;
    if (NONCAND.test(cand)) continue;
    // the 2024 primary Thurston export repeats each row of its state-level contests twice, identically; a row repeated
    // verbatim is one listing, not two sets of votes (disclosed in a note below)
    const rk = r.join('\u0001');
    if (seen.has(rk)) { const d = dup.get(sp1(county)) || { n: 0, st: false }; d.n++; d.st = d.st || off.has(N(race)); dup.set(sp1(county), d); continue; }
    seen.add(rk);
    const k = N(race), o = off.get(k);
    if (o) {
      if (AMEND.has(D + '|' + ckey(o.cls)) || (D === '20240806' && o.cls.office === 'COMMISSIONER OF PUBLIC LANDS')) continue;   // recounted: see below
      const wi = WRITE.test(cand), name = sp1(cand.replace(NAMEDWRITE, ''));
      put(y, el, 'official', o.cls, isSP(y, o.cls), primaryOf(kind, o.cls), name, wi ? '' : (o.cand.get(name) || {}).p ?? party(p), v, wi, sC);
      const t = ours.get(k) || { cand: new Map(), w: 0 }; ours.set(k, t);
      if (wi) t.w += num(v); else t.cand.set(name, (t.cand.get(name) || 0) + num(v));
    } else {
      const lk = county + '|' + sp1(race);
      if (!local.has(lk)) local.set(lk, { county: sp1(county), race, jcat, rows: [] });
      local.get(lk).rows.push([cand, p, v]);
    }
  }
  for (const [c, d] of dup) notes.push({ y, text: `The SoS ${el} results export for ${c} County (AllCounties.csv, and the county's own export) lists ${d.n} result rows twice, word for word and figure for figure. Each repeated row is counted once${d.st ? '; the SoS state-level totals (AllState.csv) match the figures counted once' : ''}.` });
  for (const L of local.values()) {
    const cls = { ...localRace(L.race, L.county, L.rows.map(r => r[0]), L.jcat), jur: L.county };
    const spl = spLocal(y, kind, cls, L.race);
    for (const [cand, p, v] of L.rows) { const wi = WRITE.test(cand); put(y, el, 'official', cls, spl, primaryOf(kind, cls), sp1(cand.replace(NAMEDWRITE, '')), wi ? '' : party(p), v, wi, sC); }
  }
  for (const [k, o] of off) {
    if (AMEND.has(D + '|' + ckey(o.cls)) || (D === '20240806' && o.cls.office === 'COMMISSIONER OF PUBLIC LANDS')) continue;
    const t = ours.get(k) || { cand: new Map(), w: 0 }, lab = `${y} ${el}: ${o.race}`;
    for (const [n, e] of o.cand) checks.push({ what: `${lab}: ${n}`, ours: t.cand.get(n) ?? null, official: e.v });
    for (const n of t.cand.keys()) if (!o.cand.has(n)) checks.push({ what: `${lab}: ${n} (county rows only)`, ours: t.cand.get(n), official: null });
    if (o.w || t.w) checks.push({ what: `${lab}: write-in`, ours: t.w, official: o.w });
  }
  // recounted contests (amended canvasses), imported from the transcription of the scan; write-ins (which the amended
  // canvasses do not list) stay as the exports give them
  for (const [k, o] of off) {
    if (D === '20240806' && o.cls.office === 'COMMISSIONER OF PUBLIC LANDS') continue;   // recount2024 below
    const A = AMEND.get(D + '|' + ckey(o.cls)); if (!A) continue;
    amendUsed.add(D + '|' + ckey(o.cls));
    const sA = src(y, { label: `Washington SoS, ${A.doc} (signed ${A.signed}; scanned, read and transcribed)`, url: A.url });
    for (const [n, p, v] of A.cand) {
      const wi = WRITE.test(n);
      put(y, el, 'official', o.cls, isSP(y, o.cls), primaryOf(kind, o.cls), n, wi ? '' : party(p), v, wi, sA);
      checks.push({ what: `${y} ${el}: ${o.race}: ${n} (amended canvass, p${A.page})`, ours: v, official: v });
    }
    if (!A.cand.some(c => WRITE.test(c[0])) && o.w) put(y, el, 'official', o.cls, isSP(y, o.cls), primaryOf(kind, o.cls), 'Write-in', '', o.w, true, sS);
    const was = A.cand.filter(c => !WRITE.test(c[0])).map(([n, , v]) => `${n} ${fmt(o.cand.get(n) ? o.cand.get(n).v : 0)}`).join(', ');
    const now = A.cand.map(([n, , v]) => `${n} ${fmt(v)}`).join(', ');
    notes.push({ y, text: `${o.race} (${el}) went to a recount. The original canvass in the SoS results exports (AllState.csv / AllCounties.csv) gives ${was}; the SoS "${A.doc}" (signed ${A.signed}) gives ${now}. The contest uses the amended canvass, read from the scanned document${A.cand.some(c => WRITE.test(c[0])) ? '' : `; the amended canvass lists no write-ins, so the ${fmt(o.w)} write-in votes are the original canvass figure`}.` });
  }
  if (D === '20240806') recount2024(y, el, off, sS);
}

// 2024 primary Commissioner of Public Lands: SoS county-by-county recount totals (Initial / Recount / Variance), checked
// against the amended canvass of Sep 4, 2024
function recount2024(y, el, off, sS) {
  const k = [...off.keys()].find(k => off.get(k).cls.office === 'COMMISSIONER OF PUBLIC LANDS'), o = off.get(k);
  const url = 'https://www.sos.wa.gov/sites/default/files/2024-09/TotalsforWeb_AllCandidates.xlsx';
  const s = src(y, { label: 'Washington SoS, 2024 Primary Commissioner of Public Lands recount totals by county (TotalsforWeb_AllCandidates.xlsx)', url });
  const rows = xlsx(get(ST, url, 'docs/TotalsforWeb_AllCandidates.xlsx')).Sheet1;
  const names = rows[0], hdr = rows[1], tot = new Map();
  for (const r of rows.slice(2)) {
    if (!r[0] || /^total$/i.test(String(r[0]).trim())) continue;
    for (let i = 1; i < hdr.length; i++) {
      if (!/^recount$/i.test(String(hdr[i]).trim())) continue;
      const n = sp1(names[i - 1]); if (/^(overvote|undervote|totals?)$/i.test(n)) continue;
      const wi = WRITE.test(n);
      put(y, el, 'official', o.cls, isSP(y, o.cls), 'nonpartisan', wi ? 'Write-in' : n, wi ? '' : (o.cand.get(n) || {}).p || '', r[i], wi, s);
      tot.set(n.toUpperCase(), (tot.get(n.toUpperCase()) || 0) + num(r[i]));
    }
  }
  const A = AMEND.get('20240806|' + ckey(o.cls)); amendUsed.add('20240806|' + ckey(o.cls));
  src(y, { label: `Washington SoS, ${A.doc} (signed ${A.signed}; scanned, read and transcribed)`, url: A.url });
  for (const [n, , v] of A.cand) checks.push({ what: `${y} ${el}: Commissioner of Public Lands: ${n} (recount totals vs amended canvass p${A.page})`, ours: tot.get(n.toUpperCase()) ?? null, official: v });
  const was = [...o.cand].map(([n, e]) => `${n} ${fmt(e.v)}`).concat([`write-in ${fmt(o.w)}`]).join(', ');
  notes.push({ y, text: `Commissioner of Public Lands (${el}) went to a recount. The original canvass in the SoS results exports (AllState.csv / AllCounties.csv) gives ${was}; the SoS "${A.doc}" (signed ${A.signed}) gives ${A.cand.map(([n, , v]) => `${n} ${fmt(v)}`).join(', ')}. The contest uses the SoS county-by-county recount totals (TotalsforWeb_AllCandidates.xlsx), checked against the amended canvass read from the scan.` });
}

// ---------------------------------------------------------------- 2026 (new results platform)
const J = '01000000-f977-1a83-1ed4-08ddd69e9e69';   // the State of Washington jurisdiction on results.votewa.gov
const summarySheet = f => X.utils.sheet_to_json(X.readFile(f, { sheets: ['Summary Results'] }).Sheets['Summary Results'], { header: 1, raw: true, defval: '' });
const cty = s => sp1(s).replace(/ County$/i, '');   // "Adams County" -> "Adams", as the 2016-2025 exports print it
for (const D of ['20260210', '20260428', '20260804', '20261103']) {
  const y = 2026, api = `https://results.votewa.gov/results/public/api/elections/washington/${D}`;
  const E = JSON.parse(rawText(get(ST, api, `pages/api-${D}.json`)));
  const el = E.name.find(n => n.languageId === 'en').text, status = E.isOfficialResults ? 'official' : 'unofficial';
  const kind = /primary/i.test(el) ? 'top2' : /general/i.test(el) ? 'general' : 'special';
  const rep = n => E.publicReportCategories.flatMap(c => c.reports).find(r => r.reportName === n).blobName;
  const ua = `https://results.votewa.gov/cdn/results/${J}/${encodeURIComponent(rep('All Results Excel'))}`;
  const uc = `https://results.votewa.gov/cdn/results/${J}/${encodeURIComponent(rep('Summary and Precinct Results Excel'))}`;
  const sA = src(y, { label: `Washington SoS, ${el} All Results (${status})`, url: ua }), sCo = src(y, { label: `Washington SoS, ${el} Summary and Precinct Results by county (${status})`, url: uc });
  const wa = xlsx(get(ST, ua, D === '20261103' ? '2026_All_Results.xlsx' : `${D}_${rep('All Results Excel')}`));
  // All Results: 'Summary Results' = totals; 'Precinct Results' = one row per county per choice
  const off = new Map();
  for (const r of wa['Summary Results'].slice(1)) {
    const [office, , cand, , p, v] = r; if (!sp1(office)) continue;
    const k = sp1(office); let o = off.get(k);
    if (!o) off.set(k, o = { race: k, cand: new Map(), w: 0, counties: new Set(), rows: [] });
    if (NONCAND.test(cand)) continue;
    if (WRITE.test(cand)) o.w += num(v); else o.cand.set(sp1(cand), { v: num(v), p: party(p) });
  }
  for (const r of wa['Precinct Results'].slice(1)) {
    const [county, office, , cand, , p, v] = r; if (!sp1(office)) continue;
    const o = off.get(sp1(office)); if (!o) throw new Error(`${D} county row for ${office} not in summary`);
    o.counties.add(cty(county)); if (!NONCAND.test(cand)) o.rows.push([cty(county), sp1(cand), p, v]);
  }
  // the two workbooks can spell a state-level race differently (Aug 2026: "State Representative Pos. 1 - Legislative
  // District 18" in All Results, "Legislative District 18 - State Representative Pos. 1" per county), so state-level
  // contests are matched on their classification
  const ckRace = race => { const c = stateRace(race); return c ? ckey(c) : sp1(race); };
  const covered = new Set();
  for (const o of off.values()) {
    for (const c of o.counties) covered.add(c + '|' + ckRace(o.race));
    let cls = stateRace(o.race);
    // not a state office or measure: a multi-county local contest, which the SoS totals across its counties
    if (!cls) cls = { ...localRace(o.race, null, [...o.cand.keys()], ''), jur: [...o.counties].sort().join(', ') };
    o.cls = cls;
    const A = AMEND.get(D + '|' + ckey(cls));
    const t = { cand: new Map(), w: 0 };
    for (const [county, cand, p, v] of o.rows) {
      const wi = WRITE.test(cand);
      if (wi) t.w += num(v); else t.cand.set(cand, (t.cand.get(cand) || 0) + num(v));
      if (!A) put(y, el, status, cls, isSP(y, cls), primaryOf(kind, cls), cand, wi ? '' : (o.cand.get(cand) || {}).p ?? party(p), v, wi, sA);
    }
    const lab = `${y} ${el}: ${o.race}`;
    for (const [n, e] of o.cand) checks.push({ what: `${lab}: ${n}`, ours: t.cand.get(n) ?? null, official: e.v });
    for (const n of t.cand.keys()) if (!o.cand.has(n)) checks.push({ what: `${lab}: ${n} (county rows only)`, ours: t.cand.get(n), official: null });
    if (o.w || t.w) checks.push({ what: `${lab}: write-in`, ours: t.w, official: o.w });
    if (A) {   // recount: amended canvass supersedes
      amendUsed.add(D + '|' + ckey(cls));
      const sa = src(y, { label: `Washington SoS, ${A.doc} (signed ${A.signed}; scanned, read and transcribed)`, url: A.url });
      for (const [n, p, v] of A.cand) { const wi = WRITE.test(n); put(y, el, status, cls, isSP(y, cls), primaryOf(kind, cls), wi ? 'Write-in' : n, wi ? '' : party(p), v, wi, sa); checks.push({ what: `${lab}: ${n} (amended canvass, p${A.page})`, ours: v, official: v }); }
      const was = [...o.cand].map(([n, e]) => `${n} ${fmt(e.v)}`).concat([`write-in ${fmt(o.w)}`]).join(', ');
      notes.push({ y, text: `${o.race} (${el}) went to a recount. The SoS All Results workbook gives ${was}; the SoS "${A.doc}" (signed ${A.signed}) gives ${A.cand.map(([n, , v]) => `${n} ${fmt(v)}`).join(', ')}. The contest uses the amended canvass, read from the scanned document.` });
    }
  }
  // every other contest, as each county reports it
  const rows = summarySheet(get(ST, uc, `${D}_${rep('Summary and Precinct Results Excel')}`));
  const local = new Map(), ids = new Map();
  for (const r of rows.slice(1)) {
    const [county, office, id, cand, , p, v] = r; if (!sp1(office)) continue;
    const c = cty(county), race = sp1(office);
    if (covered.has(c + '|' + ckRace(race))) continue;
    const lk = c + '|' + race + '|' + id;
    if (!local.has(lk)) { local.set(lk, { county: c, race, id, rows: [] }); const ik = c + '|' + race; ids.set(ik, (ids.get(ik) || 0) + 1); }
    if (!NONCAND.test(cand)) local.get(lk).rows.push([sp1(cand), p, v]);
  }
  for (const L of local.values()) {
    if (stateRace(L.race)) throw new Error(`${D} ${L.county}: state-level contest ${L.race} missing from All Results`);
    const cls = { ...localRace(L.race, L.county, L.rows.map(r => r[0]), ''), jur: L.county };
    if (ids.get(L.county + '|' + L.race) > 1) cls.d = (cls.d ? cls.d + ' ' : '') + `(contest ${L.id})`;   // two contests, same printed name, same county
    const spl = spLocal(y, kind, cls, L.race);
    for (const [cand, p, v] of L.rows) { const wi = WRITE.test(cand); put(y, el, status, cls, spl, primaryOf(kind, cls), cand, wi ? '' : party(p), v, wi, sCo); }
  }
  // contests the All Results summary lists with no county rows and that no county workbook row carries (e.g. Aug 2026
  // zero-vote levies): ship the SoS summary figures as printed
  const countyRaces = new Set(rows.slice(1).map(r => sp1(r[1])));
  for (const o of off.values()) {
    if (o.rows.length || countyRaces.has(o.race)) continue;
    const cls = { ...o.cls, jur: o.cls.jur || null };
    for (const [n, e] of o.cand) put(y, el, status, cls, isSP(y, cls), primaryOf(kind, cls), n, e.p, e.v, false, sA);
    if (o.w) put(y, el, status, cls, isSP(y, cls), primaryOf(kind, cls), 'Write-in', '', o.w, true, sA);
  }
}

for (const k of AMEND.keys()) if (!amendUsed.has(k)) throw new Error('amended canvass not applied: ' + k);
SP.forEach((s, i) => { if (!spUsed.has(i)) console.warn('sp entry matched no contest:', s.join(' | ')); });
for (const y of Object.keys(sources)) if (+y >= 2020) src(+y, { label: 'Washington SoS, certifications of candidates to the general election (term of each seat, for unexpired / short-term flags)', url: 'https://www.sos.wa.gov/elections/data-research/election-data-and-maps/election-results-and-voters-pamphlets' });
write(ST, { authority: 'Washington Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
