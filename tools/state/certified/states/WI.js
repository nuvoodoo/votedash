'use strict';
// Wisconsin: Wisconsin Elections Commission "Ward by Ward Report" workbooks (WEC Canvass Reporting System), the canvass
// of every election WEC canvasses: November generals, partisan primaries, spring elections and spring primaries
// (Supreme Court, Court of Appeals, Circuit Court, State Superintendent, presidential preference vote, statewide
// referenda) and special elections and special primaries for legislative and congressional seats.
// Each sheet: "WEC Canvass Reporting System", "Ward by Ward Report", the election as WEC names it ("2024 General
// Election", "7/2/2024 Special Partisan Primary State Senate District 4"), then contest blocks: title row, a header row
// ("Total Votes Cast", party per column), a candidate-name row, ward rows, "County Totals:" rows and a closing
// "Office Totals:" row. Partisan primary contests carry the party after the title ("GOVERNOR - Democratic"); where a
// special partisan primary prints no party, the party is the one printed over every candidate column.
// Files: the election pages on elections.wi.gov refuse scripts, but the files themselves download directly from
// https://elections.wi.gov/sites/default/files/... . The earlier workbooks (RAW/WI/vd_*.xlsx) were collected in a
// browser; the rest (RAW/WI/wec/, named after their path under /sites/default/files with "/" as "__") were fetched from
// their file URLs. Every workbook is identified by the election named inside it, never by its file name.
// The "Ward by Ward Report by Congressional District" workbooks regroup the same canvass by congressional district; the
// contests are taken from the plain Ward by Ward Report (the same contest appearing in two workbooks is taken once, and
// when the two print different Office Totals both figures are published as a note).
// Every contest in the workbooks ships: state legislature, statewide executive (Governor and Lt. Governor from the
// joint-ticket column, which prints both names over one vote count), judicial, federal, county District Attorney and
// statewide referenda.
// Checks, per contest: each candidate column summed over the ward rows = that column's "Office Totals:" figure, and the
// summed candidate + write-in/scattering votes = the "Office Totals:" Total Votes Cast.
// sp: contests WEC titles "SPECIAL ELECTION FOR ...", contests of elections WEC names "Special ...", and the 2024
// "REPRESENTATIVE IN CONGRESS DISTRICT 8: Term ending Jan. 3, 2025" contest (printed as a term ending before the
// regular term, which is printed "(Term Jan. 3, 2025 - Jan. 3, 2027)").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { RAW, local, xlsx, pdf, num, builder, write } = require('../lib');
const st = 'WI';
const SITE = 'https://elections.wi.gov/sites/default/files/';

const VD = [
  ['vd_WI_2016_ward_state_senate.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report-State%2520Senate.xlsx'],
  ['vd_WI_2016_ward_assembly.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report-Assembly.xlsx'],
  ['vd_WI_2018_ward_statewide_constitutional.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report-Gen%2520Election-Statewide%2520Constitution%2520Offices.xlsx'],
  ['vd_WI_2018_ward_state_senate.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report-Gen%2520Election-State%2520Senator_0.xlsx'],
  ['vd_WI_2018_ward_assembly.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report-Gen%2520Election-Assembly_0.xlsx'],
  ['vd_WI_2020_ward_state_senate.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report%2520-%2520State%2520Senate.xlsx'],
  ['vd_WI_2020_ward_assembly.xlsx', 'legacy/Ward%2520by%2520Ward%2520Report%2520-%2520Representative%2520to%2520the%2520Assembly.xlsx'],
  ['vd_WI_2022_ward_governor.xlsx', 'documents/Ward%20by%20Ward%20Report_Governor_0.xlsx'],
  ['vd_WI_2022_ward_attorney_general.xlsx', 'documents/Ward%20by%20Ward%20Report_Attorney%20General_0.xlsx'],
  ['vd_WI_2022_ward_secretary_of_state.xlsx', 'documents/Ward%20by%20Ward%20Report_Secretary%20of%20State_0.xlsx'],
  ['vd_WI_2022_ward_state_treasurer.xlsx', 'documents/Ward%20by%20Ward%20Report_State%20Treasurer_0.xlsx'],
  ['vd_WI_2022_ward_state_senate.xlsx', 'documents/Ward%20by%20Ward%20Report_State%20Senator_0.xlsx'],
  ['vd_WI_2022_ward_assembly.xlsx', 'documents/Ward%20by%20Ward%20Report_Representative%20to%20the%20Assembly_0.xlsx'],
  ['vd_WI_2024_ward_federal_state.xlsx', 'documents/Ward%20by%20Ward%20Report_November%205%202024%20General%20Election_Federal%20and%20State%20Contests.xlsx'],
  ['vd_WI_2026_ward.xlsx', 'documents/November%203%202026%20General%20Election%20Ward%20by%20Ward%20Report.xlsx'],
].map(([name, p]) => ({ f: local(st, name), name, url: SITE + p }));
const WEC = path.join(RAW, st, 'wec');
const wecFiles = fs.existsSync(WEC) ? fs.readdirSync(WEC).filter(n => /\.xlsx?$/i.test(n)).map(n => ({ f: path.join(WEC, n), name: n,
  // files under /legacy/ keep "%20" in their stored names, so their URLs carry it encoded again (%2520)
  url: SITE + n.split('__').map(s => encodeURIComponent(/^legacy__/.test(n) ? s.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/,/g, '%2C') : s)).join('/') })) : [];
