'use strict';
// VoteDash Congress directory. Server-rendered pages from server/congress/data;
// the 2026 election dashboard is served as a frozen static archive under /2026/.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const D = require('./congress/data');
const P = require('./congress/pages');
const LV = require('./congress/live');
const CV = require('./congress/civics');
const BM = require('./congress/billmap');
const SP = require('./congress/statepages');
const STD = require('./congress/state');
const SBP = require('./congress/statebillpages');
const SE = require('./congress/stateelections');
const SPO = require('./congress/statepolls');
const SH = require('./congress/statehow');
const SF = require('./congress/statefinance');

const PORT = process.env.PORT || 8080;
// when this server process started: a deploy or restart, reported in /api/data-status
const STARTED = new Date().toISOString();
const PUB = path.join(__dirname, '../public');
const ARCHIVE = path.join(__dirname, '../archive');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.geojson': 'application/json' };

function send(req, res, status, body, type = 'text/html; charset=utf-8', cache = 'public, max-age=60') {
  const h = { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' };
  if (body.length > 1024 && /gzip/.test(req.headers['accept-encoding'] || '') && !/image\/(webp|png|jpeg)/.test(type)) { body = zlib.gzipSync(body); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  res.writeHead(status, h); res.end(req.method === 'HEAD' ? undefined : body);
}
function file(req, res, root, rel, cache) {
  const p = path.normalize(path.join(root, rel));
  if (!p.startsWith(root)) return false;
  let f = p;
  try { if (fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); } catch { return false; }
  if (!fs.existsSync(f)) return false;
  send(req, res, 200, fs.readFileSync(f), TYPES[path.extname(f)] || 'application/octet-stream', cache);
  return true;
}
const html = (req, res, body, status = 200) => send(req, res, status, Buffer.from(body));
const json = (req, res, obj) => send(req, res, 200, Buffer.from(JSON.stringify(obj)), 'application/json', 'public, max-age=300');

// Retired addresses. Page addresses come from names, so a renamed PAC or a merged duplicate member changes them:
// a PAC address ends in its FEC committee ID, and a member address with a state suffix (two people of one name)
// belongs to that name's member from that state.
const moved = (res, to) => { res.writeHead(301, { Location: to }); res.end(); };
const movedFunder = slug => { const id = (slug.match(/-(c\d{8})$/) || [])[1]; return id ? D.funders.get(id.toUpperCase()) : null; };
const movedMember = slug => { const s = slug.match(/^(.+)-([a-z]{2})$/); return s ? D.people.find(q => q.slug === s[1] && q.state === s[2].toUpperCase()) : null; };

// false while the state bills database is being checked or built at start (see firstStateBills)
let draining = false, billsReady = true;
const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p.length > 1 && p.endsWith('/') && !p.startsWith('/2026')) { res.writeHead(301, { Location: p.slice(0, -1) + url.search }); return res.end(); }
    if (p === '/healthz') return send(req, res, 200, Buffer.from('ok'), 'text/plain', 'no-store');
    if (p === '/readyz') return draining || !billsReady ? send(req, res, 503, Buffer.from('draining'), 'text/plain', 'no-store') : send(req, res, 200, Buffer.from('ok'), 'text/plain', 'no-store');
    if (p === '/api/data-status') { let last = null; try { last = JSON.parse(fs.readFileSync(path.join(process.env.CONGRESS_HOME || '/nonexistent', 'last-run.json'), 'utf8')); } catch {} return send(req, res, 200, Buffer.from(JSON.stringify({ dataDir: D.dataDir === path.join(__dirname, 'congress/data') ? 'bundled' : 'disk', built: D.meta.built, started: STARTED, running: nightlyRunning, last, live: { updated: LV.L.updated, sources: LV.L.sources } })), 'application/json', 'no-store'); }
    if (p === '/api/rebuild' && req.method === 'POST') { if (!process.env.REBUILD_TOKEN || req.headers.authorization !== 'Bearer ' + process.env.REBUILD_TOKEN) return send(req, res, 403, Buffer.from('forbidden'), 'text/plain', 'no-store'); runNightly(); return send(req, res, 202, Buffer.from('started'), 'text/plain', 'no-store'); }
    if (p === '/2026') { res.writeHead(301, { Location: '/2026/' }); return res.end(); }
    // the dashboard's South Bay board became its LA County board
    if (/^\/(2026\/)?board\/southbay\/?$/.test(p)) return moved(res, '/2026/board/lacounty/');
    if (p.startsWith('/2026/')) { if (file(req, res, ARCHIVE, p, 'public, max-age=3600')) return; return html(req, res, P.notFound(), 404); }
    if (p.startsWith('/c/') || p.startsWith('/portraits/') || p === '/favicon.svg') { if (file(req, res, PUB, p, p.startsWith('/portraits/') ? 'public, max-age=604800' : 'public, max-age=86400')) return; return send(req, res, 404, Buffer.from('not found'), 'text/plain'); }
    // old dashboard URLs move to the archive
    let m;
    if ((m = p.match(/^\/race\/(\d+)(\/.*)?$/))) return moved(res, `/2026/race/${m[1]}/`);
    if ((m = p.match(/^\/board(?:\/([\w-]+))?$/))) return moved(res, `/2026/board/${m[1] && fs.existsSync(path.join(ARCHIVE, '2026/board', m[1])) ? m[1] + '/' : ''}${url.search}`);
    if ((m = p.match(/^\/feed(?:\/([\w-]+))?(\/.*)?$/))) return moved(res, `/2026/feed/${m[1] && fs.existsSync(path.join(ARCHIVE, '2026/feed', m[1])) ? m[1] + '/' : ''}`);
    if (p === '/calls') return moved(res, '/2026/calls/');
    if (p === '/og.png' || p === '/og.svg') return moved(res, '/2026/og.png');
    if (p === '/api/snapshot' || p === '/api/calls') return moved(res, `/2026${p}.json`);
    if ((m = p.match(/^\/api\/race\/(\d+)$/))) return moved(res, `/2026/api/race/${m[1]}.json`);

    if (p === '/') return html(req, res, P.home());
    if (p === '/schedule') return html(req, res, P.schedule());
    if ((m = p.match(/^\/caucus\/([a-z]+)$/))) { const b = P.caucusPage(m[1], url.searchParams); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === '/leadership') { const b = P.leadership(); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/leadership\/([\w-]+)$/))) { const b = P.leaderElection(m[1]); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === CV.BASE || p.startsWith(CV.BASE + '/')) { const b = CV.page(p.slice(CV.BASE.length + 1)); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === '/api/billmap.json') { const B = BM.build(); return B ? send(req, res, 200, Buffer.from(B.json), 'application/json', 'public, max-age=3600') : send(req, res, 404, Buffer.from('{}'), 'application/json'); }
    if (p === '/api/billmap/tip') { const t = BM.tip(url.searchParams.get('k') || ''); return t ? json(req, res, t) : send(req, res, 404, Buffer.from('{}'), 'application/json'); }
    if (p === '/api/billmap/find') return json(req, res, BM.find(url.searchParams.get('q') || ''));
    if (p === '/tracker') return html(req, res, P.tracker(url.searchParams));
    if ((m = p.match(/^\/tracker\/([a-z-]+)$/))) { const b = P.trackerStage(m[1], url.searchParams); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === '/committees') return html(req, res, P.committees());
    if ((m = p.match(/^\/committee\/([a-z0-9]+)$/))) { const b = P.committee(m[1], url.searchParams); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === '/compare') return html(req, res, P.compare(url.searchParams));
    if (p === '/members') return html(req, res, P.members(url.searchParams));
    if (p === '/incoming') return html(req, res, P.incoming());
    if (p === '/2026-post-mortem' || p.startsWith('/2026-post-mortem/')) { const b = P.postMortem(p.slice('/2026-post-mortem/'.length).replace(/\/$/, '')); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === '/votes') return html(req, res, P.votes(url.searchParams));
    if (p === '/money') return html(req, res, P.moneyP(url.searchParams));
    if (p === '/about') return html(req, res, P.about());
    if (p === '/bibliography') return html(req, res, P.bibliography());
    if (p === '/search') { const r = P.search(url.searchParams); if (r && r.redirect) { res.writeHead(302, { Location: r.redirect }); return res.end(); } return html(req, res, r); }
    if (p === '/find') { P.find(url.searchParams).then(b => html(req, res, b)).catch(e => { console.error(e); send(req, res, 500, Buffer.from('Server error'), 'text/plain', 'no-store'); }); return; }
    if (p === '/issues') { const b = P.issues(); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if (p === '/sitemap.xml') return send(req, res, 200, Buffer.from(P.sitemap()), 'application/xml');
    if (p === '/robots.txt') return send(req, res, 200, Buffer.from('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /search\nSitemap: https://votedash.net/sitemap.xml\n'), 'text/plain');
    if ((m = p.match(/^\/sitemaps\/([\w-]+\.xml)$/))) { const x = P.sitemapFile(m[1]); return x ? send(req, res, 200, Buffer.from(x), 'application/xml') : html(req, res, P.notFound(), 404); }
    if (p === '/llms.txt') return send(req, res, 200, Buffer.from(P.llms()), 'text/plain; charset=utf-8');
    if (p === '/api/suggest') return json(req, res, P.suggest(url.searchParams.get('q') || ''));
    if ((m = p.match(/^\/api\/graph\/([\w-]+)$/))) { const pp = D.byId.get(m[1]); return pp ? json(req, res, P.graph(pp)) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/m\/([\w-]+)(?:\/([\w-]+))?\/?$/))) {
      const pp = D.bySlug.get(m[1]);
      if (!pp) { const to = movedMember(m[1]); return to ? moved(res, `/m/${to.slug}${m[2] ? '/' + m[2] : ''}${url.search}`) : html(req, res, P.notFound(), 404); }
      if (m[2] === 'network') return html(req, res, P.network(pp));
      const b = P.member(pp, url.searchParams, m[2]);
      if (b && b.redirect) { res.writeHead(302, { Location: b.redirect }); return res.end(); }
      return b ? html(req, res, b) : html(req, res, P.notFound(), 404);
    }
    if (p === '/states') return html(req, res, SP.states());
    if ((m = p.match(/^\/state\/([a-z]{2})(?:\/(committees|committee\/[\w-]+|bills|votes|tracker|elections|money\/\d+|bill\/[^/]+\/[a-z0-9-]+|vote\/[0-9a-f-]{36}|[a-z0-9-]+))?\/?$/))) {
      const st = m[1].toUpperCase(), rest = m[2] || '';
      const b = !rest ? SP.hub(st, P.delegation(st), SBP.hubSection(st) + SF.hubSection(st) + SPO.hubSection(st)) : rest === 'committees' ? SP.committeeList(st) : rest.startsWith('committee/') ? SP.committee(st, rest.slice(10)) : rest === 'bills' ? SBP.bills(st, url.searchParams) : rest === 'votes' ? SBP.votes(st, url.searchParams) : rest === 'tracker' ? SBP.tracker(st, url.searchParams) : rest === 'how-it-works' ? SH.page(st) : rest === 'elections' ? SE.page(st, url.searchParams) : rest === 'money' ? SF.page(st, url.searchParams) : rest.startsWith('money/') ? SF.filer(st, rest.slice(6), url.searchParams) : rest.startsWith('bill/') ? SBP.bill(st, ...rest.slice(5).split('/').map(decodeURIComponent)) : rest.startsWith('vote/') ? SBP.vote(st, rest.slice(5)) : SP.person(st, rest, SBP.record(STD.S.bySlug.get(st + '/' + rest)) + SE.record(STD.S.bySlug.get(st + '/' + rest)) + SF.record(STD.S.bySlug.get(st + '/' + rest)) + SPO.record(STD.S.bySlug.get(st + '/' + rest)));
      return b ? html(req, res, b) : html(req, res, P.notFound(), 404);
    }
    if ((m = p.match(/^\/vote\/([HS]\d+|HQ\d{4}-\d+)$/))) { const rc = D.rcByK.get(m[1]); return rc ? html(req, res, P.vote(rc)) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/bill\/([a-z]+\d+)$/))) { const b = P.bill(m[1]); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/f\/([\w-]+)(\/recipients)?$/)) && !D.fundersBySlug.get(m[1])) { const f = movedFunder(m[1]); return f ? moved(res, `/f/${f.slug}${m[2] || ''}${url.search}`) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/f\/([\w-]+)\/recipients$/))) { const f = D.fundersBySlug.get(m[1]); return f ? html(req, res, P.funderRecipients(f, url.searchParams)) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/f\/([\w-]+)$/))) { const f = D.fundersBySlug.get(m[1]); return f ? html(req, res, P.funder(f, url.searchParams)) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/industry\/([\w-]+)$/))) { const b = P.industry(m[1], url.searchParams); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    if ((m = p.match(/^\/issue\/([\w-]+)$/))) { const b = P.issue(m[1]); return b ? html(req, res, b) : html(req, res, P.notFound(), 404); }
    return html(req, res, P.notFound(), 404);
  } catch (e) {
    console.error(req.url, e);
    send(req, res, 500, Buffer.from('Server error'), 'text/plain', 'no-store');
  }
}).listen(PORT, () => { console.log('VoteDash Congress on', PORT, 'data', D.dataDir); if (process.env.LIVE !== '0') LV.start(); if (process.env.CONGRESS_HOME) { nightlyTimer(); firstStateBills(); } });

