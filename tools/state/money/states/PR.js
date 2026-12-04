'use strict';
// Puerto Rico: Oficina del Contralor Electoral (OCE), "Consulta de informes" (serviciosenlinea.oce.pr.gov). Candidate
// committees file quarterly "Informe de ingresos y gastos" reports. For each report the OCE publishes the itemized
// income and expense lists and a generated report (PDF) whose first page states Total de Ingresos and Total de Gastos.
// Checks per report: sum of itemized income = stated Total de Ingresos; sum of itemized expenses = stated Total de Gastos.
// The reports state no cash balance, so cash is left empty.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'PR';
const B = 'https://serviciosenlinea.oce.pr.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const EVENTS = { 10: 2025, 11: 2026 };                 // OCE electoral events "2025/2026 Año no eleccionario"
const POS = { lower: '1', upper: '3', Governor: '4' }; // OCE elective position codes: Representante, Senador, Gobernador
const Q = { 'Enero a marzo': ['01-01', '03-31'], 'Abril a junio': ['04-01', '06-30'], 'Julio a septiembre': ['07-01', '09-30'], 'Octubre a diciembre': ['10-01', '12-31'] };

const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (hay, w) => (' ' + hay + ' ').includes(' ' + w + ' ');
const r2 = n => Math.round(n * 100) / 100;
const money = s => L.num(String(s).replace(/[$]/g, ''));

// --- an OCE web session (the public search pages use an anti-forgery token; no login)
let ck = '', tok = '';
function jar(r) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); ck = [...m.values()].join('; '); }
async function open() {
  const r = await fetch(B + '/PublishedTransaction/Search', { headers: { 'User-Agent': UA } }); jar(r);
  tok = (/name="__RequestVerificationToken"[^>]*value="([^"]+)"/.exec(await r.text()) || [])[1];
  if (!tok) throw new Error('no OCE token');
}
async function post(p, o) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(B + p, { method: 'POST', headers: { 'User-Agent': UA, Cookie: ck, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ ...o, __RequestVerificationToken: tok }).toString() });
      jar(r); return JSON.parse(await r.text());
    } catch (e) { if (i > 2) throw e; await open(); }
  }
}
// cached JSON / PDF in RAW/PR
async function cachedJson(name, fn) {
  const f = path.join(DIR, name); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const v = await fn(); fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); return v;
}
async function reportPdf(id) {
  const f = path.join(DIR, 'pdf', id + '.pdf');
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) {
    for (let i = 0; ; i++) {
      await fetch(B + '/PublishedTransaction/Detail?transactionReportId=' + id, { headers: { 'User-Agent': UA, Cookie: ck } }).then(r => { jar(r); return r.text(); });
      const r = await fetch(B + `/CommonUtility/GenerateReport?entityId=${id}&reportCode=1007&reportName=Informe%20de%20ingresos%20y%20gastos`, { headers: { 'User-Agent': UA, Cookie: ck } });
      const b = Buffer.from(await r.arrayBuffer());
      if (b.slice(0, 5).toString() === '%PDF-') { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); break; }
      if (i > 2) throw new Error('report PDF not returned for ' + id);
      await open();
    }
  }
  return execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8', windowsHide: true });
}
const grid = (p, id) => cachedJson(`${p}-${id}.json`, async () => (await post('/PublishedTransaction/' + p, { sort: '', page: 1, pageSize: 5000, group: '', filter: '', transactionReportId: id })).Data);

