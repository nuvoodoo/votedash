'use strict';
// Rhode Island: Board of Elections / Secretary of State election results, every election 2016-2026.
//
// 1. ri.gov results sites (https://www.ri.gov/election/results/{y}/{election}/): every general, statewide primary,
//    presidential preference primary and statewide special election 2016-2024. Each publishes a precinct-level
//    "long format" data file (data/{stem}l.zip, fixed width, one row per candidate per precinct; layout in
//    /election/results/20160902_data_description.pdf and 20220819_data_description.pdf) holding EVERY contest on the
//    ballot, plus JSON totals: statewide.json, ga_senator.json, ga_representative.json and one file per city/town.
//    Contests are summed from the precinct file and every candidate total is checked against the JSON totals for the
//    same contest number (statewide/General Assembly files where they list it, otherwise the sum of the city/town files).
// 2. The Board of Elections' results site electionresults.ri.gov (Enhanced Voting) for 2025-2026: the 2026 statewide
//    primary and general and the local special elections the Board lists at https://elections.ri.gov/elections/local.
//    Each contest's city/town breakdown is summed and checked against the contest totals the same site states.
// 3. Local special elections the Board publishes only as PDF summary reports (elections.ri.gov/elections/local).
const fs = require('fs');
const path = require('path');
const { get, unzip, num, builder, write, pdf } = require('../lib');
const ST = 'RI';
const b = builder(ST), checks = [], sources = {}, notes = [];
const addSrc = (y, s) => { const a = (sources[y] = sources[y] || []); if (!a.some(x => x.url === s.url)) a.push(s); };

const dec = s => String(s).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const clean = s => dec(s).replace(/\s+/g, ' ').trim();
const isWI = n => /^write-?ins?( totals)?$/i.test(n.trim());
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|General Treasurer)$/i;
const PARTY = { DEM: 'DEMOCRATIC', DEMOCRAT: 'DEMOCRATIC', DEMOCRATIC: 'DEMOCRATIC', REP: 'REPUBLICAN', REPUBLICAN: 'REPUBLICAN' };
const cap = s => s[0].toUpperCase() + s.slice(1).toLowerCase();

// a local office title without its municipality (as printed, or cut off at the file's 56-character title width) and
// without its ward/district, which becomes d
function localTitle(t, town, dn, trunc) {
  let d = null, s = t, m = s.match(/\b(Ward|District)\s+(\d+)\b/i);
  if (m) { d = `${cap(m[1])} ${m[2]}`; s = s.replace(m[0], ' '); } else if ((m = String(dn || '').match(/\b(Ward|District)\s+(\d+)$/i))) d = `${cap(m[1])} ${m[2]}`;
  s = s.replace(/\s+/g, ' ').trim();
  if (town) {
    const lo = () => s.toLowerCase();
    let done = false;
    for (const c of [`town of ${town}`, `city of ${town}`, town].map(x => x.toLowerCase())) {
      if (lo().endsWith(' ' + c)) { s = s.slice(0, s.length - c.length).trim(); done = true; break; }
    }
    if (!done && trunc) for (const c of [`town of ${town}`, `city of ${town}`, town].map(x => x.toLowerCase())) {
      for (let k = c.length - 1; k >= 1 && !done; k--) if (lo().endsWith(' ' + c.slice(0, k))) { s = s.slice(0, s.length - k).trim(); done = true; }
      if (done) break;
    }
  }
  return { office: s.replace(/[\s,:-]+$/, ''), d };
}

