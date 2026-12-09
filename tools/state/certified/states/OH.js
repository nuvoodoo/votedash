'use strict';
// Ohio: Ohio Secretary of State.
// 2016-2024: official canvass, precinct-level workbooks (publicfiles.ohiosos.gov, bot-walled; collected in a browser into
// RAW/OH/). Each per-office sheet: row 0 = contest titles (a title sits over its first candidate column), row 1 =
// "Candidate (Party)" per column, row 2 = "Total" per candidate, row 3 = percentages, then one row per precinct.
// Write-in candidates are marked "(WI)*"; the workbooks carry no precinct-level write-in votes (stated on the sheet).
// 2018 uses the workbook "As Amended by the Miami County Board of Elections", which supersedes the first canvass file.
// Every contest in the per-office sheets ships (the Master sheet repeats them): Governor and Lt. Governor (the joint
// ticket "Mike DeWine and Jon Husted (R)" carries one vote count; the Lt. Governor contest gets the ticket's figures under
// the running mate's name), the other statewide offices, General Assembly, President, U.S. Congress, Supreme Court and
// Court of Appeals, State Board of Education (o 'k', jur 'STATEWIDE', by board district).
// Checks: per candidate, the precinct rows summed = the sheet's stated "Total" row; per contest, the summed candidate
// votes = the sum of the stated Total row over that contest's columns.
// 2026: the November 3, 2026 official canvass is not posted; the Secretary of State's results feed (NIST 1500-100 XML,
// Status="UnofficialComplete", election named "November 3, 2026 General Unofficial Canvass") ships with status
// 'unofficial'. It gives a statewide total and every county's total per candidate; check: counties summed = statewide.
// sp: titles printed "Unexpired Term ..." (workbooks) or Office Term Type="UnexpiredTerm" (2026 feed).
const path = require('path');
const { local, get, text, num, builder, write } = require('../lib');
const X = require(path.join(__dirname, '../../../node_modules/xlsx'));
const st = 'OH';
const BASE = 'https://publicfiles.ohiosos.gov/election-results/past-elections/';
const FILES = {
  2016: ['vd_OH_2016_precinct_statewide_and_district.xlsx', BASE + '2016/General%20Election%3A%20November%208%2C%202016/group1/precinct.xlsx', 'Official Canvass, Results by Precinct'],
  2018: ['vd_OH_2018_precinct_statewide_and_district_amended_miami.xlsx', BASE + '2018/General%20Election%3A%20November%206%2C%202018/group1/2018-11-06_statewideprecinct_miami.xlsx', 'Official Canvass, Precinct-Level Results, Statewide and District Offices, as amended by the Miami County Board of Elections'],
  2020: ['vd_OH_2020_precinct_statewide_and_district.xlsx', BASE + '2020/General%20Election%3A%20November%203%2C%202020/group1/statewideresultsbyprecinct.xlsx', 'Official Canvass, Results by Precinct'],
  2022: ['vd_OH_2022_precinct_statewide_and_district.xlsx', BASE + '2022/General%20Election%3A%20November%208%2C%202022/group1/statewide-races-by-precinct.xlsx', 'Official Canvass, Statewide Races by Precinct'],
  2024: ['vd_OH_2024_precinct_statewide_and_district.xlsx', BASE + '2024/General%20Election%3A%20November%205%2C%202024/group1/statewide-races-precint-level.xlsx', 'Official Canvass, Results by Precinct'],
};
const FEED_2026 = 'https://liveresults.ohiosos.gov/Api/v1/download?filename=VSSC1622XmlFileBlob';

