'use strict';
// State election results (legislature and statewide offices), 2016-2026 general elections, from the
// MIT Election Data and Science Lab's precinct returns on Harvard Dataverse (CC0), summed to candidate
// totals per contest and matched to the officeholders in state.json.
// Writes server/congress/data/state-elections.json (or $CONGRESS_OUT). Past years never change, so
// with --only=2026 the earlier years are kept from the existing file.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Readable } = require('stream');

const OUT = path.join(process.env.CONGRESS_OUT || path.join(__dirname, '../../server/congress/data'), 'state-elections.json');
const STATE_JSON = [process.env.CONGRESS_OUT, path.join(__dirname, '../../server/congress/data')].filter(Boolean).map(d => path.join(d, 'state.json')).find(f => fs.existsSync(f));
const DV = 'https://dataverse.harvard.edu';
// "Precinct-Level Returns YYYY by Individual State" (and the 2016 all-states state-offices file)
// 2018 and 2020 on Dataverse sit behind a guestbook form; 2018 is also on MEDSL's GitHub as zips. 2020 is not included.
const SETS = { 2016: 'doi:10.7910/DVN/GSZG1O', 2018: 'github:MEDSL/2018-elections-official/master/individual_states', 2022: 'doi:10.7910/DVN/UYQIEP', 2024: 'doi:10.7910/DVN/NYTPDU', 2026: 'doi:10.7910/DVN/MZDYO0' };
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean).map(Number);
const log = (...a) => console.log(new Date().toISOString(), '[state-elections]', ...a);
const UA = { 'User-Agent': 'VoteDash/1.0 (+https://votedash.net/about)' };

// which contests we keep: legislature, D.C. Council and Mayor, statewide executive offices
const NOT_EXEC = /RETENTION|JUDGE|JUSTICE|COURT|BALLOT|AMENDMENT|MEASURE|PROPOSITION|QUESTION|ISSUE|REFERENDUM|INITIATIVE|PRESIDENT|^US |U\.S\.|CONGRESS|DELEGATE TO|STRAIGHT|PARTY|CONSTITUTIONAL CONVENTION|BOND|LEVY|RECALL|SCHOOL BOARD|DISTRICT ATTORNEY|SHERIFF|COUNTY|CITY|TOWN|CLERK OF|SOIL|WATER|HOSPITAL|PUBLIC POWER|REGENT|TRUSTEE|UNIVERSITY|COMMUNITY COLLEGE/;
// statewide executive offices by name; local races also show up with a blank district
const EXEC = /^(GOVERNOR|LIEUTENANT GOVERNOR|(STATE )?(ATTORNEY GENERAL|SECRETARY OF STATE|TREASURER|AUDITOR|COMPTROLLER|CONTROLLER)|AUDITOR OF (ACCOUNTS|PUBLIC ACCOUNTS|STATE)|COMPTROLLER (GENERAL|OF PUBLIC ACCOUNTS)|(STATE )?SUPERINTENDENT OF (PUBLIC INSTRUCTION|EDUCATION|SCHOOLS)|COMMISSIONER OF (AGRICULTURE|LABOR|INSURANCE|PUBLIC LANDS|SCHOOL AND PUBLIC LANDS|AGRICULTURE AND INDUSTRIES|STATE LANDS)|(STATE )?(INSURANCE|LAND|LABOR|AGRICULTURE) COMMISSIONER|CORPORATION COMMISSIONER|RAILROAD COMMISSIONER|MINE INSPECTOR|CHIEF FINANCIAL OFFICER|AGRICULTURE COMMISSIONER)$/;
function kind(office, district, st, local) {
  if (st === 'DC') return /COUNCIL/.test(office) ? 'j' : /^MAYOR/.test(office) ? 'x' : null;
  if (/^STATE (HOUSE|ASSEMBLY|REPRESENTATIVE)/.test(office) || office === 'STATE HOUSE OF DELEGATES') return 'l';
  if (/^STATE SENAT/.test(office)) return st === 'NE' ? 'j' : 'u';
  if (st === 'PR' && /REPRESENTA/.test(office)) return 'l';
  if (/STATEWIDE|^$/.test(district) && EXEC.test(office) && !NOT_EXEC.test(office) && !/ - |STATE'S ATTORNEY|COUNTY|PARISH|CITY|TOWN|VILLAGE|BOROUGH/.test(office) && local !== 'LOCAL') return 'x';
  return null;
}
// "7th Hampden", "Seventh Hampden" and "007 HAMPDEN" are one district
const ORD = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH', 'NINTH', 'TENTH', 'ELEVENTH', 'TWELFTH', 'THIRTEENTH', 'FOURTEENTH', 'FIFTEENTH', 'SIXTEENTH', 'SEVENTEENTH', 'EIGHTEENTH', 'NINETEENTH', 'TWENTIETH'];
const TENS = { TWENTY: 20, THIRTY: 30, FORTY: 40 };
function normDist(d) {
  const t = String(d || '').toUpperCase().replace(/DISTRICT|DIST\.?/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean), out = [];
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (TENS[w] && ORD.includes(t[i + 1])) { out.push(String(TENS[w] + ORD.indexOf(t[i + 1]) + 1)); i++; continue; }
    if (/^(TWENTIETH|THIRTIETH|FORTIETH)$/.test(w)) { out.push(w[0] === 'T' && w[1] === 'W' ? '20' : w[1] === 'H' ? '30' : '40'); continue; }
    const o = ORD.indexOf(w); if (o >= 0) { out.push(String(o + 1)); continue; }
    const m = w.match(/^0*(\d+)(ST|ND|RD|TH)?$/); out.push(m ? m[1] : w);
  }
  return out.join(' ');
}
const SKIP_CAND = /^(UNDERVOTES?|OVERVOTES?|BLANK|BLANKS|OVER VOTES|UNDER VOTES|TOTAL VOTES|REGISTERED VOTERS|BALLOTS CAST|SPOILED|VOID|NONE OF THESE CANDIDATES|)$/;

