'use strict';
// Illinois: Illinois State Board of Elections, Election Vote Totals (elections.il.gov/electionoperations/
// ElectionVoteTotals.aspx). Every contest on every tab (Federal / Statewide, Senate, Representative districts, Judicial) of
// every 2016-2026 election the Board lists ships, with the candidate totals the page prints: generals, general primaries
// (one contest per party, from each candidate's party) and the 2026 elections. The odd-year consolidated elections
// (2019, 2021, 2023, 2025) are listed but their pages carry no contests.
// Checks: every page's rows summed against its own "Vote Totals" row; and for the 2016-2024 generals' legislative and
// statewide executive contests, the Board's precinct-level "Download Results" CSV summed per candidate against the page.
// The Governor and President contests print the head of the ticket only; the running mate is not in the Board's files.
const { get, text, csv, num, builder, write } = require('../lib');
const ST = 'IL';
const SITE = 'https://www.elections.il.gov';
// election ids and names as the Board's election list prints them
const ELECTIONS = [[50, '2016 GENERAL PRIMARY'], [51, '2016 GENERAL ELECTION'], [53, '2018 GENERAL PRIMARY'], [54, '2018 GENERAL ELECTION'],
  [55, '2019 CONSOLIDATED ELECTION'], [56, '2020 GENERAL PRIMARY'], [58, '2020 GENERAL ELECTION'], [59, '2021 CONSOLIDATED ELECTION'],
  [61, '2022 GENERAL PRIMARY'], [62, '2022 GENERAL ELECTION'], [64, '2023 CONSOLIDATED ELECTION'], [65, '2024 GENERAL PRIMARY'],
  [66, '2024 GENERAL ELECTION'], [68, '2025 CONSOLIDATED ELECTION'], [69, '2026 GENERAL PRIMARY'], [71, '2026 GENERAL ELECTION']];
const EXEC = ['GOVERNOR AND LIEUTENANT GOVERNOR', 'ATTORNEY GENERAL', 'SECRETARY OF STATE', 'COMPTROLLER', 'TREASURER'];
const unesc = s => s.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();

function contestOf(name, judicialTab) {
  let m;
  if ((m = name.match(/^(\d+)(?:ST|ND|RD|TH) (SENATE|REPRESENTATIVE)$/))) return { o: m[2] === 'SENATE' ? 'u' : 'l', office: m[2] === 'SENATE' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: m[1] };
  if ((m = name.match(/^(\d+)(?:ST|ND|RD|TH) CONGRESS$/))) return { o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: m[1] };
  if (/^PRESIDENT( AND VICE PRESIDENT)?$/.test(name)) return { o: 'f', office: 'PRESIDENT' };
  if (name === 'UNITED STATES SENATOR') return { o: 'f', office: name };
  if (name === 'GOVERNOR AND LIEUTENANT GOVERNOR') return { o: 'x', office: 'GOVERNOR' };
  if (EXEC.includes(name)) return { o: 'x', office: name };
  if (judicialTab) return { o: 'c', office: name };
  throw new Error('unknown contest title ' + name);
}
// one vote-totals page -> [{ name, csv, cands: [{ name, party, votes }], total }]
function blocks(html) {
  const out = [];
  for (const part of html.split('class="gridview-title-bar"').slice(1)) {
    const title = (part.match(/<asp:Label[^>]*>([^<]+)<\/asp:Label>/) || [])[1];
    const link = (part.match(/href="(\\Downloads\\[^"]+\.csv)"/) || [])[1];
    if (!title) continue;
    const cands = []; let total = null;
    for (const tr of part.split(/<tr[\s>]/).slice(1)) {
      const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => unesc(x[1].replace(/<[^>]+>/g, '')));
      if (td.length < 3 || td[0] === 'Candidate') continue;
      if (td[0] === 'Vote Totals') total = num(td[2]);
      else cands.push({ name: td[0], party: td[1], votes: num(td[2]) });
    }
    out.push({ name: unesc(title).replace(/\s+/g, ' '), csv: link && SITE + link.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/'), cands, total });
  }
  return out;
}

// the precinct CSV of a contest summed per candidate (write-in and under/over lines left out)
const key = s => s.toUpperCase().replace(/\s+/g, ' ').trim();
function csvSums(url, onPage, title) {
  const rows = csv(text(get(ST, url)));
  const h = rows[0], ix = k => h.indexOf(k);
  const ours = new Map(), unit = new Map();
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const name = r[ix('CandidateName')].trim();
    if (r[ix('EISCandidateID')] === '0' || /^(Under|Over) Votes$/i.test(name)) continue;
    const v = num(r[ix('VoteCount')]), p = onPage.get(key(name));
    if (/^write-?ins?$/i.test(name) || (p && !p.party)) continue;
    // a candidate's line per jurisdiction + precinct: the 2020 115th Representative file repeats Jefferson County's Ian Peak
    // lines under a second party label ("LIBERTARIAN" / "LIBERTARIAN PARTY") with the same votes
    const u = [r[ix('JurisName')], r[ix('PrecinctName')], key(name)].join('|');
    if (unit.has(u)) { if (unit.get(u) !== v) throw new Error(`${title}: ${u} reported twice with different votes`); continue; }
    unit.set(u, v);
    ours.set(key(name), (ours.get(key(name)) || 0) + v);
  }
  return ours;
}

