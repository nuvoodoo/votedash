// ZIP (ZCTA) -> state legislative districts with land share, from the Census 2020 ZCTA to
// 2024 state legislative district relationship files. Census district names are matched to
// the district names Open States uses (state.json must be built first).
'use strict';
const fs = require('fs');
const path = require('path');
const RAW = process.env.CONGRESS_RAW || path.join(__dirname, '../../data/raw');
const OUT = process.env.CONGRESS_OUT || path.join(__dirname, '../../server/congress/data');
const FIPS = { '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI', '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI', '56': 'WY', '72': 'PR' };

const key = require('../../server/congress/district-key');

const S = JSON.parse(fs.readFileSync(path.join(OUT, 'state.json'), 'utf8'));
// Open States districts per state and chamber (Nebraska's one chamber counts as upper)
const ours = {};
for (const p of S.people) if (p.kind === 'leg' && p.district) {
  const ch = p.role === 'lower' ? 'l' : 'u';
  ((ours[p.state] ||= { u: new Map(), l: new Map() })[ch]).set(key(p.district), p.district);
}
for (const [st, v] of Object.entries(S.states)) for (const x of v.vacancies) if (ours[st]) ours[st][x.chamber === 'lower' ? 'l' : 'u'].set(key(x.district), x.district);

const out = {}, miss = {};
for (const ch of ['u', 'l']) {
  const lines = fs.readFileSync(path.join(RAW, `tab20_sld${ch}202420_zcta520_natl.txt`), 'utf8').replace(/^﻿/, '').split(/\r?\n/).slice(1);
  for (const l of lines) {
    const c = l.split('|'); if (!c[1] || !c[8]) continue;
    const st = FIPS[c[1].slice(0, 2)]; if (!st || !ours[st]) continue;
    const name = c[2];
    let d = ours[st][ch].get(key(name));
    // plain numbered districts: match on the number alone
    if (!d) { const n = key(name).match(/(\d+[a-z]?)$/); if (n) d = ours[st][ch].get(n[1]); }
    // one Census district holding lettered seats (Idaho 1 -> 1A and 1B)
    const ds = d ? [d] : (() => { const n = key(name).match(/(\d+)$/); return n ? [...ours[st][ch]].filter(([k]) => new RegExp('^' + n[1] + '[a-z]$').test(k)).map(([, v]) => v) : []; })();
    if (!ds.length) { if (!/not defined/.test(name)) (miss[st + ch] ||= new Set()).add(name); continue; }
    const share = +c[15] / (+c[10] || 1);
    const z = (out[c[8]] ||= {}); for (const x of ds) (z[ch] ||= []).push([x, +share.toFixed(3)]);
  }
}
for (const z of Object.values(out)) for (const ch of ['u', 'l']) if (z[ch]) z[ch] = z[ch].filter(x => x[1] >= 0.005 || z[ch].length === 1).sort((a, b) => b[1] - a[1]);
fs.writeFileSync(path.join(OUT, 'state-zips.json'), JSON.stringify(out));
console.log('state zips', Object.keys(out).length);
for (const [k, v] of Object.entries(miss)) console.log('unmatched', k, v.size, [...v].slice(0, 4).join(' / '));
