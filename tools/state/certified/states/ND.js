'use strict';
// North Dakota: Secretary of State (results certified by the State Canvassing Board). Every election the SoS results
// landing page (https://www.sos.nd.gov/elections/election-results) lists for 2016-2026: the June primary and the November
// general of each even year. It lists no special or odd-year statewide elections for these years; unexpired-term contests
// ("... Unexpired N-Year Term") are on those ballots and carry `sp`.
//
// 2016-2024: the official results site (results.sos.nd.gov, page header "Official | {year} {General|Primary} Election
// Results"), server-rendered pages, one box per contest with each choice's votes, the winner tooltip ("Elected" /
// "Nominated" / "Approved" contest-wide) and the contest's stated "Total Votes". Pages read per election:
//   Statewide (federal, statewide executive, Supreme Court, statewide measures), Legislative, Judicial (district court),
//   County Soil (soil conservation district supervisors), County (one page per county: county offices and measures),
//   City (one page per city / park / other district the site lists: offices and measures), Recounts.
//   The "All Contests in a County" pages are read only to confirm that no contest on the site is missed.
// Contests are de-duplicated by the site's own race id (and party, for primaries): a city page can show a neighbouring
// city's contest ("Fargo" also lists "West Fargo"), so a city contest's jurisdiction is the city name its title ends with.
// Check = sum of choices (write-ins included) vs the stated Total Votes.
// 2026: the new results site's API (resultsnd.sos.nd.gov, "isOfficial": true; elections 348 general and 346 primary, the
// only two in Election/GetElectionList), every contest type the election lists (SW, LEG, JUD, CW county, CON soil
// conservation, MUN city, SCH school); checks = sum of locations (counties / legislative districts) vs each choice's stated
// total, and sum of choices vs the contest's stated total votes. Named write-in candidates ("writeInChoices") are a
// breakdown of the contest's "write-in" choice (their sum never exceeds it; asserted): they ship as candidates and the
// unnamed remainder as write-ins.
// Primaries: partisan contests carry the party the site prints with the contest; other candidate contests on the primary
// ballot carry primary 'nonpartisan' when the site's winner tooltip says "Nominated", and none when it says "Elected"
// (decided at that election, e.g. city and park boards). The 2026 API has no such tooltip: its nonpartisan contests on the
// primary ballot carry 'nonpartisan' except MUN and SCH (city, park and school district) contests, which in every
// 2016-2024 primary on the same site were all marked "Elected" (asserted below from those files).
// Governor and Lt. Governor run as a joint ticket: the Governor contest keeps the first name, the Lt. Governor contest
// the running mate, both with the ticket's votes. Ballot measures: choices YES / NO, `d` = the title as printed.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, builder, write, num } = require('../lib');
const st = 'ND';
const SITE = 'https://results.sos.nd.gov/';
const API = 'https://api.resultsnd.sos.nd.gov/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
// eids from the SoS results landing page; 2024 General is the site's default election (no eid)
const OLD = [
  [2016, 'General', 'NT3DecKycoM.'], [2016, 'Primary', 'gR2niKy4-fY.'], [2018, 'General', 'bdXDzl1YpEQ.'], [2018, 'Primary', 'YWxkP9oDgHk.'],
  [2020, 'General', 'StuhWbgeuSk.'], [2020, 'Primary', 'ae0__NBsfOw.'], [2022, 'General', 'vxUYQ0lrpP4.'], [2022, 'Primary', 'Next2sICxjI.'],
  [2024, 'General', ''], [2024, 'Primary', 'OhimOTJtayc.']];
const sp = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const dec = s => String(s).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&#x27;|&rsquo;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const strip = s => sp(dec(String(s).replace(/<[^>]+>/g, ' ')));
const UNEXP = /\s*\bUnexpired \d+-Year Term\b\s*/i;

