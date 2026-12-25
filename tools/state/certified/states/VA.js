'use strict';
// Virginia: every contest the Virginia Department of Elections publishes, 2016-2026. Three official Department sources:
//  1. The Elections Database (historical.elections.virginia.gov, the Department's ElStats site, tenant va2): one record
//     per contest with candidate totals, write-ins and "Total Votes Cast", seats, special flag, primary party and the
//     election's name; ballot questions with Yes/No. Downloaded in bulk through the site's own search API (500 contests a
//     page). This is the PRIMARY source: every contest in it ships with its figures.
//  2. The precinct results files: SBE_CSV/ELECTIONS/ELECTIONRESULTS/{y}/*.csv (every election 2016 - April 2023) and the
//     results site's JSON export for every election since June 2023 (enr.elections.virginia.gov, "export-<election>.json",
//     per-locality and statewide totals). Each of their contests is matched to the Elections Database contest(s) for the
//     same election date by candidate names, office and place, and checked candidate by candidate (the database splits a
//     contest that crosses locality lines into one record per locality, so one precinct-file contest may match several).
//     A precinct-file contest with no counterpart in the database ships from the precinct file. Elections the database
//     does not carry (the August 29, 2023 House District 6 special and the November 3, 2026 general) ship from the export.
//  3. The results site's flag isOfficialResults: false -> status 'unofficial' (2026 November General; the April 21, 2026
//     special, which the Department's results page lists as unofficial after the Supreme Court of Virginia voided it).
// Checks are disclosures: (a) each database contest's candidates + write-ins against its own "Total Votes Cast";
// (b) the precinct files' sums against the database figures. A failing check ships as a discrepancy; nothing is dropped.
const fs = require('fs');
const path = require('path');
const { RAW, get, text, csv, num, builder, write } = require('../lib');
const ST = 'VA';
const b = builder(ST), checks = [], notes = [], sources = {};
const srcAdd = (y, label, url) => { const s = (sources[y] = sources[y] || []); if (!s.some(x => x.url === url)) s.push({ label, url }); };
const DIRV = path.join(RAW, ST);
const norm = s => String(s == null ? '' : s).replace(/&/g, ' and ').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const iso = s => new Date(String(s).slice(0, 10)).toISOString().slice(0, 10);
const curlJson = (url, file, body, headers = []) => {
  const f = path.join(DIRV, file);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const { execFileSync } = require('child_process');
    const args = ['-s', '-f', '-L', '--max-time', '300', '-A', 'Mozilla/5.0', '-H', 'Accept: application/json', ...headers.flatMap(h => ['-H', h]), '-o', f];
    if (body) args.push('-H', 'content-type: application/json', '--data-binary', body);
    execFileSync('curl.exe', [...args, url], { windowsHide: true });
  }
  return JSON.parse(text(f));
};

