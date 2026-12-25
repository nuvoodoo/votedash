'use strict';
// Indiana: Indiana Election Division ENR (enr.indianavoters.in.gov): the archived results of every 2016-2026 election the ENR
// keeps (archive/{year}{Primary|General}/data/) and the current 2026 general (site/data/), one JSON file per office
// category. Every category ships: federal, state, judicial, local (county/township/city/town/school; jur = the county) and
// party offices. Contests are summed from the county rows (Regions > Races, by OFFICEID); each candidate total is checked
// against the StatewideSummary TOTAL the same file states, and each county row against its region's RegionSummary where the
// region is a legislative district. An election whose settings.json carries Certified "F" ships as unofficial.
// Primaries: one contest per party (the candidate's party). 2017General is archived with no office categories.
const fs = require('fs');
const path = require('path');
const { RAW, get, text, builder, write } = require('../lib');
const ST = 'IN';
const ENR = 'https://enr.indianavoters.in.gov/';
const ELECTIONS = ['2016Primary', '2016General', '2017General', '2018Primary', '2018General', '2019Primary', '2019General', '2020Primary',
  '2020General', '2022Primary', '2022General', '2023Primary', '2023General', '2024Primary', '2024General', '2026Primary', '2026General'];
const arr = x => (x == null ? [] : [].concat(x));
// the current election's files are re-published in place: each dated set is kept (the 2026 General files last written
// 2026-12-11 sit beside the earlier download)
const SET = { '2026General': '2026General_20261211' };
const json = (url, name) => JSON.parse(text(get(ST, url, name)));
const isWI = c => /\(W\/I\)/i.test(c.NAME_ON_BALLOT);
// names are cased differently between the summary and the county rows ("HAL SLAGER" / "Hal Slager"): compare and add upper-cased
const clean = s => String(s).replace(/\(W\/I\)/i, '').replace(/\s+/g, ' ').trim().toUpperCase();
const STATE_X = { 'Attorney General': 1, 'Superintendent of Public Instruction': 1, 'Secretary of State': 1, 'Auditor of State': 1, 'Treasurer of State': 1, 'Governor & Lt. Governor': 1 };

// category (heading + name) and the race title -> { o, office, d }
function kindOf(heading, cat, title) {
  if (/question|referend/i.test(cat) || /question|referend/i.test(title)) return { o: 'b', office: title };
  if (heading === 'Federal') {
    if (/President/i.test(cat)) return { o: 'f', office: 'PRESIDENT' };
    const m = title.match(/^US Representative\s*(?:,|-)?\s*District 0*(\d+)/i);
    return m ? { o: 'f', office: 'US REPRESENTATIVE', d: m[1] } : { o: 'f', office: title };
  }
  if (cat === 'State Senator' || cat === 'State Representative') {
    const m = title.match(/^State (?:Senator|Representative)\s*(?:,|-)\s*District 0*(\d+)\s*(.*)$/i);
    if (!m) throw new Error('unexpected title ' + title);
    return { o: cat === 'State Senator' ? 'u' : 'l', office: cat.toUpperCase(), d: m[1], sp: /unexpired|special|vacan/i.test(m[2]) };
  }
  if (heading === 'State' && STATE_X[cat]) return { o: 'x', office: cat === 'Governor & Lt. Governor' ? 'GOVERNOR' : cat.toUpperCase(), joint: cat === 'Governor & Lt. Governor' };
  if (/Judge|Justice|Court|Prosecut/i.test(cat) && heading === 'State') return { o: 'c', office: title };
  if (heading === 'State') return { o: 'x', office: title };
  return { o: 'k', office: title, local: true }; // Local and Major Political Party headings
}

