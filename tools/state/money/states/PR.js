'use strict';
// Puerto Rico: Oficina del Contralor Electoral (OCE), "Consulta de informes" (serviciosenlinea.oce.pr.gov).
// Every "Ingresos y gastos" report of every candidate committee (campaign committees and special-election committees)
// for Gobernador, Senador and Representante, in every electoral event the OCE publishes from 2016 on:
// - current system (electoral events 2019 on): for each report the itemized income and expense lists and the generated
//   report (PDF) whose summary page states Total de Ingresos and Total de Gastos, candidate, candidacy and party.
//   Checks per report: itemized income = Total de Ingresos; itemized expenses = Total de Gastos.
// - historic system (2016, 2017, 2018 electoral events): reports listed by candidacy (office and district) with their
//   itemized income and expense lists. The historic system states no report totals, so raised/spent there are the
//   sums of the itemized lists and no check can be made.
// Donor city comes from the OCE donor search (Consulta de donantes). Reports state no cash balance: cash is empty.
// One filer record per committee per electoral event (the OCE's own reporting unit).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'PR';
const B = 'https://serviciosenlinea.oce.pr.gov';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const POS = { 1: 'lower', 3: 'upper', 4: 'Governor' };     // OCE elective position codes: Representante, Senador, Gobernador
const CTYPES = ['1', '10'];                                 // Comité de Campaña / autorizado por Candidato; Comité para Elección Especial
const HIST_EVENTS = { 41: '2016 - Año Electoral', 42: '2017 - Año no eleccionario', 44: '2018 - Año no eleccionario' };
// historic candidacy types (OCE codes): 1 Gobernador; 3-10 Senador Distrito 01-08, 13 Senador por Acumulación;
// 16-40 and 42-56 Representante Distrito 01-40, 57 Representante por Acumulación
const HIST_CAND = { 1: ['Governor', null], 13: ['upper', 'At-Large'], 57: ['lower', 'At-Large'] };
for (let i = 0; i < 8; i++) HIST_CAND[3 + i] = ['upper', String(i + 1)];
for (let d = 1; d <= 40; d++) HIST_CAND[d <= 25 ? 15 + d : 16 + d] = ['lower', String(d)];
const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (hay, w) => (' ' + hay + ' ').includes(' ' + w + ' ');
const r2 = n => Math.round(n * 100) / 100;
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const money = s => L.num(String(s).replace(/[$]/g, ''));
const ms = d => +/-?\d+/.exec(d)[0];

// "Enero a marzo 2025", "Octubre 2024", "P1 Enero-Marzo 2016" -> [from, to]
function period(p) {
  const t = norm(p).toLowerCase(); const y = +/(\d{4})$/.exec(t)[1];
  const ms_ = MES.map(m => t.indexOf(m)).map((i, k) => [i, k]).filter(x => x[0] >= 0).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  if (!ms_.length) return [null, null];
  const a = ms_[0], b = ms_[ms_.length - 1];
  const last = new Date(Date.UTC(y, b + 1, 0)).getUTCDate();
  return [`${y}-${String(a + 1).padStart(2, '0')}-01`, `${y}-${String(b + 1).padStart(2, '0')}-${last}`];
}

