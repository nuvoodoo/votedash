'use strict';
// Florida: Department of State, Division of Elections. Results extract (tab-delimited, one row per candidate per county)
// for each general election; checked against the Division's own official summary reports (per-candidate statewide /
// district totals): SummaryRpt.asp for 2016-2024, Florida Election Watch race pages for 2026.
const fs = require('fs');
const { get, text, csv, num, builder, write } = require('../lib');
// the 2016-2024 extracts are Windows-1252, the 2026 file UTF-8
const read = f => { const buf = fs.readFileSync(f); try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); } catch { return new TextDecoder('windows-1252').decode(buf); } };
const ST = 'FL';
const BASE = 'https://results.elections.myflorida.com/';
const YEARS = { 2016: '11/8/2016', 2018: '11/6/2018', 2020: '11/3/2020', 2022: '11/8/2022', 2024: '11/5/2024' };
const EXEC = { GOV: 'GOVERNOR', ATG: 'ATTORNEY GENERAL', CFO: 'CHIEF FINANCIAL OFFICER', AGR: 'COMMISSIONER OF AGRICULTURE' };
const LEG = { STS: 'u', STR: 'l' };
const OFFICE = { STS: 'STATE SENATOR', STR: 'STATE REPRESENTATIVE' };
const n = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&QUOT;|&AMP;/g, ' ').replace(/[^A-Z]+/g, ' ').trim();
const clean = s => String(s).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c)).replace(/\s+/g, ' ').trim();

const b = builder(ST), checks = [], sources = {};
const ours = new Map(); // contest key -> [{ last, party, votes, wri }]
const key = (y, code, d) => `${y}|${code}|${d || ''}`;

function load(y, file, src, govNames) {
  const rows = csv(read(file), '\t'); const h = rows[0];
  const ix = Object.fromEntries(h.map((c, i) => [c.trim(), i]));
  for (const r of rows.slice(1)) {
    if (r.length < h.length) continue;
    const code = r[ix.RaceCode].trim();
    const o = LEG[code] || (EXEC[code] ? 'x' : null); if (!o) continue;
    const d = o === 'x' ? null : String(Number(r[ix.Juris1num].trim()));
    const party = r[ix.PartyCode].trim(), wri = party === 'WRI';
    let last = r[ix.CanNameLast].trim(), first = r[ix.CanNameFirst].trim(), mid = r[ix.CanNameMiddle].trim();
    let name;
    if (code === 'GOV' && mid === '/') { // 2022 and 2026 files: CanNameFirst = governor's last name, CanNameLast = running mate's
      last = first; name = govNames ? govNames.find(g => n(g).endsWith(' ' + n(last))) : first;
      if (!name) throw new Error('no governor name for ' + last);
    } else name = [first, mid, last].filter(Boolean).join(' ');
    const votes = num(r[ix.CanVotes]);
    b.add({ y, o, office: o === 'x' ? EXEC[code] : OFFICE[code], d, name, party, votes, writein: wri, src });
    const k = key(y, code, d); if (!ours.has(k)) ours.set(k, new Map());
    const m = ours.get(k), ck = wri ? 'WRI' : party + '|' + n(last);
    m.set(ck, (m.get(ck) || 0) + votes);
  }
}

// official totals: list of { code, d, cands: [{ name, party, votes }] }
function compare(y, official, label) {
  const seen = new Set();
  for (const t of official) {
    const k = key(y, t.code, t.d); seen.add(k);
    const m = ours.get(k) || new Map();
    const what = `${y} ${t.code}${t.d ? ' ' + t.d : ''}`;
    let wri = 0;
    for (const c of t.cands) {
      if (c.party === 'WRI') { wri += c.votes; continue; }
      const nm = n(c.name);
      const hit = [...m.keys()].filter(ck => { const [p, l] = ck.split('|'); return p === c.party && (nm.endsWith(' ' + l) || nm.startsWith(l + ' ') || nm.includes(' ' + l + ' ') || nm === l); });
      checks.push({ what: `${what} ${c.name} (${label})`, ours: hit.length === 1 ? m.get(hit[0]) : null, official: c.votes });
    }
    checks.push({ what: `${what} write-ins (${label})`, ours: m.get('WRI') || 0, official: wri });
    checks.push({ what: `${what} total (${label})`, ours: [...m.values()].reduce((a, v) => a + v, 0), official: t.cands.reduce((a, c) => a + c.votes, 0) });
  }
  for (const k of ours.keys()) if (k.startsWith(y + '|') && !seen.has(k)) checks.push({ what: `${k} contest present in official summary`, ours: 1, official: 0 });
}

