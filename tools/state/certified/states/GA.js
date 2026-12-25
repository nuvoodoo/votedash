'use strict';
// Georgia: Secretary of State, Elections Division (results.sos.ga.gov). Every election the state lists from 2016 on
// (generals, general primaries and runoffs, presidential preference primaries, special elections and their runoffs,
// odd-year elections, recounts). The results site's API lists the elections (api/jurisdictions/Georgia) and, per
// election, its "Total Votes" workbook. Rows per county/precinct are summed to candidate totals and checked against the
// workbook's own "Total Votes" sheet. Where the site also publishes a county's own workbook for an election (Nov 2024 on),
// the contests only that county's workbook carries (county, municipal, school, local questions) ship as local contests.
const fs = require('fs');
const { get, text, xlsx, num, builder, write } = require('../lib');
const ST = 'GA';
const API = 'https://results.sos.ga.gov/results/public/api/';
const CDN = 'https://results.sos.ga.gov/cdn/results/';
const SITE = 'https://results.sos.ga.gov/results/public/Georgia/elections/';
const json = f => JSON.parse(text(f));
const tryGet = (url, name) => { try { return get(ST, url, name); } catch { return null; } };

// Recount elections the state lists separately; their figures supersede the named election's for the recounted contests.
// (Pairs from the state's own election names, e.g. "November 3rd, 2020 - General Election Recount".)
const RECOUNT_OF = {
  '2020NovGenRec': '2020NovGen',
  '2022MayCD10DemPriRec': '2022MayGenPri',
  'SpecialElection82625Recount': 'SpecialElection2625',
  'RECOUNTPSCDistrict3': 'GeneralPrimary51926',
};

const PARTY = { DEM: 'DEMOCRAT', DEMOCRAT: 'DEMOCRAT', DEMOCRATIC: 'DEMOCRAT', REP: 'REPUBLICAN', REPUBLICAN: 'REPUBLICAN', LIB: 'LIBERTARIAN', LIBERTARIAN: 'LIBERTARIAN', GRN: 'GREEN' };
const SPANISH = /\s*\/\s*(?=[^/]*\b(Para|Estatal|Senador|Tribunal|Fiscal|Especial|Distrito|Junta|Comisionad[oa]|Pregunta|Enmienda|Juez|Magistrad|Alcalde|Concejal|Representante|Escuela|Educaci|Gobernador|Secretari|Procurador|Superintendente|Referéndum|Miembro|Consejo|Ciudad|Condado)\b).*$/i;
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|Attorney General|Commissioner of (Agriculture|Insurance|Labor)|State School Superintendent)$/i;
const YESNO = /^(yes|no|for|against|s[ií])\b/i;