// contest title as printed -> contest
function contestOf(t) {
  t = t.replace(/\s+/g, ' ').trim(); let m;
  const sp = /Unexpired Term/i.test(t);
  if ((m = /^State Senator - District 0*(\d+)\b/.exec(t))) return { o: 'u', office: 'STATE SENATOR', d: m[1], sp };
  if ((m = /^State Representative - District 0*(\d+)\b/.exec(t))) return { o: 'l', office: 'STATE REPRESENTATIVE', d: m[1], sp };
  if (/^Governor and Lieutenant Governor$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, sp, ticket: 'LIEUTENANT GOVERNOR' };
  if ((m = /^(Attorney General|Auditor of State|Secretary of State|Treasurer of State)$/.exec(t))) return { o: 'x', office: m[1].toUpperCase(), d: null, sp };
  if (/^President( and Vice President)?$/.test(t)) return { o: 'f', office: 'PRESIDENT', d: null, sp, ticket: null };
  if (/^U\.S\. Senator\b/.test(t)) return { o: 'f', office: 'U.S. SENATOR', d: null, sp };
  if ((m = /^Representative to Congress - District 0*(\d+)\b/.exec(t))) return { o: 'f', office: 'REPRESENTATIVE TO CONGRESS', d: m[1], sp };
  if ((m = /^Member of the State Board of Education - District 0*(\d+)\b ?(.*)$/.exec(t))) return { o: 'k', office: ('MEMBER OF THE STATE BOARD OF EDUCATION ' + m[2]).trim(), d: m[1], jur: 'STATEWIDE', sp };
  if ((m = /^((?:Chief )?Justice of the Supreme Court)\b ?(.*)$/.exec(t))) return { o: 'c', office: (m[1] + ' ' + m[2]).trim(), d: null, sp };
  if ((m = /^Judge of the Court of Appeals - District 0*(\d+)\b ?(.*)$/.exec(t))) return { o: 'c', office: ('Judge of the Court of Appeals ' + m[2]).trim(), d: m[1], sp };
  throw new Error('unrecognised contest title: ' + t);
}
const PARTY = { L: 'LIBERTARIAN', G: 'GREEN' };

const b = builder(st), checks = [], sources = {};
for (const [y, [name, url, lbl]] of Object.entries(FILES)) {
  const src = { url, label: `Ohio Secretary of State, ${y} General Election ${lbl}` };
  const wb = X.readFile(local(st, name));
  let used = false;
  for (const sheet of wb.SheetNames.filter(n => !/^(Master|Contents)$/i.test(n))) {
    const rows = X.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: '' });
    if (String(rows[2][0]).trim() !== 'Total' || String(rows[1][0]).trim() !== 'County Name') throw new Error(`${y} ${sheet}: unexpected layout`);
    // A1 begins with the election as named, e.g. "November 8, 2016 General Election Official Canvass"
    const el = (/^(.*?General Election)/.exec(String(rows[0][0]).trim()) || [])[1]; if (!el) throw new Error(`${y} ${sheet}: no election name`);
    const width = Math.max(rows[0].length, rows[1].length);
    let cur = null; const cols = [];
    for (let k = 8; k < width; k++) {
      const t = String(rows[0][k] || '').trim();
      if (t) cur = { title: t.replace(/\s+/g, ' '), c: contestOf(t) };
      const head = String(rows[1][k] || '').replace(/\s+/g, ' ').trim();
      if (!head || !cur) continue;
      // "Name (P)", "Name (WI)*", or a bare name (no party designation printed)
      const m = /^(.*?)\s*\(([^)]*)\)\*?$/.exec(head) || [head, head, ''];
      const wi = m[2] === 'WI';
      const ticket = 'ticket' in cur.c ? m[1].split(/ and /) : [m[1]];
      cols.push({ k, cont: cur, name: ticket[0].trim(), mate: ticket[1] ? ticket[1].trim() : null, party: wi ? '' : (PARTY[m[2]] || m[2]), wi, total: num(rows[2][k]), sum: 0 });
    }
    for (let i = 4; i < rows.length; i++) {
      const r = rows[i]; if (!String(r[0]).trim()) continue;
      for (const col of cols) {
        const v = r[col.k] === '' ? 0 : num(r[col.k]);
        if (!Number.isFinite(v)) throw new Error(`${y} ${sheet} row ${i}: bad cell for ${col.name}`);
        col.sum += v;
        const { c } = col.cont;
        const base = { y: +y, el, o: c.o, d: c.d, jur: c.jur, sp: c.sp, party: col.party, votes: v, writein: col.wi, src };
        b.add({ ...base, office: c.office, name: col.name });
        if (c.ticket && col.mate) b.add({ ...base, office: c.ticket, name: col.mate });
      }
      used = true;
    }
    const perContest = new Map();
    for (const col of cols) {
      checks.push({ what: `${y} ${col.cont.title}: ${col.name} precinct rows vs stated Total`, ours: col.sum, official: col.total });
      const p = perContest.get(col.cont) || { ours: 0, official: 0 }; p.ours += col.sum; p.official += col.total; perContest.set(col.cont, p);
    }
    for (const [cont, p] of perContest) checks.push({ what: `${y} ${cont.title}: all candidates vs stated Totals`, ours: p.ours, official: p.official });
  }
  if (used) sources[y] = [{ label: src.label, url }];
}