const partyOf = p => { p = String(p).toUpperCase(); return /DEM/.test(p) ? 'DEMOCRAT' : /REPUB/.test(p) ? 'REPUBLICAN' : /LIBERT/.test(p) ? 'LIBERTARIAN' : /GREEN/.test(p) ? 'GREEN' : /NONPARTISAN/.test(p) ? 'NONPARTISAN' : !p || p === 'NA' ? '' : /IND/.test(p) ? 'INDEPENDENT' : 'OTHER'; };
function splitCsv(l, sep) {
  if (sep === '\t') return l.split('\t').map(s => s.replace(/^"|"$/g, ''));
  if (l.indexOf('"') < 0) return l.split(',');
  const out = []; let cur = '', q = false;
  for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; }
  out.push(cur); return out;
}

// contests: key -> { y, st, o, office, d, sp, mag, c: Map(candidate|party -> votes), w: writein votes }
const contests = new Map();
function add(r) {
  const st = (r.state_po || r.state_postal || '').toUpperCase(); if (!st) return;
  const office = (r.office || '').toUpperCase().trim(), district = (r.district || '').toUpperCase().trim();
  const stage = (r.stage || 'GEN').toUpperCase(); if (stage !== 'GEN' && stage !== 'RUNOFF') return;
  const o = kind(office, district, st, (r.dataverse || '').toUpperCase()); if (!o) return;
  const cand = (r.candidate || '').toUpperCase().trim(); if (SKIP_CAND.test(cand)) return;
  const votes = Number(r.votes); if (!(votes > 0)) return;
  const y = Number(r.year), sp = String(r.special).toUpperCase() === 'TRUE';
  const key = `${y}|${st}|${office}|${o === 'x' ? '' : normDist(district)}|${sp ? 1 : 0}|${stage}`;
  let c = contests.get(key);
  if (!c) contests.set(key, c = { y, st, o, office, d: o === 'x' ? null : normDist(district), sp, stage, mag: Number(r.magnitude) || 1, c: new Map(), w: 0 });
  if (/^(ALL OTHERS|SCATTERING|SCATTERED|WRITE-?INS?|\[WRITE-IN\]|OTHER WRITE-?INS?|WRITE IN|MISC\.?|MISCELLANEOUS)$/.test(cand) || String(r.writein).toUpperCase() === 'TRUE' && /WRITE|SCATTER/.test(cand)) { c.w += votes; return; }
  const party = partyOf(r.party_simplified || r.party || '');
  const k = cand + '|' + party; c.c.set(k, (c.c.get(k) || 0) + votes);
}

