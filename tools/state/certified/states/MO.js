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
// Recounts: the 2020 HD 21 and 2022 HD 17 recount certifications supersede the canvass (see recount() below).
// Every contest of every Grand Totals file is imported (federal, statewide, legislative, judicial incl. retention, ballot
// measures), and every other election on the SoS results index: primaries, presidential preference primaries and the
// special elections it lists (OTHER below). The 2026 general election comes from its county PDF ("OFFICIAL RESULTS"; the index
// posts no Grand Totals file for it), which carries every contest: see the 2026 block below.
const fs = require('fs');
const { execFileSync } = require('child_process');
const path = require('path');
const { RAW, get, local, text, csv, builder, write } = require('../lib');
const missing = []; // listed files not yet collected
const st = 'MO';
const B = 'https://www.sos.mo.gov/CMSImages/ElectionResultsStatistics/';
const GT = { 2016: '2016GeneralElection.pdf', 2018: '2018GeneralElection.pdf', 2020: 'November3_2020GeneralElection.pdf', 2022: '2022GeneralElection.pdf', 2024: '2024GeneralElection.pdf' };
const CO = { 2016: 'ActualResults-November82016-GeneralElection.pdf', 2018: 'ActualResults-November62018-FINAL.pdf', 2020: 'ActualResults-November32020.pdf', 2022: 'ActualResults-November82022.pdf', 2024: 'ActualResults-November52024.pdf' };
const EXEC = { 'GOVERNOR': 'GOVERNOR', 'LT. GOVERNOR': 'LIEUTENANT GOVERNOR', 'LIEUTENANT GOVERNOR': 'LIEUTENANT GOVERNOR', 'SECRETARY OF STATE': 'SECRETARY OF STATE', 'TREASURER': 'STATE TREASURER', 'STATE TREASURER': 'STATE TREASURER', 'ATTORNEY GENERAL': 'ATTORNEY GENERAL', 'STATE AUDITOR': 'STATE AUDITOR' };

