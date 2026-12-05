'use strict';
// Alabama Secretary of State: general-election precinct results (one .xls per county, zipped) from the SoS election-data
// page, summed by contest. Every contest in the county files ships: federal, statewide executive, State Board of
// Education, legislature, appellate/circuit/district/probate courts, district attorneys, county offices, constables,
// statewide and local amendments and referenda. Rows "REGISTERED VOTERS", "BALLOTS CAST" and "STRAIGHT PARTY" are turnout
// and straight-ticket counts, not contests.
// Checks: every candidate and write-in total, and each contest's total, against the county-by-county certified canvass the
// State Canvassing Board signs (its "Total" row), read from the canvass PDF. The canvass covers statewide, U.S. House, State
// Board of Education, legislature, circuit and district judges, district attorneys, circuit clerks and amendments; county
// offices are certified by the county canvassing boards and have no state total.
// Alabama elects its legislature in 2018, 2022 and 2026. The 2024 canvass PDF is a scan with a text layer; the 2026 canvass
// PDF is a scan with no text at all, read from the page images into transcribed/*.csv.
const fs = require('fs');
const path = require('path');
const { RAW, get, xlsx, unzip, csv, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const st = 'AL';
const SOS = 'https://www.sos.alabama.gov/sites/default/files/';
const DATA_PAGE = 'https://www.sos.alabama.gov/alabama-votes/voter/election-data';
const Y = {
  2016: { zip: ['election-data/2017-06/2016-General-PrecinctLevel.zip', '2016-General-PrecinctLevel.zip'], pdf: ['voter-pdfs/2016/2016-Official-General-Election-Results-Certified-2016-11-29.pdf', '2016-Official-General-Election-Results-Certified-2016-11-29.pdf'], label: 'Certified General Election Results (certified 11/29/2016)' },
  2018: { zip: ['election-data/2018-11/2018-Official-General-Precinct-Results.zip', '2018-Official-General-Precinct-Results.zip'], pdf: ['voter-pdfs/2018/2018-Official-General-Election-Results-Certified-2018-11-27.pdf', '2018-Official-General-Election-Results-Certified-2018-11-27.pdf'], label: 'Certified General Election Results (certified 11/27/2018)' },
  2020: { zip: ['election-data/2020-12/2020%20General%20Precinct%20Results.zip', '2020 General Precinct Results.zip'], pdf: ['election-2020/Final%20Canvass%20of%20Results-Merged.pdf', '2020 Final Canvass of Results-Merged.pdf'], label: 'Final Canvass of Results (State Canvassing Board, 11/23/2020)' },
  2022: { zip: ['election-data/2022-11/2022%20General%20Precinct%20Level%20Results.zip', '2022 General Precinct Level Results.zip'], pdf: ['election-data/2022-11/Final%20Canvass%20of%20Results%20%28canvassed%20by%20state%20canvassing%20board%2011-28-2022%29.pdf', '2022 Final Canvass of Results.pdf'], label: 'Final Canvass of Results (State Canvassing Board, 11/28/2022)' },
  2024: { zip: ['election-data/2024-12/2024-General%20Precinct%20Level%20Results.zip', '2024-General Precinct Level Results.zip'], pdf: ['election-2024/State%20Certification%20of%202024%20General%20Election.pdf', '2024 State Certification of General Election.pdf'], label: 'State Certification of 2024 General Election (State Canvassing Board, 11/26/2024)', ocr: true },
  2026: { zip: ['election-data/2026-11/2026GeneralElectionPrecinctResults.zip', '2026GeneralElectionPrecinctResults.zip'], pdf: ['election-2026/2026StateCertificationofGeneralElectionResults-Canvassing.pdf', '2026StateCertificationofGeneralElectionResults-Canvassing.pdf'], label: 'State Certification of General Election Results (State Canvassing Board, 11/23/2026)', scan: true },
};
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
// county as printed in the contest titles ("ST. CLAIR COUNTY CORONER"), from the file name ("2016-General-StClair.xls")
const countyOf = f => { const c = path.basename(f).replace(/\.xlsx?$/i, '').split('-').pop().toUpperCase().replace(/_/g, ' '); return /^ST\.? ?CLAIR$/.test(c) ? 'ST. CLAIR' : c; };
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|SECRETARY OF STATE|STATE TREASURER|STATE AUDITOR|COMMISSIONER OF AGRICULTURE AND INDUSTRIES|PRESIDENT, PUBLIC SERVICE COMMISSION|PUBLIC SERVICE COMMISSION, PLACE \d)$/;
const NUMW = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8, NINE: 9, TEN: 10, ELEVEN: 11, TWELVE: 12, THIRTEEN: 13, FOURTEEN: 14 };
const isChoice = n => /^(Yes|No|For|Against)\b/i.test(n);
const skipName = n => /^(Over|Under) Votes$/i.test(n);
const isWrite = n => /^Write-?In$/i.test(n);
// a few counties print a multi-county contest's title their own way; these are the same contest as everywhere else:
// "ASSOCIATE JUSTICE OF THE SUPREME COURT PLACE NO. 1" (2016 Greene), "... COURT. PLACE NO. 1" (2018 Marion), "CIRCUIT
// JUDGE, 5TH JUDICIAL CIRCUIT, PLACE NO. 2" (2018 Chambers), "DISTRICT ATTORNEY 17TH JUDICIAL CIRCUIT" (2016 Greene),
// "... AMENDMENT NUMBER SIX ( 6)" (2016 Clarke), "MEMBER, STATE BOARD OF EDUCATION, DIST. NO. 7" (2020 Limestone)
const norm = t => t
  .replace(/^ASSOCIATE JUSTICE OF THE SUPREME COURT[,.]? PLACE (?:NO\.? ?)?(\d+)$/, 'ASSOCIATE JUSTICE OF THE SUPREME COURT, PLACE $1')
  .replace(/^CIRCUIT (?:COURT )?JUDGE, ?(\d+(?:ST|ND|RD|TH) JUDICIAL CIRCUIT)/, 'CIRCUIT COURT JUDGE, $1')
  .replace(/(JUDICIAL CIRCUIT, PLACE) NO\.? ?(\d+)$/, '$1 $2')
  .replace(/^DISTRICT ATTORNEY (\d)/, 'DISTRICT ATTORNEY, $1')
  .replace(/^(PROPOSED STATEWIDE AMENDMENT NUMBER [A-Z]+) \( ?(\d+) ?\)$/, '$1 ($2)')
  .replace(/^MEMBER, STATE BOARD OF EDUCATION, DIST\.? NO\.? (\d+)$/, 'STATE BOARD OF EDUCATION MEMBER DISTRICT $1');
