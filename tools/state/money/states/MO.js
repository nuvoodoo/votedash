'use strict';
// Missouri — Missouri Ethics Commission (MEC), https://mec.mo.gov
// What MEC publishes and how this importer reaches it:
//   * mec.mo.gov sits behind an Incapsula bot wall, and MEC's robots.txt disallows automated access to the pages that
//     hold the money: the committee pages with their reports and financial summary (CF11_CommInfo.aspx), the
//     contribution/expenditure search results and their CSV export (CF12_ContrExpendResults.aspx, CF_ContrCSV.aspx) and
//     the filed reports (/CampaignFinanceReports/). Those are listed for collection in a browser in
//     scratchpad/money/blocked/MO.json; once collected into votedash-money-raw/MO/ they can be read with L.local().
//   * "Candidates by Election" (CF12_SearchElection.aspx) is open to automated access: for every election MEC lists
//     (election years 2020 on in its drop-down), its Excel export lists each committee registered for that election:
//     MEC ID, committee name, candidate, party, office sought (with district), status. Fetched per election date through
//     the page's own ASP.NET form (no personal data, no login) and cached in votedash-money-raw/MO/elections/.
// Filers: every candidate committee for a state office (legislature, statewide executive, state judiciary) in those
// lists, one record per committee per election year (MEC's elections for that year are listed on the record).
// raised / spent / cash, contributors and payees stay empty until the blocked pages are collected: MEC states them only
// there. With no stated figure there is nothing to check yet.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('../lib');

const ST = 'MO';
const HOST = 'https://www.mec.mo.gov';
const ELECTION = `${HOST}/MEC/Campaign_Finance/CF12_SearchElection.aspx`;
const P = 'ctl00$ctl00$ContentPlaceHolder$ContentPlaceHolder1$';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(L.RAW, ST, 'elections');
const JAR = path.join(L.RAW, ST, 'cookies.txt');
const ROSTER = process.env.MONEY_ROSTER || 'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/money/roster';
const FIRST_YEAR = 2016;

