'use strict';
// Louisiana: Secretary of State, Elections Division (voterportal.sos.la.gov). Every election date the results site lists from
// 2016 on, every race on it: federal, statewide, legislative, judicial, parish/municipal offices, party committees,
// constitutional amendments and local propositions.
// - Which races were on the ballot, their level, seat count (NumberToBeElected) and whether the race was a closed party
//   election (IsClosedParty / IsPresidentialNominee): the site's own race files, Data?blob={date}/RacesCandidates_Multiparish.htm
//   and Data?blob={date}/RacesCandidates/ByParish_{parish code}.htm (parishes listed in {date}/ParishesInElection.htm).
// - Votes: the official whole-election workbook for the date ("Download Entire Election" on the results site): sheet
//   'Multi-Parish(Parish)' for multi-parish races (one row per parish), one sheet per parish for single-parish races (one row
//   per precinct plus early voting). Our figure = the sum of those rows. Every race is also summed from the site's live
//   per-race CSV (Data?blob={date}/csv/ByParish_{race}.csv); where the two official files disagree the CSV (current) figures
//   ship and a note quotes both.
// - Checks: the "Total Votes" row the workbook prints under each race, the number of choices the race file lists, and the
//   seat count the workbook prints ("(N to be elected)").
// - A date still ahead of the build (no precincts reported) has no results yet and is left out until it does; files of a
//   date the site still marks unofficial are re-read each build day (status: 'unofficial').
// - Election names (el): the Secretary of State's elections calendar for the year ("Type of Election" row), www.sos.la.gov
//   /elections-voting/election-dates; status: ElectionDates.htm ResultsOfficial ("1" official, "0" unofficial).
// - Rounds: LA's first round (open primary, municipal/gubernatorial/special primary) elects anyone with a majority; a race
//   whose same title (same parish) was on the ballot within the previous 60 days is its second round (runoff: true). Closed
//   party elections (presidential preference primary, party committees, the 2026 party primaries) carry primary = party.
// - sp: the race title says "Unexpired Term", or the calendar names the whole date a special election, or it is the second
//   round of such a race.
const { get, get: getRaw, text, csv, xlsx, builder, write, num } = require('../lib');
const st = 'LA';
const D = 'https://voterportal.sos.la.gov/ElectionResults/ElectionResults/Data?blob=';
const XL = d => `https://s3-us-west-2.amazonaws.com/mediaresults.sos.la.gov/HumanReadableElectionResults/${d}/Election+Results+(${d.slice(4, 6)}-${d.slice(6)}-${d.slice(0, 4)}).xlsx`;
const CAL = { 2016: '3kpd3hyz', 2017: '4efjqjel', 2018: 'lmpc1yjv', 2019: '0pihbvxr', 2020: 'anse3eas', 2021: 'ltbbiheo', 2022: 'y33nz2gl', 2023: 'l3blgqvh', 2024: 'sg5lsjsj', 2025: 'aimj0ici', 2026: 'p31j4zkc' };
const CALURL = y => `https://www.sos.la.gov/media/${CAL[y]}/elections-calendar-${y}.pdf`;
// "Type of Election" for each date, as printed in that year's elections calendar (CALURL); s: the calendar names only
// special elections for the date
const NAME = {
  20160305: 'Presidential Preference Primary and Municipal Primary', 20160409: 'Municipal General/Special Primary', 20160514: ['Special General', 1],
  20161108: 'Open Primary/Presidential/Congressional', 20161210: 'Open General/Congressional',
  20170325: 'Municipal Primary', 20170429: 'Municipal General/Special Primary', 20170527: ['Special General', 1],
  20171014: 'Open Primary/Orleans Municipal Parochial Primary', 20171118: 'Open General/Orleans Municipal Parochial General',
  20180217: ['Special Primary', 1], 20180324: 'Special General/Municipal Primary', 20180428: 'Municipal General',
  20181106: 'Open Primary/Congressional', 20181208: 'Open General/Congressional/Special Primary',
  20190112: ['Special General', 1], 20190223: ['Special Primary', 1], 20190330: 'Municipal Primary/Special General', 20190504: 'Municipal General',
  20191012: 'Gubernatorial Primary', 20191116: 'Gubernatorial General',
  20200711: 'Presidential Preference Primary/Municipal Primary', 20200815: 'Municipal General', 20201103: 'Open Primary/Presidential/Congressional',
  20201205: 'Open General/Congressional/RSCC',
  20210320: 'Municipal Primary/Special Congressional Primary', 20210424: 'Municipal General/Special Congressional General', 20210612: ['Special Primary', 1],
  20211113: 'Open Primary/Orleans Municipal Parochial Primary', 20211211: 'Open General/Orleans Municipal Parochial General/Special Primary',
  20220115: ['Special General', 1], 20220326: 'Municipal Primary', 20220430: 'Municipal General', 20220604: 'Primary',
  20221108: 'Open Primary/Congressional', 20221210: 'Open General/Congressional',
  20230114: ['Special General', 1], 20230218: ['Special Primary', 1], 20230325: 'Municipal Primary & Special General', 20230429: 'Municipal General',
  20231014: 'Gubernatorial Primary', 20231118: 'Gubernatorial General', 20231216: ['Special General', 1],
  20240323: 'Presidential Preference Primary/Municipal Primary', 20240427: 'Municipal General', 20241105: 'Open Primary/Presidential/Congressional',
  20241207: 'Open General/Congressional',
  20250215: ['Special Primary', 1], 20250329: 'Municipal Primary', 20250503: 'Municipal General/Special Primary', 20250816: ['Special Primary', 1],
  20251011: 'Open Primary/Orleans Municipal Parochial Primary', 20251115: 'Open General/Orleans Municipal Parochial General',
  20260207: ['Special Legislative Primary', 1], 20260314: ['Special Legislative General/Special Primary', 1], 20260516: 'Party Primary/Municipal Primary',
  20260627: '2nd Party Primary/Municipal General', 20261103: 'U.S. Senate General/Open U.S. Representative Primary/Open Primary',
  20261212: 'Open U.S. Representative General/Open General/Special Primary',
};
const PARTY = { REP: 'REP', DEM: 'DEM', LBT: 'LIBERTARIAN', GRN: 'GREEN', IND: 'IND', NOPTY: 'NO PARTY', OTHER: 'OTHER' };
const PNAME = { REP: 'Republican', DEM: 'Democratic', LBT: 'Libertarian', GRN: 'Green' };

