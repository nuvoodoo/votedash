'use strict';
// Idaho: Idaho Secretary of State, Elections Division. 2016-2022: the canvass workbooks by county (legislative: blocks per
// LEG DISTRICT, a column per county and a Total column; statewide: a row per county and a TOTAL row) - our sum of the
// county cells must equal the Total the workbook states, for every candidate. 2024: the precinct "raw races" workbook,
// summed and checked against every "Race Total" line of the 2024 General Election canvass report PDF.
// 2026 is left out: the results site still flags the 2026 general results as unofficial (isOfficialResults false).
const { execFileSync } = require('child_process');
const { get, unzip, xlsx, num, builder, write } = require('../lib');
const path = require('path');
const ST = 'ID';
const A = 'https://archive.sos.idaho.gov/';
const PARTY = { R: 'REPUBLICAN', D: 'DEMOCRAT', L: 'LIBERTARIAN', C: 'CONSTITUTION', I: 'INDEPENDENT', REP: 'REPUBLICAN', DEM: 'DEMOCRAT', LIB: 'LIBERTARIAN', CON: 'CONSTITUTION', IND: 'INDEPENDENT' };
const b = builder(ST), checks = [], sources = {};
const blank = v => v === '' || v == null;

// ---- legislative county workbook: LEG DISTRICT blocks
function legislative(y, file, url) {
  const rows = Object.values(xlsx(file))[0];
  const totCol = rows[0].findIndex(c => /^Total$/i.test(String(c).trim()));
  const src = { url, label: `Idaho Secretary of State, ${y} General Election legislative canvass by county` };
  let d = null, office = null;
  for (const r of rows) {
    const a = String(r[0]).trim();
    let m;
    if ((m = a.match(/^LEG DISTRICT (\d+)/i))) { d = m[1]; office = null; continue; }
    if (/^State\.? Senat(e|or)$/i.test(a)) { office = { o: 'u', office: 'STATE SENATOR', d }; continue; }
    if ((m = a.match(/^State Representative ([AB])$/i))) { office = { o: 'l', office: 'STATE REPRESENTATIVE', d: `${d} Seat ${m[1].toUpperCase()}` }; continue; }
    if (!a || !office || /^District\/Candidate$/i.test(a)) continue;
    const wi = /^W\/I/i.test(a);
    const pm = a.match(/^([A-Z]{1,3})-(.+)$/);
    const name = (wi ? a.replace(/^W\/I-?\s*/i, '') : pm ? pm[2] : a).trim();
    let sum = 0;
    for (let i = 1; i < totCol; i++) if (!blank(r[i])) sum += num(r[i]);
    b.add({ y, ...office, name, party: pm && !wi ? PARTY[pm[1]] || pm[1] : '', votes: sum, writein: wi, src });
    checks.push({ what: `${y} LD ${office.d} ${office.office}: ${name}`, ours: sum, official: num(r[totCol]) });
  }
}

// ---- statewide county workbook: per sheet, office titles over the party and candidate rows, counties, then TOTAL
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|SECRETARY OF STATE|STATE CONTROLLER|STATE TREASURER|ATTORNEY GENERAL|SUPERINTENDENT OF PUBLIC INSTRUCTION)$/;
function statewide(y, file, url) {
  const src = { url, label: `Idaho Secretary of State, ${y} General Election statewide canvass by county` };
  for (const rows of Object.values(xlsx(file))) {
    const ni = rows.findIndex(r => /^(Counties|County|Precinct)$/i.test(String(r[0]).trim()));
    if (ni < 2) continue;
    const width = rows[ni].length;
    // office title per column: the title rows above the party row joined, carried right across blank cells
    let last = '';
    const title = [...Array(width).keys()].map(i => {
      const t = rows.slice(1, ni - 1).map(r => String(r[i] || '').trim()).filter(x => x && !/Idaho|Election|Issued/i.test(x)).join(' ').replace(/\s+/g, ' ').toUpperCase();
      return (last = t || last);
    });
    const ti = rows.findIndex((r, i) => i > ni && /^TOTALS?$/i.test(String(r[0]).trim()));
    for (let i = 1; i < width; i++) {
      const office = title[i], cand = String(rows[ni][i]).trim();
      if (!cand || !EXEC.test(office)) continue;
      const wi = /\(W\/I\)/i.test(cand), name = cand.replace(/\(W\/I\)/i, '').trim();
      let sum = 0;
      for (const r of rows.slice(ni + 1, ti)) if (String(r[0]).trim() && !blank(r[i])) sum += num(r[i]);
      b.add({ y, o: 'x', office, name, party: PARTY[String(rows[ni - 1][i]).trim().toUpperCase()] || String(rows[ni - 1][i]).trim(), votes: sum, writein: wi, src });
      checks.push({ what: `${y} ${office}: ${name}`, ours: sum, official: num(rows[ti][i]) });
    }
  }
}

