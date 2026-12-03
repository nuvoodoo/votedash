// Prints one AUTH_USERS entry: node tools/auth-hash.js email password
const crypto = require('crypto');
const [email, pw] = process.argv.slice(2);
if (!email || !pw) { console.error('usage: node tools/auth-hash.js email password'); process.exit(1); }
const salt = crypto.randomBytes(16);
console.log(`${email.toLowerCase()}:${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`);
