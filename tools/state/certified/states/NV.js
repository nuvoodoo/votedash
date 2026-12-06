'use strict';
// Nevada: Secretary of State, Elections Division results pages (nvsos.gov/SOSelectionPages/results/{election}/...), saved
// from a browser into votedash-certified-raw/NV/sos/{election}__{page}.aspx. Every election the state lists 2016-2026 ships:
// statewide generals and primaries, the 2024 presidential preference primary, municipal generals/primaries and specials.
//  - Results Abstract (ElectionSummary.aspx): federal, statewide, legislative, judicial, Regents and Board of Education
//    contests with each choice's Total Votes and one column per county. County cells are summed; check: county sum = the
//    stated Total Votes.
//  - County and city pages ({County}.aspx, CityofX.aspx ...): every contest on that jurisdiction's ballot, races and
//    questions, with the state's Total Votes per choice. Contests already in the abstract are checked against the
//    abstract's column for that county; state-level contests not in the abstract (state questions) are summed over the
//    county pages; every other contest is local and ships once per page (jur = the county or city as printed).
//  - Precinct-Level Results CSVs (2016, 2018, 2020, 2022 generals; 2018, 2020, 2024 primaries; 2024 presidential preference
//    primary): summed over precincts and checked against the county pages. The state masks precinct cells with turnout 1-9 as
//    "*", so only contests with no masked cell are checked; a contest found only in a precinct file ships from it.
//  - Status is the label the state prints on each page ("Official ..." / "Unofficial ...").
// Seats (mag): the page's "Vote For N"; else 1.
const { local, text, csv, unzip, num, builder, write } = require('../lib');
const fs = require('fs'), path = require('path');
const ST = 'NV';
const b = builder(ST), checks = [], sources = {}, notes = [];
const strip = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();
const sq = s => String(s).replace(/\s+/g, ' ').trim();
const norm = s => sq(s).toLowerCase().replace(/\bdist\.\s*/g, 'district ').replace(/^u\.?s\.? representative/, 'representative').replace(/[.,"']/g, '').replace(/\s+/g, ' ');
const SUF = /^(JR|SR|II|III|IV)\.?$/i;
const flip = n => { n = sq(n).replace(/\s+Incumbent$/i, ''); if (/^none of these/i.test(n)) return 'None of these candidates'; const p = n.split(',').map(sq).filter(Boolean); if (p.length < 2) return n; const suf = p.slice(1).filter(x => SUF.test(x)), rest = p.slice(1).filter(x => !SUF.test(x)); return [rest.join(' '), p[0], ...suf].join(' ').trim(); };
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|State Treasurer|State Controller)$/i;
const HIDDEN = v => /\*|Hidden/i.test(v);
const isNum = v => /^[\d,]+$/.test(v);

// "Title (Democratic)" -> [title, 'Democratic']
const PARTY = { DEM: 'Democratic', DEMOCRATIC: 'Democratic', REP: 'Republican', REPUBLICAN: 'Republican', NP: 'Nonpartisan', NON: 'Nonpartisan', NONPARTISAN: 'Nonpartisan', LIB: 'Libertarian', LPN: 'Libertarian', LIBERTARIAN: 'Libertarian', IAP: 'Independent American', 'INDEPENDENT AMERICAN': 'Independent American', GRN: 'Green', GREEN: 'Green' };
// strips "(Democratic)" and/or " - DEM" (some pages print both: "County Commissioner District A - DEM (Democratic)")
const splitParty = t => { let s = sq(t).replace(/\s*\*{3}.*?\*{3}\s*/g, ' ').trim(), party = null, m; while ((m = s.match(/^(.*?)\s*\(([A-Za-z ]+)\)$/) || s.match(/^(.*?)\s+-\s+([A-Za-z]+)$/)) && PARTY[m[2].toUpperCase()]) { party = party || PARTY[m[2].toUpperCase()]; s = m[1]; } return [s, party]; };
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11 };
// canonical court seat, so "Supreme Court Justice, Seat D" = "JUSTICE OF SUPREME COURT SEAT D" and
// "District Court Judge, Eighth Judicial, Dept 5" = "District Court Judge, District 8, Department 5"
const courtId = t => {
  if (/Supreme Court/i.test(t)) { const s = t.match(/Seat\s+([A-Z])\b/i); return 'SC|' + (s ? s[1].toUpperCase() : sq(t).toUpperCase()); }
  if (/Appeals/i.test(t)) { const s = t.match(/(?:Dept\.?|Department|Seat)\s*([A-Z0-9]+)\b/i); return 'CA|' + (s ? s[1].toUpperCase() : sq(t).toUpperCase()); }
  const d = t.match(/(?:District|Dist\.)\s+(\d+)/i) || t.match(/\b(First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth|Eleventh)\s+Judicial/i);
  const p = t.match(/(?:Dept\.?|Department)\s*([A-Z0-9]+)\b/i);
  return 'DC|' + (d ? (ORD[d[1].toLowerCase()] || +d[1]) : '') + '|' + (p ? p[1].toUpperCase() : '') + '|' + (/Family/i.test(t) ? 'F' : '');
};
// identity of a state-level contest, so differently printed titles of the same contest match ("U.S. Representative in
// Congress, District 2 (Republican)" on the summary = "UNITED STATES REPRESENTATIVE IN CONGRESS, DISTRICT 2 (REP)" on a county page)
// id = { o, key, party }: state-level contests by office/district/seat; local ones by jurisdiction + title
const idOf = (t, jur) => {
  const [base, party] = splitParty(t); const k = stateLevel(base);
  if (!k) return { o: 'L', key: (jur || '') + '|' + norm(base), party: party || '' };
  const q = k.o === 'b' && base.match(/(?:QUESTION|Question)\s*(?:No\.?)?\s*(\d+)/);
  return { o: k.o, key: k.o === 'c' ? courtId(base) : k.o === 'b' ? 'Q' + (q ? q[1] : base.toUpperCase()) : k.office.toUpperCase() + '|' + (k.d == null ? '' : k.d), party: party || '' };
};
// a key with no district (e.g. "DISTRICT COURT JUDGE, DEPARTMENT 3" in a county's file) matches the one seat with that
// department; a title printed without its party matches the one contest of that office. Ambiguous = no match.
const keyMatch = (a, b) => { if (a === b) return true; if (!/^DC\|/.test(a) || !/^DC\|/.test(b)) return false; const x = a.split('|'), y = b.split('|'); return (x[1] === y[1] || !x[1] || !y[1]) && x[2] === y[2] && x[3] === y[3]; };
function Reg() {
  const m = new Map(); const s = (id, sc) => sc + '#' + id.o + '#' + id.key + '#' + id.party;
  return {
    set(id, v, sc = '') { m.set(s(id, sc), { id, sc, v }); },
    get(id, sc = '') { const e = m.get(s(id, sc)); if (e) return e.v; const c = [...m.values()].filter(x => x.sc === sc && x.id.o === id.o && keyMatch(x.id.key, id.key) && (x.id.party === id.party || !x.id.party || !id.party)); return c.length === 1 ? c[0].v : null; },
    any(id, sc = '') { return [...m.values()].some(x => x.sc === sc && x.id.o === id.o && keyMatch(x.id.key, id.key)); },
  };
}
function stateLevel(t) {
  t = sq(t); let m;
  if (/^President and Vice President|^United States President$/i.test(t)) return { o: 'f', office: 'PRESIDENT', d: null };
  if (/^United States Senator$/i.test(t)) return { o: 'f', office: 'U.S. SENATOR', d: null };
  if ((m = t.match(/^(?:U\.?S\.? |United States )?Representative in Congress,? (?:Dist\.|District) (\d+)$/i))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: m[1] };
  if ((m = t.match(/^State Senate,? (?:Dist\.|District) (\d+)$/i))) return { o: 'u', office: 'STATE SENATE', d: m[1] };
  if ((m = t.match(/^State Assembly,? (?:Dist\.|District) (\d+)$/i))) return { o: 'l', office: 'STATE ASSEMBLY', d: m[1] };
  if (EXEC.test(t)) return { o: 'x', office: t.toUpperCase(), d: null };
  if (/^(Supreme Court Justice|Justice of (the )?Supreme Court|Court of Appeals Judge|District Court Judge)/i.test(t)) return { o: 'c', office: t, d: null };
  if ((m = t.match(/^(University Board of Regents|Board of Regents|Regent,? (?:State University|University of Nevada)|State Board of Education|Member,? State Board of Education)[,\s-]+(?:Dist\.|District) (\d+)$/i))) return { o: 'k', office: /Regent/i.test(m[1]) ? 'University Board of Regents' : 'State Board of Education', d: m[2] };
  if (/^(STATE QUESTION|State(wide)? Ballot Question)/i.test(t)) { const q = t.match(/(?:QUESTION)\s*(?:No\.?)?\s*(\d+)/i); return { o: 'b', office: 'STATE QUESTION', d: q ? 'State Question No. ' + q[1] : t }; }
  return null;
}
const localOf = (t, jur) => /QUESTION|BOND|ADVISORY|RECALL|\bTAX\b|INITIATIVE|REFERENDUM|CHARTER AMENDMENT/i.test(t) && !/\bJUDGE\b|TRUSTEE,|COMMISSIONER,|MEMBER,/i.test(t) ? { o: 'b', office: 'QUESTION', d: sq(t), jur } : { o: 'k', office: sq(t), d: null, jur };
const seatsOf = t => { let m = t.match(/\b(\d+) Seats\b/i); if (m) return +m[1]; m = t.match(/Seats (\d+) and (\d+)/i); return m ? 2 : 1; };

