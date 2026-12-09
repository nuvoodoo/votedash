'use strict';
// A state's chamber names. No data is loaded here, so the build tools can use it too.
const LOWER = { CA: 'Assembly', NV: 'Assembly', NY: 'Assembly', WI: 'Assembly', NJ: 'General Assembly', MD: 'House of Delegates', VA: 'House of Delegates', WV: 'House of Delegates' };
function chamberName(st, role) {
  if (st === 'DC') return 'Council';
  if (role === 'legislature') return 'Legislature';
  return role === 'upper' ? 'Senate' : LOWER[st] || 'House of Representatives';
}
// search text: accents dropped, lower case, letters and digits only
const norm = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
module.exports = { chamberName, norm };
