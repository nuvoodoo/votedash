'use strict';
// Idaho: Idaho Secretary of State, Elections Division. Every contest in the state's own result files ships.
// 2016-2022 (generals and primaries): the canvass workbooks by county - statewide/federal/judicial/ballot-question sheets
// (office titles over a party row and a candidate row, a row per county, then a TOTAL row), legislative workbooks (blocks
// per LEG DISTRICT, a column per county and a Total column) and district-judge workbooks; our sum of the county cells is
// checked against the total the workbook states. 2024: the precinct "raw races" workbooks (every race type), checked
// against the canvass report PDFs. 2025-2026: the state's results site (results.voteidaho.gov, Enhanced Voting) - the
// statewide page and every county page; county figures are summed and checked against the statewide page. 2021-2025
// consolidated elections and the county pages of the 2022 and 2024 primaries/general: the livevoterturnout.com results
// pages voteidaho.gov/election-results/ links to as the counties' official results.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, unzip, xlsx, num, builder, write } = require('../lib');
const ST = 'ID';
const A = 'https://archive.sos.idaho.gov/';
const PARTY = { R: 'REPUBLICAN', D: 'DEMOCRAT', L: 'LIBERTARIAN', C: 'CONSTITUTION', I: 'INDEPENDENT', REP: 'REPUBLICAN', DEM: 'DEMOCRAT', LIB: 'LIBERTARIAN', CON: 'CONSTITUTION', IND: 'INDEPENDENT', NON: 'NONPARTISAN' };
// primary ballots by party, as the state names the parties
const PN = { R: 'Republican', D: 'Democratic', C: 'Constitution', L: 'Libertarian', REP: 'Republican', DEM: 'Democratic', CON: 'Constitution', LIB: 'Libertarian' };
const b = builder(ST), checks = [], sources = {}, notes = [];
const blank = v => v === '' || v == null;
const src_ = (y, label, url) => { (sources[y] ||= []).some(s => s.url === url && s.label === label) || sources[y].push({ label, url }); return { label, url }; };
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const wname = n => /write[- ]?in/i.test(n) ? n : n + ' (Write-in)';
const GENERIC_WI = /^(uncertified |other |unqualified )?write[- ]?ins?$/i;

// office of a contest title as the state prints it; null = not a contest (voting statistics); undefined = unknown
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|SECRETARY OF STATE|STATE CONTROLLER|STATE TREASURER|ATTORNEY GENERAL|SUPERINTENDENT OF PUBLIC INSTRUCTION)$/i;
function office(t) {
  t = clean(t);
  let m;
  if (/STATISTICS/i.test(t)) return null;
  if (/^(United States|US|U\.S\.) President/i.test(t)) return { o: 'f', office: 'UNITED STATES PRESIDENT', d: null };
  if (/^(United States|US|U\.S\.) Senat/i.test(t)) return { o: 'f', office: 'UNITED STATES SENATOR', d: null };
  if ((m = t.match(/^(?:United States|US|U\.S\.) Representative,? District (\d+)$/i))) return { o: 'f', office: 'UNITED STATES REPRESENTATIVE', d: m[1] };
  if (EXEC.test(t)) return { o: 'x', office: t.toUpperCase(), d: null };
  if ((m = t.match(/^State Senat(?:or|e),? District (\d+)$/i))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = t.match(/^State Representative,? District (\d+),? Seat ([AB])$/i))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: `${m[1]} Seat ${m[2].toUpperCase()}` };
  if ((m = t.match(/^(?:Supreme Court Justice|Justice of the Supreme Court)\s*-?\s*(.*)$/i))) return { o: 'c', office: 'SUPREME COURT JUSTICE', d: m[1] || null };
  if ((m = t.match(/^(?:Appellate Court Judge|Judge of the Court of Appeals)\s*-?\s*(.*)$/i))) return { o: 'c', office: 'COURT OF APPEALS JUDGE', d: m[1] || null };
  if (/Judicial District Judge|^District Judge/i.test(t)) return { o: 'c', office: 'DISTRICT JUDGE', d: t };
  if (/Constitutional Amendment|\bHJR\b|\bSJR\b/i.test(t)) return { o: 'b', office: 'CONSTITUTIONAL AMENDMENT', d: t };
  if (/^Prop(osition)?\b/i.test(t)) return { o: 'b', office: 'PROPOSITION', d: t };
  if (/^(Idaho )?Advisory/i.test(t)) return { o: 'b', office: 'ADVISORY QUESTION', d: t };
  return undefined;
}

