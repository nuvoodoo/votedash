'use strict';
// Merge every per-state file in ./data (written by ./states/{XX}.js from the state's own campaign finance disclosures)
// into server/congress/data/state-finance/{XX}.json (every filer, every cycle, every contributor) and
// state-finance.json (per state: agency, sources, notes; per officeholder: which filer records are theirs).
// Every filer ships; a check whose figures differ is shown on that filer as a discrepancy in the agency's own figures.
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'data');
const OUTDIR = process.env.CONGRESS_OUT || path.join(__dirname, '../../../server/congress/data');
const STATE_JSON = [process.env.CONGRESS_OUT, path.join(__dirname, '../../../server/congress/data')].filter(Boolean).map(d => path.join(d, 'state.json')).find(f => fs.existsSync(f));
const ids = new Set(JSON.parse(fs.readFileSync(STATE_JSON, 'utf8')).people.map(p => p.id));
const DIR = path.join(OUTDIR, 'state-finance');
fs.mkdirSync(DIR, { recursive: true });

// write beside, then swap in; Windows refuses the swap while another process has the file open, so write in place then
function put(f, data) { fs.writeFileSync(f + '.part', data); try { fs.renameSync(f + '.part', f); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EBUSY') throw e; fs.writeFileSync(f, data); fs.rmSync(f + '.part', { force: true }); } }
const people = {}, states = {}, log = [];
const zlib = require('zlib');
for (const f of fs.existsSync(DATA) ? fs.readdirSync(DATA).filter(f => /^[A-Z]{2}\.json(\.gz)?$/.test(f)) : []) {
  const raw = fs.readFileSync(path.join(DATA, f));
  const s = JSON.parse((f.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString('utf8'));
  // a state with more filers than one JSON string holds ships its filers in {XX}.1.json.gz, {XX}.2.json.gz, ... beside {XX}.json.gz
  for (const p of fs.readdirSync(DATA).filter(p => p.startsWith(f.slice(0, 2) + '.') && /^[A-Z]{2}\.\d+\.json\.gz$/.test(p)).sort((a, b) => parseInt(a.split('.')[1]) - parseInt(b.split('.')[1]))) for (const x of JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA, p))).toString('utf8')).filers) s.filers.push(x);
  // every field an importer writes passes through (nothing the state publishes is dropped here); the standard ones are normalized
  const filers = s.filers.map(x => ({ ...x, id: x.id && ids.has(x.id) ? x.id : null, name: x.name, office: x.office || null, district: x.district || null, party: x.party || null,
    committee: x.committee || null, cycle: x.cycle || s.cycle || null, from: x.from || null, to: x.to || null, raised: x.raised ?? null, spent: x.spent ?? null, cash: x.cash ?? null,
    top: x.top || null, type: x.type || null, local: x.local || null, kinds: x.kinds || null, contributors: x.contributors || null, payees: x.payees || null, inkind: x.inkind ?? null, issues: x.issues || null, src: x.src || null }));
  filers.sort((a, b) => (b.to || '').localeCompare(a.to || '') || (b.raised || 0) - (a.raised || 0));
  filers.forEach((x, i) => { if (x.id) (people[x.id] ||= { st: s.state, f: [] }).f.push(i); });
  // {ST}.json: the fields the listing pages use (light, loaded per page); {ST}.detail.gz: every other field the importer wrote
  // (top contributors, contributors, payees, in-kind, loans, debts, reports, filing ids, source, discrepancies, ...) as the filer's own gzip member at
  // f.at = [offset, length], read one at a time on the filer's page. A stated zero is kept; only null and empty lists are left out.
  // the detail is split into files under 80 MB ({ST}.detail.gz, {ST}.detail.1.gz, ...; GitHub refuses files over 100 MB): f.at = [offset, length, part]
  const PART_MAX = 80 * 1024 * 1024, files = [[]]; let off = 0;
  const INDEX = new Set(['id', 'name', 'office', 'district', 'party', 'committee', 'cycle', 'from', 'to', 'raised', 'spent', 'cash', 'type', 'local']);
  const COUNTS = { contributors: 'nc', payees: 'np', issues: 'ni' };
  for (const x of filers) {
    const d = {};
    for (const k of Object.keys(x)) { const v = x[k]; if (INDEX.has(k)) { if (v == null) delete x[k]; continue; } delete x[k]; if (v != null && !(Array.isArray(v) && !v.length)) d[k] = v; }
    for (const [k, n] of Object.entries(COUNTS)) if (Array.isArray(d[k])) x[n] = d[k].length;
    if (Object.keys(d).length) {
      const z = zlib.gzipSync(JSON.stringify(d));
      if (off && off + z.length > PART_MAX) { files.push([]); off = 0; }
      x.at = files.length > 1 ? [off, z.length, files.length - 1] : [off, z.length]; off += z.length; files[files.length - 1].push(z);
    } }
  const partName = i => s.state + (i ? `.detail.${i}.gz` : '.detail.gz');
  files.forEach((p, i) => put(path.join(DIR, partName(i)), Buffer.concat(p)));
  for (const f of fs.readdirSync(DIR)) { const m = new RegExp(`^${s.state}\\.detail\\.(\\d+)\\.gz$`).exec(f); if (m && +m[1] >= files.length) fs.rmSync(path.join(DIR, f)); }
  put(path.join(DIR, s.state + '.json'), JSON.stringify(filers));
  states[s.state] = { authority: s.authority, cycle: s.cycle || null, sources: s.sources || [], notes: s.notes || [], n: filers.length };
  log.push(`${s.state}: ${filers.length} filer records, ${filers.filter(x => x.id).length} linked to officeholders, ${filers.filter(x => x.ni).length} with discrepancies`);
}
put(path.join(OUTDIR, 'state-finance.json'), JSON.stringify({ built: new Date().toISOString(), states, people }));
console.log(log.join('\n'));
console.log(Object.keys(people).length, 'officeholders linked;', Object.values(states).reduce((a, s) => a + s.n, 0), 'filer records in', Object.keys(states).length, 'states');
