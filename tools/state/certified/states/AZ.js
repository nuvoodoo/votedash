'use strict';
// Arizona: Secretary of State, State Canvass.
//   2020  Election Results Detail File (zipped XML) listed beside the Official Canvass: per-precinct votes for every
//         legislative and statewide contest. Precinct rows are summed; checks: every candidate's precinct sum = the
//         file's own State-level votes and its stated totalVotes.
//   2022  Official Canvass PDF (text layer): county columns + TOTAL column per candidate. Check: every candidate's
//         county sum = its stated TOTAL.
// Left out: 2016 (signed scan; its OCR text layer garbles candidate names), 2018, 2024, 2026 (scans, no text layer;
// the canvass is the only official file). 2022 Attorney General, Superintendent of Public Instruction and State
// Representative District 13 went to a recount after this canvass; the recount results are not among the collected
// files, so those contests are left out.
const { local, unzip, text, num, builder, write } = require('../lib');
const { execFileSync } = require('child_process');
const ST = 'AZ';
const b = builder(ST), checks = [], sources = {};
const EXEC = /^(Governor|Secretary of State|Attorney General|State Treasurer|Superintendent of Public Instruction|State Mine Inspector|Corporation Commissioner)$/;

// ---------- 2020: Results Detail XML ----------
{
  const y = 2020;
  const url = 'https://apps.azsos.gov/election/2020/resultsdetail_2020generalxml.zip';
  const src = { url, label: 'Arizona Secretary of State, 2020 General Election Results Detail File (XML)' };
  sources[y] = [{ label: src.label, url }];
  const f = unzip(local(ST, 'vd_AZ_2020_results_detail_xml.zip')).find(p => /\.xml$/i.test(p));
  const x = text(f);
  const attr = (s, n) => { const m = s.match(new RegExp(`\\b${n}="([^"]*)"`)); return m ? m[1] : null; };
  const unesc = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  for (const cm of x.matchAll(/<contest ([^>]*)>([\s\S]*?)<\/contest>/g)) {
    const name = unesc(attr(cm[1], 'contestLongName')).replace(/\s+/g, ' ').trim();
    let k, m;
    if ((m = name.match(/^State Senator - District No\. (\d+)$/))) k = { o: 'u', office: 'STATE SENATOR', d: m[1] };
    else if ((m = name.match(/^State Representative - District No\. (\d+)$/))) k = { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] };
    else if (EXEC.test(name)) k = { o: 'x', office: name.toUpperCase(), d: null };
    else continue;
    const mag = +attr(cm[1], 'numberToElect');
    for (const ch of cm[2].matchAll(/<choice ([^>]*)>([\s\S]*?)<\/choice>/g)) {
      const cname = unesc(attr(ch[1], 'choiceName')), party = attr(ch[1], 'party') || '';
      const wi = attr(ch[1], 'isWriteIn') === 'true' || /write-?in/i.test(cname);
      // "Last, First" -> "First Last"
      const nm = cname.replace(/\s*\(write-?in\)\s*/i, '').replace(/^([^,]+),\s*(.+)$/, '$2 $1').trim();
      // county rows are added (write-ins are reported per county only: their precinct rows are all 0)
      let sum = 0, psum = 0, stateVotes = null;
      for (const j of ch[2].matchAll(/<jurisdiction key="(\d+)" name="[^"]*" votes="(\d+)">([\s\S]*?)<\/jurisdiction>/g)) {
        if (j[1] === '0') { stateVotes = +j[2]; continue; }
        sum += +j[2];
        b.add({ y, ...k, mag, name: nm, party, votes: j[2], writein: wi, src });
        for (const p of j[3].matchAll(/<precinct key="\d+" name="[^"]*" votes="(\d+)"/g)) psum += +p[1];
      }
      const what = `${y} ${name} ${nm}`;
      checks.push({ what: `${what}: county sum = stated totalVotes`, ours: sum, official: +attr(ch[1], 'totalVotes') });
      checks.push({ what: `${what}: county sum = stated State votes`, ours: sum, official: stateVotes });
      if (!wi) checks.push({ what: `${what}: precinct sum = stated totalVotes`, ours: psum, official: +attr(ch[1], 'totalVotes') });
    }
  }
}

