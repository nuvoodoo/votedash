'use strict';
// Puerto Rico: Comisión Estatal de Elecciones (CEE), "Escrutinio" (canvass) result files, static XML (ISO-8859-1) on one
// host per event (elecciones{year}, primarias{year}, resultados2017, democrata{year}, special-election hosts). Several hosts
// serve an expired TLS certificate, so the files are fetched once with certificate checking off into RAW/PR/{dir}/ and
// read from there. Events the CEE published only as HTML pages or PDFs are read further down.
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
const { RAW, builder, write, num, csv, text } = require('../lib');
const st = 'PR';
// Every CEE event published in the same XML format, as listed on the CEE's own event index (ceepur.org/eventoscee/ and
// each host's homepage.xml): general elections, the parties' local primaries ("PRIMARIAS LOCALES {year} {party}"), the
// 2017 status plebiscite ("PLEBISCITO DE ESTATUS DE PUERTO RICO") and the 2021 special election ("ELECCION ESPECIAL
// VACANTE REPRESENTANTE POR ACUMULACION PNP"), the Democratic Party's presidential primaries of 2020 and 2024, and the
// special elections listed below. dir = raw subfolder. primary = the party as printed in the files' <pe>.
const PNP = 'PARTIDO NUEVO PROGRESISTA', PPD = 'PARTIDO POPULAR DEMOCRÁTICO', DEM = 'PARTIDO DEMÓCRATA DE PR';
const EVENTS = [
  { dir: '2016', y: 2016, el: '2016 Elecciones Generales (General Election)', base: 'https://elecciones2016.ceepur.org/Escrutinio_General_77/data/', tag: 'Escrutinio General' },
  { dir: '2016-primarias-ppd', y: 2016, el: '2016 Primarias Locales PPD (Local Primary)', primary: PPD, base: 'https://primarias2016.ceepur.org/PRIMARIAS_LOCALES_2016_PPD_49/Escrutinio_74/data/', tag: 'Primarias Locales PPD, Escrutinio' },
  { dir: '2016-primarias-pnp', y: 2016, el: '2016 Primarias Locales PNP (Local Primary)', primary: PNP, base: 'https://primarias2016.ceepur.org/PRIMARIAS_LOCALES_2016_PNP_50/Escrutinio_75/data/', tag: 'Primarias Locales PNP, Escrutinio' },
  { dir: '2017-plebiscito', y: 2017, el: '2017 Plebiscito de Estatus de Puerto Rico (Status Plebiscite)', base: 'https://resultados2017.ceepur.org/Escrutinio_General_79/data/', tag: 'Plebiscito de Estatus, Escrutinio General' },
  { dir: '2020', y: 2020, el: '2020 Elecciones Generales (General Election)', base: 'https://elecciones2020.ceepur.org/Escrutinio_General_93/data/', tag: 'Escrutinio General' },
  { dir: '2020-primarias-ppd', y: 2020, el: '2020 Primarias Locales PPD (Local Primary)', primary: PPD, base: 'https://primarias2020.ceepur.org/PRIMARIAS_LOCALES_2020_PPD_57/Escrutinio_91/data/', tag: 'Primarias Locales PPD, Escrutinio General' },
  { dir: '2020-primarias-pnp', y: 2020, el: '2020 Primarias Locales PNP (Local Primary)', primary: PNP, base: 'https://primarias2020.ceepur.org/PRIMARIAS_LOCALES_2020_PNP_58/Escrutinio_90/data/', tag: 'Primarias Locales PNP, Escrutinio General' },
  { dir: '2020-democrata', y: 2020, el: '2020 Partido Demócrata de Puerto Rico Primaria Presidencial (Presidential Primary)', primary: DEM, base: 'https://democrata2020.ceepur.org/ESCRUTINIO_GENERAL_89/data/', tag: 'Primaria Presidencial Demócrata, Escrutinio General' },
  { dir: '2021-especial-pnp', y: 2021, el: '2021 Elección Especial Vacante Representante por Acumulación PNP (Special Election)', sp: true, base: 'https://eleccionespecial2021.ceepur.org/ESCRUTINIO_GENERAL_95/data/', tag: 'Elección Especial, Escrutinio General' },
  { dir: '2024', y: 2024, el: '2024 Elecciones Generales (General Election)', base: 'https://elecciones2024.ceepur.org/Escrutinio_General_123/data/', tag: 'Escrutinio General' },
  { dir: '2024-democrata', y: 2024, el: '2024 Primaria Presidencial Demócrata (Presidential Primary)', primary: DEM, base: 'https://democrata2024.ceepur.org/ESCRUTINIO_117/data/', tag: 'Primaria Presidencial Demócrata, Escrutinio' },
  { dir: '2024-primarias-ppd', y: 2024, el: '2024 Primarias Locales PPD (Local Primary)', primary: PPD, base: 'https://primarias2024.ceepur.org/PRIMARIAS_LOCALES_2024_PPD_73/Escrutinio_General_119/data/', tag: 'Primarias Locales PPD, Escrutinio General' },
  { dir: '2024-primarias-pnp', y: 2024, el: '2024 Primarias Locales PNP (Local Primary)', primary: PNP, base: 'https://primarias2024.ceepur.org/PRIMARIAS_LOCALES_2024_PNP_74/Escrutinio_General_118/data/', tag: 'Primarias Locales PNP, Escrutinio General' },
  // special elections (vacancies) on the CEE event index, each on its own host; year from the host name or, where it has
  // none, the date stamped on the canvass files
  // Guaynabo 2017: the Escrutinio General files were never filled in ("COLEGIOS REPORTADOS 0" of 80, every candidate 0);
  // the only count the CEE published is the election-night one (80 of 80 voting places), shipped as unofficial with a note.
  { dir: '2017-especial-guaynabo-noche', y: 2017, el: '2017 Elección Especial de Guaynabo (Special Election)', sp: true, status: 'unofficial', base: 'https://guaynabo.ceepur.org/Noche_del_Evento_80/data/', tag: 'Elección Especial de Guaynabo, Noche del Evento', blank: { dir: '2017-especial-guaynabo', base: 'https://guaynabo.ceepur.org/Escrutinio_General_81/data/', file: 'ALCALDES_Guaynabo.xml' } },
  { dir: '2019-especiales-pnp', y: 2019, el: '2019 Elecciones Especiales PNP (Special Elections)', sp: true, base: 'https://eleccionesespeciales2019.ceepur.org/ELECCIONES_ESPECIALES_PNP_2019_55/ESCRUTINIO_GENERAL_84/data/', tag: 'Elecciones Especiales PNP, Escrutinio General' },
  { dir: '2019-especial-ppd-humacao', y: 2019, el: '2019 Elección Especial PPD Alcalde de Humacao (Special Election)', sp: true, base: 'https://eleccionesespeciales2019.ceepur.org/Eleccion_Especial_PPD_Alcalde_de_Humacao_54/ESCRUTUNIO_GENERAL_85/data/', tag: 'Elección Especial PPD Alcalde de Humacao, Escrutinio General' },
  { dir: '2021-congresional', y: 2021, el: '2021 Elección para Crear la Delegación Congresional de PR (Congressional Delegation Election)', base: 'https://congresional.ceepur.org/ESCRUTINIO_GENERAL_97/data/', tag: 'Delegación Congresional, Escrutinio General' },
  { dir: '2022-especial-guaynabo', y: 2022, el: '2022 Elección Especial de Guaynabo (Special Election)', sp: true, base: 'https://guaynabo2022.ceepur.org/Escrutinio_General_100/data/', tag: 'Elección Especial de Guaynabo 2022, Escrutinio General' },
  { dir: '2022-especial-hatillo', y: 2022, el: '2022 Elección Especial Vacante Alcalde de Hatillo PPD (Special Election)', sp: true, base: 'https://hatillo2022.ceepur.org/ESCRUTINIO_GENERAL_102/data/', tag: 'Elección Especial Alcalde de Hatillo, Escrutinio General' },
  { dir: '2022-especial-guayama', y: 2022, el: '2022 Elección Especial de Guayama (Special Election)', sp: true, base: 'https://guayama2022.ceepur.org/Escrutinio_General_104/data/', tag: 'Elección Especial de Guayama 2022, Escrutinio General' },
  { dir: '2022-especial-aguasbuenas-humacao', y: 2022, el: '2022 Elección Especial de Aguas Buenas y Humacao (Special Election)', sp: true, base: 'https://abh2022.ceepur.org/Escrutinio_General_106/data/', tag: 'Elección Especial de Aguas Buenas y Humacao, Escrutinio General' },
  { dir: '2022-especial-trujilloalto', y: 2022, el: '2022 Elección Especial de Trujillo Alto (Special Election)', sp: true, base: 'https://trujilloalto2022.ceepur.org/Escrutinio_General_109/data/', tag: 'Elección Especial de Trujillo Alto 2022, Escrutinio General' },
  // "Elección Especial Senador Distrito 1": its files print island-wide and municipal results only; senatorial district 1
  // is "San Juan I" in the CEE's general-election district list
  { dir: '2022-especial-senador-distrito1', y: 2022, el: '2022 Elección Especial Senador Distrito 1 (Special Election)', sp: true, d: 'San Juan I', base: 'https://senadordistrito1.ceepur.org/Escrutinio_General_111/data/', tag: 'Elección Especial Senador Distrito 1, Escrutinio General' },
  { dir: '2022-especial-representante-distrito3', y: 2022, el: '2022 Elección Especial Distrito Representativo 3 (Special Election)', sp: true, base: 'https://representantedistrito3.ceepur.org/Escrutinio_General_113/data/', tag: 'Elección Especial Distrito Representativo 3, Escrutinio General' },
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function xml(ev, name) {
  const f = path.join(RAW, st, ev.dir, name);
  if (!fs.existsSync(f) || !fs.statSync(f).size) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    execFileSync('curl.exe', ['-s', '-f', '-k', '-L', '--compressed', '--max-time', '300', '-A', UA, '-o', f, ev.base + name], { windowsHide: true });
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
// [file prefix, o, office, unit list file suffix (null = island-wide Resumen), seats, district or jurisdiction, special]
// Seats are given for general elections only; a primary's or special election's files do not print how many nominees
// or vacancies there are, so those leave them unset.
const CONTESTS = [
  ['GOBERNADOR', 'x', 'GOVERNOR', null, 1],
  ['COMISIONADO_RESIDENTE', 'f', 'RESIDENT COMMISSIONER', null, 1],
  ['PRESIDENTE', 'f', 'PRESIDENT', null, 1],
  ['SENADORES_POR_DISTRITO', 'u', 'STATE SENATOR', 'Distritos_Senatoriales', 2, 'd'],
  ['REPRESENTANTES_POR_DISTRITO', 'l', 'STATE REPRESENTATIVE', 'Distritos_Representativos', 1, 'd'],
  ['SENADORES_POR_ACUMULACION', 'u', 'STATE SENATOR', null, 11],
  ['REPRESENTANTES_POR_ACUMULACION', 'l', 'STATE REPRESENTATIVE', null, 11],
  // held with the 2020 PNP primary: "ELECCION ESPECIAL - SENADORES POR ACUMULACION" (special, per its own file name)
  ['ELECCION_ESPECIAL_-_SENADORES_POR_ACUMULACION', 'u', 'STATE SENATOR', null, undefined, null, true],
  ['ALCALDES', 'k', 'MAYOR', 'Municipios', 1, 'jur'],
  ['LEGISLADORES_MUNICIPALES', 'k', 'MUNICIPAL LEGISLATOR', 'Municipios', undefined, 'jur'],
  // 2020 Democratic presidential primary, delegate-group vote by senatorial district. Every district carries the same
  // candidate list, so the precinct file cannot be split by district: checked against each district's own file instead.
  ['GRUPO_DE_DELEGADOS', 'f', 'DELEGATE GROUP', 'Distritos_Senatoriales', undefined, 'd', false, true],
  // 2021 "ELECCION PARA CREAR LA DELEGACION CONGRESIONAL DE PR": a Senate (SENADO) and a House (CAMARA) list, island-wide
  ['SENADO', 'k', 'CONGRESSIONAL DELEGATE (SENATE)', null, undefined, 'pr'],
  ['CAMARA', 'k', 'CONGRESSIONAL DELEGATE (HOUSE)', null, undefined, 'pr'],
  ['PLEBISCITO', 'b', 'PLEBISCITE', null, 1],
  ['CONSULTA_DE_ESTATUS', 'b', 'PLEBISCITE', null, 1],
];
for (const ev of EVENTS) {
  const { y, el, primary } = ev, Y = y; sources[y] = sources[y] || [];
  const nav = xml(ev, 'NAVIGATION.xml'), links = [...new Set([...nav.matchAll(/<link>([^<]*)<\/link>/g)].map(m => m[1].trim()))];
  // the file of a contest by suffix; a few files carry a stray trailing "_" (e.g. 2016 PNP COMISIONADO_RESIDENTE_Resumen_.xml)
  const file = (pre, suf) => links.find(l => l === `${pre}_${suf}.xml` || l === `${pre}_${suf}_.xml`);
  const short = `${y} ${ev.tag.split(',')[0]}`;
  if (ev.blank) { // the empty canvass: published as a source and quoted in a note, both figures
    const x = xml({ dir: ev.blank.dir, base: ev.blank.base }, ev.blank.file), night = xml(ev, ev.blank.file);
    const rep = s => (s.match(/<report>[\s\S]*?<qty>(\d+)<\/qty><total>(\d+)<\/total>/) || []).slice(1).join(' of ');
    const fig = s => options(s).map(o => `${o.name} ${o.votes}`).join(', ');
    sources[y].push({ label: `CEE ${y} ${short.slice(5)}, Escrutinio General, ${title(x)}`, url: ev.blank.base + ev.blank.file });
    notes.push({ y, text: `Guaynabo mayoral special election: the CEE's Escrutinio General page reports ${rep(x)} voting places and ${fig(x)}; its election-night page reports ${rep(night)} voting places and ${fig(night)}. The election-night figures are shown, as unofficial.` });
  }
  for (const [pre, o, office, list, mag0, unit, spc, noPrec] of CONTESTS) {
    if (!links.some(l => l.startsWith(pre + '_'))) continue; // not on this event's ballot
    const sp = !!(ev.sp || spc), mag = primary || sp ? undefined : mag0;
    const precName = noPrec ? null : file(pre, 'Precintos');
    const sums = precName ? precinctSums(xml(ev, precName)) : null;
    if (precName) sources[y].push({ label: `CEE ${y} ${ev.tag}, ${pre.replace(/_/g, ' ')}, results by precinct`, url: ev.base + precName });
    const stated = []; // { d, jur, opts, w, src, listOpts }
    if (list && file(pre, list)) {
      const listName = file(pre, list), lx = xml(ev, listName);
      sources[y].push({ label: `CEE ${y} ${ev.tag}, ${title(lx)}`, url: ev.base + listName });
      for (const g of groups(lx)) {
        const one = xml(ev, g.link);
        const src = { url: ev.base + g.link, label: `CEE ${y} ${ev.tag}, ${title(one)}` };
        // district: "San Juan I" (senatorial) or "Distrito Rep. 01" -> "01"; municipality as printed
        const d = unit === 'd' ? (/^Distrito Rep\. (\d+)$/.test(g.desc) ? g.desc.match(/(\d+)$/)[1] : g.desc) : null;
        stated.push({ d, jur: unit === 'jur' ? g.desc : null, opts: g.opts, oneOpts: options(one), w: writeIns(one), src });
      }
    } else {
      const resName = file(pre, 'Resumen'), res = xml(ev, resName);
      const src = { url: ev.base + resName, label: `CEE ${y} ${ev.tag}, ${title(res)}` };
      sources[y].push(src);
      // no district list (a one-district special election): the district named for the event
      const d = o === 'b' ? es(tag(res, 'title')) : list ? ev.d : (o === 'u' || o === 'l') ? 'Acumulación' : null;
      stated.push({ d, jur: unit === 'pr' ? 'Puerto Rico' : null, opts: options(res), w: writeIns(res), src });
    }
    for (const s of stated) {
      const where = `${short} ${office}${sp ? ' (special)' : ''} ${s.d || s.jur || ''}`.trim();
      const ours = sums && sums.get(s.opts.map(x => x.name).sort().join('|'));
      if (sums && !ours) checks.push({ what: `${where}: precinct rows found`, ours: 'none', official: 'stated' });
      for (const x of s.opts) {
        const v = ours ? ours.get(x.name) : x.votes;
        b.add({ y: Y, el, status: ev.status, o, office, d: s.d, jur: s.jur, sp, primary, mag, name: x.name, party: x.party, votes: v, src: s.src });
        if (ours) checks.push({ what: `${where} ${x.name}: precinct rows summed vs stated total`, ours: v, official: x.votes });
        if (s.oneOpts) {
          const one = s.oneOpts.find(k => k.name === x.name);
          checks.push({ what: `${where} ${x.name}: ${list} list vs the contest's own result file`, ours: x.votes, official: one ? one.votes : 'missing' });
        }
      }
      if (s.w != null) b.add({ y: Y, el, status: ev.status, o, office, d: s.d, jur: s.jur, sp, primary, mag, name: 'NOMINACIÓN DIRECTA', votes: s.w, writein: true, src: s.src });
    }
  }
}

// 2016 Democratic presidential primary ("Primarias Presidenciales Demócratas 2016"): published as an HTML page only,
// democratas2016.ceepur.org/escrutinio/Isla-Escrutinio.htm (saved in RAW/PR/2016-democrata/). "*OTROS" is not a candidate:
// the page itself breaks it down into blank, null and special-table ballots; checked both ways against the stated TOTAL.
{
  const url = 'http://democratas2016.ceepur.org/escrutinio/Isla-Escrutinio.htm';
  const h = fs.readFileSync(path.join(RAW, st, '2016-democrata', 'Isla-Escrutinio.htm'), 'utf8');
  const cell = s => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const grid = h.slice(h.indexOf('MainContent_grvCandidatos'), h.indexOf('</table>', h.indexOf('MainContent_grvCandidatos')));
  const rows = [...grid.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => cell(c[1])));
  const src = { url, label: 'CEE 2016 Primarias Presidenciales Demócratas, Escrutinio, Resultados Isla' };
  sources[2016].push(src);
  const el = '2016 Primarias Presidenciales Demócratas (Presidential Primary)';
  let sum = 0, otros = null, total = null;
  for (const r of rows) {
    if (r[0] === 'TOTAL') { total = num(r[2]); continue; }
    if (r.length < 4) continue;
    if (r[1] === '*OTROS') { otros = num(r[2]); continue; }
    b.add({ y: 2016, el, o: 'f', office: 'PRESIDENT', primary: DEM, name: r[1], votes: r[2], src }); sum += num(r[2]);
  }
  const lab = n => { const m = h.match(new RegExp(`<label>${n}</label>[\\s\\S]*?<span[^>]*>([\\d,]+)</span>`)); return m ? num(m[1]) : 'missing'; };
  checks.push({ what: '2016 Primarias Presidenciales Demócratas PRESIDENT: candidates + *OTROS vs stated TOTAL', ours: sum + otros, official: total });
  const parts = ['Papeletas en Blanco', 'Papeletas Nulas', 'Referidas a Mesa Especial'].map(lab);
  checks.push({ what: '2016 Primarias Presidenciales Demócratas PRESIDENT: blank + null + special-table ballots vs stated *OTROS', ours: parts.every(Number.isFinite) ? parts.reduce((a, c) => a + c, 0) : parts.join('/'), official: otros });
}

// Special elections published only as a PDF or a spreadsheet page, transcribed into RAW/PR/transcribed/*.csv (page,
// unidad, colegio, one column per option as the document heads it, then TOTAL DE VOTANTES; a TOTAL row as printed).
// Candidate names: Gurabo 2017 heads its columns with initials only (VPD, RRS, JÁ, LDCLS, JC); the names are those of the
// CEE's sample ballot, in the same ballot order ("Papeleta Modelo Gurabo 2017.pdf"). The District 27 sheet shows the names
// as images (read from them; same order as "PAPELETA MODELO DistRep27.pdf").
const DOCS = 'https://ww2.ceepur.org/sites/ComisionEE/es-pr/Eventos%20Electorales/Documents/';
const TRANSCRIBED = [
  { file: '2017-especial-gurabo.csv', y: 2017, el: '2017 Elección Especial para Cubrir la Vacante del Alcalde de Gurabo (Special Election)', o: 'k', office: 'MAYOR', jur: 'Gurabo', scan: true,
    names: { VPD: 'Vimarie Peña Dávila', RRS: 'Rosachely Rivera Santana', 'JÁ': 'Junior Álamo', LDCLS: 'Luis Daniel Colón La Santa', JC: 'John Corales' }, nd: 'NOMINACION DIRECTA',
    src: { url: DOCS + 'Gurabo%202017%20-%20Resultados.pdf', label: 'CEE 2017 Resultados oficial para cubrir la vacante del Alcalde de Gurabo, Escrutinio General (scanned PDF)' } },
  { file: '2018-especial-distrep27.csv', y: 2018, el: '2018 Elección Especial PNP Representante de Distrito Representativo Núm. 27 (Special Election)', o: 'l', office: 'STATE REPRESENTATIVE', d: '27', nd: 'NOMINACIÓN DIRECTA',
    src: { url: 'http://w1.ceepur.org/dist27/DistRep27-esc.htm', label: 'CEE 2018 Elección Especial PNP Representante Distrito 27, Resultados Escrutinio General' } },
  { file: '2018-especial-dr35-pnp.csv', y: 2018, el: '2018 Elección Especial PNP Representante por el Distrito Representativo Núm. 35 (Special Election)', o: 'l', office: 'STATE REPRESENTATIVE', d: '35', nd: 'NOMINACIÓN DIRECTA',
    src: { url: DOCS + 'EE%20DR35%20PNP%20-%20ESC.pdf', label: 'CEE 2018 Elección Especial PNP Representante Distrito 35, Resultados Escrutinio General (PDF)' } },
];
const NOT_CAND = /^(NOMINACI.N DIRECTA|BLANCO|PAPELETAS EN BLANCO|NULAS.*|RECUSADAS NO ADJUDICADAS|PROTESTADAS NO ADJUDICADAS|TOTAL DE VOTANTES)$/;
for (const t of TRANSCRIBED) {
  const rows = csv(text(path.join(RAW, st, 'transcribed', t.file))).filter(r => r.length > 1);
  const head = rows[0], body = rows.slice(1).filter(r => r[1] !== 'TOTAL'), tot = rows.find(r => r[1] === 'TOTAL');
  const ti = head.indexOf('TOTAL DE VOTANTES'), tag = `${t.y} ${t.el.replace(/ \(.*$/, '').replace(/^\d{4} /, '')}`;
  sources[t.y] = sources[t.y] || []; sources[t.y].push(t.src, { url: t.src.url, label: `${t.src.label}: transcribed, votedash-certified-raw/PR/transcribed/${t.file}` });
  if (t.scan) notes.push({ y: t.y, text: `Read from the scanned ${decodeURIComponent(t.src.url.split('/').pop())}` });
  const colSum = i => body.reduce((a, r) => a + num(r[i] || 0), 0);
  for (const r of body) checks.push({ what: `${tag}, unidad ${r[1]} colegio ${r[2]} (page ${r[0]}): options summed vs printed TOTAL DE VOTANTES`, ours: head.slice(3, ti).reduce((a, h, k) => a + num(r[3 + k] || 0), 0), official: num(r[ti]) });
  for (let i = 3; i < ti; i++) {
    const h = head[i];
    if (tot && tot[i] !== '') checks.push({ what: `${tag} ${h}: rows summed vs printed TOTAL`, ours: colSum(i), official: num(tot[i]) });
    if (NOT_CAND.test(h) && h !== t.nd) continue; // blank, null, challenged ballots: not votes for an option
    const base = { y: t.y, el: t.el, o: t.o, office: t.office, d: t.d || null, jur: t.jur || null, sp: true, src: t.src };
    if (h === t.nd) b.add({ ...base, name: 'NOMINACIÓN DIRECTA', votes: colSum(i), writein: true });
    else b.add({ ...base, name: (t.names && t.names[h]) || h, party: PNP, votes: colSum(i) });
  }
  if (tot) checks.push({ what: `${tag}: row TOTAL DE VOTANTES summed vs printed total`, ours: colSum(ti), official: num(tot[ti]) });
}

// 2016 "Consulta al Pueblo de Vieques sobre la Construcción de un Puente entre Vieques y Ceiba" (April 3, 2016): an HTML
// page only, consultavieques.ceepur.org/escrutinio/resultadosesc.aspx.htm (saved in RAW/PR/2016-consulta-vieques/).
{
  const url = 'http://consultavieques.ceepur.org/escrutinio/resultadosesc.aspx.htm';
  const raw = fs.readFileSync(path.join(RAW, st, '2016-consulta-vieques', 'resultadosesc.aspx.htm'));
  const h = (/charset=utf-8/i.test(raw.toString('latin1')) ? raw.toString('utf8') : raw.toString('latin1')).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const n = re => { const m = h.match(re); return m ? num(m[1]) : NaN; };
  const yes = n(/S. \/ YES ([\d,]+)/), no = n(/NO \/ NO ([\d,]+)/), otros = n(/\*Otros \/ Others ([\d,]+)/), total = n(/TOTAL: ([\d,]+)/);
  const src = { url, label: 'CEE 2016 Consulta al Pueblo de Vieques sobre la Construcción de un Puente entre Vieques y Ceiba, Escrutinio' };
  sources[2016].push(src);
  const base = { y: 2016, el: '2016 Consulta al Pueblo de Vieques (Local Referendum)', o: 'b', office: 'REFERENDUM', jur: 'Vieques', d: 'Construcción de un Puente entre Vieques y Ceiba', src };
  b.add({ ...base, name: 'SÍ', votes: yes }); b.add({ ...base, name: 'NO', votes: no });
  checks.push({ what: '2016 Consulta Vieques: SÍ + NO + *Otros vs stated TOTAL', ours: yes + no + otros, official: total });
  const parts = [/Referidas a Mesa Especial Refered to Special Comittee ([\d,]+)/, /Papeletas en Blanco Blank Ballots ([\d,]+)/, /Papeletas Nulas Void Ballots ([\d,]+)/].map(n);
  checks.push({ what: '2016 Consulta Vieques: special-table + blank + void ballots vs stated *Otros', ours: parts.reduce((a, c) => a + c, 0), official: otros });
}

write(st, { authority: 'Comisión Estatal de Elecciones de Puerto Rico (CEE)', sources, contests: b.contests(), checks, notes });