// office name -> { o, office, d, sp, primary } (jur is set by the caller for local contests)
function classify(raw, choices, el) {
  let s = String(raw).replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim(), primary = null, m;
  if ((m = s.match(/^(DEM|REP|LIB|GRN)\s*-\s*/i))) { primary = PARTY[m[1].toUpperCase()]; s = s.slice(m[0].length); }
  if ((m = s.match(/\s*-\s*(DEM|REP|LIB|Democrat(?:ic)?|Republican|Libertarian)\s*$/i))) { primary = PARTY[m[1].toUpperCase()]; s = s.slice(0, m.index); }
  s = s.replace(SPANISH, '').trim();
  if ((m = s.match(/\s*-\s*(DEM|REP|LIB|Democrat(?:ic)?|Republican|Libertarian)\s*$/i))) { primary = PARTY[m[1].toUpperCase()]; s = s.slice(0, m.index); }
  if ((m = s.match(/^(Dem|Democratic|Rep|Republican)\b(?= Party Question)/i))) primary = PARTY[m[1].toUpperCase()];
  if ((m = s.match(/\b(Democratic|Republican|Libertarian) (?:Preference )?Primary\b/i))) primary = PARTY[m[1].toUpperCase()];
  // a primary election's contest with no party marker whose candidates all run under one party is that party's primary
  if (!primary && /primary/i.test(el)) {
    const ps = [...new Set(choices.map(c => String(c.party || '').toUpperCase().trim()))];
    if (ps.length === 1 && PARTY[ps[0]]) primary = PARTY[ps[0]];
  }
  const sp = /\bspecial\b|\(SE\)/i.test(s) || (/special/i.test(el) && !/general|primary|municipal/i.test(el));
  const ballot = choices.length > 0 && choices.every(c => YESNO.test(String(c.name).trim()));
  if (ballot) {
    const office = /amendment/i.test(s) ? 'CONSTITUTIONAL AMENDMENT' : /statewide referendum/i.test(s) ? 'STATEWIDE REFERENDUM' : /party question/i.test(s) ? 'PARTY QUESTION' : 'QUESTION';
    return { o: 'b', office, d: s, sp: false, primary };
  }
  if (/^(For )?President of the (US|U\.S\.|United States)\b|Presidential Preference/i.test(s)) return { o: 'f', office: 'PRESIDENT', d: null, sp, primary };
  if (/^(US|U\.S\.|United States) Senat/i.test(s)) return { o: 'f', office: 'U.S. SENATE', d: null, sp, primary };
  if ((m = s.match(/^(?:US|U\.S\.) (?:House|Representative)\b\D*(\d+)/i) || s.match(/Congressional District (\d+)/i))) return { o: 'f', office: 'U.S. HOUSE', d: m[1], sp, primary };
  if ((m = s.match(/^(?:Special\s*-?\s*)?State Senat(?:e|or)\b\D*(\d+)/i))) return { o: 'u', office: 'STATE SENATE', d: m[1], sp, primary };
  if ((m = s.match(/^(?:Special\s*-?\s*)?State (?:House|Representative)s?\b\D*(\d+)/i))) return { o: 'l', office: 'STATE HOUSE OF REPRESENTATIVES', d: m[1], sp, primary };
  if ((m = s.match(/^(?:Public Service Commission|PSC)\b\D*(\d+)/i))) return { o: 'x', office: 'PUBLIC SERVICE COMMISSION DISTRICT ' + m[1], d: null, sp, primary };
  if (EXEC.test(s)) return { o: 'x', office: s.toUpperCase(), d: null, sp, primary };
  if (/^District Attorney\b/i.test(s)) return { o: 'k', office: 'DISTRICT ATTORNEY', d: s.replace(/^District Attorney\s*[-,]?\s*/i, ''), sp, primary };
  if (!/Clerk|Solicitor/i.test(s) && /Supreme Court|Court of Appeals|Appeals Court|Superior Court|State Court|Probate|Magistrate|Juvenile|Civil Court|Municipal Court|\bJudge\b|\bJustice\b/i.test(s)) return { o: 'c', office: s.toUpperCase(), d: null, sp, primary };
  m = s.match(/\b(District|Dist\.?|Post|Ward|Seat)\s*#?\s*([0-9]+[A-Z]?|[A-Z])\b/i);
  return { o: 'k', office: s.toUpperCase(), d: m ? `${m[1]} ${m[2]}` : null, sp, primary };
}
// identity of a contest regardless of wording: its kind, party and the words of its office and district, sorted
const STOP = new Set(['of', 'the', 'judicial', 'circuit', 'district', 'dist', 'for', 'and', 'judge', 'justice', 'georgia']);
const sig = k => [k.primary || '', ...(String(k.office) + ' ' + (k.d || '')).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w)).sort()].join(' ');
// "BEN WATSON (I) (REP)" -> "BEN WATSON"
const cname = s => String(s).replace(/""/g, '"').replace(/\((I|INC)\)/gi, ' ').replace(/\((REP|DEM|LIB|IND|GRN|NP|[A-Z]{1,4})\)\s*$/i, ' ').replace(/\s+-\s+(REP|DEM|LIB|IND|GRN|NP)\s*$/i, ' ').replace(/\s+/g, ' ').trim();

// one workbook -> contests: [{ cid, office, cand: [{ name, party, v, stated }], total, units: Set, unitsOk, unitN }]
function readWorkbook(wb) {
  const unitSheet = Object.keys(wb).find(n => /^(Precinct|County) Results$/.test(n));
  const cs = new Map();
  for (const r of wb['Total Votes'].slice(1)) {
    const [office, cid, ballot, choice, party, total] = r; if (!cid) continue;
    let c = cs.get(cid); if (!c) cs.set(cid, c = { cid, office: String(office), cand: new Map(), total: null, units: new Set(), unitTot: new Map(), unitSum: new Map() });
    if (ballot === 'Total Votes') c.total = num(total);
    else c.cand.set(String(choice).trim() || 'name:' + ballot, { name: String(ballot), party: String(party || ''), v: unitSheet ? 0 : num(total), stated: num(total) });
  }
  if (unitSheet) for (const r of wb[unitSheet].slice(1)) {
    const [unit, , cid, ballot, choice, , total] = r; if (!cid) continue;
    const c = cs.get(cid); if (!c) continue;
    if (ballot === 'Total Votes') { c.unitTot.set(unit, (c.unitTot.get(unit) || 0) + num(total)); continue; }
    const e = c.cand.get(String(choice).trim() || 'name:' + ballot); if (!e) continue; // non-candidate rows (none in Total Votes)
    e.v += num(total); c.units.add(String(unit)); c.unitSum.set(unit, (c.unitSum.get(unit) || 0) + num(total));
  }
  for (const c of cs.values()) { c.unitN = c.unitTot.size; c.unitsOk = [...c.unitTot].filter(([u, t]) => c.unitSum.get(u) === t || (!c.unitSum.has(u) && t === 0)).length; c.unitKind = unitSheet ? unitSheet.split(' ')[0].toLowerCase() : null; }
  return [...cs.values()];
}

