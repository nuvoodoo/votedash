'use strict';
// Georgia: Government Transparency and Campaign Finance Commission ("State Ethics Commission"), PeachFile
// (peachfile.ethics.ga.gov), the filing system in use since its 2026 launch. Its public API publishes:
//  - the candidate list (PublicGridDownload/DownloadPublicGridData, CandidatesPublicGrid): one row per candidate committee
//    per election cycle as the Commission defines it, with office sought, jurisdiction, district, party and the
//    Commission's own Contributions / Expenditures / Ending Cash Balance for that cycle;
//  - the bulk data files (ExportPublicData/GetExportPublicDownloadData) by filing year: every contribution, loan and
//    interest transaction (TCON) and every expenditure (TEXP).
// Every candidate committee in the candidate list ships (state, statewide, county and municipal offices), one record per
// committee per cycle, with every contributor and payee from the bulk files. Checks: our summed contributions and
// expenditures for the cycle against the candidate list's figures. A failing check is published on the filer.
//  - the non-candidate committee list (CommitteesPublicGrid): every political action committee, party, leadership,
//    independent, individual/other, ballot question and constitutional amendment committee, one row per committee per
//    filing cycle, with the Commission's own Contributions / Total Expenditures / Cash On Hand;
//  - the local filings list (LocalFilingsPublicGrid): campaign finance documents (CCDR reports, affidavits of exemption,
//    declarations of intent) received by county and municipal filing offices, listed by filer.
// Filings made before PeachFile (2016-2025 cycles) sit in the Commission's legacy record search
// (recordsearch.ethics.ga.gov): its candidate and committee lists, and per registration the transactions GA-legacy.js
// collects. Its bulk export answers 406, from the site's own download page too.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'GA';
const PARTY = { R: 'Republican', D: 'Democratic', I: 'Independent' }; // the roster's party letters, spelled out
const API = 'https://api-peachfile.ethics.ga.gov/api/';
const PUB = 'https://peachfile.ethics.ga.gov/';
const LEGACY_PUB = 'https://recordsearch.ethics.ga.gov';
const LEGACY_API = 'https://api-recordsearch.ethics.ga.gov/api/';
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// POST to the PeachFile API once; the response is kept in RAW/GA/{name}
function post(p, body, name, legacy) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(DIR, { recursive: true });
  const b = path.join(DIR, '.body.json'); fs.writeFileSync(b, JSON.stringify(body));
  execFileSync('curl.exe', ['-s', '-f', '--max-time', '900', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'Accept: application/json, text/plain, */*', '-H', 'Origin: ' + (legacy ? LEGACY_PUB : 'https://peachfile.ethics.ga.gov'), '-A', UA, '--data-binary', '@' + b, '-o', f, (legacy ? LEGACY_API : API) + p], { windowsHide: true });
  fs.rmSync(b, { force: true });
  return f;
}

// The Commission's CSVs end records with CRLF; fields may hold bare line feeds and stray quotes (e.g. ="30802" zip codes),
// so a quote only opens a field at its start and only closes it before a comma or the end of the record.
function fields(line) {
  const out = []; let i = 0; const n = line.length;
  for (;;) {
    if (line[i] === '"') {
      let j = i + 1, v = '';
      for (;;) {
        const k = line.indexOf('"', j);
        if (k < 0) { v += line.slice(j); i = n; break; }
        if (line[k + 1] === '"') { v += line.slice(j, k) + '"'; j = k + 2; continue; }
        if (k + 1 === n || line[k + 1] === ',') { v += line.slice(j, k); i = k + 1; break; }
        v += line.slice(j, k + 1); j = k + 1;
      }
      out.push(v);
    } else { const k = line.indexOf(',', i); if (k < 0) { out.push(line.slice(i)); i = n; } else { out.push(line.slice(i, k)); i = k; } }
    if (i >= n) break;
    i++; if (i === n) { out.push(''); break; }
  }
  return out;
}
// A description holding a CRLF splits a record: a record with too few fields is joined with the next line(s).
async function eachRecord(f, fn) {
  let buf = '', hdr = null, held = null, joins = 0;
  const take = line => {
    if (held != null) { line = held + '\r\n' + line; held = null; }
    const r = fields(line);
    if (!hdr) { hdr = r.map(s => s.trim()); return; }
    if (r.length < hdr.length && joins < 5) { held = line; joins++; return; }
    joins = 0; fn(r, hdr);
  };
  for await (const chunk of fs.createReadStream(f, 'utf8')) {
    buf += chunk; const parts = buf.split('\r\n'); buf = parts.pop();
    for (const line of parts) if (line || held != null) take(line);
  }
  if (buf.trim()) take(buf);
  if (held != null) { const r = fields(held); if (hdr) fn(r, hdr); }
}

const r2 = n => Math.round(n * 100) / 100;
const money = s => { s = String(s || '').trim(); if (!s) return null; const neg = /^\(.*\)$/.test(s) || /^-/.test(s); const v = Number(s.replace(/[^0-9.]/g, '')); return Number.isFinite(v) ? (neg ? -v : v) : null; };
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const person = (last, first, middle) => clean([first, middle, last].filter(x => clean(x)).join(' '));