const J = f => JSON.parse(text(f));
const arr = x => x == null ? [] : [].concat(x);
const sp_ = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const ymd = d => d.slice(6) + d.slice(0, 2) + d.slice(3, 5);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nice = dt => `${MON[+dt.slice(4, 6) - 1]} ${+dt.slice(6)}, ${dt.slice(0, 4)}`;

// parish codes 01..64 are the parishes in alphabetical order, as the site's own parish list prints them
const PARISHES = J(get(st, D + '20181106/StatsCategories.htm', '20181106-StatsCategories.htm')).Dropdown.Category.find(c => c.CategoryName === 'Parish').Option;
const parishName = code => PARISHES[+code - 1];

// office type by the site's OfficeLevel code
function kind(level, title) {
  const L = +level;
  if (L === 10 || L === 50 || L === 60 || (L >= 140 && L < 150)) return 'f';
  if (L >= 100 && L < 140) return 'x';
  if (L >= 150 && L < 160 || L === 210 || L === 220 || L === 250 || L === 265) return 'c';
  if (L >= 160 && L < 170) return 'x';
  if (L === 200) return 'u';
  if (L === 205) return 'l';
  if (L >= 990) return 'b';
  return 'k';
}
// office / district from the printed title "Office -- District"
function shape(o, level, title, party) {
  let t = title;
  if (party) t = t.replace(new RegExp(`\\s*-+\\s*${party} Party$`, 'i'), '').replace(/ --$/, '');
  const i = t.indexOf(' -- '), head = i < 0 ? t : t.slice(0, i), tail = i < 0 ? null : t.slice(i + 4).trim() || null;
  let m;
  if (o === 'u' || o === 'l') { m = t.match(/(\d+)(st|nd|rd|th) (Senatorial|Representative) District/); if (!m) throw new Error('district ' + t); return { office: o === 'u' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: m[1] }; }
  if (o === 'f') {
    if (+level === 10 || +level === 50 || +level === 60) return { office: 'PRESIDENT', d: null };
    if (/^U\. ?S\. Senator/.test(t)) return { office: 'U.S. SENATOR', d: null };
    m = t.match(/(\d+)(st|nd|rd|th) Congressional District/); if (m) return { office: 'U.S. REPRESENTATIVE', d: m[1] };
    throw new Error('federal ' + t);
  }
  if (o === 'x') return { office: tail ? (/ of$/i.test(head) ? head + ' ' + tail : head + ', ' + tail) : head, d: null };
  if (o === 'b' && +level === 998) return { office: 'CONSTITUTIONAL AMENDMENT', d: t };
  return { office: head, d: tail };
}