// fetch many files at once (curl --parallel) into RAW/ND; get() then reads them (and retries any that failed, throwing).
// Under load the site sometimes answers with its error page (form action "ErrorPages/Error.aspx"): such a file is
// discarded and fetched again.
const bad = f => { if (!fs.existsSync(f) || !fs.statSync(f).size) return true; if (fs.statSync(f).size > 20000) return false; if (/ErrorPages\/Error\.aspx/.test(fs.readFileSync(f, 'utf8'))) { fs.unlinkSync(f); return true; } return false; };
function prefetch(list) {
  for (let round = 0; round < 4; round++) {
    const todo = list.filter(([, name]) => bad(path.join(RAW, st, name)));
    if (!todo.length) return [];
    const cfg = path.join(RAW, st, '_curl.cfg');
    for (const [, name] of todo) fs.mkdirSync(path.dirname(path.join(RAW, st, name)), { recursive: true });
    fs.writeFileSync(cfg, todo.map(([url, name]) => `url = "${url}"\noutput = "${path.join(RAW, st, name).replace(/\\/g, '/')}"`).join('\n') + '\n');
    try { execFileSync('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '300', '--retry', '3', '-A', UA, '--parallel', '--parallel-max', round ? '2' : '6', '-K', cfg], { windowsHide: true, stdio: 'ignore' }); } catch (e) { /* per-file failures retried */ }
    fs.unlinkSync(cfg);
  }
  const left = list.filter(([, name]) => bad(path.join(RAW, st, name)));
  return left;
}

const EXEC = /^(Governor and Lt\. Governor|Governor and Lieutenant Governor|Secretary of State|Attorney General|State Auditor|State Treasurer|Insurance Commissioner|Agriculture Commissioner|Public Service Commissioner|Tax Commissioner|Superintendent of Public Instruction)$/i;
const FED = /^(President & Vice-President of the United States|President and Vice President|United States Senator|Representative in Congress)$/i;
// a statewide-ballot / legislative / judicial contest name -> key (throws on anything unrecognised)
function classify(name) {
  name = sp(name);
  const isSp = UNEXP.test(name), n = sp(name.replace(UNEXP, ' '));
  let m = n.match(/^State (Senator|Representative) District (\d+)([AB])?$/i);
  if (m) return { o: /senator/i.test(m[1]) ? 'u' : 'l', office: /senator/i.test(m[1]) ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: String(+m[2]) + (m[3] ? m[3].toUpperCase() : ''), sp: isSp };
  if (/^State (Senator|Representative)/i.test(n)) throw new Error('unrecognised legislative contest ' + name);
  if ((m = n.match(EXEC))) return { o: 'x', office: /^Governor/i.test(m[1]) ? 'GOVERNOR' : m[1].toUpperCase(), d: null, sp: isSp, ticket: /^Governor/i.test(m[1]) };
  if ((m = n.match(FED))) return { o: 'f', office: m[1], d: null, sp: isSp };
  if (/^Justice of the Supreme Court$/i.test(n)) return { o: 'c', office: 'JUSTICE OF THE SUPREME COURT', d: null, sp: isSp };
  if ((m = n.match(/^Judge of the District Court No\. (\d+) (.+)$/i))) return { o: 'c', office: 'JUDGE OF THE DISTRICT COURT', d: `${m[2]} No. ${m[1]}`, sp: isSp };
  unknown.add(name); return null;
}
const unknown = new Set();
const ticket = (k, n) => { const p = n.split(/ & | and /); return k.ticket ? { gov: p[0], lg: p.slice(1).join(' and ') } : null; };

// one results page -> [{ id, name, party, mag, measure, tips, cand: [{ name, party, votes, writein }], total }]
function boxes(f) {
  const s = fs.readFileSync(f, 'utf8');
  const out = [];
  for (const part of s.split('<div class="display-results-box-a">').slice(1)) {
    const h1 = (part.match(/<h1>([\s\S]*?)<\/h1>/) || [])[1]; if (h1 == null) throw new Error(f + ': contest box without a title');
    const [name, party = ''] = h1.split(/<br\s*\/?>/i).map(strip);
    const mag = +((part.match(/<h2>Vote For (\d+)<\/h2>/) || [])[1]); if (!mag) throw new Error(f + ': ' + name + ': no Vote For');
    const id = part.match(/raceid="(\d+)" party="([^"]*)"/); if (!id) throw new Error(f + ': ' + name + ': no race id');
    const body = part.slice(part.indexOf('id="ContestGraphCands'), part.indexOf('id="ContestMapCands'));
    const cand = [], tips = [];
    for (const row of body.split('class="col display-results-box-d"').slice(1)) {
      const nm = strip((row.match(/<h2>([\s\S]*?)<\/h2>/) || [])[1] || '');
      const pt = strip((row.match(/class="display-results-box-e">([\s\S]*?)<\/div>\s*<\/div>/) || [])[1] || '');
      const v = (row.match(/class="display-results-box-g"[^>]*>([\d,]+)</)|| [])[1]; if (v == null) throw new Error(f + ': ' + name + ': no votes for ' + nm);
      const tip = (row.match(/ddrivetip\('([^']*)'/) || [])[1]; if (tip) tips.push(tip);
      cand.push({ name: nm, party: pt, votes: num(v), writein: /^write-?in\b/i.test(nm) });
    }
    const tot = (body.match(/class="display-results-box-total"[^>]*>([\d,]+)</) || [])[1]; if (tot == null) throw new Error(f + ': ' + name + ': no Total Votes');
    out.push({ id: id[1] + '/' + id[2], name, party, mag, measure: /candidate-rows measure-title/.test(body), tips, cand, total: num(tot) });
  }
  return out;
}
const options = f => [...fs.readFileSync(f, 'utf8').matchAll(/<option value="([^"]+)">([^<]*)</g)].map(m => ({ value: dec(m[1]), name: strip(m[2]) }));
const header = (f, y, kind) => { const t = fs.readFileSync(f, 'utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); const m = t.match(new RegExp(`(Official|Unofficial)\\s+${y} ${kind} Election Results`)); if (!m) throw new Error(`${f}: not the ${y} ${kind} Election results page`); return m[1].toLowerCase(); };

const b = builder(st), checks = [], sources = {}, notes = [];
const addLabel = (y, url, label) => { (sources[y] = sources[y] || []); if (!sources[y].some(s => s.url === url)) sources[y].push({ url, label }); };
const unavailable = [];   // pages the site answers only with its error page
const tipsSeen = { local: new Set() };   // winner tooltips of MUN/SCH-like (city page) contests in primaries
let counts = {};
const keys = new Map();   // contest key -> label: two contests of one election must never merge

function addContest({ y, el, status, k, mag, cand, total, src, what, primary, noCheck }) {
  const sum = cand.reduce((a, x) => a + x.votes, 0);
  if (!noCheck) checks.push({ what: `${y} ${el}: ${what}: sum of choices (write-ins included) vs stated Total Votes`, ours: sum, official: total });
  // local unexpired-term contests keep the term as printed in `d` (one city can elect a 2-year and a 4-year remainder)
  if (k.o === 'k' && k.sp) { const t = (what.match(/Unexpired \d+-Year Term/i) || [])[0]; if (!t) throw new Error('no term in ' + what); k = { ...k, d: k.d ? `${k.d}, ${t}` : t }; }
  const base = { y, el, status, o: k.o, office: k.office, d: k.d, jur: k.jur || null, sp: !!k.sp, primary: primary || null, mag, src };
  const ck = [y, el, k.o, String(k.office).toUpperCase(), k.d, k.jur || null, !!k.sp, primary || null].join('|');
  if (keys.has(ck)) throw new Error(`two contests share one key: ${keys.get(ck)} / ${what} (${ck})`); keys.set(ck, what);
  for (const x of cand) {
    if (k.ticket) {
      const t = x.writein ? null : ticket(k, x.name);
      b.add({ ...base, name: x.writein ? 'Write-in' : t.gov, party: x.party, votes: x.votes, writein: x.writein });
      b.add({ ...base, office: 'LIEUTENANT GOVERNOR', name: x.writein ? 'Write-in' : t.lg, party: x.party, votes: x.votes, writein: x.writein });
    } else b.add({ ...base, name: x.writein ? 'Write-in' : x.name, party: x.party, votes: x.votes, writein: x.writein });
  }
  const key = el; counts[key] = counts[key] || {}; counts[key][k.o] = (counts[key][k.o] || 0) + 1;
}

// ---------- 2016-2024: results.sos.nd.gov ----------
for (const [y, kind, eid] of OLD) {
  const el = `${y} ${kind} Election`, P = kind === 'Primary', pre = P ? `${y}p` : `${y}`, q = eid ? `&eid=${eid}` : '';
  const withEid = v => SITE + v.replace(/^\//, '') + (eid && !/[?&]eid=/.test(v) ? q : '');
  const pages = {
    sw: [`${SITE}ResultsSW.aspx?text=All&type=SW&map=CTY${q}`, `${pre}-sw.html`, 'Statewide'],
    leg: [`${SITE}ResultsSW.aspx?text=Race&type=LG&map=DIST${q}`, `${pre}-leg.html`, 'Legislative'],
    jd: [`${SITE}ResultsSW.aspx?text=Race&type=JD&map=CTY&area=District${q}`, `${pre}-jd.html`, 'Judicial'],
    cn: [`${SITE}ResultsSW.aspx?text=Race&type=CN&map=CTY${q}`, `${pre}-cn.html`, 'County Soil'],
    recount: [`${SITE}ResultsSW.aspx?type=RECOUNT${q}`, `${pre}-recount.html`, 'Recounts'],
    ctylist: [`${SITE}ResultsList.aspx?text=All&type=CTYSPEC&map=CTY${q}`, `${pre}-countylist.html`, 'County'],
    citylist: [`${SITE}ResultsList.aspx?text=All&type=CIALL&map=CTY${q}`, `${pre}-citylist.html`, 'City'],
    alllist: [`${SITE}ResultsList.aspx?type=CTYALL${q}`, `${pre}-allcountylist.html`, 'All Contests in a County'],
    schoolrace: [`${SITE}ResultsList.aspx?text=Race&type=SCALL&map=CTY${q}`, `${pre}-schoollist-race.html`, 'School'],
    schoolbq: [`${SITE}ResultsList.aspx?text=BQ&type=SCALL&map=CTY${q}`, `${pre}-schoollist-bq.html`, 'School measures'],
  };
  if (prefetch(Object.values(pages)).length) throw new Error(el + ': could not fetch the main pages');
  const counties = options(get(st, ...pages.ctylist.slice(0, 2))), cities = options(get(st, ...pages.citylist.slice(0, 2))), allc = options(get(st, ...pages.alllist.slice(0, 2)));
  if (counties.length !== 53 || allc.length !== 53) throw new Error(`${el}: expected 53 counties`);
  // county pages read as their two halves (contests, measures): the combined "All" page errors for some counties (2016 McHenry)
  const cpages = counties.flatMap(c => [['Race', 'contests'], ['BQ', 'measures']].map(([t, w]) => {
    if (!/text=All&/.test(c.value)) throw new Error('county link ' + c.value);
    return [withEid(c.value.replace('text=All&', `text=${t}&`)), `${pre}/county-${(c.value.match(/cty=(\d+)/) || [])[1]}-${t.toLowerCase()}.html`, `County ${w}: ${c.name}`, c.name];
  }));
  const ipages = cities.map(c => [withEid(c.value), `${pre}/city-${c.name.replace(/[^A-Za-z0-9]+/g, '_')}.html`, `City: ${c.name}`, c.name]);
  const apages = allc.map(c => [withEid(c.value), `${pre}/all-${(c.value.match(/cty=(\d+)/) || [])[1]}.html`, c.name]);
  // school districts (the menu's "School" pages: one list for contests, one for measures)
  const schools = [['schoolrace', 'contests'], ['schoolbq', 'measures']].flatMap(([p, w]) => options(get(st, ...pages[p].slice(0, 2))).map(c => ({ ...c, w, t: p.slice(6) })));
  const spages = schools.map(c => [withEid(c.value), `${pre}/school-${c.t}-${c.name.replace(/[^A-Za-z0-9]+/g, '_')}.html`, `School ${c.w}: ${c.name}`, c.name]);
  prefetch([...cpages, ...ipages, ...apages, ...spages]);
  const label = what => `${el} Results (Official) - ${what}`;
  let status = null;
  const seen = new Map();   // race id -> contest name
  const cityNames = cities.map(c => c.name).sort((a, b) => b.length - a.length);
  const countyRe = new RegExp(`^(.*?) (${counties.map(c => c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})(?: - (.+))?$`);
  const read = (url, name) => {   // a page's contest boxes, or null when the site answers only with its error page
    const f = path.join(RAW, st, name);
    if (!fs.existsSync(f)) { unavailable.push(`${el}: ${url} (the site returns its error page)`); return null; }
    const s = header(f, y, kind); if (status && s !== status) throw new Error(`${el}: mixed official/unofficial pages`); status = s;
    return boxes(f);
  };
  const primaryOf = (c, k) => {
    if (!P || k.o === 'b') return null;
    const tip = c.tips.join('|');
    if (k.city) tipsSeen.local.add(/Nominated/.test(tip) ? 'Nominated' : /Elected/.test(tip) ? 'Elected' : 'none');
    if (c.party && !/^nonpartisan$/i.test(c.party)) return c.party;   // partisan primaries print the party under the title
    if (/Nominated/.test(tip)) return 'nonpartisan';
    if (/Elected/.test(tip)) return null;
    return k.city ? null : 'nonpartisan';   // no winner marked: city/park/school contests of these primaries are all decided there (see header)
  };
  const ship = (c, k, src) => {
    seen.set(c.id, c.name);
    addContest({ y, el, status, k, mag: c.mag, cand: c.cand, total: c.total, src, what: `${c.name}${c.party ? ' ' + c.party : ''}${k.jur && !c.name.includes(k.jur) ? ' (' + k.jur + ')' : ''}`, primary: primaryOf(c, k) });
  };
  const run = (url, name, what, fn) => {
    const bx = read(url, name); if (!bx) return;
    addLabel(y, url, label(what));
    for (const c of bx) {
      if (seen.has(c.id)) { if (seen.get(c.id) !== c.name) throw new Error(`${el}: race ${c.id} has two names`); continue; }
      const k = fn(c); if (k) ship(c, k, { url, label: label(what) });
    }
  };
  const measure = (c, office, jur, title) => ({ o: 'b', office, d: title, jur, sp: false });
  // a county contest: "<office> <County>[ - <district>]"
  const countyContest = (c, county) => {
    const isSp = UNEXP.test(c.name); let n = sp(c.name.replace(UNEXP, ' ')), d = null, m;
    if ((m = n.match(countyRe)) && (!county || m[2] === county)) { n = m[1]; county = m[2]; d = m[3] || null; }
    else if ((m = n.match(/^(.*?) - (District .+)$/))) { n = m[1]; d = m[2]; }
    if (!county) return null;
    return c.measure ? measure(c, 'MEASURE', county, n) : { o: 'k', office: n, d, jur: county, sp: isSp };
  };
  run(...pages.sw, c => c.measure ? measure(c, 'STATEWIDE MEASURE', null, c.name) : classify(c.name));
  run(...pages.leg, c => classify(c.name));
  run(...pages.jd, c => classify(c.name));
  // the counties whose "All Contests in a County" page shows each race
  const allPages = apages.map(([url, name, county]) => ({ url, county, bx: read(url, name) || [] }));
  const countiesOf = id => [...new Set(allPages.filter(p => p.bx.some(c => c.id === id)).map(p => p.county))].join(' / ');
  // soil districts: "Supervisor, Soil Conservation District[ N Year Term] <district>"; where the site prints no district
  // name (2016 titles such as "... Soil Conservation"), the district is given by the counties that vote on it
  run(...pages.cn, c => {
    let m = sp(c.name.replace(UNEXP, ' ')).match(/^Supervisor, Soil Conservation District (?:(\d+ Year Term) )?(.+)$/i); if (!m) throw new Error('unrecognised soil contest ' + c.name);
    let jur = m[2];
    if (/^Soil Conservation( District)?$/i.test(jur)) { jur = countiesOf(c.id); if (!jur) throw new Error('no county for soil contest ' + c.name); }
    return { o: 'k', office: 'SUPERVISOR, SOIL CONSERVATION DISTRICT', d: m[1] || null, jur, sp: UNEXP.test(c.name) };
  });
  for (const [url, name, what, county] of cpages) run(url, name, what, c => countyContest(c, county));
  for (const [url, name, what] of ipages) run(url, name, what, c => {
    const isSp = UNEXP.test(c.name), n = sp(c.name.replace(UNEXP, ' '));
    const city = cityNames.find(x => n === x || n.endsWith(' ' + x)); if (!city) throw new Error(`${el}: city contest without a city: ${c.name}`);
    const office = n.slice(0, n.length - city.length).trim() || n;
    return c.measure ? { ...measure(c, 'MEASURE', city, office), city: true } : { o: 'k', office, d: null, jur: city, sp: isSp, city: true };
  });
  // Contests on no page above: school district contests (the site has no school page) and any contest of a county whose
  // page the site cannot serve. Their contest-wide figures come from the Recounts page when it shows them; otherwise they
  // are the sum of the "All Contests in a County" pages, each of which shows that county's share (checked per county).
  // The Recounts page repeats close contests; where it also prints "<office> - RECOUNT <county>" (same race id), the
  // recount's figures supersede the canvass (2024 General: Walsh County Commissioner).
  const rc = read(pages.recount[0], pages.recount[1]) || [];
  const rcById = new Map();
  for (const c of rc) {
    const prev = rcById.get(c.id);
    if (!prev) { rcById.set(c.id, c); continue; }
    const [orig, re] = / - RECOUNT\b/.test(c.name) ? [prev, c] : / - RECOUNT\b/.test(prev.name) ? [c, prev] : [null, null];
    if (!orig) throw new Error(`${el}: recount page repeats ${c.name}`);
    if (seen.has(c.id)) throw new Error(`${el}: recount of an already shipped contest ${c.name}`);
    const fig = x => x.cand.map(v => `${v.name} ${v.votes}`).join(', ') + `; Total Votes ${x.total}`;
    notes.push({ y, text: `${el}: the Recounts page of the official results site prints "${orig.name}" (${fig(orig)}) and "${re.name}" (${fig(re)}); the recount's figures are shipped.` });
    rcById.set(c.id, { ...re, name: orig.name });
  }
  const shares = new Map();   // race id -> [{ county, box, url }]
  for (const { url, county, bx } of allPages) for (const c of bx) if (!seen.has(c.id)) { if (!shares.has(c.id)) shares.set(c.id, []); shares.get(c.id).push({ county, c, url }); }
  const leftover = new Set([...shares.keys(), ...[...rcById.keys()].filter(id => !seen.has(id))]);
  for (const id of leftover) {
    const sh = shares.get(id) || [], whole = rcById.get(id), c0 = whole || sh[0].c;
    // a county office (title ends with its county), else a district contest named in full, in the counties that vote on it
    const isSp = UNEXP.test(c0.name), n = sp(c0.name.replace(UNEXP, ' '));
    let k = countyContest(c0, null);
    if (!k) { const jur = [...new Set(sh.map(s => s.county))].join(' / '); if (!jur) throw new Error(`${el}: no county for ${c0.name}`); k = c0.measure ? measure(c0, 'MEASURE', jur, n) : { o: 'k', office: n, d: null, jur, sp: isSp }; }
    k.city = !/^County\b/i.test(n);   // school / district contests, not county offices
    for (const s of sh) checks.push({ what: `${y} ${el}: ${c0.name} (${s.county} County share): sum of choices (write-ins included) vs stated Total Votes`, ours: s.c.cand.reduce((a, x) => a + x.votes, 0), official: s.c.total });
    if (whole) {
      if (sh.length) for (const x of whole.cand) checks.push({ what: `${y} ${el}: ${c0.name} ${x.name}: sum of county pages vs Recounts page`, ours: sh.reduce((a, s) => a + ((s.c.cand.find(v => v.name === x.name) || {}).votes || 0), 0), official: x.votes });
      ship(whole, k, { url: pages.recount[0], label: label('Recounts') });
      addLabel(y, pages.recount[0], label('Recounts'));
    } else {
      const cand = new Map();
      for (const s of sh) for (const x of s.c.cand) { const e = cand.get(x.name) || { ...x, votes: 0 }; e.votes += x.votes; cand.set(x.name, e); }
      const merged = { ...c0, cand: [...cand.values()], total: sh.reduce((a, s) => a + s.c.total, 0), tips: sh.flatMap(s => s.c.tips) };
      seen.set(id, c0.name);
      addContest({ y, el, status, k, mag: c0.mag, cand: merged.cand, total: merged.total, src: { url: sh[0].url, label: label('All Contests in a County') }, what: c0.name, primary: primaryOf(merged, k), noCheck: true });
      for (const s of sh) addLabel(y, s.url, label(`All Contests in a County: ${s.county}`));
    }
  }
  console.error(`  ${el}: ${seen.size} contests (${cpages.length} county, ${ipages.length} city pages, ${leftover.size} from county-wide / recount pages)`);
}

// ---------- 2026: api.resultsnd.sos.nd.gov ----------
for (const [eid, kind] of [['348', 'General'], ['346', 'Primary']]) {
  const y = 2026, E = `cId=north-dakota&electionID=${eid}`, P = kind === 'Primary', pre = P ? '2026p' : '2026';
  const listUrl = `${API}Contest/GetContestSearchList?cid=north-dakota&electionID=${eid}`, infoUrl = `${API}Election/GetElectionInfo?${E}`;
  const list = JSON.parse(fs.readFileSync(get(st, listUrl, `${pre}-contests.json`), 'utf8')).response.contests;
  const info = JSON.parse(fs.readFileSync(get(st, infoUrl, `${pre}-election.json`), 'utf8'));
  const el = info.response.name; if (el !== `${y} ${kind} Election`) throw new Error('2026 election name ' + el);
  const status = info.isOfficial ? 'official' : 'unofficial';
  const parties = info.response.parties, locName = id => (info.response.locations[id] || {}).locationName || id;
  const countyNames = new Set(Object.keys(info.response.locations).filter(id => /^38\d{3}$/.test(id)).map(locName));
  addLabel(y, listUrl, `${el} - contest and candidate names (results API)`);
  const types = Object.keys(info.response.contestTypes);
  const files = types.map(t => [`${API}Contest/GetContestResults?${E}&contestType=${t}`, `${pre}-${t.toLowerCase()}.json`, t]);
  prefetch(files);
  let n = 0;
  for (const [url, name, t] of files) {
    const j = JSON.parse(fs.readFileSync(get(st, url, name), 'utf8'));
    if (!!j.isOfficial !== !!info.isOfficial) throw new Error(`${el} ${t}: official flag differs from the election's`);
    const label = `${el} ${status === 'official' ? 'Official' : 'Unofficial'} Results - ${info.response.contestTypes[t].description} (results API)`;
    addLabel(y, url, label);
    for (const c of Object.values(j.response.contests)) {
      const meta = list[c.contestID]; if (!meta) throw new Error(`${el} contest ${c.contestID} has no name`);
      let cname = sp(meta.contestName), primary = null;
      const pm = String(c.contestID).match(/^\d+([A-Z]{3})$/);
      if (pm) { const pn = (parties[pm[1]] || {}).partyName; if (!pn || !cname.endsWith(' ' + pn)) throw new Error(`${el}: party contest ${cname}`); primary = pn; cname = cname.slice(0, -pn.length - 1); }
      const choiceName = ch => { const cm = meta.choices[ch.choiceID]; if (!cm) throw new Error(`${el} ${cname}: choice ${ch.choiceID} has no name`); return sp(cm.name); };
      const isMeasure = c.choices.length && c.choices.every(ch => /^(yes|no)$/i.test(choiceName(ch)));
      const dist = sp(c.districtID), locs = Object.keys(c.locations || {});
      let k;
      if (t === 'SW' || t === 'LEG' || t === 'JUD') { k = isMeasure ? { o: 'b', office: 'STATEWIDE MEASURE', d: cname, sp: false } : classify(cname); if (!k) continue; }
      else {
        const isSp = UNEXP.test(cname);
        let n0 = sp(cname.replace(UNEXP, ' ')), jur, d = null;
        if (dist && n0.endsWith(dist) && n0 !== dist) n0 = n0.slice(0, -dist.length).trim();
        let m;
        if (countyNames.has(dist)) jur = dist;
        else if ((m = dist.match(/^\d+ - (.+)$/)) && countyNames.has(m[1])) jur = m[1];
        else if (t === 'CW' && locs.length === 1) { jur = locName(locs[0]); d = dist || null; }
        else jur = dist;
        if (!jur) throw new Error(`${el}: no jurisdiction for ${cname}`);
        if (t === 'CON') { if (!/^Supervisor, Soil Conservation District$/i.test(n0)) throw new Error('2026 soil contest ' + cname); n0 = 'SUPERVISOR, SOIL CONSERVATION DISTRICT'; }
        k = isMeasure ? { o: 'b', office: 'MEASURE', d: n0, jur, sp: false } : { o: 'k', office: n0, d, jur, sp: isSp };
      }
      if (P && k.o !== 'b' && !primary) primary = (t === 'MUN' || t === 'SCH') ? null : 'nonpartisan';
      const src = { url, label };
      // named write-ins: a breakdown of the "write-in" choice
      // (the API repeats some names with different spacing or case: those entries are summed under one name)
      const wiMap = new Map();
      for (const x of c.writeInChoices || []) { const key = sp(x.name).toUpperCase(), e = wiMap.get(key) || { name: sp(x.name), votes: 0 }; e.votes += x.totalVotes; wiMap.set(key, e); }
      let wiNamed = [...wiMap.values()];
      const cand = [];
      for (const ch of c.choices) {
        const cm = meta.choices[ch.choiceID], nm = choiceName(ch);
        const wi = !!cm.isWriteIn || /^write-?ins?$/i.test(nm);
        if (locs.length) checks.push({ what: `${y} ${el}: ${cname}${primary && primary !== 'nonpartisan' ? ' ' + primary : ''}${k.jur && !cname.includes(k.jur) ? ' (' + k.jur + ')' : ''} ${nm}: sum of locations vs stated total`, ours: locs.reduce((a, l) => a + ((c.locations[l].choices.find(x => x.choiceID === ch.choiceID) || {}).totalVotes || 0), 0), official: ch.totalVotes });
        const party = (parties[sp(ch.partyID)] || {}).partyName || sp(ch.partyID);
        if (wi && wiNamed.length) {
          const named = wiNamed.reduce((a, x) => a + x.votes, 0);
          if (named > ch.totalVotes) {   // a breakdown larger than the total it breaks down: ship the total, quote the breakdown
            notes.push({ y, text: `${el}: ${cname}${k.jur && !cname.includes(k.jur) ? ' (' + k.jur + ')' : ''}: the results API lists named write-ins (${(c.writeInChoices || []).map(x => `${sp(x.name)} ${x.totalVotes}`).join(', ')}) totalling ${named}, more than the contest's write-in total of ${ch.totalVotes}; the write-in total is shipped.` });
            cand.push({ name: nm, party, votes: ch.totalVotes, writein: true });
            continue;
          }
          for (const x of wiNamed) cand.push({ name: x.name, party: 'write-in', votes: x.votes, writein: false });
          cand.push({ name: 'Write-in', party, votes: ch.totalVotes - named, writein: true });
        } else cand.push({ name: nm, party, votes: ch.totalVotes, writein: wi });
      }
      if (wiNamed.length && !c.choices.some(ch => /^write-?ins?$/i.test(choiceName(ch)) || meta.choices[ch.choiceID].isWriteIn)) throw new Error(`${el} ${cname}: named write-ins without a write-in choice`);
      addContest({ y, el, status, k, mag: meta.voteFor || 1, cand, total: c.totalVotes, src, what: `${cname}${primary && primary !== 'nonpartisan' ? ' ' + primary : ''}${k.jur && !cname.includes(k.jur) ? ' (' + k.jur + ')' : ''}`, primary });
      if (c.hasRecount) notes.push({ y, text: `${el}: the results API marks ${cname}${k.jur ? ' (' + k.jur + ')' : ''} as recounted (recountType ${c.recountType}); the figures shipped are the API's.` });
      n++;
    }
  }
  console.error(`  ${el}: ${n} contests`);
}
if (unknown.size) throw new Error('unrecognised contests: ' + [...unknown].join(' | '));
if ([...tipsSeen.local].some(t => t !== 'Elected' && t !== 'none')) throw new Error('2016-2024 primary city-page contests not all marked Elected: ' + [...tipsSeen.local]);

for (const [k, v] of Object.entries(counts)) console.error('  ', k, JSON.stringify(v));
for (const u of new Set(unavailable)) console.error('  unavailable:', u);
write(st, { authority: 'North Dakota Secretary of State (State Canvassing Board)', sources, contests: b.contests(), checks, notes });