// amended / recount / "includes" workbooks supersede the originals: read first, so their contests win
// (the by-Congressional-District regroupings last)
// (then the plain reports, then the pre-recount / recount-pending ones, then county-level reports and the
// by-Congressional-District regroupings)
const prio = n => (/Recount\s+Canvass Results|post-Presidential recount|After Recount/i.test(n) && !/County/i.test(n) ? 0 : /by Congressional District|by CD|County Report|County by County|Cty Report|County Results|CxC|Canvass Results|Summary Results|Statewide Results/i.test(n) ? 3
  : /pending|under recount|original|pre-/i.test(n) ? 2 : /amended|recount|includes/i.test(n) ? 0 : 1);
const FILES = [...VD, ...wecFiles].sort((a, b) => prio(a.name) - prio(b.name) || (a.name.startsWith('vd_') ? -1 : 0) - (b.name.startsWith('vd_') ? -1 : 0) || a.name.localeCompare(b.name));

const cellText = c => String(c == null ? '' : c).trim();
const isEmpty = r => !r.some(c => cellText(c));
const NOCAND = /^No Candidate$/i;
const PARTY = { DEM: 'Democratic', REP: 'Republican', LIB: 'Libertarian', CON: 'Constitution', WGR: 'Wisconsin Green', GRN: 'Green' };
const tcase = s => s.toLowerCase().replace(/\b[a-z]/g, x => x.toUpperCase());