const b = builder(ST), checks = [], sources = {};
for (const [id, el] of ELECTIONS) {
  const y = el.slice(0, 4), Y = +y, general = / GENERAL ELECTION$/.test(el), primary = / PRIMARY$/.test(el);
  const pre = general && Y <= 2024 ? `${y}_totals` : `${id}_landing`; // the 2016-2024 general pages were saved under their year
  const landing = `${SITE}/electionoperations/ElectionVoteTotals.aspx?ID=${id}`;
  const first = text(get(ST, landing, `${pre}.html`));
  const tabs = [...new Set([...first.matchAll(/href="(ElectionVoteTotals\.aspx\?ID=[^"]+&amp;OfficeType=[^"]+)"[^>]*>([\s\S]{0,80}?)<\/a>/g)].map(m => unesc(m[1]) + '\t' + m[2].replace(/<[^>]+>/g, '').trim()))];
  const pages = [[first, false], ...tabs.map((t, i) => { const [href, label] = t.split('\t'); return [text(get(ST, `${SITE}/electionoperations/${href}`, `${pre === `${y}_totals` ? pre + '_tab' : pre.replace('landing', 'tab')}${i}.html`)), /Judicial/i.test(label)]; })];
  const seen = new Map();
  for (const [html, jud] of pages) for (const bl of blocks(html)) if (!seen.has(bl.name)) seen.set(bl.name, { ...bl, jud });
  if (!seen.size) continue; // consolidated elections: listed, no contests on the pages
  (sources[y] = sources[y] || []).push({ label: `Illinois State Board of Elections, ${el} vote totals`, url: landing });
  for (const bl of seen.values()) {
    const c = contestOf(bl.name, bl.jud);
    const src = { url: landing, label: `Illinois State Board of Elections, ${el} vote totals: ${bl.name}` };
    let named = 0, listedWriteIns = 0;
    for (const x of bl.cands) {
      if (!x.party) { if (primary) throw new Error(`${el} ${bl.name}: ${x.name} without a party in a primary`); listedWriteIns += x.votes; continue; }
      named += x.votes;
      b.add({ y: Y, el, o: c.o, office: c.office, d: c.d || null, primary: primary ? x.party : null, name: x.name, party: x.party, votes: x.votes, src });
    }
    // general: write-ins = Vote Totals less the named candidates (the page's party-less lines are named write-ins)
    if (!primary && bl.total != null && bl.total - named > 0) b.add({ y: Y, el, o: c.o, office: c.office, d: c.d || null, name: 'WRITE-IN', votes: bl.total - named, writein: true, src });
    if (bl.total != null) checks.push({ what: `${y} ${el} ${bl.name}: listed lines summed = Vote Totals`, ours: named + listedWriteIns, official: bl.total });
    // precinct CSV against the page (the 2016-2024 generals' legislative and statewide executive contests)
    if (!(general && Y <= 2024 && 'ulx'.includes(c.o) && bl.csv)) continue;
    sources[y].push({ label: `Illinois State Board of Elections, ${el}, ${bl.name} (precinct results)`, url: bl.csv });
    const onPage = new Map(bl.cands.map(x => [key(x.name), x]));
    const ours = csvSums(bl.csv, onPage, bl.name);
    for (const x of bl.cands) {
      if (!x.party) continue;
      checks.push({ what: `${y} ${bl.name}: ${x.name} (precinct file)`, ours: ours.get(key(x.name)) || 0, official: x.votes });
      ours.delete(key(x.name));
    }
    for (const [n, v] of ours) checks.push({ what: `${y} ${bl.name}: ${n} in the precinct file but not on the vote-totals page`, ours: v, official: 0 });
  }
}

write(ST, { authority: 'Illinois State Board of Elections', sources, contests: b.contests(), checks });
