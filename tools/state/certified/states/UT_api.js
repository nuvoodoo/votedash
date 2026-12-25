'use strict';
// Utah: the state's own election results site (electionresults.utah.gov, run for the Lieutenant Governor's Office of
// Elections) publishes, for the 2023-2026 elections, every contest of every county: statewide, legislative, State Board
// of Education, judicial retention, county offices, school boards, municipal offices and local ballot questions.
// Its JSON feed (/results/public/api/elections/{jurisdiction}/{electionId}/data, the same data the site's pages show) was
// downloaded for the state and for each of the 29 counties and cached under RAW/UT/api/{electionId}/{jurisdiction}.json
// (HTTP 204 = the county had no contests in that election; the file is then empty).
// The signed statewide canvass PDFs (UT.js) already ship the contests they print; this adds every contest they leave out
// (single-county legislative districts, county offices, school boards, municipal races, local questions, 2025 municipal
// elections) from the results site, and ships whatever the results site labels unofficial as 'unofficial'.
const fs = require('fs');
const path = require('path');
const { RAW } = require('../lib');
const ST = 'UT';
const clean = s => String(s).replace(/\s+/g, ' ').trim();
const BASE = 'https://electionresults.utah.gov/results/public/api/elections/';
const ELECTIONS = [
  { id: 'general11052024', y: 2024, el: '2024 General Election' },
  { id: 'primary06252024', y: 2024, el: '2024 Primary Election', isPrimary: true },
  { id: 'general11032026', dir: 'general11032026_dec24', y: 2026, el: '2026 General Election' },
  { id: 'Primary06232026', dir: 'Primary06232026_dec24', y: 2026, el: '2026 Primary Election', isPrimary: true },
  { id: 'general11042025', y: 2025, el: '2025 Municipal General Election' },
  { id: 'primary08122025', y: 2025, el: '2025 Municipal Primary Election', isPrimary: true },
  { id: '2023-Nov-General', y: 2023, el: '2023 Second Congressional District Special General Election', sp: true, elLocal: '2023 General Election' },
];
const PARTY = { REP: 'Republican', DEM: 'Democratic', LIB: 'Libertarian', CON: 'Constitution', IAP: 'Independent American', UUP: 'United Utah', Republican: 'Republican', Democratic: 'Democratic', Democrat: 'Democratic', Libertarian: 'Libertarian' };
const countyName = short => short.replace(/-county-ut$/, '').split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ') + ' County';
const norm = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