// ---- 2024: precinct rows, checked against the canvass report's Race Total lines
function y2024() {
  const url = A + 'elections/data/results/2024/raw_races_general.xlsx', purl = A + 'elections/data/results/2024/2024_general_canvass.pdf';
  const src = { url, label: 'Idaho Secretary of State, 2024 General Election official results by precinct' };
  sources[2024] = [{ label: src.label, url }, { label: 'Idaho Secretary of State, 2024 General Election canvass report', url: purl }];
  const rows = Object.values(xlsx(get(ST, url)))[0], h = rows[0];
  const ix = k => h.indexOf(k), ours = new Map();
  for (const r of rows.slice(1)) {
    if (r[ix('RaceType')] !== 'Legislative') continue;
    const race = String(r[ix('Race')]).trim(), cand = String(r[ix('Candidate')]).trim();
    if (/^(Overvotes|Undervotes)$/i.test(cand)) continue;
    const m = race.match(/^State (Senator|Representative) District (\d+)(?: Seat ([AB]))?$/);
    if (!m) throw new Error('unexpected race ' + race);
    const wi = /\(Write-In\)/i.test(cand), name = cand.replace(/\(Write-In\)/i, '').trim();
    const v = num(r[ix('Votes')]);
    b.add({ y: 2024, o: m[1] === 'Senator' ? 'u' : 'l', office: m[1] === 'Senator' ? 'STATE SENATOR' : 'STATE REPRESENTATIVE', d: m[3] ? `${m[2]} Seat ${m[3]}` : m[2], name, party: r[ix('Party')], votes: v, writein: wi, src });
    const k = race + '|' + cand; ours.set(k, (ours.get(k) || 0) + v);
  }
  // canvass report: a contest heading, its column heads ("Name (PTY)", Overvotes, Undervotes), precinct lines, "Race Total"
  // -raw keeps each Race Total on one line; where two columns touch ("118,6569,594") the digit groups still split them
  const lines = execFileSync('pdftotext', ['-raw', get(ST, purl), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/);
  let race = null, cols = [];
  for (const l of lines) {
    const t = l.trim();
    let m;
    if ((m = t.match(/^(State (?:Senator|Representative) District \d+(?: Seat [AB])?)(?: \(continued\))?$/))) { if (m[1] !== race) { race = m[1]; cols = []; } continue; }
    if (/^(United States|Idaho Constitutional|Proposition|Voting Statistics|Legislative District)/.test(t) && !/\d+$/.test(t)) { race = null; continue; }
    if (!race) continue;
    if (/^[^\d]+(\([A-Z]{3}\)|\(Write-In\))$|^(Overvotes|Undervotes)$/.test(t) && !cols.includes(t)) { cols.push(t); continue; }
    if ((m = t.match(/^Race Total\s+-\s+([\d,\s]+)$/))) {
      const v = m[1].match(/\d{1,3}(?:,\d{3})*/g).map(num);
      if (v.length !== cols.length) throw new Error(`Race Total columns for ${race}: ${v.length} numbers, ${cols.length} heads`);
      cols.forEach((c, i) => {
        if (/^(Overvotes|Undervotes)$/.test(c)) return;
        const cand = c.replace(/\s*\([A-Z]{3}\)$/, '');
        const k = race + '|' + cand;
        checks.push({ what: `2024 ${race}: ${cand}`, ours: ours.get(k) || 0, official: v[i] });
        ours.delete(k);
      });
      race = null;
    }
  }
  for (const [k, v] of ours) checks.push({ what: `2024 ${k}: in the precinct results but not in the canvass report`, ours: v, official: 0 });
}

// 2016-2022 workbooks
const L16 = A + 'ELECT/results/2016/General/16gen_leg_cnty.xlsx';
const L18 = A + 'ELECT/results/2018/General/18Gen_leg_cnty.xls', S18 = A + 'ELECT/results/2018/General/18Gen_stwd_cnty.xls';
const Z20 = A + 'elections/data/results/2020/2020_General_Canvass.zip', Z22 = A + 'elections/data/results/2022/2022_General_Canvass.zip';
const pick = (files, re) => files.find(f => re.test(path.basename(f)));
legislative(2016, get(ST, L16), L16); sources[2016] = [{ label: 'Idaho Secretary of State, 2016 General Election legislative canvass by county', url: L16 }];
legislative(2018, get(ST, L18), L18); statewide(2018, get(ST, S18), S18);
sources[2018] = [{ label: 'Idaho Secretary of State, 2018 General Election legislative canvass by county', url: L18 }, { label: 'Idaho Secretary of State, 2018 General Election statewide canvass by county', url: S18 }];
const z20 = unzip(get(ST, Z20));
legislative(2020, pick(z20, /^20gen_leg_cnty\.xlsx$/i), Z20); sources[2020] = [{ label: 'Idaho Secretary of State, 2020 General Election canvass files (20gen_leg_cnty.xlsx)', url: Z20 }];
const z22 = unzip(get(ST, Z22));
legislative(2022, pick(z22, /^22 General Legislative - County\.xls$/i), Z22); statewide(2022, pick(z22, /^22 General Statewide - County\.xlsx$/i), Z22);
sources[2022] = [{ label: "Idaho Secretary of State, 2022 General Election canvass files ('22 General Legislative - County', '22 General Statewide - County')", url: Z22 }];
y2024();

write(ST, { authority: 'Idaho Secretary of State, Elections Division', sources, contests: b.contests(), checks });
