'use strict';
// North Carolina — State Board of Elections (NCSBE) campaign finance: committee document lookup (cf.ncsbe.gov/CFOrgLkup)
// and its per-report data exports (Detailed Summary and Detailed Receipts as CSV), plus the NCSBE candidate listings
// (dl.ncsbe.gov) that tie each officeholder's seat to the candidate's legal name.
// Every Disclosure Report's Detailed Summary states each line for the period and for the election cycle to date.
// Period: the 2025–26 cycle — every disclosure report whose period starts on/after Jan 1, 2025 through the latest filed
// (an amended report replaces the earlier filing for the same period).
// raised/spent = the latest report's cycle-to-date Total Receipts / Total Expenditures (as stated), cash = its Cash on
// Hand at End of Reporting Period. top = itemized receipts of the contribution types, summed by name as filed.
// Checks per filer: (a) each report's itemized receipt lines sum to its stated period Total Receipts; (b) each report's
// beginning + receipts − expenditures = ending and each beginning = the previous report's ending; (c) the reports'
// period Total Receipts and Total Expenditures sum to the latest report's cycle-to-date figures.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'NC';
const B = 'https://cf.ncsbe.gov';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/NC.json');
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const LISTING = y => `https://s3.amazonaws.com/dl.ncsbe.gov/Elections/${y}/Candidate%20Filing/Candidate_Listing_${y}.csv`;

