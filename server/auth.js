// Login gate. Users come from AUTH_USERS ("user:salt:hash[:expires],..." with scrypt hashes, made by tools/auth-hash.js;
// expires is an epoch-millisecond time after which the account stops working, sessions included);
// sessions are HMAC-signed cookies keyed by AUTH_SECRET. Without both, nobody can sign in.
const crypto = require('crypto');

const COOKIE = 'vd_s';
const DAYS = 30;
const users = new Map((process.env.AUTH_USERS || '').split(',').map(s => s.trim().split(':')).filter(a => a.length === 3 || a.length === 4).map(([e, s, h, x]) => [e.toLowerCase(), { salt: s, hash: h, expires: x ? Number(x) : Infinity }]));
const active = u => u && Date.now() < u.expires;
const SECRET = process.env.AUTH_SECRET || '';

const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const eq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function sessionUser(req) {
  if (!SECRET) return null;
  const c = (req.headers.cookie || '').split(/;\s*/).find(x => x.startsWith(COOKIE + '='));
  if (!c) return null;
  const [body, sig] = c.slice(COOKIE.length + 1).split('.');
  if (!body || !sig || !eq(sig, sign(body))) return null;
  const [email, exp] = Buffer.from(body, 'base64url').toString().split('|');
  return active(users.get(email)) && Number(exp) > Date.now() ? email : null;
}

function check(email, password) {
  const u = users.get(String(email || '').trim().toLowerCase());
  if (!active(u) || !SECRET) { crypto.scryptSync(String(password || ''), 'x', 64); return false; }
  return eq(crypto.scryptSync(String(password || ''), Buffer.from(u.salt, 'hex'), 64).toString('hex'), u.hash);
}

const secure = req => (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
function cookieFor(req, email) {
  const body = Buffer.from(`${email}|${Date.now() + DAYS * 864e5}`).toString('base64url');
  return `${COOKIE}=${body}.${sign(body)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure(req)}`;
}
const clearCookie = req => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(req)}`;

// failed sign-ins per IP: 10 per 15 minutes
const fails = new Map();
const ipOf = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function limited(req) { const f = fails.get(ipOf(req)); return f && f.n >= 10 && Date.now() - f.t < 15 * 60e3; }
function failed(req) { const ip = ipOf(req), f = fails.get(ip); fails.set(ip, f && Date.now() - f.t < 15 * 60e3 ? { n: f.n + 1, t: f.t } : { n: 1, t: Date.now() }); }

const safeNext = n => (typeof n === 'string' && /^\/(?!\/)/.test(n) && !n.startsWith('/login')) ? n : '/';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function page(next, error) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · VoteDash</title><meta name="robots" content="noindex"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,600&family=Public+Sans:wght@400;600&display=swap">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F3F4F1;color:#17232C;font:16px/1.5 'Public Sans',system-ui,sans-serif;padding:24px}
form{width:100%;max-width:380px;background:#fff;border:1px solid #d9dcd5;border-radius:6px;padding:32px}
h1{font:600 34px/1.1 Newsreader,Georgia,serif;margin:0 0 24px}
label{display:block;font-weight:600;font-size:14px;margin:0 0 6px}
input{width:100%;font:inherit;padding:10px 12px;border:1px solid #b9beb4;border-radius:4px;margin:0 0 18px;background:#fff;color:inherit}
input:focus{outline:2px solid #1D6A4E;outline-offset:1px;border-color:#1D6A4E}
button{width:100%;font:600 16px 'Public Sans',sans-serif;padding:12px;border:0;border-radius:4px;background:#1D6A4E;color:#fff;cursor:pointer}
button:hover{background:#17573f}.err{color:#BF3A30;font-size:14px;margin:0 0 16px}
</style></head><body>
<form method="post" action="/login"><h1>VoteDash</h1>${error ? `<p class="err">${esc(error)}</p>` : ''}
<input type="hidden" name="next" value="${esc(next)}">
<label for="e">Email or username</label><input id="e" name="email" type="text" autocapitalize="none" spellcheck="false" autocomplete="username" required autofocus>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button></form></body></html>`;
}

const noStore = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };

// Returns true when it answered the request (sign-in page, sign-in, sign-out, or a redirect to sign in).
function gate(req, res, url, p) {
  if (p === '/login' && req.method === 'POST') {
    let data = '';
    req.on('data', d => { data += d; if (data.length > 4096) req.destroy(); });
    req.on('end', () => {
      const f = new URLSearchParams(data), next = safeNext(f.get('next'));
      if (limited(req)) { res.writeHead(429, noStore); return res.end(page(next, 'Too many attempts. Try again in 15 minutes.')); }
      const email = String(f.get('email') || '').trim().toLowerCase();
      if (!check(email, f.get('password'))) { failed(req); res.writeHead(401, noStore); return res.end(page(next, 'Email, username or password is incorrect.')); }
      fails.delete(ipOf(req));
      res.writeHead(303, { Location: next, 'Set-Cookie': cookieFor(req, email), 'Cache-Control': 'no-store' }); res.end();
    });
    return true;
  }
  if (p === '/login') { if (sessionUser(req)) { res.writeHead(302, { Location: safeNext(url.searchParams.get('next')) }); return res.end(), true; } res.writeHead(200, noStore); res.end(req.method === 'HEAD' ? undefined : page(safeNext(url.searchParams.get('next')))); return true; }
  if (p === '/logout') { res.writeHead(303, { Location: '/login', 'Set-Cookie': clearCookie(req), 'Cache-Control': 'no-store' }); res.end(); return true; }
  if (p === '/favicon.svg' || sessionUser(req)) return false;
  if (p.startsWith('/api/')) { res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end('{"error":"sign in required"}'); return true; }
  res.writeHead(302, { Location: '/login' + (p === '/' && !url.search ? '' : '?next=' + encodeURIComponent(p + url.search)), 'Cache-Control': 'no-store' }); res.end();
  return true;
}

module.exports = { gate };
