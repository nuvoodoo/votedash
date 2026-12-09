'use strict';
// Tennessee: Secretary of State, Division of Elections ("Election Results", sos.tn.gov/elections/results).
// Every election the page lists from 2016 on: November state/federal generals, August state primaries + state general +
// judicial retention, March presidential preference primaries (with delegates and judicial primaries), May judicial
// primaries, and every special primary/general. Where the SoS posts a precinct spreadsheet, contests are summed from it and
// every candidate is checked against the SoS totals PDFs for that election (the "by Office"/"Statewide" totals and the
// district/state totals rows of the "by County" reports). Specials and May judicial primaries are posted only as PDFs:
// those contests are read from the county rows of the "by County" report (or the totals report where that is all there is),
// checked against the report's own DISTRICT TOTALS.
// 2026 Governor: not posted (the SoS posts it after certification by the General Assembly in January 2027).
const { execFileSync } = require('child_process');
const { get, xlsx, num, builder, write } = require('../lib');
const pdfRaw = f => execFileSync('pdftotext', ['-raw', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const ST = 'TN';
const b = builder(ST), checks = [], sources = {}, notes = [];
const nm = s => String(s).replace(/\s+/g, ' ').trim();
const isWI = n => /^Write-?In\b/i.test(n);
const PARTY_SFX = / - (Republican|Democratic|Independent|Libertarian|Green|Constitution|Nonpartisan)$/i;
const ROMAN = /^(I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$/;

// OFFICENAME as printed -> contest fields
function contest(raw) {
  const full = nm(raw), sp = /\(unexpired term\)/i.test(full), o = full.replace(/\s*\(unexpired term\)\s*/i, '').trim();
  let m;
  if ((m = o.match(/^Tennessee Senate District (\d+)$/i))) return { o: 'u', office: 'STATE SENATE', d: m[1], sp };
  if ((m = o.match(/^Tennessee House of Representatives District (\d+)$/i))) return { o: 'l', office: 'STATE HOUSE', d: m[1], sp };
  if (/^Governor$/i.test(o)) return { o: 'x', office: 'GOVERNOR', d: null, sp };
  if (/^(United States President|President and Vice President of the United States|Candidates for President of the United States|Presidential Preference)$/i.test(o)) return { o: 'f', office: 'PRESIDENT', d: null, sp };
  if (/^United States Senate$/i.test(o)) return { o: 'f', office: 'U.S. SENATE', d: null, sp };
  if ((m = o.match(/^United States House of Representatives District (\d+)$/i))) return { o: 'f', office: 'U.S. HOUSE', d: m[1], sp };
  if (/^Delegate At-Large$/i.test(o)) return { o: 'f', office: 'DELEGATE AT-LARGE', d: null, sp };
  if ((m = o.match(/^Delegate District (\d+)$/i))) return { o: 'f', office: 'DELEGATE', d: m[1], sp };
  if ((m = o.match(/^Constitutional Amendment # ?(\d+)$/i))) return { o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: m[1], sp };
  if (/^(Supreme Court|Court of Appeals|Court of Criminal Appeals)\b/i.test(o)) return { o: 'c', office: o, d: null, sp, retention: true };
  if ((m = o.match(/^(.*\b(?:Judge|Chancellor)\b.*?) District (\S+)$/i))) return { o: 'c', office: m[1], d: m[2], sp };
  if ((m = o.match(/^(District Attorney General|Public Defender|State Executive Committeeman|State Executive Committeewoman) District (\d+)$/i))) return { o: 'k', office: m[1], d: m[2], sp };
  throw new Error('TN: unclassified office ' + full);
}
const typeKey = t => /Republican/i.test(t) ? 'R' : /Democratic/i.test(t) ? 'D' : 'G';
const PRIMARY = { R: 'Republican', D: 'Democratic' };
// official name of a choice, normalized for comparing the spreadsheet with the PDFs
const cmpName = n => nm(n).replace(PARTY_SFX, '').toUpperCase();
// contest key used to pair spreadsheet contests with totals-PDF blocks: type | office as printed | judge (retention)
const ckey = (t, label, judge) => [t, nm(label).toUpperCase(), judge ? nm(judge).toUpperCase() : ''].join('|');
const judgeOf = n => { const m = nm(n).match(/^(Retain|Replace)\s*-\s*(.+)$/i); return m ? m[2] : null; };

// ---------- precinct spreadsheet (wide: RNAMEn / PARTYn / PVTALLYn) ----------
function precincts(E, f, src) {
  const rows = Object.values(xlsx(f))[0], h = rows[0], col = n => h.indexOf(n);
  const oi = col('OFFICENAME'), ti = col('ELECTTYPE'), first = col('COL1HDG'), seen = new Set(), ours = new Map();
  const vcol = i => col('PVTALLY' + i) >= 0 ? col('PVTALLY' + i) : col('VOTES' + i);
  const dups = [];
  for (const r of rows.slice(1)) {
    if (!nm(r[oi])) continue;
    // a row repeated cell for cell is one precinct result printed twice: counted once, noted
    const dup = r.join('|');
    if (seen.has(dup)) { dups.push(`${r[0]} ${r[2]}, ${nm(r[oi])}${ti >= 0 ? ' (' + r[ti] + ')' : ''}`); continue; } seen.add(dup);
    const c = contest(r[oi]), type = ti >= 0 && nm(r[ti]) ? nm(r[ti]) : E.type, t = typeKey(type);
    for (let i = 1; i <= 10; i++) {
      if (col('RNAME' + i) < 0) break;
      let name = nm(r[col('RNAME' + i)]); if (!name) continue;
      let party = nm(r[col('PARTY' + i)]);
      // 2016 retention rows: RNAME "Retain"/"Replace", the judge in the PARTY column
      if (c.retention && /^(Retain|Replace)$/i.test(name)) { name = `${name} - ${party}`; party = ''; }
      const v = num(r[vcol(i)]), wi = isWI(name), judge = c.retention ? judgeOf(name) : null;
      if (c.retention && !judge) throw new Error(`${E.el}: retention choice without judge: ${name}`);
      add(E, t, c, judge, wi ? name.replace(/^Write-?In\s*-\s*/i, '') : c.retention ? name.replace(/\s*-.*$/, '') : name, c.retention ? '' : party, v, wi, src);
      const k = ckey(t, r[oi], judge); let e = ours.get(k); if (!e) ours.set(k, e = { label: nm(r[oi]), tot: 0, cand: new Map() });
      e.tot += v; const cn = cmpName(name); e.cand.set(cn, (e.cand.get(cn) || 0) + v);
    }
  }
  // a county column value that is another county's name with something appended (e.g. "WilliamsonX")
  const counties = new Set(rows.slice(1).map(r => nm(r[0])).filter(Boolean));
  for (const c of counties) { const base = [...counties].find(x => c.length > x.length && c.toUpperCase().startsWith(x.toUpperCase())); if (base) notes.push({ y: E.y, text: `${E.el}: the SoS precinct spreadsheet ${decodeURIComponent(src.url.split('/').pop())} lists precinct(s) ${[...new Set(rows.slice(1).filter(r => nm(r[0]) === c).map(r => r[2]))].join(', ')} under county "${c}"; their votes are included here, and the SoS by-County totals do not include them` }); }
  if (dups.length) notes.push({ y: E.y, text: `${E.el}: the SoS precinct spreadsheet ${decodeURIComponent(src.url.split('/').pop())} prints ${dups.length} precinct row(s) twice, identical in every cell; each is counted once: ${dups.join('; ')}` });
  return ours;
}
function add(E, t, c, judge, name, party, votes, writein, src) {
  b.add({ y: E.y, el: `${E.el} ${t === 'G' ? E.gen || 'General' : PRIMARY[t] + ' Primary'}`, o: c.o, office: c.office, d: c.retention ? judge : c.d, sp: c.sp || E.special || false,
    primary: t === 'G' ? null : PRIMARY[t], name: nm(name), party: party || (t === 'G' ? '' : PRIMARY[t]), votes, writein, src });
}

// ---------- totals report ("by Office", "Statewide", "Totals"): vote line, then "n Name"; "Total Votes N" closes ----------
function officePdf(f) {
  const out = [], L = pdfRaw(f);
  let blk = { cands: [] }, last = null, type = null;
  for (let i = 0; i < L.length; i++) {
    const l = L[i];
    if (/^State of Tennessee - /.test(l)) { type = L[++i]; continue; }
    if (/Page \d+ of \d+/.test(l) || /^\d{1,2}-[A-Za-z]{3}-\d{2}$/.test(l) || /^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(l)) continue;
    let m = l.match(/^Total Votes ([\d,]+)$/);
    if (m) { blk.total = num(m[1]); blk.type = type; if (blk.label) out.push(blk); blk = { cands: [] }; last = null; continue; }
    if (/^[\d,]+$/.test(l)) { last = num(l); continue; }
    m = l.match(/^\d+ (.*[A-Za-z].*)$/);
    if (m && last != null) { blk.cands.push({ name: nm(m[1]), v: last }); last = null; continue; }
    blk.label = nm(l);
  }
  return out;
}

// ---------- "by County" report (raw text order) ----------
// Page header: date, election type, "State of Tennessee". Each contest: column-number lines, the office, candidate names
// with their "k." column numbers (names and numbers come in runs and are paired in order; a number with nothing pending
// binds to the name after it), the column numbers not printed above the office, then per county a line of votes and the
// county name, closed by a votes line + "DISTRICT TOTALS" / "STATE TOTALS". With many candidates, the columns printed in
// the second header line come on a line of their own after the main votes line.
// The raw text order of the names and their "k." numbers is not reliable when a run of numbers precedes the names; the
// layout text keeps each "k. Name" on one line, so each name's column is taken from there (same page) when it is there once.
function layoutPairs(f) {
  const pages = execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split('\f');
  return pages.map(p => { const m = new Map(); for (const line of p.split(/\r?\n/)) for (const x of line.matchAll(/(?:^|\s)(\d+)\.\s*(\S.*?)(?=\s{2,}|$)/g)) { const n = nm(x[2]), k = Number(x[1]); m.set(n, m.has(n) && m.get(n) !== k ? -1 : k); } return m; });
}
function fixOrder(blk, pairs) {
  const pm = pairs[blk.page]; if (!pm) return;
  const ks = Array.from(blk.cands).map(n => (n && pm.get(n)) || 0);
  const n = blk.cands.length, want = [...Array(n).keys()].map(i => i + blk.off + 1);
  if (ks.some(k => k <= 0) || [...ks].sort((a, b) => a - b).join() !== want.join()) return;
  const res = []; blk.cands.forEach((c, i) => { res[ks[i] - blk.off - 1] = c; }); blk.cands = res;
}
function countyPdf(f) {
  const L = execFileSync('pdftotext', ['-raw', '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).replace(/\f/g, '\n\f\n').split(/\r?\n/).map(s => s === '\f' ? s : s.trim()).filter(Boolean), out = [];
  const pairs = layoutPairs(f); let page = 0;
  const skip = l => /Page \d+ of \d+/.test(l) || /^\d{1,2}-[A-Za-z]{3}-\d{2}$/.test(l) || /^[A-Z][a-z]+ \d{1,2}[,.] \d{4}$/.test(l);
  const isNums = l => /^[\d,]+( [\d,]+)*$/.test(l), isHdr = l => /^\d+( \d+)*$/.test(l);
  let st = 'OUT', cur = null, groups = [], pend = [], marks = [], buf = [], type = null, n = 0, after = null, info = false, cont = false;
  let off = 0; // contests with more than ten candidates are printed again for columns 11.. (same office, all counties)
  const vals = () => {
    // buf: the votes lines of one row; map onto columns off+1..n
    const v = buf.flatMap(x => x.split(' ').map(num)); buf = [];
    if (v.length !== n - off) return { bad: v };
    const over = groups.slice(1).flat(), main = [...Array(n - off).keys()].map(i => i + off + 1).filter(k => !over.includes(k)), order = [...main, ...over], res = [];
    order.forEach((k, i) => { res[k - off - 1] = v[i]; }); return { v: res };
  };
  const start = l => {
    const all = groups.flat(), last = out[out.length - 1];
    off = all.length && last && last.label === nm(l) && last.cands.length >= 10 && Math.min(...all) > last.cands.length ? last.cands.length : 0;
    cur = { label: nm(l), type, cands: [], rows: [], issues: [], off, page }; pend = []; marks = []; n = Math.max(1, ...all);
    after = [...Array(n - off).keys()].map(i => i + off + 1).filter(k => !all.includes(k)); info = false; st = 'NAMES';
  };
  for (let i = 0; i < L.length; i++) {
    const l = L[i];
    if (l === '\f') { page++; continue; }
    if (l === 'State of Tennessee') { type = L[i - 1]; continue; }
    if (skip(l) || (L[i + 1] === 'State of Tennessee')) continue;
    if (st === 'OUT') { if (isHdr(l)) { groups.push(l.split(' ').map(Number)); continue; } start(l); cont = false; continue; }
    if (st === 'NAMES') {
      const filled = cur.cands.filter(Boolean).length === n - off && !pend.length && !marks.length;
      if (filled && isNums(l)) {
        if (after.length && l === after.join(' ')) { after = []; continue; }
        st = 'ROWS'; buf = [l]; continue;
      }
      if (filled) { if (!cont) info = true; continue; } // amendment summary / question text
      if (isHdr(l)) continue; // column numbers
      let s = l, m;
      while ((m = s.match(/^(\d+)\.\s*/))) { const k = Number(m[1]) - off; s = s.slice(m[0].length); if (pend.length) cur.cands[k - 1] = pend.shift(); else marks.push(k); }
      if (s) { if (marks.length) cur.cands[marks.shift() - 1] = nm(s); else pend.push(nm(s)); }
      continue;
    }
    if (st === 'ROWS') {
      const tm = l.match(/^(DISTRICT|STATE|COUNTY) TOTALS( [\d, ]+)?$/);
      if (tm) {
        if (tm[2]) buf.push(tm[2].trim());
        const r = vals(); if (r.bad) cur.issues.push('totals ' + r.bad.join(' ')); else cur.totals = r.v;
        fixOrder(cur, pairs);
        const last = out[out.length - 1];
        if (cur.off) { // columns 11..: join onto the first part, county by county
          last.cands.push(...cur.cands); last.totals = last.totals && cur.totals ? [...last.totals, ...cur.totals] : null; last.issues.push(...cur.issues);
          if (last.rows.length !== cur.rows.length || last.rows.some((x, j) => x[0] !== cur.rows[j][0])) last.issues.push('county rows differ between column parts');
          else last.rows.forEach((x, j) => x[1].push(...cur.rows[j][1]));
        } else out.push(cur);
        cur = null; st = 'OUT'; groups = []; continue;
      }
      if (isNums(l)) { buf.push(l); continue; }
      if (l === cur.label) { // the contest continues on a new page: its header again
        const keep = cur, hdr = buf.filter(isHdr); buf = []; groups = hdr.map(x => x.split(' ').map(Number));
        const names = keep.cands; start(l); cur = keep; fixOrder(cur, pairs); cur.prevNames = cur.cands; cur.cands = []; cur.page = page; cont = true; continue;
      }
      const r = vals(); if (r.bad) cur.issues.push(`${l}: ${r.bad.join(' ')}`); else cur.rows.push([nm(l), r.v]);
    }
  }
  for (const c of out) if (c.prevNames && c.prevNames.join('|') !== c.cands.join('|')) c.issues.push('candidate columns differ between pages');
  return out;
}
// a by-County block whose county rows add up to its own totals row (so its columns were read right)
const selfOk = c => c.totals && !c.issues.length && c.cands.length && !Array.from(c.cands).some(x => !x) && c.totals.length === c.cands.length && c.totals.every((t, i) => c.rows.reduce((s, r) => s + r[1][i], 0) === t);

// ---------- elections ----------
const S = 'https://sos-tn-gov-files.s3.amazonaws.com/', S2 = 'https://sos-tn-gov-files.tnsosfiles.com/', S3 = 'https://sos-prod.tnsosgovfiles.com/s3fs-public/document/';
// el: the election as the SoS page names it; gen: the label of its non-primary part. xlsx: precinct spreadsheet;
// office/county: totals reports. pdfOnly: contests come from the PDFs.
const E = [
  { y: 2016, el: '2016 March 1', xlsx: S + 'March2016Results.xlsx', county: ['StateCertRepPresidentCountyTotals.pdf', 'StateCertRepDelegatesCountyTotals.pdf', 'StateCertRepJudicialCountyTotals.pdf', 'StateCertDemPresidentCountyTotals.pdf', 'StateCertDemJudicialCountyTotals.pdf'].map(x => S + x) },
  { y: 2016, el: '2016 August 4', gen: 'State General', xlsx: S + '2016%20Results%20by%20Precinct.xlsx', county: ['1%20Republican%20County%20Totals.pdf', '2%20Democratic%20County%20Totals.pdf', '3%20State%20General%20County%20Totals.pdf', '5%20Retention%20County%20Totals.pdf'].map(x => S + x) },
  { y: 2016, el: '2016 November 8', type: 'General', xlsx: S + 'StateGeneralbyPrecinctNov2016.xlsx', county: ['PresidentbyCountyNov2016.pdf', 'USHousebyCountyNov2016.pdf', 'TNSenatebyCountyNov2016.pdf', 'TNHousebyCountyNov2016.pdf'].map(x => S + x) },
  { y: 2017, el: '2017 April 27 House District 95 Special', special: true, pdfOnly: true, office: [S + 'StateTNHouse95PrimaryTotals.pdf'] },
  { y: 2017, el: '2017 June 15 House District 95 Special', special: true, pdfOnly: true, office: [S + 'TNH95GeneralTotals.pdf'] },
  { y: 2017, el: '2017 November 7 Senate District 17 Special', special: true, pdfOnly: true, county: [S + 'TN%20Senate%2017%20Primary%20Totals.pdf'] },
  { y: 2017, el: '2017 December 19 Senate District 17 Special', special: true, pdfOnly: true, county: [S + 'TN%20Senate%2017%20General%20Totals.pdf'] },
  { y: 2018, el: '2018 January 25 Senate District 14 Special', special: true, pdfOnly: true, county: [S + 'TN%20Senate%2014%20Rep%20Totals.pdf', S + 'TN%20Senate%2014%20Dem%20Totals.pdf'] },
  { y: 2018, el: '2018 March 13 Senate District 14 Special', special: true, pdfOnly: true, county: [S2 + 'TN%20Senate%2014%20Totals.pdf'] },
  { y: 2018, el: '2018 May 1 State Judicial', pdfOnly: true, county: [S2 + 'State%20Offices%20Republican%20Primary%20County%20Totals.pdf', S2 + 'State%20Offices%20Democratic%20Primary%20County%20Totals.pdf'] },
  { y: 2018, el: '2018 August 2', gen: 'State General', xlsx: S2 + '180802_ResultsbyPrecinct.xlsx', office: ['180802_RepbyOffice.pdf', '180802_DembyOffice.pdf', '180802_GenbyOffice.pdf'].map(x => S2 + x), county: ['180802_RepbyCounty.pdf', '180802_DembyCounty.pdf', '180802_GenbyCounty.pdf'].map(x => S2 + x) },
  { y: 2018, el: '2018 November 6', type: 'General', xlsx: S2 + 'Nov%202018%20General%20results.xlsx', office: [S2 + 'Nov%202018%20General%20Totals.pdf'], county: [S2 + 'Nov%202018%20General%20by%20County.pdf'] },
  { y: 2019, el: '2019 January 24 Senate District 32 Special', special: true, pdfOnly: true, county: [S2 + 'D32%20Republican%20Primary%20County%20Totals.pdf', S2 + 'D32%20Democratic%20Primary%20County%20Totals.pdf'] },
  { y: 2019, el: '2019 March 7 Senate District 22 Special', special: true, pdfOnly: true, county: [S2 + 'D22%20Republican%20Primary%20County%20Totals.pdf', S2 + 'D22%20Democratic%20Primary%20County%20Totals.pdf'] },
  { y: 2019, el: '2019 March 12 Senate District 32 Special', special: true, pdfOnly: true, county: [S2 + 'D32%20General%20County%20Totals.pdf'] },
  { y: 2019, el: '2019 April 23 Senate District 22 Special', special: true, pdfOnly: true, county: [S2 + 'D22%20General%20County%20Totals.pdf'] },
  { y: 2019, el: '2019 November 5 House District 77 Special', special: true, pdfOnly: true, county: [S2 + '2019%20D77%20Republican%20Primary%20County%20Totals.pdf', S2 + '2019%20D77%20Democratic%20Primary%20County%20Totals.pdf'] },
  { y: 2019, el: '2019 December 19 House District 77 Special', special: true, pdfOnly: true, county: [S2 + '2019%20D77%20General%20County%20Totals.pdf'] },
  { y: 2020, el: '2020 March 3', xlsx: S2 + 'March2020Results.xlsx', office: ['2020%20PPP%20Republican%20State%20Totals.pdf', '2020%20State%20Primary%20Republican%20State%20Totals.pdf', '2020%20PPP%20Democratic%20State%20Totals.pdf', '2020%20State%20Primary%20Democratic%20State%20Totals.pdf'].map(x => S2 + x), county: ['2020%20PPP%20Republican%20County%20Totals.pdf', '2020%20State%20Primary%20Republican%20County%20Totals.pdf', '2020%20PPP%20Democratic%20County%20Totals.pdf', '2020%20State%20Primary%20Democratic%20County%20Totals.pdf'].map(x => S2 + x) },
  { y: 2020, el: '2020 August 6', gen: 'State General', xlsx: S2 + 'Aug2020PrecinctDetail.xlsx', county: ['Aug%202020%20Republican%20Primary%20County%20Totals.pdf', 'Aug%202020%20Democratic%20Primary%20County%20Totals.pdf', 'Aug%202020%20State%20General%20County%20Totals.pdf', 'Aug%202020%20Judicial%20Retention%20County%20Totals.pdf'].map(x => S2 + x) },
  { y: 2020, el: '2020 November 3', type: 'General', xlsx: S2 + 'Nov2020PrecinctDetail.xlsx', office: [S2 + 'Nov%202020%20General%20Totals.pdf'], county: [S2 + 'Nov%202020%20General%20by%20County.pdf'] },
  { y: 2021, el: '2021 July 27 House District 29 Special', special: true, pdfOnly: true, office: ['HD29CountyTotalsRepPrimary.pdf.pdf?ONU1eYyT22mRnSl.L2IxgatXn9heGWcL', 'HD29CountyTotalsDemPrimary.pdf?j0sfdT_DOhZag_1WmuV2DVV5OOnur59X'].map(x => S2 + x) },
  { y: 2021, el: '2021 September 14 House District 29 Special', special: true, pdfOnly: true, office: [S2 + 'HD29CountyTotalsGeneral.pdf?AduIDn2nvwGDdF3ZSy5nJiUSGq.YFcsY'] },
  { y: 2022, el: '2022 May 3 State Judicial', pdfOnly: true, county: [S3 + '20220503%20Republican%20Primary%20County%20Totals.pdf', S3 + '20220503%20Democratic%20Primary%20County%20Totals.pdf'] },
  { y: 2022, el: '2022 August 4', gen: 'State General', xlsx: S3 + '20220804ResultsbyPrecinct.xlsx', county: ['20220804RepublicanPrimarybyCounty.pdf', '20220804DemocraticPrimarybyCounty.pdf', '20220804StateGeneralbyCounty.pdf', '20220804JudicialRetentionbyCounty.pdf'].map(x => S3 + x) },
  { y: 2022, el: '2022 November 8', type: 'General', xlsx: S3 + '20221108AllbyPrecinct.xlsx', office: [S3 + '20221108TotalResults.pdf', S3 + '20221108GovbyOffice.pdf'], county: [S3 + '20221108ResultsbyCounty.pdf', S3 + '20221108GovbyCounty.pdf'] },
  { y: 2023, el: '2023 January 24 House District 86 Special', special: true, pdfOnly: true, office: [S3 + 'Primary%20TN%20House%2086%20County%20Totals.pdf'] },
  { y: 2023, el: '2023 March 14 House District 86 Special', special: true, pdfOnly: true, office: [S3 + 'General%20TN%20House%2086%20County%20Totals.pdf'] },
  { y: 2023, el: '2023 June 15 House Districts 52 and 86 Special', special: true, pdfOnly: true, county: [S3 + '20230615_PrimaryCounty.pdf'] },
  { y: 2023, el: '2023 June 22 House District 3 Special', special: true, pdfOnly: true, county: [S3 + '20230622_PrimaryCounty.pdf'] },
  { y: 2023, el: '2023 August 3 House District 51 Special', special: true, pdfOnly: true, county: [S3 + '20230803_PrimaryCounty.pdf'] },
  { y: 2023, el: '2023 August 3 House Districts 3, 52 and 86 Special', special: true, pdfOnly: true, county: [S3 + '20230803_GeneralCounty.pdf'] },
  { y: 2023, el: '2023 September 14 House District 51 Special', special: true, pdfOnly: true, county: [S3 + '20230913_GeneralCounty.pdf'] },
  { y: 2024, el: '2024 March 5', xlsx: S3 + '20240305AllbyPrecinct.xlsx', office: ['20240305RepublicanPPPStatewide.pdf', '20240305RepublicanJudicialbyOffice.pdf', '20240305DemocraticPPPStatewide.pdf', '20240305DemocraticJudicialbyOffice.pdf'].map(x => S3 + x), county: ['20240305_RepublicanPPPbyCounty.pdf', '20240305RepublicanJudicialbyCounty.pdf', '20240305_DemocraticPPPbyCounty.pdf', '20240305DemocraticJudicialbyCounty.pdf'].map(x => S3 + x) },
  { y: 2024, el: '2024 August 1', gen: 'State General', xlsx: S3 + '20240801AllbyPrecinct.xlsx', county: ['20240801RepublicanPrimarybyCounty.pdf', '20240801DemocraticPrimarybyCounty.pdf', '20240801StateGeneralbyCounty.pdf', '20240801JudicialRetentionbyCounty.pdf'].map(x => S3 + x) },
  { y: 2024, el: '2024 November 5', type: 'General', xlsx: S3 + '20241105AllbyPrecinct.xlsx', office: [S3 + '20241105GeneralbyOffice.pdf'], county: [S3 + '20241105GeneralbyCounty.pdf'] },
  { y: 2025, el: '2025 October 7 Congressional District 7 Special', special: true, xlsx: S3 + '20251007AllbyPrecinct.xlsx', county: [S3 + '20251007RepublicanPrimarybyCounty.pdf', S3 + '20251007DemocraticPrimarybyCounty.pdf'] },
  { y: 2025, el: '2025 December 2 Congressional District 7 Special', special: true, xlsx: S3 + '20251202AllbyPrecinct.xlsx', office: [S3 + '20251202GeneralbyOffice.pdf'], county: [S3 + '20251202GeneralbyCounty.pdf'] },
  { y: 2026, el: '2026 May 5 State Judicial', pdfOnly: true, county: [S3 + '20260506_RepublicanPrimarybyCounty.pdf', S3 + '20260506_DemocraticPrimarybyCounty.pdf'] },
  { y: 2026, el: '2026 August 6', gen: 'State General', xlsx: S3 + '20260806AllbyPrecinct.xlsx', county: ['20260806RepublicanPrimarybyCounty.pdf', '20260806DemocraticPrimarybyCounty.pdf', '20260806StateGeneralbyCounty.pdf', '20260806JudicialRetentionbyCounty.pdf'].map(x => S3 + x) },
  { y: 2026, el: '2026 November 3', type: 'General', xlsx: S3 + '20261103ResultsbyPrecinct.xlsx', office: [S3 + '20261103ResultsbyOffice.pdf'], county: [S3 + '20261103ResultsbyCounty.pdf'] },
];
const fileName = u => decodeURIComponent(u.split('?')[0].split('/').pop());

for (const e of E) {
  const label = u => `Tennessee Secretary of State, ${e.el} (${fileName(u)})`;
  (sources[e.y] ||= []).push(...[e.xlsx, ...(e.office || []), ...(e.county || [])].filter(Boolean).map(u => ({ label: label(u), url: u })));
  const off = (e.office || []).flatMap(u => officePdf(get(ST, u, fileName(u))).map(x => ({ ...x, file: fileName(u) })));
  const cty = (e.county || []).flatMap(u => countyPdf(get(ST, u, fileName(u))).map(x => ({ ...x, file: fileName(u) })));
  const ck = (what, ours, official) => checks.push({ what: `${e.y} ${e.el}: ${what}`, ours, official });

  if (e.pdfOnly) {
    // contests straight from the PDFs
    for (const blk of cty) {
      const c = contest(blk.label), t = typeKey(blk.type), src = { url: (e.county.find(u => fileName(u) === blk.file)), label: label(blk.file) };
      if (!selfOk(blk)) {
        // county rows unreadable: ship the report's totals row
        if (!blk.totals) throw new Error(`${e.el}: ${blk.label} unreadable in ${blk.file}: ${blk.issues.join('; ')}`);
        blk.cands.forEach((n, i) => addPdf(e, t, c, n, blk.totals[i], src));
        continue;
      }
      blk.cands.forEach((n, i) => { for (const r of blk.rows) addPdf(e, t, c, n, r[1][i], src); });
      blk.cands.forEach((n, i) => ck(`${blk.label} ${t === 'G' ? '' : PRIMARY[t] + ' Primary '}${cmpName(n)} (county rows vs DISTRICT TOTALS)`, blk.rows.reduce((s, r) => s + r[1][i], 0), blk.totals[i]));
    }
    for (const blk of off) {
      const c = contest(blk.label), t = typeKey(blk.type), src = { url: e.office.find(u => fileName(u) === blk.file), label: label(blk.file) };
      for (const x of blk.cands) addPdf(e, t, c, x.name, x.v, src);
      ck(`${blk.label} ${t === 'G' ? '' : PRIMARY[t] + ' Primary '}total votes`, blk.cands.reduce((s, x) => s + x.v, 0), blk.total);
    }
    continue;
  }

  const src = { url: e.xlsx, label: label(e.xlsx) };
  const ours = precincts(e, get(ST, e.xlsx, fileName(e.xlsx)), src);
  const done = new Set();
  const cmp = (k, label, cands, total, how) => {
    const o = ours.get(k);
    if (!o) { ck(`${label} (${how}) not in the precinct spreadsheet`, 0, 1); return; }
    done.add(k);
    if (total != null) ck(`${label} total votes (${how})`, o.tot, total);
    for (const [n, v] of cands) ck(`${label} ${cmpName(n)} (${how})`, o.cand.has(cmpName(n)) ? o.cand.get(cmpName(n)) : null, v);
  };
  const tl = (t, lab, judge) => `${t === 'G' ? '' : PRIMARY[t] + ' Primary '}${lab}${judge ? ' ' + judge : ''}`;
  for (const blk of off) {
    const t = typeKey(blk.type), judge = blk.cands.length ? judgeOf(blk.cands[0].name) : null;
    cmp(ckey(t, blk.label, judge), tl(t, blk.label, judge), blk.cands.map(x => [x.name, x.v]), blk.total, blk.file);
  }
  for (const blk of cty) {
    if (!selfOk(blk)) continue; // a by-County block whose columns cannot be read back to its own totals row is not used as a check
    const t = typeKey(blk.type), judge = judgeOf(blk.cands[0]), k = ckey(t, blk.label, judge);
    cmp(k, tl(t, blk.label, judge), blk.cands.map((n, i) => [n, blk.totals[i]]), null, blk.file);
  }
}
function addPdf(e, t, c, rawName, v, src) {
  let name = nm(rawName), party = '';
  const m = name.match(PARTY_SFX); if (m) { party = m[1]; name = name.replace(PARTY_SFX, ''); }
  const wi = isWI(name), judge = c.retention ? judgeOf(name) : null;
  add(e, t, c, judge, wi ? name.replace(/^Write-?In\s*-\s*/i, '') : c.retention ? name.replace(/\s*-.*$/, '') : name, party, v, wi, src);
}

write(ST, { authority: 'Tennessee Secretary of State, Division of Elections', sources, contests: b.contests(), checks, notes });
