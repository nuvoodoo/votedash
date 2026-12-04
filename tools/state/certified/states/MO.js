'use strict';
// Missouri: Secretary of State, Elections Division; returns certified by the Board of State Canvassers.
// 2016, 2018, 2022, 2024: "Grand Totals" PDF ("Official Election Returns ... As announced by the Board of State
// Canvassers"), one block per contest with a "Total Votes" line. Check: summed candidates = Total Votes, per contest;
// and every legislative/statewide candidate's grand total = the "Total" row of the county PDF ("OFFICIAL RESULTS",
// second official file).
// 2020: the Grand Totals PDF posted for 2020 is headed "Unofficial Election Returns", so votes come from the county PDF
// ("OFFICIAL RESULTS"): county rows are summed and checked against the PDF's own Total row and Total column. That PDF
// prints statewide candidates' names run together across columns, so the names (only) are taken from the 2020 Grand
// Totals file, and only after confirming that their concatenation equals the official PDF's header line.
// Recounts: the 2020 HD 21 and 2022 HD 17 recount certifications superseded the canvass; they are scanned images with
// no text, so those two contests are left out rather than published with superseded numbers.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { get, builder, write } = require('../lib');
const st = 'MO';
const B = 'https://www.sos.mo.gov/CMSImages/ElectionResultsStatistics/';
const GT = { 2016: '2016GeneralElection.pdf', 2018: '2018GeneralElection.pdf', 2020: 'November3_2020GeneralElection.pdf', 2022: '2022GeneralElection.pdf', 2024: '2024GeneralElection.pdf' };
const CO = { 2016: 'ActualResults-November82016-GeneralElection.pdf', 2018: 'ActualResults-November62018-FINAL.pdf', 2020: 'ActualResults-November32020.pdf', 2022: 'ActualResults-November82022.pdf', 2024: 'ActualResults-November52024.pdf' };
const SUPERSEDED = { 2020: ['l', '21'], 2022: ['l', '17'] }; // recount certifications (image-only)
// Senate seats up in a regular year: odd districts in 2016/2020/2024, even in 2018/2022; any other Senate contest is a special
const senateSp = (y, d) => (+d % 2 === 1) !== (y % 4 === 0);
const EXEC = { 'GOVERNOR': 'GOVERNOR', 'LT. GOVERNOR': 'LIEUTENANT GOVERNOR', 'LIEUTENANT GOVERNOR': 'LIEUTENANT GOVERNOR', 'SECRETARY OF STATE': 'SECRETARY OF STATE', 'TREASURER': 'STATE TREASURER', 'STATE TREASURER': 'STATE TREASURER', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE AUDITOR': 'STATE AUDITOR' };

// xpdf pdftotext modes (lib.pdf only offers -layout, which scrambles these files)
const pdfx = (f, mode) => execFileSync('pdftotext', [mode, f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const n = s => Number(String(s).replace(/,/g, ''));

// ---- Grand Totals (-table): "Office (n of n Precincts Reported)", candidate lines "Name  Party  1,234  5.6%" (columns
// two or more spaces apart), "Total Votes  N". Lines that are not one of these inside a contest are kept in c.bad.
const PARTIES = ['Republican', 'Democratic', 'Libertarian', 'Green', 'Constitution', 'Independent', 'Write-in', 'Write-In', 'Better'];
function grandTotals(f) {
  const L = pdfx(f, '-table').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const out = []; let cur = null;
  for (const s of L) {
    const w = s.replace(/\s+/g, ' ');
    let m = w.match(/^(.+?) \(\d+ of \d+ Precincts Reported\)$/);
    if (m) { cur = { office: m[1], cands: [], total: null, bad: '' }; out.push(cur); continue; }
    if (!cur || cur.total != null) continue;
    if ((m = w.match(/^Total Votes ([\d,]+)$/))) { cur.total = n(m[1]); continue; }
    if (/^(\*Election Result as of .*|Office\/Candidate Name\/Ballot Issue Party Votes % of Votes|Election Results|Official Election Returns|State of Missouri - .*|As announced by the Board of State Canvassers.*)$/.test(w)) continue; // page furniture
    const p = s.split(/\s{2,}/);
    if (p.length >= 3 && /^[\d.]+%$/.test(p[p.length - 1]) && /^[\d,]+$/.test(p[p.length - 2])) {
      // name (may itself contain wide gaps) then party; the party is the last column before the votes
      const head = p.slice(0, -2), last = head[head.length - 1];
      const hasParty = head.length > 1 && PARTIES.includes(last.replace(/\s+/g, ' '));
      if (head.length > 1 && !hasParty) cur.bad += ' [' + s + ']';
      cur.cands.push({ name: (hasParty ? head.slice(0, -1) : head).join(' ').replace(/\s+/g, ' '), party: hasParty ? last : '', votes: n(p[p.length - 2]) });
      continue;
    }
    cur.bad += ' [' + s + ']';
  }
  return out;
}

// ---- county PDF (-table): header "Office  Party  Party", names line ("District N  Name  Name  Total" for districts),
// county rows "County  123  456  579", "Total" row. Wide contests continue on later pages with further columns.
// office labels sometimes carry extra spaces between their words ("Secretary    of  State")
const OFF = /^(State\s+Senator|State\s+Representative|Governor|Lieutenant\s+Governor|Secretary\s+of\s+State|State\s+Treasurer|Treasurer|Attorney\s+General|State\s+Auditor|Auditor)(\s{2,}(.*))?$/;
function countyPdf(f) {
  const L = pdfx(f, '-table').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const contests = new Map(); let seg = null, expectNames = null;
  for (const s of L) {
    if (/^(Missouri Office of Secretary of State|OFFICIAL RESULTS|General Election - )/.test(s)) continue;
    // one Total cell in 2016 (Attorney General) is printed in spreadsheet notation, "3E+06": kept as unreadable (null)
    const row = s.match(/^(\S.*?)\s{2,}(\d+(?:\s+(?:\d+|\dE\+\d+))*)$/);
    if (expectNames) {
      const h = expectNames; expectNames = null;
      let d = null, names = s;
      const dm = s.match(/^District\s+(\d+)\s{2,}(.*)$/); if (dm) { d = dm[1]; names = dm[2]; }
      const key = h.office + '|' + d;
      let c = contests.get(key); if (!c) contests.set(key, c = { office: h.office, d, segs: new Map() });
      const sk = names.replace(/\s+/g, ' '); // column spacing of the header differs from page to page
      seg = c.segs.get(sk); if (!seg) c.segs.set(sk, seg = { names, parties: h.parties, sums: null, total: null });
      continue;
    }
    if (row && seg) {
      const v = row[2].split(/\s+/).map(t => /E/.test(t) ? null : Number(t));
      if (row[1] === 'Total') { seg.total = v; continue; }
      if (seg.sums && seg.sums.length !== v.length) throw new Error(`${f}: ${row[1]} has ${v.length} columns, expected ${seg.sums.length} in ${seg.names}`);
      seg.sums = (seg.sums || v.map(() => 0)).map((x, i) => x + v[i]);
      continue;
    }
    const m = s.match(OFF);
    if (m) { expectNames = { office: m[1].replace(/\s+/g, ' ').replace(/^Auditor$/, 'State Auditor'), parties: (m[3] || '').split(/\s{2,}/).filter(Boolean) }; seg = null; continue; }
    seg = null; // any other office: ignore until the next one of ours
  }
  return [...contests.values()];
}

const b = builder(st), checks = [], sources = {};
const skip = (y, o, d) => SUPERSEDED[y] && SUPERSEDED[y][0] === o && SUPERSEDED[y][1] === String(d);

for (const y of [2016, 2018, 2020, 2022, 2024]) {
  const gtUrl = B + GT[y], coUrl = B + CO[y];
  const gtSrc = { url: gtUrl, label: `Missouri SoS ${y} General Election, Official Election Returns (Grand Totals)` };
  const coSrc = { url: coUrl, label: `Missouri SoS ${y} General Election, Official Results by County` };
  const gt = grandTotals(get(st, gtUrl));
  const co = countyPdf(get(st, coUrl));
  const coBy = new Map(co.map(c => [(EXEC[c.office.toUpperCase()] || c.office.toUpperCase()) + '|' + c.d, c]));
  // county contest -> [{ name, party, votes(summed rows), stated(Total row) }], total column summed + stated
  const coCands = (c, dict) => {
    const segs = [...c.segs.values()], cols = [];
    for (const s of segs) {
      if (!s.total) throw new Error(`${y} ${c.office} ${c.d}: no Total row in segment ${s.names}`);
      s.total.forEach((v, i) => cols.push({ sum: s.sums[i], stated: v, seg: s, i }));
    }
    const totalCol = cols.pop();
    let names;
    if (dict) names = dict;
    else {
      const raw = segs.map(s => s.names.replace(/\s{2,}Total$/, '').split(/\s{2,}/)).flat();
      const parties = segs.map(s => s.parties).flat();
      if (raw.length !== cols.length || parties.length !== cols.length) return { err: `names/parties ${raw.length}/${parties.length} vs ${cols.length} columns` };
      names = raw.map((nm, i) => ({ name: nm, party: parties[i] }));
    }
    if (names.length !== cols.length) return { err: `${names.length} names vs ${cols.length} columns` };
    return { cands: cols.map((c, i) => ({ ...names[i], votes: c.sum, stated: c.stated })), totalCol };
  };

  if (y !== 2020) {
    sources[y] = [gtSrc, coSrc];
    for (const c of gt) {
      let o, d = null, office;
      const lm = c.office.match(/^State (Senator|Representative) - District (\d+)$/);
      if (lm) { o = lm[1] === 'Senator' ? 'u' : 'l'; d = lm[2]; office = 'STATE ' + lm[1].toUpperCase(); }
      else if (EXEC[c.office.toUpperCase()]) { o = 'x'; office = EXEC[c.office.toUpperCase()]; }
      else continue;
      if (skip(y, o, d)) continue;
      if (c.bad) throw new Error(`${y} ${c.office}: unparsed text ${c.bad}`);
      const sp = o === 'u' && senateSp(y, d);
      for (const k of c.cands) b.add({ y, o, office, d, sp, name: k.name, party: k.party, votes: k.votes, writein: /^write-in$/i.test(k.party), src: gtSrc });
      checks.push({ what: `${y} ${c.office}: candidates summed vs Total Votes`, ours: c.cands.reduce((a, k) => a + k.votes, 0), official: c.total });
      // second official file: county PDF Total row, candidate by candidate (same order as the grand totals)
      const cc = coBy.get(office + '|' + d);
      if (!cc && y === 2016 && o === 'u' && d === '4') {
        // the 2016 SD 4 special is not in the county PDF; its own official special-election PDF is the second file
        const spUrl = B + 'SpecialElectionNovember8_2016StateSenator-District4.pdf';
        const s4 = grandTotals(get(st, spUrl)).find(x => x.office === 'State Senator - District 4');
        sources[y].push({ url: spUrl, label: 'Missouri SoS Special Election, State Senate District 4, November 8, 2016 (Official Election Results)' });
        c.cands.forEach(k => checks.push({ what: `2016 SD 4 special ${k.name}: grand total vs special-election PDF`, ours: k.votes, official: (s4.cands.find(x => x.name === k.name) || {}).votes }));
        checks.push({ what: '2016 SD 4 special: Total Votes vs special-election PDF Total Votes', ours: c.total, official: s4.total });
        continue;
      }
      if (!cc) { checks.push({ what: `${y} ${c.office}: contest found in county PDF`, ours: 'missing', official: 'present' }); continue; }
      const r = coCands(cc, c.cands.map(k => ({ name: k.name, party: k.party })));
      if (r.err) { checks.push({ what: `${y} ${c.office}: county PDF columns`, ours: r.err, official: 'match' }); continue; }
      c.cands.forEach((k, i) => checks.push({ what: `${y} ${c.office} ${k.name}: grand total vs county PDF Total row`, ours: k.votes, official: r.cands[i].stated }));
    }
  } else {
    sources[y] = [coSrc];
    // Where the county PDF's header columns cannot be split cleanly (names with inner gaps, names run together), the
    // header's own words are split using the word counts of the same contest's names in the Grand Totals file; names
    // and parties printed in the official county PDF are what is kept.
    const gtKey = c => { const lm = c.office.match(/^(State (?:Senator|Representative)) - District (\d+)$/); return lm ? lm[1].toUpperCase() + '|' + lm[2] : (EXEC[c.office.toUpperCase()] || '') + '|null'; };
    const dictBy = new Map(gt.map(c => [gtKey(c), c.cands]));
    for (const c of co) {
      const office = EXEC[c.office.toUpperCase()] || c.office.toUpperCase();
      const o = c.office === 'State Senator' ? 'u' : c.office === 'State Representative' ? 'l' : 'x';
      if (skip(y, o, c.d)) continue;
      let dict = null;
      const segs = [...c.segs.values()];
      const ncols = segs.reduce((a, s) => a + s.total.length, 0) - 1;
      const split = segs.map(s => s.names.replace(/\s{2,}Total$/, '').split(/\s{2,}/)).flat();
      const parties = segs.map(s => s.parties).flat();
      if (split.length !== ncols || parties.length !== ncols) {
        const g = dictBy.get(office + '|' + c.d); if (!g) throw new Error(`2020 no name list for ${office} ${c.d}`);
        const words = split.join(' ').split(/\s+/);
        const counts = g.map(k => k.name.trim().split(/\s+/).length);
        if (counts.reduce((a, x) => a + x, 0) !== words.length || g.length !== ncols) throw new Error(`2020 ${office} ${c.d}: cannot split header "${words.join(' ')}" by "${g.map(k => k.name).join(' | ')}"`);
        let at = 0;
        dict = g.map((k, i) => ({ name: words.slice(at, at += counts[i]).join(' '), party: parties.length === ncols ? parties[i] : k.party }));
      }
      const r = coCands(c, dict);
      if (r.err) throw new Error(`2020 ${c.office} ${c.d}: ${r.err}`);
      const sp = o === 'u' && senateSp(y, c.d);
      for (const k of r.cands) {
        b.add({ y, o, office, d: c.d, sp, name: k.name, party: k.party, votes: k.votes, writein: /^write-in$/i.test(k.party), src: coSrc });
        checks.push({ what: `2020 ${c.office} ${c.d || ''} ${k.name}: county rows summed vs Total row`, ours: k.votes, official: k.stated });
      }
      checks.push({ what: `2020 ${c.office} ${c.d || ''}: candidates summed vs Total column`, ours: r.cands.reduce((a, k) => a + k.votes, 0), official: r.totalCol.stated });
    }
  }
}

write(st, { authority: 'Missouri Secretary of State, Elections Division (returns certified by the Board of State Canvassers)', sources, contests: b.contests(), checks });
