'use strict';
// Downloads (and caches) the CFRS contributions and expenditures CSV exports, one per calendar year, so DE.js finds them
// cached. Run beside DE_prefetch.js; DE.js is the importer.
const D = require('./DE');
for (let y = D.FIRST_YEAR; y <= D.LAST_YEAR; y++) {
  console.log(y, 'contributions', D.contributions(y).length);
  console.log(y, 'expenditures', D.expenditures(y).length);
}
