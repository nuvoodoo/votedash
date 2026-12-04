'use strict';
// Indiana: Indiana Election Division ENR (enr.indianavoters.in.gov): the archived results of every 2016-2026 election the ENR
// keeps (archive/{year}{Primary|General}/data/) and the current 2026 general (site/data/), one JSON file per office
// category. Every category ships: federal, state, judicial, local (county/township/city/town/school; jur = the county) and
// party offices. Contests are summed from the county rows (Regions > Races, by OFFICEID); each candidate total is checked
// against the StatewideSummary TOTAL the same file states, and each county row against its region's RegionSummary where the
// region is a legislative district. An election whose settings.json carries Certified "F" ships as unofficial.
// Primaries: one contest per party (the candidate's party). 2017General is archived with no office categories.
const { get, text, builder, write } = require('../lib');
const ST = 'IN';
const ENR = 'https://enr.indianavoters.in.gov/';
const ELECTIONS = ['2016Primary', '2016General', '2017General', '2018Primary', '2018General', '2019Primary', '2019General', '2020Primary',
  '2020General', '2022Primary', '2022General', '2023Primary', '2023General', '2024Primary', '2024General', '2026Primary', '2026General'];
const arr = x => (x == null ? [] : [].concat(x));
const json = (url, name) => JSON.parse(text(get(ST, url, name)));
const isWI = c => /\(W\/I\)/i.test(c.NAME_ON_BALLOT);
// names are cased differently between the summary and the county rows ("HAL SLAGER" / "Hal Slager"): compare and add upper-cased
const clean = s => String(s).replace(/\(W\/I\)/i, '').replace(/\s+/g, ' ').trim().toUpperCase();
const STATE_X = { 'Attorney General': 1, 'Superintendent of Public Instruction': 1, 'Secretary of State': 1, 'Auditor of State': 1, 'Treasurer of State': 1, 'Governor & Lt. Governor': 1 };

// category (heading + name) and the race title -> { o, office, d }
function kindOf(heading, cat, title) {
  if (/question|referend/i.test(cat) || /question|referend/i.test(title)) return { o: 'b', office: title };
  if (heading === 'Federal') {
    if (/President/i.test(cat)) return { o: 'f', office: 'PRESIDENT' };
    const m = title.match(/^US Representative\s*(?:,|-)?\s*District 0*(\d+)/i);
    return m ? { o: 'f', office: 'US REPRESENTATIVE', d: m[1] } : { o: 'f', office: title };
  }
  if (cat === 'State Senator' || cat === 'State Representative') {
    const m = title.match(/^State (?:Senator|Representative)\s*(?:,|-)\s*District 0*(\d+)\s*(.*)$/i);
    if (!m) throw new Error('unexpected title ' + title);
    return { o: cat === 'State Senator' ? 'u' : 'l', office: cat.toUpperCase(), d: m[1], sp: /unexpired|special|vacan/i.test(m[2]) };
  }
  if (heading === 'State' && STATE_X[cat]) return { o: 'x', office: cat === 'Governor & Lt. Governor' ? 'GOVERNOR' : cat.toUpperCase(), joint: cat === 'Governor & Lt. Governor' };
  if (/Judge|Justice|Court|Prosecut/i.test(cat) && heading === 'State') return { o: 'c', office: title };
  if (heading === 'State') return { o: 'x', office: title };
  return { o: 'k', office: title, local: true }; // Local and Major Political Party headings
}