const b = builder(ST), checks = [], sources = {}, notes = [], dupes = [], statusByEl = {};
for (const e of ELECTIONS) {
  const y = +e.slice(0, 4), primary = /Primary/.test(e);
  const base = e === '2026General' ? ENR + 'site/data/' : ENR + `archive/${e}/data/`;
  const settings = json(base + 'settings.json', `${SET[e] || e}_settings.json`).Root, v = settings.VersionType;
  const status = settings.Certified === 'F' ? 'unofficial' : 'official'; // 2016's settings carry no Certified flag
  const el = `${y} ${primary ? 'Primary' : 'General'} Election`;
  statusByEl[el] = status;
  const PARTY = Object.fromEntries(arr(settings.PolParties && settings.PolParties.PolParty).map(p => [p.POLITICALPARTYID, p.PARTY_NAME]));
  const cats = json(base + `statewideElectionsC_${v}.json`, `${SET[e] || e}_statewideElectionsC_${v}.json`).Root.List
    .flatMap(h => arr((h.Items || {}).Item).map(i => ({ ...i, heading: h.Heading })));
  for (const cat of cats) {
    const url = base + `OffCatC_${cat.OFFICECATEGORYID}_${v}.json`;
    const src = { url, label: `Indiana Election Division ENR, ${el}${status === 'unofficial' ? ' (not certified)' : ''}: ${cat.OFFICE_CATEGORY_NAME}` };
    (sources[y] = sources[y] || []).push({ label: src.label, url });
    const root = json(url, `${SET[e] || e}_OffCatC_${cat.OFFICECATEGORYID}_${v}.json`).Root;
    const jurOf = new Map(), seenRace = new Set();
    const ours = new Map(); // `${OFFICEID}|${name on ballot}` -> summed county votes
    for (const reg of arr(root.OfficeCategory.Regions.Region)) {
      const regSum = new Map(), once = new Map();
      for (const race of arr((reg.Races || {}).Race)) {
        // a race can be listed twice in one county, once per jurisdiction it rolls up to (2018 primary: Black Township
        // Trustee under both the township and Posey County), with the same votes: count it once. (A district region lists
        // the same race once per county, with each county's votes; those all count.)
        const ok = race.OFFICEID + '|' + JSON.stringify(arr(race.Candidates.Candidate).map(c => [c.NAME_ON_BALLOT, c.TOTAL_VOTES]));
        const jn = (race.Jurisdiction || {}).JURISDICTION_NAME;
        if (once.has(ok)) { dupes.push(`${y}|${el}: ${race.OFFICE_TITLE} is listed in ${reg.MAP_JURISDICTION_NAME}'s rows under both ${once.get(ok)} and ${jn} with the same votes; counted once`); continue; }
        once.set(ok, jn); seenRace.add(race.OFFICEID);
        const t = race.OFFICE_TITLE.trim(), k = kindOf(cat.heading, cat.OFFICE_CATEGORY_NAME, t);
        for (const c of arr(race.Candidates.Candidate)) {
          const votes = +c.TOTAL_VOTES, key = race.OFFICEID + '|' + clean(c.NAME_ON_BALLOT);
          ours.set(key, (ours.get(key) || 0) + votes); regSum.set(key, (regSum.get(key) || 0) + votes);
          const party = PARTY[c.POLITICALPARTYID] || c.PARTY_ABBREV || c.PARTY || '';
          const a = { y, el, status, o: k.o, d: k.d || null, sp: k.sp, jur: k.local ? reg.MAP_JURISDICTION_NAME : null, primary: primary && k.o !== 'b' ? party || 'nonpartisan' : null, mag: +race.NumofSeats || 1, party, votes, writein: isWI(c), src };
          // a local office is one contest per OFFICEID; the county name is its jur (an office spanning counties keeps the first)
          if (k.local) { if (!jurOf.has(race.OFFICEID)) jurOf.set(race.OFFICEID, reg.MAP_JURISDICTION_NAME); a.jur = jurOf.get(race.OFFICEID); }
          if (k.joint) {
            const [gov, lg] = clean(c.NAME_ON_BALLOT).split(/\s*&\s*/);
            b.add({ ...a, office: 'GOVERNOR', name: gov });
            if (lg) b.add({ ...a, office: 'LIEUTENANT GOVERNOR', name: lg });
          } else b.add({ ...a, office: k.o === 'f' && k.office === 'PRESIDENT' ? 'PRESIDENT' : k.office, name: clean(c.NAME_ON_BALLOT) });
        }
      }
      // a legislative district's own summary (the county regions of statewide offices repeat the statewide totals in 2016-2022)
      if (reg.MAP_JURISDICTION_TYPE === 'District') for (const race of arr((reg.RegionSummary || {}).Race)) for (const c of arr(race.Candidates.Candidate)) {
        const key = race.OFFICEID + '|' + clean(c.NAME_ON_BALLOT);
        checks.push({ what: `${y} ${el} ${race.OFFICE_TITLE} ${reg.MAP_JURISDICTION_NAME}: ${clean(c.NAME_ON_BALLOT)}`, ours: regSum.get(key) || 0, official: +c.TOTAL });
      }
    }
    for (const race of arr((root.StatewideSummary || {}).Race)) {
      let tot = 0, otot = 0;
      for (const c of arr(race.Candidates.Candidate)) {
        const key = race.OFFICEID + '|' + clean(c.NAME_ON_BALLOT);
        checks.push({ what: `${y} ${el} ${race.OFFICE_TITLE}: ${clean(c.NAME_ON_BALLOT)}`, ours: ours.get(key) || 0, official: +c.TOTAL });
        tot += +c.TOTAL; otot += ours.get(key) || 0; ours.delete(key);
      }
      checks.push({ what: `${y} ${el} ${race.OFFICE_TITLE}: contest total`, ours: otot, official: tot });
      const names = arr(race.Candidates.Candidate).map(c => clean(c.NAME_ON_BALLOT));
      for (const n of new Set(names.filter((n, i) => names.indexOf(n) !== i))) notes.push({ y, text: `${el}: ${race.OFFICE_TITLE} lists two candidates named ${n} (${arr(race.Candidates.Candidate).filter(c => clean(c.NAME_ON_BALLOT) === n).map(c => c.TOTAL).join(' and ')} votes in the statewide summary); the county rows cannot be told apart, so they are shown as one candidate` });
      // a race in the summary with no county rows ships from the summary's own totals (its checks above stay failing)
      if (!seenRace.has(race.OFFICEID)) {
        const t = race.OFFICE_TITLE.trim(), k = kindOf(cat.heading, cat.OFFICE_CATEGORY_NAME, t);
        if (k.joint) throw new Error('summary-only joint ticket ' + t);
        for (const c of arr(race.Candidates.Candidate)) {
          const party = PARTY[c.POLITICALPARTYID] || c.PARTY || '';
          b.add({ y, el, status, o: k.o, d: k.d || null, sp: k.sp, primary: primary && k.o !== 'b' ? party || 'nonpartisan' : null, mag: +race.NumofSeats || 1, office: k.office, name: clean(c.NAME_ON_BALLOT), party, votes: +c.TOTAL, writein: isWI(c), src });
        }
        notes.push({ y, text: `${el}: ${t} is in the Election Division's statewide summary but in no county's rows; its figures are the summary's` });
      }
    }
    for (const [key, v2] of ours) checks.push({ what: `${y} ${el} ${cat.OFFICE_CATEGORY_NAME} ${key}: in county rows but not in the statewide summary`, ours: v2, official: 0 });
  }
}

