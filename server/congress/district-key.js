'use strict';
// Census and Open States spell state legislative districts differently: "State House District Belknap 01" is
// "Belknap 1", "Addison Senatorial District" is "Addison". Both sides reduce to the same key.
module.exports = t => String(t).toLowerCase()
  .replace(/\b(state (house|senate|legislative)|assembly|house|senate|legislative|delegate|representative|senatorial|sub)?\s*district\b/g, ' ')
  .replace(/\bsubdistrict\b/g, ' ').replace(/\bsouth east\b/g, 'southeast').replace(/\band\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/\b0+(\d)/g, '$1').replace(/\s+/g, ' ').trim();
