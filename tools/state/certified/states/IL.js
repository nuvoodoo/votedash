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

const b = builder(ST), checks = [], sources = {}, notes = [];
const pageOf = new Map(); // election -> Map(contest title -> page block)
for (const [id, el] of ELECTIONS) {
  const y = el.slice(0, 4), Y = +y, general = / GENERAL ELECTION$/.test(el), primary = / PRIMARY$/.test(el);
  const pre = general && Y <= 2024 ? `${y}_totals` : `${id}_landing`; // the 2016-2024 general pages were saved under their year
  const landing = `${SITE}/electionoperations/ElectionVoteTotals.aspx?ID=${id}`;
  const first = text(get(ST, landing, `${pre}.html`));
  const tabs = [...new Set([...first.matchAll(/href="(ElectionVoteTotals\.aspx\?ID=[^"]+&amp;OfficeType=[^"]+)"[^>]*>([\s\S]{0,80}?)<\/a>/g)].map(m => unesc(m[1]) + '\t' + m[2].replace(/<[^>]+>/g, '').trim()))];
  const pages = [[first, false], ...tabs.map((t, i) => { const [href, label] = t.split('\t'); return [text(get(ST, `${SITE}/electionoperations/${href}`, `${pre === `${y}_totals` ? pre + '_tab' : pre.replace('landing', 'tab')}${i}.html`)), /Judicial/i.test(label)]; })];
  const seen = new Map();
  for (const [html, jud] of pages) for (const bl of blocks(html)) if (!seen.has(bl.name)) seen.set(bl.name, { ...bl, jud });
  pageOf.set(el, seen);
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

// ---- The Board's "Downloadable Vote Totals" (electionoperations/DownloadVoteTotals.aspx): per election a Candidate Totals
// file (tab-delimited) of EVERY contest the Board canvasses, including those the vote-totals pages leave out: judicial
// retention, constitutional amendments, regional superintendents of schools and other multi-county offices, State Central
// Committee and national convention delegates (primaries), and the 2025 consolidated election's multi-county offices.
// Contests on the vote-totals pages are checked candidate by candidate against the file; the rest ship from the file.
// For 2026 the Board publishes only the Official Vote canvass PDFs; their contest summaries for the offices not on the
// pages were read from the PDFs' text (rebuilt from word positions; transcribed/2026G?_officialvote_summaries.csv, every
// contest's printed percentages reconciled) and judicial vacancy figures are checked against the pages.
const DL = `${SITE}/electionoperations/DownloadVoteTotals.aspx`;
const TOT = { 50: 'GP2016Tot.txt', 51: 'GE2016Tot.txt', 53: '2018GPTot.txt', 54: 'GE2018Tot.txt', 56: 'GP2020Tot.txt', 58: 'GE2020Tot.txt',
  61: '2022GPTotals.txt', 62: '2022GETotals.txt', 65: 'GP2024Tot.txt', 66: 'GE2024Tot.txt', 68: '2025CETot.txt' };
const fs = require('fs'), path = require('path');
const RAWIL = path.join(require('../lib').RAW, ST);
const field = s => { s = s.trim(); return /^".*"$/.test(s) ? s.slice(1, -1).replace(/""/g, '"') : s; };
const nk = s => String(s).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const ORD = { FIRST: 1, SECOND: 2, THIRD: 3, FOURTH: 4, FIFTH: 5, SIXTH: 6, SEVENTH: 7, EIGHTH: 8, NINTH: 9, TENTH: 10, ELEVENTH: 11, TWELFTH: 12,
  THIRTEENTH: 13, FOURTEENTH: 14, FIFTEENTH: 15, SIXTEENTH: 16, SEVENTEENTH: 17, EIGHTEENTH: 18, NINETEENTH: 19, TWENTIETH: 20 };
const PARTY = { DEM: 'DEMOCRATIC', REP: 'REPUBLICAN' };
for (const [id, el] of ELECTIONS) {
  if (!TOT[id]) continue;
  const y = el.slice(0, 4), Y = +y, primary = / PRIMARY$/.test(el), file = TOT[id];
  const L = fs.readFileSync(path.join(RAWIL, 'downloads', file), 'latin1').split(/\r?\n/).filter(l => l.trim());
  const H = L[0].split('\t').map(field);
  const rows = L.slice(1).map(l => { const v = l.split('\t'); return Object.fromEntries(H.map((k, i) => [k, field(v[i] || '')])); });
  const src = { url: DL, label: `Illinois State Board of Elections, ${el} candidate totals (${file})` };
  (sources[y] = sources[y] || []).push({ label: `Illinois State Board of Elections, ${el} candidate totals (${file}, Downloadable Vote Totals)`, url: DL });
  const page = pageOf.get(el) || new Map(), byOffice = new Map();
  for (const r of rows) { if (!byOffice.has(r.OfficeName)) byOffice.set(r.OfficeName, []); byOffice.get(r.OfficeName).push(r); }
  for (const [office, rs] of byOffice) {
    const name = r => [r.CanFirstName, r.CanLastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const bl = page.get(office.replace(/\s+/g, ' ').trim());
    if (bl) { // on the vote-totals page: every candidate's figure in the file against the page
      const onPage = new Map(bl.cands.map(x => [nk(x.name), x]));
      for (const r of rs) {
        let x = onPage.get(nk(name(r)));
        if (!x) { // the same surname spelled differently on the page (one unmatched page candidate with that surname)
          const alt = [...onPage.entries()].filter(([k]) => k.split(' ').pop() === nk(r.CanLastName).split(' ').pop());
          if (alt.length === 1 && rs.filter(q => nk(q.CanLastName).split(' ').pop() === nk(r.CanLastName).split(' ').pop()).length === 1) {
            x = alt[0][1];
            notes.push({ y: Y, text: `${el} ${office}: the candidate totals file ${file} spells the candidate "${name(r)}", the vote-totals page "${x.name}".` });
          }
        }
        checks.push({ what: `${y} ${el} ${office}: ${name(r)} (candidate totals file ${file} vs vote-totals page)`, ours: +r.Votes, official: x ? x.votes : 0 });
        if (x) onPage.delete(nk(x.name));
      }
      for (const x of onPage.values()) checks.push({ what: `${y} ${el} ${office}: ${x.name} on the vote-totals page, not in the candidate totals file ${file}`, ours: 0, official: x.votes });
      continue;
    }
    const g = (rs[0].BallotGroup || '').trim(), mag = +rs[0].VoteFor || 1;
    let c, m;
    if (/^R[ABC]$/.test(g) || / RETAIN /.test(office)) c = { o: 'c', office };
    // the Official Vote canvass titles the 2024 ballot group 2A "STATEWIDE ADVISORY QUESTION"
    else if (/^\d+A$/.test(g)) c = { o: 'b', office: /^For the proposed/i.test(office) ? 'CONSTITUTIONAL AMENDMENT' : 'STATEWIDE ADVISORY QUESTION', d: office };
    else if ((m = office.match(/^(\d+)(?:ST|ND|RD|TH) STATE CENTRAL (COMMITTEE\w+)$/))) c = { o: 'k', office: 'STATE CENTRAL ' + m[2], d: m[1], jur: 'Illinois' };
    else if ((m = office.match(/^(\d+)(?:ST|ND|RD|TH) (.*DELEGATE.*)$/))) c = { o: 'k', office: m[2], d: m[1], jur: 'Illinois' };
    else if ((m = office.match(/^(.+?)\s*(?:-\s*)?(SUPERINTENDENT OF SCHOOLS|SUPERENTENDENT OF SCHOOLS|SUPT\. OF SCHOOLS|SUP OF SCHOOLS)$/))) c = { o: 'k', office: 'REGIONAL SUPERINTENDENT OF SCHOOLS', jur: m[1].replace(/\s*-\s*$/, '') };
    else if (/^[A-Z]{1,2}$/.test(g) && /^(A|B|F|J|L[A-D])$/.test(g)) { try { c = contestOf(office.replace(/\s+/g, ' '), /^L/.test(g)); } catch (e) { c = { o: 'k', office }; } }
    else c = { o: 'k', office };
    for (const r of rs) {
      const party = r.PartyName || r.PartyAbbrev || '';
      b.add({ y: Y, el, o: c.o, office: c.office, d: c.d || null, jur: c.jur || null, mag, primary: primary ? (party || 'nonpartisan') : null, name: name(r), party, votes: +r.Votes, src });
    }
  }
}
notes.push({ y: 2019, text: 'The Board lists the 2019, 2021 and 2023 consolidated elections with no contests; local elections are canvassed by the local election authorities, and the Board publishes no candidate totals file for those years.' });

// 2026 Official Vote PDFs: contests not on the vote-totals pages
const OV = { '2026 GENERAL PRIMARY': '2026GP', '2026 GENERAL ELECTION': '2026GE' };
const readCsv = f => { const r = csv(fs.readFileSync(path.join(RAWIL, 'transcribed', f), 'utf8')).filter(x => x.length > 1); const h = r[0]; return r.slice(1).map(v => Object.fromEntries(h.map((k, i) => [k, v[i]]))); };
for (const [el, tag] of Object.entries(OV)) {
  const primary = / PRIMARY$/.test(el), y = el.slice(0, 4);
  const pdfName = `${tag}OfficialVote.pdf`, url = `${DL}`;
  (sources[y] = sources[y] || []).push({ label: `Illinois State Board of Elections, ${el} Official Vote canvass (${pdfName}, Downloadable Vote Totals); contest summaries read from the PDF`, url });
  notes.push({ y: 2026, text: `Retention, regional superintendent of schools and State Central Committee results of the ${el} were read from the Board's ${pdfName} (official canvass); the Board publishes no candidate totals file for 2026.` });
  // page candidates by name, for the vacancy cross-check
  const pageC = new Map(); for (const bl of (pageOf.get(el) || new Map()).values()) for (const x of bl.cands) pageC.set(nk(x.name) + '|' + (primary ? x.party : ''), x);
  const byC = new Map(); for (const r of readCsv(`${tag}_officialvote_summaries.csv`)) { const k = r.pdf_page + '|' + r.contest; if (!byC.has(k)) byC.set(k, []); byC.get(k).push(r); }
  for (const rs of byC.values()) {
    const parts = rs[0].contest.split(' | '), head = parts[0].toUpperCase(), src = { url, label: `Illinois State Board of Elections, ${el} Official Vote (${pdfName}, page ${rs[0].pdf_page}): ${parts.join(', ')}` };
    const retain = parts.find(p => /^RETAIN /i.test(p));
    let c = null;
    if (retain) c = { o: 'c', office: head, d: parts.slice(1).filter(p => p !== retain).join(', ') + ' - ' + retain.toUpperCase() };
    else if (/^REGIONAL SUPER/.test(head)) c = { o: 'k', office: 'REGIONAL SUPERINTENDENT OF SCHOOLS', jur: parts.slice(1).join(' ').replace(/^\(|\)$/g, '').replace(/ COUNTIES$/i, '') };
    else if (/^STATE CENTRAL/.test(head)) c = { o: 'k', office: 'STATE CENTRAL COMMITTEEPERSON', d: String(ORD[(parts[1] || '').split(' ')[0].toUpperCase()] || parts[1]), jur: 'Illinois' };
    if (!c) { // judicial vacancy: on the vote-totals pages; check the PDF's figures against them
      for (const r of rs) {
        const x = pageC.get(nk(r.candidate) + '|' + (primary ? PARTY[r.party] || r.party : ''));
        checks.push({ what: `${y} ${el} ${parts.join(', ')}: ${r.candidate} (Official Vote PDF page ${r.pdf_page} vs vote-totals page)`, ours: +r.votes, official: x ? x.votes : 0 });
      }
      continue;
    }
    for (const r of rs) {
      const party = PARTY[r.party] || r.party;
      if (r.writein) { b.add({ y: +y, el, ...c, primary: primary ? party : null, name: r.candidate, votes: +r.votes, writein: true, src }); continue; }
      b.add({ y: +y, el, ...c, primary: primary ? (party || 'nonpartisan') : null, name: r.candidate, party, votes: +r.votes, src });
    }
  }
}

// Lieutenant Governor: Illinois elects Governor and Lieutenant Governor jointly; the vote-totals pages name the governor only.
// The running mates are printed on the Official Vote canvass PDFs (read from the page images: transcribed/governor_tickets.csv);
// the Lieutenant Governor contest carries each ticket's figures from the vote-totals page.
const tickets = readCsv('governor_tickets.csv');
for (const el of new Set(tickets.map(t => t.election))) {
  const y = el.slice(0, 4), primary = / PRIMARY$/.test(el), bl = (pageOf.get(el) || new Map()).get('GOVERNOR AND LIEUTENANT GOVERNOR');
  if (!bl) throw new Error('no governor contest for ' + el);
  const ts = tickets.filter(t => t.election === el), src = { url: DL, label: `Illinois State Board of Elections, ${el}: Governor and Lieutenant Governor (running mates from ${ts[0].file}, page ${ts[0].printed_page})` };
  notes.push({ y: +y, text: `${el}: the Lieutenant Governor contest repeats each Governor and Lieutenant Governor ticket's votes, with the running mates as printed in the Board's ${ts[0].file} (page ${ts[0].printed_page}), read from the page image.` });
  let named = 0;
  for (const x of bl.cands) {
    if (!x.party) continue;
    const t = ts.find(t => nk(t.governor) === nk(x.name));
    checks.push({ what: `${y} ${el} Governor and Lieutenant Governor: ${x.name} ticket (Official Vote PDF vs vote-totals page)`, ours: t ? +t.votes : 0, official: x.votes });
    if (!t) { notes.push({ y: +y, text: `${el}: ${x.name} (Governor) has no running mate printed in ${ts[0].file}; not in the Lieutenant Governor contest.` }); continue; }
    named += x.votes;
    b.add({ y: +y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', primary: primary ? x.party : null, name: t.lieutenant_governor, party: x.party, votes: x.votes, src });
  }
  if (!primary && bl.total != null && bl.total - named > 0) b.add({ y: +y, el, o: 'x', office: 'LIEUTENANT GOVERNOR', name: 'WRITE-IN', votes: bl.total - named, writein: true, src });
}

write(ST, { authority: 'Illinois State Board of Elections', sources, contests: b.contests(), checks, notes });