// race blocks of a workbook sheet: title row, choice row, "Total Votes" row, then one row per parish/precinct
function blocks(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], n = rows[i + 1];
    if (!sp_(r[0]) || r.slice(1).some(v => sp_(v)) || !n || sp_(n[0]) || !n.slice(1).some(v => sp_(v))) continue;
    const names = n.slice(1).map(sp_); while (names.length && !names[names.length - 1]) names.pop();
    const tot = rows[i + 2]; if (!tot || sp_(tot[0]) !== 'Total Votes') throw new Error('no Total Votes row under ' + r[0]);
    const data = []; let j = i + 3;
    for (; j < rows.length; j++) { const x = rows[j]; if (!sp_(x[0])) break; if (!x.slice(1).some(v => sp_(v)) && rows[j + 1] && !sp_(rows[j + 1][0])) break; data.push(x); }
    const tm = sp_(r[0]).match(/^(.*?)(?: \((\d+) to be elected\))?$/);
    out.push({ title: tm[1], printed: sp_(r[0]), toElect: tm[2] ? +tm[2] : 1, names, tot: names.map((_, k) => tot[k + 1]), data, used: false });
    i = j - 1;
  }
  return out;
}

const datesAll = J(get(st, D + 'ElectionDates.htm', 'ElectionDates.htm')).Dates.Date.filter(x => +x.ElectionDate.slice(6) >= 2016);
const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const DIFF = [];
const b = builder(st), pending = [], checks = [], notes = [], sources = {}, left = [];
const seen = []; // { dt, key: title|parish, sp } for finding second rounds
const days = (a, c) => (Date.UTC(+c.slice(0, 4), +c.slice(4, 6) - 1, +c.slice(6)) - Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6))) / 864e5;

