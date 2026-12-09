'use strict';
// What the host's logs would say, kept where /api/data-status can show it: which code is running, the container's
// memory limit, memory and event-loop delay every 30 s, and how the previous process ended. The samples are written to
// the data disk, so after a restart the last ones of the process that died are still there to read.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { monitorEventLoopDelay } = require('perf_hooks');

// sha1 of the server's own .js files, so a deploy can be told from a restart
function codeHash() {
  const h = crypto.createHash('sha1');
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const f = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'data') walk(f); } else if (e.name.endsWith('.js')) h.update(e.name).update(fs.readFileSync(f)); } };
  try { walk(__dirname); return h.digest('hex').slice(0, 12); } catch { return null; }
}
function memLimit() {
  for (const f of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) { try { const v = fs.readFileSync(f, 'utf8').trim(); return v === 'max' ? null : Math.round(Number(v) / 1e6); } catch {} }
  return null;
}

const FILE = process.env.CONGRESS_HOME ? path.join(process.env.CONGRESS_HOME, 'health.json') : null;
const H = { code: codeHash(), limitMB: memLimit(), started: new Date().toISOString(), samples: [], end: null, prev: null };
try { H.prev = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const lag = monitorEventLoopDelay({ resolution: 20 }); lag.enable();
const MB = n => Math.round(n / 1e6);
function write() { if (FILE) try { fs.writeFileSync(FILE, JSON.stringify({ code: H.code, started: H.started, samples: H.samples, end: H.end })); } catch {} }
function sample() {
  const m = process.memoryUsage();
  H.samples.push({ at: new Date().toISOString(), rss: MB(m.rss), heap: MB(m.heapUsed), ext: MB(m.external), lagMax: Math.round(lag.max / 1e6) });
  if (H.samples.length > 20) H.samples.shift();
  lag.reset(); write();
}
function start() {
  setInterval(sample, 30e3).unref();
  // an orderly stop (the host's SIGTERM) or an exit leaves its reason; a kill for memory leaves none
  process.on('SIGTERM', () => { H.end = { at: new Date().toISOString(), how: 'SIGTERM' }; write(); });
  process.on('exit', code => { if (!H.end || H.end.how !== 'SIGTERM') { H.end = { at: new Date().toISOString(), how: 'exit ' + code }; write(); } });
}
function status() {
  const m = process.memoryUsage();
  const p = H.prev;
  return { code: H.code, limitMB: H.limitMB, now: { rss: MB(m.rss), heap: MB(m.heapUsed) }, samples: H.samples.slice(-6),
    previous: p && { code: p.code, started: p.started, end: p.end || 'none recorded (killed, e.g. out of memory)', last: (p.samples || []).slice(-6) } };
}
module.exports = { start, status };