// --- an OCE web session (the public search pages carry an anti-forgery token; no login)
let ck = '', tok = '';
function jar(r) { const c = r.headers.getSetCookie().map(x => x.split(';')[0]); const m = new Map(ck.split('; ').filter(Boolean).map(x => [x.split('=')[0], x])); for (const x of c) m.set(x.split('=')[0], x); ck = [...m.values()].join('; '); }
async function open() {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(B + '/PublishedTransaction/Search', { headers: { 'User-Agent': UA } }); jar(r);
      tok = (/name="__RequestVerificationToken"[^>]*value="([^"]+)"/.exec(await r.text()) || [])[1];
      if (tok) return;
    } catch (e) { if (i > 5) throw e; }
    if (i > 5) throw new Error('no OCE token');
    await new Promise(s => setTimeout(s, 3000 * (i + 1)));
  }
}
async function post(p, o) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(B + p, { method: 'POST', headers: { 'User-Agent': UA, Cookie: ck, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ ...o, __RequestVerificationToken: tok }).toString() });
      jar(r); return JSON.parse(await r.text());
    } catch (e) { if (i > 4) throw e; await new Promise(s => setTimeout(s, 3000 * (i + 1))); await open(); }
  }
}
async function cachedJson(name, fn, fresh) {
  const f = path.join(DIR, name); if (!fresh && fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const v = await fn(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); return v;
}
const pdfText = new Map();
async function reportPdf(id) {
  if (pdfText.has(id)) return pdfText.get(id);
  const f = path.join(DIR, 'pdf', id + '.pdf');
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) {
    for (let i = 0; ; i++) {
      try {
        await fetch(B + '/PublishedTransaction/Detail?transactionReportId=' + id, { headers: { 'User-Agent': UA, Cookie: ck } }).then(r => { jar(r); return r.text(); });
        const r = await fetch(B + `/CommonUtility/GenerateReport?entityId=${id}&reportCode=1007&reportName=Informe%20de%20ingresos%20y%20gastos`, { headers: { 'User-Agent': UA, Cookie: ck } });
        const b = Buffer.from(await r.arrayBuffer());
        if (b.slice(0, 5).toString() === '%PDF-') { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); break; }
      } catch (e) { /* retried below */ }
      if (i > 4) throw new Error('report PDF not returned for ' + id);
      await new Promise(s => setTimeout(s, 4000 * (i + 1))); await open();
    }
  }
  const run = (mode, pg) => execFileSync('pdftotext', [mode, '-enc', 'UTF-8', '-f', String(pg), '-l', String(pg), f, '-'], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  const v = { head: run('-layout', 1), sum: run('-raw', 2) };
  pdfText.set(id, v); return v;
}
const grid = (p, id) => cachedJson(`grid/${p}-${id}.json`, async () => (await post('/PublishedTransaction/' + p, { sort: '', page: 1, pageSize: 20000, group: '', filter: '', transactionReportId: id })).Data);
const many = async (items, fn, n = 6) => { const q = items.slice(); let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (q.length) { await fn(q.shift()); if (++k % 500 === 0) console.log(k, '/', items.length); } })); };