// ---------------------------------------------------------------- 1. Elections Database (primary)
const HIST = 'https://historical.elections.virginia.gov';
const Q = `query Q($f: SearchFilters!, $p: Pagination!) { search(filters: $f, pagination: $p) { meta { currentPage totalPages totalResults } results { id nSeats isSpecial isRunoff verifiedAt officeModifier eventTypeDisplayName ballotQuestionId ballotQuestion { questionNumber questionNickname questionText type { name } } event { id startDate isSpecial type { name } } primaryParty { name } office { name } division { displayName } candidates { displayName nVotes isWriteIn party { name } candidate { pseudocandidate firstName lastName } } } } }`;
const QE = `query Q($f: SearchFilters!) { searchSuggestions(filters: $f) { events { id name group count } } }`;
const filt = (y, kind) => ({ global: { years: { from: y, to: y } }, ...(kind === 'c' ? { contests: { candidates: [], divisions: [], offices: [] } } : { ballotQuestions: { text: '', types: [], number: '', divisions: [] } }), specialElectionsOnly: false, voterStats: false, stages: [] });
const gql = (query, variables, file) => { const j = curlJson(`${HIST}/api/graphql_pr`, file, JSON.stringify({ query, variables }), ['X-Elstats-Tenant: va2']); return j.data || j; };
const db = [], evName = new Map();
for (let y = 2016; y <= 2026; y++) for (const kind of ['c', 'b']) {
  for (let p = 1; ; p++) {
    const d = gql(Q, { f: filt(y, kind), p: { page: p, size: 500 } }, `elstats/${kind}-${y}-p${p}.json`);
    db.push(...d.search.results); if (p >= d.search.meta.totalPages) break;
  }
  for (const e of gql(QE, { f: filt(y, kind) }, `elstats/events-${kind}-${y}.json`).searchSuggestions.events) evName.set(String(e.id), e.name);
}
const PSEUDO = new Set(['TOTAL_VOTES', 'TOTAL_BALLOTS', 'PSEUDOCANDIDATE', 'ALL_OTHER_CANDIDATES']);
// office family shared by all three sources' office titles
const fam = s => { s = norm(s); return /HOUSE OF REPRESENTATIVES|U S HOUSE/.test(s) ? 'USH' : /UNITED STATES SENATE|U S SENATE/.test(s) ? 'USS' : /^PRESIDENT\b|PRESIDENT AND VICE/.test(s) ? 'PRES' : /LIEUTENANT GOVERNOR/.test(s) ? 'LG' : /^GOVERNOR$/.test(s) ? 'GOV' : /ATTORNEY GENERAL/.test(s) ? 'AG' : /HOUSE OF DELEGATES|STATE REPRESENTATIVE/.test(s) ? 'HOD' : /SENATE OF VIRGINIA|STATE SENATE/.test(s) ? 'SEN' : /MAYOR/.test(s) ? 'MAYOR' : /SCHOOL BOARD/.test(s) ? 'SB' : /SUPERVISOR/.test(s) ? 'BOS' : /COUNTY BOARD/.test(s) ? 'CB' : /COUNCIL/.test(s) ? 'COUNCIL' : /SOIL/.test(s) ? 'SWCD' : /SHERIFF/.test(s) ? 'SHERIFF' : /TREASURER/.test(s) ? 'TREAS' : /COMMONWEALTH/.test(s) ? 'CA' : /REVENUE/.test(s) ? 'COR' : /CLERK/.test(s) ? 'CLERK' : /RECORDER/.test(s) ? 'REC' : s; };
const FED = { USH: 'U.S. HOUSE', USS: 'U.S. SENATE', PRES: 'PRESIDENT' }, EXEC = { GOV: 'GOVERNOR', LG: 'LIEUTENANT GOVERNOR', AG: 'ATTORNEY GENERAL' };
// the General Assembly keeps the chamber titles the Department's results files print
const LEG = { SEN: ['u', 'MEMBER SENATE OF VIRGINIA'], HOD: ['l', 'MEMBER HOUSE OF DELEGATES'] };
const tok = s => norm(s).split(' ').filter(Boolean);
for (const c of db) {
  c.date = c.event.startDate.slice(0, 10); c.y = +c.date.slice(0, 4);
  c.isBQ = !!c.ballotQuestion; c.fam = c.isBQ ? 'BQ' : fam(c.office.name);
  c.div = ((c.division && c.division.displayName) || '').replace(/\s+/g, ' ').trim(); c.place = norm(c.div);
  c.real = c.candidates.filter(x => !PSEUDO.has(x.candidate && x.candidate.pseudocandidate) && !/^BQ_/.test((x.candidate && x.candidate.pseudocandidate) || ''));
  c.tok = c.real.map(x => tok(x.displayName));
  c.wi = c.candidates.filter(x => x.candidate && x.candidate.pseudocandidate === 'ALL_OTHER_CANDIDATES').reduce((a, x) => a + x.nVotes, 0);
  const tv = c.candidates.find(x => x.candidate && x.candidate.pseudocandidate === 'TOTAL_VOTES'); c.tv = tv ? tv.nVotes : null;
}
const dbBy = new Map(); for (const c of db) { if (!dbBy.has(c.date)) dbBy.set(c.date, []); dbBy.get(c.date).push(c); }

