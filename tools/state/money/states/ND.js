'use strict';
// North Dakota — Secretary of State, Campaign Finance Reporting System (CFRS, cfrs.sos.nd.gov; 2025 year-end reports
// onward). Sources: the public committee list (office + district per candidate committee), the filed-report list, each
// Campaign Financial Statement as filed (PDF), and the CFRS bulk data download of contributions by year.
// ND has no election-cycle totals: each candidate files a calendar-year Year-End Report and, in an election year,
// year-to-date Pre-Primary/Pre-General statements (Jan 1 through the report date).
// Period: Jan 1, 2025 through the end of the latest Campaign Financial Statement filed.
// raised = 2025 Year-End Total Receipts + the latest 2026 statement's year-to-date Total Receipts (both as stated).
// spent/cash: candidates report expenditures only on Year-End Reports, and legislative candidates report no balance, so
// spent and cash are set only when the latest statement is a Year-End Report (cash only where it states a balance).
// top = itemized monetary and in-kind contributions in the period from the bulk download, summed by name as filed.
// Checks per filer, for every statement used: (a) contributions in the bulk download dated in the statement's period
// (itemized + lump sums + reimbursements) = the statement's Total Receipts, and in-kind ones = its In-Kind
// Contributions; on Year-End Reports the expenditure categories add up to Total Expenditures, and where a balance is
// stated, starting + receipts − expenditures = ending.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'ND';
const API = 'https://cfrs.sos.nd.gov/api/Public-Service';
const DOC = 'https://cfrs.sos.nd.gov/api/Common-Service/Document/retrieveDocument/';
const ROSTER = process.env.ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/ND.json');
const DIR = path.join(L.RAW, ST);
const HDR = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' };

