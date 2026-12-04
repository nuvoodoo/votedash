'use strict';
// Tennessee: Secretary of State, Division of Elections ("Historical Election Results", sos.tn.gov/elections/results).
// Contests are summed from the SoS precinct spreadsheet; every candidate is checked against the SoS totals PDF for the
// same election (district totals per candidate, and the Total Votes line per contest from 2018 on).
// TN elects only the Governor statewide. 2026 Governor: not posted (certified by the General Assembly in January 2027).
const { execFileSync } = require('child_process');
const { get, xlsx, num, builder, write } = require('../lib');
// PDF text in reading order (pdftotext -raw); the -layout text from lib.pdf interleaves the columns of these reports
const pdf = f => execFileSync('pdftotext', ['-raw', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
const ST = 'TN';
const b = builder(ST), checks = [], sources = {};

function contest(raw) {
  const o = String(raw).replace(/\s+/g, ' ').trim();
  let m = o.match(/^Tennessee Senate District (\d+)(.*)$/i); if (m) return { o: 'u', office: 'STATE SENATE', d: m[1], sp: /unexpired/i.test(m[2]) };
  m = o.match(/^Tennessee House of Representatives District (\d+)(.*)$/i); if (m) return { o: 'l', office: 'STATE HOUSE', d: m[1], sp: /unexpired/i.test(m[2]) };
  if (/^Governor$/i.test(o)) return { o: 'x', office: 'GOVERNOR', d: null, sp: false };
  return null;
}
const key = c => [c.o, c.d, c.sp ? 'sp' : ''].join('|');
const nm = s => String(s).replace(/\s+/g, ' ').trim();
const isWI = n => /^Write-?In\b/i.test(n);

// precinct spreadsheet (wide: RNAMEn / PARTYn / PVTALLYn, n = 1..10; contests with more candidates continue on more rows)
function precincts(y, f, src) {
  const rows = Object.values(xlsx(f))[0], h = rows[0], oi = h.indexOf('OFFICENAME'), seen = new Set(), ours = new Map();
  for (const r of rows.slice(1)) {
    const c = contest(r[oi]); if (!c) continue;
    const dup = [r[h.indexOf('COUNTY')], r[h.indexOf('PRCTSEQ')], r[h.indexOf('PRECINCT')], r[oi], h.includes('CANDGROUP') ? r[h.indexOf('CANDGROUP')] : ''].join('|');
    if (seen.has(dup)) throw new Error(`${y}: duplicate precinct row ${dup}`); seen.add(dup);
    for (let i = 1; i <= 10; i++) {
      const name = nm(r[h.indexOf('RNAME' + i)]); if (!name) continue;
      const v = num(r[h.indexOf('PVTALLY' + i)]), wi = isWI(name);
      b.add({ y, ...c, name: wi ? name.replace(/^Write-?In\s*-\s*/i, '') : name, party: wi ? '' : r[h.indexOf('PARTY' + i)], votes: v, writein: wi, src });
      const k = key(c); let e = ours.get(k); if (!e) ours.set(k, e = { label: nm(r[oi]), tot: 0, cand: new Map() });
      e.tot += v; e.cand.set(name, (e.cand.get(name) || 0) + v);
    }
  }
  return ours;
}

// totals PDF (2018 on), raw text order: vote count line, then "n Name - Party" line; office heading inside the block;
// "Total Votes N" closes each contest
function totalsPdf(f) {
  const out = [], L = pdf(f).split(/\r?\n/).map(s => s.trim());
  let blk = { cands: [] }, last = null;
  for (const l of L) {
    let m = l.match(/^Total Votes ([\d,]+)$/);
    if (m) { blk.total = num(m[1]); if (blk.c) out.push(blk); blk = { cands: [] }; last = null; continue; }
    if (/^[\d,]+$/.test(l)) { last = num(l); continue; }
    m = l.match(/^\d+ (.*[A-Za-z].*)$/);
    if (m && last != null && !contest(l)) { blk.cands.push({ name: nm(m[1]).replace(/ - [A-Za-z ]+$/, w => isWI(m[1]) ? w : ''), v: last }); last = null; continue; }
    const c = contest(l); if (c) { blk.c = c; blk.label = l; }
  }
  return out;
}
// 2016 by-county PDFs, raw text: heading, "Name - Party" + "k." per candidate, then county rows; the numbers line before
// "DISTRICT TOTALS" holds the district total per candidate in column order
function countyPdf2016(f) {
  const out = [], L = pdf(f).split(/\r?\n/).map(s => s.trim());
  let cur = null, pend = null, prev = null;
  for (const l of L) {
    const c = contest(l);
    if (c) { cur = { c, label: l, cands: [] }; pend = []; continue; }
    if (!cur) continue;
    // names and their "k." column numbers can come in runs ("A", "B", "2.", "3."): pair them in order
    let m = l.match(/^(\d+)\.$/); if (m && pend.length) { cur.cands[Number(m[1]) - 1] = pend.shift(); continue; }
    if (/ - [A-Za-z]/.test(l) || isWI(l)) { pend.push(nm(l).replace(/ - (Republican|Democratic|Independent|Libertarian|Green|Constitution)$/i, '')); continue; }
    if (l === 'DISTRICT TOTALS') { const v = prev.split(/\s+/).map(num); out.push({ ...cur, vals: v }); cur = null; continue; }
    prev = l;
  }
  return out;
}

function compare(y, ours, official) {
  const left = new Set(ours.keys());
  for (const o of official) {
    const k = key(o.c), e = ours.get(k); left.delete(k);
    if (o.total != null) checks.push({ what: `${y} ${o.label} total votes`, ours: e ? e.tot : null, official: o.total });
    o.cands.forEach((n, i) => {
      const v = o.vals ? o.vals[i] : n.v, name = o.vals ? n : n.name;
      const ov = e && [...e.cand].find(([cn]) => cn === name || cn.replace(/^Write-?In\s*-\s*/i, '') === name);
      checks.push({ what: `${y} ${o.label} ${name}`, ours: ov ? ov[1] : null, official: v });
    });
    if (o.vals && o.vals.length !== o.cands.length) checks.push({ what: `${y} ${o.label} district totals columns`, ours: o.cands.length, official: o.vals.length });
  }
  for (const k of left) checks.push({ what: `${y} contest ${k} not in the official totals file`, ours: 1, official: 0 });
}

const S = 'https://sos-tn-gov-files.s3.amazonaws.com/', S2 = 'https://sos-tn-gov-files.tnsosfiles.com/', S3 = 'https://sos-prod.tnsosgovfiles.com/s3fs-public/document/';
const YEARS = [
  [2016, S + 'StateGeneralbyPrecinctNov2016.xlsx', [S + 'TNSenatebyCountyNov2016.pdf', S + 'TNHousebyCountyNov2016.pdf']],
  [2018, S2 + 'Nov%202018%20General%20results.xlsx', [S2 + 'Nov%202018%20General%20Totals.pdf']],
  [2020, S2 + 'Nov2020PrecinctDetail.xlsx', [S2 + 'Nov%202020%20General%20Totals.pdf']],
  [2022, S3 + '20221108AllbyPrecinct.xlsx', [S3 + '20221108TotalResults.pdf', S3 + '20221108GovbyOffice.pdf']],
  [2024, S3 + '20241105AllbyPrecinct.xlsx', [S3 + '20241105GeneralbyOffice.pdf']],
  [2026, S3 + '20261103ResultsbyPrecinct.xlsx', [S3 + '20261103ResultsbyOffice.pdf']],
];
for (const [y, xl, pdfs] of YEARS) {
  const src = { url: xl, label: `Tennessee Secretary of State, ${y} State General results by precinct` };
  sources[y] = [{ label: src.label, url: xl }, ...pdfs.map(u => ({ label: `Tennessee Secretary of State, ${y} State General totals (${decodeURIComponent(u.split('/').pop())})`, url: u }))];
  const ours = precincts(y, get(ST, xl), src);
  const official = pdfs.flatMap(u => y === 2016 ? countyPdf2016(get(ST, u)) : totalsPdf(get(ST, u)));
  compare(y, ours, official);
}

write(ST, { authority: 'Tennessee Secretary of State, Division of Elections', sources, contests: b.contests(), checks });
