'use strict';
// South Carolina: State Ethics Commission, SC Ethics Filing public campaign disclosure (ethicsfiling.sc.gov).
// The public site's own JSON service lists every campaign disclosure report by election year (each candidate's campaign
// for one election is one "campaign"), and each report's stated summary (income and expenditure totals for the filing
// period, starting and ending Campaign Funds balance) with its itemized contributions and expenditures.
// One filer record per campaign (= the agency's election cycle) for every state office (legislature and statewide),
// election years 2016 on. Checks per report: starting balance + total income - total expenditures = ending balance,
// ending balance = the next report's starting balance, itemized contributions = the stated contribution lines, and
// itemized expenditures = the stated expenditure lines. A failing check is published on the filer.
const fs = require('fs');
const path = require('path');
const L = require('../lib');

const ST = 'SC';
const API = 'https://ethicsfiling.sc.gov/api/';
const PUB = 'https://ethicsfiling.sc.gov/public/campaign-reports/reports';
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const DIR = path.join(L.RAW, ST);
const H = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', Accept: 'application/json', 'Content-Type': 'application/json' };
const YEARS = Array.from({ length: 2030 - 2016 + 1 }, (_, i) => 2016 + i);
const THIS_YEAR = new Date().getFullYear();

const r2 = n => Math.round(n * 100) / 100;
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const iso = d => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

