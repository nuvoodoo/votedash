'use strict';
// Merge every per-state file in ./data (written by ./states/{XX}.js from the state's own campaign finance disclosures)
// into server/congress/data/state-finance/{XX}.json (every filer, every cycle, every contributor) and
// state-finance.json (per state: agency, sources, notes; per officeholder: which filer records are theirs).
// Every filer ships; a check whose figures differ is shown on that filer as a discrepancy in the agency's own figures.
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'data');
const OUTDIR = process.env.CONGRESS_OUT || path.join(__dirname, '../../../server/congress/data');
const STATE_JSON = [process.env.CONGRESS_OUT, path.join(__dirname, '../../../server/congress/data')].filter(Boolean).map(d => path.join(d, 'state.json')).find(f => fs.existsSync(f));
const STATE = JSON.parse(fs.readFileSync(STATE_JSON, 'utf8'));
const ids = new Set(STATE.people.map(p => p.id));
const DIR = path.join(OUTDIR, 'state-finance');
fs.mkdirSync(DIR, { recursive: true });

// write beside, then swap in; Windows refuses the swap while another process has the file open, so write in place then
function put(f, data) { fs.writeFileSync(f + '.part', data); try { fs.renameSync(f + '.part', f); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EBUSY') throw e; fs.writeFileSync(f, data); fs.rmSync(f + '.part', { force: true }); } }
// ---- officeholder link guard --------------------------------------------------------------------------------------
// Each importer sets x.id from a filer's name; some are another person. One central check: the link is dropped (the
// record still ships) when the filer's name or committee shows someone else. A wrong match is far worse than a missing one.
const NICKS = ('william bill billy will willie willy liam|robert bob bobby rob robbie bert|richard dick rick ricky rich richie|james jim jimmy jamie jay|john johnny jack jon jonathan jonny|michael mike mikey mick mickey|' +
  'joseph joe joey jose pepe|thomas tom tommy|charles charlie chuck chas|edward ed eddie eddy ted teddy ned edwin edgar edmund eduardo|theodore ted teddy theo|daniel dan danny|david dave davey|donald don donnie donny|ronald ron ronnie|' +
  'kenneth ken kenny|lawrence larry laurence lars|gerald gerry jerry|jerome jerry jerrold jeremiah jeremy|stephen steve steven stevie|anthony tony|andrew andy drew|matthew matt|nicholas nick nickolas nicolas|patrick pat paddy|' +
  'patricia pat patty patti tricia trish patrice|elizabeth liz lizzie beth betsy betty eliza libby lisa|margaret maggie meg peggy marge margie marj greta|katherine kathryn catherine kathy cathy kate katie kay kit kat|deborah debra deb debbie debby|' +
  'susan sue susie suzanne suzie|barbara barb barbie|jennifer jenny jen jenniffer|rebecca becky becca|christine christina christy chris tina chrissy kris|christopher chris topher kris|samuel samantha sam sammy|alexander alexandra alex al sandy xander|' +
  'albert al alberto|alan al allan allen|alfred al fred freddie alfredo|frederick fred freddie freddy rick|francis frank frankie fran|frances fran franny francie|benjamin ben benny benji|gregory greg gregg|jeffrey jeff geoffrey geoff|' +
  'timothy tim timmy|raymond ray|douglas doug|philip phil phillip|peter pete|leonard len lenny leo|walter walt wally|harold hal harry|henry hank harry|eugene gene|vincent vince vinny vin|victoria vicki vicky tori|virginia ginny ginger|' +
  'dorothy dot dottie|cynthia cindy|sandra sandy|pamela pam|nancy nan|judith judy|joan joanne joanie|mary marie maria molly polly|stephanie steph|melissa missy mel lissa|michelle shelly shelley michele|kimberly kim|valerie val|' +
  'joshua josh|zachary zach zack|jacob jake|nathaniel nathan nate nat|abraham abe|herbert herb|clifford cliff|bradley brad|randall randy randolph|russell russ rusty|stanley stan|mitchell mitch|maxwell max|louis lou louie luis|' +
  'manuel manny manolo|francisco frank paco pancho cisco|guadalupe lupe|jesus chuy jesse|ignacio nacho|enrique henry quique|guillermo memo william|rodney rod|roderick rod|leslie les|lester les|clarence clay|franklin frank|' +
  'isabel isabella izzy bella|amanda mandy|angela angie|teresa theresa terry terri tess tessa thresa|terrence terence terry|gabriel gabe gabriela gaby|reginald reggie reg|sylvester sly|cornelius neil|cecil cece|ernest ernie|' +
  'arthur art artie|augustus gus augustine|calvin cal|dwayne duane wayne|elijah eli|emanuel emmanuel manny|jacqueline jackie|josephine jo josie|kathleen kathy kate katie|lucille lucy lucia|madeline maddie maddy|natalie nat|olivia liv|' +
  'penelope penny|priscilla cilla|roberta bobbie|shirley shirl|veronica ronnie roni|yvonne von|carolyn carol caroline carrie|harriet hattie|eleanor ellie nora|ellen ellie|helen nell|ann anne anna annie nan|jessica jess jessie|' +
  'bernard bernie|clifton cliff|delores dee dolores lola|sara sarah sally sadie|micheal michael mike|mark marc marcus|brian bryan|eric erik|dennis denny|al alaa|jo johanna|adam adan|jeanne jean jeannie gina|regina gina|luann lou|lewis lew|norman norm|sidney sid|theodora teddi').split('|').map(g => g.split(' '));
const NICK = new Map(); NICKS.forEach((g, i) => g.forEach(n => (NICK.get(n) || NICK.set(n, new Set()).get(n)).add(i)));
const words = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'md', 'phd', 'esq', 'dds', 'cpa', 'rn']);
// words around a surname that are never a person's given name
const STOP = new Set(('for of to the and a an friends friend elect election re reelect committee committe comm cmte cte vote voters citizens campaign fund team people neighbors supporters support candidate account inc llc pac org political ' +
  'senate senator sen house assembly assemblyman assemblywoman state representative rep delegate del governor gov lt lieutenant attorney general ag treasurer comptroller auditor secretary judge justice mayor council councilman councilwoman sheriff clerk recorder supervisor commissioner ' +
  'district dist ward county city town dr mr mrs ms miss hon honorable the doctor pastor rev coach nurse captain capt col sgt professor prof madam chief our new better all we im with on in at by from vs is it be your my us ' +
  'ny nj nc sc sd nd wv va md de dc il in ia ks ky la me ma mi mn ms mo mt ne nv nh nm oh ok or pa ri tn tx ut vt wa wi wy al ak az ar ca co ct fl ga hi id ' +
  'van de la el st von del mc comite amigos pro para por el los las del candidatura principal fcpa active closed filer id special primary runoff county school board trustee county chairman president vice party democrats republican republicans democrat ' +
  'lets go team keep kids first forward together now yes no good great strong voice future progress leadership hd sd ld cd sth sts').split(' '));
