'use strict';
// Official portraits of state officeholders: each person's photo URL from Open States (state legislature
// and executive websites), cropped to the site's two portrait sizes as WebP in public/portraits/state/{s,w}.
// Runs locally (needs tools/node_modules/sharp); existing files are kept unless --force.
const fs = require('fs');
const path = require('path');
const sharp = require('../node_modules/sharp');

const ROOT = path.join(__dirname, '../../public/portraits/state');
const FORCE = process.argv.includes('--force');
// official sources only: government sites, Open States' copies of them, Wikimedia Commons (no news or campaign photos)
const OFFICIAL = /\.gov$|\.gov\.|usgovcloudapi|legis|senate|house|assembly|capitol|state\.[a-z]{2}\.us|\.us$|^s3\.amazonaws\.com$|^storage\.googleapis\.com$|wikimedia\.org$/i;
const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
const all = JSON.parse(fs.readFileSync(path.join(__dirname, '../../server/congress/data/state.json'), 'utf8')).people;
const people = all.filter(p => p.image && OFFICIAL.test(hostOf(p.image)));
// drop files for anyone whose photo is no longer from an official source
for (const p of all) if (!people.includes(p)) for (const d of ['s', 'w']) fs.rmSync(path.join(ROOT, d, p.id + '.webp'), { force: true });
for (const d of ['s', 'w']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 VoteDash/1.0', Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };

const todo = people.filter(p => FORCE || !fs.existsSync(path.join(ROOT, 's', p.id + '.webp')));
// a few requests at a time per host, many hosts at once
const byHost = new Map(); for (const p of todo) { let h = 'x'; try { h = new URL(p.image).host; } catch {} (byHost.get(h) || byHost.set(h, []).get(h)).push(p); }
const stats = { ok: 0, fail: 0, small: 0 }; const fails = [];
// some legislature hosts refuse Node's TLS handshake but serve curl; fall back to it
const { execFile } = require('child_process');
const viaCurl = u => new Promise((ok, no) => execFile('curl.exe', ['-s', '-f', '-L', '--max-time', '25', '-A', UA['User-Agent'], u], { encoding: 'buffer', maxBuffer: 32 << 20, windowsHide: true }, (e, out) => e || !out.length ? no(new Error('curl failed')) : ok(out)));
async function get(u) {
  try { const r = await fetch(u.replace(/^http:\/\//, 'https://'), { headers: UA, signal: AbortSignal.timeout(25000), redirect: 'follow' }); if (r.ok) return Buffer.from(await r.arrayBuffer()); } catch {}
  return viaCurl(u);
}
async function one(p) {
  try {
    const buf = await get(p.image);
    const img = sharp(buf, { failOn: 'none' }).rotate();
    const m = await img.metadata();
    if (!m.width || m.width < 60 || m.height < 60) { stats.small++; throw new Error(`too small ${m.width}x${m.height}`); }
    // portrait crop biased to the top of the frame, where the face is
    await sharp(buf, { failOn: 'none' }).rotate().resize(120, 147, { fit: 'cover', position: 'north' }).webp({ quality: 72 }).toFile(path.join(ROOT, 's', p.id + '.webp'));
    await sharp(buf, { failOn: 'none' }).rotate().resize(360, 440, { fit: 'cover', position: 'north', withoutEnlargement: false }).webp({ quality: 72 }).toFile(path.join(ROOT, 'w', p.id + '.webp'));
    stats.ok++;
  } catch (e) { stats.fail++; fails.push([p.state, p.name, p.image, e.message]); }
}
(async () => {
  const t0 = Date.now();
  await Promise.all([...byHost.values()].map(async list => { for (let i = 0; i < list.length; i += 3) await Promise.all(list.slice(i, i + 3).map(one)); }));
  fs.writeFileSync(path.join(__dirname, '../../../portrait-failures.json'), JSON.stringify(fails, null, 1));
  console.log('portraits', stats, 'of', todo.length, Math.round((Date.now() - t0) / 1000) + 's');
  const hosts = {}; for (const f of fails) { const h = (f[2].match(/\/\/([^/]+)/) || [])[1]; hosts[h] = (hosts[h] || 0) + 1; }
  console.log(Object.entries(hosts).sort((a, b) => b[1] - a[1]).slice(0, 15));
})();
