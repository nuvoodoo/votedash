'use strict';
// Read-only SQLite files built by tools/state/sqlite.js. Pages query the rows they show; nothing is held in memory
// beyond SQLite's small page cache. A file replaced on disk (a new build renamed into place) is reopened.
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const open = new Map();
function db(file) {
  let mtime; try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const o = open.get(file);
  if (o && o.mtime === mtime) return o;
  if (o) try { o.db.close(); } catch {}
  const d = new DatabaseSync(file, { readOnly: true });
  d.exec('PRAGMA cache_size=-8000');
  const stmts = new Map();
  const v = { mtime, db: d, q: sql => stmts.get(sql) || stmts.set(sql, d.prepare(sql)).get(sql) };
  open.set(file, v);
  return v;
}
// all rows / one row of a query on file, or [] / undefined when the file is missing
const all = (file, sql, ...a) => { const d = db(file); return d ? d.q(sql).all(...a) : []; };
const get = (file, sql, ...a) => { const d = db(file); return d ? d.q(sql).get(...a) : undefined; };
// SQL for "every search term is in the text"; the terms are bound as parameters
const terms = (col, ts) => ts.map(() => `instr(${col}, ?) > 0`).join(' AND ');
module.exports = { db, all, get, terms };
