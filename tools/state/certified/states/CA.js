'use strict';
// California: Secretary of State, Statement of Vote. The SOV candidate export (one row per county x contest x candidate)
// is summed to candidate totals; each candidate is checked against the district / state totals printed in the SOV's own
// formatted per-office workbooks ("District Totals", "State Totals").
const { get, xlsx, num, builder, write } = require('../lib');
const ST = 'CA';
const CDN = 'https://elections.cdn.sos.ca.gov/sov/';
const EXPORT = { 2016: 'csv-candidates.xls', 2018: 'csv-candidates.xls', 2020: 'csv-candidates.xlsx', 2022: 'csv-candidates.xlsx', 2024: 'csv-all-candidates.xlsx' };
// formatted SOV workbooks: [file, office (null = legislative, districts inside)]
const FORMATTED = {
  2016: [['40-state-senators-formatted.xls'], ['45-state-assembly-formatted.xls']],
  2018: [['62-state-senator.xls'], ['68-state-assemblymember.xls'], ['21-governor.xls', 'Governor'], ['24-lieutenant-governor.xls', 'Lieutenant Governor'], ['27-secretary-of-state.xls', 'Secretary of State'], ['30-controller.xls', 'Controller'], ['33-treasurer.xls', 'Treasurer'], ['36-attorney-general.xls', 'Attorney General'], ['39-insurance-commissioner.xls', 'Insurance Commissioner'], ['89-superintendent-of-public-instruction.xls', 'Superintendent of Public Instruction']],
  2020: [['36-state-senate.xlsx'], ['41-state-assembly.xlsx']],
  2022: [['60-state-senator.xlsx'], ['65-state-assemblymember.xlsx'], ['19-governor.xlsx', 'Governor'], ['22-lieutenant-governor.xlsx', 'Lieutenant Governor'], ['25-secretary-of-state.xlsx', 'Secretary of State'], ['28-controller.xlsx', 'Controller'], ['31-treasurer.xlsx', 'Treasurer'], ['34-ag.xlsx', 'Attorney General'], ['37-commissioner.xlsx', 'Insurance Commissioner'], ['82-spi.xlsx', 'Superintendent of Public Instruction']],
  2024: [['37-state-senator.xlsx'], ['42-state-assembly.xlsx']],
};
const EXEC = new Set(['Governor', 'Lieutenant Governor', 'Secretary of State', 'Controller', 'Treasurer', 'Attorney General', 'Insurance Commissioner', 'Superintendent of Public Instruction']);
// some exports carry UTF-8 names read as Latin-1 ("LimÃ³n"): re-decode those
const fix = s => /[ÃÂ][\u0080-\u00ff]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s;
const nm = s => String(s).replace(/\*/g, '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]+/g, '');

const b = builder(ST), checks = [], sources = {};
for (const y of Object.keys(EXPORT).map(Number)) {
  const url = `${CDN}${y}-general/sov/${EXPORT[y]}`;
  const src = { url, label: `California Secretary of State, Statement of Vote, ${y} General Election (candidate results by county)` };
  const rows = Object.values(xlsx(get(ST, url, `CA${y}.${EXPORT[y].split('.').pop()}`)))[0];
  const h = rows[0].map(x => String(x).toUpperCase().replace(/[^A-Z]/g, ''));
  const ix = k => h.indexOf(k);
  const CN = ix('COUNTYNAME'), C = ix('CONTESTNAME'), N = ix('CANDIDATENAME'), W = ix('WRITEINFLAG'), P = ix('PARTYNAME'), V = ix('VOTETOTAL');
  const ours = new Map(); // contest label -> Map(normalized name -> votes)
  const stated = new Map(); // 2016/2018 exports also carry a "State Totals" row per contest and candidate
  for (const r of rows.slice(1)) {
    const contest = String(r[C]).trim(); if (!contest) continue;
    let k = null, m;
    if ((m = contest.match(/^State Senate District (\d+)$/))) k = { o: 'u', office: 'STATE SENATE', d: m[1] };
    else if ((m = contest.match(/^State Assembly Member District (\d+)$/))) k = { o: 'l', office: 'STATE ASSEMBLY', d: m[1] };
    else if (EXEC.has(contest)) k = { o: 'x', office: contest.toUpperCase(), d: null };
    if (!k) continue;
    const wi = String(r[W]).trim().toUpperCase() === 'Y', name = fix(String(r[N]).trim());
    const ck = `${k.o}|${k.d || k.office}`, nk = wi ? '#WRITEIN' : nm(name);
    if (String(r[CN]).trim() === 'State Totals') { if (!stated.has(ck)) stated.set(ck, new Map()); const sm = stated.get(ck); sm.set(nk, (sm.get(nk) || 0) + num(r[V])); continue; }
    b.add({ y, ...k, name, party: String(r[P]).trim(), votes: r[V], writein: wi, src });
    if (!ours.has(ck)) ours.set(ck, new Map());
    const mm = ours.get(ck); mm.set(nk, (mm.get(nk) || 0) + num(r[V]));
  }
  for (const [ck, sm] of stated) for (const [nk, v] of sm) checks.push({ what: `${y} ${ck} ${nk} (export State Totals row)`, ours: (ours.get(ck) || new Map()).get(nk) ?? null, official: v });
  sources[y] = [{ label: src.label, url }];
  const seen = new Set();
  for (const [file, office] of FORMATTED[y]) {
    const furl = `${CDN}${y}-general/sov/${file}`;
    const fl = `California Secretary of State, Statement of Vote, ${y} General Election, ${office || (/senat/.test(file) ? 'State Senator' : 'State Assembly')} (formatted)`;
    sources[y].push({ label: fl, url: furl });
    const sheet = Object.values(xlsx(get(ST, furl, `CA${y}_${file}`)))[0];
    // blocks: [title row] names row, party row, county rows ..., "District Totals" / "State Totals"
    let cur = null;
    const done = (tot) => {
      const ck = cur.key; seen.add(ck);
      const mm = ours.get(ck) || new Map();
      cur.names.forEach((n, i) => { if (!n) return; checks.push({ what: `${y} ${ck} ${n.replace(/\s+/g, ' ')}`, ours: mm.has(nm(n)) ? mm.get(nm(n)) : null, official: num(tot[i + 1]) }); });
      const ourNonWi = [...mm].filter(([k]) => k !== '#WRITEIN').reduce((a, [, v]) => a + v, 0);
      checks.push({ what: `${y} ${ck} total of listed candidates`, ours: ourNonWi, official: cur.names.reduce((a, n, i) => a + (n ? num(tot[i + 1]) : 0), 0) });
    };
    for (let i = 0; i < sheet.length; i++) {
      const r = sheet[i], c0 = String(r[0]).trim();
      let m;
      if ((m = c0.match(/^(\d+)(?:st|nd|rd|th) (State Senate|Assembly) District$/i))) { cur = { key: `${/senate/i.test(m[2]) ? 'u' : 'l'}|${m[1]}`, names: null }; continue; }
      if (office && !cur) cur = { key: `x|${office.toUpperCase()}`, names: null };
      if (!cur) continue;
      if (!cur.names && !c0 && r.slice(1).some(x => String(x).trim())) { cur.names = r.slice(1).map(x => String(x).replace(/\s+/g, ' ').trim()); while (cur.names.length && !cur.names[cur.names.length - 1]) cur.names.pop(); continue; }
      if (/^(District|State) Totals$/i.test(c0)) { done(r); cur = office ? { key: cur.key, names: null, finished: true } : null; if (office) break; }
    }
  }
  for (const ck of ours.keys()) if (!seen.has(ck)) checks.push({ what: `${y} ${ck} in formatted SOV`, ours: 1, official: 0 });
}

write(ST, { authority: 'California Secretary of State (Statement of Vote)', sources, contests: b.contests(), checks });
