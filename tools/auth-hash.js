// Prints one AUTH_USERS entry: node tools/auth-hash.js user password [expires, e.g. 2026-12-04T23:59:59-08:00]
const crypto = require('crypto');
const [email, pw, until] = process.argv.slice(2);
if (!email || !pw) { console.error('usage: node tools/auth-hash.js user password [expires]'); process.exit(1); }
const exp = until ? Date.parse(until) : null;
if (until && !Number.isFinite(exp)) { console.error('expires is not a date:', until); process.exit(1); }
const salt = crypto.randomBytes(16);
console.log(`${email.toLowerCase()}:${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 64).toString('hex')}${exp ? ':' + exp : ''}`);