const b = builder(ST), checks = [], sources = {}, notes = [], dupes = [];
for (const e of ELECTIONS) {
  const y = +e.slice(0, 4), primary = /Primary/.test(e);
  const base = e === '2026General' ? ENR + 'site/data/' : ENR + `archive/${e}/data/`;
  const settings = json(base + 'settings.json', `${e}_settings.json`).Root, v = settings.VersionType;
  const status = settings.Certified === 'F' ? 'unofficial' : 'official'; // 2016's settings carry no Certified flag
  const el = `${y} ${primary ? 'Primary' : 'General'} Election`;
  const PARTY = Object.fromEntries(arr(settings.PolParties && settings.PolParties.PolParty).map(p => [p.POLITICALPARTYID, p.PARTY_NAME]));
  const cats = json(base + `statewideElectionsC_${v}.json`, `${e}_statewideElectionsC_${v}.json`).Root.List
    .flatMap(h => arr((h.Items || {}).Item).map(i => ({ ...i, heading: h.Heading })));
  for (const cat of cats) {
    const url = base + `OffCatC_${cat.OFFICECATEGORYID}_${v}.json`;
    const src = { url, label: `Indiana Election Division ENR, ${el}${status === 'unofficial' ? ' (not certified)' : ''}: ${cat.OFFICE_CATEGORY_NAME}` };
    (sources[y] = sources[y] || []).push({ label: src.label, url });
    const root = json(url, `${e}_OffCatC_${cat.OFFICECATEGORYID}_${v}.json`).Root;
    const jurOf = new Map(), seenRace = new Set();
    const ours = new Map(); // `${OFFICEID}|${name on ballot}` -> summed county votes
    for (const reg of arr(root.OfficeCategory.Regions.Region)) {
      const regSum = new Map(), once = new Map();
      for (const race of arr((reg.Races || {}).Race)) {
        // a race can be listed twice in one county, once per jurisdiction it rolls up to (2018 primary: Black Township
        // Trustee under both the township and Posey County), with the same votes: count it once. (A district region lists
        // the same race once per county, with each county's votes; those all count.)
        const ok = race.OFFICEID + '|' + JSON.stringify(arr(race.Candidates.Candidate).map(c => [c.NAME_ON_BALLOT, c.TOTAL_VOTES]));
        const jn = (race.Jurisdiction || {}).JURISDICTION_NAME;
        if (once.has(ok)) { dupes.push(`${y}|${el}: ${race.OFFICE_TITLE} is listed in ${reg.MAP_JURISDICTION_NAME}'s rows under both ${once.get(ok)} and ${jn} with the same votes; counted once`); continue; }
        once.set(ok, jn); seenRace.add(race.OFFICEID);
        const t = race.OFFICE_TITLE.trim(), k = kindOf(cat.heading, cat.OFFICE_CATEGORY_NAME, t);
        for (const c of arr(race.Candidates.Candidate)) {
          const votes = +c.TOTAL_VOTES, key = race.OFFICEID + '|' + clean(c.NAME_ON_BALLOT);
          ours.set(key, (ours.get(key) || 0) + votes); regSum.set(key, (regSum.get(key) || 0) + votes);
          const party = PARTY[c.POLITICALPARTYID] || c.PARTY_ABBREV || c.PARTY || '';
          const a = { y, el, status, o: k.o, d: k.d || null, sp: k.sp, jur: k.local ? reg.MAP_JURISDICTION_NAME : null, primary: primary && k.o !== 'b' ? party || 'nonpartisan' : null, mag: +race.NumofSeats || 1, party, votes, writein: isWI(c), src };
          // a local office is one contest per OFFICEID; the county name is its jur (an office spanning counties keeps the first)
          if (k.local) { if (!jurOf.has(race.OFFICEID)) jurOf.set(race.OFFICEID, reg.MAP_JURISDICTION_NAME); a.jur = jurOf.get(race.OFFICEID); }
          if (k.joint) {
            const [gov, lg] = clean(c.NAME_ON_BALLOT).split(/\s*&\s*/);
            b.add({ ...a, office: 'GOVERNOR', name: gov });
            if (lg) b.add({ ...a, office: 'LIEUTENANT GOVERNOR', name: lg });
          } else b.add({ ...a, office: k.o === 'f' && k.office === 'PRESIDENT' ? 'PRESIDENT' : k.office, name: clean(c.NAME_ON_BALLOT) });
        }
      }
      // a legislative district's own summary (the county regions of statewide offices repeat the statewide totals in 2016-2022)
      if (reg.MAP_JURISDICTION_TYPE === 'District') for (const race of arr((reg.RegionSummary || {}).Race)) for (const c of arr(race.Candidates.Candidate)) {
        const key = race.OFFICEID + '|' + clean(c.NAME_ON_BALLOT);
        checks.push({ what: `${y} ${el} ${race.OFFICE_TITLE} ${reg.MAP_JURISDICTION_NAME}: ${clean(c.NAME_ON_BALLOT)}`, ours: regSum.get(key) || 0, official: +c.TOTAL });
      }
    }
    for (const race of arr((root.StatewideSummary || {}).Race)) {
      let tot = 0, otot = 0;
      for (const c of arr(race.Candidates.Candidate)) {
        const key = race.OFFICEID + '|' + clean(c.NAME_ON_BALLOT);
        checks.push({ what: `${y} ${el} ${race.OFFICE_TITLE}: ${clean(c.NAME_ON_BALLOT)}`, ours: ours.get(key) || 0, official: +c.TOTAL });
        tot += +c.TOTAL; otot += ours.get(key) || 0; ours.delete(key);
      }
      checks.push({ what: `${y} ${el} ${race.OFFICE_TITLE}: contest total`, ours: otot, official: tot });
      const names = arr(race.Candidates.Candidate).map(c => clean(c.NAME_ON_BALLOT));
      for (const n of new Set(names.filter((n, i) => names.indexOf(n) !== i))) notes.push({ y, text: `${el}: ${race.OFFICE_TITLE} lists two candidates named ${n} (${arr(race.Candidates.Candidate).filter(c => clean(c.NAME_ON_BALLOT) === n).map(c => c.TOTAL).join(' and ')} votes in the statewide summary); the county rows cannot be told apart, so they are shown as one candidate` });
      // a race in the summary with no county rows ships from the summary's own totals (its checks above stay failing)
      if (!seenRace.has(race.OFFICEID)) {
        const t = race.OFFICE_TITLE.trim(), k = kindOf(cat.heading, cat.OFFICE_CATEGORY_NAME, t);
        if (k.joint) throw new Error('summary-only joint ticket ' + t);
        for (const c of arr(race.Candidates.Candidate)) {
          const party = PARTY[c.POLITICALPARTYID] || c.PARTY || '';
          b.add({ y, el, status, o: k.o, d: k.d || null, sp: k.sp, primary: primary && k.o !== 'b' ? party || 'nonpartisan' : null, mag: +race.NumofSeats || 1, office: k.office, name: clean(c.NAME_ON_BALLOT), party, votes: +c.TOTAL, writein: isWI(c), src });
        }
        notes.push({ y, text: `${el}: ${t} is in the Election Division's statewide summary but in no county's rows; its figures are the summary's` });
      }
    }
    for (const [key, v2] of ours) checks.push({ what: `${y} ${el} ${cat.OFFICE_CATEGORY_NAME} ${key}: in county rows but not in the statewide summary`, ours: v2, official: 0 });
  }
}

for (const d of new Set(dupes)) { const [y, text] = d.split('|'); notes.push({ y: +y, text }); }
write(ST, { authority: 'Indiana Election Division', sources, contests: b.contests(), checks, notes });