// ---- Ballot questions and judicial retention, 2016-2026, from the Election Division's Referendums page (one JSON file per
// year; the files were saved from that page) and the Division's three special-election results PDFs (2016, 2017, 2018:
// the only year-wide special-election documents it publishes; read with pdftotext, text kept beside the PDFs). Each
// question ships as one contest (choices YES / NO); a question the PDF and the Referendums page both carry ships once, from
// the PDF (it prints a Total to check against), with a note when the two documents' figures differ.
{
  const IN_RAW = path.join(RAW, ST), MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const REFS = 'https://enr.indianavoters.in.gov/';
  const one = s => String(s || '').replace(/\s+/g, ' ').replace(/^["“”\s]+|["“”\s]+$/g, '').trim();
  const qn = s => one(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const nint = s => +String(s).replace(/,/g, '');
  const DATE = new RegExp(`^(${MONTHS.join('|')}),?\\s+(\\d{1,2}),?\\s+(\\d{4})$`);
  const retOffice = (type, unit) => /supreme/i.test(type + ' ' + unit) ? 'SUPREME COURT JUSTICE RETENTION' : /appeals/i.test(type + ' ' + unit) ? 'COURT OF APPEALS JUDGE RETENTION' : 'LOCAL JUDGE RETENTION';
  const qOffice = q => /issue bonds or enter into a (lease|least)/i.test(q) ? 'CONSTRUCTION PROJECT REFERENDUM' : /property tax rate/i.test(q) ? 'SCHOOL TAX LEVY REFERENDUM' : 'LOCAL PUBLIC QUESTION';
  const items = [];

  // the special-election PDFs
  const PDFS = [[2016, '2016-Special-Elections', 'https://www.in.gov/sos/elections/files/2016-Special-Elections.pdf'], [2017, '2017-Special-Elections_final', 'https://www.in.gov/sos/elections/files/2017-Special-Elections_final.pdf'], [2018, '2018-Special-Elections-Primary-and-General', 'https://www.in.gov/sos/elections/files/2018-Special-Elections-Primary-and-General.pdf']];
  for (const [y, name, url] of PDFS) {
    (sources[y] = sources[y] || []).push({ label: `Indiana Election Division, ${y} Special Election Results (PDF)`, url });
    const L = []; // lines (blank lines and page numbers dropped), each with its page
    fs.readFileSync(path.join(IN_RAW, 'specials', name + '.txt'), 'utf8').split('\f').forEach((pg, i) => {
      pg = pg.replace(/\bTotal[ \t\r]*\n[ \t]*([\d,]+)[ \t\r]*(?:\n|$)/g, 'Total $1\n'); // a Total whose figure printed on the next line
      for (const s of pg.split(/\r?\n/).map(x => x.trim())) if (s && !/^\d{1,3}$/.test(s)) L.push({ t: s, p: i + 1 });
    });
    const heading = s => s === s.toUpperCase() && /[A-Z]/.test(s) || /^\d{4} /.test(s) || /^Mayor:|^Town (Marshal|Council)|^Clerk-Treasurer|^\[no candidate|^(Dan Wright|Britt|Marietta|John Post|Danny Stark)/.test(s);
    let pend = [], blk = null, q = null, grp = null;
    const finish = () => {
      if (q && q.groups.length) items.push({ src: 'pdf', file: name, y, ...blk, question: one(q.lines.join(' ')), groups: q.groups.filter(g => g.t != null), page: q.page });
      q = null; grp = null;
    };
    for (const { t, p } of L) {
      let m;
      if ((m = DATE.exec(t))) {
        finish();
        const h = pend.filter(s => !heading(s));
        let county = null, unit = null;
        if (h.length && /(Counties|County)$|^Statewide$/.test(h[h.length - 1])) {
          county = h.pop(); while (h.length && /,$/.test(h[h.length - 1])) county = h.pop() + ' ' + county;
          unit = h.length ? h[h.length - 1] : county;
        } else unit = h[h.length - 1] || null;
        blk = { unit, county, mo: MONTHS.indexOf(m[1]) + 1, day: +m[2], year: +m[3] };
        pend = []; continue;
      }
      if (!blk) { pend.push(t); continue; }
      if (/^["“]/.test(t) && (!q || q.groups.length) ) { finish(); q = { lines: [t], groups: [], page: p, closed: t.length > 3 && /["”?]$/.test(t) }; grp = null; pend = []; continue; }
      const mm = /^(Yes|No|Total)\s+([\d,]+)$/i.exec(t);
      if (mm && q) {
        const k = mm[1].toLowerCase()[0];
        if (!grp || (k === 'y' && grp.y != null)) { grp = { label: pend.length ? pend[pend.length - 1] : (grp && grp.t == null ? grp.label : null), y: null, n: null, t: null, page: p }; q.groups.push(grp); pend = []; }
        grp[k] = nint(mm[2]); continue;
      }
      if (q && !q.groups.length && !q.closed) { q.lines.push(t); if (/["”?]$/.test(t)) q.closed = true; } else pend.push(t);
    }
    finish();
  }

  // the Referendums page, one file per year
  const ET = /^(\w+) (\d+), (\d{4}) (.*)$/;
  for (let y = 2016; y <= 2026; y++) {
    const f = path.join(IN_RAW, 'referendums', `referendums_${y}.json`);
    if (!fs.existsSync(f)) continue;
    (sources[y] = sources[y] || []).push({ label: `Indiana Election Division ENR, Referendums ${y}`, url: REFS });
    for (const r of JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''))) {
      if (r.IsPDF || !r.Question || r.PositiveResult == null || r.PositiveResult === '') continue;
      const m = ET.exec(r.ElectionType);
      items.push({ src: 'json', y, year: +m[3], mo: MONTHS.indexOf(m[1]) + 1, day: +m[2], etype: m[4], type: r.ReferendumType, unit: r.District, county: null, question: one(r.Question), groups: [{ label: null, y: nint(r.PositiveResult), n: nint(r.NegativeResult), t: null }], jsonRow: r });
    }
  }

  // Hamilton Community Schools (2018): the PDF's layout loses the county labels in its text; the page shows
  // DeKalb 187/230/417, Steuben 594/745/1,339, Total 781/975/1,756
  for (const it of items) if (it.src === 'pdf' && it.y === 2018 && /^Hamilton Community School Corporation/.test(it.unit)) it.groups = [{ label: 'DeKalb', y: 187, n: 230, t: 417 }, { label: 'Steuben', y: 594, n: 745, t: 1339 }, { label: 'Total', y: 781, n: 975, t: 1756 }];

  // election name
  const MON3 = n => MONTHS[n - 1];
  const elOf = it => {
    if (it.src === 'json') {
      if (/General Election$|^Municipal Election$/.test(it.etype)) return `${it.y} General Election`;
      if (/Primary Election$/.test(it.etype)) return `${it.y} Primary Election`;
      return `${it.y} ${MON3(it.mo)} ${it.day} ${it.etype}`;
    }
    if (it.y === 2017 || (it.mo !== 5 && it.mo !== 11)) return `${it.y} ${MON3(it.mo)} ${it.day} Special Election`;
    return `${it.y} ${it.mo === 5 ? 'Primary' : 'General'} Election`;
  };
  const retention = it => /retained in office/i.test(it.question);

  // PDF items: exact repeats within a PDF ship once; checks against the PDF's printed totals
  const pdfSeen = new Map(), pdfItems = [];
  for (const it of items.filter(i => i.src === 'pdf')) {
    const el = elOf(it), k = `${el}|${qn(it.question)}|${it.unit}|${it.county}`, sig = JSON.stringify(it.groups.map(g => [g.y, g.n, g.t]));
    if (pdfSeen.has(k)) { if (pdfSeen.get(k) === sig) notes.push({ y: it.y, text: `${el}: ${it.unit} "${it.question.slice(0, 70)}…" is printed twice in the Election Division's ${it.y} special-election results PDF with the same figures (page ${it.page}); shown once` }); else notes.push({ y: it.y, text: `${el}: ${it.unit} "${it.question.slice(0, 70)}…" is printed twice in the Election Division's ${it.y} special-election results PDF with different figures (${pdfSeen.get(k)} and ${sig}); the first is shown` }); continue; }
    pdfSeen.set(k, sig); pdfItems.push(it);
    // date typos in the PDF
    const official = { 2016: { 5: 3, 11: 8 }, 2018: { 5: 8, 11: 6 } }[it.y];
    if (official && official[it.mo] && it.day !== official[it.mo]) notes.push({ y: it.y, text: `${el}: the Election Division's PDF prints "${MON3(it.mo)} ${it.day}, ${it.year}" for ${it.unit} (page ${it.page}); it is listed under the ${it.y} ${it.mo === 5 ? 'Primary' : 'General'} Election (${MON3(it.mo)} ${official[it.mo]})` });
    else if (it.year !== it.y) notes.push({ y: it.y, text: `${el}: the Election Division's PDF prints "${MON3(it.mo)} ${it.day}, ${it.year}" for ${it.unit} (page ${it.page}); it is listed under the ${it.y} ${it.mo === 5 ? 'Primary' : 'General'} Election` });
    const what = `${it.y} ${el} ${it.unit} (${it.question.slice(0, 40)}…)`;
    const g = it.groups, tot = g.length === 1 ? g[0] : g.find(x => /grand total|^total$/i.test(x.label || '')), parts = g.filter(x => x !== tot);
    for (const x of g) checks.push({ what: `${what}${x.label ? ' ' + x.label : ''}: yes + no = the PDF's printed total (page ${x.page || it.page})`, ours: x.y + x.n, official: x.t });
    if (tot && parts.length) { for (const f of ['y', 'n', 't']) checks.push({ what: `${what}: ${{ y: 'yes', n: 'no', t: 'total' }[f]} of the counties = the PDF's printed total`, ours: parts.reduce((a, x) => a + x[f], 0), official: tot[f] }); it.overall = tot; it.parts = parts; } else it.overall = g[0];
    if (!it.overall) notes.push({ y: it.y, text: `${el}: ${it.unit} has no overall figures in the PDF` });
  }

  // a question in both documents ships once. The PDF's figures are used unless its own printed total disagrees with them
  // and the Referendums page's figures agree with that total; every difference is a note quoting both documents.
  const matched = new Set();
  const refSrc = (it, el, fromJson) => it.src === 'pdf' && !fromJson
    ? { url: PDFS.find(p => p[0] === it.y)[2], label: `Indiana Election Division, ${it.y} Special Election Results (PDF), page ${it.page}` }
    : { url: REFS, label: `Indiana Election Division ENR, ${el} referendum results` };
  const addRef = (it, el, status, fig, fromJson) => {
    const ret = retention(it), o = ret ? 'c' : 'b';
    const office = ret ? retOffice(it.type || '', it.unit || '') : it.src === 'json' ? (/Constitutional Amendment/i.test(it.type || '') ? 'CONSTITUTIONAL AMENDMENT' : 'LOCAL PUBLIC QUESTION') : qOffice(it.question);
    const jur = it.src === 'json' ? (/^statewide$/i.test(it.unit) ? null : ret && it.type && !/Retention/i.test(it.type) ? `${it.type}, ${one(it.unit)}` : one(it.unit)) : /^Statewide$/i.test(it.county || '') ? null : ret && it.county ? it.county : it.unit === it.county || !it.county ? it.unit : `${it.unit}, ${it.county}`;
    const base = { y: it.y, el, status, o, office, d: it.question, jur, mag: 1, party: '', src: refSrc(it, el, fromJson) };
    b.add({ ...base, name: 'YES', votes: fig.y }); b.add({ ...base, name: 'NO', votes: fig.n });
  };
  const jsonItems = items.filter(i => i.src === 'json');
  for (const it of pdfItems) {
    if (!it.overall) continue;
    const el = elOf(it), P = it.overall;
    // the same question where the two documents print different figures (and, for Goshen, the Referendums page pairs the
    // other question's wording): paired by hand from the printed figures
    const PAIR = [[2018, 3075, 2870, 3075, 2871], [2018, 3252, 2778, 3253, 2778], [2018, 170, 142, 70, 142], [2018, 5881, 4388, 5883, 4388]];
    const cand = jsonItems.filter(j => !matched.has(j) && elOf(j) === el && (qn(j.question) === qn(it.question) || (j.groups[0].y === P.y && j.groups[0].n === P.n) || PAIR.some(([y, py, pn, jy, jn]) => it.y === y && P.y === py && P.n === pn && j.groups[0].y === jy && j.groups[0].n === jn)));
    const j = cand.find(x => qn(x.question) === qn(it.question)) || cand[0];
    let useJson = false;
    if (!j && process.env.IN_DEBUG) console.log('PDF only:', el, '|', it.unit, '|', P.y, P.n, '|', it.question.slice(0, 60));
    if (j) {
      matched.add(j);
      const J = j.groups[0];
      if (J.y !== P.y || J.n !== P.n) {
        useJson = P.y + P.n !== P.t && J.y + J.n === P.t;
        notes.push({ y: it.y, text: `${el}: ${it.unit} "${it.question.slice(0, 70)}…": the Election Division's Referendums page lists ${J.y} yes / ${J.n} no; its ${it.y} special-election results PDF lists ${P.y} yes / ${P.n} no and a total of ${P.t} (page ${it.page}); the ${useJson ? 'Referendums page\'s figures are shown (they add to the PDF\'s printed total)' : 'PDF\'s figures are shown'}` });
      }
    }
    addRef(it, el, 'official', useJson ? j.groups[0] : P, useJson);
    if (it.parts) notes.push({ y: it.y, text: `${el}: ${it.unit} "${it.question.slice(0, 70)}…" by county in the PDF: ${it.parts.map(x => `${x.label} ${x.y} yes / ${x.n} no`).join('; ')}` });
  }
  const jsonSeen = new Set();
  for (const it of jsonItems) {
    if (matched.has(it)) continue;
    const el = elOf(it), status = statusByEl[el] || 'official';
    const k = `${el}|${it.unit}|${it.question}`;
    if (jsonSeen.has(k)) { notes.push({ y: it.y, text: `${el}: the Referendums page lists "${it.question.slice(0, 70)}…" twice for ${it.unit}; shown once` }); continue; }
    jsonSeen.add(k); addRef(it, el, status, it.groups[0], true);
    if (process.env.IN_DEBUG && PDFS.some(p => p[0] === it.y)) console.log('JSON only:', el, '|', it.unit, '|', it.groups[0].y, it.groups[0].n, '|', it.question.slice(0, 60));
  }
  notes.push({ y: 2017, text: 'May 2, 2017 Special Election: Tri-County School Corporation (Jasper, White and Benton Counties): the Election Division\'s PDF prints 702 yes / 73 no (page 6); its Referendums page lists Jasper County 387 yes / 21 no and White County 356 yes / 46 no as separate rows. All are shown.' });
  notes.push({ y: 2018, text: 'November 6, 2018 Culver Community School Corporation (Marshall County): the Election Division\'s PDF prints 750 yes / 500 no (page 15); its Referendums page lists "Culver 3" with 273 yes / 185 no. Both are shown.' });
  notes.push({ y: 2018, text: 'November 6, 2018 Wa-Nee Community School Corporation: the Election Division\'s PDF prints Elkhart County 2,979 yes / 1,383 no (page 17); its Referendums page lists "WA-NEE COMMUNITY SCHOOL" with 3,238 yes / 1,521 no. Both are shown.' });
  notes.push({ y: 2018, text: 'November 6, 2018 Hamilton Community School Corporation: the Election Division\'s PDF prints DeKalb County 187 yes / 230 no, Steuben County 594 yes / 745 no and a total of 781 yes / 975 no (page 15); its Referendums page lists Steuben County 594 yes / 745 no as a separate row. Both are shown.' });
  console.log('referendum items:', items.length, 'pdf', pdfItems.length, 'matched', matched.size);

  // the Division's note on the 2016 general election: two results the results site did not carry
  (sources[2016] = sources[2016] || []).push({ label: 'Indiana Election Division, November 8, 2016 General Election Supplemental Information', url: 'https://www.in.gov/sos/elections/files/Microsoft-Word-2016-General-Election-Results-Supplemental-Information-Note.pdf' });
  const supp = { url: 'https://www.in.gov/sos/elections/files/Microsoft-Word-2016-General-Election-Results-Supplemental-Information-Note.pdf', label: 'Indiana Election Division, November 8, 2016 General Election Supplemental Information' };
  const parentQ = 'Shall Judge Bruce D. Parent of the superior court of Lake County be retained in office for an additional term?';
  if (!items.some(i => i.y === 2016 && /bruce d\.? parent/i.test(i.question))) {
    const base = { y: 2016, el: '2016 General Election', status: 'official', o: 'c', office: 'LOCAL JUDGE RETENTION', d: parentQ, jur: 'Lake County Superior Court, Civil Division, Rm. 4', mag: 1, party: '', src: supp };
    b.add({ ...base, name: 'YES', votes: 102767 }); b.add({ ...base, name: 'NO', votes: 43399 });
    notes.push({ y: 2016, text: 'November 8, 2016 General Election: the Election Division\'s supplemental note gives the Lake County Superior Court Civil Division Room 4 retention question (Judge Bruce D. Parent) as 102,767 yes and 43,399 no; the results website did not carry it' });
  }
  b.add({ y: 2016, el: '2016 General Election', status: 'official', o: 'f', office: 'PRESIDENT', d: null, primary: null, mag: 1, name: 'MONICA MOOREHEAD (WRITE-IN)', party: 'Workers World Party', votes: 8, src: supp });
  notes.push({ y: 2016, text: 'November 8, 2016 General Election: the Election Division\'s supplemental note gives write-in presidential candidate Monica Moorehead (Workers\' World Party) 8 votes (3 in Marion County, 2 in Montgomery County, 1 each in Blackford, Boone and Lake Counties); the results website did not carry them' });

  // Town of Vernon charter election, March 6, 2017 (2017 Special Election Results PDF, page 1)
  const vsrc = { url: PDFS[1][2], label: 'Indiana Election Division, 2017 Special Election Results (PDF), page 1' };
  for (const [office, d, name, votes] of [['MAYOR', null, 'DAN WRIGHT', 25], ['TOWN MARSHAL', null, 'BRITT BURGMEIER', 26], ['CLERK-TREASURER', null, 'MARIETTA JEAN ROCKEY', 26], ['TOWN COUNCIL', '1', 'JOHN POST', 23], ['TOWN COUNCIL', '2', 'DANNY STARK', 24]])
    b.add({ y: 2017, el: '2017 March 6 Special Election', o: 'k', office, d, jur: 'Town of Vernon, Jennings County', mag: 1, name, party: 'Citizens Party', votes, src: vsrc });
  notes.push({ y: 2017, text: 'March 6, 2017 Town of Vernon Charter Election (Jennings County): the Election Division\'s PDF lists Town Council District 3 as "[no candidate filed]" with N/A votes' });
}

// ---- 2026 General Election ballot questions and judicial retention: the current ENR's referendum files, one per county
// (site/data/JurR_{FIPS}.json; the Referendums page files above carry none of this election). A question the same in several
// counties is one contest, its counties summed; each county's sum is checked against the county total in statewideElectionsR.
{
  const dir = path.join(RAW, ST, 'general2026_referendums_20261211'), base = ENR + 'site/data/';
  const read = f => JSON.parse(text(path.join(dir, f))).Root;
  const el = '2026 General Election', status = statusByEl[el];
  const src = { url: base + 'statewideElectionsR_A.json', label: `Indiana Election Division ENR, ${el} referendum results${status === 'unofficial' ? ' (not certified)' : ''}` };
  sources[2026].push({ label: src.label, url: src.url });
  const Q = new Map();
  for (const county of arr(read('statewideElectionsR_A.json').Regions.Region)) {
    let yes = 0, no = 0;
    for (const reg of arr(read(`JurR_${county.FIPS}_A.json`).Region.Reporting_Regions.Regions)) for (const r of arr((reg.Referendums || {}).Referendum)) {
      const type = r.REFERENDUM_TYPE_NAME, question = String(r.REFERENDUM_TEXT).replace(/\s+/g, ' ').trim();
      const k = type + '|' + r.REFERENDUM_TITLE + '|' + question;
      const q = Q.get(k) || Q.set(k, { type, title: r.REFERENDUM_TITLE, question, y: 0, n: 0, counties: new Set() }).get(k);
      q.y += +r.POSITIVE_RESULTS; q.n += +r.NEGATIVE_RESULTS; q.counties.add(county.JURISDICTION_NAME);
      yes += +r.POSITIVE_RESULTS; no += +r.NEGATIVE_RESULTS;
    }
    const s = county.Referendums || {};
    checks.push({ what: `2026 ${el} ${county.JURISDICTION_NAME} County referendums, yes: the county file vs the statewide referendum file`, ours: yes, official: +(s.ALL_POSITIVE_RESULTS || 0) });
    checks.push({ what: `2026 ${el} ${county.JURISDICTION_NAME} County referendums, no: the county file vs the statewide referendum file`, ours: no, official: +(s.ALL_NEGATIVE_RESULTS || 0) });
  }
  for (const q of Q.values()) {
    const counties = [...q.counties].join(', '), appeals = /Court Of Appeals/i.test(q.type);
    const [o, office, jur] = /Constitutional Amendment/i.test(q.type) ? ['b', 'CONSTITUTIONAL AMENDMENT', null]
      : appeals ? ['c', 'COURT OF APPEALS JUDGE RETENTION', String({ First: 1, Second: 2, Third: 3, Fourth: 4, Fifth: 5 }[(/(\w+) District/.exec(q.title) || [])[1]] || counties)]
      : /Tax Court/i.test(q.type) ? ['c', 'TAX COURT JUDGE RETENTION', null]
      : /Retention/i.test(q.type) ? ['c', 'LOCAL JUDGE RETENTION', counties]
      : ['b', 'LOCAL PUBLIC QUESTION', counties];
    const a = { y: 2026, el, status, o, office, d: q.question, jur, mag: 1, party: '', src };
    b.add({ ...a, name: 'YES', votes: q.y }); b.add({ ...a, name: 'NO', votes: q.n });
  }
  console.log('2026 general referendum contests:', Q.size);
}

for (const d of new Set(dupes)) { const [y, text] = d.split('|'); notes.push({ y: +y, text }); }
write(ST, { authority: 'Indiana Election Division', sources, contests: b.contests(), checks, notes });