const cents = v => { const s = String(v).trim(), neg = /^\(.*\)$/.test(s); const n = L.num(s.replace(/[$()]/g, '')); return Number.isFinite(n) ? (neg ? -1 : 1) * Math.round(n * 100) : NaN; };
const $ = c => c / 100;
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^(mr|mrs|ms|dr|hon)\.? /, '').replace(/[^a-z ,]/g, ' ').replace(/\s+/g, ' ').trim();
const cached = async (name, fn) => { const f = path.join(DIR, name); if (fs.existsSync(f) && fs.statSync(f).size) return f; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, await fn()); return f; };
const post = async (p, body) => { const r = await fetch(API + p, { method: 'POST', headers: { ...HDR, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(p + ' ' + r.status); const j = await r.json(); if (!j.isSuccess) throw new Error(p + ' failed'); return j.responseData; };
const OFFICE = { lower: 'State Representative', upper: 'State Senator', 'Governor': 'Governor and Lt. Governor', 'Attorney General': 'Attorney General', 'Secretary of State': 'Secretary of State', 'State Auditor': 'State Auditor', 'State Treasurer': 'State Treasurer', 'Insurance Commissioner': 'Insurance Commissioner', 'Agriculture Commissioner': 'Agriculture Commissioner', 'Tax Commissioner': 'Tax Commissioner', 'Superintendent of Public Instruction': 'Superintendent of Public Instruction', 'Public Service Commissioner': 'Public Service Commissioner' };
const NICK = { dave: 'david', mike: 'michael', jim: 'james', bob: 'robert', dan: 'daniel', steve: 'steven', larry: 'lawrence', randy: 'randall', pat: 'patrick', chuck: 'charles', greg: 'gregory', jeff: 'jeffrey', jeffery: 'jeffrey',mitch: 'mitchell', zac: 'zachary', matt: 'matthew', tom: 'thomas', don: 'donald', doug: 'douglas', ben: 'benjamin', bill: 'william', ron: 'ronald' };
const KIND = { Individual: 'individual', 'Committee/PAC': 'committee', 'Federal PAC': 'committee', 'Party Committee': 'party', Self: 'self', Candidate: 'self' };

// summary lines of a Campaign Financial Statement PDF (first page, content-stream order)
function statement(f) {
  const t = execFileSync('pdftotext', ['-raw', '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
  const g = (re, opt) => { const m = re.exec(t); if (!m) { if (opt) return null; throw new Error(`${path.basename(f)}: no ${re}`); } return m[1] === 'Not Required' ? null : cents(m[1]); };
  return {
    period: (/This is Report Period\s+(\d\d\/\d\d\/\d{4}) - (\d\d\/\d\d\/\d{4})/.exec(t) || []).slice(1).map(d => d.replace(/(\d\d)\/(\d\d)\/(\d{4})/, '$3-$1-$2')),
    office: (/Office Sought \/ Held: (.*)/.exec(t) || [])[1], district: (/^District (.*)$/m.exec(t) || [])[1],
    contributions: g(/^Contributions (\$[\d,.]+)$/m), reimb: g(/Reimbursement of Expenditure\s+\(Section 4\)\s+(\$[\d,.]+)/), receipts: g(/^Total Receipts (\$[\d,.]+)$/m),
    inkind: g(/^In-Kind Contributions (\$[\d,.]+)$/m), expenditures: g(/^Total Expenditures (\$[\d,.]+)$/m),
    cats: ['Advertising', 'Campaign Loan Repayment', 'Miscellaneous', 'Operations', 'Travel'].map(k => g(new RegExp(`^${k} (\\$[\\d,.]+)$`, 'm'))),
    start: g(/^Starting Balance (\(?\$[\d,.]+\)?|Not Required)$/m), end: g(/^Ending Balance (\(?\$[\d,.]+\)?|Not Required)$/m),
  };
}

async function main() {
  const committees = JSON.parse(L.text(await cached('committees.json', async () => JSON.stringify((await post('/Committee/getPublicCandidatesCommitteeDataList', { pageNumber: 1, pageSize: 10000 })).data))));
  const reports = JSON.parse(L.text(await cached('filed-reports.json', async () => JSON.stringify((await post('/AccessReport/getAllFiledReportDataListForPublic', { pageNumber: 1, pageSize: 10000 })).data))));
  const downloads = (await post('/AccessReport/getDataDownloadDataList', { pageNumber: 1, pageSize: 100 })).data;
  const contrib = [];
  for (const y of ['2025', '2026']) {
    const d = downloads.find(x => x.dataType === 'Contributions' && x.year === y); if (!d) throw new Error('no contributions download for ' + y);
    const f = await cached(`Contributions_${y}.csv`, async () => { const u = (await post('/AccessReport/getDataDownloadfile/' + d.id)).fileUrl; return Buffer.from(await (await fetch(u)).arrayBuffer()); });
    const rows = L.csv(L.text(f)).filter(r => r.length > 5); const h = rows.shift(); const ix = Object.fromEntries(h.map((k, i) => [k, i]));
    for (const r of rows) contrib.push({ reg: r[ix.RegistrantID], cat: r[ix.TransactionCategory], date: r[ix.TransactionDate], amt: cents(r[ix.TransactionAmount]), type: r[ix.ContributorPayeeType], name: r[ix.ContributorPayeeName] });
  }
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const cands = committees.filter(c => /^Candidate/.test(c.orgType));
  const unmatched = [], filers = [], checks = [];
  for (const p of roster) {
    const office = OFFICE[p.office]; if (!office) { unmatched.push(`${p.name} (${p.office}: no candidate committee office of that name)`); continue; }
    const w = norm(p.name).replace(/,/g, '').split(' '), last = w[w.length - 1], first = w[0];
    const hits = cands.filter(c => c.office === office && (!/State (Rep|Sen)/.test(office) || c.district === 'District ' + p.district)).filter(c => {
      const [l, f = ''] = norm(c.candidateName).split(','); const fw = f.trim().split(' ')[0];
      return l.trim().split(' ').includes(last) && (fw === first || NICK[first] === fw || NICK[fw] === first || (!!NICK[fw] && NICK[fw] === NICK[first]));
    });
    if (hits.length !== 1) { unmatched.push(`${p.name} (${office} ${p.district || ''}: ${hits.length} candidate committees)`); continue; }
    const c = hits[0];
    const mine = reports.filter(r => r.orgID === c.orgID && r.reportFormType === 'Campaign Financial Statement');
    const pick = re => mine.filter(r => re.test(r.reportFileName)).sort((a, b) => b.reportVersionID - a.reportVersionID)[0];
    const ye = pick(/^2025 Year End Report$/), y26 = pick(/^2026 Pre-General Report$/) || pick(/^2026 Pre-Primary Report$/);
    const use = [ye, y26].filter(Boolean);
    if (!use.length) { unmatched.push(`${p.name} (${c.candidateName}: no 2025-26 Campaign Financial Statement)`); continue; }
    const tot = new Map(), kinds = { individual: 0, committee: 0, party: 0, self: 0, other: 0 };
    let raised = 0;
    for (const r of use) {
      const f = await cached(`statements/${r.documentBarCode}.pdf`, async () => { const j = await (await fetch(DOC + r.documentBarCode, { headers: HDR })).json(); if (!j.isSuccess) throw new Error('document ' + r.documentBarCode); return Buffer.from(j.responseData.base64Data, 'base64'); });
      const s = statement(f);
      const [from, to] = [r.startDate.slice(0, 10), r.endDate.slice(0, 10)];
      if (s.period[0] !== from || s.period[1] !== to) throw new Error(`${r.documentBarCode}: statement period ${s.period} vs list ${from}..${to}`);
      const tag = `${r.reportFileName} (${r.reportStatus}, ${from}..${to}, document ${r.documentBarCode})`;
      const tx = contrib.filter(x => x.reg === c.entityId && x.date >= from && x.date <= to);
      checks.push({ who: p.id, what: `${tag}: bulk-download contributions dated in the period (itemized, lump sums, reimbursements) = stated Total Receipts`, ours: $(tx.filter(x => x.cat !== 'In-Kind').reduce((a, x) => a + x.amt, 0)), official: $(s.receipts) });
      checks.push({ who: p.id, what: `${tag}: bulk-download in-kind contributions dated in the period = stated In-Kind Contributions`, ours: $(tx.filter(x => x.cat === 'In-Kind').reduce((a, x) => a + x.amt, 0)), official: $(s.inkind) });
      checks.push({ who: p.id, what: `${tag}: Contributions + Reimbursement of Expenditure = Total Receipts`, ours: $(s.contributions + s.reimb), official: $(s.receipts) });
      if (r === ye) {
        checks.push({ who: p.id, what: `${tag}: expenditure categories = Total Expenditures`, ours: $(s.cats.reduce((a, x) => a + x, 0)), official: $(s.expenditures) });
        if (s.start != null && s.end != null) checks.push({ who: p.id, what: `${tag}: starting balance + receipts − expenditures = ending balance`, ours: $(s.start + s.receipts - s.expenditures), official: $(s.end) });
      }
      raised += s.receipts; r.s = s;
      for (const x of tx) {
        if (x.cat !== 'Monetary' && x.cat !== 'In-Kind') continue;
        kinds[KIND[x.type] || 'other'] += x.amt;
        const n = String(x.name || '').replace(/\s+/g, ' ').trim(); if (n) tot.set(n, (tot.get(n) || 0) + x.amt);
      }
    }
    const latest = use[use.length - 1], onlyYE = latest === ye;
    filers.push({
      name: c.candidateName.replace(/^(Mr|Mrs|Ms|Dr|Hon)\.? /, ''), office: p.office, district: p.district, party: c.party || p.party, committee: c.orgName || null, id: p.id,
      from: use[0].startDate.slice(0, 10), to: latest.endDate.slice(0, 10),
      raised: $(raised), spent: onlyYE ? $(ye.s.expenditures) : null, cash: onlyYE && ye.s.end != null ? $(ye.s.end) : null,
      top: [...tot].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, a]) => [n, $(a)]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, $(v)])),
      src: { url: 'https://cfrs.sos.nd.gov/public/accessreports', label: `ND SOS CFRS filed reports: ${c.orgName || c.candidateName} (registrant ${c.entityId})` },
    });
  }
  if (unmatched.length) console.log('not matched:', unmatched.length, unmatched.join('; '));
  L.write(ST, {
    authority: 'North Dakota Secretary of State (Campaign Finance Reporting System)', cycle: '2025–26',
    sources: [{ label: 'ND SOS CFRS — committees, filed reports and Campaign Financial Statements', url: 'https://cfrs.sos.nd.gov/public/home' }, { label: 'ND SOS CFRS data download — contributions 2025 and 2026', url: 'https://cfrs.sos.nd.gov/public/accessreports' }],
    filers, checks,
  });
}
main().catch(e => { console.error(e); process.exit(1); });