// contest type from its title (party prefix already removed). towns: the cities/towns the contest's votes come from.
function classify(t, { towns, dn, q, trunc }) {
  let m;
  const one = towns.length === 1 ? towns[0] : null;
  if (q) return { o: 'b', office: one ? 'LOCAL QUESTION' : 'STATE QUESTION', d: t, jur: one };
  if (/^Presidential Electors( For)?:?$/i.test(t)) return { o: 'f', office: 'PRESIDENTIAL ELECTORS', d: null };
  if (/^Senator in Congress$/i.test(t)) return { o: 'f', office: 'SENATOR IN CONGRESS', d: null };
  if ((m = t.match(/^Representative in Congress District (\d+)$/i))) return { o: 'f', office: 'REPRESENTATIVE IN CONGRESS', d: m[1] };
  if (/^(DEMOCRATIC |REPUBLICAN )?PRESIDENTIAL CANDIDATE$/i.test(t)) return { o: 'f', office: 'PRESIDENTIAL CANDIDATE', d: null };
  if (EXEC.test(t)) return { o: 'x', office: t, d: null };
  if ((m = t.match(/^(Senator|Representative) in General Assembly(?: District (\d+))?$/i))) return { o: /^s/i.test(m[1]) ? 'u' : 'l', office: `${m[1]} in General Assembly`, d: m[2] || null };
  if ((m = t.match(/^(.*DELEGATES.*?)(?::?\s*(?:DISTRICT|DIST\.)\s*(\d+))?:?$/i))) return { o: 'k', office: m[1], d: m[2] || null, jur: null };
  if ((m = t.match(/^(State Committee(?:man|woman)|Senatorial District Committee|Senate District Committee|Representative District Committee) District (\d+)$/i))) return { o: 'k', office: m[1], d: m[2], jur: one };
  const lt = localTitle(t, one, dn, trunc);
  return { o: /Judge of Probate|Probate Judge/i.test(t) ? 'c' : 'k', office: lt.office, d: lt.d, jur: one };
}