const year = v => +(/(19|20)\d\d/.exec(String(v || ''))?.[0] || 0);
const chamber = s => /senat|upper|\bsts\b/i.test(s) ? 'upper' : /house|assembl|represent|delegate|lower|\bsth\b/i.test(s) ? 'lower' : null;
const distKey = d => words(d).map(w => w.replace(/^0+(?=\d)/, '').replace(/^(\d+)(st|nd|rd|th)$/, '$1')).filter(w => !/^(district|dist|legislative|house|senate|state|seat|of|the|no|hd|sd|ld|and)$/.test(w)).join(' ');
// a person called "J.D." or "JB" also files as "James D." or "JB"
const initialsName = f => f.length > 1 && f.every(w => w.length === 1) ? f.join('') : f.length === 1 && f[0].length === 2 && !/[aeiouy]/.test(f[0]) ? f[0] : null;
const PEOPLE = new Map();
for (const p of STATE.people) {
  const last = words(p.last).filter(w => !SUFFIX.has(w));
  const all = [...words(p.first), ...words(p.name)].filter(w => !SUFFIX.has(w) && !last.includes(w));
  PEOPLE.set(p.id, { p, last, given: [...new Set(all.filter(w => w.length > 1))], abbr: initialsName(words(p.first)) });
}
const sameGiven = (a, b) => a === b || (a.length > 2 && b.length > 2 && (a.startsWith(b) || b.startsWith(a))) || [...(NICK.get(a) || [])].some(i => NICK.get(b)?.has(i));
// nicknames that say nothing about the legal name ("Bubba" files as Ray, "Trey" as Arthur)
const BYNAME = new Set(['bubba', 'chip', 'skip', 'buddy', 'butch', 'trey', 'tripp', 'bud', 'sonny', 'junior', 'bo', 'mano', 'doc']);
// "Corby" is Corbett
const stem = (g, w) => g.length > 3 && g.endsWith('y') && w.startsWith(g.slice(0, -1));
const fits = (who, w) => who.given.some(g => sameGiven(g, w) || stem(g, w)) || w === who.abbr;
// a filer name or committee as words, with "," kept, and the codes agencies append removed
const tokens = s => String(s || '').replace(/\([^()]*\d[^()]*(\([^()]*\))?[^()]*\)/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').match(/[a-z0-9]+|,/g) || [];
const isCommittee = t => t.some(w => /^(for|friends|committee|committe|comm|cmte|cte|elect|reelect|citizens|campaign|vote|team|people|neighbors|fund|comite|amigos|account|pac|4)$/.test(w) || /^(19|20)\d\d$/.test(w));
// what one string says about whose it is: does it carry the surname, the person's given name, or someone else's
function read(who, str, dict) {
  const t = tokens(str), out = { surname: false, mine: false, other: [] };
  const sur = new Set(who.last); if (who.last.length > 1) sur.add(who.last.join(''));
  const at = t.map((w, i) => sur.has(w) || (w + (t[i + 1] || '') === who.last.join('')) ? i : -1).filter(i => i >= 0);
  out.surname = at.length > 0;
  out.mine = t.some((w, i) => w.length > 1 ? !sur.has(w) && (!STOP.has(w) || who.given.includes(w)) && fits(who, w) : !!who.abbr && t.slice(i, i + who.abbr.length).join('') === who.abbr);
  if (!at.length || out.mine) return out;
  const com = isCommittee(t);
  const nameWord = w => w && w.length > 1 && !STOP.has(w) && !SUFFIX.has(w) && !sur.has(w) && /^[a-z]+$/.test(w);
  const given = w => nameWord(w) && (!com || dict.has(w) || NICK.has(w));
  // "Friends of Mariama James", "Elect Ta-Tanisha James": what follows those words is a name, listed or not
  const named = j => given(t[j]) || (nameWord(t[j]) && (t[j - 1] === 'elect' || t[j - 1] === 'judge' || (t[j - 1] === 'of' && t[j - 2] === 'friends') || (j === 1 && nameWord(t[0]) && t[t.indexOf(t[j], j) + 2] === 'for')));
  // the person goes by a middle name, filed as "Cherry R." (Renee), "John B." (Brian), or "James D." (J.D.)
  const middle = (j, i) => { const m = t.slice(j + 1, i).filter(w => w.length === 1); return m.length > 0 && (who.abbr ? who.abbr === t[j][0] + m.join('') : m.includes(who.given[0]?.[0])); };
  for (const i of at) {
    const comma = t[i + 1] === ',' ? i + 1 : SUFFIX.has(t[i + 1]) && t[i + 2] === ',' ? i + 2 : -1;
    if (comma >= 0) { // "Last, First Middle"
      let j = comma + 1; while (t[j] && (SUFFIX.has(t[j]) || t[j] === ',')) j++;
      if (given(t[j])) { if (middle(j, t[j + 2] && t[j + 2] !== ',' && t[j + 2].length === 1 ? j + 3 : j + 2)) out.mine = true; else out.other.push(t[j]); continue; }
    }
    let j = i - 1; while (j >= 0 && (t[j].length === 1 && t[j] !== ',' || SUFFIX.has(t[j]) || sur.has(t[j]))) j--;
    if (named(j)) { if (middle(j, i)) out.mine = true; else out.other.push(t[j]); continue; }
    // the surname used as someone's first name: "Friends of James Powers", "James C. Cosgrove"
    if (who.last.length === 1 && dict.has(t[i]) && (j < 0 || STOP.has(t[j]))) {
      let k = i + 1; while (t[k] && t[k].length === 1 && t[k] !== ',') k++;
      if (nameWord(t[k]) && !/^(19|20)/.test(t[k]) && !['york', 'jersey', 'hampshire', 'mexico', 'carolina', 'dakota', 'virginia', 'island'].includes(t[k])) out.other.push(t[i]);
    }
  }
  return out;
}
const familyKey = x => tokens(x.committee || x.name).filter(w => !/^(19|20)\d\d$/.test(w) && !/^(re|reelect|elect|the|to|committee|friends|of|for|inc|,)$/.test(w)).join(' ');
// returns the records' indexes whose link is wrong
function wrongLinks(st, filers) {
  const local = STATE.people.filter(p => p.state === st).map(p => PEOPLE.get(p.id));
  const dict = new Set(local.flatMap(w => w.given));
  for (const p of STATE.people) for (const w of words(p.first)) if (w.length > 2) dict.add(w);
  for (const x of filers) { const t = tokens(x.name); if (t.length >= 2 && !isCommittee(t)) { const c = t.indexOf(','); const w = c >= 0 ? t[c + 1] : t[0]; if (w && w.length > 2 && !STOP.has(w) && /^[a-z]+$/.test(w)) dict.add(w); } }
  const verdict = filers.map(x => {
    const who = x.id && PEOPLE.get(x.id); if (!who) return null;
    const r = [read(who, x.name, dict), x.committee ? read(who, x.committee, dict) : { surname: false, mine: false, other: [] }];
    return { who, mine: r.some(a => a.mine), surname: r.some(a => a.surname), other: r.flatMap(a => a.other) };
  });
  // the same surname with that other given name, as far back as the state's records go
  const earliest = (who, g) => Math.min(9999, ...filers.filter(x => { const t = words(x.name + ' ' + (x.committee || '')); return t.includes(g) && who.last.every(l => t.includes(l)); }).map(x => year(x.cycle || x.to) || 9999));
  const seen = new Map();
  // the very same committee also files under the person's own name. Or, for someone with no filing under their own name
  // at all, a committee titled for no one else that took their money: "Tyson for NC House", filed as John Tyson, is
  // funded by Steve Tyson. (A relative's committee they gave to does not count, as they file under their own name too.)
  const named = new Set(verdict.filter(v => v?.mine).map(v => v.who));
  const paidBy = (x, v) => !named.has(v.who) && !read(v.who, x.committee, dict).other.length && [...(x.contributors || []), ...(x.top || [])].some(c => { const w = words(c[0]); return v.who.last.every(l => w.includes(l)) && w.some(g => v.who.given.includes(g)); });
  const own = new Set(filers.filter((x, i) => x.committee && verdict[i] && (verdict[i].mine || (verdict[i].other.length && paidBy(x, verdict[i])))).map(x => x.id + '|' + x.committee));
  const holdsSeat = (x, v) => {
    const { who } = v, p = who.p, d = distKey(x.district), y = year(x.cycle || x.to), first = year(p.firstStart || p.start);
    const words_ = new Set(words(x.name + ' ' + (x.committee || '')));
    if (!d || !who.last.every(l => words_.has(l))) return false;
    const ch = chamber(`${x.office || ''} ${x.type || ''} ${x.district || ''}`);
    if (!(p.terms || []).some(t => distKey(t.district) === d && (!ch || t.type === ch || !['upper', 'lower'].includes(t.type)))) return false;
    if (x.party && p.party && /^(d|r)/i.test(x.party) && /^(D|R)$/.test(p.party) && x.party[0].toUpperCase() !== p.party) return false;
    if (first && y && y < first - 4) return false;
    return v.other.every(g => {
      if (local.some(o => o !== who && o.last.join() === who.last.join() && fits(o, g))) return false; // another officeholder by that name
      const k = who.p.id + g; if (!seen.has(k)) seen.set(k, earliest(who, g));
      return !first || seen.get(k) >= first - 5; // filed under that name long before this person took office: a predecessor
    });
  };
  const wrong = new Set();
  verdict.forEach((v, i) => {
    if (!v || v.mine || !v.other.length || own.has(filers[i].id + '|' + filers[i].committee)) return;
    const byname = v.who.given.length > 0 && v.who.given.every(g => BYNAME.has(g)) && !v.other.some(g => local.some(o => o !== v.who && o.last.join() === v.who.last.join() && fits(o, g)));
    if (!byname && !holdsSeat(filers[i], v)) wrong.add(i);
  });
  // a committee that names only the surname, in the same committee family as a record that is someone else's
  const fam = new Map();
  filers.forEach((x, i) => { const k = familyKey(x); if (k) (fam.get(k) || fam.set(k, []).get(k)).push(i); });
  verdict.forEach((v, i) => {
    if (!v || v.mine || v.other.length || !v.surname) return;
    const kin = fam.get(familyKey(filers[i])) || [];
    if (kin.some(j => verdict[j]?.who === v.who && verdict[j].mine)) return;
    if (kin.some(j => wrong.has(j) && verdict[j].who === v.who)) wrong.add(i);
  });
  // or one whose donors are the other person's, not this one's ("Ryan for Senate": Sean Ryan's Buffalo donors, not Chris Ryan's)
  const donors = i => (filers[i].contributors || filers[i].top || []).map(c => words(c[0]).sort().join(' ')).filter(Boolean);
  const pool = test => { const m = new Map(); verdict.forEach((v, i) => { if (v && test(v, i)) { const set = m.get(v.who) || m.set(v.who, new Set()).get(v.who); for (const d of donors(i)) set.add(d); } }); return m; };
  const theirs = pool((v, i) => wrong.has(i)), ours = pool(v => v.mine);
  verdict.forEach((v, i) => {
    if (!v || v.mine || v.other.length || !v.surname || wrong.has(i) || !theirs.has(v.who) || !ours.has(v.who)) return;
    const list = donors(i); if (list.length < 10) return;
    const share = set => list.filter(d => set.has(d)).length / list.length;
    if (share(theirs.get(v.who)) > 0.2 && share(theirs.get(v.who)) > 3 * share(ours.get(v.who))) wrong.add(i);
  });
  return wrong;
}

const people = {}, states = {}, log = [];
const zlib = require('zlib');
for (const f of fs.existsSync(DATA) ? fs.readdirSync(DATA).filter(f => /^[A-Z]{2}\.json(\.gz)?$/.test(f)) : []) {
  const raw = fs.readFileSync(path.join(DATA, f));
  const s = JSON.parse((f.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString('utf8'));
  // a state with more filers than one JSON string holds ships its filers in {XX}.1.json.gz, {XX}.2.json.gz, ... beside {XX}.json.gz
  for (const p of fs.readdirSync(DATA).filter(p => p.startsWith(f.slice(0, 2) + '.') && /^[A-Z]{2}\.\d+\.json\.gz$/.test(p)).sort((a, b) => parseInt(a.split('.')[1]) - parseInt(b.split('.')[1]))) for (const x of JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA, p))).toString('utf8')).filers) s.filers.push(x);
  // every field an importer writes passes through (nothing the state publishes is dropped here); the standard ones are normalized
  const wrong = wrongLinks(s.state, s.filers);
  const filers = s.filers.map((x, i) => ({ ...x, id: x.id && ids.has(x.id) && !wrong.has(i) ? x.id : null, name: x.name, office: x.office || null, district: x.district || null, party: x.party || null,
    committee: x.committee || null, cycle: x.cycle || s.cycle || null, from: x.from || null, to: x.to || null, raised: x.raised ?? null, spent: x.spent ?? null, cash: x.cash ?? null,
    top: x.top || null, type: x.type || null, local: x.local || null, kinds: x.kinds || null, contributors: x.contributors || null, payees: x.payees || null, inkind: x.inkind ?? null, issues: x.issues || null, src: x.src || null }));
  filers.sort((a, b) => (b.to || '').localeCompare(a.to || '') || (b.raised || 0) - (a.raised || 0));
  filers.forEach((x, i) => { if (x.id) (people[x.id] ||= { st: s.state, f: [] }).f.push(i); });
  // {ST}.json: the fields the listing pages use (light, loaded per page); {ST}.detail.gz: every other field the importer wrote
  // (top contributors, contributors, payees, in-kind, loans, debts, reports, filing ids, source, discrepancies, ...) as the filer's own gzip member at
  // f.at = [offset, length], read one at a time on the filer's page. A stated zero is kept; only null and empty lists are left out.
  // the detail is split into files under 80 MB ({ST}.detail.gz, {ST}.detail.1.gz, ...; GitHub refuses files over 100 MB): f.at = [offset, length, part]
  const PART_MAX = 45 * 1024 * 1024, files = [[]]; let off = 0;
  const INDEX = new Set(['id', 'name', 'office', 'district', 'party', 'committee', 'cycle', 'from', 'to', 'raised', 'spent', 'cash', 'type', 'local']);
  const COUNTS = { contributors: 'nc', payees: 'np', issues: 'ni' };
  for (const x of filers) {
    const d = {};
    for (const k of Object.keys(x)) { const v = x[k]; if (INDEX.has(k)) { if (v == null) delete x[k]; continue; } delete x[k]; if (v != null && !(Array.isArray(v) && !v.length)) d[k] = v; }
    for (const [k, n] of Object.entries(COUNTS)) if (Array.isArray(d[k])) x[n] = d[k].length;
    if (Object.keys(d).length) {
      const z = zlib.gzipSync(JSON.stringify(d));
      if (off && off + z.length > PART_MAX) { files.push([]); off = 0; }
      x.at = files.length > 1 ? [off, z.length, files.length - 1] : [off, z.length]; off += z.length; files[files.length - 1].push(z);
    } }
  const partName = i => s.state + (i ? `.detail.${i}.gz` : '.detail.gz');
  files.forEach((p, i) => put(path.join(DIR, partName(i)), Buffer.concat(p)));
  for (const f of fs.readdirSync(DIR)) { const m = new RegExp(`^${s.state}\\.detail\\.(\\d+)\\.gz$`).exec(f); if (m && +m[1] >= files.length) fs.rmSync(path.join(DIR, f)); }
  put(path.join(DIR, s.state + '.json'), JSON.stringify(filers));
  states[s.state] = { authority: s.authority, cycle: s.cycle || null, sources: s.sources || [], notes: s.notes || [], n: filers.length };
  log.push(`${s.state}: ${filers.length} filer records, ${filers.filter(x => x.id).length} linked to officeholders (${wrong.size} links refused as another person), ${filers.filter(x => x.ni).length} with discrepancies`);
}
put(path.join(OUTDIR, 'state-finance.json'), JSON.stringify({ built: new Date().toISOString(), states, people }));
console.log(log.join('\n'));
console.log(Object.keys(people).length, 'officeholders linked;', Object.values(states).reduce((a, s) => a + s.n, 0), 'filer records in', Object.keys(states).length, 'states');