// xpdf pdftotext modes (lib.pdf only offers -layout, which scrambles these files)
const pdfx = (f, mode) => execFileSync('pdftotext', [mode, '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\u00ad/g, '-');
const n = s => Number(String(s).replace(/,/g, ''));
// a contest is flagged special only where an official document says so: the 2016 SD 4 special-election PDF is headed
// "State of Missouri - Special - State Senate District 4"
const SP_URL = 'https://www.sos.mo.gov/CMSImages/ElectionResultsStatistics/SpecialElectionNovember8_2016StateSenator-District4.pdf';
const spDoc = (y, o, d) => y === 2016 && o === 'u' && String(d) === '4' && /State of Missouri - Special - State Senate District 4\b/.test(pdfx(get(st, SP_URL), '-raw').replace(/\s+/g, ' '));

// ---- Grand Totals (-table): "Office (n of n Precincts Reported)" then, per contest, items:
//   candidate   "Name  Party  1,234  5.6%" (columns two or more spaces apart); a name too long for its cell continues on
//               the next line ("Hillary Rodham Clinton, Timothy" / "Michael Kaine"), which is joined to it
//   retention   "Judge Name  Yes Votes  N  %" / "No Votes  N  %" (several judges may share one heading)
//   measure     "Constitutional Amendment 1  Ballot Issue  Yes: N  Yes: %" / "No: N  No: %"
//   "Party Total  N" (primaries: closes one party's candidates), "Total Votes  N"
// A heading too long for its cell continues on the next line ("... Div 24 &" / "29"). Anything else is kept in c.bad.
const PARTIES = ['Republican', 'Democratic', 'Libertarian', 'Green', 'Constitution', 'Independent', 'Write-in', 'Write-In', 'Better', 'No Party'];
const FURNITURE = /^(\*Election Result as of .*|Office\/Candidate Name\/Ballot Issue Party Votes % of Votes|Election Results|Official Election (Returns|Results)|Unofficial Election Returns|State of Missouri - .*|As announced by the Board of State Canvassers.*|Page \d+ of \d+)$/;
function gtParse(f) {
  const L = pdfx(f, '-table').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const out = []; let cur = null;
  for (const s of L) {
    const w = s.replace(/\s+/g, ' ');
    let m = w.match(/^(.+?) \(\d+ of \d+ Precincts Reported\)$/);
    if (m) { cur = { office: m[1], items: [], bad: '' }; out.push(cur); continue; }
    if (!cur || FURNITURE.test(w)) continue;
    if (/^Office\/Candidate Name\/Ballot Issue/.test(w)) continue;
    const last = cur.items[cur.items.length - 1];
    if ((m = w.match(/^Total Votes ([\d,]+)$/))) { cur.items.push({ t: 'total', votes: n(m[1]) }); continue; }
    if ((m = w.match(/^Party Total ([\d,]+)$/))) { cur.items.push({ t: 'ptotal', votes: n(m[1]) }); continue; }
    if ((m = w.match(/ Ballot Issue Yes: ([\d,]+) Yes: [\d.]+%$/))) { cur.items.push({ t: 'yes', votes: n(m[1]) }); continue; }
    if ((m = w.match(/^No: ([\d,]+) No: [\d.]+%$/))) { cur.items.push({ t: 'no', votes: n(m[1]) }); continue; }
    // retention No line; the 2016 general prints one without its % sign (Hood, 21st Div 34: "252,827 59.5") and one with
    // no vote figure at all (Reno, 21st Div 19: "No Votes 40.9%", and no Total Votes line): votes null = not printed
    if ((m = w.match(/^No Votes ([\d,]+) [\d.]+%?$/))) { cur.items.push({ t: 'rno', votes: n(m[1]) }); continue; }
    if (/^No Votes [\d.]+%$/.test(w)) { cur.items.push({ t: 'rno', votes: null }); continue; }
    const p = s.split(/\s{2,}/);
    if (p.length >= 3 && /^[\d.]+%$/.test(p[p.length - 1]) && /^[\d,]+$/.test(p[p.length - 2])) {
      const head = p.slice(0, -2).map(x => x.replace(/\s+/g, ' ')), votes = n(p[p.length - 2]);
      if (head.length === 1 && head[0] === 'No Votes') { cur.items.push({ t: 'rno', votes }); continue; }
      if (head.length > 1 && head[head.length - 1] === 'Yes Votes') { cur.items.push({ t: 'ryes', name: head.slice(0, -1).join(' '), votes }); continue; }
      // name (may itself contain wide gaps) then party; the party is the last column before the votes
      const hasParty = head.length > 1 && PARTIES.includes(head[head.length - 1]);
      if (head.length > 1 && !hasParty) cur.bad += ' [' + s + ']';
      cur.items.push({ t: 'cand', name: (hasParty ? head.slice(0, -1) : head).join(' '), party: hasParty ? head[head.length - 1] : '', votes });
      continue;
    }
    if (!cur.items.length && !/\d{3,}|%/.test(w)) { cur.office += ' ' + w; continue; } // heading continued
    if (last && (last.t === 'cand' || last.t === 'ryes') && !/[\d%]/.test(w)) { last.name += ' ' + w; continue; } // name continued
    cur.bad += ' [' + s + ']';
  }
  for (const c of out) c.office = c.office.replace(/\s+/g, ' ').trim();
  return out;
}
// the legislative / statewide shape used by the general-election checks below: candidates and the one Total Votes
const grandTotals = f => gtParse(f).map(c => ({ office: c.office, items: c.items, bad: c.bad, cands: c.items.filter(i => i.t === 'cand'), total: (c.items.find(i => i.t === 'total') || {}).votes ?? null }));

// office heading as printed -> o / office / d
function classify(h) {
  let m;
  if (/^(U\.S\. )?President( & Vice President| and Vice President)?$/i.test(h)) return { o: 'f', office: 'U.S. PRESIDENT', d: null };
  if (/^U\. ?S\. Senator$/i.test(h)) return { o: 'f', office: 'U.S. SENATOR', d: null };
  if ((m = h.match(/^U\. ?S\. Representative - District (\d+)$/i))) return { o: 'f', office: 'U.S. REPRESENTATIVE', d: m[1] };
  if ((m = h.match(/^State (Senator|Representative) - District (\d+)$/i))) return { o: m[1] === 'Senator' ? 'u' : 'l', office: 'STATE ' + m[1].toUpperCase(), d: m[2] };
  if (EXEC[h.toUpperCase()]) return { o: 'x', office: EXEC[h.toUpperCase()], d: null };
  if (/^(Missouri Supreme Court|Court of Appeals|Circuit Judge|Associate Circuit Judge)\b/i.test(h)) { const i = h.indexOf(' - '); return { o: 'c', office: i < 0 ? h : h.slice(0, i), d: i < 0 ? null : h.slice(i + 3) }; }
  if (/^Constitutional Amendment\b/i.test(h)) return { o: 'b', office: 'Constitutional Amendment', d: h };
  if (/^Proposition\b/i.test(h)) return { o: 'b', office: 'Proposition', d: h };
  if (/^Constitutional Convention Question$/i.test(h)) return { o: 'b', office: h, d: h };
  throw new Error('MO: unclassified office heading ' + h);
}

// every contest of a Grand Totals heading: candidates (by party in a primary), retention judges, measures; with checks
// against the Total Votes / Party Total lines the file prints
function emit(doc, c, src) {
  const { y, el, status, primary: isPrimary, sp } = doc;
  const k = classify(c.office), where = `${y} ${el} ${c.office}`;
  if (c.bad) throw new Error(`${where}: unparsed text ${c.bad}`);
  const base = { y, el, status, sp: sp || false, o: k.o, office: k.office, d: k.d, src };
  const it = c.items;
  if (it.some(i => i.t === 'yes')) { // measure
    const yes = it.find(i => i.t === 'yes'), no = it.find(i => i.t === 'no'), tot = it.find(i => i.t === 'total');
    const ys = add({ ...base, name: 'YES', votes: yes.votes }), ns = add({ ...base, name: 'NO', votes: no.votes });
    checks.push({ what: `${where}: YES + NO vs Total Votes`, ours: ys + ns, official: tot ? tot.votes : 'missing' });
    return;
  }
  if (it.some(i => i.t === 'ryes')) { // retention: judge, Yes, No, Total, repeated
    for (let i = 0; i < it.length; i++) {
      if (it[i].t !== 'ryes') continue;
      const yes = it[i], no = it[i + 1] && it[i + 1].t === 'rno' ? it[i + 1] : null, tot = it[i + 2] && it[i + 2].t === 'total' ? it[i + 2] : null;
      const d = (k.d ? k.d + ': ' : '') + yes.name;
      add({ ...base, d, name: 'YES', votes: yes.votes });
      if (no && no.votes != null) add({ ...base, d, name: 'NO', votes: no.votes });
      else if (no) notes.push({ y, text: `${c.office}, ${yes.name}: the ${src.label} prints "No Votes" with a percentage only and no vote figure (and no Total Votes line); YES is published as printed.` });
      checks.push({ what: `${where} ${yes.name}: Yes + No vs Total Votes`, ours: yes.votes + (no && no.votes != null ? no.votes : 0), official: tot ? tot.votes : 'missing' });
    }
    return;
  }
  let group = [], all = 0;
  for (const i of it) {
    if (i.t === 'cand') {
      add({ ...base, primary: isPrimary ? (i.party || null) : null, name: i.name, party: i.party, votes: i.votes, writein: /^write-in$/i.test(i.party) });
      group.push(i); all += i.votes;
    } else if (i.t === 'ptotal') {
      checks.push({ what: `${where} ${group.length ? group[0].party : ''}: candidates summed vs Party Total`, ours: group.reduce((a, x) => a + x.votes, 0), official: i.votes });
      group = [];
    } else if (i.t === 'total') checks.push({ what: `${where}: candidates summed vs Total Votes`, ours: all, official: i.votes });
  }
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

const b = builder(st), checks = [], sources = {}, notes = [];
// Recount certifications (scanned, no text layer): read from the images and transcribed, with page numbers, into
// RAW/MO/transcribed/recounts.csv. The recount figures replace the canvass figures for the candidates they certify;
// write-ins, which the certifications do not list, stay as canvassed. Both figures are kept in a note.
// The 2018 certifications (HD 14 general, HD 102 Republican and Democratic primaries) are linked from the index's
// "Recount - State Representative, District 14 / 102" pages (default.aspx?PageID=9536 / 9479). Column `election` =
// general | primary, as each certification is headed.
const RECOUNT_DOCS = { 2018: ['RecountCertification-HD14.pdf', 'RecountCertifications-HD102.pdf'], 2020: ['StateRepresentative21RecountCertification.pdf'], 2022: ['2022HD17RecountCertification.pdf'], 2014: ['2014Amendment1Recount/RecountCertification.pdf'], 2026: ['2026HD69Recount/RecountCertification.pdf'] };
for (const y in RECOUNT_DOCS) for (const f of RECOUNT_DOCS[y]) get(st, B + f);
const recount = new Map(csv(text(local(st, 'transcribed/recounts.csv'))).slice(1).filter(r => r.length > 7)
  .map(r => [`${r[0]}|${r[7]}|${r[4]}|${r[5].toUpperCase()}`, { votes: Number(r[6]), doc: r[1], page: r[2] }]));
const canvassed = new Map();
const add = a => {
  const kind = /^Primary Election/.test(a.el || '') ? 'primary' : /^General Election/.test(a.el || '') ? 'general' : '';
  const rc = (a.o === 'l' || a.o === 'b') && !a.writein && recount.get(`${a.y}|${kind}|${a.d}|${String(a.name).replace(/\s+/g, ' ').trim().toUpperCase()}`);
  if (rc) rc.used = true;
  if (rc) {
    const what = a.o === 'b' ? a.d : `State Representative District ${a.d}`;
    canvassed.set(`${a.y}|${a.d}|${a.name}`, a.votes);
    notes.push({ y: a.y, text: `${what}: ${a.name} ${rc.votes.toLocaleString('en-US')} per the recount certification (${rc.doc}, p. ${rc.page}), which supersedes the canvass figure of ${a.votes.toLocaleString('en-US')} in ${a.src.label}. Read from the scanned ${rc.doc}.` });
    a = { ...a, votes: rc.votes, src: { url: B + rc.doc, label: `Missouri SoS ${a.y} ${a.o === 'b' ? a.d : 'State Representative ' + a.d} Recount Certification (scanned; transcribed)` } };
  }
  b.add(a);
  return a.votes;
};
for (const [y, docs] of Object.entries(RECOUNT_DOCS)) for (const doc of docs) (sources[y] = sources[y] || []).push({ url: B + doc, label: `Missouri SoS ${y} recount certification, ${doc} (scanned; figures transcribed from the image)` });

// election names as the SoS results index (https://www.sos.mo.gov/elections/results) lists them
const GEN_EL = { 2016: 'General Election - November 8, 2016', 2018: 'General Election - November 6, 2018', 2020: 'General Election - November 3, 2020', 2022: 'General Election - November 8, 2022', 2024: 'General Election - November 5, 2024' };
for (const y of [2016, 2018, 2020, 2022, 2024]) {
  const el = GEN_EL[y];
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
    sources[y] = [gtSrc, coSrc, ...(sources[y] || [])];
    for (const c of gt) {
      let o, d = null, office;
      const lm = c.office.match(/^State (Senator|Representative) - District (\d+)$/);
      if (lm) { o = lm[1] === 'Senator' ? 'u' : 'l'; d = lm[2]; office = 'STATE ' + lm[1].toUpperCase(); }
      else if (EXEC[c.office.toUpperCase()]) { o = 'x'; office = EXEC[c.office.toUpperCase()]; }
      else { emit({ y, el, status: 'official' }, c, gtSrc); continue; }
      if (c.bad) throw new Error(`${y} ${c.office}: unparsed text ${c.bad}`);
      const sp = spDoc(y, o, d);
      for (const k of c.cands) add({ y, el, o, office, d, sp, name: k.name, party: k.party, votes: k.votes, writein: /^write-in$/i.test(k.party), src: gtSrc });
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
    sources[y] = [coSrc, ...(sources[y] || [])];
    // Where the county PDF's header columns cannot be split cleanly (names with inner gaps, names run together), the
    // header's own words are split using the word counts of the same contest's names in the Grand Totals file; names
    // and parties printed in the official county PDF are what is kept.
    const gtKey = c => { const lm = c.office.match(/^(State (?:Senator|Representative)) - District (\d+)$/); return lm ? lm[1].toUpperCase() + '|' + lm[2] : (EXEC[c.office.toUpperCase()] || '') + '|null'; };
    const dictBy = new Map(gt.map(c => [gtKey(c), c.cands]));
    for (const c of co) {
      const office = EXEC[c.office.toUpperCase()] || c.office.toUpperCase();
      const o = c.office === 'State Senator' ? 'u' : c.office === 'State Representative' ? 'l' : 'x';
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
      const sp = spDoc(y, o, c.d);
      for (const k of r.cands) {
        add({ y, el, o, office, d: c.d, sp, name: k.name, party: k.party, votes: k.votes, writein: /^write-in$/i.test(k.party), src: coSrc });
        checks.push({ what: `2020 ${c.office} ${c.d || ''} ${k.name}: county rows summed vs Total row`, ours: k.votes, official: k.stated });
      }
      checks.push({ what: `2020 ${c.office} ${c.d || ''}: candidates summed vs Total column`, ours: r.cands.reduce((a, k) => a + k.votes, 0), official: r.totalCol.stated });
    }
    // every other 2020 contest (federal, judicial, measures) comes from the Grand Totals file, which the SoS heads
    // "Unofficial Election Returns": shipped with status 'unofficial'
    const gtU = { ...gtSrc, label: `Missouri SoS ${y} General Election, Grand Totals (headed "Unofficial Election Returns")` };
    sources[y].push(gtU);
    let nU = 0;
    for (const c of gt) {
      if (/^State (Senator|Representative) - District \d+$/.test(c.office) || EXEC[c.office.toUpperCase()]) continue;
      emit({ y, el, status: 'unofficial' }, c, gtU); nU++;
    }
    notes.push({ y, text: `${nU} contests of the Nov 3, 2020 general election (federal offices, judges, ballot measures) are taken from the Secretary of State's Grand Totals file (${GT[y]}), which is headed "Unofficial Election Returns".` });
  }
}

// ---- every other election on the results index: primaries, presidential preference primaries, specials
// (el = the election as the index names it; specials are flagged sp from that name; the Sep 16, 2016 HD 78 special is
// the index's "(Democratic Party Primary)", a party primary, so its candidates carry primary = their party)
const OTHER = [
  // the index lists this one as "April 12, 2016"; the file itself is headed "03/15/2016 Presidential Preference Primary,
  // Tuesday, March 15, 2016", and that date is used
  { y: 2016, el: 'Presidential Preference Primary - March 15, 2016', f: 'PresidentialPreferencePrimary2016.pdf', primary: true },
  { y: 2016, el: 'Primary Election - August 2, 2016', f: 'PrimaryElectionAugust2_2016.pdf', primary: true },
  { y: 2016, el: 'Special Election - September 16, 2016 State Representative, District 78 (Democratic Party Primary)', f: 'SpecialElectionSeptember16_2016StateRepresentative-District78.pdf', primary: true, sp: true },
  { y: 2016, el: 'Special Election - November 8, 2016 Circuit Judge, Circuit 23', f: 'SpecialElectionNovember8_2016CurcuitJudge-Circuit23.pdf', sp: true },
  { y: 2016, el: 'Special Election - November 8, 2016 Circuit Judge, Circuit 28', f: 'SpecialElectionNovember8_2016CurcuitJudge-Circuit28.pdf', sp: true },
  { y: 2017, el: 'Special Elections - August 8, 2017 State Senator, District 28', f: 'SpecialElectionAugust8_2017StateSenator-District28.pdf', sp: true },
  { y: 2017, el: 'Special Elections - August 8, 2017 State Representative, District 50', f: '2017SpecialElectionStateRep50.pdf', sp: true },
  { y: 2017, el: 'Special Elections - November 7, 2017 State Senator, District 8', f: 'SpecialElectionNovember7_2017StateSenator-District8.pdf', sp: true },
  { y: 2017, el: 'Special Elections - November 7, 2017 State Representative, District 23', f: 'SpecialElectionNovember7_2017StateRepresentative-District23.pdf', sp: true },
  { y: 2017, el: 'Special Elections - November 7, 2017 State Representative, District 151', f: 'SpecialElectionNovember7_2017StateRepresentative-District151.pdf', sp: true },
  { y: 2018, el: 'Special Elections - February 6, 2018 State Representative, District 39', f: 'SpecialElectionFebruary6_2018StateRepresentative-District39.pdf', sp: true },
  { y: 2018, el: 'Special Elections - February 6, 2018 State Representative, District 97', f: 'SpecialElectionFebruary6_2018StateRepresentative-District97.pdf', sp: true },
  { y: 2018, el: 'Special Elections - February 6, 2018 State Representative, District 129', f: 'SpecialElectionFebruary6_2018StateRepresentative-District129.pdf', sp: true },
  { y: 2018, el: 'Special Elections - February 6, 2018 State Representative, District 144', f: 'SpecialElectionFebruary6_2018StateRepresentative-District144.pdf', sp: true },
  { y: 2018, el: 'Special Election - June 5, 2018 State Senator, District 17', f: 'SpecialElectionJune5_2018StateSenator-District17.pdf', sp: true },
  { y: 2018, el: 'Primary Election - August 7, 2018', f: '2018PrimaryElection.pdf', primary: true },
  ...[22, 36, 74, 78, 99, 158].map(d => ({ y: 2019, el: `Special Elections - November 5, 2019 State Representative, District ${d}`, f: `November5_2019SpecialElection-LegislativeDistrict${d}.pdf`, sp: true })),
  { y: 2020, el: 'Presidential Preference Primary - March 10, 2020', f: '2020_Presidential_Preference_Primary_All_Results.pdf', primary: true, scan: 'transcribed/ppp2020.csv' },
  { y: 2020, el: 'Primary Election - August 4, 2020', f: 'All_Results_2020_Primary_8_4_2020.pdf', primary: true },
  { y: 2021, el: 'Special Election - April 6, 2021 State Representative, District 45', f: '2021SpecialElectionStateRep45.pdf', sp: true },
  { y: 2022, el: 'Primary Election - August 2, 2022', f: 'PrimaryElectionAugust2_2022.pdf', primary: true },
  { y: 2024, el: 'Primary Election - August 6, 2024', f: '2024PrimaryElection.pdf', primary: true },
  { y: 2026, el: 'Primary Election - August 4, 2026', f: '2026PrimaryElection.pdf', primary: true },
];
for (const doc of OTHER) {
  const url = B + doc.f, src = { url, label: `Missouri SoS ${doc.el}, Official Election Returns` };
  (sources[doc.y] = sources[doc.y] || []).push(src);
  doc.status = 'official';
  if (doc.scan) {
    // image-only PDF: figures transcribed from the scan, with page numbers, into RAW/MO/transcribed/ppp2020.csv
    get(st, url);
    const rows = csv(text(local(st, doc.scan))).slice(1).filter(r => r.length > 6);
    const ssrc = { url, label: `Missouri SoS ${doc.el}, Official Election Results (scanned; transcribed)` };
    sources[doc.y][sources[doc.y].length - 1] = ssrc;
    const items = rows.map(r => r[5] === 'Party Total' ? { t: 'ptotal', votes: n(r[6]) } : r[5] === 'Total Votes' ? { t: 'total', votes: n(r[6]) } : { t: 'cand', name: r[5], party: r[4], votes: n(r[6]) });
    emit(doc, { office: rows[0][3], items, bad: '' }, ssrc);
    notes.push({ y: doc.y, text: `Read from the scanned ${doc.f} (${doc.el}; 2 pages, no text layer).` });
    continue;
  }
  for (const c of gtParse(get(st, url))) emit(doc, c, src);
}

// ---- 2026 general: the county PDF is the only 2026 general file on the results index and carries every contest.
// Page = "Office  Party..." / "District N  Name...  Total" (partisan) or "Nonpartisan Judge" / court / "Name YES NO Total"
// (retention) or "... Amendment" / "Amendment 3 YES NO Total", then county rows and a "Total" row.
// Checks: county rows summed = Total row per column, and the Total row's columns summed = its Total column.
{
  const y = 2026, el = 'General Election - November 3, 2026', url = B + 'ActualResults-November32026.pdf';
  const src = { url, label: 'Missouri SoS 2026 General Election, Official Results by County' };
  // name lines whose column gaps are a single space: the printed names, split
  const SPLIT = { 'U.S. REPRESENTATIVE|3': ['Bob Onder', 'Bethany E Mann', 'Jim Higgins', 'Theo Brown Sr'], 'U.S. REPRESENTATIVE|5': ['Rick Brattin', 'Emanuel Cleaver, II', 'Randall (Randy) Langkraehr'], 'STATE REPRESENTATIVE|3': ['P. Jeremy Mosley', 'Corey Luebbering'] };
  const lines = pdfx(get(st, url), '-table').split(/\r?\n/).map(s => s.trim()).filter(s => s && !/^(Missouri Office of Secretary of State|OFFICIAL RESULTS|General Election - )/.test(s));
  const contests = new Map(); let head = [], cur = null;
  for (const s of lines) {
    const r = s.match(/^(\D.*?)\s+(\d+(?:\s+\d+)*)$/);
    if (r && !/^(Amendment|Proposition|District|Circuit|Associate)\b/.test(r[1])) {
      if (head.length) { const k = head.join('|').replace(/\s+/g, ' '); cur = contests.get(k); if (!cur) contests.set(k, cur = { head, sums: null, total: null }); head = []; }
      const v = r[2].split(/\s+/).map(Number);
      if (r[1] === 'Total') { cur.total = v; continue; }
      if (cur.sums && cur.sums.length !== v.length) throw new Error(`2026 ${cur.head.join(' ')}: ${r[1]} has ${v.length} columns, expected ${cur.sums.length}`);
      cur.sums = (cur.sums || v.map(() => 0)).map((x, i) => x + v[i]);
      continue;
    }
    head.push(s);
  }
  for (const c of contests.values()) {
    const h = c.head.map(s => s.replace(/\s+/g, ' '));
    let o, office, d = null, names, parties;
    if (/YES NO Total$/.test(h[h.length - 1])) {
      parties = ['', '']; names = ['YES', 'NO'];
      const item = h[h.length - 1].replace(/ YES NO Total$/, '');
      if (h[0] === 'Nonpartisan Judge') {
        o = 'c';
        const court = h[1].replace(/^Missouri Court of Appeals, /, 'Court of Appeals - '), i = court.indexOf(' - ');
        office = i < 0 ? court : court.slice(0, i);
        d = (i < 0 ? '' : court.slice(i + 3).replace(/ Division /, ' - Div ') + ': ') + item;
      } else if (/^Amendment \d+$/.test(item)) { o = 'b'; office = 'Constitutional Amendment'; d = 'Constitutional ' + item; }
      else if (/^Proposition /.test(item)) { o = 'b'; office = 'Proposition'; d = item; }
      else throw new Error('2026 unclassified measure ' + h.join(' / '));
    } else {
      const pm = c.head[0].match(/\b(Republican|Democratic|Libertarian|Green|Constitution|Independent|Write-In|Better)\b.*$/);
      if (!pm) throw new Error('2026 no parties in ' + h.join(' / '));
      parties = pm[0].split(/\s+/);
      const title = c.head[0].slice(0, pm.index).trim().replace(/\s+/g, ' ');
      let line = c.head.slice(1).join(' ').replace(/\s+Total$/, '');
      const pre = line.match(/^(?:District\s+(\d+)|(Circuit\s+\d+(?:\s+Division\s+\d+)?))\s+/);
      if (pre) { d = pre[1] || pre[2].replace(/\s+/g, ' '); line = line.slice(pre[0].length); }
      if (title === 'Auditor') { o = 'x'; office = 'STATE AUDITOR'; }
      else if (title === 'U.S. Representative') { o = 'f'; office = 'U.S. REPRESENTATIVE'; }
      else if (title === 'State Senator' || title === 'State Representative') { o = title === 'State Senator' ? 'u' : 'l'; office = title.toUpperCase(); }
      else if (title === 'Circuit Judge' || title === 'Associate Circuit Judge') { o = 'c'; office = title; }
      else throw new Error('2026 unclassified office ' + title);
      names = SPLIT[office + '|' + d] || (parties.length === 1 ? [line.replace(/\s+/g, ' ')] : line.split(/\s{2,}/));
    }
    const label = `${y} ${el} ${office}${d ? ' ' + d : ''}`;
    if (names.length !== parties.length || !c.total || c.total.length !== names.length + 1) throw new Error(`${label}: ${names.length} names, ${parties.length} parties, ${c.total && c.total.length} columns: ${c.head.join(' / ')}`);
    names.forEach((name, i) => {
      add({ y, el, o, office, d, name, party: parties[i], votes: c.total[i], writein: /^write-in$/i.test(parties[i]), src });
      checks.push({ what: `${label} ${name}: county rows summed vs Total row`, ours: c.sums[i], official: c.total[i] });
    });
    checks.push({ what: `${label}: Total row columns summed vs Total column`, ours: c.total.slice(0, -1).reduce((a, x) => a + x, 0), official: c.total[names.length] });
  }
  sources[y] = [src, ...(sources[y] || [])];
}

// ---- 2012 and 2014 statewide elections (Grand Totals layout, same parser as above)
for (const doc of [
  { y: 2012, el: 'Primary Election - August 7, 2012', f: '2012PrimaryElection.pdf', primary: true },
  { y: 2012, el: 'General Election - November 6, 2012', f: '2012GeneralElection.pdf' },
  { y: 2014, el: 'Primary Election - August 5, 2014', f: '2014PrimaryElection.pdf', primary: true },
  { y: 2014, el: 'General Election - November 4, 2014', f: '2014GeneralElection.pdf' },
]) {
  const url = B + doc.f, src = { url, label: `Missouri SoS ${doc.el}, Official Election Returns` };
  (sources[doc.y] = sources[doc.y] || []).push(src);
  doc.status = 'official';
  for (const c of gtParse(get(st, url))) {
    const u = c.office.match(/^(.*), unexpired$/i);
    emit(u ? { ...doc, sp: true } : doc, u ? { ...c, office: u[1] } : c, src);
  }
}

// ---- 1996-2011 "All Results" files (results index, "Additional Election Results") and the 2012-2015 one-contest files:
// "Office  Precincts Reporting n of m" headings, "Last, First  DEM  1,234  5.6%" rows, "Total Votes n" per contest.
const CODE = { DEM: 'Democratic', REP: 'Republican', LIB: 'Libertarian', GRN: 'Green', CST: 'Constitution', IND: 'Independent', NP: 'Nonpartisan' };
const person = (name, ticket) => {
  const p = name.replace(/\s+/g, ' ').trim().split(/\s*,\s*/);
  if (p.length < 2 || (ticket && p.every(x => x.includes(' ')))) return p.join(', ');
  if (/^(Jr\.?|Sr\.?|II|III|IV)$/i.test(p[1]) && p.length > 2) return `${p.slice(2).join(' ')} ${p[0]}, ${p[1]}`;
  return `${p.slice(1).join(' ')} ${p[0]}`;
};
function allResults(f) {
  const L = execFileSync('pdftotext', ['-table', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    .replace(/\u00ad/g, '-').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const head = L.slice(0, 12).join(' ').replace(/\s+/g, ' ');
  const date = head.match(/(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, (\w+) 0?(\d+), (\d{4})/);
  if (!date) throw new Error('MO: no election date in ' + f);
  const out = []; let cur = null, pending = false, started = false;
  for (const s of L) {
    const w = s.replace(/\s+/g, ' ')
      .replace(/^T ?o ?t ?a ?l ?V ?o ?t ?e ?s/, 'Total Votes').replace(/P ?r ?e ?c ?i ?n ?c ?t ?s ?R ?e ?p ?o ?r ?t ?i ?n ?g/, 'Precincts Reporting');
    if (/^Office\s*\/?\s*Candidate Name/.test(w)) { started = true; continue; }
    if (!started || /^(https?:\/\/|\* ?Election [Rr]esults|All Results$|Page \d+|(Un)?[Oo]fficial Election Returns$)/.test(w)) continue;
    let m = w.match(/^Total Votes ([\d,]+)$/);
    if (m) { if (!cur) throw new Error(`MO ${f}: total before a heading`); cur.total = n(m[1]); cur = null; continue; }
    m = w.match(/^(.*?) ?(?:\b([A-Z]{2,4}\d{0,2}) )?([\d,]+) (\d*\.\d+|\d+)%$/);
    if (m && !cur && out.length) out.push(cur = { office: out[out.length - 1].office, rows: [], total: null }); // several judges under one heading
    if (m && cur) { pending = false; cur.rows.push({ name: m[1].trim(), code: m[2] || '', votes: n(m[3]) }); continue; }
    const pr = w.match(/^(.*?) ?Precincts Reporting ?(.*)$/);
    const text = pr ? pr[1] : pending ? w.replace(/ ?\d+$/, '') : w;
    if (!cur || cur.rows.length) out.push(cur = { office: '', rows: [], total: null });
    cur.office = `${cur.office} ${text}`.trim();
    pending = pr ? !/\d+ of \d+/.test(pr[2]) : false;
  }
  return { el: `${date[1]} ${+date[2]}, ${date[3]}`, y: +date[3], unofficial: /Unofficial Election Returns/.test(head), contests: out.map(c => ({ ...c, office: c.office.replace(/\s+/g, ' ').trim() })) };
}
function heading(h) {
  let t = h.replace(/ ?- ?/g, ' - ').replace(/\s+/g, ' ').trim(), sp = false, m;
  if (/,? ?\(?unexpired( term)?\)?$/i.test(t)) { sp = true; t = t.replace(/,? ?-? ?\(?unexpired( term)?\)?$/i, ''); }
  if (/^Unexpired Term /i.test(t)) { sp = true; t = t.replace(/^Unexpired Term /i, ''); }
  t = t.replace(/\bU\. ?S\. Rep\. /, 'U.S. Representative ');
  if (/^Constitutional Convention$/i.test(t)) return { o: 'b', office: t, d: t, sp };
  t = t.replace(/^Nonpartisan Judges? - /, '').replace(/\bAssoc\./, 'Associate').replace(/- No\. ?(\d+)/, '- Circuit $1').replace(/Circuit No\. ?(\d+)/, 'Circuit $1').replace(/^(Missouri )?Court of Appeals/i, 'Court of Appeals');
  if (/^U\. ?S\. President/i.test(t)) return { o: 'f', office: 'U.S. PRESIDENT', d: null, sp };
  if ((m = t.match(/^(Associate Circuit Judge|Circuit Judge) (?:- )?(Circuit .*)$/i))) return { o: 'c', office: m[1], d: m[2].replace(/ (Div(ision)?\.?) /, ' - Div '), sp };
  if ((m = t.match(/^(?:Missouri )?Supreme Court\b.*$/i))) return { o: 'c', office: 'Missouri Supreme Court', d: null, sp };
  return { ...classify(t), sp };
}
{
  const PREV = 'https://www.sos.mo.gov/elections/resultsandstats/previousElections';
  const page = text(get(st, PREV, 'previousElections.html')) + text(get(st, 'https://www.sos.mo.gov/elections/results', 'results.html'));
  const files = [...new Set([...page.matchAll(/ElectionResultsStatistics\/+((?:AllRaces|AllResults|SpecialElection(?:April2_2013|June4_2013|August5_2014|November3_2015))[^"\/]*\.pdf)/gi)].map(x => x[1]))];
  for (const name of files) {
    const url = B + name, file = path.join(RAW, st, name);
    if (!fs.existsSync(file)) { missing.push(url); continue; }
    if (/^SpecialElection/.test(name)) { // 2013-2015 one-contest files: most use the Grand Totals layout
      const gt = gtParse(file);
      if (gt.length) {
        const d = name.match(/(April|June|August|November)(\d+)_(\d{4})/), el = `Special Election - ${d[1]} ${d[2]}, ${d[3]}`;
        const src = { url, label: `Missouri SoS ${el}, Official Election Returns` };
        (sources[d[3]] = sources[d[3]] || []).push(src);
        for (const c of gt) emit({ y: +d[3], el, status: 'official', sp: true }, { ...c, office: c.office.replace(/,? unexpired.*$/i, ''), bad: c.bad.replace(/ \[\*Election Result[^\]]*\]/g, '') }, src);
        continue;
      }
    }
    const r = allResults(file);
    if (!r.contests.length) { missing.push(url + ' (no contests read)'); continue; }
    const kind = /Presidential/.test(name) ? 'Presidential Preference Primary' : /Primary/.test(name) ? 'Primary Election' : /General/.test(name) ? 'General Election' : 'Special Election';
    const el = `${kind} - ${r.el}`, src = { url, label: `Missouri SoS ${el}, ${r.unofficial ? 'Unofficial' : 'Official'} Election Returns` };
    (sources[r.y] = sources[r.y] || []).push(src);
    for (const c of r.contests) {
      let k; const where = `${r.y} ${el} ${c.office}`;
      try { k = heading(c.office); } catch (e) { if (!process.env.MO_DEBUG) throw e; console.log('UNK', name, c.office, '|', c.rows.map(x => x.name).join(';').slice(0, 80)); continue; }
      const base = { y: r.y, el, status: r.unofficial ? 'unofficial' : 'official', o: k.o, office: k.office, d: k.d, sp: kind === 'Special Election' || k.sp, src };
      const retention = k.o === 'c' && c.rows.some(x => x.name === 'No');
      let judge = '', yn = 0;
      for (const row of c.rows) {
        if (retention) {
          const mm = row.name.match(/^(.+?) Yes$/);
          if (mm) { judge = person(mm[1]); add({ ...base, d: (k.d ? k.d + ': ' : '') + judge, name: 'YES', votes: row.votes }); yn = row.votes; }
          else if (row.name === 'No' && judge) { add({ ...base, d: (k.d ? k.d + ': ' : '') + judge, name: 'NO', votes: row.votes }); yn += row.votes; }
          else throw new Error(`${where}: unexpected retention row ${row.name}`);
          continue;
        }
        if (k.o === 'b') { // the first row may carry the measure's short title before "Yes"
          const a = row.name.match(/(?:^| )(Yes|No)$/i); if (!a) throw new Error(`${where}: unexpected measure row ${row.name}`);
          add({ ...base, name: a[1].toUpperCase(), votes: row.votes }); continue;
        }
        const party = CODE[row.code] || row.code, writein = /^WI\d*$/.test(row.code);
        add({ ...base, primary: /Primary/.test(kind) ? party : null, name: person(row.name, k.office === 'U.S. PRESIDENT'), party: writein ? '' : party, votes: row.votes, writein });
      }
      const sum = retention ? yn : c.rows.reduce((a, x) => a + x.votes, 0);
      checks.push({ what: `${where}${retention ? ' ' + judge : ''}: rows summed vs Total Votes`, ours: sum, official: c.total ?? 'missing' });
    }
  }
}

for (const [k, r] of recount) if (!r.used) throw new Error('recount row matched no candidate: ' + k);
write(st, { authority: 'Missouri Secretary of State, Elections Division (returns certified by the Board of State Canvassers)', sources, contests: b.contests(), checks, notes });
if (missing.length) console.log('MO not collected:', missing.join('\n'));