// nightly rebuild at 3:30 a.m. Eastern, in a child process; reload the data when it succeeds
let nightlyRunning = false, lastNightly = null;
function runNightly() {
  if (nightlyRunning) return; nightlyRunning = true;
  const { fork } = require('child_process');
  const child = fork(path.join(__dirname, '../tools/congress/nightly.js'), [], { env: { ...process.env, CONGRESS_HOME: process.env.CONGRESS_HOME }, execArgv: ['--max-old-space-size=900'] });
  child.on('exit', code => {
    nightlyRunning = false; lastNightly = new Date().toISOString();
    if (code === 0) { try { D.reload(); STD.reload(); SE.load(); SPO.load(); SH.load(); LV.refresh(); console.log('nightly: reloaded data from', D.dataDir); } catch (e) { console.error('nightly reload failed', e); } }
    else console.error('nightly: failed with code', code);
  });
}
// The night counts as done once a run finishes today (ok or a clean failure: both write last-run.json). Starts are
// counted on the disk: a run cut off by a restart (the child dies with the server) is tried once more, any time from
// 3:30 a.m. Eastern to midnight, but a run that keeps taking the server down is not retried all day.
const runDayFile = () => path.join(process.env.CONGRESS_HOME, 'nightly-day.txt');
const NIGHTLY_TRIES = 2;
const etDate = d => new Date(new Date(d).toLocaleString('en-US', { timeZone: 'America/New_York' }));
function nightlyTimer() {
  setInterval(() => {
    if (nightlyRunning) return;
    const et = etDate(Date.now());
    const today = et.toDateString();
    if (et.getHours() * 60 + et.getMinutes() < 3 * 60 + 30) return;
    let last = null; try { last = JSON.parse(fs.readFileSync(path.join(process.env.CONGRESS_HOME, 'last-run.json'), 'utf8')); } catch {}
    if (last && last.finished && etDate(last.finished).toDateString() === today) return;
    let tries = 0; try { const [day, n] = fs.readFileSync(runDayFile(), 'utf8').trim().split('|'); if (day === today) tries = Number(n) || 1; } catch {}
    if (tries >= NIGHTLY_TRIES) return;
    try { fs.writeFileSync(runDayFile(), today + '|' + (tries + 1)); } catch (e) { console.error('nightly: cannot record the run day', e.message); return; }
    console.log('nightly: starting, try', tries + 1, 'of', NIGHTLY_TRIES);
    runNightly();
  }, 60e3).unref();
}
// state bills are built monthly by the nightly run; on a disk that has none yet, build them now in the background,
// then their database (state-bills.db), which is also built here when the files are newer than it
function firstStateBills() {
  const { fork } = require('child_process');
  const db = () => { if (nightlyRunning) return; const c = fork(path.join(__dirname, '../tools/state/sqlite.js'), ['bills', path.join(process.env.CONGRESS_HOME, 'state-bills'), '--if-stale'], { env: process.env, execArgv: ['--max-old-space-size=600'] }); c.on('exit', code => { billsReady = true; console.log('state bills database exit', code); }); c.on('error', e => { billsReady = true; console.error('state bills database', e.message); }); };
  // the files are there: make sure the database matches them before taking traffic
  if (fs.existsSync(path.join(process.env.CONGRESS_HOME, 'state-bills', 'index-2of2.json'))) { billsReady = false; db(); return; }
  const part = n => { if (nightlyRunning) return; const c = fork(path.join(__dirname, '../tools/state/bills.js'), ['--part=' + n + '/2'], { env: process.env, execArgv: ['--max-old-space-size=1000'] }); c.on('exit', code => { console.log('state bills part', n, 'exit', code); if (code === 0 && n === 1) part(2); if (code === 0 && n === 2) db(); }); };
  setTimeout(() => part(1), 60e3).unref();
}
// graceful shutdown: stop taking new traffic, finish what is in flight, then exit
process.on('SIGTERM', () => {
  if (draining) return; draining = true; console.log('SIGTERM: draining');
  setTimeout(() => server.close(() => process.exit(0)), 12000).unref();
  setTimeout(() => process.exit(0), 25000).unref();
});