// ---------------------------------------------------------------- 2. precinct results files (checks + contests the database lacks)
const P = []; // { src, url, el, date, title, dt, dn, locs:Set, cand:[{name,first,last,party,v}], w, seats, bq, primary, status }
const SUFFIX = /^(JR|SR|II|III|IV|V)$/;
// (a) SBE precinct CSVs, every file the Department lists for 2016-2023
const SBE = 'https://apps.elections.virginia.gov/SBE_CSV/ELECTIONS/ELECTIONRESULTS';
for (let y = 2016; y <= 2023; y++) {
  const idx = text(get(ST, `${SBE}/${y}/`, `sbe-index/${y}.html`));
  for (const m of idx.matchAll(/HREF="([^"]+\.csv)"/gi)) {
    const url = 'https://apps.elections.virginia.gov' + m[1];
    const rows = csv(text(get(ST, url))); const h = rows[0].map(s => s.trim()); const ix = Object.fromEntries(h.map((k, i) => [k, i]));
    const g = new Map();
    for (const r of rows.slice(1)) {
      if (r.length < 10) continue;
      // a contest = election + office + district; offices with no district type (county/city offices) are one contest per
      // locality. Statewide offices are printed split by congressional district: those pieces are joined below.
      const k = [r[ix.ElectionUid], r[ix.OfficeUid], r[ix.DistrictUid], r[ix.DistrictType] ? '' : r[ix.LocalityUid]].join('|');
      let c = g.get(k);
      if (!c) g.set(k, c = { src: 'sbe', url, file: decodeURIComponent(url.split('/').pop()), el: r[ix.ElectionName].trim(), date: iso(r[ix.ElectionDate]), eo: r[ix.ElectionUid] + '|' + r[ix.OfficeUid], title: r[ix.OfficeTitle].trim(), dt: r[ix.DistrictType], dn: r[ix.DistrictName], locs: new Set(), cmap: new Map(), w: 0, seats: ix.NumberOfSeats != null ? num(r[ix.NumberOfSeats]) || 1 : null, loc: new Map() });
      c.locs.add(r[ix.LocalityName]);
      const v = num(r[ix.TOTAL_VOTES]), L = r[ix.LocalityName];
      const lw = c.loc.get(L) || { w: 0, t: 0 }; lw.t += v; if (r[ix.WriteInVote] === '1') lw.w += v; c.loc.set(L, lw);
      if (r[ix.WriteInVote] === '1') { c.w += v; continue; }
      const u = r[ix.CandidateUid];
      const e = c.cmap.get(u) || { name: [r[ix.FirstName], r[ix.MiddleName], r[ix.LastName], r[ix.Suffix]].filter(x => x && x.trim()).join(' '), first: tok(r[ix.FirstName])[0] || '', last: tok(r[ix.LastName]).filter(x => !SUFFIX.test(x)), party: r[ix.Party], v: 0 };
      e.v += v; c.cmap.set(u, e);
    }
    const groups = [...g.values()], owner = new Map();
    for (const c of groups) {
      if (!c.dt) continue;
      let tgt = null; for (const u of c.cmap.keys()) { const o = owner.get(c.eo + '|' + u); if (o) { tgt = o; break; } }
      if (!tgt) { for (const u of c.cmap.keys()) owner.set(c.eo + '|' + u, c); continue; }
      for (const [u, e] of c.cmap) { const t = tgt.cmap.get(u); if (t) t.v += e.v; else { tgt.cmap.set(u, e); owner.set(c.eo + '|' + u, tgt); } }
      tgt.w += c.w; for (const l of c.locs) tgt.locs.add(l); for (const [l, x] of c.loc) { const t = tgt.loc.get(l) || { w: 0, t: 0 }; t.w += x.w; t.t += x.t; tgt.loc.set(l, t); } c.dead = true;
    }
    for (const c of groups) if (!c.dead) { c.cand = [...c.cmap.values()]; c.primary = /Democratic/.test(c.el) ? 'Democratic' : /Republican/.test(c.el) ? 'Republican' : null; P.push(c); }
  }
}
// (b) the results site (June 2023 on): the Department's JSON export of every election
const ENR = 'https://enr.elections.virginia.gov';
// status: the Department's results page lists each election under "Unofficial Results" or "Official Results"
const RESPAGE = 'https://www.elections.virginia.gov/results/';
const resHtml = text(get(ST, RESPAGE, 'results-page.html'));
const unoffBlock = (resHtml.split(/<h[23][^>]*>\s*Unofficial Results\s*<\/h[23]>/)[1] || '').split(/<h[23][^>]*>\s*Official Results/)[0];
const UNOFFICIAL = new Set([...unoffBlock.matchAll(/enr\.elections\.virginia\.gov\/results\/public\/virginia\/(?:elections\/)?([^"/?#]+)/gi)].map(m => m[1].toLowerCase()));
const enrStatus = new Map(); // date|election name -> status
const jur = curlJson(`${ENR}/results/public/api/jurisdictions/Virginia`, 'enr/jurisdiction.json');
for (const e of jur.elections) {
  const id = e.publicElectionId, ef = `enr/export-${id}.json`;
  // the export's address (its folder's capitalization varies) comes from the election's /data record
  const exportPath = curlJson(`${ENR}/results/public/api/elections/Virginia/${encodeURIComponent(id)}/data`, `enr/data-${id}.json`).jurisdiction.mediaExportPath;
  const url = `${ENR}/cdn/results/${exportPath}`;
  const meta = curlJson(`${ENR}/results/public/api/elections/Virginia/${encodeURIComponent(id)}`, `enr/${id}.json`);
  const x = JSON.parse(text(get(ST, url, ef)));
  const date = x.electionDate, el = x.electionName.trim(), status = UNOFFICIAL.has(id.toLowerCase()) ? 'unofficial' : 'official';
  enrStatus.set(date + '|' + el, status);
  const items = new Map();
  // ranked-choice contests (Arlington County Board primaries) carry their options per round: round 1 = first choices
  for (const bi of [...x.results.ballotItems, ...x.localResults.flatMap(l => l.ballotItems)]) if (!bi.ballotOptions && bi.rankedChoiceResults) bi.ballotOptions = (bi.rankedChoiceResults.find(r => r.round === 1) || bi.rankedChoiceResults[0]).ballotOptions;
  const take = (bi, loc) => {
    let c = items.get(bi.id);
    if (!c) items.set(bi.id, c = { src: 'enr', url, id, el, date, status, title: bi.name.trim(), dt: '', dn: '', locs: new Set(), cand: [], w: 0, seats: bi.voteFor || 1, bq: bi.contestType === 'BallotMeasure' || (!!(bi.ballotOptions || []).length && bi.ballotOptions.every(o => /^(Yes|No|For|Against)$/i.test(o.name.trim()))), primary: /Primary/i.test(el) ? (/Democratic/.test(el) ? 'Democratic' : /Republican/.test(el) ? 'Republican' : null) : null, fromState: !loc, loc: new Map() });
    if (loc) c.locs.add(loc);
    if (loc && !c.fromState) for (const o of bi.ballotOptions) { if (/^Write[- ]?Ins?$/i.test(o.name)) c.w += num(o.voteCount); else { let e = c.cand.find(q => q.name === o.name); if (!e) c.cand.push(e = { name: o.name, party: o.politicalParty || '', v: 0 }); e.v += num(o.voteCount); } }
    if (loc) { const lw = c.loc.get(loc) || { w: 0, t: 0 }; for (const o of bi.ballotOptions) { lw.t += num(o.voteCount); if (/^Write[- ]?Ins?$/i.test(o.name)) lw.w += num(o.voteCount); } c.loc.set(loc, lw); }
  };
  // statewide / multi-locality contests carry their own totals; local-only contests are summed over their localities
  for (const bi of x.results.ballotItems) { take(bi, null); const c = items.get(bi.id); for (const o of bi.ballotOptions) { if (/^Write[- ]?Ins?$/i.test(o.name)) c.w += num(o.voteCount); else c.cand.push({ name: o.name, party: o.politicalParty || '', v: num(o.voteCount) }); } }
  for (const l of x.localResults) for (const bi of l.ballotItems) take(bi, l.name);
  for (const c of items.values()) {
    for (const e of c.cand) { const t = tok(e.name.replace(/"[^"]*"/g, ' ')).filter(z => !SUFFIX.test(z)); e.first = t[0] || ''; e.last = t.length ? [t[t.length - 1]] : []; }
    const m = c.title.match(/\(([^)]*)\)\s*$/); if (m) c.dn = m[1].trim();
    P.push(c);
  }
}

// ---------------------------------------------------------------- matching precinct-file contests to database contests
const WORDN = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8, NINE: 9, TEN: 10, ELEVEN: 11, TWELVE: 12, FIRST: 1, SECOND: 2, THIRD: 3, FOURTH: 4, FIFTH: 5, SIXTH: 6, SEVENTH: 7, EIGHTH: 8, NINTH: 9, TENTH: 10 };
const candOk = (e, t) => { if (e.last.length && e.last.every(x => t.includes(x))) return true; const L = e.last[e.last.length - 1] || ''; return L.length >= 4 && t.some(x => x.length >= 4 && x.slice(0, 5) === L.slice(0, 5)) && t.includes(e.first); };
const pairing = (cands, d) => { // candidate i -> index into d.real, or null when the lists cannot be paired one to one
  if (cands.length !== d.real.length || !cands.length) return null;
  const taken = new Array(d.real.length).fill(false), out = [];
  const rec = i => { if (i === cands.length) return true; for (let j = 0; j < d.tok.length; j++) if (!taken[j] && candOk(cands[i], d.tok[j])) { taken[j] = true; out[i] = j; if (rec(i + 1)) return true; taken[j] = false; } return false; };
  return rec(0) ? out.slice() : null;
};
const STATEWIDE = new Set(['PRES', 'USS', 'GOV', 'LG', 'AG']), DISTRICTED = new Set(['USH', 'SEN', 'HOD']);
const distKey = s => { let x = norm(s).replace(/\b(DISTRICT|WARD|BOROUGH|DIST)\b/g, ' ').replace(/\s+/g, ' ').trim(); const o = x.match(/^(\d+)(ST|ND|RD|TH)$/); if (o) x = o[1]; if (/^\d+$/.test(x)) return String(+x); return x.split(' ').map(w => WORDN[w] ? String(WORDN[w]) : w).join(' '); };
const placeOk = (p, d) => {
  const pl = d.place, plN = pl.split(' ').map(w => WORDN[w] ? String(WORDN[w]) : w).join(' ');
  // a locality matches by its full name ("ROANOKE COUNTY"), or by its bare name when the database prints no County/City
  // after it ("Franklin - District 2 Locality"); a town by its name; whole words only
  const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tests = [...p.locs].map(l => norm(l)).flatMap(l => { const bare = l.replace(/ (COUNTY|CITY)$/, ''); return [new RegExp(`\\b${esc(l)}\\b`), new RegExp(`\\b${esc(bare)}\\b(?! (COUNTY|CITY)\\b)`)]; });
  if (p.dt === 'Town' && p.dn) tests.push(new RegExp(`\\b${esc(norm(p.dn))}\\b`));
  const tm = p.title.match(/Town of ([^)(,-]+)/i); if (tm) tests.push(new RegExp(`\\b${esc(norm(tm[1]))}\\b`));
  const locHit = tests.some(r => r.test(pl));
  let distHit = true;
  if (p.dn && p.dt !== 'Town' && !/^(Town|City) of|County|City$/i.test(p.dn)) { const k = distKey(p.dn); distHit = !k || (/^\d+$/.test(k) ? new RegExp(`\\b${k}\\b`).test(plN) : plN.includes(k)); }
  return { locHit, distHit };
};
for (const p of P) p.fam = p.bq ? 'BQ' : fam(p.title.replace(/\s*\([^)]*\)\s*$/, ''));
const claimed = new Map(); // db id -> [p]
let nAmb = 0;
for (const p of P) {
  const day = (dbBy.get(p.date) || []).filter(d => (p.primary || null) === ((d.primaryParty && d.primaryParty.name) || null));
  let set = [];
  if (p.bq) {
    // ballot questions: the one on that date, else the one in the same place whose wording shares the most words
    const all = day.filter(d => d.isBQ);
    const here = all.filter(d => /^STATE OF VIRGINIA$/.test(d.place) ? /Constitutional Amendment/i.test(p.title) || p.locs.size > 100 : placeOk(p, d).locHit);
    const opts = here.length ? here : all;
    const words = tok(p.title).filter(w => w.length >= 4 && !/^(QUESTION|COUNTY|CITY|TOWN|PROPOSED)$/.test(w));
    const score = d => { const t = norm([d.ballotQuestion.questionNumber, d.ballotQuestion.questionNickname, d.ballotQuestion.questionText, d.div].join(' ')); return words.filter(w => t.includes(w)).length; };
    const yes = p.cand.find(e => /^YES|^FOR/i.test(e.name)), no = p.cand.find(e => /^NO|^AGAINST/i.test(e.name));
    if (opts.length === 1) set = opts; else if (opts.length > 1) { const best = Math.max(...opts.map(score)); const top = opts.filter(d => score(d) === best); if (top.length === 1 && best > 0) set = top; else nAmb++; }
    p.pair = set.map(d => p.cand.map(e => d.candidates.findIndex(x => (x.candidate.pseudocandidate === 'BQ_YES' && e === yes) || (x.candidate.pseudocandidate === 'BQ_NO' && e === no))));
  } else {
    const sameFam = day.filter(d => !d.isBQ && d.fam === p.fam);
    const named = sameFam.map(d => ({ d, pr: pairing(p.cand, d) })).filter(x => x.pr);
    const where = d => { const q = placeOk(p, d); return STATEWIDE.has(p.fam) || (DISTRICTED.has(p.fam) ? q.distHit : q.locHit && q.distHit); };
    let t1 = named.filter(x => where(x.d));
    if (t1.length > 1) { const nz = t1.filter(x => x.d.candidates.some(c => c.nVotes > 0)); if (nz.length) t1 = t1.length === nz.length ? t1 : nz.concat(t1.filter(x => !nz.includes(x) && p.locs.size > 1)); }
    if (t1.length) { set = t1.map(x => x.d); p.pair = t1.map(x => x.pr); }
    else if (named.length === 1) { set = [named[0].d]; p.pair = [named[0].pr]; }
    else if (named.length > 1) nAmb++;
    else {
      // no one-to-one name match (a name spelled differently, a candidate one file omits): same office and place
      // (write-in-only contests: no candidates on either side)
      const t3 = sameFam.filter(d => where(d) && (STATEWIDE.has(p.fam) || p.dn || p.dt === 'Town' || /Town of/i.test(p.title) || (!p.cand.length && !d.real.length)));
      if (t3.length === 1) { set = t3; p.pair = [p.cand.map(e => t3[0].tok.findIndex(t => candOk(e, t)))]; }
      else if (t3.length > 1) nAmb++;
      else if (p.cand.length) {
        // the database printing two of the file's contests as one record (a regular and a special election for the same
        // body, a county and city sharing an office): every one of the file's candidates is in one database contest
        // of the same kind of office in the same place
        const sub = day.filter(d => !d.isBQ && (d.fam === p.fam || /COMMITTEE/.test(norm(d.office.name))) && d.real.length > p.cand.length - 1 && p.cand.every(e => d.tok.some(t => candOk(e, t))));
        const t4 = sub.filter(d => placeOk(p, d).locHit).length ? sub.filter(d => placeOk(p, d).locHit) : sub;
        if (t4.length === 1) { set = t4; p.pair = [p.cand.map(e => t4[0].tok.findIndex(t => candOk(e, t)))]; }
        else if (t4.length > 1) nAmb++;
      }
    }
  }
  p.db = set;
  if (process.env.VA_TRACE && new RegExp(process.env.VA_TRACE).test(p.date + ' ' + p.title + ' ' + p.dn)) console.log('TRACE ' + JSON.stringify([p.date, p.title, p.dn, p.fam, [...p.locs], p.cand.length, day.filter(d => d.fam === p.fam && placeOk(p, d).locHit).map(d => d.id + ' ' + d.div + ' ' + JSON.stringify(placeOk(p, d)) + ' n' + d.real.length).slice(0, 8), set.map(d => d.id)]));
  for (const d of set) { if (!claimed.has(d.id)) claimed.set(d.id, []); claimed.get(d.id).push(p); }
}
const pOf = new Map(); for (const p of P) for (const d of p.db) if (!pOf.has(d.id)) pOf.set(d.id, p);

// ---------------------------------------------------------------- contests: database records
const legD = d => { const m = d.div.match(/District (\d+)/); return m ? String(+m[1]) : null; };
const PRIMARY_EL = new Map(); // date|party -> Set of precinct-file election names
for (const p of P) { const k = p.date + '|' + (p.primary || ''); if (!PRIMARY_EL.has(k)) PRIMARY_EL.set(k, new Set()); PRIMARY_EL.get(k).add(p.el); }
const elSpecial = el => /Special/i.test(el) && !/General|Primary/i.test(el);
const contestKeys = new Map();
const statusOf = (date, el) => enrStatus.get(date + '|' + el) || 'official';
for (const d of db) {
  const party = (d.primaryParty && d.primaryParty.name) || null;
  const p = pOf.get(d.id);
  const names = PRIMARY_EL.get(d.date + '|' + (party || ''));
  // el: the Department's own name for the election (the precinct file's ElectionName / the results site's election name);
  // where several files share the date and none holds this contest, the Elections Database's event name
  const el = p ? p.el : names && names.size === 1 ? [...names][0] : evName.get(String(d.event.id)) || d.date;
  // sp from the official record: the database's special flag or event type, the office modifier, the precinct file's
  // office title ("... - Special") or the election's name ("2019 January 8 Special", "2026 January 13 Special")
  const sp = !!(d.isSpecial || /Special/i.test(d.eventTypeDisplayName) || /Special|Unexpired/i.test(d.officeModifier || '') || (p && /Special/i.test(p.title)) || elSpecial(el));
  let o, office, dd = null, jr;
  if (d.isBQ) { o = 'b'; office = d.ballotQuestion.type.name; const q = d.ballotQuestion; dd = [q.questionNumber, q.questionNickname || q.questionText].filter(x => x && String(x).trim()).join(' ').trim() || null; jr = /^State of Virginia$/i.test(d.div) ? null : d.div; }
  else if (LEG[d.fam]) { [o, office] = LEG[d.fam]; dd = legD(d); }
  else if (FED[d.fam]) { o = 'f'; office = FED[d.fam]; dd = d.fam === 'USH' ? legD(d) : null; }
  else if (EXEC[d.fam] && /^State of Virginia$/i.test(d.div)) { o = 'x'; office = EXEC[d.fam]; }
  else { o = 'k'; office = d.office.name + (d.officeModifier && d.officeModifier.trim() ? ' - ' + d.officeModifier.trim() : ''); const i = d.div.indexOf(' - '); jr = i > 0 ? d.div.slice(0, i) : d.div || null; dd = i > 0 ? d.div.slice(i + 3) : null; }
  const status = statusOf(d.date, el);
  const src = { label: `Virginia Department of Elections, Elections Database, ${evName.get(String(d.event.id)) || d.date}, contest ${d.id}`, url: `${HIST}/contest/${d.id}` };
  srcAdd(d.y, 'Virginia Department of Elections, Elections Database (contest totals; bulk search download)', `${HIST}/`);
  const mag = d.nSeats || 1; // seats from the database's own "number of seats"
  const key = [d.y, el, o, office, dd, jr, sp, !!d.isRunoff, party].join('|');
  if (contestKeys.has(key)) contestKeys.get(key).push(d.id); else contestKeys.set(key, [d.id]);
  const base = { y: d.y, el, status, o, office, d: dd, jur: jr, sp, runoff: !!d.isRunoff, primary: party, mag, src };
  for (const x of d.real) b.add({ ...base, name: x.displayName, party: x.party ? x.party.name : '', votes: x.nVotes });
  if (d.isBQ) for (const x of d.candidates.filter(x => /^BQ_/.test(x.candidate.pseudocandidate || ''))) b.add({ ...base, name: x.displayName, votes: x.nVotes });
  b.add({ ...base, name: 'Write-ins', votes: d.wi, writein: true });
  d.label = `${d.y} ${el}: ${office}${dd ? ' ' + dd : ''}${jr ? ' (' + jr + ')' : ''}${party ? ' [' + party + ' primary]' : ''}`;
  // (a) the database's own stated total
  if (d.tv != null && !d.isBQ) checks.push({ what: `${d.label}: total votes cast (Elections Database contest ${d.id})`, ours: d.real.reduce((a, x) => a + x.nVotes, 0) + d.wi, official: d.tv });
  if (d.tv != null && d.isBQ) checks.push({ what: `${d.label}: total votes cast (Elections Database contest ${d.id})`, ours: d.candidates.filter(x => /^BQ_/.test(x.candidate.pseudocandidate || '')).reduce((a, x) => a + x.nVotes, 0), official: d.tv });
}
const dupKeys = [...contestKeys.values()].filter(v => v.length > 1);
if (dupKeys.length) notes.push({ y: null, text: `The Elections Database lists ${dupKeys.length} contests more than once for the same office and place on the same date (database contest ids ${dupKeys.map(v => v.join('/')).join(', ')}); a town split over two counties appears once per county portion, sometimes with all-zero figures in one portion. Each record's votes are added together under the one contest.` });

// ---------------------------------------------------------------- (b) cross-checks; contests only the precinct files carry
// The two documents do not always cut contests the same way (the database splits a contest crossing locality lines into
// one record per locality, or prints a regular and a special election as one record), so the comparison is made over
// each connected group of precinct-file contests and database records, candidate by candidate.
const par = new Map(), find = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
const unite = (a, c) => { for (const k of [a, c]) if (!par.has(k)) par.set(k, k); par.set(find(a), find(c)); };
P.forEach((p, i) => p.db.forEach(d => unite('p' + i, 'd' + d.id)));
const comps = new Map(); P.forEach((p, i) => { if (!p.db.length) return; const r = find('p' + i); if (!comps.has(r)) comps.set(r, { P: [], D: new Set() }); comps.get(r).P.push(p); p.db.forEach(d => comps.get(r).D.add(d)); });
for (const { P: ps, D } of comps.values()) {
  const p0 = ps[0], y = +p0.date.slice(0, 4), ds = [...D];
  const where = `${y} ${p0.el}: ${ps.map(p => p.title + (p.dn && !p.title.includes(p.dn) ? ' ' + p.dn : '')).filter((t, i, a) => a.indexOf(t) === i).join(' + ')} (${[...new Set(ps.flatMap(p => [...p.locs]))].slice(0, 4).join(', ')}${ps.some(p => p.locs.size > 4) ? ', ...' : ''})`;
  // a person = the file's candidate(s) joined to the database candidate(s) they were paired with
  const pp = new Map(), f2 = k => { while (pp.get(k) !== k) k = pp.get(k); return k; }, u2 = (a, c) => { for (const k of [a, c]) if (!pp.has(k)) pp.set(k, k); pp.set(f2(a), f2(c)); };
  const opts = d => (p0.bq ? d.candidates.filter(x => /^BQ_/.test(x.candidate.pseudocandidate || '')) : d.real);
  ds.forEach(d => opts(d).forEach((x, j) => u2(`d${d.id}:${j}`, `d${d.id}:${j}`)));
  ps.forEach((p, pi) => p.cand.forEach((e, i) => { const k = `p${pi}:${i}`; u2(k, k); p.db.forEach((d, n) => { let j = p.pair[n] && p.pair[n][i]; if (p.bq && j != null && j >= 0) j = opts(d).indexOf(d.candidates[j]); if (j != null && j >= 0) u2(k, `d${d.id}:${j}`); }); }));
  const grp = new Map();
  for (const k of pp.keys()) { const r = f2(k); if (!grp.has(r)) grp.set(r, { name: null, ours: null, off: null }); const g = grp.get(r); const m = k.match(/^([pd])(\d+):(\d+)$/);
    if (m[1] === 'p') { const e = ps[+m[2]].cand[+m[3]]; g.off = (g.off || 0) + e.v; g.name = g.name || e.name; }
    else { const d = ds.find(z => z.id === m[2]), x = opts(d)[+m[3]]; g.ours = (g.ours || 0) + x.nVotes; g.dbName = g.dbName || x.displayName; } }
  for (const g of grp.values()) checks.push({ what: `${where}: ${g.name || g.dbName}${g.off == null ? ' (Elections Database only)' : g.ours == null ? ' (precinct file only)' : ''}`, ours: g.ours, official: g.off });
  if (!p0.bq) checks.push({ what: `${where}: write-ins`, ours: ds.reduce((a, d) => a + d.wi, 0), official: ps.reduce((a, p) => a + p.w, 0) });
}
let nPOnly = 0;
for (const p of P) {
  const y = +p.date.slice(0, 4);
  const lab = p.src === 'sbe' ? `Virginia Department of Elections, ${p.el} results by precinct (${p.file})` : `Virginia Department of Elections, results site JSON export, ${p.el}`;
  srcAdd(y, lab, p.url);
  if (p.db.length) continue;
  // no Elections Database counterpart: the precinct file's contest ships as printed
  nPOnly++;
  let o, office, dd = null, jr = null;
  const f = p.fam, title = p.title.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const num2 = s => { const k = distKey(s); return /^\d+$/.test(k) ? k : null; };
  if (p.bq) { o = 'b'; office = /Constitutional Amendment/i.test(p.title) ? 'Constitutional Amendment' : 'Ballot Question'; dd = p.title; jr = p.fromState && p.locs.size > 100 ? null : [...p.locs].join(', '); }
  else if (LEG[f]) { [o, office] = LEG[f]; dd = num2(p.dn); }
  else if (FED[f]) { o = 'f'; office = FED[f]; dd = f === 'USH' ? num2(p.dn) : null; }
  else if (EXEC[f]) { o = 'x'; office = EXEC[f]; }
  else { o = 'k'; office = title; jr = [...p.locs].join(', '); dd = p.dt === 'Town' || p.dt === 'Election' || p.dt === 'Super' ? p.dn : p.src === 'enr' && p.dn ? p.dn : null; }
  const sp = /Special/i.test(p.title) || elSpecial(p.el);
  const src = { label: lab, url: p.url };
  const base = { y, el: p.el, status: p.status || 'official', o, office, d: dd, jur: jr, sp, primary: p.primary, mag: p.seats || 1, src }; // seats: the file's NumberOfSeats / voteFor (files before 2022 print none)
  for (const e of p.cand) b.add({ ...base, name: e.name, party: e.party, votes: e.v });
  b.add({ ...base, name: 'Write-ins', votes: p.w, writein: true });
}

// ---------------------------------------------------------------- notes
// where a General Assembly, federal or statewide contest's write-ins or totals differ between the two documents, quote both
// documents locality by locality (the database's per-contest download lists each locality's figures)
for (const p of P) {
  if (p.src !== 'sbe' || p.db.length !== 1) continue;
  const d = p.db[0]; if (!(LEG[d.fam] || FED[d.fam] || EXEC[d.fam])) continue;
  const tot = p.cand.reduce((a, e) => a + e.v, 0) + p.w;
  if (p.w === d.wi && tot === d.tv) continue;
  const f = get(ST, `${HIST}/api/download_contest/${d.id}_table.csv?split_party=false`, `historical/${d.id}.csv`);
  const hr = csv(text(f)).filter(r => r.length > 2), head = hr[0], wc = head.indexOf('Write-Ins'), tc = head.indexOf('Total Votes Cast');
  const fmt = n => num(n).toLocaleString('en-US'), tc2 = s => s.toLowerCase().replace(/\b\w/g, a => a.toUpperCase());
  const dbW = new Map(hr.filter(r => r[0] === 'Locality').map(r => [norm(r[1]), num(r[wc])]));
  const pW = new Map([...p.loc].map(([l, x]) => [norm(l), x.w]));
  // every locality when there are a few, otherwise the localities whose write-ins differ
  const locs = [...new Set([...pW.keys(), ...dbW.keys()])].sort().filter(l => pW.size <= 6 || pW.get(l) !== dbW.get(l));
  const dbTot = hr.find(r => r[0] !== 'Locality' && r[0] !== 'Precinct' && r[0]);
  notes.push({ y: +p.date.slice(0, 4), text: `${p.el}, ${d.label.replace(/^\d{4} [^:]*: /, '')}: the Department's precinct results file (${p.file}) gives ${fmt(p.w)} write-in votes (${locs.map(l => `${tc2(l)} ${fmt(pW.get(l) || 0)}`).join(', ')}) and ${fmt(tot)} total votes; the Elections Database (contest ${d.id}) gives ${fmt(d.wi)} write-ins (${locs.map(l => `${tc2(l)} ${fmt(dbW.get(l) || 0)}`).join(', ')}) and ${fmt(dbTot && tc >= 0 ? dbTot[tc] : d.tv)} total votes. The Elections Database figures are shown.` });
}
if (db.some(d => d.date === '2026-04-21')) notes.push({ y: 2026, text: 'The April 21, 2026 special election results are unofficial: the Department of Elections reports that the Supreme Court of Virginia voided the redistricting referendum on May 8, 2026 and that the State Board of Elections will take no further action, so the results remain unofficial.' });
if (P.some(p => p.src === 'enr' && p.date === '2023-08-29')) notes.push({ y: 2023, text: 'The August 29, 2023 House District 6 special election is not in the Elections Database; it is taken from the Department of Elections results site export.' });
if (P.some(p => p.src === 'enr' && p.date === '2026-11-03' && p.status === 'unofficial')) notes.push({ y: 2026, text: 'November 3, 2026 General and Special Elections: results from the Department of Elections results site, which lists them as unofficial.' });

if (process.env.VA_DEBUG) fs.writeFileSync(process.env.VA_DEBUG, JSON.stringify({ unP: P.filter(p => !p.db.length).map(p => ({ src: p.src, el: p.el, date: p.date, title: p.title, dt: p.dt, dn: p.dn, fam: p.fam, locs: [...p.locs], cand: p.cand.map(e => e.name + ':' + e.v), w: p.w })), unDB: db.filter(d => !pOf.has(d.id)).map(d => ({ id: d.id, date: d.date, off: d.office ? d.office.name : 'BQ', fam: d.fam, div: d.div, cand: d.candidates.map(x => x.displayName + ':' + x.nVotes) })) }, null, 1));
console.log(`precinct-file contests ${P.length}: matched ${P.filter(p => p.db.length).length}, ambiguous ${nAmb}, shipped from the precinct file ${nPOnly}; database contests ${db.length}, with a precinct-file match ${pOf.size}`);
write(ST, { authority: 'Virginia Department of Elections / State Board of Elections', sources, contests: b.contests(), checks, notes });