// ---------- 2022: Official Canvass PDF ----------
{
  const y = 2022;
  const url = 'https://apps.azsos.gov/election/2022/General/canvass/2022dec05_general_election_canvass_web.pdf';
  const src = { url, label: 'Arizona Secretary of State, 2022 General Election Official Canvass' };
  sources[y] = [{ label: src.label, url }];
  // the 2022 recount (after this canvass) superseded these contests; the recount results are not in hand
  const RECOUNT = new Set(['x|ATTORNEY GENERAL|', 'x|SUPERINTENDENT OF PUBLIC INSTRUCTION|', 'l|STATE REPRESENTATIVE|13']);
  const t = execFileSync('pdftotext', ['-table', '-enc', 'UTF-8', local(ST, 'vd_AZ_2022_state_canvass.pdf'), '-'], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  const lines = t.split(/\r?\n/).map(l => l.replace(/\s+$/, ''));
  let k = null, cur = null; const rows = [];
  for (const raw of lines) {
    const l = raw.trim(); if (!l) continue;
    const h = l.replace(/\s+/g, ' ');
    let m;
    if ((m = h.match(/^State Senator - District No\. (\d+)$/))) { k = { o: 'u', office: 'STATE SENATOR', d: m[1] }; cur = null; continue; }
    if ((m = h.match(/^State Representative - District No\. (\d+)$/))) { k = { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1] }; cur = null; continue; }
    if (EXEC.test(h)) { k = { o: 'x', office: h.toUpperCase(), d: null }; cur = null; continue; }
    if (/^(\* Winner|Page \d+|STATE OF ARIZONA|Report Date|Compiled and Issued|\d{4} General Election|Santa$|Apache )/.test(h)) { cur = null; continue; }
    const wrap = cur && !/\d/.test(h) && (/-$/.test(cur.name) || /^(-?In\)|.*\(Write-In\))$/.test(h));
    if (!wrap && !/^\(/.test(h)) { k = null; cur = null; continue; } // any other contest heading
    if (!k) continue;
    if ((m = h.match(/^\(([A-Z]{2,4})\)\s*(.*?)\s+((?:(?:[\d,]+|---)\s+)*[\d,]+)$/))) {
      const vals = m[3].split(/\s+/);
      cur = { k, party: m[1], name: m[2], vals }; rows.push(cur); continue;
    }
    if (wrap) { cur.name += (/-$/.test(cur.name) || /^-/.test(h) ? '' : ' ') + h; continue; } // wrapped name
    throw new Error('unparsed 2022 line: ' + h);
  }
  const winners = new Map();
  for (const r of rows) {
    const key = [r.k.o, r.k.office, r.k.d || ''].join('|');
    const win = /\*\s*$/.test(r.name);
    const name = r.name.replace(/\s*\*\s*$/, '').trim();
    const wi = /\(Write-\s*In\)/i.test(name);
    const nm = name.replace(/\s*\(Write-\s*In\)\s*$/i, '').replace(/""/g, '"').trim();
    if (!winners.has(key)) winners.set(key, 0);
    if (win) winners.set(key, winners.get(key) + 1);
    if (RECOUNT.has(key)) continue;
    const counties = r.vals.slice(0, -1).filter(v => v !== '---').map(num), total = num(r.vals[r.vals.length - 1]);
    if (r.vals.length !== 16) throw new Error(`2022 ${key} ${nm}: ${r.vals.length} columns`);
    const sum = counties.reduce((a, v) => a + v, 0);
    r.add = { y, ...r.k, name: nm, party: r.party, votes: sum, writein: wi, src };
    checks.push({ what: `${y} ${r.k.office}${r.k.d ? ' ' + r.k.d : ''} ${nm}: county sum = stated TOTAL`, ours: sum, official: total });
  }
  // seats = candidates the canvass marks as winners
  for (const r of rows) if (r.add) b.add({ ...r.add, mag: winners.get([r.k.o, r.k.office, r.k.d || ''].join('|')) || 1 });
}

write(ST, { authority: 'Arizona Secretary of State', sources, contests: b.contests(), checks });