(async () => {
  await open();
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));

  // ---- current system: every income-and-expense report of candidate committees for the three offices
  const events = (await post('/PublishedTransaction/FillElectoralEventDropDownList', {})).filter(e => e.Value);
  const reports = [];
  const maxEv = Math.max(...events.map(e => +e.Value));
  for (const e of events) for (const ct of CTYPES) for (const [pos, office] of Object.entries(POS)) {
    const g = await cachedJson(`list/${e.Value}-${ct}-${pos}.json`, async () => (await post('/PublishedTransaction/FillPublishedTransationReportsResultsGrid', { sort: '', page: 1, pageSize: 20000, group: '', filter: '', transactionReportTypeCode: '1', committeeTypeCode: ct, electivePositionCode: pos, committeeId: '', electoralEventId: e.Value, filingPeriodId: '', loadResult: 'true' })).Data, +e.Value >= maxEv - 1);
    for (const d of g) reports.push({ sys: 'cur', id: String(d.TransactionReportId), committee: clean(d.CommitteeName), number: d.Number, period: d.FilingPeriodDescription, filed: ms(d.FilingDate), event: clean(e.Text), office });
  }
  // ---- historic system: 2016-2018, by candidacy (office + district)
  for (const [ev, evName] of Object.entries(HIST_EVENTS)) for (const [cand, [office, district]] of Object.entries(HIST_CAND)) {
    const g = await cachedJson(`hist/${ev}-${cand}.json`, async () => {
      const x = await post('/PublishedTransaction/FillHistoricResultsGrid', { sort: '', page: 1, pageSize: 1000, group: '', filter: '', transactionReportTypeId: '', committeeTypeId: '', candidacyTypeId: cand, committeeId: '', electoralEventId: ev, filingPeriodId: '', loadResult: 'true' });
      if (x.Total > x.Data.length) throw new Error(`historic list ${ev}/${cand} truncated`); return x.Data;
    });
    for (const d of g) reports.push({ sys: 'hist', id: String(d.TransactionReportId), committee: clean(d.CommitteeName), number: d.Number, period: d.FilingPeriodDescription, filed: ms(d.FilingDate), event: evName, office, district });
  }
  console.log('reports', reports.length);

  // one filer per committee per electoral event (and office); an amended report re-files the same period: keep the latest
  const groups = new Map();
  for (const r of reports) {
    const k = [r.sys, r.office, r.district || '', r.committee, r.event].join('|');
    const g = groups.get(k) || { ...r, per: new Map() }; const o = g.per.get(r.period);
    if (!o || r.filed > o.filed) g.per.set(r.period, r); groups.set(k, g);
  }
  const all = [...groups.values()];
  const use = all.flatMap(g => [...g.per.values()]);
  console.log('filer groups', all.length, 'reports used', use.length);

  // ---- fetch everything (generated reports are slow to build on the OCE side)
  // itemized lists first (fast), then the generated reports, newest first. The OCE builds one generated report at a time
  // (about 9 s each), so a full first run takes many hours; with PR_FETCH_PDF=0 only generated reports already fetched
  // are read and every other report is published with its itemized sums, listed in the notes.
  await many(use, async r => {
    if (r.sys === 'cur') { await grid('FillIncomeListGrid', r.id); await grid('FillExpenseListGrid', r.id); }
    else { await grid('FillHistoricIncomeListGrid', r.id); await grid('FillHistoricExpenseListGrid', r.id); }
  });
  const pdfPath = id => path.join(DIR, 'pdf', id + '.pdf');
  const havePdf = id => fs.existsSync(pdfPath(id)) && fs.statSync(pdfPath(id)).size >= 1000;
  if (process.env.PR_FETCH_PDF !== '0') await many(use.filter(r => r.sys === 'cur' && !havePdf(r.id)).sort((a, b) => b.filed - a.filed), r => reportPdf(r.id), 3);

  // ---- donor city (Consulta de donantes): current donor search in full; historic donor search per committee
  const dr = await fetch(B + '/PublishedDonor/Search', { headers: { 'User-Agent': UA, Cookie: ck } }); jar(dr);
  tok = (/name="__RequestVerificationToken"[^>]*value="([^"]+)"/.exec(await dr.text()) || [])[1] || tok;
  const city = new Map(); // committee|donor -> Map(city -> n)
  const addCity = (c, n, ci) => { ci = clean(ci); if (!ci) return; const k = norm(c) + '|' + norm(n); const m = city.get(k) || new Map(); m.set(ci, (m.get(ci) || 0) + 1); city.set(k, m); };
  const donors = await cachedJson('donors-current.json', async () => (await post('/PublishedDonor/FillPublishedDonorResultsGrid', { sort: '', page: 1, pageSize: 100000, group: '', filter: '', loadResult: 'true' })).Data, true);
  for (const d of donors) addCity(d.CommitteeName, d.FullName, d.CityDescription);
  const hc = (await post('/PublishedDonor/FillHistoricCommitteeDropDownList', {})).filter(x => x.Value);
  const hNames = new Set(all.filter(g => g.sys === 'hist').map(g => norm(g.committee)));
  const hIds = hc.filter(x => hNames.has(norm(x.Text)));
  const hTrunc = [];
  await many(hIds, async x => {
    const d = await cachedJson(`hdonors/${x.Value}.json`, async () => { const g = await post('/PublishedDonor/FillHistoricDonationsGrid', { sort: '', page: 1, pageSize: 100000, group: '', filter: '', committeeId: x.Value, loadResult: 'true' }); if (g.Total > g.Data.length) hTrunc.push(x.Text); return g.Data; });
    for (const r of d) addCity(x.Text, r.FullName, r.City);
  }, 4);
  const cityOf = (c, n) => { const m = city.get(norm(c) + '|' + norm(n)); return m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : ''; };

  // ---- build filers
  const filers = [], checks = [], notes = [], pending = [];
  for (const g of all) {
    const qs = [...g.per.values()].map(r => { const [from, to] = period(r.period); return { ...r, from, to }; }).sort((a, b) => (a.from || '') < (b.from || '') ? -1 : 1);
    let cand = g.sys === 'hist' ? g.committee : '', run = '', party = null, district = g.district || null;
    if (g.sys === 'cur') {
      const withPdf = qs.filter(q => havePdf(q.id)); const h = withPdf.length ? (await reportPdf(withPdf[withPdf.length - 1].id)).head : '';
      cand = clean(((/Nombre del Candidato\s*:\s*(.+)/.exec(h) || [])[1] || '').replace(/\s{2,}.*$/, ''));
      run = clean(((/Candidatura:\s*(.+?)(\s{2,}|$)/m.exec(h) || [])[1] || ''));
      party = clean(((/Partido de Afiliaci.n:\s*(.+?)(\s{2,}|$)/m.exec(h) || [])[1] || '')) || null;
      if (/ACUMULACI/i.test(norm(run))) district = 'At-Large'; else { const m = /(\d+)\s*$/.exec(run); if (m && g.office !== 'Governor') district = String(+m[1]); }
    }
    const who0 = cand || g.committee;
    // officeholder link: every surname and the first name of the roster name in the filed candidate name, same office and seat
    const N = norm(who0);
    const hits = roster.filter(p => {
      if (p.office !== g.office) return false;
      if (g.office !== 'Governor' && String(p.district) !== String(district)) return false;
      const t = norm(p.name).split(' ').filter(x => !/^(DE|DEL|LA|LAS|LOS|Y|JR|SR|II|III)$/.test(x));
      return t.length > 1 && t.every(x => has(N, x));
    });
    const p = hits.length === 1 ? hits[0] : null;
    const who = p ? p.id : (cand || g.committee);
    let raised = 0, spent = 0; const ins = [], outs = [];
    for (const q of qs) {
      const a = await grid(g.sys === 'cur' ? 'FillIncomeListGrid' : 'FillHistoricIncomeListGrid', q.id);
      const b = await grid(g.sys === 'cur' ? 'FillExpenseListGrid' : 'FillHistoricExpenseListGrid', q.id);
      ins.push(...a); outs.push(...b);
      const si = r2(a.reduce((s, x) => s + x.Amount, 0)), se = r2(b.reduce((s, x) => s + x.Amount, 0));
      if (g.sys === 'cur' && !havePdf(q.id)) { pending.push(q.id); raised += si; spent += se; }
      else if (g.sys === 'cur') {
        const t = (await reportPdf(q.id)).sum;
        const mi = /Total de Ingresos\s+\$?([\d,.\-]+)/.exec(t), me = /Total de Gastos\s+\$?([\d,.\-]+)/.exec(t);
        if (!mi || !me) { notes.push(`${g.committee} ${q.number} (${q.period}): summary page states no totals`); raised += si; spent += se; continue; }
        checks.push({ who, what: `${q.number} (${q.period}): itemized income = Total de Ingresos`, ours: si, official: r2(money(mi[1])) });
        checks.push({ who, what: `${q.number} (${q.period}): itemized expenses = Total de Gastos`, ours: se, official: r2(money(me[1])) });
        raised += money(mi[1]); spent += money(me[1]);
      } else { raised += si; spent += se; }
    }
    const sum = (rows, nameOf, amt, extra) => {
      const m = new Map();
      for (const x of rows) { const n = clean(nameOf(x)); if (!n) continue; const k = norm(n) || n; const e = m.get(k) || [n, 0, 0, ...extra(x, n)]; e[1] += amt(x); e[2]++; m.set(k, e); }
      return [...m.values()].map(e => { e[1] = r2(e[1]); return e; }).sort((a, b) => b[1] - a[1]);
    };
    const contributors = sum(ins, x => x.DonorDescription, x => x.Amount, (x, n) => [cityOf(g.committee, n), '']);
    const payees = sum(outs, x => x.Beneficiary, x => x.Amount, x => [clean(x.ExpenseCategoryDescription || x.TypeDescription)]);
    const last = qs[qs.length - 1];
    filers.push({
      name: p ? p.name : who0, filed_as: cand || null, candidacy: run || null, office: g.office, district, party: p ? p.party : party, id: p ? p.id : null,
      committee: g.committee, cycle: g.event, from: qs[0].from, to: last.to, _nums: qs.map(q => q.number),
      raised: r2(raised), spent: r2(spent), cash: null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      src: { url: B + (g.sys === 'cur' ? '/PublishedTransaction/Detail' : '/PublishedTransaction/HistoricDetail') + '?transactionReportId=' + last.id, label: `OCE informe ${last.number} (${g.committee}, ${last.period})` },
    });
  }
  if (pending.length) notes.push(`generated report (stated totals) not yet read for ${pending.length} reports; raised/spent there are the itemized sums: ${pending.join(', ')}`);
  if (hTrunc.length) notes.push('historic donor search returned a partial list (city lookup) for: ' + hTrunc.join('; '));
  notes.push('2016-2018 (OCE historic system): the reports publish itemized income and expenses only, no report totals; raised/spent are the itemized sums.');
  filers.sort((a, b) => (a.office + (a.district || '') + a.cycle + a.name).localeCompare(b.office + (b.district || '') + b.cycle + b.name));
  console.log('filers', filers.length, 'linked', filers.filter(f => f.id).length, 'notes', notes.length);
  console.log(notes.slice(0, 30).join('\n'));
  const out = L.write(ST, {
    authority: 'Oficina del Contralor Electoral de Puerto Rico',
    cycle: 'electoral events 2016–2026 (one record per committee per event)',
    sources: [
      { label: 'OCE: Consulta de informes (informes de ingresos y gastos)', url: B + '/PublishedTransaction/Search' },
      { label: 'OCE: Consulta de donantes', url: B + '/PublishedDonor/Search' },
    ],
    filers, checks, notes,
  });
  // write() attaches failing checks by id/name, shared by one person's committees in different events (and by namesakes):
  // keep on each filer only the checks of its own reports
  for (const f of out.filers) { if (f.issues) { f.issues = f.issues.filter(i => f._nums.some(n => i.what.startsWith(n + ' ('))); if (!f.issues.length) delete f.issues; } delete f._nums; }
  // lib.write() writes data/{ST}.json.gz: rewrite it with the trimmed issues
  fs.writeFileSync(path.join(__dirname, '..', 'data', ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
})();