async function stream(url, label) {
  for (let i = 1; i <= 3; i++) {
    try {
      const t = Date.now();
      const res = await fetch(url, { headers: UA }); if (!res.ok) throw new Error('HTTP ' + res.status);
      const input = /\.zip$/i.test(url) ? unzipFirstCsv(Buffer.from(await res.arrayBuffer())) : Readable.fromWeb(res.body);
      const rl = readline.createInterface({ input, crlfDelay: Infinity });
      let head = null, sep = ',', n = 0;
      for await (const line of rl) {
        if (!head) { sep = line.includes('\t') && !line.includes(',') ? '\t' : ','; head = splitCsv(line, sep).map(h => h.trim().toLowerCase()); continue; }
        // cheap pre-filter on the raw line before parsing
        if (!/STATE|GOVERNOR|ATTORNEY|SECRETARY|TREASURER|AUDITOR|COMPTROLLER|CONTROLLER|COMMISSIONER|SUPERINTENDENT|COUNCIL|MAYOR|LIEUTENANT|REPRESENTA/i.test(line)) continue;
        const f = splitCsv(line, sep), r = {};
        for (let k = 0; k < head.length; k++) r[head[k]] = f[k];
        add(r); n++;
      }
      log(label, n, 'rows kept', Math.round((Date.now() - t) / 1000) + 's');
      return;
    } catch (e) { if (i === 3) throw new Error(`${label}: ${e.message}`); log(label, 'retry', e.message); await new Promise(r => setTimeout(r, 5000 * i)); }
  }
}

// the first .csv in a zip, as a stream (central directory, then the entry's deflated bytes)
function unzipFirstCsv(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  let p = buf.readUInt32LE(e + 16); const n = buf.readUInt16LE(e + 10);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen); p += 46 + nlen + xlen + clen;
    if (!/\.csv$/i.test(name) || /__MACOSX/.test(name)) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), data = buf.subarray(start, start + csize);
    const src = Readable.from([data]);
    return method === 0 ? src : src.pipe(require('zlib').createInflateRaw());
  }
  throw new Error('no csv in zip');
}

async function parquet(url, label) {
  const { parquetReadObjects } = await import('hyparquet');
  const buf = await (await fetch(url, { headers: UA })).arrayBuffer();
  const rows = await parquetReadObjects({ file: buf });
  for (const r of rows) add(Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), typeof v === 'bigint' ? Number(v) : v])));
  log(label, rows.length, 'rows');
}

async function files(doi) {
  if (doi.startsWith('github:')) { const [, repo, ref, dir] = doi.match(/^github:([^/]+\/[^/]+)\/([^/]+)\/(.+)$/); const l = await (await fetch(`https://api.github.com/repos/${repo}/contents/${dir}?ref=${ref}`, { headers: UA })).json(); return l.filter(f => /\.zip$/i.test(f.name)).map(f => ({ url: f.download_url, name: f.name })); }
  const j = await (await fetch(`${DV}/api/datasets/:persistentId/?persistentId=${doi}`, { headers: UA })).json();
  return j.data.latestVersion.files.map(f => ({ id: f.dataFile.id, name: f.dataFile.originalFileName || f.dataFile.filename })).filter(f => /\.(csv|tab|parquet)$/i.test(f.name));
}

const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } })); };

// ---------- matching candidates to officeholders ----------
const norm = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();
const NICK = { BILL: 'WILLIAM', BOB: 'ROBERT', ROB: 'ROBERT', JIM: 'JAMES', JIMMY: 'JAMES', MIKE: 'MICHAEL', TOM: 'THOMAS', DAN: 'DANIEL', DAVE: 'DAVID', JOE: 'JOSEPH', CHRIS: 'CHRISTOPHER', MATT: 'MATTHEW', TONY: 'ANTHONY', RICK: 'RICHARD', DICK: 'RICHARD', RICH: 'RICHARD', STEVE: 'STEVEN', KATE: 'KATHERINE', KATIE: 'KATHERINE', LIZ: 'ELIZABETH', BETH: 'ELIZABETH', SUE: 'SUSAN', JEFF: 'JEFFREY', GREG: 'GREGORY', BEN: 'BENJAMIN', SAM: 'SAMUEL', ED: 'EDWARD', TED: 'EDWARD', ANDY: 'ANDREW', DREW: 'ANDREW', NICK: 'NICHOLAS', PAT: 'PATRICK', TIM: 'TIMOTHY', KEN: 'KENNETH', RON: 'RONALD', DON: 'DONALD', LARRY: 'LAWRENCE', JERRY: 'GERALD', CHUCK: 'CHARLES', CHARLIE: 'CHARLES', HANK: 'HENRY', JACK: 'JOHN', JON: 'JONATHAN', ALEX: 'ALEXANDER', DEB: 'DEBORAH', DEBBIE: 'DEBORAH', PEGGY: 'MARGARET', MAGGIE: 'MARGARET', JENNY: 'JENNIFER', JEN: 'JENNIFER', TERRY: 'TERRENCE', FRED: 'FREDERICK', DOUG: 'DOUGLAS', PHIL: 'PHILIP', RAY: 'RAYMOND', WILL: 'WILLIAM', BILLY: 'WILLIAM' };
const firstOk = (a, b) => !a || !b || a === b || a[0] === b[0] && (a.length === 1 || b.length === 1) || NICK[a] === b || NICK[b] === a || NICK[a] && NICK[a] === NICK[b] || a.startsWith(b) || b.startsWith(a);
const OFFICE_OF = { governor: /^GOVERNOR$/, lt_governor: /LIEUTENANT GOVERNOR/, 'attorney general': /ATTORNEY GENERAL/, 'secretary of state': /SECRETARY OF STATE/, treasurer: /TREASURER/, auditor: /AUDITOR/ };