const b = builder(ST), checks = [], sources = {}, notes = [], need = [];
const jur = json(get(ST, API + 'jurisdictions/Georgia', 'meta/jurisdiction.json'));
const elections = jur.elections.filter(e => e.electionDate >= '2016-01-01').sort((a, z) => a.electionDate < z.electionDate ? -1 : a.electionDate > z.electionDate ? 1 : 0);

// GA's 159 counties: names from the 2024 general's County Results sheet; each county's results-site id from its own
// election record (results.sos.ga.gov/results/public/api/elections/{county-short-name}/2024NovGen).
const META = id => json(get(ST, API + 'elections/Georgia/' + id, 'meta/' + id + '.json'));
const report = m => (m.publicReportCategories || []).flatMap(c => c.reports || []).find(r => /Total Votes/.test(r.reportName));
const county = new Map(); // jurisdictionId -> { short, name }
{
  const m = META('2024NovGen');
  const wb = xlsx(get(ST, CDN + m.jurisdictionId + '/' + encodeURIComponent(report(m).blobName), 'tv/2024NovGen.xlsx'));
  for (const n of new Set(wb['County Results'].slice(1).map(r => String(r[0]).trim()).filter(Boolean))) {
    const short = n.toLowerCase().replace(/ county$/, '').replace(/\s+/g, '-') + '-county-ga';
    const f = tryGet(API + 'elections/' + short + '/2024NovGen', `county/2024NovGen/${short}.json`);
    if (f) county.set(json(f).jurisdictionId.toLowerCase(), { short, name: n });
  }
}

// elections the state has certified since they were first downloaded: fetched again under new cache names
// (the older raw files are kept)
const REFRESH = { '12012026GeneralElectionRunoff': '_dec24' };
// contests per election, before recounts are applied: id -> [{ k, cand: [[name, party, v]], src }]
const byEl = new Map(), elInfo = new Map();
for (const E of elections) {
  const id = E.publicElectionId, cid = id + (REFRESH[id] || ''), y = +E.electionDate.slice(0, 4);
  const m = json(get(ST, API + 'elections/Georgia/' + id, 'meta/' + cid + '.json'));
  let name = (E.name.find(n => n.languageId === 'en') || E.name[0]).text.replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim();
  const dateText = (E.dateText.find(n => n.languageId === 'en') || E.dateText[0]).text.trim();
  if (!/\b\d{4}\b/.test(name)) name = `${dateText} - ${name}`;
  const status = m.isOfficialResults ? 'official' : 'unofficial';
  elInfo.set(id, { y, el: name, status });
  const r = report(m);
  if (!r) { need.push({ election: name, page: SITE + id, why: 'the results site lists this election but publishes no Total Votes workbook for it (results only in the JavaScript page)' }); continue; }
  const url = CDN + m.jurisdictionId + '/' + encodeURIComponent(r.blobName);
  const src = { url, label: `Georgia Secretary of State, ${name}, ${status} results (Total Votes workbook)` };
  (sources[y] ||= []).push({ label: src.label, url }, { label: `Georgia Secretary of State results site, ${name}`, url: SITE + id });
  const list = [];
  byEl.set(id, list);
  const wb = xlsx(get(ST, url, 'tv/' + cid + '.xlsx'));
  const stateOffices = new Set(), stateSigs = new Set(), stateCands = new Set();
  const candSig = c => [...c.cand.values()].map(e => cname(e.name).toUpperCase()).sort().join('|');
  const take = (c, k, jurName, srcOf, where) => {
    if (jurName && (k.o === 'k' || k.o === 'b' || k.o === 'c')) k.jur = jurName;
    if (!jurName && (k.o === 'k' || k.o === 'b') && !/^(CONSTITUTIONAL AMENDMENT|STATEWIDE REFERENDUM|PARTY QUESTION)$/.test(k.office) && k.office !== 'DISTRICT ATTORNEY' && c.units.size === 1 && c.unitKind === 'county') k.jur = [...c.units][0];
    const what = `${y} ${id}${where} ${c.office}`;
    for (const e of c.cand.values()) checks.push({ what: `${what} ${e.name}`, ours: e.v, official: e.stated });
    if (c.total != null) checks.push({ what: `${what} total`, ours: [...c.cand.values()].reduce((a, e) => a + e.v, 0), official: c.total });
    if (c.unitKind) checks.push({ what: `${what} ${c.unitKind} rows adding up to their stated totals`, ours: c.unitsOk, official: c.unitN });
    list.push({ k, office: c.office, cand: [...c.cand.values()].map(e => [cname(e.name), e.party, e.v]), src: srcOf });
  };
  for (const c of readWorkbook(wb)) {
    const k = classify(c.office, [...c.cand.values()], name);
    stateOffices.add(c.office.trim().toLowerCase()); stateSigs.add(sig(k)); if (k.o !== 'b' && c.cand.size) stateCands.add(candSig(c)); take(c, k, null, src, '');
  }

  // county workbooks: contests the state workbook does not carry
  const locF = tryGet(API + 'elections/Georgia/' + id + '/localities', `county/${cid}/_localities.json`);
  let nc = 0;
  if (locF) for (const L of json(locF)) {
    const C = county.get(String(L.jurisdictionId).toLowerCase()); if (!C) continue;
    const cf = tryGet(API + 'elections/' + C.short + '/' + id, `county/${cid}/${C.short}.json`); if (!cf) continue;
    const cm = json(cf), cr = report(cm); if (!cr) continue;
    const curl = CDN + cm.jurisdictionId + '/' + encodeURIComponent(cr.blobName);
    const xf = tryGet(curl, `county/${cid}/${C.short}.xlsx`); if (!xf) { need.push({ election: name, county: C.name, url: curl, why: 'download failed' }); continue; }
    const csrc = { url: curl, label: `Georgia Secretary of State results site, ${C.name}, ${name}, ${status} results (Total Votes workbook)` };
    let any = false;
    for (const c of readWorkbook(xlsx(xf))) {
      // a contest the state workbook already carries (same name, the same office/district/party under the county's wording,
      // or - for candidate contests - the same candidates)
      const k = classify(c.office, [...c.cand.values()], name);
      if (stateOffices.has(c.office.trim().toLowerCase()) || stateSigs.has(sig(k)) || (k.o !== 'b' && c.cand.size && stateCands.has(candSig(c)))) continue;
      take(c, k, C.name, csrc, ` ${C.name}`); any = true;
    }
    if (any) nc++;
  }
  if (nc) sources[y].push({ label: `Georgia Secretary of State results site, ${name}: county Total Votes workbooks (${nc} counties with local contests)`, url: SITE + id });
}

