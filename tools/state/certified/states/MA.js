'use strict';
// Massachusetts: Secretary of the Commonwealth, Elections Division (PD43+ electionstats.state.ma.us, the Secretary's
// "Certified Election Results"). One CSV per contest with city/town rows and a TOTALS row. Contests are listed on the
// PD43+ search page per year and office; special elections are kept only when held on the November general election date.
// Checks: each candidate / All Others column summed over the towns against the CSV's own TOTALS row, and against the vote
// counts the search page states for the contest.
const { get, text, csv, builder, write, num } = require('../lib');
const st = 'MA';
const H = 'https://electionstats.state.ma.us';
const GENERAL = { 2016: '2016-11-08', 2018: '2018-11-06', 2020: '2020-11-03', 2022: '2022-11-08', 2024: '2024-11-05', 2026: '2026-11-03' };
const OFFICES = [[3, 'x'], [12, 'x'], [45, 'x'], [53, 'x'], [90, 'x'], [9, 'u'], [8, 'l']]; // Governor, AG, SoC, Treasurer, Auditor, Senate, House
const key = n => String(n).toUpperCase().replace(/[^A-Z]/g, '');
const b = builder(st), checks = [], sources = {}, skipped = [];
const sp = s => String(s == null ? '' : s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#039;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

for (const [y, gdate] of Object.entries(GENERAL)) {
  for (const [oid, o] of OFFICES) {
    const surl = `${H}/elections/search/year_from:${y}/year_to:${y}/office_id:${oid}/stage:General`;
    const page = text(get(st, surl, `search-${y}-${oid}.html`));
    for (const part of page.split(/<tr id="election-id-/).slice(1)) {
      const id = part.match(/^(\d+)/)[1];
      const [yr, office, district, stage] = [...part.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].slice(0, 4).map(m => sp(m[1]));
      if (yr !== y) throw new Error(`${id}: year ${yr}`);
      let special = false;
      if (stage === 'Special General Election') {
        const v = text(get(st, `${H}/elections/view/${id}/`, `view-${id}.html`));
        const date = (v.match(new RegExp(`election_data\\[${id}\\] = \\{Election:\\{[^}]*"date":"([\\d-]+)"`)) || [])[1];
        if (!date) throw new Error(`${id}: no date on view page`);
        if (date !== gdate) { skipped.push(`${y} ${office} ${district} special ${date}`); continue; }
        special = true;
      } else if (stage !== 'General Election') throw new Error(`${id}: stage ${stage}`);
      // the search page's own figures for this contest: [name, votes] per candidate and "All Others"
      const stated = [...part.matchAll(/<tr class="[^"]*">\s*<td class="candidate">([\s\S]*?)<\/td>\s*<td class="number">([\d,]+)<\/td>/g)]
        .map(m => { const nm = m[1].match(/<div class="name">([\s\S]*?)<\/div>/); return [nm ? sp(nm[1]) : sp(m[1]), num(m[2])]; })
        .filter(([n]) => !/^(Blanks|Total Votes Cast)$/i.test(n));

      const url = `${H}/elections/download/${id}/precincts_include:0/`, label = `PD43+ ${y} ${office} ${special ? 'Special General' : 'General'} Election${o === 'x' ? '' : ' ' + district} (CSV, by city/town)`;
      const src = { url, label };
      (sources[y] ||= []).push({ label, url });
      const r = csv(text(get(st, url, `${id}.csv`))).filter(x => x.some(v => sp(v)));
      const head = r[0].map(sp), party = r[1].map(sp);
      if (head[0] !== 'City/Town') throw new Error(`${id}: header ${head}`);
      const cols = []; // [index, name, party, writein]
      head.forEach((h, i) => {
        if (i < 3 || /^(Blanks|Total Votes Cast)$/i.test(h)) return;
        cols.push([i, h, /^Unenrolled$/i.test(party[i]) ? 'NO PARTY' : party[i] || '', /^All Others$/i.test(h)]);
      });
      const total = r.find(x => sp(x[0]) === 'TOTALS'); if (!total) throw new Error(`${id}: no TOTALS row`);
      const sum = cols.map(() => 0);
      const off = office.toUpperCase(), d = o === 'x' ? null : district;
      for (const x of r.slice(2)) {
        if (sp(x[0]) === 'TOTALS') continue;
        cols.forEach(([i, name, p, wi], k) => {
          const v = num(x[i]); sum[k] += v;
          // a joint Governor / Lt. Governor ticket ("Healey and Driscoll") is the Governor contest; Lt. Gov. not listed apart
          b.add({ y: +y, o, office: off, d, sp: special, name: o === 'x' && /^GOVERNOR$/.test(off) ? name.replace(/ and .*$/, '') : name, party: p, votes: v, writein: wi, src });
        });
      }
      cols.forEach(([i, name], k) => {
        checks.push({ what: `${y} ${office} ${district || ''} ${name}: towns vs TOTALS row`, ours: sum[k], official: num(total[i]) });
        // the search page writes some names in different case ("McGonagle" / "Mcgonagle") and omits an All Others row of 0
        const s = stated.find(([n]) => key(n) === key(name));
        if (!s && /^All Others$/i.test(name)) return;
        checks.push({ what: `${y} ${office} ${district || ''} ${name}: towns vs search page`, ours: sum[k], official: s ? s[1] : null });
      });
      checks.push({ what: `${y} ${office} ${district || ''}: number of candidates on the search page`, ours: cols.filter(c => !c[3]).length, official: stated.filter(([n]) => !/^All Others$/i.test(n)).length });
    }
  }
}
for (const s of skipped) console.error('special not on the general election date, left out: ' + s);

write(st, { authority: 'Secretary of the Commonwealth of Massachusetts, Elections Division', sources, contests: b.contests(), checks });
