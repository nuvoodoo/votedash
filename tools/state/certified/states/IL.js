'use strict';
// Illinois: Illinois State Board of Elections, Election Vote Totals (elections.il.gov). Each contest has a precinct-level
// "Download Results" CSV; contests are summed from those. Every candidate total and every contest's "Vote Totals" row on
// the Board's vote-totals pages (Federal/Statewide, Senate and House tabs) is the check.
// 2026 is left out: the 2026 general election is not on the Board's vote-totals site yet.
const { get, text, csv, num, builder, write } = require('../lib');
const ST = 'IL';
const SITE = 'https://www.elections.il.gov';
const IDS = { 2016: 51, 2018: 54, 2020: 58, 2022: 62, 2024: 66 };
const EXEC = ['GOVERNOR AND LIEUTENANT GOVERNOR', 'ATTORNEY GENERAL', 'SECRETARY OF STATE', 'COMPTROLLER', 'TREASURER'];
const unesc = s => s.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();

function contestOf(name, y) {
  const m = name.match(/^(\d+)(?:ST|ND|RD|TH) (SENATE|REPRESENTATIVE)$/);
  if (m) return { o: m[2] === 'SENATE' ? 'u' : 'l', office: m[2] === 'SENATE' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: m[1] };
  if (EXEC.includes(name)) return { o: 'x', office: name, d: null };
  return null;
}
// one vote-totals page -> [{ name, csv, cands: [{ name, party, votes }], total }]
function blocks(html) {
  const out = [];
  for (const part of html.split('class="gridview-title-bar"').slice(1)) {
    const title = (part.match(/<asp:Label[^>]*>([^<]+)<\/asp:Label>/) || [])[1];
    const link = (part.match(/href="(\\Downloads\\[^"]+\.csv)"/) || [])[1];
    if (!title || !link) continue;
    const cands = []; let total = null;
    for (const tr of part.split(/<tr[\s>]/).slice(1)) {
      const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => unesc(x[1].replace(/<[^>]+>/g, '')));
      if (td.length < 3) continue;
      if (td[0] === 'Vote Totals') total = num(td[2]);
      else cands.push({ name: td[0], party: td[1], votes: num(td[2]) });
    }
    out.push({ name: unesc(title), csv: SITE + link.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/'), cands, total });
  }
  return out;
}

const b = builder(ST), checks = [], sources = {};
let Y;
function add(c, nm, party, v, writein, src) {
  if (c.office === 'GOVERNOR AND LIEUTENANT GOVERNOR') {
    const [gov, lg] = writein ? [nm] : nm.split(/\s*(?:&|\/|\band\b)\s*/i);
    b.add({ y: Y, o: 'x', office: 'GOVERNOR', name: gov, party, votes: v, writein, src });
    if (lg) b.add({ y: Y, o: 'x', office: 'LIEUTENANT GOVERNOR', name: lg, party, votes: v, writein, src });
  } else b.add({ y: Y, o: c.o, office: c.office, d: c.d, name: nm, party, votes: v, writein, src });
}
for (const [y, id] of Object.entries(IDS)) {
  Y = +y;
  const landing = `${SITE}/electionoperations/ElectionVoteTotals.aspx?ID=${id}`;
  const first = text(get(ST, landing, `${y}_totals.html`));
  const tabs = [...new Set([...first.matchAll(/href="(ElectionVoteTotals\.aspx\?ID=[^"]+&amp;OfficeType=[^"]+)"/g)].map(m => unesc(m[1])))];
  const seen = new Map();
  const pages = [first, ...tabs.map((t, i) => text(get(ST, `${SITE}/electionoperations/${t}`, `${y}_totals_tab${i}.html`)))];
  for (const html of pages) for (const bl of blocks(html)) if (contestOf(bl.name, Y) && !seen.has(bl.name)) seen.set(bl.name, bl);
  sources[y] = [{ label: `Illinois State Board of Elections, ${y} General Election vote totals`, url: landing }];
  for (const bl of seen.values()) {
    const c = contestOf(bl.name, Y);
    const src = { url: bl.csv, label: `Illinois State Board of Elections, ${y} General Election, ${bl.name} (precinct results)` };
    sources[y].push({ label: src.label, url: bl.csv });
    const rows = csv(text(get(ST, bl.csv)));
    const h = rows[0], ix = k => h.indexOf(k);
    // The page gives each candidate's party; a candidate it lists without one is a qualified write-in. The precinct files
    // leave the party blank in some jurisdictions and spell it several ways, and report write-ins as one "Write-In" line.
    const key = s => s.toUpperCase().replace(/\s+/g, ' ').trim();
    const onPage = new Map(bl.cands.map(x => [key(x.name), x]));
    const ours = new Map(); // candidate (upper-cased) -> summed precinct votes, write-ins excluded
    const unit = new Map(); // a candidate's line per jurisdiction + precinct: the 2020 115th Representative file repeats
    // Jefferson County's Ian Peak lines under a second party label ("LIBERTARIAN" / "LIBERTARIAN PARTY") with the same votes
    for (const r of rows.slice(1)) {
      if (r.length < h.length) continue;
      const name = r[ix('CandidateName')].trim();
      if (r[ix('EISCandidateID')] === '0' || /^(Under|Over) Votes$/i.test(name)) continue; // under/over votes are not candidates
      const v = num(r[ix('VoteCount')]), p = onPage.get(key(name));
      if (!/^write-?ins?$/i.test(name)) {
        const u = [r[ix('JurisName')], r[ix('PrecinctName')], key(name)].join('|');
        if (unit.has(u)) { if (unit.get(u) !== v) throw new Error(`${bl.name}: ${u} reported twice with different votes`); continue; }
        unit.set(u, v);
      }
      // write-ins (the file's "Write-In" lines and the page's party-less candidates) are not summed: their total comes
      // from the page below, because the precinct files' write-in counts do not agree with the Board's page
      if (/^write-?ins?$/i.test(name) || (p && !p.party)) continue;
      const party = (p && p.party) || r[ix('PartyName')].trim();
      ours.set(key(name), (ours.get(key(name)) || 0) + v);
      add(c, p ? p.name : name, party, v, false, src);
    }
    // every candidate the page lists with a party
    let tot = 0, named = 0;
    for (const x of bl.cands) {
      if (!x.party) continue;
      named += x.votes;
      checks.push({ what: `${y} ${bl.name}: ${x.name}`, ours: ours.get(key(x.name)) || 0, official: x.votes });
      tot += ours.get(key(x.name)) || 0; ours.delete(key(x.name));
    }
    for (const [n, v] of ours) { checks.push({ what: `${y} ${bl.name}: ${n} in the precinct file but not on the vote-totals page`, ours: v, official: 0 }); tot += v; }
    // write-ins = the page's Vote Totals less its named candidates; our candidates + write-ins against Vote Totals
    const w = bl.total - named;
    add(c, 'WRITE-IN', '', w, true, src);
    checks.push({ what: `${y} ${bl.name}: candidates + write-ins = Vote Totals`, ours: tot + w, official: bl.total });
  }
}

write(ST, { authority: 'Illinois State Board of Elections', sources, contests: b.contests(), checks });
