'use strict';
// South Carolina: State Election Commission, statewide Clarity ENR (enr-scvotes.org) detail XML, county level.
// Every candidate line is summed from its county rows and checked against the totalVotes the same official file states
// for that line. Recounts are published by the SEC as separate elections; a recounted contest is taken from the recount
// file (which replaces the canvass numbers for that contest) and checked the same way.
const fs = require('fs');
const { get, unzip, num, builder, write } = require('../lib');
const ST = 'SC';
const b = builder(ST), checks = [], sources = {};
const ENR = 'https://www.enr-scvotes.org/SC/';

const YEARS = [
  [2016, '64658/316617', null],
  [2018, '92124/242328', null],
  [2020, '106502/277849', '107183/271258'],
  [2022, '115412/313728', '116259/313727'],
  [2024, '122436/359624', '122917/355190'],
  [2026, '127300/386661', '127592/386752'],
];
const EXEC = /^(Secretary of State|State Treasurer|Attorney General|Comptroller General|State Superintendent of Education|Commissioner of Agriculture)$/i;
function contest(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  let m = t.match(/^State Senate,? District (\d+)(.*)$/i); if (m) return { o: 'u', office: 'STATE SENATE', d: m[1], sp: /unexpired|special/i.test(m[2]) };
  m = t.match(/^State House of Representatives,? District (\d+)(.*)$/i); if (m) return { o: 'l', office: 'STATE HOUSE OF REPRESENTATIVES', d: m[1], sp: /unexpired|special/i.test(m[2]) };
  if (/^Governor and Lieutenant Governor$/i.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, sp: false }; // joint ticket, listed only as a pair
  if (EXEC.test(t)) return { o: 'x', office: t.toUpperCase(), d: null, sp: false };
  return null;
}
const attr = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'") : null; };

// contests of one detail.xml: { key, text, c, mag, lines: [{ name, party, wi, sum, stated }] }
function parse(file) {
  const t = fs.readFileSync(file, 'utf8'), out = [];
  for (const blk of t.split('<Contest ').slice(1)) {
    const text = attr(blk, 'text'), c = contest(text); if (!c) continue;
    const lines = blk.split('<Choice ').slice(1).map(ch => {
      const raw = attr(ch, 'text').trim(), party = attr(ch, 'party') || '';
      const name = raw.replace(new RegExp(`^${party}\\s+`), '').replace(/\s+/g, ' ').trim();
      const sum = [...ch.matchAll(/<County name="[^"]*" votes="(\d+)"/g)].reduce((a, m) => a + Number(m[1]), 0);
      return { name, party, wi: /^Write-?In$/i.test(name), sum, stated: num(attr(ch, 'totalVotes')) };
    });
    out.push({ key: [c.o, c.d, c.sp, c.office].join('|'), text: text.replace(/\s+/g, ' ').trim(), c, mag: Number(attr(blk, 'voteFor')) || 1, lines });
  }
  return out;
}

for (const [y, main, recount] of YEARS) {
  const url = `${ENR}${main.split('/')[0]}/${main.split('/')[1]}/reports/detailxml.zip`;
  sources[y] = [{ label: `SC Election Commission, ${y} Statewide General Election, official results (detail XML)`, url }];
  const cs = parse(unzip(get(ST, url, `${y}_detailxml.zip`))[0]);
  const srcMain = { url, label: sources[y][0].label };
  const use = new Map(cs.map(x => [x.key, { ...x, src: srcMain }]));
  if (recount) {
    const rurl = `${ENR}${recount}/reports/detailxml.zip`;
    const rlabel = `SC Election Commission, ${y} Statewide General Election recount, official results (detail XML)`;
    sources[y].push({ label: rlabel, url: rurl });
    for (const x of parse(unzip(get(ST, rurl, `${y}_recount_detailxml.zip`))[0])) {
      if (!use.has(x.key)) throw new Error(`${y} recount contest not in the canvass: ${x.text}`);
      use.set(x.key, { ...x, src: { url: rurl, label: rlabel } });
    }
  }
  for (const x of use.values()) {
    // a candidate on several party lines (fusion): one name, summed, party of the line with the most votes (added first)
    for (const l of [...x.lines].sort((a, z) => z.sum - a.sum)) {
      b.add({ y, ...x.c, mag: x.mag, name: l.name, party: l.wi ? '' : l.party, votes: l.sum, writein: l.wi, src: x.src });
      checks.push({ what: `${y} ${x.text} ${l.party} ${l.name}${x.src === srcMain ? '' : ' (recount)'}`, ours: l.sum, official: l.stated });
    }
  }
}

write(ST, { authority: 'South Carolina Election Commission', sources, contests: b.contests(), checks });
