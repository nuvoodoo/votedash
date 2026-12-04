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
    if (!todo.length) return;
    const cfg = path.join(RAW, st, '_curl.cfg');
    for (const [, name] of todo) fs.mkdirSync(path.dirname(path.join(RAW, st, name)), { recursive: true });
    fs.writeFileSync(cfg, todo.map(([url, name]) => `url = "${url}"\noutput = "${path.join(RAW, st, name).replace(/\\/g, '/')}"`).join('\n') + '\n');
    try { execFileSync('curl.exe', ['-s', '-f', '-L', '--compressed', '--max-time', '300', '--retry', '3', '-A', UA, '--parallel', '--parallel-max', round ? '2' : '6', '-K', cfg], { windowsHide: true, stdio: 'ignore' }); } catch (e) { /* per-file failures retried */ }
    fs.unlinkSync(cfg);
  }
  const left = list.filter(([, name]) => bad(path.join(RAW, st, name)));
  if (left.length) throw new Error('could not fetch: ' + left.map(([u]) => u).join(' '));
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
const tipsSeen = { local: new Set() };   // winner tooltips of MUN/SCH-like (city page) contests in primaries
let counts = {};

function addContest({ y, el, status, k, mag, cand, total, src, what, primary, jurNote }) {
  const sum = cand.reduce((a, x) => a + x.votes, 0);
  checks.push({ what: `${y} ${el}: ${what}: sum of choices (write-ins included) vs stated Total Votes`, ours: sum, official: total });
  const base = { y, el, status, o: k.o, office: k.office, d: k.d, jur: k.jur || null, sp: !!k.sp, primary: primary || null, mag, src };
  for (const x of cand) {
    if (k.ticket) {
      const t = x.writein ? null : ticket(k, x.name);
      b.add({ ...base, name: x.writein ? 'Write-in' : t.gov, party: x.party, votes: x.votes, writein: x.writein });
      b.add({ ...base, office: 'LIEUTENANT GOVERNOR', name: x.writein ? 'Write-in' : t.lg, party: x.party, votes: x.votes, writein: x.writein });
    } else b.add({ ...base, name: x.writein ? 'Write-in' : x.name, party: x.party, votes: x.votes, writein: x.writein });
  }
  const key = `${y} ${el}`; counts[key] = counts[key] || {}; counts[key][k.o] = (counts[key][k.o] || 0) + 1;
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
  };
  prefetch(Object.values(pages));
  const counties = options(get(st, ...pages.ctylist.slice(0, 2))), cities = options(get(st, ...pages.citylist.slice(0, 2))), allc = options(get(st, ...pages.alllist.slice(0, 2)));
  if (counties.length !== 53 || allc.length !== 53) throw new Error(`${el}: expected 53 counties`);
  // county pages read as their two halves (contests, measures): the combined "All" page errors for some counties (2016 McHenry)
  const cpages = counties.flatMap(c => [['Race', 'contests'], ['BQ', 'measures']].map(([t, w]) => {
    if (!/text=All&/.test(c.value)) throw new Error('county link ' + c.value);
    return [withEid(c.value.replace('text=All&', `text=${t}&`)), `${pre}/county-${(c.value.match(/cty=(\d+)/) || [])[1]}-${t.toLowerCase()}.html`, `County ${w}: ${c.name}`, c.name];
  }));
  const ipages = cities.map(c => [withEid(c.value), `${pre}/city-${c.name.replace(/[^A-Za-z0-9]+/g, '_')}.html`, `City: ${c.name}`, c.name]);
  const apages = allc.map(c => [withEid(c.value), `${pre}/all-${(c.value.match(/cty=(\d+)/) || [])[1]}.html`]);
  prefetch([...cpages, ...ipages, ...apages]);
  const label = what => `${el} Results (Official) - ${what}`;
  let status = null;
  const seen = new Map();   // race id -> contest name
  const cityNames = cities.map(c => c.name).sort((a, b) => b.length - a.length);
  const run = (url, name, what, fn) => {
    const f = get(st, url, name), s = header(f, y, kind);
    if (status && s !== status) throw new Error(`${el}: mixed official/unofficial pages`); status = s;
    addLabel(y, url, label(what));
    for (const c of boxes(f)) {
      if (seen.has(c.id)) { if (seen.get(c.id) !== c.name) throw new Error(`${el}: race ${c.id} has two names`); continue; }
      const k = fn(c); if (!k) continue;
      seen.set(c.id, c.name);
      let primary = null;
      if (P && k.o !== 'b') {
        const tip = c.tips.join('|');
        if (c.party) primary = c.party;
        else if (/Nominated/.test(tip)) primary = 'nonpartisan';
        else if (/Elected/.test(tip)) primary = null;
        else if (k.city) primary = null;   // no winner marked (e.g. no votes cast): the city/park contests of these primaries are all decided there (see header)
        else primary = 'nonpartisan';
        if (k.city) tipsSeen.local.add(/Nominated/.test(tip) ? 'Nominated' : /Elected/.test(tip) ? 'Elected' : 'none');
      }
      addContest({ y, el, status: s, k, mag: c.mag, cand: c.cand, total: c.total, src: { url, label: label(what) }, what: `${c.name}${c.party ? ' ' + c.party : ''}${k.jur && !c.name.includes(k.jur) ? ' (' + k.jur + ')' : ''}`, primary });
    }
  };
  const measure = (c, office, jur, title) => ({ o: 'b', office, d: title, jur, sp: false });
  run(...pages.sw, c => c.measure ? measure(c, 'STATEWIDE MEASURE', null, c.name) : classify(c.name));
  run(...pages.leg, c => classify(c.name));
  run(...pages.jd, c => classify(c.name));
  run(...pages.cn, c => {
    const m = sp(c.name.replace(UNEXP, ' ')).match(/^Supervisor, Soil Conservation District (.+)$/i); if (!m) throw new Error('unrecognised soil contest ' + c.name);
    return { o: 'k', office: 'SUPERVISOR, SOIL CONSERVATION DISTRICT', d: null, jur: m[1], sp: UNEXP.test(c.name) };
  });
  for (const [url, name, what, county] of cpages) run(url, name, what, c => {
    const isSp = UNEXP.test(c.name); let n = sp(c.name.replace(UNEXP, ' ')), d = null, m;
    if ((m = n.match(new RegExp(`^(.*?) ${county.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: - (.+))?$`)))) { n = m[1]; d = m[2] || null; }
    else if ((m = n.match(/^(.*?) - (District .+)$/))) { n = m[1]; d = m[2]; }
    return c.measure ? measure(c, 'MEASURE', county, n) : { o: 'k', office: n, d, jur: county, sp: isSp };
  });
  for (const [url, name, what] of ipages) run(url, name, what, c => {
    const isSp = UNEXP.test(c.name), n = sp(c.name.replace(UNEXP, ' '));
    const city = cityNames.find(x => n === x || n.endsWith(' ' + x)); if (!city) throw new Error(`${el}: city contest without a city: ${c.name}`);
    const office = n.slice(0, n.length - city.length).trim() || n;
    return c.measure ? { ...measure(c, 'MEASURE', city, office), city: true } : { o: 'k', office, d: null, jur: city, sp: isSp, city: true };
  });
  // recounts: the recount page repeats close contests ("Demand Recount Not Requested"); a contest it shows that no other
  // page has is printed as "<office> - RECOUNT <county>" and supersedes the canvass figures of that contest
  {
    const [url, name, what] = pages.recount, f = get(st, url, name); header(f, y, kind);
    for (const c of boxes(f)) {
      if (seen.has(c.id)) continue;
      console.error(`DIAG ${el}: recount page contest not handled: ${c.name} ${c.id}`);
    }
  }
  // completeness: every contest in the "All Contests in a County" pages was read above
  for (const [url, name] of apages) for (const c of boxes(get(st, url, name))) if (!seen.has(c.id)) console.error(`DIAG ${el}: ${name} has a contest not read: ${c.name} (${c.id}) ${c.total}`);
  console.error(`  ${el}: ${seen.size} contests (${cpages.length} county, ${ipages.length} city pages)`);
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
      const wiNamed = (c.writeInChoices || []).map(x => ({ name: sp(x.name), votes: x.totalVotes }));
      const cand = [];
      for (const ch of c.choices) {
        const cm = meta.choices[ch.choiceID], nm = choiceName(ch);
        const wi = !!cm.isWriteIn || /^write-?ins?$/i.test(nm);
        if (locs.length) checks.push({ what: `${y} ${el}: ${cname}${primary && primary !== 'nonpartisan' ? ' ' + primary : ''}${k.jur && !cname.includes(k.jur) ? ' (' + k.jur + ')' : ''} ${nm}: sum of locations vs stated total`, ours: locs.reduce((a, l) => a + ((c.locations[l].choices.find(x => x.choiceID === ch.choiceID) || {}).totalVotes || 0), 0), official: ch.totalVotes });
        const party = (parties[sp(ch.partyID)] || {}).partyName || sp(ch.partyID);
        if (wi && wiNamed.length) {
          const named = wiNamed.reduce((a, x) => a + x.votes, 0);
          if (named > ch.totalVotes) throw new Error(`${el} ${cname}: named write-ins exceed the write-in total`);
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
write(st, { authority: 'North Dakota Secretary of State (State Canvassing Board)', sources, contests: b.contests(), checks, notes });
