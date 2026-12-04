'use strict';
// Puerto Rico: Comisión Estatal de Elecciones (CEE), "Escrutinio General" (general canvass) result files, static XML
// (ISO-8859-1) on elecciones{year}.ceepur.org. The 2016 and 2020 hosts serve an expired TLS certificate, so the files
// are fetched once with certificate checking off into RAW/PR/{year}/ and read from there.
// Every contest in the event's own menu (data/NAVIGATION.xml) is imported: Governor, Resident Commissioner, President
// (2024 presidential vote), Senators and Representatives by district and at large ("por Acumulación"), Mayors and
// Municipal Legislators per municipality, and the status plebiscite (2020, 2024).
// Votes: summed over the precinct file (*_Precintos.xml) where the CEE posts one, checked candidate by candidate against
// the totals it states per district / municipality / island-wide; otherwise the stated totals, checked against the
// same contest's own result file. Write-ins ("NOMINACIÓN DIRECTA") are taken from the contest's result file as stated.
// Seats: Senators by district 2 per district, at large 11 senators and 11 representatives (Constitution of Puerto Rico,
// Art. III § 3; the result files do not print seat counts). Municipal legislature sizes are not printed: left unset.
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
const title = s => `${es(tag(s, 'title'))}, ${es(tag(s, 'subtitle'))}`;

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

const b = builder(st), checks = [], sources = {}, notes = [];
// [file prefix, o, office, unit list file suffix (null = island-wide Resumen), seats, district or jurisdiction]
const CONTESTS = [
  ['GOBERNADOR', 'x', 'GOVERNOR', null, 1],
  ['COMISIONADO_RESIDENTE', 'f', 'RESIDENT COMMISSIONER', null, 1],
  ['PRESIDENTE', 'f', 'PRESIDENT', null, 1],
  ['SENADORES_POR_DISTRITO', 'u', 'STATE SENATOR', 'Distritos_Senatoriales', 2, 'd'],
  ['REPRESENTANTES_POR_DISTRITO', 'l', 'STATE REPRESENTATIVE', 'Distritos_Representativos', 1, 'd'],
  ['SENADORES_POR_ACUMULACION', 'u', 'STATE SENATOR', null, 11],
  ['REPRESENTANTES_POR_ACUMULACION', 'l', 'STATE REPRESENTATIVE', null, 11],
  ['ALCALDES', 'k', 'MAYOR', 'Municipios', 1, 'jur'],
  ['LEGISLADORES_MUNICIPALES', 'k', 'MUNICIPAL LEGISLATOR', 'Municipios', undefined, 'jur'],
  ['PLEBISCITO', 'b', 'PLEBISCITE', null, 1],
];
for (const y of Object.keys(EVENTS)) {
  const Y = +y, el = `${y} Elecciones Generales (General Election)`; sources[y] = [];
  const nav = xml(y, 'NAVIGATION.xml'), links = new Set([...nav.matchAll(/<link>([^<]*)<\/link>/g)].map(m => m[1].trim()));
  for (const [pre, o, office, list, mag, unit] of CONTESTS) {
    if (![...links].some(l => l.startsWith(pre + '_'))) continue; // not on this year's ballot
    const precName = `${pre}_Precintos.xml`, hasPrec = links.has(precName);
    const sums = hasPrec ? precinctSums(xml(y, precName)) : null;
    if (hasPrec) sources[y].push({ label: `CEE ${y} Escrutinio General, ${pre.replace(/_/g, ' ')}, results by precinct`, url: EVENTS[y] + precName });
    const stated = []; // { d, jur, opts, w, src, listOpts }
    if (list) {
      const listName = `${pre}_${list}.xml`, lx = xml(y, listName);
      sources[y].push({ label: `CEE ${y} Escrutinio General, ${title(lx)}`, url: EVENTS[y] + listName });
      for (const g of groups(lx)) {
        const one = xml(y, g.link);
        const src = { url: EVENTS[y] + g.link, label: `CEE ${y} Escrutinio General, ${title(one)}` };
        // district: "San Juan I" (senatorial) or "Distrito Rep. 01" -> "01"; municipality as printed
        const d = unit === 'd' ? (/^Distrito Rep\. (\d+)$/.test(g.desc) ? g.desc.match(/(\d+)$/)[1] : g.desc) : null;
        stated.push({ d, jur: unit === 'jur' ? g.desc : null, opts: g.opts, oneOpts: options(one), w: writeIns(one), src });
      }
    } else {
      const resName = `${pre}_Resumen.xml`, res = xml(y, resName);
      const src = { url: EVENTS[y] + resName, label: `CEE ${y} Escrutinio General, ${title(res)}` };
      sources[y].push(src);
      stated.push({ d: o === 'b' ? es(tag(res, 'title')) : (o === 'u' || o === 'l') ? 'Acumulación' : null, opts: options(res), w: writeIns(res), src });
    }
    for (const s of stated) {
      const where = `${y} ${office} ${s.d || s.jur || ''}`.trim();
      const ours = sums && sums.get(s.opts.map(x => x.name).sort().join('|'));
      if (sums && !ours) checks.push({ what: `${where}: precinct rows found`, ours: 'none', official: 'stated' });
      for (const x of s.opts) {
        const v = ours ? ours.get(x.name) : x.votes;
        b.add({ y: Y, el, o, office, d: s.d, jur: s.jur, mag, name: x.name, party: x.party, votes: v, src: s.src });
        if (ours) checks.push({ what: `${where} ${x.name}: precinct rows summed vs stated total`, ours: v, official: x.votes });
        if (s.oneOpts) {
          const one = s.oneOpts.find(k => k.name === x.name);
          checks.push({ what: `${where} ${x.name}: ${list} list vs the contest's own result file`, ours: x.votes, official: one ? one.votes : 'missing' });
        }
      }
      if (s.w != null) b.add({ y: Y, el, o, office, d: s.d, jur: s.jur, mag, name: 'NOMINACIÓN DIRECTA', votes: s.w, writein: true, src: s.src });
    }
  }
}

write(st, { authority: 'Comisión Estatal de Elecciones de Puerto Rico (CEE)', sources, contests: b.contests(), checks, notes });
