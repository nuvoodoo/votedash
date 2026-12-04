'use strict';
// West Virginia: Secretary of State results on Clarity ENR (linked from the SoS "Historical Election Results" page).
// detail.xml lists, per contest, each choice's statewide/district totalVotes and its votes by county. Contests are built by
// summing the county rows; every candidate's sum is checked against the totalVotes the same file states for that candidate
// (and against each VoteType subtotal).
// 2016 is only in the legacy ASP.NET results application (form postback), and 2026 is not yet published: both left out.
const { get, text, unzip, num, builder, write } = require('../lib');
const ST = 'WV';
const b = builder(ST), checks = [], sources = {};
const EX = { 2018: '92360/225254', 2020: '106210/272340', 2022: '115844/316316', 2024: '122766/356048' };
const EXEC = /^(GOVERNOR|SECRETARY OF STATE|AUDITOR|TREASURER|COMMISSIONER OF AGRICULTURE|ATTORNEY GENERAL)$/;
const attr = (s, k) => { const m = s.match(new RegExp('\\b' + k + '="([^"]*)"')); return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'") : null; };

for (const [y, id] of Object.entries(EX)) {
  const url = `https://results.enr.clarityelections.com/WV/${id}/reports/detailxml.zip`;
  const src = { url, label: `West Virginia Secretary of State, ${y} General Election results (Clarity ENR detail XML)` };
  sources[y] = [{ label: src.label, url }];
  const [f] = unzip(get(ST, url, `${y}_detailxml.zip`), `${y}_detailxml`).filter(p => /detail\.xml$/i.test(p));
  const x = text(f);
  for (const cm of x.matchAll(/<Contest\b([^>]*)>([\s\S]*?)<\/Contest>/g)) {
    const name = attr(cm[1], 'text').trim(), mag = +attr(cm[1], 'voteFor');
    let o, office, d = null, sp = false;
    let m = name.match(/^(STATE SENATOR|HOUSE OF DELEGATES)(\s*-\s*UNEXPIRED TERM)?,\s*(\d+)(st|nd|rd|th)\s+(Senatorial\s+)?District$/i);
    if (m) { o = /SENATOR/i.test(m[1]) ? 'u' : 'l'; office = m[1].toUpperCase(); d = m[3]; sp = !!m[2]; }
    else if (EXEC.test(name)) { o = 'x'; office = name; }
    else if (/STATE SENATOR|HOUSE OF DELEGATES/i.test(name)) throw new Error(`${y} unparsed legislative contest ${name}`);
    else continue;
    for (const ch of cm[2].matchAll(/<Choice\b([^>]*)>([\s\S]*?)<\/Choice>/g)) {
      const cand = attr(ch[1], 'text').trim(), party = attr(ch[1], 'party') || '', stated = num(attr(ch[1], 'totalVotes'));
      const wi = /write[- ]?in/i.test(cand);
      let sum = 0;
      for (const vt of ch[2].matchAll(/<VoteType\b([^>]*)>([\s\S]*?)<\/VoteType>/g)) {
        let vsum = 0;
        for (const c of vt[2].matchAll(/<County\b([^>]*)\/>/g)) {
          const v = num(attr(c[1], 'votes'));
          b.add({ y: +y, o, office, d, sp, mag, name: cand, party, votes: v, writein: wi, src });
          vsum += v;
        }
        checks.push({ what: `${y} ${office}${d ? ' ' + d : ''} ${cand} [${attr(vt[1], 'name')}]`, ours: vsum, official: num(attr(vt[1], 'votes')) });
        sum += vsum;
      }
      checks.push({ what: `${y} ${office}${d ? ' ' + d : ''} ${cand} total`, ours: sum, official: stated });
    }
  }
}

write(ST, { authority: 'West Virginia Secretary of State, Elections Division', sources, contests: b.contests(), checks });