// contest title as printed -> { o, office, d, jur, sp, ticket, primary }
function contestOf(title) {
  let t = title.replace(/\s+/g, ' ').trim(), m, primary = null, sp = false;
  if ((m = / - (Democratic|Republican|Libertarian|Constitution|Wisconsin Green|Green|Independent|Wisconsin Conservative|Conservative)$/i.exec(t))) { primary = tcase(m[1]); t = t.slice(0, m.index).trim(); }
  const T = t.toUpperCase();
  let u = T;
  if ((m = /^SPECIAL (?:ELECTION FOR|PRIMARY|PRIMARY FOR) (.+)$/.exec(u))) { sp = true; u = m[1]; }
  const r = x => ({ primary, sp, d: null, ...x, sp: sp || !!x.sp });
  if ((m = /^STATE SENATOR,? DISTRICT (\d+)\b/.exec(u))) return r({ o: 'u', office: 'STATE SENATOR', d: m[1] });
  if ((m = /^REPRESENTATIVE TO THE ASSEMBLY,? DISTRICT (\d+)\b/.exec(u))) return r({ o: 'l', office: 'REPRESENTATIVE TO THE ASSEMBLY', d: m[1] });
  if (/^GOVERNOR ?\/ ?LIEUTENANT GOVERNOR$/.test(u)) return r({ o: 'x', office: 'GOVERNOR', ticket: 'LIEUTENANT GOVERNOR' });
  if (/^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|SECRETARY OF STATE|STATE TREASURER|STATE SUPERINTENDENT OF PUBLIC INSTRUCTION)$/.test(u)) return r({ o: 'x', office: u });
  if (/^PRESIDENT OF THE UNITED STATES$/.test(u)) return r({ o: 'f', office: u, ticket: 'VICE PRESIDENT OF THE UNITED STATES', noSecond: true });
  if (/^UNITED STATES SENATOR$/.test(u)) return r({ o: 'f', office: u });
  if ((m = /^REPRESENTATIVE IN CONGRESS,? DISTRICT (\d+)\b(.*)$/.exec(u))) return r({ o: 'f', office: 'REPRESENTATIVE IN CONGRESS', d: m[1], sp: /TERM ENDING/.test(m[2]) });
  if (/^JUSTICE OF THE SUPREME COURT$/.test(u)) return r({ o: 'c', office: u });
  if ((m = /^COURT OF APPEALS JUDGE,? DISTRICT ([0-9IV]+)$/.exec(u))) return r({ o: 'c', office: 'COURT OF APPEALS JUDGE', d: m[1] });
  if ((m = /^(.+? (?:COUNTY|COUNTIES)) CIRCUIT COURT JUDGE(?:,? BRANCH (\w+))?$/.exec(u))) return r({ o: 'c', office: 'CIRCUIT COURT JUDGE', jur: m[1], d: m[2] ? 'BRANCH ' + m[2] : null });
  if ((m = /^(.+? (?:COUNTY|COUNTIES)) DISTRICT ATTORNEY$/.exec(u))) return r({ o: 'k', office: 'DISTRICT ATTORNEY', jur: m[1] });
  if (/REFERENDUM|QUESTION/.test(u)) { const q = /QUESTION (\d+)/.exec(u); return r({ o: 'b', office: t, d: q ? 'QUESTION ' + q[1] : t }); }
  throw new Error('unrecognised contest title: ' + title);
}
// the election name is the first line under the report header
const HEADER = /^(WEC|G\.A\.B\.) Canvass Reporting System|^Ward by Ward Report|^County by County Report/;
// elections whose name, as printed in the workbook, carries no year: date from WEC's own "Canvass Results" workbook
// (legacy/Assembly 64 Special Election-Canvass Results.xlsx: "Canvass Results for Rep Assembly District 64 Special
// Election - 4/30/2019")
const ELDATE = { 'Rep Assembly District 64 Special Election': 2019 };
const yearOf = el => ELDATE[el] || Number((/(\d{4})/.exec(el) || [])[1]);