// state offices as MEC names them in "Office Sought" (the part before the first " - ")
const STATEWIDE = ['Governor', 'Lieutenant Governor', 'Secretary of State', 'State Treasurer', 'State Auditor', 'Attorney General'];
const LEGIS = { 'State Representative': 'lower', 'State Senator': 'upper' };
const JUDICIAL = /^(Supreme Court Judge|Court of Appeals Judge|Judge of the Court of Appeals|Circuit Judge|Associate Circuit Judge)$/i;

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function curl(url, out, form) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const args = ['-s', '-f', '-L', '--compressed', '--max-time', '300', '-A', UA, '-c', JAR, '-b', JAR, '-o', out];
  if (form) { const b = out + '.body'; fs.writeFileSync(b, new URLSearchParams(form).toString()); args.push('-H', 'Content-Type: application/x-www-form-urlencoded', '--data-binary', '@' + b); }
  args.push(url);
  try { execFileSync('curl.exe', args, { windowsHide: true }); } finally { if (form) fs.rmSync(out + '.body', { force: true }); }
  sleep(700);
  return fs.readFileSync(out, 'utf8');
}
const unent = s => String(s).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
// the form's current field values (hidden state, text boxes, selected options), as a browser would post them
function fields(html) {
  const f = {};
  for (const m of html.matchAll(/<input[^>]*>/g)) {
    const t = m[0], n = /name="([^"]*)"/.exec(t); if (!n) continue;
    const ty = (/type="([^"]*)"/.exec(t) || [])[1] || 'text';
    if (/submit|button|image/i.test(ty) || (/checkbox|radio/i.test(ty) && !/checked/.test(t))) continue;
    f[unent(n[1])] = unent((/value="([^"]*)"/.exec(t) || [])[1] || '');
  }
  for (const m of html.matchAll(/<select[^>]*name="([^"]*)"[\s\S]*?<\/select>/g)) {
    const s = /<option[^>]*selected[^>]*value="([^"]*)"/.exec(m[0]) || /<option[^>]*value="([^"]*)"/.exec(m[0]);
    f[unent(m[1])] = s ? unent(s[1]) : '';
  }
  return f;
}
const options = (html, name) => { const s = new RegExp('<select[^>]*' + name + '[\\s\\S]*?</select>').exec(html); return s ? [...s[0].matchAll(/<option[^>]*value="([^"]*)"/g)].map(m => unent(m[1])) : []; };
const postback = (html, target, set = {}) => ({ ...fields(html), ...set, __EVENTTARGET: target, __EVENTARGUMENT: '' });
const press = (html, btn, set = {}) => { const v = (new RegExp('name="' + (P + btn).replace(/\$/g, '\\$') + '" value="([^"]*)"').exec(html) || [])[1] || ''; return { ...fields(html), ...set, [P + btn]: v, __EVENTTARGET: '', __EVENTARGUMENT: '' }; };

// election dates MEC lists for a year (cached)
function datesOf(y) {
  const f = path.join(DIR, `dates-${y}.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const h0 = curl(ELECTION, path.join(DIR, 'tmp0.html'));
  const h1 = curl(ELECTION, path.join(DIR, 'tmp1.html'), postback(h0, P + 'ddElectionYear', { [P + 'ddElectionYear']: String(y) }));
  const d = options(h1, 'ddElectionDate').filter(v => /^\d\d\/\d\d\/\d{4}$/.test(v));
  fs.writeFileSync(f, JSON.stringify(d));
  return d;
}
// the "Excel Export" of the Candidates by Election search for one election date, all offices, all statuses (cached)
function exportOf(y, date) {
  const f = path.join(DIR, `election-${date.replace(/\//g, '-')}.xls`);
  if (fs.existsSync(f) && fs.statSync(f).size) return f;
  const h0 = curl(ELECTION, path.join(DIR, 'tmp0.html'));
  const h1 = curl(ELECTION, path.join(DIR, 'tmp1.html'), postback(h0, P + 'ddElectionYear', { [P + 'ddElectionYear']: String(y) }));
  const h2 = curl(ELECTION, path.join(DIR, 'tmp2.html'), postback(h1, P + 'ddElectionDate', { [P + 'ddElectionYear']: String(y), [P + 'ddElectionDate']: date }));
  const h3 = curl(ELECTION, path.join(DIR, 'tmp3.html'), press(h2, 'btnSearch'));
  const n = /Searched Results:\s*(\d+)\s*records? found/.exec(h3.replace(/<[^>]+>/g, ' '));
  if (!n) { fs.writeFileSync(f, ''); return f; } // no committees registered for this election
  const x = curl(ELECTION, f, press(h3, 'btnExport'));
  const rows = (x.match(/<tr>/g) || []).length - 1;
  if (rows !== +n[1]) throw new Error(`${date}: export has ${rows} rows, the search page says ${n[1]}`);
  return f;
}
const rowsOf = f => [...L.text(f).matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(c => unent(c[1]).replace(/\s+/g, ' ').trim())).filter(r => r.length === 6);

// "State Representative - District 134 - Missouri House of Representatives" -> office, district as filed
function officeOf(s) {
  const parts = s.split(' - ').map(x => x.trim());
  const office = parts[0];
  if (LEGIS[office]) { const d = parts.slice(1).map(p => /(\d+)/.exec(p)).find(Boolean); return { kind: LEGIS[office], office, district: d ? String(+d[1]) : null }; }
  if (STATEWIDE.includes(office)) return { kind: office, office, district: null };
  if (JUDICIAL.test(office)) return { kind: 'judicial', office, district: parts.slice(1).join(' - ') || null };
  return null;
}
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\b(jr|sr|ii|iii|iv)\b/g, ' ').replace(/\s+/g, ' ').trim();

function main() {
  const years = [];
  const h0 = curl(ELECTION, path.join(DIR, 'tmp0.html'));
  for (const v of options(h0, 'ddElectionYear')) if (/^\d{4}$/.test(v) && +v >= FIRST_YEAR) years.push(+v);
  years.sort();
  const recs = new Map(); // MECID|year|office|district -> record
  const elections = [];
  for (const y of years) {
    for (const date of datesOf(y)) {
      const f = exportOf(y, date);
      const rows = fs.statSync(f).size ? rowsOf(f) : [];
      elections.push({ date, rows: rows.length });
      for (const [mecid, committee, cand, party, officeSought, status] of rows) {
        const o = officeOf(officeSought); if (!o) continue;
        const k = [mecid, y, o.office, o.district].join('|');
        const r = recs.get(k) || recs.set(k, { mecid, y, committee, cand, party, o, status, dates: [] }).get(k);
        r.dates.push(date.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2'));
      }
    }
  }

  // officeholders: same office (and district for the legislature) and surname, and either the same first initial of the
  // candidate's name as MEC files it or the officeholder's first name in the committee's name ("Kathy Steinhoff for the
  // 45th" for candidate Mary Steinhoff); for a legislative seat, also the only candidate of that surname MEC lists for the
  // seat. All matching records must be one person (same first and last name as filed, any number of committees).
  const roster = JSON.parse(fs.readFileSync(path.join(ROSTER, ST + '.json'), 'utf8'));
  const person = r => { const c = norm(r.cand).split(' '); return c[0] + ' ' + c[c.length - 1]; };
  const link = new Map(), unlinked = [], loose = [];
  for (const p of roster) {
    const t = norm(p.name).split(' '), first = t[0], last = t[t.length - 1];
    const seat = [...recs.values()].filter(r => r.o.kind === p.office && (!LEGIS[r.o.office] || r.o.district === String(+p.district)) && norm(r.cand).split(' ').pop() === last);
    const strict = seat.filter(r => norm(r.cand)[0] === first[0] || norm(r.committee).split(' ').includes(first));
    let hits = strict;
    if (!strict.length && LEGIS[p.office === 'lower' ? 'State Representative' : 'State Senator'] && new Set(seat.map(person)).size === 1) { hits = seat; loose.push(`${p.name} = ${seat[0].cand} (${p.office} ${p.district})`); }
    const people = new Set(hits.map(person));
    if (people.size === 1) for (const r of hits) link.set(r, p);
    else unlinked.push(`${p.name} (${p.office} ${p.district || ''}): ${people.size ? [...people].join(' / ') + ' match' : 'no MEC committee for this office'}`);
  }

  const filers = [];
  for (const r of [...recs.values()].sort((a, b) => a.y - b.y || a.cand.localeCompare(b.cand))) {
    const p = link.get(r) || null;
    filers.push({
      name: r.cand, office: r.o.office, district: r.o.district, party: r.party || null, committee: r.committee, id: p ? p.id : null,
      mecid: r.mecid, status: r.status === 'A' ? 'active' : r.status === 'T' ? 'terminated' : r.status,
      cycle: `${r.y} election`, elections: r.dates, from: null, to: null,
      raised: null, spent: null, cash: null, top: [], contributors: [], payees: [],
      src: { url: ELECTION, label: `MEC Candidates by Election, ${r.y} (MEC ID ${r.mecid})` },
    });
  }
  if (loose.length) console.log('linked as the only candidate of that surname for the seat (' + loose.length + '):\n  ' + loose.join('\n  '));
  if (unlinked.length) console.log('officeholders not linked (' + unlinked.length + '):\n  ' + unlinked.join('\n  '));
  console.log('elections read:', elections.map(e => `${e.date}:${e.rows}`).join(' '));
  console.log('filer records:', filers.length, 'linked:', filers.filter(f => f.id).length, 'committees:', new Set(filers.map(f => f.mecid)).size);
  L.write(ST, {
    authority: 'Missouri Ethics Commission (MEC)',
    cycle: 'election years ' + years.filter(y => filers.some(f => f.cycle === `${y} election`)).join(', '),
    sources: [{ label: 'MEC Candidates by Election search (Excel export per election date)', url: ELECTION }],
    notes: [],
    filers, checks: [],
  });
}
main();
