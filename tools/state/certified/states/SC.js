'use strict';
// South Carolina: State Election Commission, Clarity ENR (enr-scvotes.org) detail XML for every election the SEC
// publishes there, 2016 on: statewide generals, statewide primaries, runoffs, presidential preference primaries,
// general-election runoffs, special elections (any date), the coordinated odd-year municipal election days, and the
// county-run municipal elections hosted on the SEC's county ENR pages.
// Every election is read at the state level and in each participating county's own ENR page: a contest reported at the
// state level is taken from the state file (summed from its county rows); a contest that only a county reports (county
// council, school board, municipal, local questions) is taken from that county's file (summed from its precinct rows).
// Every candidate line is checked against the totalVotes the same official file states for it.
// Recounts are separate SEC elections; a recounted contest is taken from the recount file (which replaces the canvass
// figures for that contest) and checked the same way.
//
// Election ids: the SEC's own results pages (scvotes.gov/elections-statistics/election-results/ and the Special
// Elections category) link each election's ENR page; ENR ids the SEC did not link from a page that still exists were
// found in the public web archive's index of enr-scvotes.org/SC/ pages (the index only; every figure is read from the
// SEC's ENR server).
const fs = require('fs');
const path = require('path');
const { RAW, unzip, num, builder, write } = require('../lib');
const ST = 'SC';
const ENR = 'https://www.enr-scvotes.org/SC/';
const DIR = path.join(RAW, ST, 'enr');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' };

// statewide (state-level) ENR elections
const STATE_IDS = [59148, 59277, 62359, 62748, 62799, 64658, 68145, 68939, 69738, 69901, 75708, 76290, 76440, 76583, 76746, 92124,
  94538, 94587, 95302, 95376, 95928, 95990, 96549, 100517, 102737, 103402, 104192, 104240, 104404, 104764, 104814, 106502, 107183,
  111125, 111639, 111962, 112126, 112370, 114079, 114143, 115138, 115187, 115243, 115412, 116259, 116307, 118267, 118324, 118372,
  118520, 118959, 119080, 119283, 119333, 119388, 119441, 119816, 120195, 120699, 121614, 121977, 122026, 122103, 122436, 122917,
  122966, 123024, 123437, 123486, 123564, 123663, 124299, 124359, 124705, 124946, 125168, 125453, 125770, 125820, 125869, 126294,
  126666, 126718, 127017, 127179, 127227, 127300, 127592, 127640];