// ---------- page parsers ----------
// abstract: [{ title, rows: [{ raw, total, counties: { county: cell } }] }]
function parseAbstract(h) {
  const out = [];
  if (/enr-legacy/.test(h)) {
    for (const s of h.matchAll(/<section class="enr-contest">([\s\S]*?)<\/section>/g)) {
      const title = strip((s[1].match(/<h4>([\s\S]*?)<\/h4>/) || [])[1] || '');
      const heads = [...s[1].matchAll(/<th scope="col">([\s\S]*?)<\/th>/g)].map(x => strip(x[1]));
      if (heads[1] !== 'Percent' || heads[2] !== 'Total Votes') throw new Error(`abstract ${title}: header ${heads.join('|')}`);
      const rows = [];
      for (const r of s[1].matchAll(/<tr><th scope="row">([\s\S]*?)<\/th>((?:<td>[\s\S]*?<\/td>)+)<\/tr>/g)) {
        const cells = [...r[2].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(x => strip(x[1]));
        if (cells.length !== heads.length - 1) throw new Error(`abstract ${title}: row width`);
        rows.push({ raw: strip(r[1]), total: cells[1], counties: Object.fromEntries(heads.slice(3).map((c, i) => [c, cells[i + 2]])) });
      }
      out.push({ title, rows, hiddenNote: /exclude hidden/i.test(s[1]) });
    }
    return out;
  }
  for (const m of h.matchAll(/<strong>([^<]*)<\/strong><br><br>\s*<table[^>]*>([\s\S]*?)<\/table>/g)) {
    const title = strip(m[1]);
    const heads = [...m[2].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(x => strip(x[1]));
    if (heads[2] !== 'Total Votes' || heads[1] !== 'Percent') throw new Error(`abstract ${title}: header ${heads.join('|')}`);
    const rows = [];
    for (const r of m[2].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => strip(x[1]));
      if (!cells.length) continue;
      if (cells.length !== heads.length) throw new Error(`abstract ${title}: row width ${cells.length}`);
      rows.push({ raw: cells[0], total: cells[2], counties: Object.fromEntries(heads.slice(3).map((c, i) => [c, cells[i + 3]])) });
    }
    out.push({ title, rows });
  }
  return out;
}
// county/city page: { type, status, agency, contests: [{ title, vf, issue, rows: [{ name, party, votes }] }] }
function parsePage(h) {
  const contests = [];
  if (/enr-legacy/.test(h)) {
    const head = h.match(/<div class="content enr-legacy"><h2>([\s\S]*?)<\/h2><h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p>/);
    for (const s of h.matchAll(/<section class="enr-contest">([\s\S]*?)<\/section>/g)) {
      const title = strip((s[1].match(/<h4>([\s\S]*?)<\/h4>/) || [])[1] || '');
      const vf = (s[1].match(/Vote for up to (\d+)/i) || [])[1];
      const heads = [...s[1].matchAll(/<thead>[\s\S]*?<\/thead>/g)].map(x => [...x[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(y => strip(y[1])))[0] || [];
      const P = heads.indexOf('Party'), V = heads.indexOf('Total Votes');
      if (V < 0) throw new Error(`page ${title}: header ${heads.join('|')}`);
      const rows = [...s[1].matchAll(/<tr><th scope="row">([\s\S]*?)<\/th>((?:<td>[\s\S]*?<\/td>)+)<\/tr>/g)].map(r => { const c = [strip(r[1]), ...[...r[2].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(x => strip(x[1]))]; return { name: c[0], party: P > 0 ? c[P] : '', votes: c[V] }; });
      contests.push({ title, vf: vf ? +vf : null, issue: P < 0, rows });
    }
    const status = /Unofficial/i.test(head[3]) ? 'Unofficial' : /Official/i.test(head[3]) ? 'Official' : null;
    return { type: strip(head[1]).replace(/^\d{4}\s+/, '').replace(/\s*Election$/i, ''), status, agency: strip(head[2]).replace(/\s+Results$/i, '').replace(/^Election Summary$/, ''), contests };
  }
  const type = strip((h.match(/<span id="lblElectionType">([\s\S]*?)<\/span>/) || [])[1] || '');
  const agency = strip((h.match(/<span id="lblAgencyName">([\s\S]*?)<\/span>/) || [])[1] || '');
  const body = h.slice(h.indexOf('level3Content'), h.indexOf('<footer'));
  // races and issues in page order
  const re = /<span id="_ctl\d+_lblRaceTitle">([\s\S]*?)<\/span>[\s\S]*?<span id="_ctl\d+_lblTermAndVote">([\s\S]*?)<\/span>[\s\S]*?<table[^>]*>([\s\S]*?)<\/table>|<table class=tableData style="WIDTH: 100%"[^>]*>\s*<thead>\s*<tr>\s*<th (?:width="75%"|style="width: 75%")><strong>([\s\S]*?)<\/strong>[\s\S]*?<\/thead>([\s\S]*?)<\/table>/g;
  for (const m of body.matchAll(re)) {
    if (m[1] !== undefined) {
      const vf = (strip(m[2]).match(/Vote For (\d+)/i) || [])[1];
      const rows = [...m[3].matchAll(/<tr[^>]*>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/g)].map(r => ({ name: strip(r[1]), party: strip(r[2]), votes: strip(r[4]) }));
      contests.push({ title: strip(m[1]), vf: vf ? +vf : null, issue: false, rows });
    } else {
      const rows = [...m[5].matchAll(/<tr[^>]*>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>/g)].map(r => ({ name: strip(r[1]), party: '', votes: strip(r[3]) }));
      contests.push({ title: strip(m[4]), vf: null, issue: true, rows });
    }
  }
  const status = /^Unofficial/i.test(type) ? 'Unofficial' : /^Official/i.test(type) ? 'Official' : null;
  return { type: type.replace(/^(Un)?official\s*/i, ''), status, agency, contests };
}

// ---------- elections ----------
const SOS = path.join(path.dirname(local(ST, 'sos/2024StateWideGeneral__ElectionSummary.aspx')));
const files = fs.readdirSync(SOS);
const SLUGS = [...new Set(files.map(f => f.split('__')[0]))].sort();
const BASE = 'https://www.nvsos.gov/SOSelectionPages/results/';
const masked = new Map(); // el -> Set(contest labels with hidden cells)
const hide = (el, label) => (masked.get(el) || masked.set(el, new Set()).get(el)).add(label);

// precinct files: slug -> [file, url]
const PCT = {
  '2016StateWideGeneral': ['vd_NV_2016_precinct.csv', 'https://www.nvsos.gov/home/showpublisheddocument/4615/636160169602900000'],
  '2018StateWideGeneral': ['vd_NV_2018_precinct_csv.zip', 'https://www.nvsos.gov/home/showpublisheddocument/6097/636806447693030000'],
  '2020StateWideGeneral': ['vd_NV_2020_precinct.csv', 'https://www.nvsos.gov/home/showpublisheddocument/9195/637441629458970000'],
  '2022StateWideGeneral': ['vd_NV_2022_precinct.csv', 'https://www.nvsos.gov/home/showpublisheddocument/11419/638120732004870000'],
  '2018StateWidePrimary': ['precinct/2018 Primary Statewide Election Results.csv'],
  '2020StateWidePrimary': ['precinct/2020 Primary Statewide Election Results by Precinct.csv'],
  '2024StateWidePrimary': ['precinct/2024StatewidePrimaryElectionResults (CSV).csv'],
  '2024PPP': ['precinct/2024PresidentialPreferencePrimaryElectionResults.csv'],
};
for (const [k, v] of Object.entries(PCT)) if (!v[1]) v[1] = text(local(ST, v[0] + '.url.txt')).trim();

const stats = {};
for (const slug of SLUGS) {
  const y = +slug.slice(0, 4);
  const absFile = files.find(f => f === slug + '__ElectionSummary.aspx');
  const pages = files.filter(f => f.startsWith(slug + '__') && !/__(ElectionSummary|VoterTurnout|electionindex)\.aspx$/i.test(f));
  const parsed = pages.map(f => ({ f, p: parsePage(text(path.join(SOS, f))) }));
  const types = new Set(parsed.map(x => x.p.type)); if (types.size !== 1) throw new Error(slug + ' election types ' + [...types]);
  const type = [...types][0].replace(/\s+Election$/i, '');
  const el = `${y} ${type} Election` + (/Special/i.test(type) && parsed.length === 1 ? `, ${parsed[0].p.agency}` : '');
  const isPrimary = /Primary/i.test(type);
  sources[y] = sources[y] || [];
  const st = stats[el] = { abstract: 0, pages: 0, local: 0, statewide: 0, fromPrecinct: 0 };

  // abstract
  const absMap = Reg();
  if (absFile) {
    const h = text(path.join(SOS, absFile));
    const unofficial = /Unofficial (Statewide|results)/i.test(h);
    if (!unofficial && !/Official Statewide [A-Za-z ]*Election Results/i.test(h)) throw new Error(slug + ' abstract label');
    const url = `${BASE}${slug}/ElectionSummary.aspx`;
    const src = { url, label: `Nevada Secretary of State, ${el} ${unofficial ? 'Unofficial' : 'Official'} Results (Election Summary)` };
    sources[y].push({ label: src.label, url });
    for (const c of parseAbstract(h)) {
      const [base, party] = splitParty(c.title);
      const k = stateLevel(base); if (!k) throw new Error(`${slug} abstract contest not classified: ${c.title}`);
      absMap.set(idOf(c.title), c); st.abstract++;
      if (!/^Q/.test(idOf(c.title).key) && k.o === 'b') throw new Error(`${slug} question without a number: ${c.title}`);
      for (const r of c.rows) {
        const cells = Object.values(r.counties).filter(v => v !== 'N/A' && v !== '');
        if (cells.some(v => !isNum(v) && !HIDDEN(v))) throw new Error(`${slug} ${c.title} ${r.raw}: bad cell ${cells}`);
        if (cells.some(HIDDEN)) hide(el, c.title);
        const sum = cells.filter(isNum).reduce((a, v) => a + num(v), 0);
        if (isNum(r.total)) checks.push({ what: `${el}, ${c.title}, ${r.raw}: county sum = stated Total Votes${unofficial ? ' (unofficial)' : ''}`, ours: sum, official: num(r.total) });
        b.add({ y, el, status: unofficial ? 'unofficial' : 'official', ...k, primary: isPrimary ? party || 'Nonpartisan' : null, mag: seatsOf(base), name: k.o === 'b' ? r.raw : flip(r.raw), votes: sum, src });
      }
    }
  }

  // county / city pages
  const pageTot = Reg(); // (county, contest id) -> Map(normName -> votes|null)
  for (const { f, p } of parsed) {
    st.pages++;
    const pg = f.split('__')[1];
    const url = `${BASE}${slug}/${pg}`;
    const src = { url, label: `Nevada Secretary of State, ${el} ${p.status || ''} Results, ${p.agency || pg.replace(/\.aspx$/i, '')}`.replace(/\s+/g, ' ') };
    sources[y].push({ label: src.label, url });
    const status = p.status === 'Unofficial' ? 'unofficial' : 'official';
    const county = p.agency.replace(/\s+County$/i, '');
    for (const c of p.contests) {
      const [base, party] = splitParty(c.title);
      const m = new Map(); pageTot.set(idOf(c.title, county), m, county);
      for (const r of c.rows) { if (!isNum(r.votes) && !HIDDEN(r.votes)) throw new Error(`${f} ${c.title} ${r.name}: votes ${r.votes}`); const nk = norm(flip(r.name)), v = isNum(r.votes) ? num(r.votes) : null; m.set(nk, m.has(nk) && m.get(nk) != null && v != null ? m.get(nk) + v : v); }
      const k0 = stateLevel(base);
      const ab = k0 && absMap.get(idOf(c.title));
      if (k0 && ab) { // check against the abstract's column for this county
        for (const r of c.rows) {
          const ar = ab.rows.find(x => norm(flip(x.raw)) === norm(flip(r.name)));
          const cell = ar && Object.entries(ar.counties).find(([cc]) => cc.replace(/\s+County$/i, '') === county);
          if (ar && cell && isNum(cell[1]) && isNum(r.votes)) checks.push({ what: `${el}, ${c.title}, ${r.name}: ${county} page Total Votes = Election Summary ${county} column`, ours: num(r.votes), official: num(cell[1]) });
          else if (!ar) checks.push({ what: `${el}, ${c.title}: ${r.name} on the ${county} page but not in the Election Summary`, ours: isNum(r.votes) ? num(r.votes) : 0, official: 0 });
        }
        continue;
      }
      if (!c.rows.length) { notes.push({ y, text: `${el}: the ${p.agency} page lists "${c.title}" with no candidates or votes.` }); continue; }
      const k = k0 || localOf(base, p.agency);
      if (k0) st.statewide++; else st.local++;
      if (c.rows.some(r => HIDDEN(r.votes))) hide(el, (k0 ? '' : p.agency + ': ') + c.title);
      for (const r of c.rows) b.add({ y, el, status, ...k, sp: /Unexpired/i.test(base) || undefined, primary: isPrimary && k.o !== 'b' ? party || 'Nonpartisan' : null, mag: c.vf || seatsOf(base), name: k.o === 'b' || c.issue ? r.name : flip(r.name), party: r.party, votes: isNum(r.votes) ? num(r.votes) : 0, src });
    }
  }

  // precinct file: check against the county pages; contests the pages lack ship from the file
  if (PCT[slug]) {
    const [file, url] = PCT[slug];
    const src = { url, label: `Nevada Secretary of State, ${el} Precinct-Level Results (CSV)` };
    const fp = /\.zip$/i.test(file) ? unzip(local(ST, file)).find(p => /\.csv$/i.test(p)) : local(ST, file);
    const all = csv(text(fp)); const hi = all.findIndex(r => r[0] === 'Jurisdiction');
    const H = all[hi].map(sq), J = H.indexOf('Jurisdiction'), C = Math.max(H.indexOf('Contest'), H.indexOf('Race')), S = Math.max(H.indexOf('Selection'), H.indexOf('Candidate')), V = H.indexOf('Votes');
    if ([J, C, S, V].some(i => i < 0)) throw new Error(slug + ' precinct header ' + H);
    const sums = new Map();
    for (const r of all.slice(hi + 1)) {
      if (r.length <= V || !r[C]) continue;
      if (r[V] !== '*' && !/^\d+$/.test(r[V])) throw new Error(`${slug} precinct bad votes ${r.join('|')}`);
      const id = idOf(r[C], sq(r[J])), key = sq(r[J]) + '#' + id.o + '#' + id.key + '#' + id.party;
      const e = sums.get(key) || sums.set(key, { county: sq(r[J]), title: sq(r[C]), sel: new Map(), star: false }).get(key);
      if (r[V] === '*') e.star = true;
      e.sel.set(sq(r[S]), (e.sel.get(sq(r[S])) || 0) + (r[V] === '*' ? 0 : +r[V]));
    }
    let used = false;
    for (const e of sums.values()) {
      const [base, party] = splitParty(e.title);
      const id = idOf(e.title, e.county);
      const pt = pageTot.get(id, e.county);
      const k0 = stateLevel(base);
      if (pt) {
        if (!e.star) for (const [s, v] of e.sel) { const pv = pt.get(norm(flip(s))); if (pv != null) checks.push({ what: `${el}, ${e.county}, ${e.title}, ${s}: precinct sum = ${e.county} page Total Votes`, ours: v, official: pv }); }
        continue;
      }
      if (pageTot.any(id, e.county)) continue; // on the county page under more than one party; covered there
      if (k0 && (absMap.get(id) || absMap.any(id))) continue; // in the abstract (the county had no page row for it)
      // not on any county page: ship from the precinct file
      used = true; st.fromPrecinct++;
      const k = k0 || localOf(base, e.county);
      if (e.star) hide(el, (k0 ? '' : e.county + ': ') + e.title + ' (precinct file)');
      for (const [s, v] of e.sel) b.add({ y, el, status: 'official', ...k, sp: /Unexpired/i.test(base) || undefined, primary: isPrimary && k.o !== 'b' ? party || 'Nonpartisan' : null, mag: seatsOf(base), name: k.o === 'b' ? s : flip(s), votes: v, src });
    }
    sources[y].push({ label: src.label, url });
    if (used) notes.push({ y, text: `${el}: contests that appear in the state's Precinct-Level Results file but on no county page ship from that file, summed over precincts.` });
  }
}
for (const [el, set] of masked) notes.push({ y: +el.slice(0, 4), text: `${el}: the state hides some vote counts to protect ballot secrecy ("Insufficient Turnout, Data Hidden" or "*" for turnout under 10). Hidden counts are not included, so these totals are below the true totals: ${[...set].sort().join('; ')}.` });
console.log(JSON.stringify(stats, null, 1));
write(ST, { authority: 'Nevada Secretary of State', sources, contests: b.contests(), checks, notes });