// recounts: the recount's figures replace the recounted contest's; both are quoted in a note
const keyOf = x => [x.k.o, x.k.office, x.k.d, x.k.jur || '', x.k.primary || '', !!x.k.sp].join('|');
for (const [rid, oid] of Object.entries(RECOUNT_OF)) {
  const rec = byEl.get(rid), orig = byEl.get(oid); if (!rec || !orig) continue;
  const ri = elInfo.get(rid), oi = elInfo.get(oid);
  for (const x of rec) {
    const i = orig.findIndex(o => keyOf(o) === keyOf(x));
    if (i < 0) { orig.push(x); continue; }
    const fmt = c => c.cand.map(([n, , v]) => `${n} ${v.toLocaleString('en-US')}`).join(', ');
    notes.push({ y: oi.y, text: `${x.k.office}${x.k.d ? ' ' + x.k.d : ''}${x.k.primary ? ' (' + x.k.primary + ' primary)' : ''}: the ${oi.el} results list ${fmt(orig[i])}; the ${ri.el} lists ${fmt(x)}. The recount figures are shown.` });
    orig[i] = x;
  }
  byEl.delete(rid);
}

for (const [id, list] of byEl) {
  const { y, el, status } = elInfo.get(id);
  const runoffEl = /runoff/i.test(el);
  for (const x of list) {
    const runoff = runoffEl || /runoff/i.test(x.office);
    if (!x.cand.length) b.add({ y, el, status, ...x.k, runoff, name: '(NO CANDIDATES LISTED)', votes: 0, src: x.src });
    for (const [name, party, v] of x.cand) b.add({ y, el, status, ...x.k, runoff, name, party, votes: v, src: x.src });
  }
}

const NEED = 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/certified/need/GA.json';
need.push({ what: 'County, municipal and school contests for elections before November 2024', why: 'results.sos.ga.gov publishes county Total Votes workbooks only from the November 5, 2024 general on; earlier county results were on the Clarity archive (https://results.enr.clarityelections.com/GA/), which answers 403 to scripts', steps: 'In a browser open https://results.enr.clarityelections.com/GA/, for each county and each 2016-2024 election download the "Detailed results" XLS/ZIP (detailxls.zip), save to votedash-certified-raw/GA/clarity/{electionId}/{County}.zip' });
fs.mkdirSync(require('path').dirname(NEED), { recursive: true });
fs.writeFileSync(NEED, JSON.stringify(need, null, 1));
write(ST, { authority: 'Georgia Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