// county-level ENR elections (county-run municipal and special elections, and county pages of the statewide elections,
// which are skipped when already read as part of their statewide election)
const COUNTY_IDS = ['Abbeville/59149', 'Aiken/59150', 'Anderson/59152', 'Bamberg/59153', 'Beaufort/59155', 'Berkeley/59156', 'Calhoun/59157', 'Charleston/59158', 'Chesterfield/59161', 'Colleton/59163', 'Dorchester/59166', 'Edgefield/59167', 'Fairfield/59168', 'Georgetown/59170', 'Greenville/59171', 'Greenwood/59172', 'Hampton/59173', 'Horry/59174', 'Jasper/59175', 'Lancaster/59177', 'Laurens/59178', 'Lexington/59180', 'McCormick/59183', 'Newberry/59184', 'Oconee/59185', 'Orangeburg/59186', 'Pickens/59187', 'Richland/59188', 'Spartanburg/59190', 'Sumter/59191', 'York/59194', 'Allendale/59280', 'Anderson/59281', 'Beaufort/59284', 'Charleston/59287', 'Chester/59289', 'Edgefield/59296', 'Fairfield/59297', 'Florence/59298', 'Greenwood/59301', 'Horry/59303', 'Kershaw/59305', 'Laurens/59307', 'Orangeburg/59315', 'Pickens/59316', 'Richland/59317', 'York/59323', 'Abbeville/62360', 'Anderson/62363', 'Beaufort/62366', 'Calhoun/62368', 'Charleston/62369', 'Chester/62371', 'Clarendon/62373', 'Dorchester/62377', 'Georgetown/62381', 'Greenville/62382', 'Greenwood/62383', 'Horry/62385', 'Jasper/62386', 'Lancaster/62388', 'Laurens/62389', 'Lee/62390', 'Lexington/62391', 'Marion/62392', 'Pickens/62398', 'Richland/62399', 'Spartanburg/62401', 'Sumter/62402', 'York/62405', 'Beaufort/62755', 'Lexington/62780', 'Anderson/62803', 'Beaufort/62806', 'Charleston/62809', 'Colleton/62814', 'Dorchester/62817', 'Greenville/62822', 'Hampton/62824', 'Jasper/62826', 'Lexington/62831', 'Pickens/62838', 'Spartanburg/62841', 'York/62845', 'Abbeville/64659', 'Aiken/64660', 'Anderson/64662', 'Barnwell/64664', 'Beaufort/64665', 'Berkeley/64666', 'Calhoun/64667', 'Charleston/64668', 'Colleton/64673', 'Darlington/64674', 'Dorchester/64676', 'Fairfield/64678', 'Florence/64679', 'Georgetown/64680', 'Greenville/64681', 'Greenwood/64682', 'Horry/64684', 'Kershaw/64686', 'Lancaster/64687', 'Laurens/64688', 'Lee/64689', 'Lexington/64690', 'Marion/64691', 'Newberry/64694', 'Oconee/64695', 'Orangeburg/64696', 'Pickens/64697', 'Richland/64698', 'Spartanburg/64700', 'Sumter/64701', 'Union/64702', 'York/64704', 'Chester/68157', 'Spartanburg/68187', 'York/68191', 'York/68985', 'York/69784', 'York/69947', 'Aiken/75710', 'Allendale/75711', 'Beaufort/75715', 'Berkeley/75716', 'Charleston/75718', 'Darlington/75724', 'Dillon/75725', 'Dorchester/75726', 'Georgetown/75730', 'Greenville/75731', 'Horry/75734', 'Lexington/75740', 'York/75754', 'Aiken/76442', 'Charleston/76450', 'Greenville/76463', 'Laurens/76470', 'Pickens/76479', 'York/76486', 'Abbeville/92125', 'Aiken/92126', 'Beaufort/92131', 'Berkeley/92132', 'Charleston/92134', 'Chesterfield/92137', 'Clarendon/92138', 'Dillon/92141', 'Dorchester/92142', 'Greenville/92147', 'Greenwood/92148', 'Hampton/92149', 'Horry/92150', 'Jasper/92151', 'Marion/92157', 'Marlboro/92158', 'McCormick/92159', 'Pickens/92163', 'Sumter/92167', 'Williamsburg/92169', 'York/92170', 'Aiken/96342', 'Aiken/96934', 'Beaufort/100524', 'Charleston/100527', 'Greenville/100540', 'Lexington/100549', 'York/100563', 'Abbeville/103403', 'Aiken/103404', 'Allendale/103405', 'Anderson/103406', 'Bamberg/103407', 'Barnwell/103408', 'Beaufort/103409', 'Berkeley/103410', 'Calhoun/103411', 'Charleston/103412', 'Cherokee/103413', 'Chester/103414', 'Chesterfield/103415', 'Clarendon/103416', 'Colleton/103417', 'Darlington/103418', 'Dillon/103419', 'Dorchester/103420', 'Edgefield/103421', 'Fairfield/103422', 'Florence/103423', 'Georgetown/103424', 'Greenville/103425', 'Greenwood/103426', 'Hampton/103427', 'Horry/103428', 'Jasper/103429', 'Kershaw/103430', 'Lancaster/103431', 'Laurens/103432', 'Lee/103433', 'Lexington/103434', 'Marion/103435', 'Marlboro/103436', 'McCormick/103437', 'Newberry/103438', 'Oconee/103439', 'Orangeburg/103440', 'Pickens/103441', 'Richland/103442', 'Saluda/103443', 'Spartanburg/103444', 'Sumter/103445', 'Union/103446', 'Williamsburg/103447', 'York/103448', 'York/104238', 'York/104286', 'Aiken/106504', 'Beaufort/106509', 'Berkeley/106510', 'Charleston/106512', 'Cherokee/106513', 'Chester/106514', 'Darlington/106518', 'Dorchester/106520', 'Greenville/106525', 'Greenwood/106526', 'Horry/106528', 'Jasper/106529', 'Kershaw/106530', 'Lancaster/106531', 'Lexington/106534', 'Marlboro/106536', 'Newberry/106538', 'Orangeburg/106540', 'Pickens/106541', 'Richland/106542', 'Spartanburg/106544', 'Sumter/106545', 'Union/106546', 'York/106548', 'Dorchester/107201', 'Beaufort/111132', 'Berkeley/111133', 'Charleston/111135', 'Lexington/111157', 'Pickens/111164', 'Richland/111165', 'Spartanburg/111167', 'York/111171', 'Aiken/111283', 'Georgetown/111303', 'Greenville/111304', 'Aiken/111331', 'Charleston/111649', 'Colleton/111654', 'Darlington/111655', 'Greenville/111662', 'Lexington/111671', 'Spartanburg/111681', 'Greenville/112345', 'Greenville/114054', 'Aiken/114145', 'Calhoun/114152', 'Charleston/114153', 'Florence/114164', 'Greenville/114166', 'Horry/114169', 'Laurens/114173', 'Pickens/114182', 'York/114189', 'Charleston/115197', 'Horry/115213', 'York/115233', 'Abbeville/115413', 'Aiken/115414', 'Allendale/115415', 'Anderson/115416', 'Bamberg/115417', 'Barnwell/115418', 'Beaufort/115419', 'Berkeley/115420', 'Calhoun/115421', 'Charleston/115422', 'Cherokee/115423', 'Chester/115424', 'Chesterfield/115425', 'Clarendon/115426', 'Colleton/115427', 'Darlington/115428', 'Dillon/115429', 'Dorchester/115430', 'Edgefield/115431', 'Fairfield/115432', 'Florence/115433', 'Georgetown/115434', 'Greenville/115435', 'Greenwood/115436', 'Hampton/115437', 'Horry/115438', 'Jasper/115439', 'Kershaw/115440', 'Lancaster/115441', 'Laurens/115442', 'Lee/115443', 'Lexington/115444', 'Marion/115445', 'Marlboro/115446', 'McCormick/115447', 'Newberry/115448', 'Oconee/115449', 'Orangeburg/115450', 'Pickens/115451', 'Richland/115452', 'Saluda/115453', 'Spartanburg/115454', 'Sumter/115455', 'Union/115456', 'Williamsburg/115457', 'York/115458', 'York/116305', 'Beaufort/118379', 'Berkeley/118380', 'Charleston/118382', 'Chester/118384', 'Florence/118393', 'Lancaster/118401', 'Lexington/118404', 'York/118418', 'Aiken/118423', 'Horry/118605', 'Greenville/118658', 'Newberry/118824', 'Berkeley/119088', 'Charleston/119090', 'Charleston/119138', 'Pickens/119215', 'Pickens/119263', 'Spartanburg/119325', 'Abbeville/119817', 'Aiken/119818', 'Allendale/119819', 'Anderson/119820', 'Bamberg/119821', 'Barnwell/119822', 'Beaufort/119823', 'Berkeley/119824', 'Calhoun/119825', 'Charleston/119826', 'Cherokee/119827', 'Chester/119828', 'Chesterfield/119829', 'Clarendon/119830', 'Colleton/119831', 'Darlington/119832', 'Dillon/119833', 'Dorchester/119834', 'Edgefield/119835', 'Fairfield/119836', 'Florence/119837', 'Georgetown/119838', 'Greenville/119839', 'Greenwood/119840', 'Hampton/119841', 'Horry/119842', 'Jasper/119843', 'Kershaw/119844', 'Lancaster/119845', 'Laurens/119846', 'Lee/119847', 'Lexington/119848', 'Marion/119849', 'Marlboro/119850', 'McCormick/119851', 'Newberry/119852', 'Oconee/119853', 'Orangeburg/119854', 'Pickens/119855', 'Richland/119856', 'Saluda/119857', 'Spartanburg/119858', 'Sumter/119859', 'Union/119860', 'Williamsburg/119861', 'York/119862', 'Aiken/121616', 'Beaufort/121621', 'Dorchester/121632', 'Horry/121640', 'Jasper/121641', 'Laurens/121644', 'York/121660', 'Charleston/122036', 'Spartanburg/122068', 'York/122072', 'Aiken/122438', 'Anderson/122440', 'Bamberg/122441', 'Barnwell/122442', 'Beaufort/122443', 'Berkeley/122444', 'Charleston/122446', 'Darlington/122452', 'Dillon/122453', 'Dorchester/122454', 'Georgetown/122458', 'Greenville/122459', 'Greenwood/122460', 'Horry/122462', 'Jasper/122463', 'Kershaw/122464', 'Lancaster/122465', 'Laurens/122466', 'Lee/122467', 'Lexington/122468', 'Marlboro/122470', 'Oconee/122473', 'Richland/122476', 'Saluda/122477', 'Sumter/122479', 'Union/122480', 'Williamsburg/122481', 'York/122482', 'Greenwood/122990', 'Aiken/124361', 'Beaufort/124366', 'Charleston/124369', 'Horry/124385', 'Lancaster/124388', 'Spartanburg/124401', 'York/124405', 'Aiken/124756', 'Charleston/124812', 'Greenville/124921', 'Greenville/125018', 'Greenville/125066', 'Greenville/125114', 'Horry/125253', 'Georgetown/125330', 'York/125402', 'Richland/125493', 'Greenville/125625', 'Lexington/125802', 'Beaufort/126301', 'Charleston/126304', 'Horry/126320', 'Beaufort/126725', 'Beaufort/127024', 'Laurens/127047', 'Anderson/127183', 'York/127225', 'Beaufort/127307', 'Berkeley/127308', 'Dillon/127317', 'Florence/127321', 'Georgetown/127322', 'Marion/127333', 'Newberry/127336'];

