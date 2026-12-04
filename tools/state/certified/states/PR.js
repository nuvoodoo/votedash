'use strict';
// Puerto Rico: Comisión Estatal de Elecciones (CEE), "Escrutinio General" (general canvass) result files, static XML
// (ISO-8859-1) on elecciones{year}.ceepur.org. The 2016 and 2020 hosts serve an expired TLS certificate, so the files
// are fetched once with certificate checking off into RAW/PR/{year}/ and read from there.
// Contests: Governor; Senators by district (2 seats per senatorial district) and at large ("por Acumulación", 11 seats);
// Representatives by district (1 seat) and at large (11 seats). Votes are summed over the precinct file (*_Precintos.xml)
// and checked, candidate by candidate, against the totals the CEE states per district / island-wide (*_Distritos_*.xml,
// *_Resumen.xml). Write-ins ("NOMINACIÓN DIRECTA") are taken from the district / island-wide result as stated.
// General elections are held every four years (2016, 2020, 2024).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RAW, builder, write } = require('../lib');
const st = 'PR';
const EVENTS = { 2016: 'https://elecciones2016.ceepur.org/Escrutinio_General_77/data/', 2020: 'https://elecciones2020.ceepur.org/Escrutinio_General_93/data/', 2024: 'https://elecciones2024.ceepur.org/Escrutinio_General_123/data/' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function xml(y, name) {
  const f = path.join(RAW, st, String(y), name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '-k', '-L', '--compressed', '--max-time', '300', '-A', UA, '-o', f, EVENTS[y] + name], { windowsHide: true });
  }
  return fs.readFileSync(f, 'latin1');
}
const tag = (s, t) => { const m = s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1] : ''; };
// Spanish text of a bilingual element (<es>..</es><en>..</en>); some files give the plain text only
const es = s => (/<es>/.test(s) ? tag(s, 'es') : s).replace(/\s+/g, ' ').trim();
const options = s => [...s.matchAll(/<option>([\s\S]*?)<\/option>/g)].map(m => ({ name: es(tag(m[1], 'name')), party: es(tag(m[1], 'peini')) || es(tag(m[1], 'pe')), votes: Number(tag(m[1], 'votes')) }));
const groups = s => [...s.matchAll(/<group>([\s\S]*?)<\/group>/g)].map(m => ({ desc: es(tag(tag(m[1], 'name'), 'description')), link: es(tag(tag(m[1], 'name'), 'link')), opts: options(m[1]) }));
// write-in count stated in a single result file's "OTROS VOTOS" table
const writeIns = s => { const r = [...s.matchAll(/<row><desc><es>([^<]*)<\/es>[\s\S]*?<qty>(\d+)<\/qty><\/row>/g)].find(m => /^NOMINACI.N DIRECTA$/.test(m[1].trim())); return r ? Number(r[2]) : null; };

// sum precinct groups per contest: a precinct belongs to the contest whose candidate list it carries
function precinctSums(precXml) {
  const by = new Map();
  for (const g of groups(precXml)) {
    const key = g.opts.map(o => o.name).sort().join('|');
    const m = by.get(key) || new Map();
    for (const o of g.opts) m.set(o.name, (m.get(o.name) || 0) + o.votes);
    by.set(key, m);
  }
  return by;
}

const b = builder(st), checks = [], sources = {};
const CONTESTS = [
  // [file prefix, o, office, by district?, seats]
  ['GOBERNADOR', 'x', 'GOVERNOR', false, 1],
  ['SENADORES_POR_DISTRITO', 'u', 'STATE SENATOR', 'Distritos_Senatoriales', 2],
  ['REPRESENTANTES_POR_DISTRITO', 'l', 'STATE REPRESENTATIVE', 'Distritos_Representativos', 1],
  ['SENADORES_POR_ACUMULACION', 'u', 'STATE SENATOR', false, 11],
  ['REPRESENTANTES_POR_ACUMULACION', 'l', 'STATE REPRESENTATIVE', false, 11],
];
for (const y of Object.keys(EVENTS)) {
  const Y = +y; sources[y] = [];
  for (const [pre, o, office, byDist, mag] of CONTESTS) {
    const precName = `${pre}_Precintos.xml`;
    const sums = precinctSums(xml(y, precName));
    const stated = []; // { d, opts, w, src }
    if (byDist) {
      const listName = `${pre}_${byDist}.xml`, list = xml(y, listName);
      sources[y].push({ label: `CEE ${y} Escrutinio General, ${es(tag(list, 'title'))}, ${es(tag(list, 'subtitle'))}`, url: EVENTS[y] + listName });
      for (const g of groups(list)) {
        const one = xml(y, g.link);
        // district: "San Juan I" (senatorial) or "Distrito Rep. 01" -> "01"
        const d = /^Distrito Rep\. (\d+)$/.test(g.desc) ? g.desc.match(/(\d+)$/)[1] : g.desc;
        stated.push({ d, opts: g.opts, w: writeIns(one), src: { url: EVENTS[y] + g.link, label: `CEE ${y} Escrutinio General, ${es(tag(one, 'title'))}, ${es(tag(one, 'subtitle'))}` } });
      }
    } else {
      const resName = `${pre}_Resumen.xml`, res = xml(y, resName);
      const src = { url: EVENTS[y] + resName, label: `CEE ${y} Escrutinio General, ${es(tag(res, 'title'))}, ${es(tag(res, 'subtitle'))}` };
      sources[y].push(src);
      stated.push({ d: o === 'x' ? null : 'Acumulación', opts: options(res), w: writeIns(res), src });
    }
    sources[y].push({ label: `CEE ${y} Escrutinio General, ${pre.replace(/_/g, ' ')}, results by precinct`, url: EVENTS[y] + precName });
    for (const s of stated) {
      const key = s.opts.map(x => x.name).sort().join('|');
      const ours = sums.get(key);
      if (!ours) { checks.push({ what: `${y} ${office} ${s.d || ''}: precinct rows found`, ours: 'none', official: 'stated' }); continue; }
      for (const x of s.opts) {
        b.add({ y: Y, o, office, d: s.d, mag, name: x.name, party: x.party, votes: ours.get(x.name), src: s.src });
        checks.push({ what: `${y} ${office} ${s.d || ''} ${x.name}: precinct rows summed vs stated total`, ours: ours.get(x.name), official: x.votes });
      }
      if (s.w != null) b.add({ y: Y, o, office, d: s.d, mag, name: 'NOMINACIÓN DIRECTA', votes: s.w, writein: true, src: s.src });
    }
  }
}

write(st, { authority: 'Comisión Estatal de Elecciones de Puerto Rico (CEE)', sources, contests: b.contests(), checks });