async function api(p, body, name, fresh) {
  const f = path.join(DIR, name);
  if (!fresh && fs.existsSync(f) && fs.statSync(f).size > 0) return JSON.parse(fs.readFileSync(f, 'utf8'));
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(API + p, body === undefined ? { headers: H } : { method: 'POST', headers: H, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${p}`);
      const j = await r.json();
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(j)); return j;
    } catch (e) { if (i > 5) throw e; await new Promise(s => setTimeout(s, 4000 * (i + 1))); }
  }
}
async function many(items, n, fn) { const out = []; let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } })); return out; }

// state offices as the agency names them
function office(o) {
  o = clean(o); let m;
  if ((m = /^SC Senate District (\d+)$/i.exec(o))) return { office: 'upper', district: String(+m[1]) };
  if ((m = /^SC House of Representatives District (\d+)$/i.exec(o))) return { office: 'lower', district: String(+m[1]) };
  const S = ['Governor', 'Lieutenant Governor', 'Attorney General', 'Secretary of State', 'State Treasurer', 'Comptroller General', 'State Superintendent of Education', 'Commissioner of Agriculture', 'Adjutant General'];
  const s = S.find(x => x.toLowerCase() === o.toLowerCase());
  return s ? { office: s, district: null } : null;
}

(async () => {
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  // every report of every campaign, by election year (current and future years re-fetched each run)
  const camps = new Map();
  for (const y of YEARS) {
    const list = await api('Candidate/Report/Public/Campaign/Get/Reports', { candidate: '', office: '', reportType: 'Any', electionyear: y, electionType: 'Any' }, `year-${y}.json`, y >= THIS_YEAR - 1);
    for (const r of list) {
      const o = office(r.office); if (!o) continue;
      const k = r.campaignId;
      const c = camps.get(k) || { campaignId: k, filerId: r.candidateFilerId, name: clean(r.candidateName), officeName: clean(r.office), ...o, year: r.electionyear, types: new Set(), reports: new Map() };
      c.types.add(r.electionType); c.reports.set(r.reportId, clean(r.reportName));
      camps.set(k, c);
    }
  }
  const all = [...camps.values()];
  console.log('campaigns for state offices:', all.length, 'reports:', all.reduce((s, c) => s + c.reports.size, 0));

  // officeholder links: same last name and the roster seat, one agency candidate for that seat in its latest election
  const link = new Map();
  for (const p of roster) {
    const seat = p.office === 'upper' || p.office === 'lower' ? `${p.office} ${+p.district}` : p.office;
    const last = norm(p.name.replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/i, '')).split(' ').pop();
    const forSeat = all.filter(c => (c.district ? `${c.office} ${+c.district}` : c.office) === seat && norm(c.name.split(',')[0]).split(' ').pop() === last);
    // several filer accounts are linked only when the agency files them all under the same full name
    const ids = [...new Set(forSeat.map(c => c.filerId))];
    if (ids.length === 1 || (ids.length && new Set(forSeat.map(c => norm(c.name))).size === 1)) for (const id of ids) link.set(id, p);
  }

  const filers = [], checks = [], notes = [];
  let done = 0;
  await many(all, 4, async c => {
    const reps = [...c.reports.keys()];
    const det = await many(reps, 2, id => api(`Ethics/Get/Public/Candidate/Report/Details/${id}`, undefined, `details-${id}.json`));
    const p = link.get(c.filerId);
    const who = p ? p.id : c.name; // lib attaches checks by id, or by name for unlinked filers
    const cyc = `${c.year} ${[...c.types].join('/')}`;
    // the public list occasionally carries a superseded version of a report next to its amendment (each report's
    // `versions` lists the whole amendment chain, newest first): keep only the newest listed version
    const vpos = (d, id) => (d.versions || []).findIndex(v => v.id === id);
    const superseded = new Set(reps.filter((id, i) => det.some((o, j) => j !== i && vpos(o, id) > vpos(o, reps[j]) && vpos(o, reps[j]) >= 0)));
    const rows = det.map((d, i) => {
      const o = d.overview || {}; const [a, b] = String(d.filingPeriod || '').split('-').map(s => iso(s));
      const inc = (o.income || []).find(x => x.type === 'Total'), exp = (o.expenditures || []).find(x => x.type === 'Total');
      const fund = (o.totals || []).find(x => x.totalType === 'Campaign Funds');
      const line = (arr, t) => ((arr || []).find(x => x.type === t) || {}).filingPeriod;
      return {
        id: reps[i], name: c.reports.get(reps[i]), from: a, to: b, inc: inc && inc.filingPeriod, exp: exp && exp.filingPeriod,
        contribLines: ['Cash Contributions', 'In-kind Contributions', 'Debt Setoff Funds', 'Personal Contributions'].reduce((s, t) => s + (line(o.income, t) || 0), 0),
        expLines: ['Expenditures', 'Returned Contributions', 'In-Kind Expenditures'].reduce((s, t) => s + (line(o.expenditures, t) || 0), 0),
        start: fund && fund.startingBalance, end: fund && fund.endingBalance,
        items: (d.contributions || {}).details || [], paid: (d.expenditures || {}).details || [],
      };
    }).filter(x => !superseded.has(x.id))
      // balance chain order: the Initial Report opens the campaign account; then by the date each ending balance is
      // stated as of (period end), and for equal period ends the shorter period first. (Ordering by period start put a
      // quarterly report ahead of the one-day Initial Report filed inside that quarter.)
      .sort((x, y) => (/^Initial Report/i.test(y.name) - /^Initial Report/i.test(x.name)) || (x.to || '').localeCompare(y.to || '') || (y.from || '').localeCompare(x.from || ''));
    for (const [i, x] of rows.entries()) {
      const tag = `[campaign ${c.campaignId}] ${c.officeName} ${cyc} ${x.name}`;
      if (x.start == null || x.inc == null) { notes.push(`${c.name} ${tag}: report summary not published`); continue; }
      checks.push({ who, what: `${tag}: starting balance + income - expenditures = ending balance`, ours: r2(x.start + x.inc - x.exp), official: r2(x.end) });
      checks.push({ who, what: `${tag}: itemized contributions = Cash + In-kind + Debt Setoff + Personal Contributions lines`, ours: r2(x.items.reduce((s, d) => s + d.amount, 0)), official: r2(x.contribLines) });
      checks.push({ who, what: `${tag}: itemized expenditures = Expenditures + Returned + In-Kind Expenditures lines`, ours: r2(x.paid.reduce((s, d) => s + d.amount, 0)), official: r2(x.expLines) });
      if (i && rows[i - 1].end != null) checks.push({ who, what: `[campaign ${c.campaignId}] ${c.officeName} ${cyc} ${rows[i - 1].name} ending balance = ${x.name} starting balance`, ours: r2(rows[i - 1].end), official: r2(x.start) });
    }
    const ok = rows.filter(x => x.start != null && x.inc != null);
    const sum = (arr, key, val, extra) => {
      const m = new Map();
      for (const d of arr) { const n = clean(d[key]); if (!n) continue; const k = norm(n) || n; const e = m.get(k) || [n, 0, 0, ...extra(d)]; e[1] += d.amount; e[2]++; m.set(k, e); }
      return [...m.values()].map(e => { e[1] = r2(e[1]); return e; }).sort((a, b) => b[1] - a[1]);
    };
    const contributors = sum(ok.flatMap(x => x.items), 'contributor', 'amount', d => [clean([d.city, d.state].filter(Boolean).join(', ')), clean(d.occupation)]);
    const payees = sum(ok.flatMap(x => x.paid), 'paidTo', 'amount', d => [clean(d.description)]);
    filers.push({
      name: p ? p.name : c.name, filed_as: c.name, filer_id: c.filerId, campaign_id: c.campaignId, office: c.office, district: c.district, party: p ? p.party : null, id: p ? p.id : null,
      committee: `${c.name} (${c.officeName})`, cycle: cyc, from: ok.length ? ok[0].from : null, to: ok.length ? ok[ok.length - 1].to : null,
      raised: ok.length ? r2(ok.reduce((s, x) => s + x.inc, 0)) : null, spent: ok.length ? r2(ok.reduce((s, x) => s + x.exp, 0)) : null,
      cash: ok.length ? r2(ok[ok.length - 1].end) : null,
      top: contributors.slice(0, 10).map(e => [e[0], e[1]]), contributors, payees,
      src: { url: `https://ethicsfiling.sc.gov/public/candidates-public-officials/person/campaign-disclosure-reports?personId=${c.filerId}`, label: `SC Ethics Commission campaign disclosure, ${c.name}, ${c.officeName}, ${c.year} election` },
    });
    if (++done % 200 === 0) console.log(done, '/', all.length);
  });
  filers.sort((a, b) => (a.office + a.district + a.cycle + a.name).localeCompare(b.office + b.district + b.cycle + b.name));
  console.log(notes.length + ' notes'); console.log(notes.slice(0, 20).join('\n'));
  const out = L.write(ST, {
    authority: 'South Carolina State Ethics Commission',
    cycle: 'election years 2016–2030 (one record per campaign)',
    sources: [{ label: 'SC Ethics Filing: public campaign disclosure reports', url: PUB }],
    filers, checks, notes,
  });
  // write() attaches failing checks by id/name, shared by one person's campaigns in different elections (and by namesakes):
  // keep on each filer only the checks tagged with its own campaign
  for (const f of out.filers) if (f.issues) { f.issues = f.issues.filter(i => i.what.startsWith(`[campaign ${f.campaign_id}] `)); if (!f.issues.length) delete f.issues; }
  fs.writeFileSync(path.join(L.DATA || path.join(__dirname, '..', 'data'), ST + '.json.gz'), require('zlib').gzipSync(JSON.stringify(out), { level: 9 }));
  console.log('filers with published discrepancies:', out.filers.filter(f => f.issues).length);
})();