// ---- county workbook (statewide, federal, judicial and ballot-question sheets)
function countyBook({ y, el, file, url, label, primary = false }) {
  const src = src_(y, label, url);
  for (const [sheet, rows] of Object.entries(xlsx(file))) {
    const ni = rows.findIndex(r => /^(Counties|County|Precinct)$/i.test(clean(r[0])));
    if (ni < 2) continue;
    const width = Math.max(...rows.slice(0, ni + 1).map(r => r.length));
    const cell = (r, i) => { const v = clean(rows[r][i]); return /^State of Idaho$|^Issued by|(Primary|Election)$/i.test(v) ? '' : v; };
    const isParty = r => { const v = rows[r].slice(1).map(clean).filter(Boolean); return v.length > 0 && v.every(x => /^(REP|DEM|LIB|CON|IND|NON|W\/I)$/i.test(x)); };
    const pi = isParty(ni - 1) ? ni - 1 : ni;
    // office title per column: the title rows joined; each row's text carries right across blank cells until a row above
    // it starts a new block in that column
    const tr = []; for (let r = 1; r < pi; r++) tr.push(r);
    const carry = tr.map(() => ''), title = [];
    for (let i = 1; i < width; i++) {
      tr.forEach((r, k) => { const v = cell(r, i); if (v) carry[k] = v; else if (tr.slice(0, k).some(r2 => cell(r2, i))) carry[k] = ''; });
      title[i] = carry.filter(Boolean).join(' ');
    }
    const ti = rows.findIndex((r, i) => i > ni && /^TOTALS?$/i.test(clean(r[0])));
    if (ti < 0) throw new Error(`${file} ${sheet}: no TOTAL row`);
    for (let i = 1; i < width; i++) {
      const cand = clean(rows[ni][i]);
      if (!cand || /Registered|Ballots Cast|Registrants|Voters That Voted/i.test(cand)) continue;
      const wiSheet = /\bWRITE-INS?\b/i.test(title[i]);
      const k = office(title[i].replace(/\s*\bWRITE-INS?\b\s*/i, ' '));
      if (k === null) continue;
      if (!k) throw new Error(`${path.basename(file)} ${sheet} col ${i}: unknown office "${title[i]}"`);
      const pc = pi < ni ? cell(pi, i).toUpperCase() : '';
      const wi = wiSheet || /\(W\/I\)/i.test(cand) || pc === 'W/I';
      const name = wi ? wname(cand.replace(/\s*\(W\/I\)/i, '').trim()) : cand;
      let pr = null;
      if (primary) { pr = k.o === 'c' || k.o === 'b' ? 'nonpartisan' : PN[pc]; if (!pr) throw new Error(`${sheet} ${title[i]} ${cand}: no primary party`); }
      let sum = 0;
      for (const r of rows.slice(ni + 1, ti)) if (clean(r[0]) && !blank(r[i])) sum += num(r[i]);
      b.add({ y, el, ...k, primary: pr, name, party: PARTY[pc] || (pc === 'W/I' ? '' : pc), votes: sum, src });
      checks.push({ what: `${y} ${el} ${k.office}${k.d ? ' ' + k.d : ''}${pr ? ' (' + pr + ')' : ''}: ${name}`, ours: sum, official: num(rows[ti][i]) });
    }
  }
}

// ---- legislative county workbook: LEG DISTRICT blocks; candidates "R-Name", write-ins "W/I-Name" or "W/I-D-Name"
function legislative({ y, el, file, url, label, primary = false }) {
  const src = src_(y, label, url);
  const rows = Object.values(xlsx(file))[0];
  const totCol = rows[0].findIndex(c => /^Total( Vote)?$/i.test(clean(c)));
  let d = null, off = null;
  for (const r of rows) {
    const a = clean(r[0]);
    let m;
    if ((m = a.match(/^LEG DISTRICT (\d+)/i))) { d = m[1]; off = null; continue; }
    if (/^State\.? Senat(e|or)$/i.test(a)) { off = { o: 'u', office: 'STATE SENATOR', d }; continue; }
    if ((m = a.match(/^State Representative ([AB])$/i))) { off = { o: 'l', office: 'STATE REPRESENTATIVE', d: `${d} Seat ${m[1].toUpperCase()}` }; continue; }
    if (!a || !off || /^District\/Candidate$/i.test(a)) continue;
    const wi = /^W\/I/i.test(a);
    const rest = a.replace(/^W\/I-?\s*/i, '');
    const pm = rest.match(/^([A-Z]{1,3})-(.+)$/);
    const pc = pm ? pm[1] : '';
    const name = wi ? wname((pm ? pm[2] : rest).trim()) : (pm ? pm[2] : rest).trim();
    let pr = null;
    if (primary) { pr = PN[pc]; if (!pr) throw new Error(`${y} primary LD ${off.d}: no party for "${a}"`); }
    let sum = 0;
    for (let i = 1; i < totCol; i++) if (!blank(r[i])) sum += num(r[i]);
    b.add({ y, el, ...off, primary: pr, name, party: PARTY[pc] || pc, votes: sum, src });
    checks.push({ what: `${y}${primary ? ' primary' : ''} LD ${off.d} ${off.office}${pr ? ' (' + pr + ')' : ''}: ${name}`, ours: sum, official: num(r[totCol]) });
  }
}

// ---- district judge workbook: "Nth Judicial District" over its counties, "To Succeed ..." seat, candidate rows, Total Vote
function distJudge({ y, el, file, url, label, primary = false }) {
  const src = src_(y, label, url);
  const rows = Object.values(xlsx(file))[0];
  const totCol = rows[0].findIndex(c => /^Total( Vote)?$/i.test(clean(c)));
  let dist = null, seat = null;
  for (const r of rows.slice(1)) {
    const a = clean(r[0]);
    if (!a) continue;
    if (/Judicial District( \(Continued\))?$/i.test(a)) { dist = a.replace(/ \(Continued\)$/i, ''); seat = null; continue; }
    if (/^To Succeed/i.test(a)) { seat = a; continue; }
    if (!dist) continue;
    let sum = 0;
    for (let i = 1; i < totCol; i++) if (!blank(r[i])) sum += num(r[i]);
    const d = seat ? `${dist} - ${seat}` : dist;
    // district judges are elected on a nonpartisan ballot at the primary
    b.add({ y, el, o: 'c', office: 'DISTRICT JUDGE', d, primary: primary ? 'nonpartisan' : null, name: a, votes: sum, src });
    checks.push({ what: `${y} ${el} DISTRICT JUDGE ${d}: ${a}`, ours: sum, official: num(r[totCol]) });
  }
}