const UNREC = new Set(), OLD = new Set();
const nm = n => n.replace(/^vd_.*/, x => (VD.find(v => v.name === x) || { url: x }).url.replace(SITE, '')).replace(/__/g, '/').replace(/%2520/g, ' ').replace(/%20/g, ' ');
const isContest = t => { try { contestOf(t); return true; } catch (e) { return false; } };
// parse one workbook into contest blocks
function parse(file) {
  const wb = xlsx(file.f), blocks = [];
  let el = null;
  let kind = '';
  for (const [sheet, rows] of Object.entries(wb)) {
    if (sheet === 'Document map') continue;
    let cur = null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const only = r.map(cellText).filter(Boolean); const a0 = (only.length === 1 ? only[0] : cellText(r[0])).replace(/\s+/g, ' ');
      if (i < 15 && /(Ward by Ward|County by County) Report/.test(a0)) kind = kind || a0.replace(/^(WEC|G\.A\.B\.) Canvass Reporting System /, '');
      // (county-level workbooks print it on their first sheet only: it carries over to the following sheets)
      if (i < 10 && a0 && !HEADER.test(a0) && only.length === 1 && (/\b(19|20)\d\d\b/.test(a0) || ELDATE[a0]) && !/^Canvass Results/.test(a0) && !isContest(a0)) el = a0;
      const tc = r.findIndex(c => cellText(c) === 'Total Votes Cast');
      if (tc >= 0) {
        let j = i - 1; while (j >= 0 && isEmpty(rows[j])) j--;
        const title = rows[j].map(cellText).filter(Boolean).join(' ').replace(/\s+/g, ' ');
        if (!el) throw new Error(`${file.name} ${sheet}: no election name row`);
        if (!yearOf(el)) throw new Error(`${file.name} ${sheet}: no year in election name "${el}"`);
        if (yearOf(el) < 2016) { cur = null; OLD.add(`${el} [${file.name}]`); continue; }   // before this site's 2016 start
        let c;
        try { c = contestOf(title); } catch (e) { UNREC.add(`${title}  [${file.name}]`); cur = null; continue; }
        const names = rows[i + 1], cols = [];
        for (let k = tc + 1; k < Math.max(r.length, names.length); k++) {
          const raw = String(names[k] == null ? '' : names[k]);
          if (!raw.trim()) continue;
          const wi = /\(write-in\)/i.test(raw) || /^SCATTERING$/i.test(raw.trim());
          const lines = raw.split(/\r?\n/).map(s => s.replace(/\(write-in\)/i, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
          // joint ticket column: line 1 = top of the ticket, line 2 = running mate ("No Candidate" where none)
          let main, second = null;
          if (c.ticket && lines.length >= 2) { main = lines[0]; second = lines[1]; } else main = lines.join(' ');
          cols.push({ i: k, name: NOCAND.test(main) ? null : main, second: second && !NOCAND.test(second) ? second : null, party: cellText(r[k]), wi });
        }
        cur = { el, title, c, tc, cols, wards: [], office: null, sheet };
        blocks.push(cur); i++; continue;
      }
      if (!cur) continue;
      const first = cellText(r[0]), second = cellText(r[1]);
      if (first === 'Office Totals:') { cur.office = { tvc: num(r[cur.tc]), vals: cur.cols.map(col => num(r[col.i])) }; cur = null; continue; }
      if (second === 'County Totals:' || first === 'County Totals:' || (!first && !second)) continue;
      if (cellText(r[cur.tc]) === '' || !Number.isFinite(num(r[cur.tc]))) continue;
      const vals = cur.cols.map(col => { const v = num(r[col.i]); if (!Number.isFinite(v)) throw new Error(`bad cell ${file.name} ${sheet} row ${i} col ${col.i}`); return v; });
      cur.wards.push(vals);
    }
  }
  return { blocks, kind };
}

const b = builder(st), checks = [], sources = {}, notes = [], hashes = new Set(), taken = new Map(), skipped = [], alt = [];
for (const file of FILES) {
  const h = crypto.createHash('sha1').update(fs.readFileSync(file.f)).digest('hex');
  if (hashes.has(h)) continue; hashes.add(h);
  let parsed;
  try { parsed = parse(file); } catch (e) { if (/unrecognised/.test(e.message)) throw e; skipped.push(`${file.name}: ${e.message}`); continue; }
  const { blocks, kind } = parsed;
  if (!blocks.length) continue;
  // the same canvass regrouped by congressional district: its contests duplicate the plain Ward by Ward Report
  const byCD = /by Congressional District/i.test(kind);
  const used = new Set();
  // a contest may run over several sheets only as one block per sheet; merge blocks of the same contest within a file
  const groups = new Map();
  for (const bl of blocks) { const k = bl.el + '|' + bl.title; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(bl); }
  for (const [k, bls] of groups) {
    const prev = taken.get(k);
    const show = (bl2) => bl2.office ? bl2.cols.map((c, i) => `${c.name || c.second || 'SCATTERING'} ${bl2.office.vals[i]}`).join(', ') + ` (Total Votes Cast ${bl2.office.tvc})` : 'no Office Totals';
    const sig = (bl2) => bl2.office ? JSON.stringify([bl2.office.tvc, ...bl2.cols.map((c, i) => [c.name || c.second || '', bl2.office.vals[i]]).sort()]) : null;
    if (prev) {
      // printed again in another workbook (a regrouping, a county-level report, a pre-recount edition)
      if (bls.length === 1 && bls[0].office && sig(bls[0]) !== prev.sig)
        notes.push({ y: yearOf(bls[0].el), text: `${bls[0].el}, ${bls[0].title}: "${nm(prev.file)}" prints Office Totals ${prev.show}; "${nm(file.name)}" prints ${show(bls[0])}. The contest is published from "${nm(prev.file)}".` });
      continue;
    }
    if (bls.length > 1) throw new Error(`${file.name}: contest ${k} printed in ${bls.length} blocks`);
    const bl = bls[0];
    if (!bl.office) throw new Error(`no Office Totals row for ${file.name} ${k}`);
    if (byCD) alt.push(`${file.name}: ${k}`);
    taken.set(k, { file: file.name, sig: sig(bl), show: show(bl) });
    const { c, el } = bl, Y = yearOf(el);
    // primaries: party after the title; else the party printed over every candidate column of a partisan primary
    let primary = c.primary;
    if (!primary && /primary/i.test(el)) {
      const ps = [...new Set(bl.cols.filter(x => !x.wi).map(x => x.party))];
      primary = /partisan/i.test(el) && ps.length === 1 && PARTY[ps[0]] ? PARTY[ps[0]] : (ps.every(p => p === 'NP' || !p) ? 'nonpartisan' : null);
      if (!primary) throw new Error(`primary party unknown: ${el} ${bl.title} ${ps}`);
    }
    if (!primary && /Presidential Preference/i.test(el) && c.o === 'f' && c.office === 'PRESIDENT OF THE UNITED STATES') throw new Error('PPV without party ' + bl.title);
    const sp = c.sp || /special/i.test(el);
    const src = { url: file.url, label: `Wisconsin Elections Commission, ${el} ${kind || 'Ward by Ward Report'} (${path.basename(file.name).replace(/^.*__/, '')})` };
    const sum = bl.cols.map(() => 0);
    for (const vals of bl.wards) {
      bl.cols.forEach((col, ci) => {
        const v = vals[ci]; sum[ci] += v;
        const base = { y: Y, el, o: c.o, d: c.d, jur: c.jur, sp, primary, party: col.party, votes: v, writein: col.wi, src };
        if (col.name) b.add({ ...base, office: c.office, name: col.name });
        // the running mate's contest carries the ticket's votes (Lt. Governor only; no separate Vice President contest)
        if (c.ticket && !c.noSecond && col.second) b.add({ ...base, office: c.ticket, name: col.second });
      });
    }
    taken.get(k).sums = Object.fromEntries(bl.cols.map((col, ci) => [col.name || col.second || 'SCATTERING', sum[ci]]));
    const lab = `${Y} ${el}: ${bl.title}`;
    let all = 0;
    bl.cols.forEach((col, ci) => { checks.push({ what: `${lab}: ${col.name || col.second || 'SCATTERING'} ${/County/.test(kind) ? 'county' : 'ward'} rows vs Office Totals`, ours: sum[ci], official: bl.office.vals[ci] }); all += sum[ci]; });
    checks.push({ what: `${lab}: candidate + scattering votes vs Office Totals Total Votes Cast`, ours: all, official: bl.office.tvc });
    used.add(el);
  }
  for (const el of used) { const y = yearOf(el); (sources[y] = sources[y] || []); if (!sources[y].some(s => s.url === file.url)) sources[y].push({ label: `Wisconsin Elections Commission, ${el} ${kind || 'Ward by Ward Report'} (${file.name.replace(/^.*__/, '')})`, url: file.url }); }
}
// 2026 Spring Election and 2026 Partisan Primary ship from the County by County workbooks (no Ward by Ward Report is
// published for them); WEC's "Summary Results" PDFs of the same canvass state each candidate's total too: checked here.
for (const [pdfName, el] of [['documents__April 2026 Spring Election_Summary Results.pdf.pdf', '2026 Spring Election'], ['documents__August 2026 Partisan Primary_Summary Results.pdf', '2026 Partisan Primary']]) {
  const f = path.join(WEC, pdfName); if (!fs.existsSync(f)) continue;
  const url = SITE + 'documents/' + encodeURIComponent(pdfName.replace(/^documents__/, ''));
  let office = null, n = 0;
  for (const line of pdf(f).split(/\r?\n/)) {
    let m;
    if ((m = /^Office\s+(.+?)(?:\s{2,}|$)/.exec(line))) { office = m[1].replace(/\s+/g, ' ').trim(); continue; }
    if (office && (m = /^(?:Winner)?\s+([\d,]+)\s+[\d.]+%\s+(.+?)(?:\s{2,}\S.*)?$/.exec(line))) {
      const t = taken.get(el + '|' + office); if (!t) continue;
      const name = m[2].trim(), v = num(m[1]);
      const mine = t.sums && t.sums[name];
      if (mine == null) continue;
      checks.push({ what: `2026 ${el}: ${office}: ${name} county rows vs Summary Results`, ours: mine, official: v }); n++;
    }
  }
  if (n) { (sources[2026] = sources[2026] || []).push({ label: `Wisconsin Elections Commission, ${el} Summary Results`, url }); }
}
if (skipped.length) console.log('skipped:\n  ' + skipped.join('\n  '));
if (alt.length) console.log('taken from a by-Congressional-District workbook:\n  ' + alt.join('\n  '));
if (UNREC.size) { console.error('unrecognised contest titles:\n  ' + [...UNREC].join('\n  ')); process.exit(1); }
const contests = b.contests();
const tally = {};
for (const c of contests) { const k = `${c.y} ${c.el}`; tally[k] = (tally[k] || 0) + 1; }
console.log(Object.entries(tally).sort().map(([k, v]) => `${k}: ${v}`).join('\n'));
write(st, { authority: 'Wisconsin Elections Commission', sources, contests, checks, notes });