// candidate-list office -> roster seat
function seat(c) {
  const o = c.office;
  if (/^State Senator$/i.test(o)) return { office: 'upper', district: c.district ? String(+c.district || c.district) : null };
  if (/^State Representative$/i.test(o)) return { office: 'lower', district: c.district ? String(+c.district || c.district) : null };
  if (/^Commissioner of Insurance$/i.test(o)) return { office: 'Commissioner of Insurance and Safety Fire', district: null };
  if (/^Public Service Commissioner$/i.test(o)) return { office: `Public Service Commissioner (District ${+c.district || c.district})`, district: null };
  if (/^Statewide/.test(c.jtype)) return { office: o, district: null };
  // county/municipal/judicial-circuit offices: the jurisdiction as filed, with the district when there is one
  return { office: o, district: [c.jurisdiction, c.district].filter(Boolean).join(' ') || null };
}

(async () => {
  const roster = require('../../../../server/congress/data/state.json').people.filter(p => p.state === ST)
    .map(p => ({ id: p.id, name: p.name, party: p.party, district: p.district, office: p.kind === 'leg' ? p.role : p.office }));

  // candidate list (one row per committee per cycle, with the Commission's own totals)
  const gridBody = { c: { publicGridName: 'CandidatesPublicGrid', candidateCommitteeSearchFilter: { pageNumber: 1, pageSize: 100000, filerTypeCode: 'CAN' }, fileName: 'CandidateDownload', type: 'CSV' },
    n: { publicGridName: 'CommitteesPublicGrid', candidateCommitteeSearchFilter: { pageNumber: 1, pageSize: 100000, filerTypeCode: null }, fileName: 'CommitteeDownload', type: 'CSV' },
    l: { publicGridName: 'LocalFilingsPublicGrid', localFilingDetailsSearch: { pageNumber: 1, pageSize: 100000 }, fileName: 'LocalFilings', type: 'CSV' } };
  const GRID = 'PublicGridDownload/DownloadPublicGridData';
  const readCand = (f) => {
    const ctext = fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
    const asOf = (/^Candidate Download as of (.*)$/m.exec(ctext) || [])[1] || null;
    const crows = L.csv(ctext.split(/\r?\n/).slice(1).join('\n')); const ch = crows[0], cx = n => ch.indexOf(n);
    const cand = []; // rows
    for (const r of crows.slice(1)) {
      if (r.length < ch.length) continue;
      const c = {
        fid: clean(r[cx('Filing Entity Id')]), last: clean(r[cx('Candidate Last Name')]), first: clean(r[cx('Candidate First Name')]), middle: clean(r[cx('Candidate Middle Name')]),
        ballot: clean(r[cx('Name On Ballot')]), committee: clean(r[cx('Candidate Committee Name')]), jtype: clean(r[cx('Jurisdiction Type')]), office: clean(r[cx('Office Sought')]),
        jurisdiction: clean(r[cx('Jurisdiction')]), district: clean(r[cx('District')]), party: clean(r[cx('Party Affiliation')]),
        raised: money(r[cx('Contributions')]), spent: money(r[cx('Expenditures')]), cash: money(r[cx('Ending Cash Balance')]), cycle: clean(r[cx('Election Cycle')]), status: clean(r[cx('Account Status')]),
        treasurer: person(r[cx('Treasurer Last Name')], r[cx('Treasurer First Name')]), chair: person(r[cx('Chair Person Last Name')], r[cx('Chair Person First Name')]),
        caddr: clean([r[cx('Candidate Committee Address1')], r[cx('Candidate Committee Address2')], r[cx('Candidate Committee City')], r[cx('Candidate Committee State Code')], r[cx('Candidate Committee Zip Code')]].filter(s => clean(s)).join(', ')),
      };
      c.name = person(c.last, c.first, c.middle); Object.assign(c, { seat: seat(c) });
      cand.push(c);
    }
    return { cand, asOf };
  };
  const readNc = (f) => {
    const ntext = fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
    const nAsOf = (/^Non-Candidate Committee Download as of (.*)$/m.exec(ntext) || [])[1] || null;
    const nrows = L.csv(ntext.split(/\r?\n/).slice(1).join('\n')); const nh = nrows[0], nx = n => nh.indexOf(n);
    const ncRows = [];
    for (const r of nrows.slice(1)) {
      if (r.length < nh.length) continue;
      const g = n => clean(r[nx(n)]);
      ncRows.push({ fid: g('Filer Entity Id'), name: g('Committee Name'), type: g('Committee Type'), role: g('Leadership Role') || null, party: g('Party Affiliation') || null,
        ballot: g('Ballot Question Name') || null, ballotText: g('Ballot Question Description') || null, stance: g('Stance') || null,
        raised: money(r[nx('Contributions')]), spent: money(r[nx('Total Expenditures')]), cash: money(r[nx('Cash On Hand')]), cycle: g('Filing Cycle'), status: g('Account Status'),
        treasurer: person(g('Committee Treasurer Last Name'), g('Committee Treasurer First Name')), chair: person(g('Committee Chair Person Last Name'), g('Committee Chair Person First Name')),
        caddr: clean([g('Committee Mailing Address1'), g('Committee Mailing Address2'), g('Committee City'), g('Committee State Code'), g('Committee Zip Code')].filter(s => clean(s)).join(', ')) });
    }
    return { ncRows, nAsOf };
  };
  const { cand, asOf } = readCand(post(GRID, gridBody.c, 'peach-candidates.csv'));
  const byFid = new Map(); for (const c of cand) { const a = byFid.get(c.fid) || []; a.push(c); byFid.set(c.fid, a); }
  console.log('candidate list', asOf, cand.length, 'rows,', byFid.size, 'committees');
  // the Commission lists some committees twice for one cycle (a row with the cycle's money and a row of zeros, or
  // repeated rows): the row stating the money is the record's figures, every other row is kept as a further listing
  const mag = c => Math.abs(c.raised || 0) + Math.abs(c.spent || 0) + Math.abs(c.cash || 0);
  const byFC = new Map();
  for (const c of cand) { const k = c.fid + '|' + c.cycle; const a = byFC.get(k) || []; a.push(c); byFC.set(k, a); }
  for (const a of byFC.values()) a.sort((x, y) => mag(y) - mag(x));

  // non-candidate committee list (one row per committee per filing cycle, with the Commission's own totals)
  const { ncRows, nAsOf } = readNc(post(GRID, gridBody.n, 'peach-committees.csv'));
  const ncBy = new Map(); for (const c of ncRows) { const a = ncBy.get(c.fid) || []; a.push(c); ncBy.set(c.fid, a); }
  console.log('committee list', nAsOf, ncRows.length, 'rows,', ncBy.size, 'committees');

  // the Commission's legacy record search (recordsearch.ethics.ga.gov) publishes the same lists for the filings made
  // before PeachFile; its entity ids are its own and its rows are published as the Commission states them
  const { cand: lcand, asOf: lAsOfC } = readCand(post(GRID, gridBody.c, 'legacy-candidates.csv', true));
  const { ncRows: lncRows, nAsOf: lAsOfN } = readNc(post(GRID, gridBody.n, 'legacy-committees.csv', true));
  console.log('legacy candidate list', lAsOfC, lcand.length, 'rows; legacy committee list', lAsOfN, lncRows.length, 'rows');

  // local filings list (documents received by county and municipal filing offices)
  const lf = post(GRID, gridBody.l, 'peach-localfilings.csv');
  const ltext = fs.readFileSync(lf, 'utf8').replace(/^﻿/, '');
  const lAsOf = (/^Local_Filing Download as of (.*)$/m.exec(ltext) || [])[1] || null;
  const lrows = L.csv(ltext.split(/\r?\n/).slice(1).join('\n')); const lh = lrows[0], lx = n => lh.indexOf(n);
  const localDocs = lrows.slice(1).filter(r => r.length >= lh.length).map(r => ({ office: clean(r[lx('Local Filing Office Name')]), filer: clean(r[lx('Filer Name')]), doc: clean(r[lx('Document Name')]), date: iso(r[lx('Date Received')]), type: clean(r[lx('Document Type')]) }));
  console.log('local filings', lAsOf, localDocs.length, 'documents');

  // officeholder links: the roster seat and the same last name, one Commission filer for that seat
  const link = new Map();
  for (const p of roster) {
    const last = norm(p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ').pop();
    const hits = cand.filter(c => c.seat.office === p.office && (p.office === 'upper' || p.office === 'lower' ? c.seat.district === String(p.district) : true) && norm(c.last.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ').pop() === last);
    const ids = [...new Set(hits.map(c => c.fid))];
    if (ids.length === 1) link.set(ids[0], p);
  }

  // bulk transaction files, every filing year the Commission lists
  const dl = JSON.parse(fs.readFileSync(post('PublicFiledReportAndDownload/GetDataDownloadDetails', { pageNumber: 1, pageSize: 100 }, 'peach-downloads.json'), 'utf8'));
  const files = [];
  for (const it of dl.data.items.filter(x => x.transactionTypeCode === 'TCON' || x.transactionTypeCode === 'TEXP'))
    for (const y of String(it.year).split(',').map(s => s.trim()).filter(Boolean))
      files.push({ code: it.transactionTypeCode, y, f: post('ExportPublicData/GetExportPublicDownloadData', { transactionTypeCode: it.transactionTypeCode, type: 'CSV', filingYear: y }, `peach-${it.transactionTypeCode}-${y}.csv`), extracted: it.dataExtractedDate });

  // which of a committee's cycles a transaction belongs to: the cycle whose label carries its election year (the
  // supplemental cycle carries 2018-2024), a special election's cycle for a special election's transaction
  const cycleOf = (fid, year, etype, date, by = byFid) => {
    const rows = by.get(fid) || [];
    if (rows.length === 1) return rows[0].cycle;
    let y = +year;
    // a transaction filed with no election year belongs to the committee's next cycle on or after its date
    if (!y && iso(date)) { const next = rows.map(c => (/^(\d{4})(?!\s*-)/.exec(c.cycle) || [])[1]).filter(v => v && +v >= +iso(date).slice(0, 4)).sort()[0]; if (next) year = y = +next; }
    const has = c => { const m = /^(\d{4})\s*-\s*(\d{4})/.exec(c.cycle); return m ? y >= +m[1] && y <= +m[2] : (/^(\d{4})/.exec(c.cycle) || [])[1] === String(year); };
    const hit = rows.filter(has);
    const sp = hit.filter(c => /special/i.test(c.cycle) === /special/i.test(etype || ''));
    if (sp.length) return sp[0].cycle;
    if (hit.length) return hit[0].cycle;
    return `${year || 'no election year'} ${etype || ''} (election as filed)`.replace(/\s+/g, ' ');
  };

  const recs = new Map(); // fid|cycle -> record
  const rec = (fid, cycle, filedName, committee) => {
    const k = fid + '|' + cycle; let x = recs.get(k);
    if (!x) recs.set(k, x = { fid, cycle, filedName, committee, con: new Map(), pay: new Map(), conSum: 0, expSum: 0, from: null, to: null, n: 0, kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 } });
    return x;
  };
  const nrecs = new Map(); // non-candidate committees: fid|cycle -> record
  const nrec = (fid, cycle, filedName, sub) => {
    const k = fid + '|' + cycle; let x = nrecs.get(k);
    if (!x) nrecs.set(k, x = { fid, cycle, filedName, sub, con: new Map(), pay: new Map(), tgt: new Map(), conSum: 0, expSum: 0, from: null, to: null, n: 0, kinds: { individual: 0, committee: 0, party: 0, self: 0, other: 0 } });
    return x;
  };
  const span = (x, d) => { const t = iso(d); if (!t) return; if (!x.from || t < x.from) x.from = t; if (!x.to || t > x.to) x.to = t; };
  let bad = 0, rowsN = 0;
  for (const F of files) {
    await eachRecord(F.f, (r, h) => {
      rowsN++;
      if (r.length !== h.length) bad++;
      const o = {}; h.forEach((k, i) => { o[k] = r[i]; });
      const isC = /^Candidate/i.test(o['Registration Type'] || '');
      const fid = clean(o['Filing Entity ID'] || o['Filing Entity Id']);
      const amt = money(o['Transaction Amount']); const tt = clean(o['Transaction Type']), sub = clean(o['Transaction Sub Type']);
      if (!isC && amt == null) { // an independent expenditure's detail line names the candidate or measure it supports or opposes
        const who = clean(o['Candidate/Measure Mentioned in the Independent Expenditure']);
        if (!who) return;
        const t = nrec(fid, cycleOf(fid, clean(o['Election Year']), clean(o['Election Type']), o['Transaction Date'], ncBy), clean(o['Filing Entity Name']), clean(o['Registration Subtype'] || o['Registration Sub-Type']));
        const k = [clean(o.Stance), who, clean(o['Candidate Office Sought'])].join('|'); const e = t.tgt.get(k) || [clean(o.Stance), who, clean(o['Candidate Office Sought']), 0]; e[3]++; t.tgt.set(k, e);
        return;
      }
      const x = isC ? rec(fid, cycleOf(fid, clean(o['Election Year']), clean(o['Election Type']), o['Transaction Date']), clean(o['Filing Entity Name']), clean(o['Campaign Committee Name']))
        : nrec(fid, cycleOf(fid, clean(o['Election Year']), clean(o['Election Type']), o['Transaction Date'], ncBy), clean(o['Filing Entity Name']), clean(o['Registration Subtype'] || o['Registration Sub-Type']));
      if (amt == null) return; // credit card / reimbursement detail lines carry the end recipient's amount only
      x.n++; span(x, o['Transaction Date']);
      if (F.code === 'TCON' && /^(Loan|Interest)/i.test(tt)) { // loans and interest are listed one by one: [name, amount, 1, place, nature, date]
        (x.loans ||= []).push([person(o['Contributor Last Name'], o['Contributor First Name'], o['Contributor Middle Name']) || clean(o['Financial Institution Name']) || '(name not filed)', amt, 1, clean([o['Contributor Address City'], o['Contributor Address State']].filter(s => clean(s)).join(', ')), tt, iso(o['Transaction Date'])]);
        if (/^Loan Payment/i.test(tt)) x.repaid = (x.repaid || 0) + amt;
        return;
      }
      if (F.code === 'TCON') {
        if (!/^(Contribution|Return Contribution)$/i.test(tt)) return; // loans and interest are not contributions
        x.conSum += amt;
        const nm = /Unitemized/i.test(sub) ? 'Unitemized contributions' : /Anonymous/i.test(sub) ? 'Anonymous contributions' : person(o['Contributor Last Name'], o['Contributor First Name'], o['Contributor Middle Name']) || '(name not filed)';
        const k = norm(nm) || nm; const e = x.con.get(k) || [nm, 0, 0, clean([o['Contributor Address City'], o['Contributor Address State']].filter(s => clean(s)).join(', ')), clean([o['Contributor/Person Responsible for Loan Employer'], o['Contributor/Person Responsible for Loan Occupation']].filter(s => clean(s)).join(' / '))];
        e[1] += amt; e[2]++; x.con.set(k, e);
        const t = clean(o['Contributor Type']).toLowerCase();
        const kind = /individual/.test(t) ? 'individual' : /party/.test(t) ? 'party' : /candidate|self/.test(t) ? 'self' : /committee|pac|corporation|business/.test(t) ? 'committee' : 'other';
        x.kinds[kind] += amt;
      } else {
        if (!/Expenditure/i.test(tt)) return;
        x.expSum += amt;
        const nm = /Unitemized/i.test(sub) ? 'Unitemized expenditures' : person(o['Payee Last Name'], o['Payee First Name'], o['Payee Middle Name']) || '(payee not filed)';
        const k = norm(nm) || nm; const e = x.pay.get(k) || [nm, 0, 0, clean(o.Purpose)];
        e[1] += amt; e[2]++; x.pay.set(k, e);
      }
    });
  }
  console.log('transactions read', rowsN, 'records whose field count differs from the header', bad);

  // every candidate-list row is a record, with or without transactions
  for (const c of cand) rec(c.fid, c.cycle, c.committee || c.name, c.committee);
  for (const c of ncRows) nrec(c.fid, c.cycle, c.name, c.type);

  const filers = [], checks = [], notes = [];
  for (const x of recs.values()) {
    const listed = byFC.get(x.fid + '|' + x.cycle) || [];
    const c = listed[0] || (byFid.get(x.fid) || [])[0] || null;
    const further = listed.slice(1).filter(o => o.raised !== c.raised || o.spent !== c.spent || o.cash !== c.cash || o.status !== c.status || o.committee !== c.committee)
      .map(o => ({ committee: o.committee || null, status: o.status, raised: o.raised, spent: o.spent, cash: o.cash }));
    const rk = `c|${x.fid}|${x.cycle}`;
    const p = link.get(x.fid);
    const who = p ? p.id : (c ? c.name : x.filedName);
    const contributors = [...x.con.values()].map(e => [e[0], r2(e[1]), e[2], e[3], e[4]]).sort((a, b) => b[1] - a[1]);
    const payees = [...x.pay.values()].map(e => [e[0], r2(e[1]), e[2], e[3]]).sort((a, b) => b[1] - a[1]);
    const stated = c && c.cycle === x.cycle ? c : null;
    const tag = `[filer ${x.fid}] ${x.cycle}`;
    if (stated) {
      checks.push({ rec: rk, who, cycle: x.cycle, what: `${tag}: contributions in the bulk data (itemized, unitemized, in-kind, anonymous, less returns) = Contributions on the candidate list`, ours: r2(x.conSum), official: r2(stated.raised) });
      checks.push({ rec: rk, who, cycle: x.cycle, what: `${tag}: expenditures and loan payments in the bulk data = Expenditures on the candidate list`, ours: r2(x.expSum + (x.repaid || 0)), official: r2(stated.spent) });
    }
    filers.push({
      rec: rk,
      name: p ? p.name : (c ? c.name : x.filedName), filed_as: c ? c.name : x.filedName, filer_id: x.fid, id: p ? p.id : null,
      office: c ? c.seat.office : null, district: c ? c.seat.district : null, party: p ? PARTY[p.party] || p.party : (c ? c.party || null : null),
      ...(c && c.jtype !== 'State' && c.jtype !== 'Statewide' ? { local: true } : {}),
      committee: x.committee || (c && c.committee) || x.filedName, cycle: x.cycle, from: x.from, to: x.to,
      raised: stated ? stated.raised : null, spent: stated ? stated.spent : null, cash: stated ? stated.cash : null,
      ...(further.length ? { further_listings: further } : {}),
      kinds: x.conSum ? Object.fromEntries(Object.entries(x.kinds).map(([k, v]) => [k, r2(v)])) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees, ...(x.loans ? { loans: x.loans } : {}),
      src: { url: PUB, label: `Georgia Government Transparency and Campaign Finance Commission, PeachFile: ${x.committee || (c && c.committee) || x.filedName}, ${x.cycle}${c ? `, ${c.office}${c.jurisdiction ? ' (' + c.jurisdiction + ')' : ''}` : ''}` },
    });
  }
  // non-candidate committees: the Commission's own committee-type label is the office and the type
  for (const x of nrecs.values()) {
    const rows = ncBy.get(x.fid) || [];
    const row = rows.find(r => r.cycle === x.cycle) || null;
    const contributors = [...x.con.values()].map(e => [e[0], r2(e[1]), e[2], e[3], e[4]]).sort((a, b) => b[1] - a[1]);
    const payees = [...x.pay.values()].map(e => [e[0], r2(e[1]), e[2], e[3]]).sort((a, b) => b[1] - a[1]);
    const type = row ? row.type : x.sub || null;
    const name = row ? row.name : x.filedName;
    const tag = `[filer ${x.fid}] ${x.cycle}`;
    if (row) {
      checks.push({ rec: `n|${x.fid}|${x.cycle}`, who: name, cycle: x.cycle, what: `${tag}: contributions in the bulk data (itemized, unitemized, in-kind, anonymous, less returns) = Contributions on the committee list`, ours: r2(x.conSum), official: r2(row.raised) });
      checks.push({ rec: `n|${x.fid}|${x.cycle}`, who: name, cycle: x.cycle, what: `${tag}: expenditures and loan payments in the bulk data = Total Expenditures on the committee list`, ours: r2(x.expSum + (x.repaid || 0)), official: r2(row.spent) });
    }
    filers.push({
      rec: `n|${x.fid}|${x.cycle}`,
      name, filed_as: x.filedName, filer_id: x.fid, id: null, office: type, type, district: null, party: row ? row.party : null,
      local: row && (/local/i.test(row.cycle) || /county or municipal/i.test(row.type)) ? true : null,
      committee: name, cycle: x.cycle, from: x.from, to: x.to,
      raised: row ? row.raised : null, spent: row ? row.spent : null, cash: row ? row.cash : null,
      ...(row && row.role ? { role: row.role } : {}), ...(row && row.ballot ? { ballot: { name: row.ballot, description: row.ballotText, stance: row.stance } } : {}),
      ...(row ? { status: row.status } : {}),
      kinds: x.conSum ? Object.fromEntries(Object.entries(x.kinds).map(([k, v]) => [k, r2(v)])) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees, ...(x.loans ? { loans: x.loans } : {}),
      ...(x.tgt.size ? { targets: [...x.tgt.values()].sort((a, b) => b[3] - a[3]) } : {}),
      src: { url: PUB + 'public/cf/publiccommitte', label: `Georgia Government Transparency and Campaign Finance Commission, PeachFile: ${name}, ${x.cycle}, ${type || 'committee'}` },
    });
  }
  // local filings: campaign finance documents received by county and municipal filing offices (CCDR reports, affidavits of exemption, declarations of intent), one record per filer, filing office and year received
  const lrec = new Map();
  for (const d of localDocs) {
    if (!/^(CCDR|Affidavit of Exemption|DOI)$/i.test(d.type) || !d.date) continue;
    const k = [d.filer, d.office, d.date.slice(0, 4)].join('|'); let x = lrec.get(k);
    if (!x) lrec.set(k, x = { filer: d.filer, office: d.office, year: d.date.slice(0, 4), docs: [] });
    x.docs.push(d);
  }
  for (const x of lrec.values()) {
    x.docs.sort((a, b) => a.date.localeCompare(b.date) || a.doc.localeCompare(b.doc));
    const types = [...new Set(x.docs.map(d => d.type))];
    filers.push({
      name: x.filer, filed_as: x.filer, filer_id: null, id: null, office: null, type: types.join(', '), district: null, party: null, local: true,
      committee: x.office, cycle: `${x.year} local filings`, from: x.docs[0].date, to: x.docs[x.docs.length - 1].date,
      raised: null, spent: null, cash: null, kinds: null, top: [], contributors: [], payees: [],
      documents: x.docs.map(d => [d.doc, d.type, d.date]),
      src: { url: PUB + 'public/cf/localfilings', label: `Georgia Government Transparency and Campaign Finance Commission, PeachFile local filings, received by ${x.office}: ${x.docs.map(d => `${d.date} ${d.type} ${d.doc}`).join('; ')}` },
    });
  }
  // legacy record search: one record per committee per cycle as the Commission lists it, with its own totals
  // itemized transactions come per registration from the record search's public API (GA-legacy.js, RAW/GA/legacy-json);
  // its bulk export answers 406 to the site's own download links
  const LSRC = LEGACY_PUB + '/';
  const lseen = new Set(); let legacyCand = 0, legacyNc = 0, legacyTx = 0;
  const G = require('./GA-legacy');
  const regs = kind => {
    const f = path.join(G.DIR, kind + '.json'), by = new Map();
    if (fs.existsSync(f)) for (const r of JSON.parse(fs.readFileSync(f, 'utf8'))) {
      if (!r.guid || !G.done(path.join(G.DIR, `con-${r.guid}.json`)) || !G.done(path.join(G.DIR, `exp-${r.guid}.json`))) continue;
      const k = r.filerEntityId + '|' + clean(r.filingCycleName); (by.get(k) || by.set(k, []).get(k)).push(r);
    }
    return by;
  };
  const cregs = regs('cand'), mregs = regs('comm'), used = new Set();
  // the registration a list row describes: same filer and cycle, then the same stated totals, then the same office
  const match = (by, row) => {
    const a = (by.get(row.fid + '|' + row.cycle) || []).filter(r => !used.has(r.guid));
    const hit = a.find(r => r.totalContributions === row.raised && r.totalExpenditures === row.spent && (!row.office || clean(r.office) === row.office))
      || a.find(r => r.totalContributions === row.raised && r.totalExpenditures === row.spent) || (row.office ? a.find(r => clean(r.office) === row.office) : a[0]);
    if (hit) used.add(hit.guid);
    return hit || null;
  };
  // the lines of a list row's registrations as contributors, payees, loans and period, with the check against its figures
  const detail = (list, row, rk, who, out) => {
    if (!list.length) return out;
    const read = k => list.flatMap(reg => JSON.parse(fs.readFileSync(path.join(G.DIR, `${k}-${reg.guid}.json`), 'utf8')));
    const con = read('con'), exp = read('exp');
    const cm = new Map(), pm = new Map(), loans = [];
    let cSum = 0, eSum = 0, from = null, to = null;
    const add = (map, nm, amt, more) => { const k = norm(nm) || nm; const e = map.get(k) || [nm, 0, 0, ...more]; e[1] += amt; e[2]++; map.set(k, e); };
    for (const r of [...con, ...exp]) if (/^\d{4}-\d\d-\d\d$/.test(r.d)) { if (!from || r.d < from) from = r.d; if (!to || r.d > to) to = r.d; }
    for (const r of con) {
      const amt = r.a || 0, place = [r.c, r.st].filter(Boolean).join(', ');
      if (r.s !== 'In-Kind') cSum += amt;
      if (r.t === 'LRC') { loans.push([r.n || '(name not filed)', amt, 1, place, r.s, r.d]); continue; }
      if (r.s === 'Interest Earned') continue;
      const nm = /Non-Itemized/i.test(r.s) ? 'Unitemized contributions' : /Anonymous/i.test(r.s) ? 'Anonymous contributions' : r.n || '(name not filed)';
      add(cm, nm, amt, [place, [r.e, r.o].filter(Boolean).join(' / ')]);
    }
    for (const r of exp) {
      const amt = r.a || 0;
      if (r.t === 'EXP' && r.s !== 'In-Kind') eSum += amt;
      add(pm, /Non-Itemized/i.test(r.s) ? 'Unitemized expenditures' : r.n || '(payee not filed)', amt, [r.p || '']);
    }
    legacyTx += con.length + exp.length;
    const done = m => [...m.values()].map(e => { e[1] = r2(e[1]); return e; }).sort((a, b) => b[1] - a[1]);
    out.contributors = done(cm); out.payees = done(pm); out.top = out.contributors.slice(0, 10).map(e => [e[0], e[1]]);
    out.from = from; out.to = to; if (loans.length) out.loans = loans;
    if (row) {
      out.rec = rk;
      const tag = `[filer ${row.fid}] ${row.cycle}`;
      if (row.raised != null) checks.push({ rec: rk, who, cycle: row.cycle, what: `${tag}: contributions, loans and interest listed in the record search (in-kind excluded) = Contributions on the list`, ours: r2(cSum), official: r2(row.raised) });
      if (row.spent != null) checks.push({ rec: rk, who, cycle: row.cycle, what: `${tag}: expenditures listed in the record search (in-kind excluded) = Expenditures on the list`, ours: r2(eSum), official: r2(row.spent) });
    }
    return out;
  };
  // each list row with the registration it describes
  const items = [], nseen = new Set();
  const add = (by, row) => items.push({ by, row, regs: [match(by, row)].filter(Boolean) });
  for (const c of lcand) {
    const k = [c.fid, c.cycle, c.office, c.jurisdiction, c.district, c.committee, c.name].join('|'); if (lseen.has(k)) continue; lseen.add(k);
    add(cregs, c);
  }
  for (const row of lncRows) {
    const k = [row.fid, row.cycle, row.name, row.type].join('|'); if (nseen.has(k)) continue; nseen.add(k);
    add(mregs, row);
  }
  // a filer's further registrations for a cycle are listed with the same totals as the first: those totals cover all of
  // them, so their lines belong to that row's record (one record each would repeat the totals)
  const same = (r, row) => r.totalContributions === row.raised && r.totalExpenditures === row.spent && (!row.office || clean(r.office) === row.office);
  for (const by of [cregs, mregs]) for (const a of by.values()) for (const r of a) {
    if (used.has(r.guid)) continue;
    const of = items.filter(i => i.by === by && i.row.fid === String(r.filerEntityId) && i.row.cycle === clean(r.filingCycleName) && same(r, i.row));
    const t = of.find(i => i.regs.length) || of[0];
    if (t) { t.regs.push(r); used.add(r.guid); }
  }
  for (const { regs: list, row: c } of items.filter(i => i.by === cregs)) {
    legacyCand++;
    filers.push(detail(list, c, `L|${legacyCand}`, c.name, {
      name: c.name, filed_as: c.name, filer_id: c.fid, id: null, office: c.seat.office, district: c.seat.district, party: c.party || null,
      ...(c.jtype !== 'State' && !/^Statewide/.test(c.jtype) ? { local: true } : {}),
      committee: c.committee || c.name, cycle: c.cycle, from: null, to: null,
      raised: c.raised, spent: c.spent, cash: c.cash, status: c.status, kinds: null, top: [], contributors: [], payees: [],
      src: { url: LSRC, label: `Georgia Government Transparency and Campaign Finance Commission, record search: ${c.committee || c.name}, ${c.cycle}, ${c.office}${c.jurisdiction ? ' (' + c.jurisdiction + ')' : ''}` },
    }));
  }
  for (const { regs: list, row } of items.filter(i => i.by === mregs)) {
    legacyNc++;
    const type = row.type || row.cycle;
    filers.push(detail(list, row, `M|${legacyNc}`, row.name, {
      name: row.name, filed_as: row.name, filer_id: row.fid, id: null, office: type, type, district: null, party: row.party,
      local: row.cycle === 'Local Filing Officer' || /county or municipal/i.test(row.type) || /local|municipal|county/i.test(row.cycle) ? true : null,
      committee: row.name, cycle: row.cycle, from: null, to: null, raised: row.raised, spent: row.spent, cash: row.cash,
      ...(row.role ? { role: row.role } : {}), ...(row.ballot ? { ballot: { name: row.ballot, description: row.ballotText, stance: row.stance } } : {}),
      status: row.status, kinds: null, top: [], contributors: [], payees: [],
      src: { url: LSRC, label: `Georgia Government Transparency and Campaign Finance Commission, record search: ${row.name}, ${row.cycle}, ${type}` },
    }));
  }
  // registrations with transactions that no list row describes ship under their own registration
  for (const [by, isCand] of [[cregs, true], [mregs, false]]) for (const a of by.values()) for (const list of Object.values(Object.groupBy(a.filter(r => !used.has(r.guid)), r => [clean(r.office), r.totalContributions, r.totalExpenditures].join('|')))) {
    const r = list[0];
    const name = clean(r.filerName), office = isCand ? clean(r.office) || null : clean(r.filerType) || null;
    const x = detail(list, null, null, name, { name, filed_as: name, filer_id: String(r.filerEntityId), id: null, office, district: isCand ? clean(r.districtName) || null : null,
      party: null, ...(isCand ? {} : { type: office }), committee: clean(r.committeeName) || name, cycle: clean(r.filingCycleName), from: null, to: null,
      raised: r.totalContributions ?? null, spent: r.totalExpenditures ?? null, cash: r.cashOnHand ?? null, status: clean(r.filerStatus), kinds: null, top: [], contributors: [], payees: [],
      src: { url: LSRC, label: `Georgia Government Transparency and Campaign Finance Commission, record search: ${name}, ${clean(r.filingCycleName)}` } });
    if (x.contributors.length || x.payees.length || x.loans) filers.push(x);
  }
  console.log('legacy transaction lines attached', legacyTx);
  filers.sort((a, b) => String(a.office).localeCompare(String(b.office)) || String(a.district).localeCompare(String(b.district)) || String(a.cycle).localeCompare(String(b.cycle)) || a.name.localeCompare(b.name));
  const out = L.write(ST, {
    authority: 'Georgia Government Transparency and Campaign Finance Commission',
    cycle: 'election cycles as the Commission defines them, PeachFile filings',
    sources: [
      { label: `PeachFile candidate list (candidate committees, offices, cycle totals)${asOf ? ', as of ' + asOf : ''}`, url: PUB + 'public/cf/publiccandidate' },
      { label: `PeachFile committee list (political action, party, leadership, independent, individual/other, ballot question and constitutional amendment committees; cycle totals)${nAsOf ? ', as of ' + nAsOf : ''}`, url: PUB + 'public/cf/publiccommitte' },
      { label: `PeachFile local filings (campaign finance documents received by county and municipal filing offices)${lAsOf ? ', as of ' + lAsOf : ''}`, url: PUB + 'public/cf/localfilings' },
      { label: `Legacy record search candidate list (candidate committees filed before PeachFile; cycle totals)${lAsOfC ? ', as of ' + lAsOfC : ''}`, url: LSRC },
      { label: `Legacy record search committee list (political action, party, leadership, independent, individual, ballot question, recall, statewide referendum and constitutional amendment committees, and local filing officers; cycle totals)${lAsOfN ? ', as of ' + lAsOfN : ''}`, url: LSRC },
      ...files.map(F => ({ label: `PeachFile bulk data, ${F.code === 'TCON' ? 'contributions, loans and interest' : 'expenditures'}, filing year ${F.y} (extracted ${String(F.extracted).slice(0, 10)})`, url: PUB + 'public/cf/downloaddata' })),
    ],
    filers, checks, notes,
  });
  // write() attaches failing checks by person; keep on each record only the checks tagged with its own filer and cycle
  for (const f of out.filers) if (f.issues) { f.issues = f.issues.filter(i => i.what.startsWith(`[filer ${f.filer_id}] ${f.cycle}:`)); if (!f.issues.length) delete f.issues; }
  fs.writeFileSync(path.join(__dirname, '..', 'data', ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
  console.log('candidate records', out.filers.filter(f => byFid.has(f.filer_id) && !ncBy.has(f.filer_id)).length, 'non-candidate records', nrecs.size, 'local filing records', lrec.size,
    'filer ids in both lists', [...ncBy.keys()].filter(k => byFid.has(k)).length);
  console.log('filer records', out.filers.length, 'linked', out.filers.filter(f => f.id).length, 'with discrepancies', out.filers.filter(f => f.issues).length,
    'contributor rows', out.filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', out.filers.reduce((s, f) => s + f.payees.length, 0));
})();