// ---- 2024: precinct "raw races" workbooks
const isMeasure = (race, cands) => /levy|bond|recall|override|question|measure|annex|creation|proposition|ordinance|ballot|dissolution|consolidation/i.test(race)
  || cands.every(c => /^(yes|no)\b|\b(yes|no)$|in favor|against|approve|reject/i.test(c));
function y2024general() {
  const y = 2024, el = '2024 General Election';
  const url = A + 'elections/data/results/2024/raw_races_general.xlsx', purl = A + 'elections/data/results/2024/2024_general_canvass.pdf';
  const src = src_(y, 'Idaho Secretary of State, 2024 General Election official results by precinct (all races)', url);
  src_(y, 'Idaho Secretary of State, 2024 General Election canvass report', purl);
  const rows = Object.values(xlsx(get(ST, url)))[0], h = rows[0];
  const ix = k => h.indexOf(k), ours = new Map();
  const C = ix('County'), RT = ix('RaceType'), R = ix('Race'), CA = ix('Candidate'), P = ix('Party'), V = ix('Votes');
  // local races: counties each appears in, and its choices
  const lc = new Map(), lch = new Map();
  for (const r of rows.slice(1)) if (r[RT] === 'Local') { const race = clean(r[R]); (lc.get(race) || lc.set(race, new Set()).get(race)).add(r[C]); (lch.get(race) || lch.set(race, new Set()).get(race)).add(clean(r[CA])); }
  const statewide = new Set();
  for (const r of rows.slice(1)) {
    const race = clean(r[R]), cand = clean(r[CA]), rt = r[RT];
    if (/^(Overvotes|Undervotes)$/i.test(cand)) continue;
    let k;
    if (rt === 'Federal' || rt === 'Legislative' || rt === 'State Measure') { k = office(race); statewide.add(race); }
    else if (rt === 'County') k = { o: 'k', office: race, d: null, jur: r[C] };
    else if (rt === 'Magistrate') k = { o: 'c', office: race, d: null, jur: r[C] };
    else if (rt === 'Local') {
      const jur = [...lc.get(race)].join(', ');
      k = isMeasure(race, [...lch.get(race)].filter(c => !/^(Overvotes|Undervotes)$/i.test(c))) ? { o: 'b', office: 'LOCAL MEASURE', d: race, jur } : { o: 'k', office: race, d: null, jur };
    }
    if (!k) throw new Error('2024 unexpected race ' + rt + ' ' + race);
    const v = num(r[V]);
    // "(Unexpired Term)" / "Special" in a race name is the state's own designation of the seat
    b.add({ y, el, ...k, sp: /unexpired|special/i.test(race), name: cand, party: r[P], votes: v, src });
    if (statewide.has(race)) { const key = race + '|' + cand; ours.set(key, (ours.get(key) || 0) + v); }
  }
  // canvass report: a contest heading, its column heads ("Name (PTY)", "Name (Write-In)", Yes/No, Overvotes, Undervotes),
  // precinct lines, "Race Total"; -raw keeps each Race Total on one line, and where two columns touch ("118,6569,594")
  // the digit groups still split them
  const lines = execFileSync('pdftotext', ['-raw', get(ST, purl), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/);
  let race = null, cols = [];
  for (const l of lines) {
    const t = l.trim();
    let m;
    const head = t.replace(/ \(continued\)$/, '');
    if (statewide.has(head)) { if (head !== race) { race = head; cols = []; } continue; }
    if (/^(Voting Statistics|Legislative District \d+)$/.test(t)) { race = null; continue; }
    if (!race) continue;
    if (/^[^\d]+(\([A-Z]{3}\)|\(Write-In\))$|^(Overvotes|Undervotes|Yes|No)$/.test(t) && !cols.includes(t)) { cols.push(t); continue; }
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

function y2024primary() {
  const y = 2024, el = '2024 Primary Election';
  const url = A + 'elections/data/results/2024/raw_races_primary.xlsx';
  const src = src_(y, 'Idaho Secretary of State, 2024 Primary Election official results by precinct (all races)', url);
  const rows = Object.values(xlsx(get(ST, url)))[0], h = rows[0];
  const ix = k => h.indexOf(k);
  const C = ix('County'), RT = ix('RaceType'), R = ix('Race'), PD = ix('PartyDesc'), CA = ix('Candidate'), V = ix('Votes');
  const ours = new Map(); // race -> county -> cand -> votes
  for (const r of rows.slice(1)) {
    const race = clean(r[R]), cand = clean(r[CA]);
    if (/^(Overvotes|Undervotes)$/i.test(cand)) continue;
    const m = race.match(/^(.*?) - (Republican|Democratic|Constitution|Libertarian)$/);
    const k = office(m && r[RT] !== 'Judicial' ? m[1] : race);
    if (!k) throw new Error('2024 primary race ' + race);
    const pr = r[RT] === 'Judicial' ? 'nonpartisan' : (m ? m[2] : r[PD]);
    const v = num(r[V]);
    b.add({ y, el, ...k, primary: pr, name: cand, party: r[RT] === 'Judicial' ? '' : pr, votes: v, src });
    const rc = ours.get(race) || ours.set(race, new Map()).get(race); const cc = rc.get(r[C]) || rc.set(r[C], new Map()).get(r[C]);
    cc.set(cand, (cc.get(cand) || 0) + v);
  }
  // canvass PDFs (congressional, legislative, judicial): per race a "PRECINCT NAME NAME" head, county blocks ending in
  // "County Total -- n n", then a district/state total; names in the head are upper case in the order of the columns
  for (const f of ['canvass_congressional', 'canvass_legislative', 'canvass_judicial']) {
    const purl = A + `elections/data/results/2024/${f}.pdf`;
    src_(y, `Idaho Secretary of State, 2024 Primary Election canvass report (${f.replace('canvass_', '')})`, purl);
    let race = null, order = null, county = null;
    for (const t of execFileSync('pdftotext', ['-raw', get(ST, purl), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/).map(s => s.trim())) {
      let m;
      if (ours.has(t)) { race = t; order = null; county = null; continue; }
      if (!race) continue;
      if ((m = t.match(/^PRECINCT (.+)$/)) && !order) {
        const head = m[1], cands = new Set(); for (const c of ours.get(race).values()) for (const n of c.keys()) cands.add(n);
        const pos = [...cands].map(n => [n, head.indexOf(n.toUpperCase())]);
        order = pos.every(p => p[1] >= 0) ? pos.sort((a, b2) => a[1] - b2[1]).map(p => p[0]) : null;
        if (!order) checks.push({ what: `2024 primary ${race}: candidate columns of the canvass report`, ours: [...cands].join('; '), official: head });
        continue;
      }
      if ((m = t.match(/^([A-Z][A-Z .']+) COUNTY$/))) { county = m[1].replace(/\b\w+/g, w => w[0] + w.slice(1).toLowerCase()) + ' County'; continue; }
      if ((m = t.match(/^County Total -- ([\d,\s]+)$/)) && order && county) {
        const v = m[1].match(/\d{1,3}(?:,\d{3})*/g).map(num), cc = ours.get(race).get(county) || new Map();
        order.forEach((n, i) => checks.push({ what: `2024 primary ${race}, ${county}: ${n}`, ours: cc.get(n) || 0, official: v[i] }));
        continue;
      }
      if ((m = t.match(/^(?:DISTRICT|STATE|STATEWIDE|GRAND|RACE) TOTAL -- ([\d,\s]+)$/i)) && order) {
        const v = m[1].match(/\d{1,3}(?:,\d{3})*/g).map(num);
        order.forEach((n, i) => { let s = 0; for (const cc of ours.get(race).values()) s += cc.get(n) || 0; checks.push({ what: `2024 primary ${race}: ${n}`, ours: s, official: v[i] }); });
        race = null;
      }
    }
  }
}

// ---- results.voteidaho.gov (Enhanced Voting): statewide page + county pages
const COUNTIES = ['Ada', 'Adams', 'Bannock', 'Bear Lake', 'Benewah', 'Bingham', 'Blaine', 'Boise', 'Bonner', 'Bonneville', 'Boundary', 'Butte', 'Camas', 'Canyon', 'Caribou', 'Cassia', 'Clark', 'Clearwater', 'Custer', 'Elmore', 'Franklin', 'Fremont', 'Gem', 'Gooding', 'Idaho', 'Jefferson', 'Jerome', 'Kootenai', 'Latah', 'Lemhi', 'Lewis', 'Lincoln', 'Madison', 'Minidoka', 'Nez Perce', 'Oneida', 'Owyhee', 'Payette', 'Power', 'Shoshone', 'Teton', 'Twin Falls', 'Valley', 'Washington'];
const EV = 'https://results.voteidaho.gov/results/public/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
// a JSON file from the results site, cached in RAW/ID/ev/{election}/{page}.json; an empty file records "no page" (HTTP 204)
function evJson(eid, page) {
  const f = path.join(RAW, ST, 'ev', eid, page + '.json');
  if (!fs.existsSync(f)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const code = execFileSync('curl.exe', ['-s', '-L', '--compressed', '--max-time', '300', '-A', UA, '-o', f, '-w', '%{http_code}', `${EV}api/elections/${page}/${eid}/data`], { encoding: 'utf8', windowsHide: true });
    if (code === '204') fs.writeFileSync(f, '');
    else if (code !== '200') { if (fs.existsSync(f)) fs.unlinkSync(f); throw new Error(`${EV}api/elections/${page}/${eid}/data: HTTP ${code}`); }
  }
  const s = fs.readFileSync(f, 'utf8');
  return s ? JSON.parse(s) : null;
}
const tx = a => Array.isArray(a) ? clean((a.find(x => x.languageId === 'en') || a[0] || {}).text) : clean(a);
const STATE_GROUPS = /^(Federal|Statewide|State Legislature|State Measures|Judicial)$/;
function evContest(it, group, jur, isPrimary) {
  let name = tx(it.name), pr = null;
  const pm = name.match(/^(.*?) - (Republican|Democratic|Constitution|Libertarian)$/);
  if (isPrimary) { if (pm) { name = pm[1]; pr = pm[2]; } else pr = it.partyName || 'nonpartisan'; }
  let k = office(name);
  if (k && k.o === 'b' && !STATE_GROUPS.test(group) && jur) k = null; // a local question that happens to say "proposition"
  if (k && (k.o === 'c' && k.office === 'DISTRICT JUDGE')) k.d = name;
  if (!k) {
    if (/Magistrate/i.test(name)) k = { o: 'c', office: name, d: null, jur };
    else if (it.contestType === 'BallotMeasure') k = { o: 'b', office: 'LOCAL MEASURE', d: name, jur };
    else k = { o: 'k', office: name, d: null, jur };
  }
  if (isPrimary && (k.o === 'c' || k.o === 'b')) pr = 'nonpartisan';
  const mag = +((tx(it.voteFor).match(/Vote for (\d+)/i) || [])[1] || 1);
  // "Unexpired" / "Special" in the contest name is the state's own designation of the seat
  return { ...k, primary: pr, mag, sp: /unexpired|special/i.test(name) };
}
function evAdd(y, el, status, k, it, src) {
  for (const o of it.summaryResults ? it.summaryResults.ballotOptions : []) {
    const n = tx(o.name), wi = !!o.isWriteIn;
    if (wi && GENERIC_WI.test(n)) b.add({ y, el, status, ...k, name: n, votes: o.voteCount || 0, writein: true, src });
    else b.add({ y, el, status, ...k, name: wi ? wname(n) : n, party: k.primary && k.primary !== 'nonpartisan' ? k.primary : (o.party && o.party.abbreviation) || '', votes: o.voteCount || 0, src });
  }
  if (it.summaryResults && it.voteTotal != null) checks.push({ what: `${y} ${el} ${k.jur ? k.jur + ' ' : ''}${tx(it.name)}: contest total`, ours: it.summaryResults.ballotOptions.reduce((a, o) => a + (o.voteCount || 0), 0), official: it.voteTotal });
}
function ev({ y, eid, el, primary = false, counties = COUNTIES }) {
  const st = evJson(eid, 'id');
  const state = new Map();
  if (st) {
    const G = Object.fromEntries((st.election.contestGroups || []).map(g => [g.id, tx(g.groupHeading)]));
    const status = st.election.isOfficialResults ? 'official' : 'unofficial';
    const src = src_(y, `Idaho Secretary of State results site, ${tx(st.election.name)}, statewide page${status === 'unofficial' ? ' (not yet marked official)' : ''}`, `${EV}id/elections/${eid}`);
    for (const it of st.ballotItems) {
      const group = G[it.contestGroupId] || '';
      const cc = it.crossCounties || [];
      const k = evContest(it, group, STATE_GROUPS.test(group) ? null : cc.join(', '), primary);
      evAdd(y, el, status, k, it, src);
      state.set(it.id, { it, k, cc, sum: new Map(), seen: 0 });
    }
  }
  for (const c of counties) {
    const j = evJson(eid, c.toLowerCase().replace(/ /g, '-') + '-county-id');
    if (!j) continue;
    const G = Object.fromEntries((j.election.contestGroups || []).map(g => [g.id, tx(g.groupHeading)]));
    const status = j.election.isOfficialResults ? 'official' : 'unofficial';
    const src = src_(y, `Idaho Secretary of State results site, ${tx(j.election.name)}, ${c} County page${status === 'unofficial' ? ' (not yet marked official)' : ''}`, `${EV}${c.toLowerCase().replace(/ /g, '-')}-county-id/elections/${eid}`);
    for (const it of j.ballotItems) {
      const p = it.parentId && state.get(it.parentId);
      if (p) { p.seen++; for (const o of it.summaryResults ? it.summaryResults.ballotOptions : []) p.sum.set(tx(o.name), (p.sum.get(tx(o.name)) || 0) + (o.voteCount || 0)); continue; }
      evAdd(y, el, status, evContest(it, G[it.contestGroupId] || '', `${c} County`, primary), it, src);
    }
  }
  // statewide page vs the sum of the county pages
  for (const { it, cc, sum, seen } of state.values()) {
    if (!seen) continue;
    const what = `${y} ${el} ${tx(it.name)}`;
    if (cc.length && seen !== cc.length) { checks.push({ what: `${what}: county pages carrying the contest`, ours: seen, official: cc.length }); continue; }
    for (const o of it.summaryResults ? it.summaryResults.ballotOptions : []) checks.push({ what: `${what}: ${tx(o.name)} (sum of county pages)`, ours: sum.get(tx(o.name)) || 0, official: o.voteCount || 0 });
  }
  return state;
}

// ---- 2026 primary canvass report: per contest a county table ending in "Contest Total"; checked against the results site
function canvass2026primary(state) {
  const url = 'https://archive.voteidaho.gov/results/2026/primary/canvass_report_2026_primary.pdf';
  src_(2026, 'Idaho Secretary of State, 2026 Primary Election canvass report', url);
  const byName = new Map([...state.values()].map(s => [tx(s.it.name), s.it]));
  const L = execFileSync('pdftotext', ['-raw', get(ST, url), '-'], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true }).split(/\r?\n/).map(s => s.trim());
  let title = null, heads = null;
  for (let i = 0; i < L.length; i++) {
    const t = L[i];
    if (t === 'Detailed Results by Contest') { title = L[i + 1]; heads = []; let j = i + 3; while (j < L.length && L[j] !== 'Over Votes') { if (!/^[A-Z]{3}$/.test(L[j])) heads.push(L[j]); j++; } i = j; continue; }
    const m = t.match(/^Contest Total ([\d,\s]+)$/);
    if (m && title) {
      const v = m[1].match(/\d{1,3}(?:,\d{3})*/g).map(num), it = byName.get(title);
      if (!it) { checks.push({ what: `2026 primary canvass contest "${title}" on the results site`, ours: 0, official: 1 }); title = null; continue; }
      const opts = it.summaryResults.ballotOptions;
      if (heads.length !== v.length - 4) { checks.push({ what: `2026 primary canvass ${title}: candidate columns read`, ours: heads.length, official: v.length - 4 }); title = null; continue; }
      heads.forEach((h, k) => { const o = opts.find(x => tx(x.name) === h); checks.push({ what: `2026 Primary Election ${title}: ${h} (canvass report)`, ours: o ? o.voteCount : 0, official: v[k] }); });
      title = null;
    }
  }
}

// ---- livevoterturnout.com results pages linked from voteidaho.gov/election-results/
function lvtLinks() {
  const out = [];
  for (const [u, n] of [['https://voteidaho.gov/election-results/', 'election-results.html'], ['https://voteidaho.gov/election-results/may-2025-election-results/', 'may-2025-election-results.html']]) {
    const h = fs.readFileSync(get(ST, u, 'voteidaho/' + n), 'utf8');
    for (const m of h.matchAll(/href="(https:\/\/www\.livevoterturnout\.com\/[^"]*?\/(\d+)\/en\/Index_(\d+)\.html)"[^>]*>([^<]*)</g)) if (m[2] !== '1' && !out.some(o => o.url === m[1])) out.push({ url: m[1], eid: m[3], county: clean(m[4]) });
  }
  return out;
}
const unent = s => s.replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
// statewide, federal, legislative and district/appellate/supreme judicial contests come from the state canvass files
const STATEWIDE_TITLE = /^(UNITED STATES|U\.?S\.? |PRESIDENT|GOVERNOR|LIEUTENANT GOVERNOR|SECRETARY OF STATE|STATE CONTROLLER|STATE TREASURER|ATTORNEY GENERAL|SUPERINTENDENT OF PUBLIC|STATE SENAT|STATE REPRESENTATIVE|LEGISLATIVE DISTRICT|JUSTICE|SUPREME COURT|APPELLATE|COURT OF APPEALS|.*JUDICIAL DISTRICT|DISTRICT JUDGE|IDAHO CONSTITUTIONAL|CONSTITUTIONAL AMENDMENT|SJR|HJR|PROPOSITION \d|ADVISORY)/i;
function lvt({ links, eids, y, el, primary = false, localOnly = false }) {
  const lv = new Map();
  for (const L of links.filter(l => eids.includes(l.eid))) {
    const f = get(ST, L.url, `lvt/${L.eid}/${L.url.split('/').slice(-3, -2)[0]}.html`);
    const h = fs.readFileSync(f, 'utf8');
    const title = clean(unent((h.match(/class="election-title">([^<]*)/) || [])[1] || ''));
    const src = src_(y, `${L.county} County results, ${title || el} (livevoterturnout.com, linked from voteidaho.gov)`, L.url);
    const groups = Object.fromEntries([...h.matchAll(/id="groupHeader_(\d+)" class="sr-only">Contest Group ([^<]*)</g)].map(m => [m[1], clean(unent(m[2]))]));
    const parts = h.split(/<div id="listid_\d+" /).slice(1);
    for (const p of parts) {
      const g = groups[(p.match(/^data-group="(\d+)"/) || [])[1]] || '';
      const rt = clean(unent((p.match(/class="race-title">([^<]*)</) || [])[1] || ''));
      if (!rt) continue;
      if (localOnly && STATEWIDE_TITLE.test(rt)) continue;
      const combine = /COMBINE RESULTS WITH/i.test(g) || /COMBINE RESULTS WITH/i.test(rt);
      const strip = s => clean(s.replace(/\(COMBINE RESULTS WITH[^)]*\)/ig, ''));
      const jur = combine ? strip(g) : `${L.county} County${g ? ' - ' + strip(g) : ''}`;
      const name = strip(rt);
      let pr = null, nm = name;
      const pm = name.match(/^(.*?)\s*-\s*(REPUBLICAN|DEMOCRATIC|CONSTITUTION|LIBERTARIAN)$/i);
      if (primary) { if (pm) { nm = pm[1]; pr = pm[2][0] + pm[2].slice(1).toLowerCase(); } else pr = 'nonpartisan'; }
      const rows = [...p.matchAll(/data-candidate="true" class="content-data">\s*<span[^>]*>([^<]*)<\/span>[\s\S]*?data-votes="true" class="content-data">([^<]*)</g)].map(m => [clean(unent(m[1])), num(m[2])]);
      const choices = rows.map(r => r[0]);
      const k = /MAGISTRATE/i.test(nm) ? { o: 'c', office: nm, d: null } : isMeasure(nm, choices) ? { o: 'b', office: 'LOCAL MEASURE', d: nm } : { o: 'k', office: nm, d: null };
      const mag = +((nm.match(/VOTE FOR (\w+)/i) || [])[1] || 0) || { TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 }[((nm.match(/VOTE FOR (\w+)/i) || [])[1] || '').toUpperCase()] || 1;
      if (primary && (k.o === 'b' || k.o === 'c')) pr = 'nonpartisan';
      for (const [n, v] of rows) {
        if (GENERIC_WI.test(n)) b.add({ y, el, ...k, jur, primary: pr, mag, name: n, votes: v, writein: true, src });
        else b.add({ y, el, ...k, jur, primary: pr, mag, sp: /unexpired|special/i.test(nm), name: n, party: pr && pr !== 'nonpartisan' ? pr : '', votes: v, src });
      }
      // the page's own vote-type breakdown per candidate (mail / early / election day ...), whose last figure is the total
      const pie = p.match(/\(function\(\) \{\s*(\[\[[\s\S]*?\]\]);/);
      if (pie) {
        const arr = [...pie[1].matchAll(/\['((?:[^'\\]|\\.)*)',([^\]]*)\]/g)].map(m => [clean(unent(m[1].replace(/\\'/g, "'"))), m[2].split(',').map(num)]);
        for (const [n, v] of rows) {
          const a = arr.find(x => x[0] === n);
          if (!a) { checks.push({ what: `${y} ${el} ${jur} ${nm}: ${n} in the page's vote-type table`, ours: 0, official: 1 }); continue; }
          const parts2 = a[1].slice(0, -1).reduce((s, x) => s + (x || 0), 0);
          checks.push({ what: `${y} ${el} ${jur} ${nm}: ${n} (vote types add up to the total)`, ours: parts2, official: a[1][a[1].length - 1] });
          checks.push({ what: `${y} ${el} ${jur} ${nm}: ${n} (shown total)`, ours: v, official: a[1][a[1].length - 1] });
        }
      }
      lv.set(`${jur}|${nm}`, true);
    }
  }
  return lv;
}

// ===== 2016-2022 canvass workbooks
const W = (y, p) => A + `ELECT/results/${y}/${p}`;
const pick = (files, re) => { const f = files.find(x => re.test(path.basename(x))); if (!f) throw new Error('no file ' + re); return f; };
{
  const G = '2016 General Election', P = '2016 Primary Election', PP = '2016 Presidential Primary';
  legislative({ y: 2016, el: G, file: get(ST, W(2016, 'General/16gen_leg_cnty.xlsx')), url: W(2016, 'General/16gen_leg_cnty.xlsx'), label: 'Idaho Secretary of State, 2016 General Election legislative canvass by county' });
  countyBook({ y: 2016, el: G, file: get(ST, W(2016, 'General/16Gen_stwd_cnty.xlsx')), url: W(2016, 'General/16Gen_stwd_cnty.xlsx'), label: 'Idaho Secretary of State, 2016 General Election statewide canvass by county' });
  countyBook({ y: 2016, el: PP, primary: true, file: get(ST, W(2016, 'PresidentialPrimary/16Pres_pri_stwd_cnty.xlsx')), url: W(2016, 'PresidentialPrimary/16Pres_pri_stwd_cnty.xlsx'), label: 'Idaho Secretary of State, 2016 Presidential Primary canvass by county' });
  countyBook({ y: 2016, el: P, primary: true, file: get(ST, W(2016, 'Primary/16Pri_stwd_cnty.xlsx')), url: W(2016, 'Primary/16Pri_stwd_cnty.xlsx'), label: 'Idaho Secretary of State, 2016 Primary Election statewide canvass by county' });
  legislative({ y: 2016, el: P, primary: true, file: get(ST, W(2016, 'Primary/16pri_leg_cnty.xlsx')), url: W(2016, 'Primary/16pri_leg_cnty.xlsx'), label: 'Idaho Secretary of State, 2016 Primary Election legislative canvass by county' });
}
{
  const G = '2018 General Election', P = '2018 Primary Election';
  legislative({ y: 2018, el: G, file: get(ST, W(2018, 'General/18Gen_leg_cnty.xls')), url: W(2018, 'General/18Gen_leg_cnty.xls'), label: 'Idaho Secretary of State, 2018 General Election legislative canvass by county' });
  countyBook({ y: 2018, el: G, file: get(ST, W(2018, 'General/18Gen_stwd_cnty.xls')), url: W(2018, 'General/18Gen_stwd_cnty.xls'), label: 'Idaho Secretary of State, 2018 General Election statewide canvass by county' });
  distJudge({ y: 2018, el: G, file: get(ST, W(2018, 'General/18Gen_dstjudg_dist.xls')), url: W(2018, 'General/18Gen_dstjudg_dist.xls'), label: 'Idaho Secretary of State, 2018 General Election district judge canvass by county' });
  countyBook({ y: 2018, el: P, primary: true, file: get(ST, W(2018, 'Primary/18pri_stwd_cnty.xls')), url: W(2018, 'Primary/18pri_stwd_cnty.xls'), label: 'Idaho Secretary of State, 2018 Primary Election statewide canvass by county' });
  legislative({ y: 2018, el: P, primary: true, file: get(ST, W(2018, 'Primary/18pri_leg_cnty.xls')), url: W(2018, 'Primary/18pri_leg_cnty.xls'), label: 'Idaho Secretary of State, 2018 Primary Election legislative canvass by county' });
  distJudge({ y: 2018, el: P, primary: true, file: get(ST, W(2018, 'Primary/18pri_dstjudg_dist.xls')), url: W(2018, 'Primary/18pri_dstjudg_dist.xls'), label: 'Idaho Secretary of State, 2018 Primary Election district judge canvass by county' });
}
{
  const Z = A + 'elections/data/results/2020/';
  const g = unzip(get(ST, Z + '2020_General_Canvass.zip')), lab = n => `Idaho Secretary of State, 2020 General Election canvass files (${n})`;
  legislative({ y: 2020, el: '2020 General Election', file: pick(g, /^20gen_leg_cnty\.xlsx$/i), url: Z + '2020_General_Canvass.zip', label: lab('20gen_leg_cnty.xlsx') });
  countyBook({ y: 2020, el: '2020 General Election', file: pick(g, /^20Gen_stwd_cnty\.xlsx$/i), url: Z + '2020_General_Canvass.zip', label: lab('20Gen_stwd_cnty.xlsx') });
  const pp = unzip(get(ST, Z + '2020_PresPrimary_Canvass.zip'));
  countyBook({ y: 2020, el: '2020 Presidential Primary', primary: true, file: pick(pp, /^20Pres_pri_stwd_cnty/i), url: Z + '2020_PresPrimary_Canvass.zip', label: 'Idaho Secretary of State, 2020 Presidential Primary canvass files (20Pres_pri_stwd_cnty)' });
  const p = unzip(get(ST, Z + '2020_Primary_Canvass.zip')), plab = n => `Idaho Secretary of State, 2020 Primary Election canvass files (${n})`;
  countyBook({ y: 2020, el: '2020 Primary Election', primary: true, file: pick(p, /^2020Pri_stwd_cnty/i), url: Z + '2020_Primary_Canvass.zip', label: plab('2020Pri_stwd_cnty') });
  legislative({ y: 2020, el: '2020 Primary Election', primary: true, file: pick(p, /^2020Pri_leg_cnty/i), url: Z + '2020_Primary_Canvass.zip', label: plab('2020Pri_leg_cnty') });
}
{
  const Z = A + 'elections/data/results/2022/';
  const g = unzip(get(ST, Z + '2022_General_Canvass.zip')), lab = n => `Idaho Secretary of State, 2022 General Election canvass files ('${n}')`;
  legislative({ y: 2022, el: '2022 General Election', file: pick(g, /^22 General Legislative - County\.xls$/i), url: Z + '2022_General_Canvass.zip', label: lab('22 General Legislative - County') });
  countyBook({ y: 2022, el: '2022 General Election', file: pick(g, /^22 General Statewide - County\.xlsx$/i), url: Z + '2022_General_Canvass.zip', label: lab('22 General Statewide - County') });
  distJudge({ y: 2022, el: '2022 General Election', file: pick(g, /^22 General Dist Judge - County\.xls$/i), url: Z + '2022_General_Canvass.zip', label: lab('22 General Dist Judge - County') });
  const p = unzip(get(ST, Z + '2022_Primary_Canvass.zip')), plab = n => `Idaho Secretary of State, 2022 Primary Election canvass files ('${n}')`;
  countyBook({ y: 2022, el: '2022 Primary Election', primary: true, file: pick(p, /^22 Primary Statewide - County\.xlsx$/i), url: Z + '2022_Primary_Canvass.zip', label: plab('22 Primary Statewide - County') });
  legislative({ y: 2022, el: '2022 Primary Election', primary: true, file: pick(p, /^22 Primary Legislative - County\.xls$/i), url: Z + '2022_Primary_Canvass.zip', label: plab('22 Primary Legislative - County') });
  distJudge({ y: 2022, el: '2022 Primary Election', primary: true, file: pick(p, /^22 Primary Dist Judge - County\.xls$/i), url: Z + '2022_Primary_Canvass.zip', label: plab('22 Primary Dist Judge - County') });
}
// ===== 2024
y2024general();
y2024primary();
// ===== 2025-2026: results.voteidaho.gov
const STAGE = +(process.env.ID_STAGE || 9);
if (STAGE >= 2) {
  ev({ y: 2026, eid: 'nov2026', el: '2026 General Election' });
}
if (STAGE >= 3) {
  canvass2026primary(ev({ y: 2026, eid: 'may2026', el: '2026 Primary Election', primary: true }));
}
if (STAGE >= 4) {
  ev({ y: 2025, eid: 'nov2025', el: '2025 November Consolidated Election' });
  ev({ y: 2025, eid: 'dec2025', el: '2025 December Special Election', counties: ['Bannock', 'Bonneville', 'Lemhi'] });
  const links = lvtLinks();
  const E = [
    { eids: ['115'], y: 2021, el: '2021 March Consolidated Election' }, { eids: ['116'], y: 2021, el: '2021 May Consolidated Election' },
    { eids: ['117'], y: 2021, el: '2021 August Consolidated Election' }, { eids: ['118'], y: 2021, el: '2021 November Consolidated Election' },
    { eids: ['122'], y: 2022, el: '2022 Primary Election', primary: true, localOnly: true }, { eids: ['123', '125'], y: 2022, el: '2022 August Consolidated Election' },
    { eids: ['124'], y: 2022, el: '2022 General Election', localOnly: true },
    { eids: ['126'], y: 2023, el: '2023 March Consolidated Election' }, { eids: ['127'], y: 2023, el: '2023 May Consolidated Election' },
    { eids: ['128'], y: 2023, el: '2023 August Consolidated Election' }, { eids: ['129'], y: 2023, el: '2023 November Consolidated Election' },
    { eids: ['132'], y: 2024, el: '2024 Primary Election', primary: true, localOnly: true }, { eids: ['135'], y: 2025, el: '2025 May Consolidated Election' },
  ];
  for (const e of E) lvt({ links, ...e });
}

if (process.env.ID_DEBUG) { const n = {}; for (const c of checks) { const k = c.what.split(/[:(]/)[0].split(' ').slice(0, 4).join(' '); n[k] = (n[k] || 0) + 1; } for (const [k, v] of Object.entries(n)) if (new RegExp(process.env.ID_DEBUG).test(k)) console.log(v, k); }
write(ST, { authority: 'Idaho Secretary of State, Elections Division', sources, contests: b.contests(), checks, notes });
