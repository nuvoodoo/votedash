'use strict';
// Indiana: Indiana Election Division ENR archive (enr.indianavoters.in.gov), final results JSON, one file per office category.
// Contests are summed from the county rows (Regions > Races > Race per county); each candidate total is checked against the
// StatewideSummary TOTAL the same file states, and each county row against its region's RegionSummary where one is given.
// 2026 is left out: the 2026 ENR settings.json still carries Certified "F".
const { get, text, builder, write } = require('../lib');
const ST = 'IN';
const YEARS = [2016, 2018, 2020, 2022, 2024];
const KEEP = {
  'Governor & Lt. Governor': { o: 'x', joint: true },
  'Attorney General': { o: 'x', office: 'ATTORNEY GENERAL' },
  'Superintendent of Public Instruction': { o: 'x', office: 'SUPERINTENDENT OF PUBLIC INSTRUCTION' },
  'Secretary of State': { o: 'x', office: 'SECRETARY OF STATE' },
  'Auditor of State': { o: 'x', office: 'AUDITOR OF STATE' },
  'Treasurer of State': { o: 'x', office: 'TREASURER OF STATE' },
  'State Senator': { o: 'u', office: 'STATE SENATOR' },
  'State Representative': { o: 'l', office: 'STATE REPRESENTATIVE' },
};
const arr = x => (x == null ? [] : [].concat(x));
const json = (url, name) => JSON.parse(text(get(ST, url, name)));
const isWI = c => /\(W\/I\)/i.test(c.NAME_ON_BALLOT);
// names are cased differently between the summary and the county rows ("HAL SLAGER" / "Hal Slager"): compare and add upper-cased
const clean = s => String(s).replace(/\(W\/I\)/i, '').replace(/\s+/g, ' ').trim().toUpperCase();

const b = builder(ST), checks = [], sources = {};
for (const y of YEARS) {
  const base = `https://enr.indianavoters.in.gov/archive/${y}General/data/`;
  const settings = json(base + 'settings.json', `${y}_settings.json`).Root, v = settings.VersionType;
  const PARTY = Object.fromEntries(arr(settings.PolParties.PolParty).map(p => [p.POLITICALPARTYID, p.PARTY_NAME]));
  const cats = json(base + `statewideElectionsC_${v}.json`, `${y}_statewideElectionsC_${v}.json`).Root.List
    .filter(h => h.Heading === 'State').flatMap(h => arr((h.Items || {}).Item)).filter(i => KEEP[i.OFFICE_CATEGORY_NAME]);
  sources[y] = [];
  for (const cat of cats) {
    const k = KEEP[cat.OFFICE_CATEGORY_NAME];
    const url = base + `OffCatC_${cat.OFFICECATEGORYID}_${v}.json`;
    const src = { url, label: `Indiana Election Division ENR, ${y} General Election final results: ${cat.OFFICE_CATEGORY_NAME}` };
    sources[y].push({ label: src.label, url });
    const root = json(url, `${y}_OffCatC_${cat.OFFICECATEGORYID}_${v}.json`).Root;
    const ours = new Map(); // `${title}|${name on ballot}` -> summed county votes
    for (const reg of arr(root.OfficeCategory.Regions.Region)) {
      const regSum = new Map();
      for (const race of arr((reg.Races || {}).Race)) {
        const t = race.OFFICE_TITLE.trim();
        let d = null, sp = false;
        if (k.o !== 'x') {
          const m = t.match(/^State (?:Senator|Representative), District (\d+)\s*(.*)$/i);
          if (!m) throw new Error('unexpected title ' + t);
          d = m[1]; sp = /unexpired|special|vacan/i.test(m[2]);
        }
        for (const c of arr(race.Candidates.Candidate)) {
          const votes = +c.TOTAL_VOTES, key = t + '|' + clean(c.NAME_ON_BALLOT);
          ours.set(key, (ours.get(key) || 0) + votes); regSum.set(key, (regSum.get(key) || 0) + votes);
          if (k.joint) {
            const [gov, lg] = clean(c.NAME_ON_BALLOT).split(/\s*&\s*/);
            b.add({ y, o: 'x', office: 'GOVERNOR', name: gov, party: PARTY[c.POLITICALPARTYID] || c.PARTY_ABBREV || c.PARTY, votes, writein: isWI(c), src });
            if (lg) b.add({ y, o: 'x', office: 'LIEUTENANT GOVERNOR', name: lg, party: PARTY[c.POLITICALPARTYID] || c.PARTY_ABBREV || c.PARTY, votes, writein: isWI(c), src });
          } else b.add({ y, o: k.o, office: k.office, d, sp, mag: +race.NumofSeats || 1, name: clean(c.NAME_ON_BALLOT), party: PARTY[c.POLITICALPARTYID] || c.PARTY_ABBREV || c.PARTY, votes, writein: isWI(c), src });
        }
      }
      // a legislative district's own summary (the county regions of statewide offices repeat the statewide totals in 2016-2022)
      if (reg.MAP_JURISDICTION_TYPE === 'District') for (const race of arr((reg.RegionSummary || {}).Race)) for (const c of arr(race.Candidates.Candidate)) {
        const key = race.OFFICE_TITLE.trim() + '|' + clean(c.NAME_ON_BALLOT);
        checks.push({ what: `${y} ${race.OFFICE_TITLE} ${reg.MAP_JURISDICTION_NAME}: ${clean(c.NAME_ON_BALLOT)}`, ours: regSum.get(key) || 0, official: +c.TOTAL });
      }
    }
    for (const race of arr(root.StatewideSummary.Race)) {
      let tot = 0, otot = 0;
      for (const c of arr(race.Candidates.Candidate)) {
        const key = race.OFFICE_TITLE.trim() + '|' + clean(c.NAME_ON_BALLOT);
        checks.push({ what: `${y} ${race.OFFICE_TITLE}: ${clean(c.NAME_ON_BALLOT)}`, ours: ours.get(key) || 0, official: +c.TOTAL });
        tot += +c.TOTAL; otot += ours.get(key) || 0; ours.delete(key);
      }
      checks.push({ what: `${y} ${race.OFFICE_TITLE}: contest total`, ours: otot, official: tot });
    }
    for (const [key, v2] of ours) checks.push({ what: `${y} ${key}: in county rows but not in the statewide summary`, ours: v2, official: 0 });
  }
}

write(ST, { authority: 'Indiana Election Division', sources, contests: b.contests(), checks });