function load(id, jur) {
  const f = path.join(RAW, ST, 'api', id, jur + '.json');
  if (!fs.existsSync(f) || !fs.statSync(f).size) return null;
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

// a contest title as printed -> contest keys
function classify(raw, type, isPrimary) {
  let t = clean(raw), party = null, m;
  if (isPrimary) {
    if ((m = t.match(/^(Republican|Democratic|Democrat|Libertarian)\s+For\s+(.+)$/i))) { party = PARTY[m[1]]; t = m[2]; }
    else if ((m = t.match(/^(REP|DEM|LIB|CON|IAP|UUP)\s+(.+)$/))) { party = PARTY[m[1]]; t = m[2]; }
    else if ((m = t.match(/^(.+?)\s*\((REP|DEM|LIB|CON|IAP|UUP)\)$/))) { party = PARTY[m[2]]; t = m[1]; }
  }
  const r = (o, office, d = null, sp = false) => ({ o, office, d, sp, party, title: t });
  if (type === 'BallotMeasure') {
    if ((m = t.match(/^Shall (.+?) be retained in the office of (.+?)\??$/i))) return { ...r('c', clean(m[2]).toUpperCase(), clean(m[1]).toUpperCase()), judge: true };
    if ((m = t.match(/^Constitutional Amendment ([A-Z])\b/i))) return r('b', 'CONSTITUTIONAL AMENDMENT', m[1].toUpperCase());
    return { ...r('b', t), local: true };
  }
  if (/^U\.?\s?S\.?\s+President/i.test(t)) return r('f', 'PRESIDENT');
  if (/^U\.?\s?S\.?\s+Senate/i.test(t)) return r('f', 'U.S. SENATE');
  if ((m = t.match(/^U\.?\s?S\.?\s+House(?: of Representatives)?(?: District)?\s+(\d+)\s*$/i))) return r('f', 'U.S. HOUSE', m[1]);
  if (/^Governor\b/i.test(t)) return r('x', 'GOVERNOR');
  if (/^(Attorney General|State Auditor|State Treasurer)\s*$/i.test(t)) return r('x', t.toUpperCase());
  if ((m = t.match(/^State Senate(?: District)?\s+(\d+)\s*(.*)$/i))) return r('u', 'UTAH SENATE', m[1], /2[- ]?year/i.test(m[2]));
  if ((m = t.match(/^State House(?: District)?\s+(\d+)\s*(.*)$/i))) return r('l', 'UTAH HOUSE', m[1], /2[- ]?year/i.test(m[2]));
  if ((m = t.match(/^State (?:School Board|Board of Education)(?: District)?\s+(\d+)\s*(.*)$/i))) return r('x', 'STATE BOARD OF EDUCATION', m[1], /2[- ]?year/i.test(m[2]));
  return { ...r('k', t), local: true };
}

// "Brigham City Council" -> jurisdiction "Brigham City", office "CITY COUNCIL"; county-wide offices keep the county
function localJur(title, county) {
  const m = title.match(/^(.+?)\s+(Mayor|(?:City |Town )?Council.*|Council Member.*|Recorder.*|Treasurer.*|Justice Court.*|Judge.*)$/i);
  if (m && !/^(county|school)/i.test(m[1])) return { jur: clean(m[1]), office: clean(m[2]) };
  return { jur: county, office: title };
}

module.exports = function addApi({ b, checks, sources, notes, contests }) {
  const have = new Set(contests.map(c => [c.el, c.primary || '', c.o, c.office, c.d || ''].join('|')));
  const haveJudge = new Set(contests.filter(c => c.o === 'c').map(c => c.el + '|' + norm(c.d)));
  const srcOf = (e, jur, d) => {
    const s = { label: `Utah Lieutenant Governor, Office of Elections, state election results site: ${d.election.name[0].text}${jur === 'utah' ? '' : ' (' + countyName(jur) + ')'}`, url: `${BASE}${jur}/${e.id}/data` };
    const list = (sources[e.y] = sources[e.y] || []); if (!list.some(x => x.url === s.url)) list.push(s);
    return s;
  };
  const stats = {}, unnamed = new Set();
  for (const e of ELECTIONS) {
    const st = load(e.dir || e.id, 'utah'); if (!st) throw new Error('missing statewide api file ' + e.id);
    const status = st.election.isOfficialResults ? 'official' : 'unofficial';
    const counties = fs.readdirSync(path.join(RAW, ST, 'api', e.dir || e.id)).filter(f => f !== 'utah.json').map(f => f.replace(/\.json$/, '')).sort();
    const stat = stats[e.el] = { added: 0, county: 0, skipped: 0, status };
    const optsOf = it => (it.summaryResults && it.summaryResults.ballotOptions) || [];
    const addItem = (it, k, src, extra = {}) => {
      const primary = e.isPrimary ? (k.party || (k.local ? 'nonpartisan' : null)) : null;
      if (e.isPrimary && !primary) throw new Error('primary without party: ' + k.title);
      const el = k.local && e.elLocal ? e.elLocal : e.el;
      const base = { y: e.y, el, status, o: k.o, office: k.office, d: k.d, sp: k.sp || (!!e.sp && !k.local), primary, src, ...extra };
      let tot = 0;
      for (const op of optsOf(it)) {
        // an option the feed lists without a display name (a write-in line) is shown under its candidate id as published
        if (!op.name || !op.name.length) { unnamed.add(e.y); if (!op.nativeId) throw new Error('option without a name or id in ' + k.title); }
        let name = op.name && op.name.length ? clean(op.name[0].text) : clean(op.nativeId.replace(/-\d+-[A-Z]+$/, '')), party = op.party && op.party.abbreviation ? op.party.abbreviation : '';
        const wi = op.isWriteIn && !op.isQualifiedWriteIn;
        if (op.isQualifiedWriteIn) party = 'Write-in';
        if (party === 'NON') party = 'NP';
        if (k.o === 'b' || k.o === 'c') party = '';
        const v = op.voteCount || 0; tot += v;
        b.add({ ...base, name, party, votes: v, writein: wi });
      }
      return tot;
    };
    const keyOf = (k, el, primary) => [el, primary || '', k.o, k.office, k.d || ''].join('|');
    const done = new Set(), agg = new Map();
    // statewide file: statewide, legislative, judicial retention, amendments (and, in 2023, municipal races on the ballot)
    for (const it of st.ballotItems) {
      const k = classify(it.name[0].text, it.contestType, e.isPrimary);
      if (!optsOf(it).length) continue;
      const primary = e.isPrimary ? k.party : null, key = keyOf(k, e.el, primary);
      if (k.local && k.o === 'k') continue; // municipal/county contests come from the county files below
      done.add(key);
      if (have.has(key) || (k.judge && haveJudge.has(e.el + '|' + norm(k.d)))) { stat.skipped++; continue; }
      if (k.local && k.o === 'b') continue;
      const tot = addItem(it, k, srcOf(e, 'utah', st));
      checks.push({ what: `${e.el}${primary ? ' ' + primary : ''}: ${k.office}${k.d ? ' ' + k.d : ''}: total votes`, ours: tot, official: it.voteTotal });
      stat.added++;
    }
    // county files: county offices, school boards, municipal and other local races and questions
    const recs = [];
    for (const c of counties) {
      const d = load(e.dir || e.id, c); if (!d) continue;
      for (const it of d.ballotItems) {
        if (!optsOf(it).length) continue;
        const k = classify(it.name[0].text, it.contestType, e.isPrimary);
        const primary = e.isPrimary ? k.party : null, key = keyOf(k, e.el, primary);
        if (!k.local) {
          // a statewide-type contest the statewide file does not carry: add it once, summed over the counties
          if (done.has(key) || have.has(key) || (k.judge && haveJudge.has(e.el + '|' + norm(k.d)))) continue;
          const a = agg.get(key) || { k, it, tot: 0, off: 0, src: srcOf(e, c, d) };
          a.off += it.voteTotal; agg.set(key, a);
          recs.push({ agg: key, c, it, k, d }); continue;
        }
        recs.push({ c, it, k, d, cross: it.crossCounties && it.crossCounties.length });
      }
    }
    // statewide-type contests missing from the statewide file
    for (const [key, a] of agg) {
      let tot = 0;
      for (const r of recs.filter(r => r.agg === key)) tot += addItem(r.it, r.k, a.src);
      checks.push({ what: `${e.el}${a.k.party ? ' ' + a.k.party : ''}: ${a.k.office}${a.k.d ? ' ' + a.k.d : ''}: total votes`, ours: tot, official: a.off });
      stat.added++;
    }
    // local contests: the same printed title in two counties is one contest when the results site lists it as crossing
    // counties, otherwise two contests (the county is then added to the jurisdiction)
    const local = recs.filter(r => !r.agg).map(r => {
      const county = countyName(r.c), jo = r.k.o === 'k' || r.k.o === 'b' ? localJur(r.k.title, county) : { jur: county, office: r.k.office };
      return { ...r, county, jur: jo.jur, office: jo.office, ukey: [jo.jur, jo.office, r.k.party || ''].join('|') };
    });
    const countiesOf = new Map();
    for (const r of local) if (!r.cross) { const s = countiesOf.get(r.ukey) || new Set(); s.add(r.c); countiesOf.set(r.ukey, s); }
    const crossDone = new Map();
    for (const r of local) {
      let jur = r.jur;
      if (r.cross) {
        // one contest, summed over its counties
        const ck = r.k.title + '|' + (r.k.party || '');
        if (!crossDone.has(ck)) crossDone.set(ck, { first: r, items: [] });
        crossDone.get(ck).items.push(r); continue;
      }
      if (countiesOf.get(r.ukey).size > 1) jur = `${r.jur} (${r.county})`;
      const k = { ...r.k, office: r.office };
      const tot = addItem(r.it, k, srcOf(e, r.c, r.d), { jur, d: null });
      checks.push({ what: `${e.elLocal || e.el}${k.party ? ' ' + k.party : ''}: ${jur}: ${r.office}: total votes`, ours: tot, official: r.it.voteTotal });
      stat.county++;
    }
    for (const [, g] of crossDone) {
      const f = g.first, k = { ...f.k, office: f.office };
      // the results site lists the same contest in each of its counties with that county's votes
      let tot = 0, off = 0; for (const r of g.items) { tot += addItem(r.it, k, srcOf(e, f.c, f.d), { jur: f.jur, d: null }); off += r.it.voteTotal; }
      checks.push({ what: `${e.elLocal || e.el}${k.party ? ' ' + k.party : ''}: ${f.jur}: ${f.office}: total votes`, ours: tot, official: off });
      stat.county++;
    }
    // counties the results site has no contests for
    const empty = counties.filter(c => !load(e.dir || e.id, c)).map(countyName);
    if (empty.length) notes.push({ y: e.y, text: `${e.el}: the state results site lists no contests for ${empty.join(', ')}${empty.length > 1 ? '' : ''}.` });
    if (status === 'unofficial') notes.push({ y: e.y, text: `${e.el}: contests taken from the state results site (electionresults.utah.gov), which labels these results unofficial.` });
  }
  for (const y of unnamed) notes.push({ y, text: 'The state results site lists some candidates with no display name (zero or write-in lines); they appear under the candidate id it publishes for them.' });
  notes.push({ y: 2025, text: 'Municipal General Election: ranked-choice contests list the first-choice counts the state results site publishes.' });
  console.log('UT api', JSON.stringify(stats));
};

