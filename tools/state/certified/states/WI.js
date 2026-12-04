'use strict';
// Wisconsin: Wisconsin Elections Commission "Ward by Ward Report" workbooks (WEC Canvass Reporting System), the certified
// canvass of each November general election. Each sheet: "WEC Canvass Reporting System", "Ward by Ward Report", the
// election as named ("2024 General Election"), then contest blocks: title row, a header row ("Total Votes Cast", party
// per column), a candidate-name row, ward-group rows, "County Totals:" rows and a closing "Office Totals:" row.
// The workbooks were collected in a browser (elections.wi.gov is bot-walled) into RAW/WI/. Every contest in them ships:
// state legislature, statewide executive (Governor and Lt. Governor from the joint-ticket column, which prints both names
// over one vote count), federal (President, U.S. Senator, Representative in Congress) and county District Attorney.
// Checks, per contest: each candidate column summed over the ward rows = that column's "Office Totals:" figure, and the
// summed candidate + write-in/scattering votes = the "Office Totals:" Total Votes Cast.
// sp: the 2024 "REPRESENTATIVE IN CONGRESS DISTRICT 8: Term ending Jan. 3, 2025" contest is printed as a term ending
// before the regular term (the regular contest is printed "(Term Jan. 3, 2025 - Jan. 3, 2027)").
const { local, xlsx, num, builder, write } = require('../lib');
const st = 'WI';

const FILES = {
  2016: [
    ['vd_WI_2016_ward_state_senate.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report-State%2520Senate.xlsx', 'State Senator'],
    ['vd_WI_2016_ward_assembly.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report-Assembly.xlsx', 'Representative to the Assembly'],
  ],
  2018: [
    ['vd_WI_2018_ward_statewide_constitutional.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report-Gen%2520Election-Statewide%2520Constitution%2520Offices.xlsx', 'Statewide Constitutional Offices'],
    ['vd_WI_2018_ward_state_senate.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report-Gen%2520Election-State%2520Senator_0.xlsx', 'State Senator'],
    ['vd_WI_2018_ward_assembly.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report-Gen%2520Election-Assembly_0.xlsx', 'Representative to the Assembly'],
  ],
  2020: [
    ['vd_WI_2020_ward_state_senate.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report%2520-%2520State%2520Senate.xlsx', 'State Senator'],
    ['vd_WI_2020_ward_assembly.xlsx', 'https://elections.wi.gov/sites/default/files/legacy/Ward%2520by%2520Ward%2520Report%2520-%2520Representative%2520to%2520the%2520Assembly.xlsx', 'Representative to the Assembly'],
  ],
  2022: [
    ['vd_WI_2022_ward_governor.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_Governor_0.xlsx', 'Governor'],
    ['vd_WI_2022_ward_attorney_general.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_Attorney%20General_0.xlsx', 'Attorney General'],
    ['vd_WI_2022_ward_secretary_of_state.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_Secretary%20of%20State_0.xlsx', 'Secretary of State'],
    ['vd_WI_2022_ward_state_treasurer.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_State%20Treasurer_0.xlsx', 'State Treasurer'],
    ['vd_WI_2022_ward_state_senate.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_State%20Senator_0.xlsx', 'State Senator'],
    ['vd_WI_2022_ward_assembly.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_Representative%20to%20the%20Assembly_0.xlsx', 'Representative to the Assembly'],
  ],
  2024: [
    ['vd_WI_2024_ward_federal_state.xlsx', 'https://elections.wi.gov/sites/default/files/documents/Ward%20by%20Ward%20Report_November%205%202024%20General%20Election_Federal%20and%20State%20Contests.xlsx', 'Federal and State Contests'],
  ],
  2026: [
    ['vd_WI_2026_ward.xlsx', 'https://elections.wi.gov/sites/default/files/documents/November%203%202026%20General%20Election%20Ward%20by%20Ward%20Report.xlsx', 'all contests'],
  ],
};

// contest title as printed -> { o, office, d, jur, sp, ticket }
function contestOf(t) {
  t = t.replace(/\s+/g, ' ').trim().toUpperCase();
  let m;
  if ((m = /^STATE SENATOR DISTRICT (\d+)$/.exec(t))) return { o: 'u', office: 'STATE SENATOR', d: m[1] };
  if ((m = /^REPRESENTATIVE TO THE ASSEMBLY DISTRICT (\d+)$/.exec(t))) return { o: 'l', office: 'REPRESENTATIVE TO THE ASSEMBLY', d: m[1] };
  if (/^GOVERNOR ?\/ ?LIEUTENANT GOVERNOR$/.test(t)) return { o: 'x', office: 'GOVERNOR', d: null, ticket: 'LIEUTENANT GOVERNOR' };
  if (/^(ATTORNEY GENERAL|SECRETARY OF STATE|STATE TREASURER)$/.test(t)) return { o: 'x', office: t, d: null };
  if (/^PRESIDENT OF THE UNITED STATES$/.test(t)) return { o: 'f', office: t, d: null, ticket: 'VICE PRESIDENT OF THE UNITED STATES', noSecond: true };
  if (/^UNITED STATES SENATOR$/.test(t)) return { o: 'f', office: t, d: null };
  if ((m = /^REPRESENTATIVE IN CONGRESS DISTRICT (\d+)\b(.*)$/.exec(t))) return { o: 'f', office: 'REPRESENTATIVE IN CONGRESS', d: m[1], sp: /TERM ENDING/.test(m[2]) };
  if ((m = /^(.+? (?:COUNTY|COUNTIES)) DISTRICT ATTORNEY$/.exec(t))) return { o: 'k', office: 'DISTRICT ATTORNEY', d: null, jur: m[1] };
  throw new Error('unrecognised contest title: ' + t);
}
const cellText = c => String(c == null ? '' : c).trim();
const isEmpty = r => !r.some(c => cellText(c));
const NOCAND = /^No Candidate$/i;