(async () => {
  await open();
  // ---- every income-and-expense report of candidate committees for the three offices, 2025 and 2026
  const reports = [];
  for (const [ev, year] of Object.entries(EVENTS)) for (const [office, pos] of Object.entries(POS)) {
    const g = await cachedJson(`list-${ev}-${pos}.json`, async () => (await post('/PublishedTransaction/FillPublishedTransationReportsResultsGrid', { sort: '', page: 1, pageSize: 5000, group: '', filter: '', transactionReportTypeCode: '1', committeeTypeCode: '1', electivePositionCode: pos, committeeId: '', electoralEventId: ev, filingPeriodId: '', loadResult: 'true' })).Data);
    for (const d of g) reports.push({ id: String(d.TransactionReportId), committee: d.CommitteeName.trim().replace(/\s+/g, ' '), number: d.Number, period: d.FilingPeriodDescription, filed: +/\d+/.exec(d.FilingDate)[0], year, office });
  }

  // ---- roster -> committee. Candidates: committees (for the person's office) whose name holds one of the person's
  // surnames; confirmed only when the report itself names a candidate carrying every surname of the roster name and,
  // for district seats, the candidacy names the same district.
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const comms = new Map(); for (const r of reports) { const k = r.office + '|' + r.committee; const a = comms.get(k) || []; a.push(r); comms.set(k, a); }
  const head = new Map();
  const info = async c => {
    if (head.has(c)) return head.get(c);
    const rs = comms.get(c).slice().sort((a, b) => b.filed - a.filed);
    const t = await reportPdf(rs[0].id);
    const cand = (/Nombre del Candidato\s*:\s*(.+)/.exec(t) || [])[1] || '';
    const run = (/Candidatura:\s*(.+?)(\s{2,}|$)/m.exec(t) || [])[1] || '';
    const v = { cand: norm(cand.replace(/\s{2,}.*$/, '')), run: norm(run) };
    head.set(c, v); return v;
  };
  // fetch the generated reports a few at a time (each takes the OCE server several seconds to build)
  const many = async (items, fn, n = 4) => { const q = items.slice(); await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); };
  const poolOf = p => { const sur = norm(p.name).split(' ').slice(1).filter(t => !/^(DE|DEL|LA|LAS|LOS|Y)$/.test(t)); return [...comms.keys()].filter(k => k.startsWith(p.office + '|') && sur.some(s => s.length > 2 && has(norm(k.split('|')[1]), s))); };
  await many([...new Set(roster.flatMap(poolOf))], info);
  const matched = [], notes = [];
  for (const p of roster) {
    const toks = norm(p.name).split(' ');
    const sur = toks.slice(1).filter(t => !/^(DE|DEL|LA|LAS|LOS|Y)$/.test(t));
    const pool = [...comms.keys()].filter(k => k.startsWith(p.office + '|') && sur.some(s => s.length > 2 && has(norm(k.split('|')[1]), s)));
    const ok = [];
    for (const k of pool) {
      const v = await info(k);
      if (!sur.every(s => has(v.cand, s))) continue;
      // the full roster name (first name too) identifies the person even when the committee's 2028 candidacy is for
      // another seat; a nickname (only the surnames match) must also match the seat
      const full = has(v.cand, toks[0]);
      const atl = /ACUMULACION/.test(v.run);
      const d = (/(\d+)\s*$/.exec(v.run) || [])[1];
      const sameSeat = p.office === 'Governor' ? /GOBERNADOR/.test(v.run) : p.district === 'At-Large' ? atl : (!atl && d != null && +d === +p.district);
      if (!full && !sameSeat) continue;
      ok.push(k);
    }
    if (ok.length === 1) matched.push({ p, key: ok[0] });
    else notes.push(`${p.name} (${p.office} ${p.district || ''}): ${ok.length ? 'more than one committee: ' + ok.join(' / ') : 'no committee confirmed' + (pool.length ? ' among ' + pool.map(k => k.split('|')[1] + ' [' + head.get(k).cand + ' / ' + head.get(k).run + ']').join('; ') : '')}`);
  }

  await many(matched.flatMap(m => comms.get(m.key).map(r => r.id)), async id => { await reportPdf(id); await grid('FillIncomeListGrid', id); await grid('FillExpenseListGrid', id); });
  const filers = [], checks = [];
  for (const { p, key } of matched) {
    // latest filing per quarter (an amended report is filed again for the same period)
    const per = new Map();
    for (const r of comms.get(key)) { const k = r.year + ' ' + r.period; const o = per.get(k); if (!o || r.filed > o.filed) per.set(k, r); }
    const qs = [...per.values()].map(r => { const m = /^(.+?) (\d{4})$/.exec(r.period); return { ...r, from: m[2] + '-' + Q[m[1]][0], to: m[2] + '-' + Q[m[1]][1] }; }).sort((a, b) => a.from < b.from ? -1 : 1);
    // quarters must run without a gap
    let gap = false; for (let i = 1; i < qs.length; i++) { const d = new Date(qs[i - 1].to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); if (d.toISOString().slice(0, 10) !== qs[i].from) gap = true; }
    if (gap) { notes.push(`${p.name}: quarterly reports not continuous (${qs.map(q => q.period).join(', ')}); left out`); continue; }
    let raised = 0, spent = 0; const tot = new Map();
    for (const q of qs) {
      const t = await reportPdf(q.id);
      // a total the report leaves blank is a report with no income / no expenses
      const stated = re => { if (!re.test(t)) throw new Error(`no total on report ${q.id}`); const m = new RegExp(re.source + '[ \\t]*\\$([\\d,.\\-]+)').exec(t); return m ? money(m[1]) : 0; };
      const inc = stated(/Total de Ingresos:/), exp = stated(/Total de Gastos:/);
      const ins = await grid('FillIncomeListGrid', q.id), outs = await grid('FillExpenseListGrid', q.id);
      const si = r2(ins.reduce((s, x) => s + x.Amount, 0)), se = r2(outs.reduce((s, x) => s + x.Amount, 0));
      checks.push({ who: p.id, what: `${q.number} (${q.period}): itemized income = Total de Ingresos`, ours: si, official: r2(inc) });
      checks.push({ who: p.id, what: `${q.number} (${q.period}): itemized expenses = Total de Gastos`, ours: se, official: r2(exp) });
      raised += inc; spent += exp;
      for (const x of ins) { const n = String(x.DonorDescription || '').trim().replace(/\s+/g, ' '); if (!n) continue; const k = norm(n); const e = tot.get(k) || [n, 0]; e[1] += x.Amount; tot.set(k, e); }
    }
    const h = head.get(key);
    filers.push({
      name: p.name, office: p.office, district: p.district, party: p.party, committee: key.split('|')[1], id: p.id,
      from: qs[0].from, to: qs[qs.length - 1].to,
      raised: r2(raised), spent: r2(spent), cash: null,
      top: [...tot.values()].map(([n, v]) => [n, r2(v)]).sort((a, b) => b[1] - a[1]).slice(0, 10),
      src: { url: B + '/PublishedTransaction/Detail?transactionReportId=' + qs[qs.length - 1].id, label: `OCE informe ${qs[qs.length - 1].number} (${h.cand})` },
    });
  }
  console.log(notes.join('\n'));
  L.write(ST, {
    authority: 'Oficina del Contralor Electoral de Puerto Rico',
    cycle: '2025–26',
    sources: [{ label: 'OCE: Consulta de informes (informes de ingresos y gastos)', url: B + '/PublishedTransaction/Search' }],
    filers, checks,
  });
})();