(async () => {
  const t0 = Date.now();
  let prev = null; try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch {}
  const years = Object.keys(SETS).map(Number).filter(y => !ONLY.length || ONLY.includes(y));
  const jobs = [];
  for (const y of years) for (const f of await files(SETS[y])) jobs.push({ y, ...f });
  log(jobs.length, 'files for', years.join(', '));
  await pool(jobs, 5, async j => { const url = j.url || `${DV}/api/access/datafile/${j.id}${/\.parquet$/i.test(j.name) ? '' : '?format=original'}`; if (/\.parquet$/i.test(j.name)) await parquet(url, j.name); else await stream(url, j.name); });

  // contests -> races with candidates ranked, winners = top `mag` (multi-member districts)
  const races = {};
  for (const c of contests.values()) {
    const cands = [...c.c].map(([k, v]) => { const [n, p] = k.split('|'); return [n, p, v]; }).sort((a, b) => b[2] - a[2]);
    if (!cands.length) continue;
    const tot = cands.reduce((a, x) => a + x[2], 0) + c.w;
    const race = { y: c.y, o: c.o, office: c.office, d: c.d, sp: c.sp || undefined, runoff: c.stage === 'RUNOFF' || undefined, mag: c.mag > 1 ? c.mag : undefined, tot, w: c.w || undefined, c: cands.map((x, i) => [x[0], x[1], x[2], i < c.mag ? 1 : 0]) };
    (races[c.st] ||= []).push(race);
  }
  // keep earlier years from the existing file when only some years were rebuilt
  if (prev && ONLY.length) for (const [st, list] of Object.entries(prev.races)) for (const r of list) if (!years.includes(r.y)) (races[st] ||= []).push(r);
  for (const list of Object.values(races)) list.sort((a, b) => b.y - a.y || a.o.localeCompare(b.o) || String(a.d).localeCompare(String(b.d), 'en', { numeric: true }));

  // officeholders: candidate whose last name matches and first name agrees, same state, an office they have held
  const people = JSON.parse(fs.readFileSync(STATE_JSON, 'utf8')).people;
  const byPerson = {}; let matched = 0;
  for (const p of people) {
    const list = races[p.state]; if (!list) continue;
    const last = norm(p.last || p.name.split(' ').pop()), first = norm(p.first || p.name.split(' ')[0]).split(' ')[0];
    const roles = new Set((p.terms || []).map(t => t.type).concat(p.role));
    const dists = new Set((p.terms || []).map(t => normDist(t.district)).concat(normDist(p.district)).filter(Boolean));
    const want = r => r.o === 'x' ? (p.kind === 'exec' ? (OFFICE_OF[p.role] ? OFFICE_OF[p.role].test(r.office) : true) : roles.has('governor') && /^GOVERNOR$/.test(r.office)) : (r.o === 'u' && roles.has('upper')) || (r.o === 'l' && roles.has('lower')) || (r.o === 'j' && (roles.has('legislature') || roles.has('upper')));
    const hits = [];
    list.forEach((r, i) => {
      if (!want(r)) return;
      const inDist = r.d && dists.has(r.d);
      const ci = r.c.findIndex(([n]) => { const t = norm(n).split(' '); return t.includes(last) || norm(n).includes(' ' + last) || norm(n).endsWith(last) ? inDist || firstOk(t[0], first) : false; });
      if (ci >= 0) hits.push([i, ci]);
    });
    if (hits.length) { byPerson[p.id] = hits.map(([i, ci]) => [i, ci]); matched++; }
  }
  const out = { built: new Date().toISOString(), source: 'MIT Election Data and Science Lab, precinct-level returns (Harvard Dataverse, CC0)', years: [...new Set(Object.values(races).flat().map(r => r.y))].sort(), races, byPerson };
  fs.writeFileSync(OUT + '.part', JSON.stringify(out)); fs.renameSync(OUT + '.part', OUT);
  const n = Object.values(races).reduce((a, l) => a + l.length, 0);
  log('done', n, 'races in', Object.keys(races).length, 'states;', matched, 'of', people.length, 'officeholders matched', Math.round((Date.now() - t0) / 1000) + 's', Math.round(fs.statSync(OUT).size / 1048576) + 'MB');
})().catch(e => { console.error(e); process.exit(1); });