// ---- 2026 unofficial results feed (NIST SP 1500-100 XML) ----
{
  const x = text(get(st, FEED_2026, 'vd_OH_2026_general_unofficial_VSSC1622.xml'));
  const attr = (s, a) => (new RegExp(`\\b${a}="([^"]*)"`).exec(s) || [])[1];
  const lang = s => ((/<LanguageString[^>]*>([^<]*)</.exec(s) || [])[1] || '').trim();
  const unesc = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const status = attr(/<ElectionReport [^>]*>/.exec(x)[0], 'Status');
  const elm = /<Election Date="(\d{4})-(\d\d)-(\d\d)" Type="(\w+)">\s*<Name>([\s\S]*?)<\/Name>/.exec(x);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const el = `${MONTHS[+elm[2] - 1]} ${+elm[3]}, ${elm[1]} ${elm[4]} Election`;
  const parties = {}; for (const m of x.matchAll(/<Party ObjectId="([^"]+)"[^>]*>([\s\S]*?)<\/Party>/g)) parties[m[1]] = lang(m[2]);
  const cands = {}; for (const m of x.matchAll(/<Candidate ObjectId="([^"]+)"[^>]*>([\s\S]*?)<\/Candidate>/g)) cands[m[1]] = { name: unesc(lang(m[2])), party: parties[(/<PartyId>([^<]*)/.exec(m[2]) || [])[1]] || '' };
  const offices = {}; for (const m of x.matchAll(/<Office ObjectId="([^"]+)"[^>]*>([\s\S]*?)<\/Office>/g)) offices[m[1]] = m[2];
  const src = { url: FEED_2026, label: `Ohio Secretary of State, ${elm[5].replace(/<[^>]*>/g, '').trim()} (results feed, Status=${status})` };
  const fmt = d => { const [a, b2, c2] = d.split('-'); return `${b2}/${c2}/${a}`; };
  for (const m of x.matchAll(/<Contest ([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    const title = unesc(attr(m[1], 'Name')).replace(/\s+/g, ' ').trim(), body = m[2];
    const isIssue = /BallotMeasureContest/.test(m[1]);
    let c;
    if (isIssue) c = { o: 'b', office: 'STATE ISSUE', d: title, sp: false };
    else {
      // the Office record carries the term printed on the workbooks' titles ("Term Commencing ..." / "Unexpired Term Ending ...")
      const off = offices[(/<OfficeId>([^<]*)/.exec(body) || [])[1]] || '';
      const term = /<Term ([^>]*)\/>/.exec(off), tt = term ? attr(term[1], 'Type') : '';
      const sd = term && attr(term[1], 'StartDate'), ed = term && attr(term[1], 'EndDate');
      let suffix = tt === 'UnexpiredTerm' ? ` Unexpired Term Ending ${fmt(ed)}` : sd && /Justice|Judge/.test(title) ? ` Term Commencing ${fmt(sd)}` : '';
      c = contestOf(title + suffix);
      if (tt === 'UnexpiredTerm') c.sp = true;
    }
    for (const s of body.matchAll(/<BallotSelection ([^>]*)>([\s\S]*?)<\/BallotSelection>/g)) {
      const wi = attr(s[1], 'IsWriteIn') === 'true';
      const ids = [...s[2].matchAll(/<CandidateId>([^<]*)/g)].map(z => cands[z[1]]);
      // the feed lists the contest's total (its electoral district or the state) first, then "<!--begin county totals-->"
      const [head, tail] = s[2].split('<!--begin county totals-->');
      if (tail == null) throw new Error(`2026 ${title}: no county totals marker`);
      const cnt = part => [...part.matchAll(/<VoteCounts Type="Total" Count="(\d+)">\s*<GpUnitId>([^<]*)/g)].map(z => [z[2], +z[1]]);
      const stateTot = cnt(head), county = cnt(tail);
      const nm = isIssue ? attr(s[1], 'Selection') : ids[0].name;
      const v = county.reduce((a, z) => a + z[1], 0);
      const base = { y: 2026, el, status: 'unofficial', o: c.o, d: c.d, jur: c.jur, sp: c.sp, party: isIssue ? '' : ids[0].party, votes: v, writein: wi, src };
      b.add({ ...base, office: c.office, name: nm });
      if (c.ticket && ids[1]) b.add({ ...base, office: c.ticket, name: ids[1].name, party: ids[1].party || ids[0].party });
      if (stateTot.length !== 1) throw new Error(`2026 ${title} ${nm}: ${stateTot.length} contest totals`);
      checks.push({ what: `2026 ${title} (unofficial): ${nm}${wi ? ' (write-in)' : ''} county totals vs stated contest total`, ours: v, official: stateTot[0][1] });
    }
  }
  sources[2026] = [{ label: src.label, url: FEED_2026 }];
}

write(st, { authority: 'Ohio Secretary of State', sources, contests: b.contests(), checks });
