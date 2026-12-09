'use strict';
// Massachusetts: Secretary of the Commonwealth, Elections Division (PD43+ electionstats.state.ma.us, the Secretary's
// "Certified Election Results"). Every contest PD43+ lists for every election date 2016-2026 ships: generals, special
// elections on any date, party primaries and special primaries, federal, statewide, Governor's Council, legislative,
// county offices, party state committee, and every ballot question (statewide, local, county and non-binding district
// questions). PD43+ labels none of its results unofficial.
//
// Contests: the PD43+ search page per election date (/elections/search/.../date:{date}) lists every contest held that day
// with its office, district and stage ("General Election", "Special General Election", "Democratic Primary", "Special
// Republican Primary", ...). One CSV per contest (/elections/download/{id}/precincts_include:0/) with city/town rows, a
// party row and a TOTALS row. Ballot questions: the PD43+ ballot-question search per year, one CSV per question, and the
// question's view page for its date and location (page title "2024 - Winchester - Question 6 ...").
// sp: the stage name says "Special". primary: the party in the stage name. mag: n_seats from the contest's view page for
// the multi-member county bodies (County Commissioner, County Charter Commission, Council of Governments); every other
// PD43+ office here is elected one per district.
// Lieutenant Governor: PD43+ lists the Lt. Gov. separately in primaries only; in the general the Governor CSV carries the
// ticket ("Healey and Driscoll"), so the Lt. Gov. contest repeats the ticket's figures under the running mate's name.
// Checks: each column summed over the towns against the CSV's own TOTALS row; against the figures the search page states
// for the contest (ballot questions: also the view page's yes/no counts); the number of candidates; and, per year, the
// number of contests listed date by date against the year listing.
const fs = require('fs'), path = require('path');
const { RAW, get, text, csv, builder, write, num } = require('../lib');
const st = 'MA';
const H = 'https://electionstats.state.ma.us';
// every election date 2016-2026 in the PD43+ search form's date list
const DATES = '2026-11-03 2026-09-01 2026-03-31 2026-03-03 2026-02-03 2025-06-10 2025-05-13 2025-04-15 2024-11-05 2024-09-03 2024-03-05 2024-02-06 2023-11-07 2023-10-10 2023-05-30 2023-05-02 2022-11-08 2022-09-06 2022-01-11 2021-12-14 2021-11-30 2021-11-02 2021-03-30 2021-03-02 2020-11-03 2020-09-01 2020-06-02 2020-05-19 2020-03-03 2020-02-04 2018-11-06 2018-09-04 2018-04-03 2018-03-06 2018-02-06 2017-12-05 2017-11-07 2017-10-17 2017-10-10 2017-09-19 2017-07-25 2017-06-27 2016-11-08 2016-09-08 2016-05-10 2016-04-12 2016-03-01 2016-02-02'.split(' ');
const OFFICE = {
  'President': 'f', 'U.S. Senate': 'f', 'U.S. House': 'f',
  'Governor': 'x', 'Lieutenant Governor': 'x', 'Attorney General': 'x', 'Secretary of the Commonwealth': 'x', 'Treasurer': 'x', 'Auditor': 'x', "Governor's Council": 'x',
  'State Senate': 'u', 'State Representative': 'l', 'Probate Judge': 'c',
  'District Attorney': 'k', 'Sheriff': 'k', 'Register of Deeds': 'k', 'Register of Probate': 'k', 'County Treasurer': 'k', 'County Commissioner': 'k',
  'County Charter Commission': 'k', 'Council of Governments Executive Committee': 'k', 'Clerk of Courts': 'k', 'Clerk of Superior Court (Civil)': 'k',
  'Clerk of Superior Court (Criminal)': 'k', 'Clerk of Supreme Judicial Court': 'k', 'Party State Committee Man': 'k', 'Party State Committee Woman': 'k',
  'Delegate to the National Convention': 'k', 'Alternate Delegate to the National Convention': 'k',
};
const PARTY_POST = /^(Party State Committee|Delegate|Alternate Delegate)/; // party offices: district in d, no jur
const MULTI = /^(County Commissioner|County Charter Commission|Council of Governments|Delegate|Alternate Delegate)/;
// names compared letters-only and case-blind; tickets are "Harris and Walz" on the search page but "Harris/ Walz" in the CSV
const key = n => String(n).toUpperCase().replace(/\bAND\b|\//g, '').replace(/[^A-Z]/g, '');
const sp = s => String(s == null ? '' : s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#039;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const b = builder(st), checks = [], sources = {}, notes = [], missing = [];
const src0 = (y, label, url) => (sources[y] ||= []).push({ label, url });

// a PD43+ CSV: header row, party row, town rows, TOTALS row. Returns columns and the town sums checked against TOTALS.
function readCsv(file, what, id) {
  const all = csv(text(file)), r = all.filter(x => x.some(v => sp(v)));
  // row 2 is the party row (blank first cell; all blank in primaries); ballot-question CSVs have none
  const head = all[0].map(sp), party = all[1] && !sp(all[1][0]) ? all[1].map(sp) : [];
  if (party.some(p => /\d/.test(p))) throw new Error(`${id}: row 2 is not a party row`);
  if (!/^(City\/Town|County\/City|Locality)$/.test(head[0])) throw new Error(`${id}: header ${head}`);
  const total = r.find(x => sp(x[0]) === 'TOTALS'); if (!total) throw new Error(`${id}: no TOTALS row`);
  const towns = r.slice(1).filter(x => sp(x[0]) && sp(x[0]) !== 'TOTALS');
  const cols = [];
  head.forEach((h, i) => {
    if (i < 3 || /^(Blanks|Total Votes Cast)$/i.test(h)) return;
    // "No Nomination" columns carry "-" in every row: no candidate was on the ballot, not a vote count
    if (/^No Nomination$/i.test(h) && towns.every(x => sp(x[i]) === '-' || sp(x[i]) === '')) return;
    cols.push({ i, name: h, party: /^Unenrolled$/i.test(party[i]) ? 'NO PARTY' : party[i] || '', wi: /^All Others$/i.test(h), sum: 0, rows: [] });
  });
  for (const x of towns) for (const c of cols) { const v = num(x[c.i]); c.sum += v; c.rows.push([sp(x[0]), v]); }
  for (const c of cols) checks.push({ what: `${what} ${c.name}: towns vs TOTALS row`, ours: c.sum, official: num(total[c.i]) });
  return { cols, towns };
}

// ---- candidate contests, election date by election date ----
const listed = {};
const tickets = []; // Governor general contests, for the Lt. Governor
for (const date of DATES) {
  const y = date.slice(0, 4);
  const surl = `${H}/elections/search/year_from:${y}/year_to:${y}/date:${date}`;
  const page = text(get(st, surl, `search-date-${date}.html`));
  if (/first [\d,]+ results \(out of/.test(page)) throw new Error(`${date}: search page capped`);
  const rows = page.split(/<tr id="election-id-/).slice(1);
  if (!rows.length) continue;
  listed[y] = (listed[y] || 0) + rows.length;
  src0(y, `PD43+ contests held ${date} (search page; one CSV per contest)`, surl);
  const seen = new Set();
  for (const part of rows) {
    const id = part.match(/^(\d+)/)[1];
    const [yr, office, district, stage] = [...part.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].slice(0, 4).map(m => sp(m[1]));
    if (yr !== y) throw new Error(`${id}: year ${yr}`);
    const o = OFFICE[office]; if (!o) throw new Error(`${id}: office ${office}`);
    const m = stage.match(/^(Special )?(?:(General Election)|(.+?) Primary)$/); if (!m) throw new Error(`${id}: stage ${stage}`);
    const special = !!m[1], primary = m[3] ? m[3].replace(/^Green-rainbow$/i, 'Green-Rainbow') : null;
    const el = `${date} ${m[1] || ''}${primary ? 'Primary' : 'General Election'}`;
    let d = null, jur = null;
    if (o === 'k' && !PARTY_POST.test(office)) jur = district; else if (district !== 'Statewide') d = district;
    let mag = 1;
    if (MULTI.test(office)) mag = +(text(get(st, `${H}/elections/view/${id}/`, `view-${id}.html`)).match(/"n_seats":"(\d+)"/) || [])[1];
    if (!(mag >= 1)) throw new Error(`${id}: n_seats`);
    const k = [el, office, district, primary].join('|'); if (seen.has(k)) throw new Error(`${id}: duplicate ${k}`); seen.add(k);

    const url = `${H}/elections/download/${id}/precincts_include:0/`;
    const src = { url, label: `PD43+ ${y} ${office}${district !== 'Statewide' ? ' ' + district : ''} ${stage}, ${date} (CSV, by city/town)` };
    const what = `${y} ${office} ${district} ${stage} ${date}`;
    const { cols } = readCsv(get(st, url, `${id}.csv`), what, id);
    const off = office.toUpperCase();
    const gov = office === 'Governor' && !primary;
    for (const c of cols) b.add({ y: +y, el, o, office: off, d, jur, sp: special, primary, mag, name: gov ? c.name.replace(/ and .*$/, '') : c.name, party: c.party, votes: c.sum, writein: c.wi, src });
    if (!cols.length) throw new Error(`${id}: no vote columns`);
    if (gov) tickets.push({ y, el, special, cols, src, date });

    // the search page's own figures for this contest ("No Candidates" rows state none)
    if (/class="no_candidates"/.test(part)) { checks.push({ what: `${what}: candidates (search page says No Candidates)`, ours: cols.filter(c => !c.wi).length, official: 0 }); continue; }
    // one row per candidate (a row never runs past its </tr>; the "... and 9 other candidates" row has no figures)
    const stated = [...part.matchAll(/<tr class="[^"]*">\s*<td class="candidate">((?:(?!<\/tr>)[\s\S])*?)<\/td>\s*<td class="number">([\d,]+)<\/td>/g)]
      .map(x => { const nm = x[1].match(/<div class="name">([\s\S]*?)<\/div>/); return [nm ? sp(nm[1]) : sp(x[1]), num(x[2])]; })
      .filter(([n]) => !/^(Blanks|Total Votes Cast)$/i.test(n));
    for (const c of cols) {
      const s = stated.find(([n]) => key(n) === key(c.name));
      if (!s && c.wi) continue; // the search page leaves out an All Others row of 0
      checks.push({ what: `${what} ${c.name}: towns vs search page`, ours: c.sum, official: s ? s[1] : null });
    }
    checks.push({ what: `${what}: number of candidates on the search page`, ours: cols.filter(c => !c.wi).length, official: stated.filter(([n]) => !/^All Others$/i.test(n)).length });
  }
}
// coverage: the contests listed date by date against the PD43+ listing for the whole year
for (let y = 2016; y <= 2026; y++) {
  const url = `${H}/elections/search/year_from:${y}/year_to:${y}`;
  const p = text(get(st, url, `search-year-${y}.html`));
  const m = p.match(/first [\d,]+ results \(out of ([\d,]+)\)/);
  checks.push({ what: `${y} PD43+ contests listed by election date vs the year listing`, ours: listed[y] || 0, official: m ? num(m[1]) : p.split(/<tr id="election-id-/).length - 1 });
}

// ---- Lieutenant Governor in the general: the Governor ticket's figures under the running mate's name ----
// 2022's Governor CSV names the Governor only ("Maura Healey"); the running mates are on the Secretary's 2022 State
// Election Candidates page (bot-walled: listed in need/MA.json, read from RAW/MA when collected).
const CAND22 = 'https://www.sec.state.ma.us/divisions/elections/research-and-statistics/2022-state-election-candidates.htm';
for (const t of tickets) {
  let mates = t.cols.filter(c => !c.wi).map(c => [c, (c.name.match(/ and (.+)$/) || [])[1]]);
  let src = t.src;
  if (mates.some(([, lg]) => !lg)) {
    const f = path.join(RAW, st, '2022-state-election-candidates.htm');
    if (t.y !== '2022' || !fs.existsSync(f)) { missing.push(`${t.y} Lieutenant Governor general: running mates not named in the Governor CSV`); continue; }
    const page = sp(text(f));
    mates = mates.map(([c]) => { const surname = c.name.split(' ').pop(); const m = page.match(new RegExp(`\\b${surname} and ([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+)*)`)); return [c, m && m[1]]; });
    if (mates.some(([, lg]) => !lg)) { missing.push(`${t.y} Lieutenant Governor general: a running mate not found on the candidates page`); continue; }
    src0(t.y, 'Secretary of the Commonwealth, 2022 State Election Candidates (Governor / Lieutenant Governor tickets)', CAND22);
  }
  for (const [c, lg] of mates) b.add({ y: +t.y, el: t.el, o: 'x', office: 'LIEUTENANT GOVERNOR', sp: t.special, name: lg, party: c.party, votes: c.sum, src });
  const wi = t.cols.find(c => c.wi); if (wi) b.add({ y: +t.y, el: t.el, o: 'x', office: 'LIEUTENANT GOVERNOR', sp: t.special, name: 'All Others', votes: wi.sum, writein: true, src });
}

// ---- ballot questions ----
const GENERAL_DATES = new Set(DATES.filter(d => /-11-/.test(d)));
const odd = {};
for (let y = 2016; y <= 2026; y++) {
  const surl = `${H}/ballot_questions/search/year_from:${y}/year_to:${y}`;
  const page = text(get(st, surl, `bqsearch-${y}.html`));
  if (/first [\d,]+ results \(out of/.test(page)) throw new Error(`${y}: ballot question search capped`);
  const rows = page.split(/<tr id="bq-id-/).slice(1);
  if (!rows.length) continue;
  src0(y, `PD43+ ballot questions ${y} (search page; one CSV per question)`, surl);
  const seen = new Set();
  for (const part of rows) {
    const id = part.match(/^(\d+)/)[1];
    const vurl = `${H}/ballot_questions/view/${id}/`, v = text(get(st, vurl, `bqview-${id}.html`));
    const E = JSON.parse(v.match(new RegExp(`\\[${id}\\] = \\{Election:(\\{[\\s\\S]*?\\})\\};`))[1]);
    const title = sp((v.match(/<title>([\s\S]*?)<\/title>/) || [])[1]).replace(/^PD43\+ (»|&raquo;) /, '');
    const tm = title.match(/^(\d{4}) - (.+?) - Question (\S+?)(?=\D|$)/); if (!tm || tm[1] !== String(y)) throw new Error(`bq ${id}: title ${title}`);
    const where = tm[2], n = E.question_number, date = E.date;
    if (tm[3] !== n) throw new Error(`bq ${id}: number ${tm[3]} vs ${n}`);
    if (date.slice(0, 4) !== String(y)) throw new Error(`bq ${id}: date ${date}`);
    if (!GENERAL_DATES.has(date)) (odd[date] ||= 0), odd[date]++;
    const el = GENERAL_DATES.has(date) ? `${date} General Election` : `${date} Ballot Questions`;
    const jur = where === 'Statewide' ? null : where, d = `Question ${n}`;
    const k = [el, jur, d].join('|'); if (seen.has(k)) throw new Error(`bq ${id}: duplicate ${k}`); seen.add(k);
    const url = `${H}/ballot_questions/download/${id}/precincts_include:0/`;
    const src = { url, label: `PD43+ ${y} ${where} Question ${n} (CSV, by city/town)` };
    const what = `${y} ${where} Question ${n}`;
    const { cols } = readCsv(get(st, url, `bq-${id}.csv`), what, id);
    for (const c of cols) b.add({ y, el, o: 'b', office: 'BALLOT QUESTION', d, jur, name: c.name.toUpperCase(), votes: c.sum, src });
    const stated = [...part.matchAll(/<td class="candidate"><div class="name">([\s\S]*?)<\/div>[\s\S]*?<td class="number">([\d,]+)<\/td>/g)].map(x => [sp(x[1]), num(x[2])]);
    for (const c of cols) {
      const s = stated.find(([nm]) => key(nm) === key(c.name));
      checks.push({ what: `${what} ${c.name}: towns vs search page`, ours: c.sum, official: s ? s[1] : null });
      const f = /^Yes$/i.test(c.name) ? 'n_yes_votes' : /^No$/i.test(c.name) ? 'n_no_votes' : null;
      if (f) checks.push({ what: `${what} ${c.name}: towns vs view page`, ours: c.sum, official: num(E[f]) });
    }
  }
}
for (const [date, n] of Object.entries(odd)) notes.push({ y: +date.slice(0, 4), text: `PD43+ dates ${n} of its ${date.slice(0, 4)} ballot questions ${date}, a date that is not in its own list of ${date.slice(0, 4)} election dates; they are shown under that date as PD43+ gives it.` });

for (const m of missing) console.error('not shipped: ' + m);
write(st, { authority: 'Secretary of the Commonwealth of Massachusetts, Elections Division', sources, contests: b.contests(), checks, notes });