// a contest title (and its choices) -> { o, office, d, jur, q }; q = ballot question
function classify(t, choices, county) {
  if (/^(REGISTERED VOTERS|BALLOTS CAST|STRAIGHT PARTY)\b/.test(t)) return null;
  if (choices.length && choices.every(isChoice)) {
    if (/^CONSTITUTION OF ALABAMA/.test(t)) return { o: 'b', office: t, d: null, q: 1 };
    let m = t.match(/^PROPOSED STATEWIDE AMENDMENT (?:NUMBER [A-Z]+ \((\d+)\)|(\d+))$/);
    if (m) return { o: 'b', office: 'PROPOSED STATEWIDE AMENDMENT', d: m[1] || m[2], q: 1 };
    // local amendments and referenda: the title as printed; d = the amendment's number where the title gives one
    // ("PROPOSED LOCAL AMENDMENT NUMBER ONE (1)", "LOCAL AMENDMENT 2", "JEFFERSON COUNTY (HOMEWOOD) ADENDMENT 2")
    m = t.match(/A(?:M|D)ENDMENT(?: NUMBER [A-Z]+)? \(?(\d+)\)?/);
    return { o: 'b', office: t, d: m ? m[1] : null, jur: county, q: 1 };
  }
  if (EXEC.test(t)) return { o: 'x', office: t, d: null };
  let m = t.match(/^STATE SENATOR, DISTRICT (\d+)$/); if (m) return { o: 'u', office: 'STATE SENATE', d: m[1] };
  m = t.match(/^STATE REPRESENTATIVE, DISTRICT (\d+)$/); if (m) return { o: 'l', office: 'STATE HOUSE', d: m[1] };
  m = t.match(/^STATE BOARD OF EDUCATION MEMBER DISTRICT (\d+)$/); if (m) return { o: 'x', office: 'STATE BOARD OF EDUCATION MEMBER', d: m[1] };
  if (/^(PRESIDENT AND VICE PRESIDENT OF THE UNITED STATES|UNITED STATES SENATOR)$/.test(t)) return { o: 'f', office: t, d: null };
  m = t.match(/^UNITED STATES REPRESENTATIVE, (\d+)(?:ST|ND|RD|TH) CONGRESSIONAL DISTRICT$/); if (m) return { o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: m[1] };
  if (/SUPREME COURT|COURT OF (CIVIL|CRIMINAL) APPEALS/.test(t)) return { o: 'c', office: t, d: null };
  m = t.match(/^CIRCUIT COURT JUDGE, (\d+(?:ST|ND|RD|TH) JUDICIAL CIRCUIT.*)$/); if (m) return { o: 'c', office: 'CIRCUIT COURT JUDGE', d: m[1] };
  // the 10th circuit (Jefferson) elects one district attorney for its Birmingham and one for its Bessemer division
  m = t.match(/^DISTRICT ATTORNEY, (\d+(?:ST|ND|RD|TH) JUDICIAL CIRCUIT.*)$/); if (m) return { o: 'k', office: 'DISTRICT ATTORNEY', d: m[1] };
  if (/JUDGE/.test(t)) return { o: 'c', office: t, d: null, jur: county };
  // county, school-board, constable and other local offices: the district/precinct/beat/place the title ends with is d
  m = t.match(/^(.*?),? ((?:DISTRICT|DIST\.?|PRECINCT|BEAT|PLACE|WARD)\s*(?:NO\.?\s*)?[\w-]+)$/);
  if (m && m[1]) return { o: 'k', office: m[1], d: m[2], jur: county };
  return { o: 'k', office: t, d: null, jur: county };
}
// surname key for matching canvass column headings ("Vance, Jr. (D)", "James \"Jimmy\" Blake (L)") to ballot names
// canvass headings that do not carry the candidate's surname: the 2018 House District 83 Republican, Michael J Holden II
// on the ballot and in the precinct files, is headed "Gray II (R)" beside Jeremy Gray (D)
const ALIAS = { '2018|Gray II': 'holden' };
const sur = s => { const w = clean(s).replace(/"[^"]*"/g, ' ').replace(/\/.*$/, '').replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '').split(' '); return w[w.length - 1].toLowerCase().replace(/[^a-z]/g, ''); };
const keyOf = (y, k) => [y, k.el || `${y} General Election`, k.primary || '', k.runoff ? 'R' : '', k.o, k.office, k.d, k.jur || ''].join('|');
const nums = s => (String(s || '').match(/\d+/g) || []).map(Number);
const labelOf = c => `${c.y} ${c.office}${c.d ? ' ' + c.d : ''}${c.jur ? ' (' + c.jur + ')' : ''}`;

const b = builder(st), checks = [], sources = {}, notes = [], ours = new Map(); // ours: contest key -> {cands: Map(name->votes), w}
const unmatched = [];
const override = new Map(); // contest key -> { cand name -> canvass votes, w } where the certified canvass differs
for (const [y, cfg] of Object.entries(Y)) {
  const yr = +y, el = `${y} General Election`;
  const zipUrl = SOS + cfg.zip[0], src = { url: zipUrl, label: `Alabama Secretary of State, ${y} General Election Results - Precinct Level` };
  sources[y] = [{ label: 'Alabama Secretary of State, Election Data', url: DATA_PAGE }, { label: src.label, url: zipUrl }, { label: `Alabama State Canvassing Board, ${cfg.label}${cfg.scan ? ' (scan, transcribed)' : ''}`, url: SOS + cfg.pdf[0] }];
  const files = unzip(get(st, zipUrl, cfg.zip[1])).filter(f => /\.xlsx?$/i.test(f));
  if (files.length !== 67) throw new Error(`${y}: expected 67 county files, got ${files.length}`);
  const addRow = (k, r, f) => {
    const key = keyOf(yr, k);
    const c = ours.get(key) || { y: yr, ...k, cands: new Map(), w: 0 }; ours.set(key, c);
    let name = clean(r[2]).replace(/\s*-\s*/g, '-'); // some counties type "Kyle Richard - Garrison" (2022 SD 6)
    if (skipName(name)) return;
    const writein = isWrite(name);
    if (k.q && !writein) name = name.match(/^(Yes|No|For|Against)\b/i)[1].toUpperCase();
    let votes = 0; for (const v of r.slice(3)) if (v !== '' && v != null) { if (!/^\d+$/.test(String(v).trim())) throw new Error(`${y} ${f}: bad cell ${v}`); votes += +v; }
    let party = clean(r[1]); if (party === 'NON') party = k.q ? '' : 'NONPARTISAN';
    recs.push({ k, c, name, party, votes, writein });
  };
  const recs = [];
  const later = []; // circuit-judge titles cut off before the place number (2016 Chilton: "...19TH JUDICIAL CIRCUIT, PLACE NO.")
  for (const f of files) {
    const county = countyOf(f), byTitle = new Map();
    for (const rows of Object.values(xlsx(f))) for (const r of rows.slice(1)) {
      const t = norm(clean(r[0]).toUpperCase()); if (!t) continue;
      if (!byTitle.has(t)) byTitle.set(t, []); byTitle.get(t).push(r);
    }
    for (const [t, rows] of byTitle) {
      const choices = rows.map(r => clean(r[2])).filter(n => !skipName(n) && !isWrite(n));
      const k = classify(t, choices, county); if (!k) continue;
      if (k.office === 'CIRCUIT COURT JUDGE' && /PLACE NO\.?$/.test(k.d)) { later.push({ k, rows, f }); continue; }
      for (const r of rows) addRow(k, r, f);
    }
  }
  // such a title covers several places' contests in one block, each place's candidates followed by its write-in, over and
  // under vote rows: each row goes to the place whose candidate (named the same in the circuit's other counties) heads it
  for (const { k, rows, f } of later) {
    const circ = k.d.replace(/, PLACE NO\.?$/, ''); let cur = null;
    for (const r of rows) {
      const n = clean(r[2]);
      if (!skipName(n) && !isWrite(n)) {
        const hit = [...new Set(recs.filter(r2 => r2.k.office === 'CIRCUIT COURT JUDGE' && r2.k.d.startsWith(circ + ',') && r2.name === n).map(r2 => r2.k.d))];
        if (hit.length !== 1) throw new Error(`${y} ${f}: cannot place ${n} in ${k.d}`);
        cur = { o: 'c', office: 'CIRCUIT COURT JUDGE', d: hit[0] };
      }
      if (!cur) throw new Error(`${y} ${f}: ${k.d} block does not start with a candidate`);
      addRow(cur, r, f);
    }
  }
  // a few counties print the presidential ticket ("DONALD J. TRUMP MICHAEL R. PENC", cut off at the column width) where
  // the rest print the presidential candidate alone: the same candidate, counted under the shorter name
  const pres = new Set(recs.filter(r => /^PRESIDENT AND VICE/.test(r.k.office) && !r.writein).map(r => r.name));
  // counties also space initials differently ("J.T." / "J. T."): one candidate, shown under the spelling with the most votes
  const sp = n => n.replace(/\.\s+(?=[A-Z]\.)/g, '.'), form = new Map();
  for (const r of recs) if (!r.writein) { const k = keyOf(yr, r.k) + '|' + sp(r.name), m = form.get(k) || new Map(); m.set(r.name, (m.get(r.name) || 0) + r.votes); form.set(k, m); }
  for (const r of recs) {
    if (!r.writein) r.name = [...form.get(keyOf(yr, r.k) + '|' + sp(r.name))].sort((a, b2) => b2[1] - a[1])[0][0];
    if (/^PRESIDENT AND VICE/.test(r.k.office)) { const s = [...pres].filter(n => r.name.startsWith(n + ' ')).sort((a, b2) => a.length - b2.length)[0]; if (s) r.name = s; }
    b.add({ y: yr, el, o: r.k.o, office: r.k.office, d: r.k.d, jur: r.k.jur, name: r.name, party: r.party, votes: r.votes, writein: r.writein, src });
    if (r.writein) r.c.w += r.votes; else r.c.cands.set(r.name, (r.c.cands.get(r.name) || 0) + r.votes);
  }
  if (cfg.scan) { scanChecks(yr, cfg, src); continue; } // the 2026 canvass has no text layer: checked from the transcription

  // ---- certified canvass: each page has one heading row of "Name (P)" columns, every contest's columns ending in
  // "Write-In", and the contest totals as the first all-number row (or the row labeled "Total") after it.
  const pages = execFileSync('pdftotext', ['-raw', get(st, SOS + cfg.pdf[0], cfg.pdf[1]), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\f');
  const yours = [...ours.values()].filter(c => c.y === yr);
  const POOL = {
    x: c => (c.o === 'x' && c.office !== 'STATE BOARD OF EDUCATION MEMBER') || (c.o === 'f' && c.office !== 'UNITED STATES REPRESENTATIVE') || (c.o === 'c' && !c.jur && c.office !== 'CIRCUIT COURT JUDGE'),
    h: c => c.office === 'UNITED STATES REPRESENTATIVE', u: c => c.o === 'u', l: c => c.o === 'l',
    sboe: c => c.office === 'STATE BOARD OF EDUCATION MEMBER', cj: c => c.office === 'CIRCUIT COURT JUDGE',
    dj: c => c.o === 'c' && c.jur && /DISTRICT (COURT )?JUDGE/.test(c.office), da: c => c.office === 'DISTRICT ATTORNEY',
    cc: c => c.o === 'k' && /CIRCUIT CLERK/.test(c.office),
  };
  // which canvassed contest a heading label ("District 2", "Circuit 4, Place 2") names
  const LABEL = {
    h: (c, l) => +c.d === l[0], sboe: (c, l) => +c.d === l[0],
    cj: (c, l) => nums(c.d)[0] === l[0] && (l[1] == null ? !/PLACE/.test(c.d) : nums(c.d)[1] === l[1]), da: (c, l) => nums(c.d)[0] === l[0],
  };
  const seen = new Set(), used = new Set(), last = {};
  const take = (c, seg, vals, label) => {
    used.add(c);
    const left = new Map(c.cands); let all = 0; const diff = [];
    seg.forEach((s, j) => {
      if (s === null) { checks.push({ what: `${label}: write-ins`, ours: c.w, official: vals[j] }); all += c.w; if (c.w !== vals[j]) diff.push(['write-ins', c.w, vals[j]]); return; }
      const nm = [...left.keys()].find(x => sur(x) === s); const v = left.get(nm); left.delete(nm); all += v;
      checks.push({ what: `${label}: ${nm}`, ours: v, official: vals[j] }); if (v !== vals[j]) diff.push([nm, v, vals[j]]);
    });
    const tot = vals.reduce((a, v) => a + v, 0);
    checks.push({ what: `${label}: total votes`, ours: all, official: tot });
    if (diff.length && !cfg.ocr) override.set(keyOf(c.y, c), { y: c.y, diff, label, doc: `Alabama State Canvassing Board, ${cfg.label}`, file: src.label });
  };
  pages.forEach((p, pi) => {
    // a heading name the text layer broke before its party ("Graham, Jr." / "(D) Write-In ...") is joined back
    const lines = p.split(/\r?\n/).map(s => s.trim()).reduce((a, l) => { if (a.length && /^\([A-Z]{1,2}\)/.test(l) && !/\)$/.test(a[a.length - 1])) a[a.length - 1] += ' ' + l; else a.push(l); return a; }, []);
    const top = lines.filter(Boolean).slice(0, 5).join(' ');
    const sec = /Statewide Offices/.test(top) ? 'x' : /US House/.test(top) ? 'h' : /Alabama Senate/.test(top) ? 'u' : /Alabama House/.test(top) ? 'l'
      : /Board of Education/.test(top) ? 'sboe' : /Circuit Court Judge/.test(top) ? 'cj' : /District (Court )?Judge/.test(top) ? 'dj'
      : /District Attorney/.test(top) ? 'da' : /Circuit Clerk/.test(top) ? 'cc' : /Amendments/.test(top) ? 'amd' : null;
    if (!sec) return;
    if (sec === 'amd') return amendments(lines, pi);
    if (lines.some(l => /^Write-?In [\d,]+$/.test(l))) return vertical(lines, sec, pi);
    const isHead = l => /\([A-Z]{1,2}[)}]|Write-?In/.test(l) && !/^Write-?In\s+[\d,]+$/.test(l);
    // one heading row the text layer split over consecutive lines: joined when the figures row after them has as many
    // columns as the lines together
    const cols = l => (l.match(/\([A-Z]{1,2}[)}]|Write-?In/gi) || []).length;
    const figs = l => { const m = l.replace(/^\W*Total\s+/, '').match(/^(?:(?:\d{1,3}(?:,\d{3})*|-)\s*)+$/); return m ? m[0].trim().split(/\s+/).length : 0; };
    for (let i = 0; i < lines.length - 1; i++) {
      if (!isHead(lines[i]) || !isHead(lines[i + 1])) continue;
      let j = i + 1; while (j < lines.length && isHead(lines[j])) j++;
      const nf = lines.slice(j).map(figs).find(n => n);
      const n1 = lines.slice(i, j).reduce((a, l) => a + cols(l), 0);
      if (nf === n1 && cols(lines[i]) !== nf) lines.splice(i, j - i, lines.slice(i, j).join(' '));
    }
    // column labels under the figures ("Circuit 1, Place 1 Circuit 1, Place 2 ..."); printed rotated, one per line, they
    // come out of the text layer last column first
    const LRE = /(?:(?:Circuit|District)\s*(\d+)|(\d+)(?:st|nd|rd|th) Judicial Circuit)(?:\s*,\s*Place\s*(?:No\.\s*)?(\d+))?/g;
    const lablines = lines.map(l => [...l.matchAll(LRE)].map(m => [+(m[1] || m[2]), m[3] == null ? null : +m[3]])).filter(a => a.length);
    let labels = lablines.flat();
    if (lablines.length > 1 && lablines.every(a => a.length === 1)) labels = labels.reverse();
    // the scanned 2024 canvass's text layer puts each contest group's heading on its own line
    let nseg = 0;
    lines.forEach((hl, hi) => { if (!isHead(hl)) return;
      const segs = []; let cur = [];
      for (const part of hl.split(/(Write-?In)/i)) {
        if (/^Write-?In$/i.test(part)) { cur.push(null); segs.push(cur); cur = []; continue; }
        for (const m of part.matchAll(/([^(){}]+?)\s*\([A-Z]{1,2}[)}]/g)) cur.push(ALIAS[`${y}|${clean(m[1])}`] || sur(m[1]));
      }
      if (cur.length) segs.push(cur);
      const sig = sec + ':' + segs.map(s => s.join(',')).join('/');
      if (seen.has(sig)) return; // continuation page of a contest group already read
      const n = segs.flat().length;
      let tl = null;
      for (const l of lines.slice(hi + 1)) { if (isHead(l)) break; const m = l.replace(/^\W*Total\s+/, '').match(/^(?:(?:\d{1,3}(?:,\d{3})*|-)\s*)+$/); if (m && m[0].trim().split(/\s+/).length === n) { tl = l; break; } }
      if (!tl) return;
      seen.add(sig);
      const tot = tl.replace(/^\W*Total\s+/, '').trim().split(/\s+/).map(v => v === '-' ? 0 : +v.replace(/,/g, ''));
      // labels for this heading's columns: all of them, this heading's share of a page with several headings, or (a heading
      // that starts with the write-in column of a contest begun on the page before) aligned from the right
      const lab = labels.length === segs.length ? labels : labels.length >= nseg + segs.length ? labels.slice(nseg, nseg + segs.length)
        : labels.length && labels.length < segs.length ? [...Array(segs.length - labels.length).fill([-1]), ...labels] : null;
      nseg += segs.length;
      let i = 0;
      segs.forEach((seg, si) => {
        const vals = tot.slice(i, i + seg.length); i += seg.length;
        const names = seg.filter(Boolean).sort().join(',');
        // our contests of this section with the same surnames; several (one-candidate districts) are told apart by the
        // canvass's own column label where it prints one, otherwise taken in district order
        let cand = yours.filter(c => POOL[sec](c) && !used.has(c) && [...c.cands.keys()].map(sur).sort().join(',') === names);
        if (lab && LABEL[sec]) { const L = cand.filter(c => LABEL[sec](c, lab[si])); if (L.length) cand = L; }
        if (!cand.length) { unmatched.push(`${y} p${pi + 1} ${sec}: ${seg.join(',')}`); return; }
        cand.sort((a, b2) => (nums(a.d)[0] || 0) - (nums(b2.d)[0] || 0) || (nums(a.d)[1] || 0) - (nums(b2.d)[1] || 0) || String(a.jur).localeCompare(String(b2.jur)));
        const c = cand.find(x => (nums(x.d)[0] || 0) > (last[sec] || 0)) || cand[0];
        if (c.d && nums(c.d).length) last[sec] = nums(c.d)[0];
        take(c, seg, vals, labelOf(c));
      });
    });
  });
  // the 2016 district-judge pages list each contest down the page: "[County] [Place n]", one "Name (P) votes" line per
  // candidate, then "Write-In votes"
  function vertical(lines, sec, pi) {
    const counties = [...new Set(yours.map(c => c.jur).filter(Boolean))].sort((a, b2) => b2.length - a.length);
    let county = null, grp = [];
    for (const l of lines) {
      const lc = l.toUpperCase();
      // a candidate named like a county ("Walker (R) 137,513") is a candidate, not a county heading
      let ct = counties.find(c => lc === c || lc.startsWith(c + ' ')); if (ct && /^\(/.test(l.slice(ct.length).trim())) ct = null;
      if (ct) county = ct;
      const rest = ct ? l.slice(ct.length).trim() : l;
      let m = rest.match(/^(.+?)\s*\([A-Z]{1,2}\)\s+([\d,]+)$/);
      if (m) { grp.push([sur(m[1]), +m[2].replace(/,/g, '')]); continue; }
      m = rest.match(/^Write-?In\s+([\d,]+)$/);
      if (!m || !grp.length) continue;
      const seg = [...grp.map(g => g[0]), null], vals = [...grp.map(g => g[1]), +m[1].replace(/,/g, '')]; grp = [];
      const names = seg.filter(Boolean).sort().join(',');
      let cand = yours.filter(c => POOL[sec](c) && !used.has(c) && [...c.cands.keys()].map(sur).sort().join(',') === names);
      if (cand.length > 1 && county) cand = cand.filter(c => c.jur === county);
      if (cand.length !== 1) { unmatched.push(`${y} p${pi + 1} ${sec}: ${names} (${cand.length} contests)`); continue; }
      take(cand[0], seg, vals, labelOf(cand[0]));
    }
  }
  // amendment pages: column labels "Statewide #1" / "Proposed Statewide Amendment Number One (1)" / "Jefferson #1", a
  // "Yes No" pair per amendment and the "Total" row
  function amendments(lines, pi) {
    const p = lines.join('\n');
    const lab = [...p.matchAll(/Statewide #\s*(\d+)|Statewide Amendment Number [A-Za-z]+ \((\d+)\)|(Constitution Of Alabama Of 2022)|(?:^|\s)([A-Z][a-zA-Z_. ]*?) #\s*(\d+)/gim)]
      .map(m => m[1] || m[2] ? { d: m[1] || m[2] } : m[3] ? { cons: 1 } : /^statewide$/i.test(m[4]) ? { d: m[5] } : { jur: m[4].replace(/_/g, '.').toUpperCase(), d: m[5] });
    const tl = lines.find(l => /^Total(\s+[\d,]+)+$/.test(l)); if (!tl) return;
    const tot = tl.replace(/^Total\s+/, '').split(/\s+/).map(v => +v.replace(/,/g, ''));
    if (!lab.length || tot.length !== lab.length * 2) { if (lab.length) unmatched.push(`${y} p${pi + 1} amendments: ${lab.length} labels, ${tot.length} totals`); return; }
    lab.forEach((l, i) => {
      const c = yours.find(c => c.o === 'b' && !used.has(c) && (l.cons ? /^CONSTITUTION OF ALABAMA/.test(c.office) : l.jur ? c.jur === l.jur && c.d === l.d : c.office === 'PROPOSED STATEWIDE AMENDMENT' && c.d === l.d));
      if (!c) { unmatched.push(`${y} p${pi + 1} amendment ${l.jur || 'statewide'} #${l.d}`); return; }
      take(c, ['yes', 'no'], tot.slice(2 * i, 2 * i + 2), labelOf(c));
    });
  }
  // contests of the kinds the canvass covers that were not found in it (listed for the maintainer, not a check)
  for (const c of yours) if (!used.has(c) && Object.values(POOL).some(f => f(c))) unmatched.push(`${y} not in canvass: ${labelOf(c)}`);
}
// ---- 2026: the State Canvassing Board's certification is a scanned image with no text layer. Its Total rows were read from
// the page images into transcribed/2026-general-canvass-totals.csv (PDF page and the canvass's own page number on each row);
// the State Senate District 10 county recount sheets were read the same way into transcribed/2026-sd10-county-recounts.csv.
function scanChecks(yr, cfg, src) {
  const T = path.join(RAW, st, 'transcribed'), doc = `Alabama State Canvassing Board, ${cfg.label}`;
  const read = f => csv(fs.readFileSync(path.join(T, f), 'utf8').replace(/^﻿/, '')).filter(r => r.length > 1);
  const rows = read(`${yr}-general-canvass-totals.csv`).slice(1);
  const groups = new Map(); for (const r of rows) { if (!groups.has(r[2])) groups.set(r[2], []); groups.get(r[2]).push(r); }
  const yours = [...ours.values()].filter(c => c.y === yr), used = new Set();
  const cn = n => clean(n).replace(/\s*\([A-Z]{1,3}\)$/, '');
  const set = names => names.map(sur).sort().join('|');
  for (const [head, rs] of groups) {
    const cands = rs.filter(r => !isWrite(r[3])), q = cands.every(r => /^(Yes|No)$/i.test(r[3])), n = nums(head);
    const pool = /^Proposed Statewide Amendment/.test(head) ? c => c.o === 'b' && c.office === 'PROPOSED STATEWIDE AMENDMENT' && nums(c.d)[0] === n[0]
      : /^United States Representative/.test(head) ? c => c.office === 'UNITED STATES REPRESENTATIVE' && +c.d === n[0]
      : /^State Board Of Education/.test(head) ? c => c.office === 'STATE BOARD OF EDUCATION MEMBER' && +c.d === n[0]
      : /^State Senator/.test(head) ? c => c.o === 'u' && +c.d === n[0]
      : /^State Representative/.test(head) ? c => c.o === 'l' && +c.d === n[0]
      : /^Circuit Court Judge/.test(head) ? c => c.office === 'CIRCUIT COURT JUDGE' && nums(c.d)[0] === n[0] && nums(c.d)[1] === n[1]
      : /^District Court Judge/.test(head) ? c => c.o === 'c' && c.jur && /DISTRICT (COURT )?JUDGE/.test(c.office)
      : c => (c.o === 'x' && c.office !== 'STATE BOARD OF EDUCATION MEMBER') || (c.o === 'f' && c.office !== 'UNITED STATES REPRESENTATIVE') || (c.o === 'c' && !c.jur && c.office !== 'CIRCUIT COURT JUDGE');
    const want = set(cands.map(r => cn(r[3])));
    const hit = yours.filter(c => !used.has(c) && pool(c) && (q || set([...c.cands.keys()]) === want));
    if (hit.length !== 1) { unmatched.push(`${yr} scan p${rs[0][0]} ${head}: ${hit.length} matches`); continue; }
    const c = hit[0], label = labelOf(c), diff = []; used.add(c);
    let all = 0, tot = 0;
    for (const r of rs) {
      const off = +r[4]; tot += off;
      if (isWrite(r[3])) { checks.push({ what: `${label}: write-ins`, ours: c.w, official: off }); all += c.w; if (c.w !== off) diff.push(['write-ins', c.w, off]); continue; }
      const nm = q ? r[3].toUpperCase() : [...c.cands.keys()].find(x => sur(x) === sur(cn(r[3]))), v = c.cands.get(nm) || 0; all += v;
      checks.push({ what: `${label}: ${nm}`, ours: v, official: off }); if (v !== off) diff.push([nm, v, off]);
    }
    checks.push({ what: `${label}: total votes`, ours: all, official: tot });
    if (diff.length) override.set(keyOf(c.y, c), { y: c.y, diff, label, doc, file: src.label });
  }
  for (const c of yours) if (!used.has(c) && (['u', 'l', 'b', 'f', 'x'].includes(c.o) && !c.jur || /JUDGE/.test(c.office))) unmatched.push(`${yr} not in scan transcription: ${labelOf(c)}`);
  notes.push({ y: yr, text: `Read from the scanned ${cfg.label}` });

  // State Senator, District 10 (Cherokee, DeKalb and Etowah counties): the certification left it out "because of an automatic
  // recount"; each county's recount sheet supersedes the canvass page, and the recount figures ship.
  const rc = read(`${yr}-sd10-county-recounts.csv`).slice(1), canvFile = path.basename(cfg.pdf[1]);
  const c = yours.find(c => c.o === 'u' && +c.d === 10); if (!c) throw new Error('no 2026 State Senate District 10');
  const sum = recount => { const m = new Map(); for (const r of rc) if ((r[0] === canvFile) !== recount) { const k = isWrite(r[3]) ? 'write-ins' : [...c.cands.keys()].find(x => sur(x) === sur(r[3])); if (!k) throw new Error('SD10 recount: no ' + r[3]); m.set(k, (m.get(k) || 0) + +r[4]); } return m; };
  const canv = sum(false), rec = sum(true), label = labelOf(c), docs = [...new Set(rc.filter(r => r[0] !== canvFile).map(r => r[0]))];
  for (const [k, v] of rec) checks.push({ what: `${label} (county recounts, Nov 25, ${yr}): ${k}`, ours: k === 'write-ins' ? c.w : c.cands.get(k), official: v });
  const diff = [...rec].map(([k, v]) => [k, k === 'write-ins' ? c.w : c.cands.get(k), v]).filter(([, m, v]) => m !== v);
  const f = m => [...m].map(([k, v]) => `${k} ${Number(v).toLocaleString('en-US')}`).join(', ');
  sources[yr].push(...docs.map(d => ({ label: `${d.replace(/\.pdf$/, '')} (county recount, State Senator, District 10)`, url: SOS + 'election-2026/' + d })));
  override.set(keyOf(c.y, c), { y: c.y, diff, label, text: `${label}: the State Canvassing Board left this contest out of its certification (${cfg.label}) because of an automatic recount; its canvass page prints ${f(canv)}. The Cherokee, DeKalb and Etowah county recounts of Nov 25, ${yr} (${docs.join(', ')}) give ${f(rec)}. The recount figures are shown.` });
}
// ================= primaries, primary runoffs and the special elections with precinct files =================
// The SoS publishes the same county precinct-level files (contest title, party, candidate, one column per precinct) for each
// statewide primary and primary runoff, the Dec 12, 2017 U.S. Senate special general and the 2020 House District 49 special
// primary. Party REP/DEM = that party's primary; a blank party = a nonpartisan question or local election held the same day.
// Checks: Alabama's parties canvass and certify their primaries. Where a party's certification is published as a spreadsheet,
// each of its contests is matched to ours by the candidates' surnames (only where exactly one of our contests has that set of
// candidates) and every candidate's total checked; where the party's certified figure differs from the county files, the
// party's certified figure ships and a note quotes both.
const PARTY = { REP: 'Republican', DEM: 'Democratic' };
const ED = 'election-data/';
const PRI = [
  { y: 2016, el: '2016 Primary Election', date: 'March 1, 2016', zip: ED + '2017-06/2016-Primary-PrecinctLevel.zip',
    cert: [['Republican', 'election-data/2016/primaryResultsCertified-Republican-Spreadsheet-2016-03-11%20(1).xlsx', 'Alabama Republican Party, Certification of Results, 2016 Primary Election (spreadsheet, 3/11/2016)']] },
  { y: 2017, el: '2017 Special General Election', date: 'December 12, 2017', sp: true, general: true, zip: ED + '2018-03/2017-Special-General-PrecinctLevel.zip' },
  { y: 2018, el: '2018 Primary Election', date: 'June 5, 2018', zip: ED + '2018-07/2018-Official-Primary-Precinct-Results_1.zip',
    cert: [['Republican', 'election-2018/2018%20Republican%20Primary%20Results.xlsx', 'Alabama Republican Party, 2018 Primary Election Results (spreadsheet)']] },
  { y: 2020, el: '2020 Primary Election', date: 'March 3, 2020', zip: ED + '2020-06/2020%20Primary%20Precinct%20Results.zip',
    cert: [['Republican', 'election-2020/Republican%20Party-Official_2020_Primary_Election_Results.xlsx', 'Alabama Republican Party, Official 2020 Primary Election Results (spreadsheet)'], ['Democratic', 'election-2020/Democratic_Party-Official_2020_Primary_Election_Results.xlsx', 'Alabama Democratic Party, Official 2020 Primary Election Results (spreadsheet)']] },
  { y: 2020, el: '2020 Primary Runoff Election', date: 'July 14, 2020', runoff: true, zip: ED + '2020-08/2020%20Primary%20Runoff%20Precinct%20Results.zip',
    cert: [['Republican', 'election-2020/Copy%20of%20July%202020%20Primary%20Run-off%20Official%20Results.xlsx', 'Alabama Republican Party, July 2020 Primary Runoff Official Results (spreadsheet)'], ['Democratic', 'election-2020/Copy%20of%202020%20Democratic%20Runoff.xlsx', 'Alabama Democratic Party, 2020 Democratic Primary Runoff Results (spreadsheet)']] },
  { y: 2020, el: '2020 House District 49 Special Primary Election', date: 'August 2020', sp: true, zip: ED + '2020-08/2020%20HD49%20Primary%20Precinct%20Results.zip' },
  { y: 2022, el: '2022 Primary Election', date: 'May 24, 2022', zip: ED + '2022-06/2022%20Primary%20Precinct%20Results.zip',
    cert: [['Republican', 'election-2022/AL%20Republican%20Party%202022%20Primary%20Results%20Official.xlsx', 'Alabama Republican Party, 2022 Primary Results Official (spreadsheet)'], ['Democratic', 'election-2022/AL%20Democratic%20Party%202022%20Primary%20Results.xlsx', 'Alabama Democratic Party, 2022 Primary Results (spreadsheet)']] },
  { y: 2022, el: '2022 Primary Runoff Election', date: 'June 21, 2022', runoff: true, zip: ED + '2022-07/2022%20Primary%20Runoff%20Precinct%20Results.zip',
    cert: [['Republican', 'election-2022/AL%20Republican%20Party%202022%20Runoff%20Results%20Official.xlsx', 'Alabama Republican Party, 2022 Runoff Results Official (spreadsheet)'], ['Democratic', 'election-2022/2022%20Democratic%20Runoff%20Results.xlsx', 'Alabama Democratic Party, 2022 Democratic Runoff Results (spreadsheet)']] },
  { y: 2024, el: '2024 Primary Election', date: 'March 5, 2024', zip: ED + '2024-04/2024%20Primary%20Precinct%20Results.ZIP',
    cert: [['Republican', 'election-2024/RepublicanPartyOfficial-2024PrimaryResult-Amended.xlsx', 'Alabama Republican Party, Official 2024 Primary Results, Amended (spreadsheet)'], ['Democratic', 'election-2024/Democratic_Party-Official_2024_Primary_Election_Results.xlsx', 'Alabama Democratic Party, Official 2024 Primary Election Results (spreadsheet)']] },
  { y: 2024, el: '2024 Primary Runoff Election', date: 'April 16, 2024', runoff: true, zip: ED + '2024-07/2024%20Primary%20Runoff%20Precinct%20Results.zip' },
  { y: 2026, el: '2026 Primary Election', date: 'May 19, 2026', zip: ED + '2026-07/2026_Primary_Election.zip',
    cert: [['Republican', '05-29-2026/GOP%20Results.xlsx', 'Alabama Republican Party, Certification of Results, 2026 Primary Election (spreadsheet, 6/2/2026)', 'https://www.sos.alabama.gov/sites/default/files/'], ['Democratic', 'election-2026/2026%20Democratic%20Primary%20Election%20Results.xlsx', 'Alabama Democratic Party, Certification of Results, 2026 Primary Election (spreadsheet, 6/2/2026)']] },
  { y: 2026, el: '2026 Primary Runoff Election', date: 'June 16, 2026', runoff: true, zip: ED + '2026-07/2026_PRIMARY_RUNOFF_ELECTION.zip',
    cert: [['Republican', ED + '2026-07/2026%20Alabama%20Republican%20Party%20Primary%20Runoff%20Precinct%20Results.zip', 'Alabama Republican Party, 2026 Primary Runoff Races by County (spreadsheet in the party\'s precinct results archive)', null, '2026 Primary Runoff Races by County.xlsx'], ['Democratic', 'election-2026/2026%20Democratic%20Primary%20Runoff%20Election%20Results.xlsx', 'Alabama Democratic Party, Certification of Results, 2026 Primary Runoff Election (spreadsheet, 7/1/2026)']] },
];
// contests whose title a county's file cut off before the district number: the district, from the party's certification
// of results for that primary (keyed by election and the contest's candidates as they appear in the precinct files)
const CUT = {};
const xget = rel =>get(st, SOS + rel, 'extra/' + decodeURIComponent(rel.split('/').pop()));
const normP = t => norm(t.replace(/\s*\((REP|DEM|IND)\)$/, '')
  .replace(/^ASSOC(?:IATE)? JUSTICE OF (?:THE )?SUPREME COURT,? PL(?:ACE)?\.? (?:NO\.? ?)?(\d+)$/, 'ASSOCIATE JUSTICE OF THE SUPREME COURT, PLACE $1')
  .replace(/^CHIEF JUSTICE OF SUPREME COURT$/, 'CHIEF JUSTICE OF THE SUPREME COURT')
  .replace(/^(?:FOR )?COURT (?:OF )?(CIVIL|CRIMINAL) APPEALS JUDGE, PL(?:ACE)?\.? (?:NO\.? ?)?(\d+)$/, 'COURT OF $1 APPEALS JUDGE, PLACE $2')
  .replace(/^PUBLIC SERVICE COMMISSION, PLACE NO\.? ?(\d)$/, 'PUBLIC SERVICE COMMISSION, PLACE $1')
  .replace(/^STATE (REPRESENTATIVE|SENATOR), DISTRICT NO\.? ?(\d+)$/, 'STATE $1, DISTRICT $2'));
const COUNTIES = new Set();
function classifyP(t, choices, county) {
  if (/^(REGISTERED VOTERS|BALLOTS CAST|STRAIGHT PARTY)\b/.test(t)) return null;
  // counties split between congressional districts also report the presidential primary by district
  let m = t.match(/^PRESIDENT OF THE UNITED STATES,? (\d+(?:ST|ND|RD|TH)) (?:CONGRESSION(?:AL)? )?DIST(?:RICT)?$/);
  if (m) return { o: 'f', office: 'PRESIDENT OF THE UNITED STATES', d: `${m[1]} CONGRESSIONAL DISTRICT`, jur: county };
  if (/^PRESIDENT OF THE UNITED STATES$/.test(t)) return { o: 'f', office: t, d: null };
  // party convention delegates (statewide places, or by congressional district) and state party executive committees
  m = t.match(/^(.*?DELEGATES?),? (.+)$/); if (m) return { o: 'k', office: m[1], d: m[2] };
  m = t.match(/^(STATE (?:DEMOCRATIC|REPUBLICAN) EXECUTIVE COMMITTEE(?: \((?:MALE|FEMALE)\))?),? (DISTRICT(?: \d+)?)$/); if (m) return { o: 'k', office: m[1], d: m[2] };
  const k = classify(t, choices, county); if (!k) return null;
  // a local office whose title names its county belongs to that county, whichever county's file reports it
  if (k.jur) { const c = [...COUNTIES].find(c => new RegExp(`(^|[ ,(])${c.replace('.', '\\.')} COUNTY\\b`).test(t.toUpperCase())); if (c) k.jur = c; }
  return k;
}
const pcands = []; // [{ e, k, c(ours entry) }] for the party-certification checks
for (const e of PRI) {
  const zipUrl = SOS + e.zip, src = { url: zipUrl, label: `Alabama Secretary of State, ${e.el} Results - Precinct Level` };
  (sources[e.y] ||= []).push({ label: src.label, url: zipUrl });
  const files = unzip(xget(e.zip)).filter(f => /\.xlsx?$/i.test(f));
  for (const f of files) COUNTIES.add(countyOf(f));
  const recs = [];
  for (const f of files) {
    const county = countyOf(f), byTitle = new Map();
    for (const rows of Object.values(xlsx(f))) for (const r of rows.slice(1)) {
      const t = normP(clean(r[0]).toUpperCase()); if (!t) continue;
      const k = t + '\u0001' + clean(r[1]);
      if (!byTitle.has(k)) byTitle.set(k, []); byTitle.get(k).push(r);
    }
    for (const [tk, rows] of byTitle) {
      const [t, pc] = tk.split('\u0001');
      // a title the county's system cut off before its district number ("STATE DEMOCRATIC EXECUTIVE COMMITTEE (FEMALE),
      // DISTRICT") can hold several districts' contests one after another, each ending with its over/under vote rows
      const blocks = [[]];
      rows.forEach((r, i) => { blocks[blocks.length - 1].push(r); if (/^Under Votes$/i.test(clean(r[2])) && i < rows.length - 1 && !isWrite(clean(rows[i + 1][2]))) blocks.push([]); });
      for (const bl of blocks) {
        const choices = bl.map(r => clean(r[2])).filter(n => !skipName(n) && !isWrite(n));
        // Butler County's 2018 primary file prints the statewide amendment's "Yes-Statewide Amendment" / "No-Statewide
        // Amendment" rows under the executive-committee title above them
        const tt = choices.length && choices.every(n => /^(Yes|No)-Statewide Amendment$/i.test(n)) ? 'PROPOSED STATEWIDE AMENDMENT NUMBER ONE (1)' : t;
        const k = classifyP(tt, choices, county); if (!k) continue;
        if (tt !== t) notes.push({ y: e.y, text: `${e.el}: ${county} County's precinct file prints the statewide amendment's "Yes-Statewide Amendment" and "No-Statewide Amendment" rows under the title "${t}"; they are counted in the statewide amendment.` });
        const primary = k.o === 'b' || e.general ? null : PARTY[pc] || null;
        Object.assign(k, { el: e.el, primary, runoff: e.runoff || undefined, sp: e.sp || undefined });
        if (blocks.length > 1 || /, ?(DISTRICT|DIST\.?|PLACE|PLACE NO\.?)$/.test(t)) k.cut = { t, county, names: choices };
        for (const r of bl) {
          let name = clean(r[2]).replace(/\s*-\s*/g, '-');
          if (skipName(name)) continue;
          const writein = isWrite(name);
          if (k.o === 'b' && !writein) name = name.match(/^(Yes|No|For|Against)\b/i)[1].toUpperCase();
          let votes = 0; for (const v of r.slice(3)) if (v !== '' && v != null) { if (!/^\d+$/.test(String(v).trim())) throw new Error(`${e.el} ${f}: bad cell ${v}`); votes += +v; }
          let party = clean(r[1]); if (party === 'NON') party = 'NONPARTISAN';
          recs.push({ k, name, party: k.o === 'b' ? '' : party, votes, writein });
        }
      }
    }
  }
  // cut-off titles: the blocks (across counties) that share a candidate are one contest
  const comps = []; // { t, names: Set, ids: [] }
  for (const id of new Set(recs.filter(r => r.k.cut).map(r => r.k.cut))) {
    const hit = comps.filter(c => c.t === id.t && id.names.some(n => c.names.has(n)));
    const c = hit[0] || { t: id.t, names: new Set(), ids: [] }; if (!hit.length) comps.push(c);
    for (const h of hit.slice(1)) { h.names.forEach(n => c.names.add(n)); c.ids.push(...h.ids); comps.splice(comps.indexOf(h), 1); }
    id.names.forEach(n => c.names.add(n)); c.ids.push(id);
  }
  const byT = new Map(); for (const c of comps) byT.set(c.t, (byT.get(c.t) || 0) + 1);
  for (const c of comps) {
    if (byT.get(c.t) < 2) continue; // the title names one contest only
    const ns = [...c.names].sort(), d = CUT[`${e.el}|${ns.join('|')}`];
    if (!d) unmatched.push(`${e.el} cut title ${c.t} [${c.ids[0].names.length}]: ${ns.join(' | ')} (${[...new Set(c.ids.map(i => i.county))].join(', ')})`);
    for (const r of recs) if (c.ids.includes(r.k.cut)) r.k = { ...r.k, d: d || `${r.k.d} (${ns.map(sur).join(', ')})` };
  }
  // counties space initials differently ("J.T." / "J. T."): one candidate, shown under the spelling with the most votes
  const sp = n => n.replace(/\.\s+(?=[A-Z]\.)/g, '.'), form = new Map();
  for (const r of recs) if (!r.writein) { const kk = keyOf(e.y, r.k) + '|' + sp(r.name), m2 = form.get(kk) || new Map(); m2.set(r.name, (m2.get(r.name) || 0) + r.votes); form.set(kk, m2); }
  for (const r of recs) {
    if (!r.writein) r.name = [...form.get(keyOf(e.y, r.k) + '|' + sp(r.name))].sort((a, b2) => b2[1] - a[1])[0][0];
    b.add({ y: e.y, el: e.el, o: r.k.o, office: r.k.office, d: r.k.d, jur: r.k.jur, sp: r.k.sp, runoff: r.k.runoff, primary: r.k.primary, name: r.name, party: r.party, votes: r.votes, writein: r.writein, src });
    const key = keyOf(e.y, r.k), c = ours.get(key) || { y: e.y, ...r.k, cands: new Map(), w: 0 }; ours.set(key, c);
    if (r.writein) c.w += r.votes; else c.cands.set(r.name, (c.cands.get(r.name) || 0) + r.votes);
  }
  for (const [party, rel, label, base, inner] of e.cert || []) {
    let f = get(st, (base || SOS) + rel, 'extra/' + decodeURIComponent(rel.split('/').pop()));
    if (inner) f = unzip(f).find(x => path.basename(x) === inner);
    sources[e.y].push({ label, url: (base || SOS) + rel });
    partyCheck(e, party, f, label);
  }
}
// a party's certification spreadsheet -> [{ label, names, votes }]: statewide blocks of "Name | votes" rows ending in "Total"
// (Republican Party), a county-by-candidate matrix (title row, candidate row, one row per county, a total row), or one row
// per office/candidate/county
function certGroups(f) {
  const wb = xlsx(f), out = [];
  const isNum = v => typeof v === 'number' || /^\d+$/.test(String(v).trim());
  const names = Object.keys(wb);
  for (const s of names) {
    const rows = wb[s]; const h = (rows[0] || []).map(clean);
    // one row per office / candidate (and county): summed
    const io = h.indexOf('Office'), ib = h.indexOf('Ballot Name');
    if (io >= 0 && ib >= 0) {
      const iv = h.indexOf('Votes'), m = new Map();
      for (const r of rows.slice(1)) { if (!clean(r[io]) || !clean(r[ib])) continue;
        const key = [r[io], ...(iv >= 0 ? [] : h.slice(io + 1, ib).map((_, j) => r[io + 1 + j]))].map(clean).join(' ');
        const g = m.get(key) || { label: key, c: new Map() }; m.set(key, g);
        const v = iv >= 0 ? +r[iv] || 0 : r.reduce((a, x, j) => a + (j > ib && !/total/i.test(h[j]) && isNum(x) ? +x : 0), 0); // county columns, not the TOTAL column
        g.c.set(clean(r[ib]), (g.c.get(clean(r[ib])) || 0) + v);
      }
      for (const g of m.values()) out.push({ label: g.label, names: [...g.c.keys()], votes: [...g.c.values()] });
      continue;
    }
    // county matrix: the row starting "Autauga" and the rows of counties after it
    const ia = rows.findIndex(r => clean(r[0]) === 'Autauga');
    if (ia > 0 && names.length === 1) {
      const nm = rows[ia - 1].map(clean), ti = ia > 1 ? rows[ia - 2].map(clean) : [];
      let iz = ia; while (iz + 1 < rows.length && /^[A-Z][A-Za-z. ]+$/.test(clean(rows[iz + 1][0])) && !/total/i.test(clean(rows[iz + 1][0]))) iz++;
      const tr = rows.slice(iz + 1, iz + 3).find(r => (/total/i.test(clean(r[0])) || !clean(r[0])) && r.slice(1).some(isNum));
      let g = null;
      for (let j = 1; j < nm.length; j++) {
        if (ti[j] || !nm[j] || !g) { if (g && g.names.length) out.push(g); g = nm[j] ? { label: ti[j] || '', names: [], votes: [] } : null; if (!g) continue; }
        g.names.push(nm[j]); g.votes.push(tr ? (isNum(tr[j]) ? +tr[j] : 0) : rows.slice(ia, iz + 1).reduce((a, r) => a + (isNum(r[j]) ? +r[j] : 0), 0));
      }
      if (g && g.names.length) out.push(g);
      continue;
    }
  }
  if (out.length) return out;
  // statewide blocks: the "Summary" / "Overall" / "ALL" sheet
  const s = names.find(n => /^(Summary|Overall|ALL)$/i.test(n.trim())) || names[0], rows = wb[s];
  const W = Math.max(...rows.map(r => r.length));
  for (let c = 0; c < W - 1; c++) {
    let g = null;
    for (let i = 0; i <= rows.length; i++) {
      const r = rows[i] || [], n = clean(r[c]), v = r[c + 1];
      if (n && !/^(Total|Votes)$/i.test(n) && !isNum(n) && isNum(v) && !(i > 0 && clean((rows[i - 1] || [])[c + 1]) === '' && false)) { if (!g) g = { label: clean((rows[i - 1] || [])[c]) || clean((rows[i - 1] || [])[c - 1]), names: [], votes: [] }; g.names.push(n); g.votes.push(+v); continue; }
      if (g) { if (/^Total$/i.test(n) || !n) out.push(g); g = null; }
    }
  }
  return out;
}
function partyCheck(e, party, f, label) {
  const mine = [...ours.values()].filter(c => c.el === e.el && c.primary === party);
  const used = new Set();
  const set = ns => ns.map(sur).sort().join('|');
  for (const g of certGroups(f)) {
    const ns = g.names.filter(n => !/^(Total|Write-?In|Over Votes|Under Votes)$/i.test(n));
    if (!ns.length) continue;
    const want = set(ns);
    const hit = mine.filter(c => !used.has(c) && set([...c.cands.keys()]) === want);
    if (hit.length !== 1) { if (ns.length > 1) unmatched.push(`${e.el} ${party} cert "${g.label}" (${ns.join(', ')}): ${hit.length} matches`); continue; }
    const c = hit[0]; used.add(c);
    const lab = `${e.el}, ${party} primary: ${labelOf(c)}`, diff = []; let all = 0, tot = 0;
    const left = [...c.cands.keys()], full = s => clean(s).toUpperCase().replace(/[^A-Z ]/g, '');
    g.names.forEach((n, i) => { if (!ns.includes(n)) return; const nm = left.find(x => full(x) === full(n)) || left.find(x => sur(x) === sur(n)); left.splice(left.indexOf(nm), 1); const v = c.cands.get(nm); all += v; tot += g.votes[i]; checks.push({ what: `${lab}: ${nm}`, ours: v, official: g.votes[i] }); if (v !== g.votes[i]) diff.push([nm, v, g.votes[i]]); });
    checks.push({ what: `${lab}: total votes`, ours: all, official: tot });
    // the SoS precinct-level files were published after the party's certification: their figures ship, and the note
    // quotes both documents
    const fmt2 = n => Number(n).toLocaleString('en-US');
    if (diff.length) notes.push({ y: c.y, text: `${lab}: the party's certification (${label}) prints ${diff.map(([n, , o]) => `${n} ${fmt2(o)}`).join(', ')}; the Secretary of State's later county precinct-level results files (${e.el} Results - Precinct Level) add up to ${diff.map(([n, m2]) => `${n} ${fmt2(m2)}`).join(', ')}. The precinct-level figures are shown.` });
  }
  for (const c of mine) if (!used.has(c) && c.cands.size > 1 && c.o !== 'k') unmatched.push(`${e.el} ${party}: not in party certification: ${labelOf(c)}`);
}
// ---- 2026 "Republication Results From The Special Congressional Election" (SoS election-data page, workbook dated 2026-09):
// a Summary sheet with each congressional district's districtwide totals (Districts 1, 2, 6 and 7) and one sheet per county
// with that county's portion of each district. The Summary totals ship; each candidate's county portions are checked against them.
{
  const rel = 'election-data/2026-09/Republication%20Results%20From%20The%20Special%20Congressional%20Election.xlsx';
  const url = SOS + rel, src = { url, label: 'Alabama Secretary of State, Republication Results From The Special Congressional Election (2026)' };
  const el = '2026 Special Congressional Election';
  (sources[2026] ||= []).push(src);
  const wb = xlsx(xget(rel));
  // a sheet -> [{ d, rows: [[candidate, votes]], total }] for each 4-column block of "U.S. Congress — Congressional District n"
  const blocks = rows => {
    const out = [];
    // a sheet can hold several stacked tables, each starting with a row of district titles
    rows.forEach((hr, hi) => {
      if (!hr.some(x => /Congressional District \d+/.test(clean(x)))) return;
      for (let c = 0; c < hr.length; c++) {
        const m = /Congressional District (\d+)/.exec(clean(hr[c])); if (!m) continue;
        const g = { d: m[1], rows: [], total: null };
        for (const r of rows.slice(hi + 3)) { const n = clean(r[c]); if (!n) break; if (/^Total Votes$/i.test(n)) { g.total = r[c + 1]; break; } g.rows.push([n, r[c + 1]]); }
        out.push(g);
      }
    });
    return out;
  };
  const num = v => (typeof v === 'number' || /^\d+$/.test(String(v).trim())) ? +v : null;
  const sum = new Map(); // district -> candidate -> county sum
  const bad = [];
  for (const [sn, rows] of Object.entries(wb)) {
    if (sn === 'Summary') continue;
    for (const g of blocks(rows)) for (const [n, v] of g.rows) {
      const m = sum.get(g.d) || new Map(); sum.set(g.d, m);
      if (num(v) === null) bad.push(`${sn} County, District ${g.d}, ${n}: "${v}"`);
      m.set(n, (m.get(n) || 0) + (num(v) || 0));
    }
  }
  for (const g of blocks(wb.Summary)) {
    let all = 0;
    for (const [n, v] of g.rows) {
      b.add({ y: 2026, el, o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: g.d, sp: true, name: n, party: '', votes: +v, src });
      all += +v;
      checks.push({ what: `2026 Special Congressional Election, UNITED STATES REPRESENTATIVE ${g.d}: ${n} (county sheets vs Summary)`, ours: (sum.get(g.d) || new Map()).get(n) || 0, official: +v });
    }
    checks.push({ what: `2026 Special Congressional Election, UNITED STATES REPRESENTATIVE ${g.d}: total votes (Summary candidates vs printed total)`, ours: all, official: +g.total });
  }
  if (bad.length) notes.push({ y: 2026, text: `2026 Special Congressional Election: the workbook's county sheets print a non-numeric vote count where a number belongs (${bad.join('; ')}); the Summary sheet's districtwide totals are shown.` });
}
if (process.env.AL_DEBUG) fs.writeFileSync(process.env.AL_DEBUG, unmatched.join('\n'));
// Where the county precinct files and the State Canvassing Board's certified canvass give different figures for a contest,
// the certified canvass (the later and more authoritative document) is what ships; the check comparing the precinct-file
// sum with the canvass stays failing as the published discrepancy, and a note quotes both figures and both documents.
const contests = b.contests();
const fmt = n => Number(n).toLocaleString('en-US');
for (const c of contests) {
  const o = override.get(keyOf(c.y, c)); if (!o) continue;
  for (const [nm, mine, off] of o.diff) {
    if (nm === 'write-ins') { c.w = off || undefined; continue; }
    const e = c.c.find(e => e[0] === String(nm).toUpperCase()); if (!e) throw new Error('override: no ' + nm + ' in ' + o.label); e[2] = off;
  }
  c.c.sort((a, b2) => b2[2] - a[2]);
  notes.push({ y: c.y, text: o.text || `${o.label}: the county precinct-level results files (${o.file}) add up to ${o.diff.map(([n, m]) => `${n} ${fmt(m)}`).join(', ')}; the certified canvass (${o.doc}) prints ${o.diff.map(([n, , f]) => `${n} ${fmt(f)}`).join(', ')}. The certified canvass figures are shown.` });
}
write(st, { authority: 'Alabama Secretary of State (results certified by the State Canvassing Board)', sources, contests, checks, notes });