const b = builder(st), checks = [], sources = {};
for (const [y, files] of Object.entries(FILES)) {
  const Y = +y; sources[y] = [];
  for (const [name, url, lbl] of files) {
    const src = { url, label: `Wisconsin Elections Commission, ${y} General Election Ward by Ward Report (${lbl})` };
    const wb = xlsx(local(st, name));
    const seen = new Map();
    let used = false;
    for (const [sheet, rows] of Object.entries(wb)) {
      if (sheet === 'Document map') continue;
      let cur = null, el = null;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (/^\d{4} .*Election$/.test(cellText(r[0])) && isEmpty(r.slice(1))) el = cellText(r[0]);
        const tc = r.findIndex(c => cellText(c) === 'Total Votes Cast');
        if (tc >= 0) {
          let j = i - 1; while (j >= 0 && isEmpty(rows[j])) j--;
          const title = rows[j].map(cellText).filter(Boolean).join(' ');
          const c = contestOf(title);
          if (!el) throw new Error(`${name} ${sheet}: no election name row`);
          const names = rows[i + 1], cols = [];
          for (let k = tc + 1; k < Math.max(r.length, names.length); k++) {
            const raw = String(names[k] == null ? '' : names[k]);
            if (!raw.trim()) continue;
            const wi = /\(write-in\)/i.test(raw) || /^SCATTERING$/i.test(raw.trim());
            const lines = raw.split(/\r?\n/).map(s => s.replace(/\(write-in\)/i, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
            // joint ticket column: line 1 = top of the ticket, line 2 = running mate ("No Candidate" where none)
            let main, second = null;
            if (c.ticket && lines.length >= 2) { main = lines[0]; second = lines[1]; }
            else main = lines.join(' ');
            cols.push({ i: k, name: NOCAND.test(main) ? null : main, second: second && !NOCAND.test(second) ? second : null, party: cellText(r[k]), wi });
          }
          const key = c.office + '|' + c.d + '|' + c.jur + '|' + !!c.sp;
          if (!seen.has(key)) seen.set(key, { c, el, title, sum: new Map(), office: null });
          cur = { ref: seen.get(key), tc, cols };
          i++; continue;
        }
        if (!cur) continue;
        const first = cellText(r[0]), second = cellText(r[1]);
        if (first === 'Office Totals:') {
          cur.ref.office = { tvc: num(r[cur.tc]), cols: cur.cols.map(col => [col, num(r[col.i])]) };
          cur = null; continue;
        }
        if (second === 'County Totals:' || !second) continue;
        if (cellText(r[cur.tc]) === '' || !Number.isFinite(num(r[cur.tc]))) continue;
        const { c, el: e } = cur.ref;
        for (const col of cur.cols) {
          const v = num(r[col.i]); if (!Number.isFinite(v)) throw new Error(`bad cell ${sheet} row ${i} col ${col.i}`);
          const base = { y: Y, el: e, o: c.o, d: c.d, jur: c.jur, sp: c.sp, party: col.party, votes: v, writein: col.wi, src };
          if (col.name) b.add({ ...base, office: c.office, name: col.name });
          // the running mate's contest carries the ticket's votes (Lt. Governor only; no separate Vice President contest)
          if (c.ticket && !c.noSecond && col.second) b.add({ ...base, office: c.ticket, name: col.second });
          const k = col.i; cur.ref.sum.set(k, (cur.ref.sum.get(k) || 0) + v);
        }
        used = true;
      }
    }
    for (const s of seen.values()) {
      const lab = `${y} ${s.title}`;
      if (!s.office) throw new Error('no Office Totals row for ' + lab);
      let all = 0;
      for (const [col, v] of s.office.cols) { const o = s.sum.get(col.i) || 0; checks.push({ what: `${lab}: ${col.name || col.second} ward rows vs Office Totals`, ours: o, official: v }); all += o; }
      checks.push({ what: `${lab}: candidate + scattering votes vs Office Totals Total Votes Cast`, ours: all, official: s.office.tvc });
    }
    if (used) sources[y].push({ label: src.label, url });
  }
}

write(st, { authority: 'Wisconsin Elections Commission', sources, contests: b.contests(), checks });