// ---------------------------------------------------------------- 1. ri.gov long-format files 2016-2024
const RIGOV = [
  ['2016', 'presidential_preference_primary', 'ppp2016l'], ['2016', 'statewide_primary', 'ripri2016l'], ['2016', 'general_election', 'rigen2016l'],
  ['2018', 'statewide_primary', 'ripri2018l'], ['2018', 'general_election', 'rigen2018l'],
  ['2020', 'presidential_preference_primary', 'ppp2020l'], ['2020', 'statewide_primary', 'ripri2020l'], ['2020', 'general_election', 'rigen2020l'],
  ['2021', 'special_election', 'rispecial2021l'],
  ['2022', 'statewide_primary', 'ripri2022l'], ['2022', 'general_election', 'rigen2022l'],
  ['2023', 'special_election', 'rispecial2023l'], ['2023', 'general_election', 'rigen2023l'],
  ['2024', 'presidential_preference_primary', 'ppp2024l'], ['2024', 'statewide_primary', 'ripri2024l'], ['2024', 'general_election', 'rigen2024l'],
];
const NOTOWN = new Set();
for (const [Y, slug, stem] of RIGOV) {
  const y = +Y, base = `https://www.ri.gov/election/results/${Y}/${slug}/`;
  const ename = slug.split('_').map(cap).join(' ');
  const el = `${Y} ${ename}`;
  const kind = /primary/.test(slug) ? 'primary' : /special/.test(slug) ? 'special' : 'general';
  const zurl = `${base}data/${stem}.zip`;
  const label = `Rhode Island Board of Elections, ${el}, official results by precinct (${stem})`;
  addSrc(y, { label, url: zurl });
  const src = { url: zurl, label };

  // the zip's top-level {stem}.asc/.txt is the final results file; copies in subfolders (â€¦_setup, â€¦_results) are
  // earlier test/layout copies dated before the final results
  const dir = path.join(path.dirname(get(ST, zurl)), stem);
  const files = unzip(get(ST, zurl)).filter(f => path.dirname(f) === dir && new RegExp(`^${stem}\\.(asc|txt)$`, 'i').test(path.basename(f)));
  if (files.length !== 1) throw new Error(`${el}: expected one top-level results file, found ${files.length}`);
  const L = fs.readFileSync(files[0], 'latin1').split(/\r?\n/).filter(l => l.trim());

  // JSON totals listed on the election's data page
  const dataPage = fs.readFileSync(get(ST, base + 'data/', `${Y}_${slug}/data_page.html`), 'utf8');
  const jsons = [...new Set([...dataPage.matchAll(/href="([^"]+\.json)"/g)].map(m => m[1]))];
  if (!jsons.length) throw new Error(`${el}: no JSON totals on the data page`);
  const towns = jsons.filter(u => !/\/(statewide|ga_senator|ga_representative)\.json$/.test(u));
  for (const u of jsons) addSrc(y, { label: `Rhode Island ${el} results, ${path.basename(u, '.json').replace(/_/g, ' ')} totals`, url: u });
  const J = u => JSON.parse(fs.readFileSync(get(ST, u, `${Y}_${slug}/${path.basename(u)}`), 'utf8'));
  const jname = (n, p) => { n = clean(n); const pc = String(p || '').replace(/[^A-Za-z]/g, ''); return pc && new RegExp(`^${pc}\\s+`, 'i').test(n) && !isWI(n) ? n.replace(new RegExp(`^${pc}\\s+`, 'i'), '') : n; };
  const stated = new Map(), townSum = new Map();
  for (const u of jsons) {
    const top = !towns.includes(u);
    for (const k of J(u).contests) {
      const no = +k.contest_number; if (!(no > 0)) throw new Error(`${el}: no contest number in ${u}`);
      const tgt = top ? stated : townSum;
      let m = tgt.get(no); if (!m) tgt.set(no, m = new Map());
      for (const p of k.candidates) { const n = jname(p.name, p.party_code); m.set(n, (top ? 0 : m.get(n) || 0) + num(p.votes)); }
    }
  }

  // town names as the state prints them (the precinct names start with the town)
  const townNames = towns.map(u => path.basename(u, '.json').split('_').map(cap).join(' ')).sort((a, c) => c.length - a.length);
  const townOf = p => { const t = townNames.find(n => p.toLowerCase().startsWith(n.toLowerCase())); return t || null; };

  // contests by contest number
  const C = new Map();
  for (const l of L) {
    // party code column: 101 with 14 vote groups, 47 with the 5 groups of the 2016 PPP file (a line may end without
    // its blank referendum flag)
    const o = l.length === 262 || l.length === 263 ? 101 : l.length === 208 || l.length === 209 ? 47 : null;
    if (o === null) throw new Error(`${el}: unexpected line length ${l.length}`);
    const no = +l.slice(0, 4), party = l.slice(o, o + 3).trim(), titleRaw = l.slice(o + 10, o + 66);
    let c = C.get(no);
    if (!c) C.set(no, c = { no, title: clean(titleRaw), trunc: titleRaw.trim().length >= 55, dn: clean(l.slice(o + 134, o + 159)), va: num(l.slice(o + 159, o + 161)) || 1, rf: l.slice(o + 161, o + 162) === 'Y', cand: new Map(), towns: new Set(), pre: new Set() });
    const nameRaw = clean(l.slice(o + 66, o + 104));
    const name = jname(nameRaw, party);
    const pre = clean(l.slice(o + 104, o + 134)), town = townOf(pre);
    // precincts not named after a city/town (Federal Precinct, statewide/district-wide counting units) add no town
    if (town) c.towns.add(town); else NOTOWN.add(`${el}: ${pre.replace(/\s*\d+$/, '')}`);
    c.pre.add(l.slice(7, 11));
    const cn = l.slice(4, 7);
    let e = c.cand.get(cn); if (!e) c.cand.set(cn, e = { name, party, v: 0, vt: 0 });
    e.v += num(l.slice(11, 17)); if (town) e.vt += num(l.slice(11, 17));
  }

  // primary party per contest: the party in the title, else the party code on its candidates, else (2016 PPP
  // Democratic delegate contests, printed with no party code) the party of the contest block it is numbered in
  let lastParty = null;
  const keys = new Map();
  const contests = [...C.values()].sort((a, c) => a.no - c.no);
  for (const c of contests) {
    let t = c.title, primary = null;
    const pm = t.match(/^(DEM|REP|DEMOCRATIC|REPUBLICAN)\s+/i);
    if (pm) { primary = PARTY[pm[1].toUpperCase()]; t = t.slice(pm[0].length); }
    const names = [...c.cand.values()].map(e => e.name);
    const q = c.rf || (names.length && names.every(n => /^(approve|reject|yes|no|support|oppose)$/i.test(n)));
    if (kind === 'primary' || (kind === 'special' && pm)) {
      if (/^(Non-Partisan|"Without Party Marks)/i.test(t)) primary = 'nonpartisan';
      if (!primary) { const ps = [...new Set([...c.cand.values()].filter(e => !isWI(e.name)).map(e => e.party.toUpperCase()))].filter(p => p && p !== 'NON'); if (ps.length === 1 && PARTY[ps[0]]) primary = PARTY[ps[0]]; }
      if (!primary && !q) {
        const ps = [...new Set([...c.cand.values()].map(e => e.party.toUpperCase()))];
        if (ps.every(p => p === 'NON')) primary = 'nonpartisan'; else primary = lastParty;
      }
      if (!primary && !q) throw new Error(`${el}: no party for primary contest ${c.no} ${c.title}`);
      if (primary && primary !== 'nonpartisan') lastParty = primary;
    }
    const cl = classify(t, { towns: [...c.towns], dn: c.dn, q, trunc: c.trunc });
    // 2023 Special Election: the Republican Senate primary is printed "REP Senator in General Assembly" with no district;
    // its precincts are those of the Democratic primary for Senate District 1 in the same file
    if ((cl.o === 'u' || cl.o === 'l') && !cl.d && /^District (\d+)$/.test(c.dn)) cl.d = c.dn.match(/\d+/)[0];
    if (cl.o === 'u' && !cl.d) {
      const twin = contests.find(x => x !== c && /Senator in General Assembly/i.test(x.title) && /District (\d+)$/.test(x.dn) && [...c.pre].every(p => x.pre.has(p)));
      if (!twin) throw new Error(`${el}: Senate contest ${c.no} without a district`);
      cl.d = twin.dn.match(/District (\d+)$/)[1];
      notes.push({ y, text: `${el}: the state's precinct file prints contest ${c.no} as "${c.title}" with no district; its precincts are those of Senate District ${cl.d} (contest ${twin.no}, "${twin.title}"), so it is listed as District ${cl.d}.` });
    }
    // sp: the election is a special election (the Board's own name for it); the 2023 November congressional and Senate
    // District 1 contests are the Board's "Special Election 2023, November 7, 2023" (its summary report, linked from
    // elections.ri.gov/elections/previous-election-results)
    const sp = cl.o !== 'b' && (kind === 'special' || (y === 2023 && slug === 'general_election' && (cl.o === 'f' || cl.o === 'u')));
    const k = [cl.o, cl.office.toUpperCase(), cl.d, cl.jur, primary].join('|');
    const prev = keys.get(k);
    if (prev) {
      cl.office = `${cl.office} (vote for ${c.va})`;
      const prevNote = `${el}: the state's file has two contests that read "${prev.title}" (contest ${prev.no}, vote for ${prev.va}) and "${c.title}" (contest ${c.no}, vote for ${c.va})${cl.jur ? ' in ' + cl.jur : ''}; both are listed, the second marked with its "vote for" number.`;
      if (prev.va === c.va) cl.office = `${cl.office.replace(/ \(vote for \d+\)$/, '')} (contest ${c.no})`;
      notes.push({ y, text: prev.va === c.va ? prevNote.replace('marked with its "vote for" number', 'marked with its contest number') : prevNote });
    }
    keys.set(k, c);
    // duplicate candidate names within a contest
    const seen = new Map();
    for (const [cn, e] of c.cand) { if (seen.has(e.name) && !isWI(e.name)) notes.push({ y, text: `${el}: ${c.title}: "${e.name}" is listed twice (candidate numbers ${seen.get(e.name)} and ${cn}); the votes are combined.` }); seen.set(e.name, cn); }

    const off = stated.get(c.no) || townSum.get(c.no);
    // a contest the statewide/General Assembly JSON lists is checked in full; otherwise the precinct rows of each
    // city/town are checked against the city/town JSON totals (rows of the Federal Precinct and other counting units
    // not named after a city/town appear in no city/town file)
    const full = stated.has(c.no), ours = new Map();
    for (const e of c.cand.values()) {
      const wi = isWI(e.name);
      b.add({ y, el, o: cl.o, office: cl.office, d: cl.d, jur: cl.jur, sp, primary, mag: c.va, name: e.name, party: wi || cl.o === 'b' ? '' : (!e.party || /^NON$/i.test(e.party)) ? (primary && primary !== 'nonpartisan' ? primary : e.party ? 'NONPARTISAN' : '') : e.party, votes: e.v, writein: wi, src });
      ours.set(e.name, (ours.get(e.name) || 0) + (full ? e.v : e.vt));
    }
    if (!off) { checks.push({ what: `${el} ${c.title} (contest ${c.no}) is not in the state's JSON totals`, ours: null, official: 'listed' }); continue; }
    const tag = full ? '' : ' (city/town precincts vs city/town totals)';
    // a name printed differently in the two files (the 2016 PPP delegate lists: "Gerald P. ZARRELLA, SR." in the
    // precinct file, "Gerald Paul ZARRELLA, SR." in the JSON) is paired by its capitalized surname, then checked
    const sur = n => { const w = n.replace(/\([^)]*\)/g, '').match(/\b[A-Z][A-Z'-]{2,}\b/g); return w ? w.filter(x => !/^(JR|SR|II|III|IV)$/.test(x)).pop() : null; };
    const alias = new Map();
    for (const n of ours.keys()) if (!off.has(n) && sur(n)) {
      const m = [...off.keys()].filter(x => !ours.has(x) && sur(x) === sur(n));
      if (m.length === 1) { alias.set(n, m[0]); notes.push({ y, text: `${el}: ${c.title}: the precinct file prints "${n}", the state's JSON totals print "${m[0]}".` }); }
    }
    for (const [n, v] of ours) { const a = alias.get(n) || n; checks.push({ what: `${el} ${c.title} ${n}${a !== n ? ` (JSON totals: ${a})` : ''}${tag}`, ours: v, official: off.has(a) ? off.get(a) : null }); }
    const paired = new Set(alias.values());
    for (const n of off.keys()) if (!ours.has(n) && !paired.has(n)) checks.push({ what: `${el} ${c.title} ${n} (in the JSON totals, not in the precinct file)`, ours: null, official: off.get(n) });
  }
  // JSON contests missing from the precinct file
  for (const no of new Set([...stated.keys(), ...townSum.keys()])) if (!C.has(no)) checks.push({ what: `${el} contest ${no} is in the JSON totals but not in the precinct file`, ours: null, official: 'listed' });
}

// ---------------------------------------------------------------- 2. electionresults.ri.gov (Enhanced Voting) 2025-2026
const txt = a => (a && a[0] ? a[0].text : '').trim();
const LOCALITIES = new Set();
function apiElection(id, tag, { host = 'https://electionresults.ri.gov', primaryElection = false } = {}) {
  const API = `${host}/results/public/api/elections/rhodeisland/${id}`;
  const E = JSON.parse(fs.readFileSync(get(ST, API, `${tag}_election.json`), 'utf8'));
  const y = +E.electionDate.slice(0, 4);
  const ename = txt(E.name).replace(/\s*<br\s*\/?>\s*/gi, '; ').replace(/\s+/g, ' ');
  const el = /^\d{4}\b/.test(ename) ? ename : `${y} ${ename}`;
  const status = E.isOfficialResults === true ? 'official' : 'unofficial';
  const label = `Rhode Island Board of Elections, ${el}, ${status} results (electionresults.ri.gov)`;
  addSrc(y, { label, url: `https://electionresults.ri.gov/results/public/rhodeisland/elections/${id}` });
  const IT = JSON.parse(fs.readFileSync(get(ST, `${API}/ballot-items`, `${tag}_ballot-items.json`), 'utf8'));
  if (IT.data.length !== IT.totalRecordCount) throw new Error(`${el}: ${IT.data.length} of ${IT.totalRecordCount} ballot items`);
  const optName = o => txt(o.name).replace(/\s*\([A-Za-z]{1,4}\)$/, '').replace(/\s+/g, ' ').trim();
  const out = [];
  for (const it of IT.data) {
    const url = `${API}/ballot-items/${it.id}`;
    const d = JSON.parse(fs.readFileSync(get(ST, url, `${tag}_item_${it.id}.json`), 'utf8'));
    const src = { url, label };
    let title = clean(txt(it.name)), primary = null, jur = null, m;
    const pp = String(it.partyName || '').toUpperCase();
    if (PARTY[pp]) primary = PARTY[pp];
    else if (primaryElection || /\bPrimary\b/i.test(title)) primary = 'nonpartisan';
    title = title.replace(/^(DEM|REP)\s+/, '');
    // the local special elections break down by precinct (no locality); statewide ones by city/town
    const locs = d.breakdownResults.map(br => br.locality ? txt(br.locality.name) : null).filter(Boolean);
    if (process.env.RI_DEBUG) console.log(tag, '|', txt(it.name), '|', locs.length, d.breakdownResults.length, d.breakdownResults.slice(0, 2).map(br => txt((br.precinct || {}).name)).join(' ; '));
    locs.forEach(l => LOCALITIES.add(l));
    if ((m = title.match(/^([A-Z][A-Za-z. ]+?):\s*(.+)$/)) && locs.includes(m[1])) { jur = m[1]; title = m[2]; }
    title = title.replace(/^(Non-?Partisan|Democratic|Republican)\s*-\s*/i, '');
    if (!jur && !locs.length) {
      // a precinct-level local election: the municipality is the longest city/town printed in the contest title, else the
      // one in the election's own name; "Local Question - X" names its district (e.g. CHARIHO) directly
      const inT = s => [...LOCALITIES].filter(l => new RegExp(`(^|[^A-Za-z])${l}([^A-Za-z]|$)`, 'i').test(s)).sort((p, q) => q.length - p.length);
      const lq = title.match(/^Local Question\s*-\s*(.+)$/i);
      if (lq) { jur = inT(lq[1])[0] || lq[1].trim(); title = 'Local Question'; } else jur = inT(title)[0] || (inT(ename).length === 1 ? inT(ename)[0] : null);
    }
    const towns = jur ? [jur] : locs;
    const q = it.contestType === 'BallotMeasure';
    const cl = classify(title, { towns, dn: '', q, trunc: false });
    if (q && jur) { cl.jur = jur; cl.office = 'LOCAL QUESTION'; }
    const mag = Number((txt(d.voteFor).match(/\d+/) || [1])[0]);
    const sp = cl.o !== 'b' && /special/i.test(ename);
    for (const o of d.summaryResults.ballotOptions) {
      const wi = !!o.isWriteIn, name = wi ? 'Write-in' : optName(o);
      const sum = d.breakdownResults.reduce((a, br) => {
        const x = br.ballotOptions.filter(z => z.id === o.id); if (x.length !== 1) throw new Error(`${el} ${title}: ${name} missing in ${br.locality ? txt(br.locality.name) : txt(br.precinct.name)}`);
        return a + x[0].voteCount;
      }, 0);
      b.add({ y, el, status, o: cl.o, office: cl.office, d: cl.d, jur: cl.jur, sp, primary, mag, name, party: wi || cl.o === 'b' ? '' : (o.party && o.party.abbreviation) || '', votes: sum, writein: wi, src });
      checks.push({ what: `${y} ${el} ${txt(it.name)} ${name} (sum of ${d.breakdownResults.length} ${locs.length ? 'cities/towns' : 'precincts'})`, ours: sum, official: o.voteCount });
    }
    const tot = d.summaryResults.ballotOptions.reduce((a, o) => a + o.voteCount, 0);
    checks.push({ what: `${y} ${el} ${txt(it.name)} contest total`, ours: tot, official: d.voteTotal });
    out.push({ title: txt(it.name), ...cl });
  }
  return { y, el, status, items: out };
}

// 2026 statewide primary and general (the Board's official results; the old ri.gov data files are not published for 2026)
apiElection('RI2026StatewidePrimary', '2026p', { primaryElection: true });
apiElection('2026StatewideGeneralElection', '2026');

// local and legislative special elections the Board lists on its results site (jurisdiction listing
// https://electionresults.ri.gov/results/public/api/jurisdictions/rhodeisland), 2024-2026
for (const [id, tag] of [['woonspec24', '2024w'], ['kingstownspec24', '2024k'], ['cranstonspec24', '2024c'], ['glocesterspec24', '2024g'], ['spec25', '2025a'], ['specaug25', '2025b'], ['westwarwickspec25', '2025c'], ['decspec25', '2025d'], ['febspec26', '2026f']]) apiElection(id, tag);

if (process.env.RI_DEBUG) console.log([...NOTOWN].join('\n'));
write(ST, { authority: 'Rhode Island Board of Elections', sources, contests: b.contests(), checks, notes });
