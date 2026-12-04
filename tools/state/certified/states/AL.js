'use strict';
// Alabama Secretary of State: general-election precinct results (one .xls per county, zipped) from the SoS election-data
// page, summed by contest. Checks: every candidate and write-in total, and each contest's total, against the county-by-
// county certified canvass the State Canvassing Board signs (its "Total" row), read from the canvass PDF.
// Alabama elects its legislature in 2018, 2022 and 2026; 2016, 2020 and 2024 carry only Public Service Commission
// statewide. The 2024 canvass PDF is a scan with a text layer; the 2026 canvass PDF is a scan with no text at all.
const { get, xlsx, unzip, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const st = 'AL';
const SOS = 'https://www.sos.alabama.gov/sites/default/files/';
const DATA_PAGE = 'https://www.sos.alabama.gov/alabama-votes/voter/election-data';
const Y = {
  2016: { zip: ['election-data/2017-06/2016-General-PrecinctLevel.zip', '2016-General-PrecinctLevel.zip'], pdf: ['voter-pdfs/2016/2016-Official-General-Election-Results-Certified-2016-11-29.pdf', '2016-Official-General-Election-Results-Certified-2016-11-29.pdf'], label: 'Certified General Election Results (certified 11/29/2016)' },
  2018: { zip: ['election-data/2018-11/2018-Official-General-Precinct-Results.zip', '2018-Official-General-Precinct-Results.zip'], pdf: ['voter-pdfs/2018/2018-Official-General-Election-Results-Certified-2018-11-27.pdf', '2018-Official-General-Election-Results-Certified-2018-11-27.pdf'], label: 'Certified General Election Results (certified 11/27/2018)' },
  2020: { zip: ['election-data/2020-12/2020%20General%20Precinct%20Results.zip', '2020 General Precinct Results.zip'], pdf: ['election-2020/Final%20Canvass%20of%20Results-Merged.pdf', '2020 Final Canvass of Results-Merged.pdf'], label: 'Final Canvass of Results (State Canvassing Board, 11/23/2020)' },
  2022: { zip: ['election-data/2022-11/2022%20General%20Precinct%20Level%20Results.zip', '2022 General Precinct Level Results.zip'], pdf: ['election-data/2022-11/Final%20Canvass%20of%20Results%20%28canvassed%20by%20state%20canvassing%20board%2011-28-2022%29.pdf', '2022 Final Canvass of Results.pdf'], label: 'Final Canvass of Results (State Canvassing Board, 11/28/2022)' },
  2024: { zip: ['election-data/2024-12/2024-General%20Precinct%20Level%20Results.zip', '2024-General Precinct Level Results.zip'], pdf: ['election-2024/State%20Certification%20of%202024%20General%20Election.pdf', '2024 State Certification of General Election.pdf'], label: 'State Certification of 2024 General Election (State Canvassing Board, 11/26/2024)' },
};
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|ATTORNEY GENERAL|SECRETARY OF STATE|STATE TREASURER|STATE AUDITOR|COMMISSIONER OF AGRICULTURE AND INDUSTRIES|PRESIDENT, PUBLIC SERVICE COMMISSION|PUBLIC SERVICE COMMISSION, PLACE \d)$/;
function classify(c) {
  if (EXEC.test(c)) return { o: 'x', office: c, d: null };
  let m = c.match(/^STATE SENATOR, DISTRICT (\d+)$/); if (m) return { o: 'u', office: 'STATE SENATE', d: m[1] };
  m = c.match(/^STATE REPRESENTATIVE, DISTRICT (\d+)$/); if (m) return { o: 'l', office: 'STATE HOUSE', d: m[1] };
  return null;
}
// surname key for matching canvass column headings ("Vance, Jr. (D)", "James \"Jimmy\" Blake (L)") to ballot names
// canvass headings that do not carry the candidate's surname: the 2018 House District 83 Republican, Michael J Holden II
// on the ballot and in the precinct files, is headed "Gray II (R)" beside Jeremy Gray (D)
const ALIAS = { '2018|Gray II': 'holden' };
const sur = s => { const w = clean(s).replace(/"[^"]*"/g, ' ').replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '').split(' '); return w[w.length - 1].toLowerCase().replace(/[^a-z]/g, ''); };

const b = builder(st), checks = [], sources = {}, ours = new Map(); // ours: contest key -> {k, cands: Map(name->votes), w}
for (const [y, cfg] of Object.entries(Y)) {
  const yr = +y;
  const zipUrl = SOS + cfg.zip[0], src = { url: zipUrl, label: `Alabama Secretary of State, ${y} General Election Results - Precinct Level` };
  sources[y] = [{ label: 'Alabama Secretary of State, Election Data', url: DATA_PAGE }, { label: src.label, url: zipUrl }, { label: `Alabama State Canvassing Board, ${cfg.label}`, url: SOS + cfg.pdf[0] }];
  const files = unzip(get(st, zipUrl, cfg.zip[1])).filter(f => /\.xlsx?$/i.test(f));
  if (files.length !== 67) throw new Error(`${y}: expected 67 county files, got ${files.length}`);
  for (const f of files) for (const rows of Object.values(xlsx(f))) for (const r of rows.slice(1)) {
    const k = classify(clean(r[0]).toUpperCase()); if (!k) continue;
    const name = clean(r[2]).replace(/\s*-\s*/g, '-'); // some counties type "Kyle Richard - Garrison" (2022 SD 6)
    if (/^(Over|Under) Votes$/i.test(name)) continue;
    const writein = /^Write-?In$/i.test(name);
    let votes = 0; for (const v of r.slice(3)) if (v !== '' && v != null) { if (!/^\d+$/.test(String(v).trim())) throw new Error(`${y} ${f}: bad cell ${v}`); votes += +v; }
    b.add({ y: yr, o: k.o, office: k.office, d: k.d, name, party: clean(r[1]), votes, writein, src });
    const key = [yr, k.o, k.office, k.d].join('|');
    const c = ours.get(key) || { y: yr, ...k, cands: new Map(), w: 0 }; ours.set(key, c);
    if (writein) c.w += votes; else c.cands.set(name, (c.cands.get(name) || 0) + votes);
  }

  // ---- certified canvass: each page has one heading row of "Name (P)" columns, every contest's columns ending in
  // "Write-In", and the contest totals as the first all-number row (or the row labeled "Total") after it.
  const pages = execFileSync('pdftotext', ['-raw', get(st, SOS + cfg.pdf[0], cfg.pdf[1]), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\f');
  const seen = new Set(), used = new Set(), last = {};
  for (const p of pages) {
    const lines = p.split(/\r?\n/).map(s => s.trim());
    const sec = /^Statewide Offices/.test(lines[0]) ? 'x' : /^Alabama Senate/.test(lines[0]) ? 'u' : /^Alabama House/.test(lines[0]) ? 'l' : null;
    if (!sec) continue;
    const isHead = l => /\([A-Z]{1,2}[)}]|Write-?In/.test(l);
    // the scanned 2024 canvass's text layer puts each contest group's heading on its own line
    lines.forEach((hl, hi) => { if (!isHead(hl)) return;
    const segs = []; let cur = [];
    for (const part of hl.split(/(Write-?In)/i)) {
      if (/^Write-?In$/i.test(part)) { cur.push(null); segs.push(cur); cur = []; continue; }
      for (const m of part.matchAll(/([^(){}]+?)\s*\([A-Z]{1,2}[)}]/g)) cur.push(ALIAS[`${y}|${clean(m[1])}`] || sur(m[1]));
    }
    if (cur.length) segs.push(cur);
    const sig = segs.map(s => s.join(',')).join('/');
    if (seen.has(sig)) return; // continuation page of a contest group already read
    const n = segs.flat().length;
    let tl = null;
    for (const l of lines.slice(hi + 1)) { if (isHead(l)) break; const m = l.replace(/^\W*Total\s+/, '').match(/^(?:(?:\d{1,3}(?:,\d{3})*|-)\s*)+$/); if (m && m[0].trim().split(/\s+/).length === n) { tl = l; break; } }
    if (!tl) return;
    seen.add(sig);
    const tot = tl.replace(/^\W*Total\s+/, '').trim().split(/\s+/).map(v => v === '-' ? 0 : +v.replace(/,/g, ''));
    let i = 0;
    for (const seg of segs) {
      const vals = tot.slice(i, i + seg.length); i += seg.length;
      const names = seg.filter(Boolean).sort().join(',');
      // our contests of this section with the same surnames; several (one-candidate districts) are taken in district order
      const cand = [...ours.values()].filter(c => c.y === yr && c.o === sec && !used.has(c) && [...c.cands.keys()].map(sur).sort().join(',') === names);
      if (!cand.length) continue; // a federal or judicial contest
      cand.sort((a, b2) => (+a.d || 0) - (+b2.d || 0));
      const c = cand.find(x => (+x.d || 0) > (last[sec] || 0)) || cand[0];
      used.add(c); if (c.d) last[sec] = +c.d;
      const label = `${y} ${c.office}${c.d ? ' ' + c.d : ''}`;
      const left = new Map(c.cands); let all = 0;
      seg.forEach((s, j) => {
        if (s === null) { checks.push({ what: `${label}: write-ins`, ours: c.w, official: vals[j] }); all += c.w; return; }
        const nm = [...left.keys()].find(x => sur(x) === s); const v = left.get(nm); left.delete(nm); all += v;
        checks.push({ what: `${label}: ${nm}`, ours: v, official: vals[j] });
      });
      checks.push({ what: `${label}: total votes`, ours: all, official: vals.reduce((a, v) => a + v, 0) });
    }
    });
  }
  for (const c of ours.values()) if (c.y === yr && !used.has(c)) checks.push({ what: `${y} ${c.office}${c.d ? ' ' + c.d : ''}: no certified canvass total found`, ours: 0, official: null });
}
write(st, { authority: 'Alabama Secretary of State (results certified by the State Canvassing Board)', sources, contests: b.contests(), checks });
