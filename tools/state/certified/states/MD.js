'use strict';
// Maryland: State Board of Elections. Votes from the official election-data CSVs (2018: the per-county files, because the
// 2018 legislative-district file holds election-day votes only; 2022/2026: the legislative-district breakdown, all vote
// types). Checks: every candidate's total and the contest total on the official results pages for each office/district.
const fs = require('fs');
const { get, csv, builder, write, num } = require('../lib');
// files are UTF-8 or Windows-1252 (2018 county CSVs, 2022 results pages)
const text = f => { const b = fs.readFileSync(f); let s; try { s = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { s = b.toString('latin1'); } return s.replace(/^\uFEFF/, ''); };
const st = 'MD';
const OFFICES = [ // [CSV office name, our office, o]
  ['Governor / Lt. Governor', 'GOVERNOR', 'x'], ['Comptroller', 'COMPTROLLER', 'x'], ['Attorney General', 'ATTORNEY GENERAL', 'x'],
  ['State Senator', 'STATE SENATOR', 'u'], ['House of Delegates', 'HOUSE OF DELEGATES', 'l'],
];
const Y = {
  2018: { data: 'https://elections.maryland.gov/elections/archive/2018/election_data/', res: 'https://elections.maryland.gov/elections/archive/2018/results/general/',
    pages: ['gen_results_2018_2_003-', 'gen_results_2018_2_005-', 'gen_results_2018_2_006-', 'gen_results_2018_2_015X', 'gen_results_2018_2_016X'] },
  2022: { data: 'https://elections.maryland.gov/elections/archive/2022/election_data/', res: 'https://elections.maryland.gov/elections/archive/2022/general_results/',
    file: 'GG22_LegislativeBreakDown.csv', pages: ['gen_results_2022_1', 'gen_results_2022_2', 'gen_results_2022_3', 'gen_results_2022_6', 'gen_results_2022_7'] },
  2026: { data: 'https://elections.maryland.gov/elections/2026/election_data/', res: 'https://elections.maryland.gov/elections/2026/general_results/',
    file: 'GG26_LegislativeBreakDown.csv', pages: ['gen_results_2026_1', 'gen_results_2026_2', 'gen_results_2026_3', 'gen_results_2026_5', 'gen_results_2026_6'] },
};
const b = builder(st), checks = [], sources = {};
const sp = s => String(s || '').replace(/\s+/g, ' ').trim();
const dist = d => sp(d).replace(/^0+(?=\d)/, '');                  // "01A" -> "1A"
// matching key for a name on the results page and in the CSV: the page adds residence / write-in notes in parentheses
// and nickname quotes the CSV leaves out; tickets "Wes Moore and Aruna Miller" -> the governor
const nameKey = n => sp(String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\([^)]*\)/g, ' ').replace(/ AND .*$/, '').replace(/\uFFFD/g, '?').replace(/[^A-Z? ]+/g, ' '));
// the 2022 pages print one name with a replacement character ("Pe\uFFFDa-Melnyk"): that character matches any one letter
const lookup = (m, k) => m.has(k) ? m.get(k) : !k.includes('?') ? null : (([...m].find(([n]) => new RegExp('^' + k.replace(/[.*+()[\]\\^$]/g, '\\$&').replace(/\?/g, '[A-Z]') + '$').test(n)) || [])[1] ?? null);
const html = s => sp(s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&ntilde;?/g, 'ñ').replace(/&#39;|&rsquo;/g, "'"));

// official results page: contests in order, each { d, mag, rows: [[name, total]], total }
function resultsPage(f) {
  const t = text(f), out = []; let cur = null, d = null, mag = null;
  for (const m of t.matchAll(/<h([234])[^>]*>([\s\S]*?)<\/h\1>|<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    if (m[2] != null) {
      const s = html(m[2]); const dm = s.match(/District\s+(\S+)/i), vm = s.match(/Vote for (?:up to )?(\d+)/i);
      if (dm) d = dm[1]; if (vm) { mag = +vm[1]; cur = { d, mag, rows: [], total: null }; out.push(cur); }
      continue;
    }
    const cells = [...m[3].matchAll(/<t([hd])[^>]*>([\s\S]*?)<\/t\1>/gi)].map(x => html(x[2]));
    if (!cells.length || !cur || /^name$/i.test(cells[0])) continue;
    const tot = num(cells[cells.length - 2]);
    if (/^totals?$/i.test(cells[0])) cur.total = tot; else cur.rows.push([cells[0], tot]);
  }
  return out;
}

for (const [y, P] of Object.entries(Y)) {
  const sum = new Map(); // contest key -> Map(name -> votes), every row we add, write-ins included
  const add = (office, o, d, row) => {
    const src = row.src, name = o === 'x' ? sp(row.name).replace(/ and .*$/i, '') : sp(row.name);
    b.add({ y: +y, o, office, d: o === 'x' ? null : d, mag: row.mag, name, party: row.party, votes: row.votes, writein: row.writein, src });
    const k = office + '|' + (o === 'x' ? '' : d); if (!sum.has(k)) sum.set(k, new Map());
    const m = sum.get(k), nk = nameKey(name); m.set(nk, (m.get(nk) || 0) + num(row.votes));
  };
  // vote for N per contest, from the official results pages
  const pages = P.pages.map((p, i) => ({ office: OFFICES[i], url: P.res + p + '.html' })).map(x => ({ ...x, contests: resultsPage(get(st, x.url, `${y}-${x.url.split('/').pop()}`)) }));
  const magOf = (office, d) => { const pg = pages.find(x => x.office[1] === office); const c = pg.contests.find(c => office === pg.office[1] && (pg.office[2] === 'x' || c.d === d)); return c ? c.mag : 1; };
  sources[y] = [];
  if (+y === 2018) {
    const idx = get(st, P.data + 'index.html', '2018-data-index.html');
    const files = [...text(idx).matchAll(/href=['"]([^'"]+_County_2018_General\.csv)['"]/g)].map(m => m[1]);
    if (files.length !== 24) throw new Error('2018: expected 24 county files, found ' + files.length);
    for (const fn of files) {
      const url = P.data + fn, src = { url, label: `2018 Gubernatorial General Election - ${fn.replace(/_County_2018_General\.csv/, '').replace(/_/g, ' ')} county results (CSV)` };
      sources[y].push({ label: src.label, url });
      const r = csv(text(get(st, url))), h = r[0].map(sp), I = n => { const i = h.indexOf(n); if (i < 0) throw new Error(fn + ' no column ' + n); return i; };
      for (const x of r.slice(1)) {
        const of = OFFICES.find(o => o[0] === sp(x[I('Office Name')])); if (!of) continue;
        const d = dist(x[I('Office District')]);
        add(of[1], of[2], d, { name: x[I('Candidate Name')], party: x[I('Party')], votes: x[I('Total Votes')], writein: sp(x[I('Write-In?')]) === 'Y', mag: magOf(of[1], d), src });
      }
    }
  } else {
    const url = P.data + P.file, src = { url, label: `${y} Gubernatorial General Election - results by legislative district (CSV)` };
    sources[y].push({ label: src.label, url });
    const r = csv(text(get(st, url))), h = r[0].map(sp), I = n => { const i = h.indexOf(n); if (i < 0) throw new Error(P.file + ' no column ' + n); return i; };
    const ld = h.map((c, i) => /^Legislative District /.test(c) ? i : -1).filter(i => i >= 0);
    for (const x of r.slice(1)) {
      const of = OFFICES.find(o => o[0] === sp(x[I('Office Name')])); if (!of) continue;
      if (sp(x[I('County')]) !== '00') throw new Error(`${y} ${of[1]}: county row ${x[I('County')]}`);
      if (sp(x[I('Vote Type (FOR=1,AGAINST=2)')]) !== '1') throw new Error(`${y} ${of[1]}: vote type ${x[0]}`);
      const d = dist(x[I('Office District')]);
      const votes = ld.reduce((a, i) => a + (sp(x[i]) === '' ? 0 : num(x[i])), 0);
      add(of[1], of[2], d, { name: x[I('Candidate Name')], party: x[I('Party')], votes, writein: sp(x[I('Write-In?')]) === 'Y', mag: magOf(of[1], d), src });
    }
  }
  // checks: every row and the Totals row of every contest on the official results pages
  for (const pg of pages) {
    const [, office, o] = pg.office;
    sources[y].push({ label: `Official ${y} Gubernatorial General Election results for ${pg.office[0]}`, url: pg.url });
    for (const c of pg.contests) {
      const k = office + '|' + (o === 'x' ? '' : c.d), ours = sum.get(k);
      if (!ours) { checks.push({ what: `${y} ${office} ${c.d || ''}: contest on results page missing from data`, ours: 0, official: c.total ?? 1 }); continue; }
      for (const [n, v] of c.rows) checks.push({ what: `${y} ${office} ${c.d || ''} ${n}`, ours: lookup(ours, nameKey(n)), official: v });
      const all = [...ours.values()].reduce((a, v) => a + v, 0);
      if (c.total != null) checks.push({ what: `${y} ${office} ${c.d || ''} contest total`, ours: all, official: c.total });
      else checks.push({ what: `${y} ${office} ${c.d || ''} all rows on the page`, ours: all, official: c.rows.reduce((a, r) => a + r[1], 0) });
      if (ours.size !== c.rows.length) checks.push({ what: `${y} ${office} ${c.d || ''} number of candidate rows`, ours: ours.size, official: c.rows.length });
    }
    const listed = new Set(pg.contests.map(c => office + '|' + (o === 'x' ? '' : c.d)));
    for (const k of sum.keys()) if (k.startsWith(office + '|') && !listed.has(k)) checks.push({ what: `${y} ${k}: contest in data missing from results page`, ours: 1, official: 0 });
  }
}

write(st, { authority: 'Maryland State Board of Elections', sources, contests: b.contests(), checks });