function summaryRpt(y, date) {
  const out = [];
  const page = race => read(get(ST, `${BASE}SummaryRpt.asp?ElectionDate=${date}&Race=${race}&DATAMODE=`, `summary_${y}_${race}.html`));
  // the legislature is under Race=LEG through 2022 and under Race=STS / Race=STR in 2024
  const races = /RACE=ST[SR]&/i.test(page('LEG')) ? ['LEG', 'CAB'] : ['STS', 'STR', 'CAB'];
  for (const race of races) {
    const url = `${BASE}SummaryRpt.asp?ElectionDate=${date}&Race=${race}&DATAMODE=`;
    const h = page(race);
    if (!/Official Results/.test(h)) throw new Error('summary not official ' + url);
    for (const tb of h.split(/<TABLE/i).slice(1)) {
      const lk = tb.match(/RACE=([A-Z0-9]+)&PARTY=[^&]*&DIST=(\d*)/i); if (!lk) continue;
      const code = lk[1].toUpperCase(); if (!LEG[code] && !EXEC[code]) continue;
      const names = [...tb.matchAll(/tableheaderright[^>]*>([\s\S]*?)<BR>\(([^)]*)\)/gi)].map(x => ({ name: clean(x[1]), party: x[2].trim() }));
      const tot = tb.match(/ColumnHeaders">Total<\/TD>([\s\S]*?)<\/TR>/i);
      const vals = [...tot[1].matchAll(/tablecellright">([\d,]+)</gi)].map(x => num(x[1]));
      if (vals.length !== names.length) throw new Error('summary columns ' + url + ' ' + code + lk[2]);
      out.push({ code, d: lk[2] ? String(Number(lk[2])) : null, cands: names.map((c, i) => ({ ...c, votes: vals[i] })) });
    }
  }
  return { out, url: `${BASE}SummaryRpt.asp?ElectionDate=${date}` };
}

for (const [y, date] of Object.entries(YEARS)) {
  const url = `${BASE}ResultsExtract.Asp?ElectionDate=${date}&OfficialResults=Y&PartyRaces=N&DataMode=`;
  const src = { url, label: `Florida Division of Elections, ${date} General Election official results extract` };
  load(+y, get(ST, url, `FL${y}.txt`), src);
  const s = summaryRpt(+y, date);
  compare(+y, s.out, 'official summary report');
  sources[y] = [{ label: src.label, url }, { label: `Florida Division of Elections, ${date} General Election official results summary`, url: s.url }];
}

// 2026: Florida Election Watch ("2026 General Election November 3, 2026 Official Election Results")
{
  const y = 2026, EW = 'https://floridaelectionwatch.gov/';
  const info = text(get(ST, 'https://flelectionfiles.floridados.gov/enightfilespublic/20261103_ElecResultsFL_PipeDlm_Info.txt', '20261103_ElecResultsFL_PipeDlm_Info.txt'));
  const raceName = new Map([...info.matchAll(/\[r\|FLDOS\|\d+\|([^|]+)\|[^|]*\|(\d+)\]/g)].map(m => [m[2], m[1]]));
  const pages = { Governor: 'StateOffices/Governor', AG: 'StateOffices/AttorneyGeneral', CFO: 'StateOffices/ChiefFinancialOfficer', AGR: 'StateOffices/CommissionerOfAgriculture', STS: 'DistrictOffices/StateSenator', STR: 'DistrictOffices/StateRepresentative' };
  const official = []; let govNames = [];
  for (const p of Object.values(pages)) {
    const h = read(get(ST, EW + p, 'EW2026_' + p.replace('/', '_') + '.html'));
    for (const blk of h.split('/ContestResultsByCounty/').slice(1)) {
      const id = blk.match(/^(\d+)/)[1], rn = raceName.get(id) || '';
      let code = null, d = null, m;
      if ((m = rn.match(/^State Senator, District (\d+)/))) { code = 'STS'; d = m[1]; }
      else if ((m = rn.match(/^State Representative, District (\d+)/))) { code = 'STR'; d = m[1]; }
      else if (/^Governor/.test(rn)) code = 'GOV'; else if (rn === 'Attorney General') code = 'ATG'; else if (rn === 'Chief Financial Officer') code = 'CFO'; else if (rn === 'Commissioner of Agriculture') code = 'AGR';
      if (!code) continue;
      const body = blk.split('</tbody>')[0];
      const cands = [...body.matchAll(/grid-cell">\s*([^<]+?)\s*<\/td>\s*<td class="pt-2 font-weight-normal grid-cell">([^<]*)<\/td>\s*<td[^>]*>\s*<span>([\d,]+)<\/span>/g)].map(x => ({ name: clean(x[1]), party: x[2].trim(), votes: num(x[3]) }));
      if (code === 'GOV') { govNames = cands.map(c => c.name.split(' and ')[0]); cands.forEach(c => { c.name = c.name.split(' and ')[0]; }); }
      official.push({ code, d, cands });
    }
  }
  const url = 'https://flelectionfiles.floridados.gov/enightfilespublic/20261103_ElecResultsFL.txt';
  const src = { url, label: 'Florida Division of Elections, November 3, 2026 General Election official results file' };
  load(y, get(ST, url, 'FL2026.txt'), src, govNames);
  compare(y, official, 'Florida Election Watch');
  sources[y] = [{ label: src.label, url }, { label: 'Florida Election Watch, 2026 General Election official results by race', url: EW }];
}

write(ST, { authority: 'Florida Department of State, Division of Elections', sources, contests: b.contests(), checks });
