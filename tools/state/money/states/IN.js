'use strict';
// Indiana — Indiana Election Division campaign finance site (campaignfinance.in.gov, no login).
// Committee detail page: candidate, office and district as registered, and the committee's Financial Summary for its
// current reporting cycle (beginning balance, total contributions, total expenditures, ending balance).
// Finance History (the same page's "Finance History" view): the stated totals of every earlier reporting cycle.
// Itemized contributions: the Division's bulk contribution downloads by year.
// Period: Indiana's 2026 reporting cycle (Jan 1, 2026) through the end of the committee's latest report.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, get, unzip, csv, write } = require('../lib');

const ST = 'IN';
const SITE = 'https://campaignfinance.in.gov/PublicSite/';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.TEMP || '', 'claude/s/359353218246/scratchpad/money/roster/IN.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

const cents = v => { const s = String(v).trim(); const n = Math.abs(Number(s.replace(/[$,()\-]/g, ''))); return Math.round((/^\(|^-/.test(s) ? -n : n) * 100); };
const text = h => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;?/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const mdy = s => { const m = /(\d+)\/(\d+)\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = /^(JR|SR|II|III|IV)$/;
const words = n => norm(n).split(' ').filter(x => x && !SUFFIX.test(x) && x.length > 1);

// committee detail page (cached in RAW/IN/cmte/{id}.html)
function page(id) {
  const f = path.join(RAW, ST, 'cmte', id + '.html');
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '--max-time', '120', '-A', UA, '-o', f, `${SITE}SearchPages/CommitteeDetail.aspx?OrgId=${id}`], { windowsHide: true });
  }
  const h = fs.readFileSync(f, 'utf8'), t = text(h);
  const g = re => { const m = re.exec(t); return m ? m[1].trim() : null; };
  return {
    h, t,
    type: g(/Committee Type:\s*(.*?)\s+Name:/), name: g(/ Name:\s*(.*?)\s+Abbrev Name:/), cand: g(/Candidate:\s*(.*?)\s+County:/),
    district: g(/District:\s*(.*?)\s+Office:/), office: g(/Office:\s*(.*?)\s+Bank or Other/),
    asOf: g(/This data is current as of:\s*(.*?)\s+Period end date:/), end: mdy(g(/Period end date:\s*([\d/]+)/)), cycle: g(/Reporting Cycle:\s*(\d{4})/),
    beg: g(/Beginning Balance:\s*(\(?-?\$[\d,.]+\)?)/), exp: g(/Less Total Expenditures:\s*(\(?-?\$[\d,.]+\)?)/),
    con: g(/Plus Total Contributions:\s*(\(?-?\$[\d,.]+\)?)/), endBal: g(/Ending Balance:\s*(\(?-?\$[\d,.]+\)?)/),
  };
}
// the page's Finance History view (an ASP.NET postback of the committee page), cached in RAW/IN/cmte/{id}-history.html
function history(id, h) {
  const f = path.join(RAW, ST, 'cmte', id + '-history.html');
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    const args = ['-s', '-f', '--max-time', '120', '-A', UA, '-o', f];
    for (const m of h.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)) args.push('--data-urlencode', `${m[1]}=${m[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'")}`);
    args.push('--data-urlencode', '_ctl0:Content:btnPastElections=Finance History', `${SITE}SearchPages/CommitteeDetail.aspx?OrgId=${id}`);
    execFileSync('curl.exe', args, { windowsHide: true });
  }
  const t = text(fs.readFileSync(f, 'utf8'));
  const out = [];
  for (const m of t.matchAll(/Reporting Cycle:\s*(\d{4})[^$]*?Beginning Balance:\s*(\(?-?\$[\d,.]+\)?)\s*Less Total Expenditures:\s*(\(?-?\$[\d,.]+\)?)\s*Plus Total Contributions:\s*(\(?-?\$[\d,.]+\)?)\s*Ending Balance:\s*(\(?-?\$[\d,.]+\)?)/g))
    out.push({ cycle: m[1], beg: cents(m[2]), exp: cents(m[3]), con: cents(m[4]), end: cents(m[5]) });
  return out;
}