const attr = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>') : null; };
const tag = (s, t) => { const m = s.match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1].trim() : null; };

// The ENR server sits behind an AWS WAF rate rule: once it answers with a challenge (HTTP 202, x-amzn-waf-action) every
// further download stops (never worked around); what is missing is listed in scratchpad/certified/need/SC.json.
let WAF = false;
async function fetchText(url) {
  if (WAF) throw new Error('WAF');
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.headers.get('x-amzn-waf-action') || r.status === 202) { WAF = true; throw new Error('WAF'); }
      return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
    } catch (e) { if (e.message === 'WAF' || i > 4) throw e; await new Promise(s => setTimeout(s, 3000 * (i + 1))); }
  }
}
// one ENR election (path "62359" or "Greenville/124921"), cached in RAW/SC/enr/{path}/: ver.txt, detail.xml, counties.json
async function election(p) {
  const d = path.join(DIR, p); fs.mkdirSync(d, { recursive: true });
  const vf = path.join(d, 'ver.txt');
  if (!fs.existsSync(vf)) {
    let r; try { r = await fetchText(`${ENR}${p}/current_ver.txt`); } catch (e) { if (e.message === 'WAF') return { p, blocked: true }; throw e; }
    const v = r.body.toString().trim(); if (r.status === 200 || r.status === 404) fs.writeFileSync(vf, /^\d+$/.test(v) ? v : ''); else return { p, missing: r.status };
  }
  const ver = fs.readFileSync(vf, 'utf8').trim(); if (!ver) return null;
  const zf = path.join(d, 'detailxml.zip');
  try {
    if (!fs.existsSync(zf)) { const r = await fetchText(`${ENR}${p}/${ver}/reports/detailxml.zip`); if (r.status !== 200) return { p, ver, missing: r.status }; fs.writeFileSync(zf, r.body); }
  } catch (e) { if (e.message === 'WAF') return { p, ver, blocked: true }; throw e; }
  const cf = path.join(d, 'counties.json');
  try {
  if (!fs.existsSync(cf) && !p.includes('/')) {
    let list = [];
    let r = await fetchText(`${ENR}${p}/${ver}/json/en/electionsettings.json`);
    if (r.status === 200) list = ((JSON.parse(r.body.toString()).settings.electiondetails || {}).participatingcounties || []).map(s => s.split('|')).map(x => `${x[0]}/${x[1]}`);
    else if (!p.includes('/')) { r = await fetchText(`${ENR}${p}/${ver}/en/select-county.html`); if (r.status === 200) list = [...r.body.toString().matchAll(/value="\/([A-Za-z]+)\/(\d+)\/index\.html"/g)].map(m => `${m[1]}/${m[2]}`); }
    fs.writeFileSync(cf, JSON.stringify(list));
  }
  } catch (e) { if (e.message !== 'WAF') throw e; }
  return { p, ver, url: `${ENR}${p}/${ver}/reports/detailxml.zip`, zip: zf, counties: fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : [] };
}
async function many(items, n, fn) { const out = []; let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } })); return out; }

