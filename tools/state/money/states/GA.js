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
// Filings made before PeachFile (2016-2025 cycles) sit in the Commission's legacy record search
// (recordsearch.ethics.ga.gov), whose bulk export refuses scripted requests: see scratchpad/money/blocked/GA.json.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'GA';
const API = 'https://api-peachfile.ethics.ga.gov/api/';
const PUB = 'https://peachfile.ethics.ga.gov/';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// POST to the PeachFile API once; the response is kept in RAW/GA/{name}
function post(p, body, name) {
  const f = path.join(DIR, name);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  fs.mkdirSync(DIR, { recursive: true });
  const b = path.join(DIR, '.body.json'); fs.writeFileSync(b, JSON.stringify(body));
  execFileSync('curl.exe', ['-s', '-f', '--max-time', '900', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'Accept: application/json, text/plain, */*', '-H', 'Origin: https://peachfile.ethics.ga.gov', '-A', UA, '--data-binary', '@' + b, '-o', f, API + p], { windowsHide: true });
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
  if (c.jtype === 'Statewide') return { office: o, district: null };
  // county/municipal/judicial-circuit offices: the jurisdiction as filed, with the district when there is one
  return { office: o, district: [c.jurisdiction, c.district].filter(Boolean).join(' ') || null };
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));

  // candidate list (one row per committee per cycle, with the Commission's own totals)
  const cf = post('PublicGridDownload/DownloadPublicGridData', { publicGridName: 'CandidatesPublicGrid', candidateCommitteeSearchFilter: { pageNumber: 1, pageSize: 100000, filerTypeCode: 'CAN' }, fileName: 'CandidateDownload', type: 'CSV' }, 'peach-candidates.csv');
  const ctext = fs.readFileSync(cf, 'utf8').replace(/^\uFEFF/, '');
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
    };
    c.name = person(c.last, c.first, c.middle); Object.assign(c, { seat: seat(c) });
    cand.push(c);
  }
  const byFid = new Map(); for (const c of cand) { const a = byFid.get(c.fid) || []; a.push(c); byFid.set(c.fid, a); }
  console.log('candidate list', asOf, cand.length, 'rows,', byFid.size, 'committees');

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
  const cycleOf = (fid, year, etype) => {
    const rows = byFid.get(fid) || [];
    if (rows.length === 1) return rows[0].cycle;
    const y = +year;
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
  const span = (x, d) => { const t = iso(d); if (!t) return; if (!x.from || t < x.from) x.from = t; if (!x.to || t > x.to) x.to = t; };
  let bad = 0, rowsN = 0;
  for (const F of files) {
    await eachRecord(F.f, (r, h) => {
      rowsN++;
      if (r.length !== h.length) bad++;
      const o = {}; h.forEach((k, i) => { o[k] = r[i]; });
      if (!/^Candidate/i.test(o['Registration Type'] || '')) return;
      const fid = clean(o['Filing Entity ID'] || o['Filing Entity Id']);
      const x = rec(fid, cycleOf(fid, clean(o['Election Year']), clean(o['Election Type'])), clean(o['Filing Entity Name']), clean(o['Campaign Committee Name']));
      const amt = money(o['Transaction Amount']); const tt = clean(o['Transaction Type']), sub = clean(o['Transaction Sub Type']);
      if (amt == null) return; // credit card / reimbursement detail lines carry the end recipient's amount only
      x.n++; span(x, o['Transaction Date']);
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

  const filers = [], checks = [], notes = [];
  for (const x of recs.values()) {
    const c = (byFid.get(x.fid) || []).find(c => c.cycle === x.cycle) || (byFid.get(x.fid) || [])[0] || null;
    const p = link.get(x.fid);
    const who = p ? p.id : (c ? c.name : x.filedName);
    const contributors = [...x.con.values()].map(e => [e[0], r2(e[1]), e[2], e[3], e[4]]).sort((a, b) => b[1] - a[1]);
    const payees = [...x.pay.values()].map(e => [e[0], r2(e[1]), e[2], e[3]]).sort((a, b) => b[1] - a[1]);
    const stated = c && c.cycle === x.cycle ? c : null;
    const tag = `[filer ${x.fid}] ${x.cycle}`;
    if (stated) {
      checks.push({ who, cycle: x.cycle, what: `${tag}: contributions in the bulk data (itemized, unitemized, in-kind, anonymous, less returns) = Contributions on the candidate list`, ours: r2(x.conSum), official: r2(stated.raised) });
      checks.push({ who, cycle: x.cycle, what: `${tag}: expenditures in the bulk data = Expenditures on the candidate list`, ours: r2(x.expSum), official: r2(stated.spent) });
    }
    filers.push({
      name: p ? p.name : (c ? c.name : x.filedName), filed_as: c ? c.name : x.filedName, filer_id: x.fid, id: p ? p.id : null,
      office: c ? c.seat.office : null, district: c ? c.seat.district : null, party: p ? p.party : (c ? c.party || null : null),
      committee: x.committee || (c && c.committee) || x.filedName, cycle: x.cycle, from: x.from, to: x.to,
      raised: stated ? stated.raised : null, spent: stated ? stated.spent : null, cash: stated ? stated.cash : null,
      kinds: x.conSum ? Object.fromEntries(Object.entries(x.kinds).map(([k, v]) => [k, r2(v)])) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      src: { url: PUB, label: `Georgia Government Transparency and Campaign Finance Commission, PeachFile: ${x.committee || (c && c.committee) || x.filedName}, ${x.cycle}${c ? `, ${c.office}${c.jurisdiction ? ' (' + c.jurisdiction + ')' : ''}` : ''}` },
    });
  }
  filers.sort((a, b) => String(a.office).localeCompare(String(b.office)) || String(a.district).localeCompare(String(b.district)) || a.cycle.localeCompare(b.cycle) || a.name.localeCompare(b.name));
  const out = L.write(ST, {
    authority: 'Georgia Government Transparency and Campaign Finance Commission',
    cycle: 'election cycles as the Commission defines them, PeachFile filings',
    sources: [
      { label: `PeachFile candidate list (candidate committees, offices, cycle totals)${asOf ? ', as of ' + asOf : ''}`, url: PUB + 'public/cf/candidates' },
      ...files.map(F => ({ label: `PeachFile bulk data, ${F.code === 'TCON' ? 'contributions, loans and interest' : 'expenditures'}, filing year ${F.y} (extracted ${String(F.extracted).slice(0, 10)})`, url: PUB + 'public/cf/downloaddata' })),
    ],
    filers, checks, notes,
  });
  // write() attaches failing checks by person; keep on each record only the checks tagged with its own filer and cycle
  for (const f of out.filers) if (f.issues) { f.issues = f.issues.filter(i => i.what.startsWith(`[filer ${f.filer_id}] ${f.cycle}:`)); if (!f.issues.length) delete f.issues; }
  fs.writeFileSync(path.join(__dirname, '..', 'data', ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
  console.log('filer records', out.filers.length, 'linked', out.filers.filter(f => f.id).length, 'with discrepancies', out.filers.filter(f => f.issues).length,
    'contributor rows', out.filers.reduce((s, f) => s + f.contributors.length, 0), 'payee rows', out.filers.reduce((s, f) => s + f.payees.length, 0));
})();