for (const e of [...datesAll].reverse()) {
  const dt = ymd(e.ElectionDate), y = +dt.slice(0, 4), date = nice(dt);
  const nm = NAME[dt]; if (!nm) throw new Error('no calendar name for ' + date);
  const [ename, allSpecial] = Array.isArray(nm) ? nm : [nm, 0];
  // two dates of a year with the same calendar name (e.g. 2023 "Special General" on Jan 14 and Dec 16) are told apart by date
  const dup = Object.keys(NAME).filter(k => k.slice(0, 4) === dt.slice(0, 4) && [].concat(NAME[k])[0] === ename).length > 1;
  const el = `${y} ${ename}${dup ? ` (${MON[+dt.slice(4, 6) - 1]} ${+dt.slice(6)})` : ''}`, status = e.ResultsOfficial === '1' ? 'official' : 'unofficial';
  // the parish list says how many precincts have reported; a date still ahead of us has no results to ship
  // files of a date still unofficial change as results come in: keep one copy per build day
  const get = (s, url, name) => getRaw(s, url, status === 'official' ? name : name.replace(/(\.[a-z]+)$/, `-asof${today}$1`));
  const pie = arr(J(get(st, `${D}${dt}/ParishesInElection.htm`, dt + '-ParishesInElection.htm')).ParishesInElection.Parish);
  if (dt > today || !pie.some(p => +p.PrecinctsReported > 0)) { left.push(`${date} ${el}: ${pie.reduce((a, p) => a + +p.PrecinctsReported, 0)} precincts reported (election not yet held)`); continue; }

  // the races, with the parish each single-parish race belongs to
  const races = arr(J(get(st, `${D}${dt}/RacesCandidates_Multiparish.htm`, dt + '-RacesCandidates_Multiparish.htm')).Races.Race).map(r => ({ ...r, parish: null }));
  for (const p of pie) {
    const f = get(st, `${D}${dt}/RacesCandidates/ByParish_${p.ParishValue}.htm`, `${dt}/RacesCandidates_ByParish_${p.ParishValue}.htm`);
    const R = J(f).Races; races.push(...arr(R && R.Race).map(r => ({ ...r, parish: p.ParishValue })));
  }
  const xurl = XL(dt), wb = xlsx(get(st, xurl, dt + '-Election Results.xlsx'));
  (sources[y] ||= []).push({ label: `${el} (${date}): official results workbook${status === 'unofficial' ? ' (unofficial)' : ''}`, url: xurl },
    { label: `${el} (${date}): races and candidates`, url: `${D}${dt}/RacesCandidates_Multiparish.htm` });
  const sheets = {}, sheetOf = {}; for (const [n, rows] of Object.entries(wb)) if (n !== 'Multi-Parish(Precinct)') { sheets[n] = blocks(rows); sheetOf[n.toUpperCase()] = n; }

  const keys = new Map();
  for (const r of races) {
    const title = sp_(r.SpecificTitle), sheetName = r.parish ? sheetOf[parishName(r.parish).toUpperCase()] || parishName(r.parish) : 'Multi-Parish(Parish)';
    // the race's block: first unused block of that title on its sheet (legislative races are printed on the multi-parish sheet)
    let blk = null;
    for (const s of r.parish ? [sheetName, 'Multi-Parish(Parish)'] : ['Multi-Parish(Parish)']) { blk = (sheets[s] || []).find(x => !x.used && x.title === title); if (blk) break; }
    // a title the race file prints with a note the workbook leaves off ("... - RACE MOVED TO 6/4/22")
    const bare = title.replace(/\s*-\s*RACE MOVED TO .*$/i, '');
    if (!blk && bare !== title) for (const s of r.parish ? [sheetName, 'Multi-Parish(Parish)'] : ['Multi-Parish(Parish)']) { blk = (sheets[s] || []).find(x => !x.used && x.title === bare); if (blk) { notes.push({ y, text: `${date}: the race file lists \"${title}\"${r.parish ? ' in ' + sheetName + ' Parish' : ''}; the results workbook prints \"${bare}\" with votes, shown here as printed in the workbook` }); break; } }
    const choices = arr(r.Choice).map(c => sp_(c.Desc));
    if (!blk) { checks.push({ what: `${y} ${date} ${title}${r.parish ? ' (' + sheetName + ')' : ''}: race listed by the site, printed in the workbook`, ours: 0, official: 1 }); continue; }
    blk.used = true;
    const o = kind(r.OfficeLevel, title);
    const closed = r.IsClosedParty === '1' || r.IsPresidentialNominee === '1';
    let party = null;
    if (closed) {
      // the party as the race's own titles print it ("... -- Democratic Party", GeneralTitle "Democratic Parish Executive Committee Member")
      const m = title.match(/(Democratic|Republican|Libertarian|Green) Party/i) || sp_(r.GeneralTitle).match(/^(Democratic|Republican|Libertarian|Green)\b/i);
      const codes = new Set(choices.map(c => (c.match(/\(([A-Z]+)\)$/) || [])[1]));
      party = m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : codes.size === 1 ? PNAME[[...codes][0]] || null : null;
      if (!party) throw new Error(`${date} ${title}: closed race without a party`);
    }
    const shp = shape(o, r.OfficeLevel, title, party);
    const jur = r.parish && ['k', 'c', 'b'].includes(o) ? sheetName : null;
    // second round: the same race title in the same parish within the previous 60 days
    const key = title + '|' + (r.parish || '');
    const prev = o === 'b' ? null : seen.find(s => s.key === key && days(s.dt, dt) > 0 && days(s.dt, dt) <= 60);
    // special: the title says Unexpired, the calendar names the date a special election, or the other round of the race is one
    const meta = { sp: o !== 'b' && (/Unexpired/i.test(title) || !!allSpecial || !!(prev && prev.meta.sp)) };
    if (prev && meta.sp) prev.meta.sp = true;
    seen.push({ dt, key, meta });
    let d = shp.d;
    const ck = [o, shp.office, d, jur, party, !!prev].join('|');
    if (keys.has(ck)) { d = `${d || title} (race ${r.ID})`; notes.push({ y, text: `${date}: two races printed as "${title}"${jur ? ' in ' + jur : ''} (race IDs ${keys.get(ck)} and ${r.ID}); shown separately` }); }
    keys.set(ck, r.ID);
    const mag = +r.NumberToBeElected || 1; // seats: NumberToBeElected in the site's race file
    const src = { url: xurl, label: `${title}${r.parish ? ', ' + sheetName + ' Parish' : ''}, ${date} (results workbook${r.parish ? ', sheet ' + sheetName : ''})` };
    const cands = blk.names.map(c => { const m = c.match(/^(.*) \(([A-Z]+)\)$/); return m ? { name: m[1], party: PARTY[m[2]] || m[2] } : { name: c, party: '' }; });
    const sum = cands.map(() => 0);
    for (const x of blk.data) cands.forEach((c, k) => { const v = num(x[k + 1] === '' ? 0 : x[k + 1]); sum[k] += v; });
    // the same race in the site's live per-race CSV (one row per parish)
    const curl_ = `${D}${dt}/csv/ByParish_${r.ID}.csv`;
    const crow = csv(text(get(st, curl_, `${dt}/csv/ByParish_${r.ID}.csv`))).filter(x => x.some(v => sp_(v)));
    // choice labels differ slightly between the two files: party code, a comma, "ForRecall" vs "FOR the Recall"
    const bareN = s => sp_(s).replace(/\s*\([^()]*\)$/, '').toUpperCase().replace(/\bTHE\b/g, '').replace(/[^A-Z0-9]/g, '');
    const ch = crow[0].map(bareN), csum = blk.names.map(n => { const k = ch.indexOf(bareN(n)); return k < 2 ? null : crow.slice(1).reduce((a, x) => a + num(x[k] === '' ? 0 : x[k]), 0); });
    if (csum.some((v, k) => v !== sum[k])) {
      DIFF.push({ y, date, title, parish: r.parish ? sheetName : null, names: blk.names, wb: sum, csv: csum, url: curl_, xurl });
      if (csum.some(v => v == null)) throw new Error(`${date} ${title}: a choice of the workbook is missing from ${curl_}`);
      // two official files disagree: ship the site's current figures (the CSV is generated from the live results database;
      // the workbook is an export last modified after the canvass) and quote both
      const parts = blk.names.map((n, k) => sum[k] !== csum[k] ? `${n} ${csum[k].toLocaleString('en-US')} in the race's results CSV, ${sum[k].toLocaleString('en-US')} in the results workbook` : null).filter(Boolean);
      notes.push({ y, text: `${date} ${title}${r.parish ? ' (' + sheetName + ' Parish)' : ''}: ${parts.join('; ')}. Shown: the CSV figures (${curl_}); workbook: ${xurl}` });
      csum.forEach((v, k) => { sum[k] = v; });
      src.url = curl_; src.label = `${title}, ${date}: results by parish (CSV)`; sources[y].push({ label: src.label, url: curl_ });
    }
    cands.forEach((c, k) => pending.push({ meta, row: { y, el, status, o, office: shp.office, d, jur, runoff: !!prev, primary: party, mag, name: c.name, party: c.party, votes: sum[k], src } }));
    const what = `${y} ${date} ${title}${r.parish ? ' (' + sheetName + ')' : ''}`;
    blk.names.forEach((c, k) => checks.push({ what: `${what} ${c}`, ours: sum[k], official: num(blk.tot[k]) }));
    checks.push({ what: `${what}: number of choices`, ours: cands.length, official: choices.length });
    checks.push({ what: `${what}: number to be elected`, ours: mag, official: blk.toElect });
  }
  // anything printed in the workbook that no race file lists still ships, as printed (a YES/NO block as a ballot question)
  for (const [s, bl] of Object.entries(sheets)) for (const x of bl.filter(x => !x.used)) {
    const o = x.names.join('|') === 'YES|NO' ? 'b' : 'k', i = x.title.indexOf(' -- '), jur = s === 'Multi-Parish(Parish)' ? null : s;
    const src = { url: xurl, label: `${x.printed}, ${date} (results workbook, sheet ${s})` };
    x.names.forEach((c, k) => { const m = c.match(/^(.*) \(([A-Z]+)\)$/); b.add({ y, el, status, o, office: i < 0 ? x.title : x.title.slice(0, i), d: i < 0 ? null : x.title.slice(i + 4), jur, mag: x.toElect, name: m ? m[1] : c, party: m ? PARTY[m[2]] || m[2] : '', votes: x.data.reduce((a, row) => a + num(row[k + 1] === '' ? 0 : row[k + 1]), 0), src }); });
    checks.push({ what: `${y} ${date} ${x.title} (${s}): race printed in the workbook, listed by the site`, ours: 0, official: 1 });
  }
  sources[y].push({ label: `${y} elections calendar (election names)`, url: CALURL(y) });
}
for (const { meta, row } of pending) b.add({ ...row, sp: meta.sp });
for (const y of Object.keys(sources)) sources[y] = sources[y].filter((s, i, a) => a.findIndex(t => t.url === s.url) === i);
for (const l of left) console.error('left out: ' + l);
if (process.env.LA_DIFF) require('fs').writeFileSync(process.env.LA_DIFF, JSON.stringify(DIFF, null, 1));

write(st, { authority: 'Louisiana Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