// contests of one detail.xml
function parse(file) {
  const t = fs.readFileSync(file, 'utf8');
  const head = t.slice(0, t.indexOf('<Contest ') > 0 ? t.indexOf('<Contest ') : 2000);
  const out = [];
  for (const blk of t.split('<Contest ').slice(1)) {
    const text = attr(blk, 'text').replace(/\s+/g, ' ').trim();
    const lines = blk.split('<Choice ').slice(1).map(ch => {
      const raw = attr(ch, 'text').replace(/\s+/g, ' ').trim(), party = (attr(ch, 'party') || '').trim();
      const name = party ? raw.replace(new RegExp(`^${party.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`), '') : raw;
      // a county file has precinct rows (<Precinct votes>), a state file county rows (<County votes>), each under every vote type
      const rows = [...ch.matchAll(/<(?:County|Precinct) name="[^"]*" votes="(\d+)"/g)];
      const types = (ch.match(/<VoteType /g) || []).length || 1;
      // county/precinct rows appear once per vote type; the vote types are the breakdown, so sum all of them
      return { name, party, sum: rows.reduce((a, m) => a + Number(m[1]), 0), stated: num(attr(ch, 'totalVotes')), types };
    });
    const pc = (blk.match(/<ParticipatingCounties>([\s\S]*?)<\/ParticipatingCounties>/) || [])[1] || '';
    out.push({ text, mag: Number(attr(blk, 'voteFor')) || 1, question: attr(blk, 'isQuestion') === 'true', lines, counties: [...pc.matchAll(/<County name="([^"]+)"/g)].map(m => m[1]) });
  }
  return { name: tag(head, 'ElectionName'), date: tag(head, 'ElectionDate'), region: tag(head, 'Region'), contests: out };
}

module.exports = { election, many, parse, STATE_IDS };

// ---- contest classification (contest text as the SEC prints it) ----
const PARTY = { REP: 'Republican', DEM: 'Democratic', LIB: 'Libertarian', GRN: 'Green', CON: 'Constitution', WFM: 'Working Families', ALN: 'Alliance', UNC: 'United Citizens', AMR: 'American', IND: 'Independence', WRK: 'Workers' };
const EXEC = /^(Governor|Lieutenant Governor|Secretary of State|State Treasurer|Attorney General|Comptroller General|State Superintendent of Education|Commissioner of Agriculture|Adjutant General)$/i;
function classify(text, question) {
  let t = text, party = null, m;
  if ((m = t.match(/^(.*?)\s*-\s*(REP|DEM|LIB|GRN|CON)$/))) { t = m[1]; party = m[2]; }
  else if ((m = t.match(/^(REP|DEM)\s+(.*)$/))) { t = m[2]; party = m[1]; }
  const unexp = /unexpired|special/i.test(t);
  const base = t.replace(/\s*\(?(Unexpired( Term)?|\d+ Month Unexpired Term)\)?\s*$/i, '').trim();
  let c;
  if ((m = base.match(/^State Senate,? District (\d+)$/i))) c = { o: 'u', office: 'STATE SENATE', d: m[1] };
  else if ((m = base.match(/^State House of Rep(?:resentative)?s\.?,? District (\d+)$/i))) c = { o: 'l', office: 'STATE HOUSE OF REPRESENTATIVES', d: m[1] };
  else if (/^Governor and Lieutenant Governor$/i.test(base)) c = { o: 'x', office: 'GOVERNOR', d: null, ticket: true };
  else if (EXEC.test(base)) c = { o: 'x', office: base.toUpperCase(), d: null };
  else if (/^U\.S\. Senate$/i.test(base)) c = { o: 'f', office: 'U.S. SENATE', d: null };
  else if ((m = base.match(/^U\.S\. House of Representatives,? District (\d+)$/i))) c = { o: 'f', office: 'U.S. HOUSE', d: m[1] };
  else if (/^President( and Vice President)?$/i.test(base)) c = { o: 'f', office: 'PRESIDENT', d: null };
  else if ((m = base.match(/^President District (\d+)$/i))) c = { o: 'f', office: 'PRESIDENT', d: `Congressional District ${m[1]}` };
  // circuit solicitors are elected under the Judicial Department article of the SC Constitution (Art. V, sec. 24)
  else if ((m = base.match(/^Solicitor,? Circuit (\d+)$/i))) c = { o: 'c', office: 'SOLICITOR', d: `Circuit ${m[1]}` };
  else if (question || /^straight party/i.test(base)) c = { o: 'b', office: /^straight party/i.test(base) ? 'STRAIGHT PARTY' : 'BALLOT QUESTION', d: t };
  else c = { o: 'k', office: t, d: null };
  return { ...c, party, sp: unexp && c.o !== 'k' && c.o !== 'b' };
}

const date = s => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const xmlOf = zip => unzip(zip).find(x => /\.xml$/i.test(x));
const candSet = c => c.lines.filter(l => !/^Write-?In/i.test(l.name)).map(l => l.name.toUpperCase()).sort().join('|');

async function fetchAll() {
  const st = [];
  for (const id of STATE_IDS) st.push(await election(String(id)));
  const kids = [...new Set(st.filter(e => e && e.counties).flatMap(e => e.counties))];
  const all = [...kids, ...COUNTY_IDS.filter(p => !kids.includes(p))];
  const out = [];
  // politely, one request at a time: the server's WAF challenges bursts
  for (const p of all) { const e = await election(p); out.push(e || { p, none: true }); if (WAF) break; }
  return { st, kids, all, blocked: WAF ? all.filter(p => { const d = path.join(DIR, p); return !fs.existsSync(path.join(d, 'detailxml.zip')); }) : [] };
}

if (require.main === module) (async () => {
  const F = await fetchAll();
  if (process.argv[2] === 'fetch') { console.log('blocked', F.blocked.length); return; }
  const b = builder(ST), checks = [], sources = {}, notes = [];
  // every election read: { id, name, date, y, level: 'state'|'county', county, parent, contests }
  const els = [];
  const read = (p, parent) => {
    const d = path.join(DIR, p), z = path.join(d, 'detailxml.zip'); if (!fs.existsSync(z)) return null;
    const e = parse(xmlOf(z)); const ver = fs.readFileSync(path.join(d, 'ver.txt'), 'utf8').trim();
    const x = { p, url: `${ENR}${p}/${ver}/reports/detailxml.zip`, name: e.name.replace(/\s+/g, ' ').trim(), date: date(e.date), county: p.includes('/') ? p.split('/')[0] : null, parent, contests: e.contests };
    x.y = Number(x.date.slice(0, 4)); els.push(x); return x;
  };
  const seen = new Set();
  for (const id of STATE_IDS) {
    const s = read(String(id), null); if (!s) continue; seen.add(String(id));
    const cf = path.join(DIR, String(id), 'counties.json');
    for (const p of fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : []) { seen.add(p); read(p, s); }
  }
  for (const p of COUNTY_IDS) if (!seen.has(p)) { seen.add(p); read(p, null); }
  // county pages of a statewide election share its name; a county-run election may also be a county page of a statewide
  // one the SEC did not link (same name and date as a statewide election): treat it as that election's county page
  for (const x of els) if (x.county && !x.parent) { const s = els.find(z => !z.county && z.date === x.date && z.name === x.name); if (s) x.parent = s; }

  // logical elections: a statewide election with its county pages, or a county-run election on its own
  const groups = new Map();
  for (const x of els) { if (x.y < 2016) continue; const k = x.parent ? x.parent.p : x.p; (groups.get(k) || groups.set(k, []).get(k)).push(x); }
  // contest instances per group: state-level contests, plus county-only contests from each county page
  const inst = [];
  for (const [k, xs] of groups) {
    const top = xs.find(x => x.p === k), stateTexts = new Set(top && !top.county ? top.contests.map(c => c.text) : []);
    for (const x of xs) for (const c of x.contests) {
      if (x.county && stateTexts.has(c.text)) continue; // reported at the state level: taken from the state file
      inst.push({ g: k, x, el: top || x, c, jur: x.county || null });
    }
  }
  // recounts replace the recounted contest of the election they recount: the latest earlier election with a contest of
  // the same text and the same candidates
  const isRecount = el => /recount/i.test(el.name);
  const replaced = new Set();
  for (const r of inst.filter(i => isRecount(i.el))) {
    // same office (the recount file may print the contest without its party suffix) and the same candidates
    const key = i => { const c = classify(i.c.text, i.c.question); return [c.o, c.office, c.d].join('|'); };
    const cands = inst.filter(i => !isRecount(i.el) && (i.c.text === r.c.text || key(i) === key(r)) && (i.jur === r.jur || !i.jur || !r.jur) && i.el.date <= r.el.date && candSet(i.c) === candSet(r.c));
    cands.sort((a, z) => z.el.date.localeCompare(a.el.date));
    if (!cands.length) { r.orphan = true; continue; }
    replaced.add(cands[0]); r.target = cands[0];
  }

  for (const i of inst) {
    if (replaced.has(i)) continue;
    const el = i.target ? i.target.el : i.el, x = i.x;
    const name = el.name, y = el.y;
    const cl = classify(i.c.text, i.c.question);
    const primaryEl = /primar/i.test(name), runoff = /runoff/i.test(name), special = /special/i.test(name);
    const linesParty = [...new Set(i.c.lines.filter(l => !/^Write-?In/i.test(l.name)).map(l => l.party))];
    const party = cl.party || (primaryEl && linesParty.length === 1 ? linesParty[0] : null);
    const primary = primaryEl ? (party ? PARTY[party] || party : 'nonpartisan') : null;
    const sp = cl.sp || (special && ['u', 'l', 'f', 'x'].includes(cl.o));
    // local contests and local questions: the county whose page reports it, or the counties the state file lists for it
    const where = i.target || i;
    const jur = cl.o === 'k' || cl.o === 'b' ? (where.jur || (where.c.counties.length && where.c.counties.length < 46 ? where.c.counties.join(', ') : null)) : null;
    const src = { url: x.url, label: `SC Election Commission, ${x.name}${x.county ? `, ${x.county} County` : ''}, results (detail XML)` };
    (sources[y] = sources[y] || []).some(s => s.url === src.url) || sources[y].push(src);
    const elName = `${name} (${el.date})`;
    const tagWhat = `${y} ${elName}${i.jur ? ` ${i.jur} County` : ''} ${i.c.text}${i.target ? ' (recount: ' + x.name + ')' : ''}`;
    for (const l of [...i.c.lines].sort((a, z) => z.sum - a.sum)) {
      const wi = /^Write-?In/i.test(l.name);
      const common = { y, el: elName, o: cl.o, d: cl.d, jur, sp, runoff, primary, mag: i.c.mag, party: wi ? '' : (PARTY[l.party] || (l.party === 'NON' ? '' : l.party)), votes: l.sum, writein: wi, src };
      if (cl.ticket) {
        const [gov, lt] = l.name.split(/\s*\/\s*/);
        b.add({ ...common, office: 'GOVERNOR', name: gov });
        b.add({ ...common, office: 'LIEUTENANT GOVERNOR', name: wi ? l.name : (lt || l.name) });
      } else b.add({ ...common, office: cl.office, name: l.name });
      checks.push({ what: `${tagWhat} ${l.party} ${l.name}`, ours: l.sum, official: l.stated });
    }
    if (i.orphan) notes.push({ y, text: `${x.name}: recount of "${i.c.text}" published as its own contest; the SEC's files show no earlier contest with the same candidates` });
  }
  if (F.blocked.length) notes.push({ y: null, text: `${F.blocked.length} county ENR pages not yet read (the SEC's ENR server challenged automated downloads)` });
  write(ST, { authority: 'South Carolina Election Commission', sources, contests: b.contests(), checks, notes });
  console.log('elections', groups.size, 'blocked county pages', F.blocked.length);
  if (F.blocked.length) {
    const need = path.join('C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/certified/need', 'SC.json');
    fs.mkdirSync(path.dirname(need), { recursive: true });
    fs.writeFileSync(need, JSON.stringify({
      state: 'SC', why: 'enr-scvotes.org (SC Election Commission ENR) answers automated downloads with an AWS WAF challenge (HTTP 202, x-amzn-waf-action: challenge) after a burst; these county-level result files are still needed',
      steps: 'For each path: open https://www.enr-scvotes.org/SC/{path}/current_ver.txt to get {ver}, then download https://www.enr-scvotes.org/SC/{path}/{ver}/reports/detailxml.zip; save as votedash-certified-raw/SC/enr/{path}/detailxml.zip and write {ver} into votedash-certified-raw/SC/enr/{path}/ver.txt',
      paths: F.blocked,
    }, null, 1));
  }
})();
