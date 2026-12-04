'use strict';
// Arizona: Secretary of State, State Canvass. Every contest on each official canvass ships (federal, legislature,
// statewide executive, judicial retention, propositions).
//   2016, 2018, 2024, 2026  Official canvass PDFs are scans: read from the page images and transcribed, row for row with
//         page numbers, into votedash-certified-raw/AZ/transcribed/AZ_{y}_canvass.csv; imported from there.
//   2020  Election Results Detail File (zipped XML) listed beside the Official Canvass: county and precinct votes for
//         every contest on the state canvass.
//   2022  Official Canvass PDF (text layer).
// Checks: every row's county cells summed = its printed TOTAL (canvasses); for 2020 each choice's county sum = the file's
// stated totalVotes and State votes, and its precinct sum = totalVotes (write-ins are reported per county only).
// Seats (mag): the number of candidates the canvass marks as winners (asterisk); 2020: the file's numberToElect.
const { local, unzip, text, csv, num, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const ST = 'AZ';
const b = builder(ST), checks = [], sources = {}, notes = [];
const COUNTIES = ['Apache', 'Cochise', 'Coconino', 'Gila', 'Graham', 'Greenlee', 'La Paz', 'Maricopa', 'Mohave', 'Navajo', 'Pima', 'Pinal', 'Santa Cruz', 'Yavapai', 'Yuma'];
const EXEC = /^(Governor|Secretary of State|Attorney General|State Treasurer|Superintendent of Public Instruction|State Mine Inspector|Corporation Commissioner)$/i;
const sq = s => String(s).replace(/\s+/g, ' ').trim();

// contest text as printed -> builder keys (null = not a contest, e.g. Total Ballots Cast)
function classify(t) {
  t = sq(t); let m;
  if (/^Total Ballots Cast$/i.test(t)) return null;
  if (/^President of the United States/i.test(t)) return { o: 'f', office: 'PRESIDENT', d: null };
  // "U.S. Senator (Term Expires Jan. 2023)": the contest name itself marks the unexpired term
  if ((m = t.match(/^U\.S\. Senator(.*)$/i))) return { o: 'f', office: 'U.S. SENATOR', d: null, sp: /Term Expires/i.test(m[1]) };
  if ((m = t.match(/^U\.S\. Representative in Congress - District No\. (\d+)$/i))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: m[1] };
  if ((m = t.match(/^State Senator - District No\. (\d+)$/i))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = t.match(/^State Representative - District No\. (\d+)$/i))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
  if (/^Governor and Lieutenant Governor$/i.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, ticket: true };
  if (EXEC.test(t)) return { o: 'x', office: t.toUpperCase(), d: null };
  if (/^(Shall .*retained|Justice of|Judge of)/i.test(t)) return { o: 'c', office: t, d: null };
  if (/^Proposition \d+/i.test(t)) return { o: 'b', office: 'PROPOSITION', d: t };
  throw new Error('unclassified contest: ' + t);
}
// "Katie Hobbs (DEM)", "Mark Spear (Write-In)" -> { name, party }
const cand = (s, party) => { let p = party || ''; const m = sq(s).match(/^(.*?)\s*\(([A-Z]{2,4})\)$/); if (m) { p = m[2]; s = m[1]; } return { name: sq(s).replace(/\s*\*$/, '').replace(/\(Write\s*-\s*In\)/i, '(Write-In)'), party: p }; };

// rows: [{ page, contest, party, candidate, winner, counties: [15 cells], total }] -> contests + checks
function load(y, el, rows, src, how) {
  const winners = new Map();
  for (const r of rows) { const k = sq(r.contest); winners.set(k, (winners.get(k) || 0) + (r.winner ? 1 : 0)); }
  for (const r of rows) {
    const k = classify(r.contest); if (!k) continue;
    const cells = r.counties.filter(v => v !== '' && v !== '---');
    const sum = cells.reduce((a, v) => a + num(v), 0);
    checks.push({ what: `${y} ${sq(r.contest)} ${sq(r.candidate)}: county sum = printed TOTAL (${how} p.${r.page})`, ours: sum, official: num(r.total) });
    const mag = ['b', 'c'].includes(k.o) ? 1 : Math.max(1, winners.get(sq(r.contest)));
    const add = (office, c) => b.add({ y, el, o: k.o, office, d: k.d, sp: k.sp, mag, name: c.name, party: c.party, votes: sum, src });
    if (k.ticket) {
      const [g, lg] = sq(r.candidate).split(' / ');
      add('GOVERNOR', cand(g, r.party));
      if (lg) add('LIEUTENANT GOVERNOR', cand(lg, r.party));
    } else add(k.office, cand(r.candidate, r.party));
  }
}

// ---------- scans, transcribed ----------
const SCANS = {
  2016: 'https://apps.azsos.gov/election/2016/General/Official%20Signed%20State%20Canvass.pdf',
  2018: 'https://apps.azsos.gov/election/2018/2018_1203_signed_official_statewide_canvass.pdf',
  2024: 'https://apps.azsos.gov/election/2024/ge/canvass/20241105_GeneralCanvass_Signed.pdf',
  2026: 'https://apps.azsos.gov/election/2026/canvass/2026-GE-Canvass-Signed.pdf',
};
for (const [y, url] of Object.entries(SCANS)) {
  const src = { url, label: `Arizona Secretary of State, ${y} General Election Official Canvass (scan, transcribed)` };
  sources[y] = [{ label: src.label, url }];
  const t = csv(text(local(ST, `transcribed/AZ_${y}_canvass.csv`))).filter(r => r.length > 1);
  const H = t[0]; if (H.slice(5, 20).join('|') !== COUNTIES.join('|') || H[20] !== 'TOTAL') throw new Error(y + ' transcription header');
  const rows = t.slice(1).map(r => ({ page: r[0], contest: r[1], party: r[2], candidate: r[3], winner: r[4] === '1', counties: r.slice(5, 20), total: r[20] }));
  load(+y, `${y} General Election`, rows, src, 'scan');
  notes.push({ y: +y, text: `Read from the scanned ${y} General Election Official Canvass (Arizona Secretary of State); figures transcribed from the page images with page numbers.` });
}
notes.push({ y: 2024, text: 'The Secretary of State\'s 2024 election page also links a court-ordered recount order and report for Legislative District 2; that document is not in hand, so LD2 figures here are the canvass\'s.' });
notes.push({ y: 2026, text: 'The Secretary of State\'s 2026 election page also links recount documents for Legislative District 27 (Report-Recount-Results-LD27.pdf, Order-Certifiying-Recount-Results-LD27.pdf); they are not in hand, so LD27 figures here are the canvass\'s.' });

// ---------- 2020: Results Detail XML ----------
{
  const y = 2020;
  const url = 'https://apps.azsos.gov/election/2020/resultsdetail_2020generalxml.zip';
  const src = { url, label: 'Arizona Secretary of State, 2020 General Election Results Detail File (XML)' };
  sources[y] = [{ label: src.label, url }];
  notes.push({ y, text: 'The 2020 official canvass PDF is a scan; figures come from the Election Results Detail File the Secretary of State lists beside it (its state ballots cast, 3,420,565, is the canvass figure per the survey of that page).' });
  const x = text(unzip(local(ST, 'vd_AZ_2020_results_detail_xml.zip')).find(p => /\.xml$/i.test(p)));
  const attr = (s, n) => { const m = s.match(new RegExp(`\\b${n}="([^"]*)"`)); return m ? m[1] : null; };
  const unesc = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  for (const cm of x.matchAll(/<contest ([^>]*)>([\s\S]*?)<\/contest>/g)) {
    const name = sq(unesc(attr(cm[1], 'contestLongName')));
    const k = classify(name);
    const mag = +attr(cm[1], 'numberToElect') || 1;
    for (const ch of cm[2].matchAll(/<choice ([^>]*)>([\s\S]*?)<\/choice>/g)) {
      const cname = unesc(attr(ch[1], 'choiceName')), party = attr(ch[1], 'party') || '';
      const wi = attr(ch[1], 'isWriteIn') === 'true';
      // "Last, First" -> "First Last"; write-ins keep a (Write-In) tag
      const nm = (k.o === 'b' ? cname : cname.replace(/^([^,]+),\s*(.+)$/, '$2 $1')).trim() + (wi ? ' (Write-In)' : '');
      let sum = 0, psum = 0, stateVotes = null;
      for (const j of ch[2].matchAll(/<jurisdiction key="(\d+)" name="[^"]*" votes="(\d+)">([\s\S]*?)<\/jurisdiction>/g)) {
        if (j[1] === '0') { stateVotes = +j[2]; continue; }
        sum += +j[2];
        b.add({ y, el: '2020 General Election', ...k, mag: k.o === 'b' || k.o === 'c' ? 1 : mag, name: nm, party, votes: j[2], src });
        for (const p of j[3].matchAll(/<precinct key="\d+" name="[^"]*" votes="(\d+)"/g)) psum += +p[1];
      }
      const what = `${y} ${name} ${nm}`;
      checks.push({ what: `${what}: county sum = stated totalVotes`, ours: sum, official: +attr(ch[1], 'totalVotes') });
      checks.push({ what: `${what}: county sum = stated State votes`, ours: sum, official: stateVotes });
      if (!wi) checks.push({ what: `${what}: precinct sum = stated totalVotes`, ours: psum, official: +attr(ch[1], 'totalVotes') });
    }
  }
}

// ---------- 2022: Official Canvass PDF (text layer) ----------
{
  const y = 2022;
  const url = 'https://apps.azsos.gov/election/2022/General/canvass/2022dec05_general_election_canvass_web.pdf';
  const src = { url, label: 'Arizona Secretary of State, 2022 General Election Official Canvass' };
  sources[y] = [{ label: src.label, url }];
  const t = execFileSync('pdftotext', ['-table', '-enc', 'UTF-8', local(ST, 'vd_AZ_2022_state_canvass.pdf'), '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  const HEAD = /^(U\.S\.|State Senator|State Representative|Governor|Secretary of State|Attorney General|State Treasurer|Superintendent|State Mine|Corporation|Justice of|Judge of|PROPOSITION \d+)/i;
  const DATA = /^(.*?)\s+((?:(?:[\d,]+|---)\s+){15}[\d,]+)$/;
  const rows = []; let page = 1, head = null, sub = null, subOpen = false, cur = null;
  for (const raw of t.split(/\r?\n/)) {
    if (raw.includes('\f')) page++;
    const h = sq(raw); if (!h) continue;
    let m;
    if ((m = h.match(DATA))) {
      const label = m[1];
      if (/^(Total Eligible Registration|Total Ballots Cast|Precincts)$/i.test(label)) { head = null; continue; }
      if (!head) throw new Error('2022 data row without contest: ' + h);
      const v = m[2].split(' ');
      const pm = label.match(/^\(([A-Z]{2,4})\)\s*(.*)$/);
      cur = { page, contest: sub ? `${head} - ${sub}` : head, party: pm ? pm[1] : '', candidate: pm ? pm[2] : label, winner: /\*\s*$/.test(label), counties: v.slice(0, 15), total: v[15] };
      rows.push(cur); subOpen = false; continue;
    }
    if (/^(\* Winner|Page \d+|Voter Turnout Percent|STATE OF ARIZONA|Report Date|Compiled and Issued|\d{4} General Election|Santa$|Apache )/.test(h)) { cur = null; continue; }
    if (HEAD.test(h)) { head = h; sub = null; subOpen = /^PROPOSITION/i.test(h) || /^(Justice|Judge) of/i.test(h); cur = null; continue; }
    if (cur && (/-$/.test(cur.candidate) || /^(-?In\)|.*\(Write-In\))$/.test(h))) { cur.candidate += (/-$/.test(cur.candidate) || /^-/.test(h) ? '' : ' ') + h; continue; }
    if (head && /^(Justice|Judge) of/i.test(head) && !cur) { sub = h; continue; } // judge's name
    if (head && /^(Justice|Judge) of/i.test(head) && cur) { sub = h; cur = null; continue; }
    if (head && /^PROPOSITION/i.test(head) && subOpen) { sub = sub ? sub + ' ' + h : h; continue; } // proposition subtitle
    throw new Error('2022 unparsed line: ' + h);
  }
  // candidate rows keep their winner asterisk in the text; strip it and the party wrap
  for (const r of rows) { r.winner = r.winner || /\*\s*$/.test(r.candidate); r.candidate = sq(r.candidate.replace(/\*\s*$/, '')).replace(/""/g, '"'); }
  // retention: contest = court - judge; proposition: "PROPOSITION n - subtitle"
  load(y, '2022 General Election', rows, src, 'canvass');
}

write(ST, { authority: 'Arizona Secretary of State', sources, contests: b.contests(), checks, notes });