const OFFICE = { upper: 'State Senator', lower: 'State Representative', Governor: 'Governor', 'Lieutenant Governor': 'Lieutenant Governor', 'Secretary of State': 'Secretary of State', 'Attorney General': 'Attorney General', 'Treasurer of State': 'Treasurer of State', 'State Comptroller (constitutional Auditor of State)': 'Auditor of State' };
// receipts that are not contributions (debts, loans) are left out of the contribution sums
const CONTRIB = new Set(['Direct', 'Unitemized', 'In-Kind', 'Interest', 'Misc']);
const KIND = { Individual: 'individual', 'Political Action Committee': 'committee', 'Political Action': 'committee', Corporation: 'other', 'Labor Organization': 'other', 'Other Organization': 'other' };

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  // contributions 2025-26 (bulk download), and every candidate committee that received any
  const rows = [];
  for (const y of ['2025', '2026']) {
    const [f] = unzip(get(ST, `${SITE}Docs/BulkDataDownloads/${y}_ContributionData.csv.zip`), 'x' + y).filter(p => p.endsWith(`${y}_ContributionData.csv`));
    const r = csv(fs.readFileSync(f, 'utf8')); const h = r[0];
    if (r.slice(1).some(x => x.length !== h.length)) throw new Error(`${y} contributions: rows with a field count other than ${h.length}`);
    for (const x of r.slice(1)) rows.push(Object.fromEntries(h.map((k, i) => [k, x[i]])));
  }
  const ids = [...new Set(rows.filter(r => r.CommitteeType === 'Candidate').map(r => r.FileNumber))];
  const cm = new Map(ids.map(id => [id, page(id)]));
  const filers = [], checks = [], notes = [];
  for (const o of roster) {
    const off = OFFICE[o.office]; if (!off) { notes.push(`${o.name}: office ${o.office} not mapped`); continue; }
    const w = words(o.name), last = w[w.length - 1], first = w[0];
    const hits = ids.filter(id => { const p = cm.get(id); if (!p || p.office !== off) return false;
      if (['upper', 'lower'].includes(o.office) && String(+p.district) !== String(+o.district)) return false;
      const cw = words(p.cand); return cw.includes(last) || norm(p.cand).endsWith(norm(o.name).split(' ').slice(1).join(' ')); });
    if (!hits.length) { notes.push(`${o.name} (${o.office} ${o.district || ''}): no candidate committee with 2025-26 contributions for this office`); continue; }
    if (hits.length > 1) { notes.push(`${o.name}: ${hits.length} committees (${hits.join(', ')}) — left out`); continue; }
    const id = hits[0], p = cm.get(id);
    if (!words(p.cand).some(x => x === first || x.startsWith(first) || first.startsWith(x))) notes.push(`${o.name}: committee ${id} candidate "${p.cand}" (matched on last name + office + district)`);
    if (p.cycle !== '2026' || !p.end || !p.beg || !p.con || !p.exp || !p.endBal) { notes.push(`${o.name}: committee ${id} has no 2026 reporting-cycle summary (latest: ${p.asOf || 'none'}) — left out`); continue; }
    const fh = history(id, p.h);
    const prior = fh.find(x => x.cycle === '2025');
    const beg = cents(p.beg), con = cents(p.con), exp = cents(p.exp), end = cents(p.endBal);
    checks.push({ who: o.id, what: `2026 cycle (through ${p.asOf}): beginning balance + contributions - expenditures = stated ending balance`, ours: beg + con - exp, official: end });
    if (prior) checks.push({ who: o.id, what: `2026 cycle beginning balance = 2025 cycle ending balance (Finance History)`, ours: beg, official: prior.end });
    const mine = rows.filter(r => r.FileNumber === id && r.ContributionDate.slice(0, 10) >= '2026-01-01' && r.ContributionDate.slice(0, 10) <= p.end);
    const odd = [...new Set(mine.filter(r => !CONTRIB.has(r.Type)).map(r => r.Type))];
    const con2 = mine.filter(r => CONTRIB.has(r.Type));
    checks.push({ who: o.id, what: `2026 cycle: contributions in the bulk download dated 2026-01-01..${p.end} = stated total contributions${odd.length ? ` (not counted: ${odd.join(', ')})` : ''}`, ours: con2.reduce((a, r) => a + cents(r.Amount), 0), official: con });
    const tot = {}, kinds = {};
    for (const r of con2) {
      const a = cents(r.Amount); if (r.Type === 'Unitemized' || r.Type === 'Interest' || a <= 0) continue;
      const n = r.Name.replace(/\s+/g, ' ').trim(); if (!n) continue;
      const k = n.toUpperCase(); (tot[k] = tot[k] || [n, 0])[1] += a;
      const kd = KIND[r.ContributorType] || 'other'; kinds[kd] = (kinds[kd] || 0) + a;
    }
    filers.push({
      name: o.name, office: o.office, district: o.district || null, party: o.party, committee: p.name, id: o.id, from: '2026-01-01', to: p.end,
      raised: con / 100, spent: exp / 100, cash: end / 100,
      top: Object.values(tot).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([n, v]) => [n, v / 100]),
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v / 100])),
      src: { url: `${SITE}SearchPages/CommitteeDetail.aspx?OrgId=${id}`, label: `Indiana campaign finance — ${p.name} (file ${id}), 2026 reporting cycle through ${p.asOf}` },
    });
  }
  for (const n of notes) console.log('  note:', n);
  write(ST, {
    authority: 'Indiana Election Division',
    cycle: '2026 reporting cycle',
    sources: [
      { label: 'Indiana campaign finance — committee detail and finance history', url: `${SITE}SearchPages/CommitteeSearch.aspx` },
      { label: 'Indiana campaign finance — bulk contribution data downloads', url: `${SITE}Reports/DataDownload.aspx` },
    ],
    filers, checks,
  });
}
main();