const cents = v => { const n = L.num(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const $ = c => c / 100;
const iso = s => { const m = /^(\d+)\/(\d+)\/(\d{4})$/.exec(s || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = s => norm(s).split(' ').filter(w => w && !SUFFIX.test(w));
// committee candidate name -> first, middle words, last, and nicknames given in quotes or parentheses
const candName = s => { const nicks = [...String(s).matchAll(/\(([^)]*)\)|"([^"]*)"/g)].flatMap(m => words(m[1] || m[2])); const w = words(String(s).replace(/\([^)]*\)|"[^"]*"/g, ' ')); return { first: w[0], mid: w.slice(1, -1), last: w[w.length - 1], nicks }; };
const table = f => { const r = L.csv(L.text(f)).filter(x => x.length > 1); const h = r.shift(); return r.map(x => Object.fromEntries(h.map((k, i) => [k, x[i]]))); };
// an export CSV: a title line, then a header row
const exportRows = f => { const r = L.csv(L.text(f)).filter(x => x.length > 1); const h = r.shift(); return r.map(x => Object.fromEntries(h.map((k, i) => [k, x[i]]))); };
const STATEWIDE = { 'Governor': 'NC GOVERNOR', 'Lieutenant Governor': 'NC LIEUTENANT GOVERNOR', 'Attorney General': 'NC ATTORNEY GENERAL', 'Secretary of State': 'NC SECRETARY OF STATE', 'State Treasurer': 'NC TREASURER', 'State Auditor': 'NC AUDITOR', 'Superintendent of Public Instruction': 'NC SUPERINTENDENT OF PUBLIC INSTRUCTION', 'Commissioner of Agriculture': 'NC COMMISSIONER OF AGRICULTURE', 'Commissioner of Insurance': 'NC COMMISSIONER OF INSURANCE', 'Commissioner of Labor': 'NC COMMISSIONER OF LABOR' };
const KIND = { 'Individual Contribution': 'individual', 'Party Contribution': 'party', 'Other Political Committee Contribution': 'committee', 'Candidate/Family Contribution': 'self' };

// committee name search (a form post with the page's anti-forgery token), cached as JSON
async function search(name) {
  const f = path.join(DIR, 'search', name.replace(/[^A-Za-z]/g, '_') + '.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const jar = new Map();
  const go = async (body) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(B + '/CFOrgLkup/', { method: body ? 'POST' : 'GET', headers: { 'User-Agent': UA, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body });
    for (const c of r.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); }
    if (!r.ok) throw new Error(`committee search ${name}: ${r.status}`);
    return r.text();
  };
  const tok = /name="__RequestVerificationToken" type="hidden" value="([^"]+)"/.exec(await go())[1];
  const h = await go(`Filter.UseOrgName=false&Filter.UseCandName=true&Filter.UseInHouseName=false&Filter.UseAcronym=false&Filter.Name=${encodeURIComponent(name)}&__RequestVerificationToken=${encodeURIComponent(tok)}`);
  const m = /"data":(\{"Data":\[[\s\S]*?\],"Total":\d+\})/.exec(h);
  const out = m ? JSON.parse(m[1]).Data : [];
  if (!m && !/Results Returned:\s*0/.test(h)) throw new Error('committee search: no result grid for ' + name);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out));
  return out;
}
// cf.ncsbe.gov now and then answers 504; try a download up to four times
const fetchRaw = (u, n) => { for (let i = 0; ; i++) { try { return L.get(ST, u, n); } catch (e) { if (i >= 3) throw e; } } };
const docs = c => { const f = fetchRaw(`${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID}&ogid=${c.OrgGroupID}`, `docs/${c.SBoEID}.html`); const m = /"data":(\{"Data":\[[\s\S]*?\],"Total":\d+\})/.exec(L.text(f)); if (!m) throw new Error('no document list for ' + c.SBoEID); return JSON.parse(m[1]).Data; };
const sum = rid => Object.fromEntries(exportRows(fetchRaw(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${rid}&TP=SUM&sid=&cn=`, `reports/${rid}-sum.csv`)).map(r => [r.Section, { p: cents(r.Period), c: cents(r.Cycle) }]));
const rec = rid => exportRows(fetchRaw(`${B}/CFOrgLkup/ReportDetail?handler=Export&RID=${rid}&TP=REC&sid=&cn=`, `reports/${rid}-rec.csv`));

async function main() {
  const sources = [
    { label: 'NCSBE Campaign Finance — committee documents and report data (Detailed Summary, Detailed Receipts exports)', url: `${B}/CFOrgLkup/` },
    { label: 'NCSBE 2026 candidate listing', url: LISTING(2026) }, { label: 'NCSBE 2024 candidate listing', url: LISTING(2024) },
  ];
  const listing = [2026, 2024].flatMap(y => table(L.get(ST, LISTING(y), `Candidate_Listing_${y}.csv`)).map(r => ({ ...r, y })));
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const unmatched = [], filers = [], checks = [];
  for (const p of roster) {
    // 1. the seat's candidate in the NCSBE candidate listing (2026 first, else 2024), by last name and first/nick name
    const contest = p.office === 'lower' ? /^NC HOUSE OF REPRESENTATIVES DISTRICT 0*(\d+)$/ : p.office === 'upper' ? /^NC STATE SENATE DISTRICT 0*(\d+)$/ : null;
    const pw = words(p.name.replace(/"[^"]*"/g, ' ').replace(/\([^)]*\)/g, ' ')), plast = pw[pw.length - 1], pfirst = pw[0];
    const nick = (/"([^"]+)"/.exec(p.name) || [])[1];
    const seat = listing.filter(r => contest ? (contest.exec(r.contest_name) || [])[1] === String(p.district) : r.contest_name === STATEWIDE[p.office]);
    const lc = seat.filter(r => words(r.last_name).join(' ') === plast || words(r.last_name).includes(plast));
    // the seat and last name already match; the roster's first name may be the listing's first, middle, nick or ballot name, or a short form of the first (Jeff for Jeffrey, Tim for Timothy)
    const firstOk = r => [r.first_name, r.middle_name, r.nick_name, r.name_on_ballot.replace(/^(MRS?|MS|DR)\.?\s+/i, ''), (/\(([^)]+)\)/.exec(r.name_on_ballot) || [])[1]].filter(Boolean).map(x => words(x)[0]).some(x => x === pfirst || (nick && x === words(nick)[0]))
      || (pfirst.length >= 3 && words(r.first_name)[0].startsWith(pfirst));
    const people = [...new Map(lc.filter(firstOk).map(r => [`${norm(r.first_name)}|${norm(r.last_name)}`, r])).values()];
    if (people.length !== 1) { unmatched.push(`${p.name} (${p.office} ${p.district || ''}: ${people.length} candidate-listing matches)`); continue; }
    const cand = people[0], legalFirst = words(cand.first_name)[0], legalLast = words(cand.last_name);
    // 2. the candidate's state-level candidate committee, by the candidate name NCSBE records for it
    // NCSBE writes committee candidate names many ways ("REBECCA A CARNEY (BECKY)", "ELDON "BUCK" NEWTON 3", "TED DAVIS JR"):
    // same last name, and the committee's first name or nickname is one of the candidate's names
    const candNames = new Set([legalFirst, ...words(cand.nick_name), words(cand.name_on_ballot)[0], ...words((/\(([^)]+)\)/.exec(cand.name_on_ballot) || [])[1]), pfirst, ...(nick ? words(nick) : [])].filter(Boolean));
    const loose = (await search(cand.last_name)).filter(c => /^STA-/.test(c.SBoEID) && /-C-\d+$/.test(c.SBoEID) && c.CandName).map(c => ({ c, n: candName(c.CandName) }))
      .map(x => { const m = /\(([^,()]+),\s*([^()]*)\)\s*$/.exec(x.c.OrgName); if (m && words(m[1]).pop() === x.n.last) x.n.alt = words(m[2].replace(/"/g, ' ')).slice(0, 1); return x; }) // "COMMITTEE TO ELECT YA LIU (LIU, YA)"
      .filter(({ n }) => n.last === legalLast[legalLast.length - 1] && [n.first, ...n.nicks, ...(n.alt || [])].some(x => candNames.has(x)));
    // when two of those committees file over the same period, keep the one whose middle name or nickname also fits the candidate
    // (John Steven "Steve" Tyson, not John M. Tyson; Philip E. Berger, not Philip Berger Jr.)
    const mid = words(cand.middle_name)[0] || (words(cand.name_on_ballot).length > 2 ? words(cand.name_on_ballot)[1] : '');
    const strict = loose.filter(({ n }) => n.nicks.some(x => candNames.has(x)) || n.mid.some(x => (mid && x[0] === mid[0] && (x.length === 1 || mid.length === 1 || x === mid)) || [...candNames].some(y => y.length > 2 && x.startsWith(y))));
    const pick = async list => {
      const out = [];
      for (const { c } of list) {
        const ds = docs(c).filter(d => d.DocumentType === 'Disclosure Report' && d.ReportType !== '48-Hour Notice' /* contribution notice, not a period summary */ && d.DataLink && iso(d.PeriodStartDate) >= '2025-01-01');
        // one filing per period: an amendment (higher data id) replaces the earlier one
        const per = new Map();
        for (const d of ds) { const k = d.PeriodStartDate + '|' + d.PeriodEndDate; if (!per.has(k) || +d.DataLink > +per.get(k).DataLink) per.set(k, d); }
        const reps = [...per.values()].sort((a, b) => iso(a.PeriodStartDate).localeCompare(iso(b.PeriodStartDate)));
        if (reps.length) out.push({ c, reps });
      }
      return out;
    };
    const overlaps = ws => { const all = ws.flatMap(w => w.reps).sort((a, b) => iso(a.PeriodStartDate).localeCompare(iso(b.PeriodStartDate))); return all.some((r, i) => i && iso(r.PeriodStartDate) <= iso(all[i - 1].PeriodEndDate)); };
    // several committees are one candidate's only when NCSBE files them under the same candidate id (STA-XXXXXX-C-001, -002 ...)
    const onePerson = ws => new Set(ws.map(w => w.c.SBoEID.split('-')[1])).size <= 1;
    let withReps = await pick(loose);
    if (withReps.length > 1 && (!onePerson(withReps) || overlaps(withReps))) { const s = await pick(strict); if (s.length) withReps = s; }
    if (!onePerson(withReps)) { unmatched.push(`${p.name} (${p.office} ${p.district || ''}: committees of different candidate ids fit the name: ${withReps.map(w => w.c.SBoEID).join(', ')})`); continue; }
    const comms = loose.map(x => x.c);
    if (!withReps.length) { unmatched.push(`${p.name} (${p.office} ${p.district || ''}: no committee with 2025-26 report data among ${comms.map(c => c.SBoEID).join(', ') || 'none'})`); continue; }
    // a candidate who closed one committee and opened another has two; they are used together only when their report periods follow one another without overlap
    withReps.sort((a, b) => iso(a.reps[0].PeriodStartDate).localeCompare(iso(b.reps[0].PeriodStartDate)));
    const all = withReps.flatMap(w => w.reps.map(r => ({ r, w })));
    const overlap = all.some((x, i) => i && iso(x.r.PeriodStartDate) <= iso(all[i - 1].r.PeriodEndDate));
    if (overlap) { unmatched.push(`${p.name} (${p.office} ${p.district || ''}: report periods overlap among ${withReps.map(w => w.c.SBoEID).join(', ')})`); continue; }
    const c = withReps[withReps.length - 1].c;
    const tot = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    let prev = null, raised = 0, spent = 0;
    const from = iso(all[0].r.PeriodStartDate), seen = new Set();
    for (const { c: cc, reps } of withReps) {
    let sumRec = 0, sumExp = 0;
    for (const r of reps) {
      const s = sum(r.DataLink), g = k => { if (!s[k]) throw new Error(`report ${r.DataLink}: no line ${k}`); return s[k]; };
      const beg = g('Cash on Hand at Beginning').p, tr = g('Total Receipts').p, te = g('Total Expenditures').p, end = g('Cash on Hand at End of Reporting Period').p;
      const tag = `${r.ReportYear} ${r.ReportType} (data ${r.DataLink}, ${iso(r.PeriodStartDate)}..${iso(r.PeriodEndDate)})`;
      checks.push({ who: p.id, what: `${tag}: beginning cash + total receipts − total expenditures = ending cash`, ours: $(beg + tr - te), official: $(end) });
      if (prev) checks.push({ who: p.id, what: `${tag} beginning cash = previous report ${prev.r.DataLink} ending cash`, ours: $(beg), official: $(prev.end) });
      const items = rec(r.DataLink);
      // "Is Prior" = X marks earlier contributions, already counted in an earlier report's aggregated line, now itemized because the donor crossed the threshold
      // loan proceeds are a separate schedule (not in this export); "Contribution to be Reimbursed" is the summary's
      // "Contributions to be Refunded" line, which is outside Total Receipts
      const cur = items.filter(x => !String(x['Is Prior'] || '').trim() && x['Receipt Type Desc'] !== 'Contribution to be Reimbursed');
      checks.push({ who: p.id, what: `${tag}: itemized receipt lines (excluding prior-period items and contributions to be refunded) = stated Total Receipts − Loan Proceeds`, ours: $(cur.reduce((a, x) => a + cents(x.Amount), 0)), official: $(tr - g('Loan Proceeds').p) });
      for (const x of items) {
        if (String(x['Is Prior'] || '').trim()) { const k = `${x.Name}|${x.Date}|${x.Amount}`; if (iso(x.Date) < from || seen.has(k)) continue; seen.add(k); } else seen.add(`${x.Name}|${x.Date}|${x.Amount}`);
        const k = KIND[x['Receipt Type Desc']]; if (!k && !/Contribution/i.test(x['Receipt Type Desc'])) continue;
        const a = cents(x.Amount); kinds[k || 'other'] += a;
        const n = String(x.Name || '').replace(/\s+/g, ' ').trim(); if (n && !/^Aggregated /i.test(n)) tot.set(n, (tot.get(n) || 0) + a);
      }
      sumRec += tr; sumExp += te; prev = { r, s, end };
    }
    const ls = prev.s;
    checks.push({ who: p.id, what: `${cc.SBoEID}: sum of ${reps.length} reports' period Total Receipts = report ${prev.r.DataLink} cycle-to-date Total Receipts`, ours: $(sumRec), official: $(ls['Total Receipts'].c) });
    checks.push({ who: p.id, what: `${cc.SBoEID}: sum of ${reps.length} reports' period Total Expenditures = report ${prev.r.DataLink} cycle-to-date Total Expenditures`, ours: $(sumExp), official: $(ls['Total Expenditures'].c) });
    raised += ls['Total Receipts'].c; spent += ls['Total Expenditures'].c;
    }
    const ls = prev.s;
    filers.push({
      name: `${cand.first_name} ${cand.last_name}`.replace(/\s+/g, ' '), office: p.office, district: p.district, party: cand.party_candidate || p.party, committee: c.OrgName.replace(/\s*\([^)]*\)\s*$/, ''), id: p.id,
      from, to: iso(prev.r.PeriodEndDate),
      raised: $(raised), spent: $(spent), cash: $(ls['Cash on Hand at End of Reporting Period'].p),
      top: [...tot].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, a]) => [n, $(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: `${B}/CFOrgLkup/DocumentGeneralResult?sid=${c.SBoEID}&ogid=${c.OrgGroupID}`, label: `NCSBE committee documents: ${withReps.map(w => `${w.c.OrgName} [${w.c.SBoEID}]`).join('; ')}` },
    });
  }
  if (unmatched.length) console.log('not matched:', unmatched.length, unmatched.join('; '));
  L.write(ST, { authority: 'North Carolina State Board of Elections (NCSBE)', cycle: '2025–26', sources, filers, checks });
}
main().catch(e => { console.error(e); process.exit(1); });
