'use strict';
// Hawaii: State of Hawaii Office of Elections certified text files (elections.hawaii.gov/election-results/), every
// Primary and General Election 2016-2026. The Office of Elections' results archive lists no other election (special or
// otherwise) in 2016-2026; vacancy (special) contests are held on the primary/general ballots and named "Vacancy".
// Contests are summed from the Statewide Precinct Detail (media.txt); every candidate total and contest total is checked
// against the Statewide Summary (summary.txt). Every contest in the files ships: federal, state legislature, Governor /
// Lt. Governor, OHA trustees, county mayor / council / prosecuting attorney, state and county ballot questions.
// The county of a local contest comes from the Office of Elections' county summary reports (coh/com/cok/cch.pdf): the one
// county report that prints the contest's candidate names with its vote totals. Seats ("Number To Vote For") are read
// from the same certified PDF reports. Recounts: transcribed/recounts.csv holds each recount report's figures.
const fs = require('fs');
const path = require('path');
const { RAW, get, csv, num, pdf, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const ST = 'HI';
const OE = 'https://files.hawaii.gov/elections/files/results/';
const NEW = 'https://elections.hawaii.gov/wp-content/results/';
// key -> { y, kind, base, date }  (dates as printed on the results page)
const ELECTIONS = [
  ['2016p', 2016, 'Primary', OE + '2016/primary/', 'August 13, 2016'], ['2016', 2016, 'General', OE + '2016/general/', 'November 8, 2016'],
  ['2018p', 2018, 'Primary', OE + '2018/primary/', 'August 11, 2018'], ['2018', 2018, 'General', OE + '2018/general/', 'November 6, 2018'],
  ['2020p', 2020, 'Primary', OE + '2020/primary/', 'August 8, 2020'], ['2020', 2020, 'General', OE + '2020/general/', 'November 3, 2020'],
  ['2022p', 2022, 'Primary', OE + '2022/primary/', 'August 13, 2022'], ['2022', 2022, 'General', OE + '2022/general/', 'November 8, 2022'],
  ['2024p', 2024, 'Primary', OE + '2024/Primary/', 'August 10, 2024'], ['2024', 2024, 'General', OE + '2024/General/', 'November 5, 2024'],
  ['2026p', 2026, 'Primary', NEW + '2026%20Primary/', 'August 8, 2026'], ['2026', 2026, 'General', NEW + '2026%20General/', 'November 3, 2026'],
];
const COUNTY = { coh: 'County of Hawaii', com: 'County of Maui', cok: 'County of Kauai', cch: 'City and County of Honolulu' };
// party letters, from the legends printed in each election's certified Statewide Summary (histatewide.pdf); the 2016
// letters "A" = American Shopping Party (2016 Primary legend), 2020-2022 "A" = Aloha Aina Party, "AS" = American Shopping.
const PARTY = {
  D: 'DEMOCRATIC PARTY', R: 'REPUBLICAN PARTY', L: 'LIBERTARIAN PARTY', G: 'GREEN PARTY', C: 'CONSTITUTION PARTY', N: 'NONPARTISAN', NON: 'NONPARTISAN',
  S: 'SOLIDARITY PARTY', SL: 'PARTY FOR SOCIALISM AND LIBERATION', W: 'WE THE PEOPLE', NL: 'NO LABELS', AS: 'AMERICAN SHOPPING PARTY',
};
const partyName = (y, p) => !p ? '' : p === 'A' ? (y === 2016 ? 'AMERICAN SHOPPING PARTY' : 'ALOHA AINA PARTY') : (PARTY[p] || p);
const ROMAN = { I: 1, II: 2 };
const VOTE_COLS = ['Absentee_votes', 'Early_votes', 'Election_Votes', 'Mail votes', 'In-Person votes'];

// The files change format by year: UTF-16 (2022), a "Format#1" preamble and #-prefixed header (2022+), tab-delimited with a
// spurious Column1..N row (2026). Rows are returned as objects keyed by the header names.
function rows(f) {
  const b = fs.readFileSync(f);
  const s = (b[1] === 0 || (b[0] === 0xff && b[1] === 0xfe) ? b.toString('utf16le') : b.toString('utf8')).replace(/^﻿/, '');
  const sep = s.split('\n').slice(0, 4).join('').includes('\t') ? '\t' : ',';
  const all = csv(s, sep);
  const hi = all.findIndex(r => /Contest[ _]?title/i.test(r.join('|')));
  const h = all[hi].map(x => x.replace(/^#/, '').replace(/"/g, '').trim());
  return all.slice(hi + 1).filter(r => r.length > 5 && !/^#/.test(r[0])).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}
const clean = s => String(s || '').replace(/\r/g, '').replace(/\s+/g, ' ').trim();

// title (party suffix removed) -> contest shape; local contests get their county later
function contest(t0) {
  const sp = /\(?\bVacancy\)?$/i.test(clean(t0)); // "State Senator, Dist 1 Vacancy", "State Senator, Dist 18 (Vacancy)"
  const t = clean(clean(t0).replace(/\s*\(?\bVacancy\)?$/i, ''));
  let m;
  if (/^President and Vice President$/i.test(t)) return { o: 'f', office: 'PRESIDENT', d: null, sp };
  if (/^U\.S\. Senator$/i.test(t)) return { o: 'f', office: 'U.S. SENATOR', d: null, sp };
  if ((m = t.match(/^U\.S\. Representative, Dist (I|II)$/i))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: String(ROMAN[m[1].toUpperCase()]), sp };
  if ((m = t.match(/^State (Senator|Representative), Dist (\d+)$/i))) return { o: /Senator/i.test(m[1]) ? 'u' : 'l', office: /Senator/i.test(m[1]) ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: m[2], sp };
  if (/^Governor and Lieutenant Governor$/i.test(t)) return { o: 'x', joint: true, sp };
  if (/^Governor$/i.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, sp };
  if (/^Lieutenant Governor$/i.test(t)) return { o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, sp };
  if ((m = t.match(/^(.*?)\s*Trustee$/i))) return { o: 'x', office: 'OFFICE OF HAWAIIAN AFFAIRS TRUSTEE', d: m[1] || null, sp };
  return { local: true, t: clean(t0), sp }; // county office or ballot question: decided once its county (or statewide) is known
}
function localShape(t, county, question) {
  if (question) return county ? { o: 'b', office: 'COUNTY BALLOT QUESTION', d: t, jur: county } : { o: 'b', office: 'STATE BALLOT QUESTION', d: t };
  let s = t.replace(/,\s*(City and County of Honolulu|County of (Hawaii|Maui|Kauai))$/i, '');
  let d = null, m;
  if ((m = s.match(/^(.*?),\s*Dist\s+([0-9IVX]+)$/i))) { s = m[1]; d = m[2]; }
  else if ((m = s.match(/^(.*?)\s*\(([^)]+)\)$/))) { s = m[1]; d = m[2]; }
  return { o: 'k', office: s.toUpperCase(), d, jur: county };
}
// "(D) GREEN, Josh\nFor GOVERNOR\nKAWAKAMI, Derek S.K.\nFor LIEUTENANT GOVERNOR" or "(D) IGE / GREEN" or "(D) SCHATZ, Brian"
function cand(s) {
  s = String(s).replace(/\r/g, '');
  const m = s.match(/^\s*\(([A-Z]+)\)\s*([\s\S]*)$/);
  const code = m ? m[1] : '';
  const body = (m ? m[2] : s).trim();
  let gov = body, lg = null;
  if (/For GOVERNOR/i.test(body)) { const p = body.split(/\n\s*For (?:LIEUTENANT )?GOVERNOR\s*/i).map(x => x.trim()).filter(Boolean); gov = p[0]; lg = p[1]; }
  else if (body.includes(' / ')) [gov, lg] = body.split(' / ').map(x => x.trim());
  return { code, name: clean(gov), lg: lg && clean(lg), full: clean(body.replace(/\n\s*For (?:LIEUTENANT )?GOVERNOR\s*/gi, ' ')) };
}
// "U.S. Senator - D" (2016-2020 primaries) -> ["U.S. Senator", "D"]; 2022+ primaries carry the party in Contest Party
function splitParty(title, party) {
  const m = /^(.*?)\s+-\s+([A-Z]{1,3})$/.exec(clean(title));
  return m ? [m[1], m[2]] : [clean(title), clean(party)];
}
const fmt = n => n.toLocaleString('en-US');
const pdfText = (f, layout) => execFileSync('pdftotext', [...(layout ? ['-layout'] : []), f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });

// ---- recounts: each recount report's candidate totals, transcribed from the Office of Elections' recount PDFs ----
// The certified Statewide Summary is the state's final figure (the 2022-2026 recount reports are printed "Unofficial
// Results"), so the certified figures ship; every recount figure is published as a note next to the certified one.
const recounts = []; // { election, contest, candidate, total, document, url }
{
  const r = csv(fs.readFileSync(path.join(RAW, ST, 'transcribed', 'recounts.csv'), 'utf8')).filter(x => x.length > 4); const h = r.shift();
  for (const x of r) { const o = Object.fromEntries(h.map((k, i) => [k, x[i]])); o.total = num(o.total); recounts.push(o); }
}
// tie drawings held after the 2026 Primary recounts (HRS 11-157), as stated by the Office of Elections
const DRAWINGS = [
  { y: 2026, url: 'https://elections.hawaii.gov/wp-content/uploads/Results-from-State-Senate-20-Drawing.pdf', text: '2026 Primary Election, State Senator, Dist 20 (Republican Party): the Office of Elections states the contest "resulted in a tie between Kurt Fevella and Bob McDermott"; a drawing by lot on August 15, 2026 selected MCDERMOTT, Bob for the General Election ballot (State Senate District 20 Drawing Results).' },
  { y: 2026, url: 'https://elections.hawaii.gov/wp-content/uploads/Results-from-State-Rep-43-Drawing.pdf', text: '2026 Primary Election, State Representative, Dist 43 (Republican Party): the Office of Elections states the contest "resulted in a tie between Sheila Medeiros and Kanani Souza"; a drawing by lot on August 15, 2026 selected MEDEIROS, Sheila (State Representative District 43 Drawing Results).' },
];

const b = builder(ST), checks = [], sources = {}, notes = [];
for (const [key, Y, kind, base, date] of ELECTIONS) {
  const el = `${Y} ${kind} Election`;
  const media = base + 'media.txt', summary = base + 'summary.txt';
  const src = { url: media, label: `Hawaii Office of Elections, ${el} (${date}) certified Statewide Precinct Detail` };
  const ys = sources[Y] = sources[Y] || [];
  ys.push({ label: src.label, url: media }, { label: `Hawaii Office of Elections, ${el} certified Statewide Summary`, url: summary });
  for (const c of ['histatewide', ...Object.keys(COUNTY)]) ys.push({ label: `Hawaii Office of Elections, ${el} certified ${c === 'histatewide' ? 'Statewide' : COUNTY[c]} Summary Report (PDF)`, url: base + c + '.pdf' });
  const myRecounts = recounts.filter(r => r.election === key);
  for (const [url, doc] of new Map(myRecounts.map(r => [r.url, r.document]))) ys.push({ label: `Hawaii Office of Elections, ${el}: ${doc}`, url });
  const P = key.endsWith('p') ? 'p_' : '_';
  const mf = get(ST, media, `${Y}${P}media.txt`), sf = get(ST, summary, `${Y}${P}summary.txt`);
  const pdfs = Object.fromEntries(['histatewide', ...Object.keys(COUNTY)].map(c => [c, get(ST, base + c + '.pdf', `${Y}${P}${c}.pdf`)]));
  const layout = Object.fromEntries(Object.entries(pdfs).map(([c, f]) => [c, clean(pdfText(f, true))]));
  const rawTxt = Object.values(pdfs).map(f => clean(pdfText(f, false))).join(' ');

  // ---- summary: the state's stated totals, and the contest list ----
  const S = new Map(); // cid -> { title, party, cands: Map(name -> total) }
  for (const r of rows(sf)) {
    const [title, party] = splitParty(r['Contest Title'], r['Contest Party']);
    const k = r['Contest ID'] + '|' + party;
    const e = S.get(k) || S.set(k, { title, party, type: r['Contest Type'], cands: new Map() }).get(k);
    e.cands.set(r['Candidate Name'].replace(/\r/g, ''), num(r['Total Votes']));
  }
  // ---- precinct detail ----
  const M = new Map(); // cid|party -> { title, party, cands: Map(name -> votes) }
  for (const r of rows(mf)) {
    const extra = Object.keys(r).filter(k => /vote/i.test(k) && k !== 'Reg_voters' && !VOTE_COLS.includes(k));
    if (extra.length) throw new Error(`${key}: unknown vote column ${extra}`);
    if (r.Candidate_Type !== 'C') throw new Error(`${key}: candidate type ${r.Candidate_Type}`);
    const [title, party] = splitParty(r.Contest_title, r.Contest_party);
    const k = r.Contest_id + '|' + party;
    const v = VOTE_COLS.filter(c => c in r).reduce((a, c) => a + num(r[c] || 0), 0);
    if (!(v >= 0)) throw new Error(`${key}: bad votes in ${r.Contest_title}`);
    const e = M.get(k) || M.set(k, { title, party, cands: new Map() }).get(k);
    const n = r.Candidate_name.replace(/\r/g, '');
    e.cands.set(n, (e.cands.get(n) || 0) + v);
  }
  // ---- checks: candidate totals and contest totals against the summary ----
  for (const [k, s] of S) {
    const m = M.get(k);
    let ours = 0, off = 0;
    for (const [n, tot] of s.cands) {
      const v = m ? (m.cands.get(n) || 0) : 0; ours += v; off += tot;
      checks.push({ what: `${Y} ${kind} ${s.title}${s.party ? ' (' + s.party + ')' : ''}: ${cand(n).full}`, ours: v, official: tot });
    }
    checks.push({ what: `${Y} ${kind} ${s.title}${s.party ? ' (' + s.party + ')' : ''}: contest total`, ours, official: off });
    if (m) for (const [n, v] of m.cands) if (!s.cands.has(n)) checks.push({ what: `${Y} ${kind} ${s.title}: ${cand(n).full} in precinct detail but not in summary`, ours: v, official: 0 });
  }
  // ---- recount reports against the certified figures ----
  for (const title of new Set(myRecounts.map(r => r.contest))) {
    const rr = myRecounts.filter(r => r.contest === title);
    const find = (s, r) => { const names = [...s.cands.keys()]; const ex = names.filter(n => cand(n).full === r.candidate); if (ex.length) return ex; const u = x => x.toUpperCase().replace(/'/g, ''), sur = n => u(cand(n).full.split(',')[0]), rc = u(r.candidate); const eq = names.filter(n => sur(n) === rc); return eq.length ? eq : names.filter(n => sur(n).startsWith(rc + ' ')); };
    const hits = [...S.entries()].filter(([, s]) => s.title === title && rr.every(r => find(s, r).length === 1));
    if (hits.length !== 1) throw new Error(`${key} recount ${title}: ${hits.length} matching contests`);
    const [, s] = hits[0];
    const parts = rr.map(r => { const n = find(s, r)[0]; const c0 = s.cands.get(n); return `${cand(n).full} ${fmt(c0)} certified, ${fmt(r.total)} in the recount report${c0 === r.total ? '' : ` (${r.total > c0 ? '+' : ''}${fmt(r.total - c0)})`}`; });
    const same = rr.every(r => s.cands.get(find(s, r)[0]) === r.total);
    notes.push({ y: Y, text: `${el}, ${title}${s.party ? ' (' + partyName(Y, s.party) + ')' : ''}: recounted. ${rr[0].document}${/scanned/.test(rr[0].document) ? ', read from the scanned report' : ''}: ${parts.join('; ')}. ${same ? 'The recount matches the certified Statewide Summary.' : 'The certified Statewide Summary figure is the one shown.'}` });
  }
  for (const d of DRAWINGS) if (d.y === Y && kind === 'Primary') { notes.push({ y: Y, text: d.text }); ys.push({ label: 'Hawaii Office of Elections, ' + d.text.split(':')[0] + ' drawing results', url: d.url }); }

  for (const [k, m] of M) if (!S.has(k)) notes.push({ y: Y, text: `${el}: ${m.title}${m.party ? ' (' + m.party + ')' : ''} is in the Statewide Precinct Detail but not in the Statewide Summary` });

  // ---- contests ----
  for (const [k, m] of M) {
    let c = contest(m.title);
    const names = [...m.cands.keys()];
    const s = S.get(k);
    // seats: "Number To Vote For: N" followed by one of the contest's candidates in the certified PDF reports
    let mag = 1;
    for (const x of rawTxt.matchAll(/To Vote For:\s*(\d+)\s+(.{0,80})/g)) if (names.some(n => { const p = cand(n); return p.full && x[2].startsWith(p.full.slice(0, 40)); })) mag = Math.max(mag, +x[1]);
    if (c.local) {
      const question = names.every(n => /^(YES|NO)$/i.test(clean(n)));
      // the county whose summary report prints every choice's total (and, for candidates, every name)
      const tots = s ? [...s.cands.values()] : [...m.cands.values()];
      const hit = Object.keys(COUNTY).filter(co => tots.every(v => v === 0 || new RegExp(`(^|\\s)${fmt(v).replace(/,/g, ',')}(\\s|$)`).test(layout[co]))
        && (question || names.every(n => layout[co].includes(cand(n).full.split(',')[0]))));
      if (hit.length > 1) throw new Error(`${key} ${m.title}: county ambiguous ${hit}`);
      if (!hit.length && !question) throw new Error(`${key} ${m.title}: no county report prints it`);
      c = { ...localShape(question ? c.t : c.t.replace(/\s*\(?\bVacancy\)?$/i, ''), hit.length ? COUNTY[hit[0]] : null, question), sp: !question && c.sp };
    }
    const partisan = m.party && !/^(N|NON)$/.test(m.party);
    const primary = kind === 'Primary' && c.o !== 'b' ? (partisan ? partyName(Y, m.party) : 'nonpartisan') : null;
    for (const [n, v0] of m.cands) {
      const p = cand(n);
      const party = partisan ? partyName(Y, m.party) : m.party === 'N' ? 'NONPARTISAN' : partyName(Y, p.code); // N = the primary's Nonpartisan Ballot
      const v = v0;
      const base0 = { y: Y, el, mag, primary, sp: c.sp, party, votes: v, src };
      if (c.joint) {
        b.add({ ...base0, o: 'x', office: 'GOVERNOR', d: null, name: p.name });
        if (p.lg) b.add({ ...base0, o: 'x', office: 'LIEUTENANT GOVERNOR', d: null, name: p.lg });
      } else b.add({ ...base0, o: c.o, office: c.office, d: c.d, jur: c.jur, name: c.o === 'b' ? clean(n) : p.name });
    }
  }
}
write(ST, { authority: 'State of Hawaii Office of Elections', sources, contests: b.contests(), checks, notes });
