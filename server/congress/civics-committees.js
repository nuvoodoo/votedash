'use strict';
// Links are written [[kind:id|words]]: m member page, c committee, t term, o office, s bill step, p any other path.
// "How committee assignments work": copy and tables for /how-congress-works/committees. The page shell is built in civics.js.
// Checked 2026-12-30 against the sources listed in SOURCES. Chairs and top Republicans are the parties' choices for the
// 120th Congress; an empty name means none has been announced and the cell stays blank.

const SOURCES = ['hr', 'sr', 'cmh', 'cms', 'dchairs', 'dassign', 'rsteer', 'srconf', 'dsteer', 'dlimits', 'dvotes', 'hchairs', 'track120', 'rc25', 'rc379', 'omar', 'hpsci'];

// [title, detail]
const HOUSE_FLOW = [
  ['Leaders set the numbers', 'The parties negotiate the size of each committee and how many seats each side gets'],
  ['A steering committee nominates', 'Each party has one. The leader fills some seats directly, including those on [[c:hsru|Rules]]'],
  ['The party votes', 'The Democratic Caucus or Republican Conference approves the list'],
  ['The House votes', 'A [[t:resolutions|resolution]] elects the members, usually without objection']
];
const SENATE_FLOW = [
  ['Leaders set the numbers', 'The majority and minority leaders negotiate sizes and party ratios'],
  ['A party panel nominates', 'Democrats use a Steering Committee, Republicans a Committee on Committees and their leader'],
  ['The party votes', 'Each party’s conference approves its list'],
  ['The Senate votes', 'One resolution for each party, usually adopted by [[t:unanimous-consent|unanimous consent]]']
];

// [committee code, name, what it handles, chair [name, seat, page], top Republican [name, seat, page]]
const HOUSE = [
  ['hsag', 'Agriculture', 'Farm programs, crop insurance, nutrition, forestry, rural development and commodity exchanges', ['Shontel Brown', 'OH', 'shontel-m-brown'], ['Tracey Mann', 'KS', 'tracey-mann']],
  ['hsap', 'Appropriations', 'The annual bills that fund the federal government', ['Rosa DeLauro', 'CT', 'rosa-l-delauro'], ['Tom Cole', 'OK', 'tom-cole']],
  ['hsas', 'Armed Services', 'The Defense Department, the size of the military, and service members’ pay and benefits', ['Adam Smith', 'WA', 'adam-smith'], ['Trent Kelly', 'MS', 'trent-kelly']],
  ['hsbu', 'Budget', 'The yearly budget resolution and the rules of the budget process', ['Brendan Boyle', 'PA', 'brendan-f-boyle'], ['Lloyd Smucker', 'PA', 'lloyd-smucker']],
  ['hsed', 'Education and Workforce', 'Schools and colleges, school meals, wages and hours, job training and labor disputes', ['Jahana Hayes', 'CT', 'jahana-hayes'], ['Tim Walberg', 'MI', 'tim-walberg']],
  ['hsif', 'Energy and Commerce', 'Public health, energy, telecommunications, consumer protection and interstate commerce', ['Frank Pallone', 'NJ', 'frank-pallone'], ['Brett Guthrie', 'KY', 'brett-guthrie']],
  ['hsso', 'Ethics', 'The House’s code of conduct and complaints against members', null, ['Derek Schmidt', 'KS', 'derek-schmidt']],
  ['hsba', 'Financial Services', 'Banks, the Federal Reserve, insurance, housing, securities and currency', ['Maxine Waters', 'CA', 'maxine-waters'], ['French Hill', 'AR', 'j-french-hill']],
  ['hsfa', 'Foreign Affairs', 'Relations with other countries, the diplomatic service, export controls and declarations of war', ['Gregory Meeks', 'NY', 'gregory-w-meeks'], ['Brian Mast', 'FL', 'brian-j-mast']],
  ['hshm', 'Homeland Security', 'The Department of Homeland Security, border and port security, transportation security and cybersecurity', ['Bennie Thompson', 'MS', 'bennie-g-thompson'], ['Andrew Garbarino', 'NY', 'andrew-r-garbarino']],
  ['hsha', 'House Administration', 'Federal elections, campaign finance, and the House’s own budgets, offices and staff', ['Joe Morelle', 'NY', 'joseph-d-morelle'], ['Stephanie Bice', 'OK', 'stephanie-i-bice']],
  ['hsju', 'Judiciary', 'Federal courts, criminal law, immigration, civil liberties, antitrust, patents and constitutional amendments', ['Jamie Raskin', 'MD', 'jamie-raskin'], ['Laurel Lee', 'FL', 'laurel-m-lee']],
  ['hsii', 'Natural Resources', 'Public lands, national parks, mining, fisheries, wildlife, Native American affairs and the U.S. territories', ['Jared Huffman', 'CA', 'jared-huffman'], ['Pete Stauber', 'MN', 'pete-stauber']],
  ['hsgo', 'Oversight and Government Reform', 'Federal agencies and workers, the Postal Service, the census and the District of Columbia. It can investigate any subject', ['Robert Garcia', 'CA', 'robert-garcia'], ['Brandon Gill', 'TX', 'brandon-gill']],
  ['hsru', 'Rules', 'The [[t:special-rule|terms of debate]] for bills on the House floor, and the rules of the House', ['Jim McGovern', 'MA', 'james-p-mcgovern'], ['Nick Langworthy', 'NY', 'nicholas-a-langworthy']],
  ['hssy', 'Science, Space, and Technology', 'NASA, the National Science Foundation, the National Weather Service and nonmilitary research', ['Zoe Lofgren', 'CA', 'zoe-lofgren'], ['Brian Babin', 'TX', 'brian-babin']],
  ['hssm', 'Small Business', 'Aid to small businesses and their share of federal contracts', ['Sharice Davids', 'KS', 'sharice-davids'], ['Roger Williams', 'TX', 'roger-williams']],
  ['hspw', 'Transportation and Infrastructure', 'Roads, bridges, aviation, railroads, waterways, the Coast Guard, disaster response and public buildings', ['Rick Larsen', 'WA', 'rick-larsen'], ['David Rouzer', 'NC', 'david-rouzer']],
  ['hsvr', 'Veterans’ Affairs', 'Veterans’ health care, pensions, education benefits and cemeteries', ['Mark Takano', 'CA', 'mark-takano'], ['Jack Bergman', 'MI', 'jack-bergman']],
  ['hswm', 'Ways and Means', 'Taxes, tariffs and trade agreements, Social Security, Medicare and the national debt', ['Richard Neal', 'MA', 'richard-e-neal'], ['Jason Smith', 'MO', 'jason-smith']],
  ['hlig', 'Permanent Select Committee on Intelligence', 'The CIA and the rest of the intelligence community', ['Jim Himes', 'CT', 'james-a-himes'], ['Rick Crawford', 'AR', 'eric-a-rick-crawford']]
];
// [committee code, name, what it handles, chair, class]
const SENATE = [
  ['ssaf', 'Agriculture, Nutrition, and Forestry', 'Farm programs, food stamps, school meals, forestry and rural development', ['Sherrod Brown', 'OH', 'sherrod-brown'], 'A'],
  ['ssap', 'Appropriations', 'The annual bills that fund the federal government', ['Patty Murray', 'WA', 'patty-murray'], 'A'],
  ['ssas', 'Armed Services', 'The Defense Department, military research, and service members’ pay and benefits', ['Jack Reed', 'RI', 'jack-reed'], 'A'],
  ['ssbk', 'Banking, Housing, and Urban Affairs', 'Banks, the Federal Reserve, housing, mass transit and export controls', ['Elizabeth Warren', 'MA', 'elizabeth-warren'], 'A'],
  ['ssbu', 'Budget', 'The yearly budget resolution and oversight of the [[o:cbo|Congressional Budget Office]]', ['Tim Kaine', 'VA', 'tim-kaine'], 'B'],
  ['sscm', 'Commerce, Science, and Transportation', 'Aviation, railroads, trucking, communications, consumer products, oceans, space and sports', ['Maria Cantwell', 'WA', 'maria-cantwell'], 'A'],
  ['sseg', 'Energy and Natural Resources', 'Oil, gas, coal, nuclear and solar energy, public lands, national parks, mining and the territories', ['Martin Heinrich', 'NM', 'martin-heinrich'], 'A'],
  ['ssev', 'Environment and Public Works', 'Air and water pollution, highways, dams, flood control, wildlife and federal buildings', ['Jeff Merkley', 'OR', 'jeff-merkley'], 'A'],
  ['ssfi', 'Finance', 'Taxes, tariffs and trade agreements, Social Security, Medicare and Medicaid', ['Ron Wyden', 'OR', 'ron-wyden'], 'A'],
  ['ssfr', 'Foreign Relations', '[[t:executive-session|Treaties]], foreign aid, the diplomatic service and declarations of war', ['Chris Coons', 'DE', 'christopher-a-coons'], 'A'],
  ['sshr', 'Health, Education, Labor, and Pensions', 'Public health, schools, student loans, wages, workplace safety and private pensions', ['Bernie Sanders', 'I-VT', 'bernard-sanders'], 'A'],
  ['ssga', 'Homeland Security and Governmental Affairs', 'The Department of Homeland Security, federal agencies and workers, the Postal Service and the census', ['Maggie Hassan', 'NH', 'margaret-wood-hassan'], 'A'],
  ['ssju', 'Judiciary', 'Federal judges, including Supreme Court nominees, criminal law, immigration, antitrust, patents and constitutional amendments', ['Sheldon Whitehouse', 'RI', 'sheldon-whitehouse'], 'A'],
  ['ssra', 'Rules and Administration', 'Senate rules, federal elections, and the Senate’s offices and services', ['Alex Padilla', 'CA', 'alex-padilla'], 'B'],
  ['sssb', 'Small Business and Entrepreneurship', 'The Small Business Administration and the problems facing small companies', ['Ed Markey', 'MA', 'edward-j-markey'], 'B'],
  ['ssva', 'Veterans’ Affairs', 'Veterans’ health care, pensions, education benefits and cemeteries', ['Richard Blumenthal', 'CT', 'richard-blumenthal'], 'B'],
  ['slin', 'Select Committee on Intelligence', 'The CIA and the rest of the intelligence community', ['Mark Warner', 'VA', 'mark-r-warner'], 'A'],
  ['spag', 'Special Committee on Aging', 'Studies of the health, income and care of older Americans', ['Kirsten Gillibrand', 'NY', 'kirsten-e-gillibrand'], 'B'],
  ['slia', 'Indian Affairs', 'Legislation on American Indians, Alaska Natives and Native Hawaiians', ['Catherine Cortez Masto', 'NV', 'catherine-cortez-masto'], 'C'],
  ['slet', 'Select Committee on Ethics', 'Complaints against senators and the Senate’s code of conduct', ['Chris Coons', 'DE', 'christopher-a-coons'], 'C']
];
// [committee code, name, what it handles, who sits on it]
const JOINT = [
  ['jstx', 'Joint Committee on Taxation', 'Its staff estimates how much each tax bill would raise or cost', 'Five members of [[c:ssfi|Senate Finance]] and five of [[c:hswm|House Ways and Means]]'],
  ['jsec', 'Joint Economic Committee', 'Studies of the economy', 'Ten senators and ten representatives. [[m:mark-kelly|Mark Kelly]] (AZ) is the incoming chair'],
  ['jslc', 'Joint Committee on the Library', 'The [[o:loc|Library of Congress]], and art and statues in the Capitol', 'Five members of [[c:ssra|Senate Rules and Administration]] and five of [[c:hsha|House Administration]]'],
  ['jspr', 'Joint Committee on Printing', 'The [[o:gpo|Government Publishing Office]]', 'Five members of [[c:ssra|Senate Rules and Administration]] and five of [[c:hsha|House Administration]]']
];

// t: bill map totals. n: number formatter.
const intro = ({ t, n }) => `
<h2 id="do">What committees do</h2>
<p>Committees are where Congress does its detailed work. A bill [[s:committee|goes first to the committee]] that covers its subject. The committee can hold [[p:schedule|hearings]], rewrite the bill in a session called a markup, and vote on whether to send it to the full chamber. It can also do nothing, which is how most bills end.${t ? ` Of the ${n(t.all)} bills and joint resolutions introduced in the 119th Congress, ${n(t.hOut + t.sOut)} [[s:calendar|made it past committee]].` : ''}</p>
<p>Committees also watch over the federal agencies in their area. They call officials to testify and can issue subpoenas for witnesses and documents. Senate committees have one more job: they hold the hearings on the [[p:votes?kind=nomination|President’s nominees]] and vote on whether to [[t:executive-session|send them to the floor]].</p>
<p>The chair decides which bills get a hearing and which get a vote. That makes a gavel one of the most powerful positions in Congress, and a seat on the right committee one of the first things a [[p:incoming|new member]] asks for.</p>

<h2 id="house-seats">Who appoints House members</h2>
<p>House rules leave the choice to the parties. The House elects its [[p:committees|standing committees]] “from nominations submitted by the respective party caucus or conference,” and the rules of the 119th Congress call for that vote within seven days of a [[p:how-congress-works/new-congress/house|new Congress]].</p>
<h3>Democrats</h3>
<p>The Steering and Policy Committee, a panel of about 60 members, makes most of the nominations. Its co-chairs for the 120th Congress are [[m:debbie-wasserman-schultz|Debbie Wasserman Schultz]], [[m:nanette-diaz-barragan|Nanette Barragán]] and [[m:steven-horsford|Steven Horsford]], all named by [[m:hakeem-s-jeffries|Hakeem Jeffries]], the party’s nominee for [[o:speaker|Speaker]]. Caucus rules tell the panel to weigh merit, length of service on the committee, commitment to the party’s agenda, and the ideological and regional diversity of the caucus. Jeffries himself nominates the Democrats on [[c:hsru|Rules]] and [[c:hsha|House Administration]].</p>
<h3>Republicans</h3>
<p>The Republican Steering Committee is smaller, and its votes are weighted. For the 120th Congress, Republican Leader [[m:jim-jordan|Jim Jordan]] has four votes and Whip [[m:tom-emmer|Tom Emmer]] has two. Everyone else has one, including regional representatives and members speaking for the newest classes. As in the Democratic Caucus, the leader picks the party’s members of Rules and House Administration.</p>
<h3>Select committees</h3>
<p>The Speaker appoints the members of select committees, including [[c:hlig|Intelligence]]. By tradition the minority leader’s choices are accepted, but the Speaker has the final word. In January 2023, Speaker Kevin McCarthy rejected two Democrats, [[m:adam-b-schiff|Adam Schiff]] and Eric Swalwell, for the Intelligence Committee.</p>

<h2 id="senate-seats">Who appoints senators</h2>
<p>Senate rules say the chamber appoints committee members by [[t:resolutions|resolution]]. As in the House, the parties make the real decisions first.</p>
<h3>Democrats</h3>
<p>The Democratic Steering Committee, chaired in the 120th Congress by [[m:elizabeth-warren|Elizabeth Warren]], recommends every assignment. It considers seniority, what each senator wants and how long a senator has served on the committee. Democratic Leader [[m:charles-e-schumer|Chuck Schumer]] released the party’s full list for the 120th Congress on December 29, 2026.</p>
<h3>Republicans</h3>
<p>Republicans rely more on seniority. Their Committee on Committees asks senators to rank the assignments they want, then works down the list by length of service. Every freshman gets one assignment before any freshman gets a second. The [[p:leadership|party leader]], [[m:john-thune|John Thune]], has the power to fill half the vacancies on the top-tier committees and nominates members for most of the others.</p>
<h3>The changeover</h3>
<p>The House [[p:how-congress-works/new-congress|starts from nothing]] every two years. Senate committees carry over, and their members keep their seats until the Senate adopts new resolutions. In 2021, Democrats took the majority on January 20, but Republicans kept the committee gavels until the two leaders reached a deal and the Senate adopted it on February 3.</p>

<h2 id="chairs">How chairs are chosen</h2>
<p>The chair always comes from the majority party. The minority’s top member is called the ranking member, or on a few Senate committees the vice chair. Seniority helps, but it no longer settles the matter.</p>
<p>House Democrats choose most chairs in two steps: a recommendation from Steering and Policy, then a secret ballot of the whole caucus. In December 2026, [[m:jahana-hayes|Jahana Hayes]] won the [[c:hsed|Education and Workforce]] gavel over [[m:suzanne-bonamici|Suzanne Bonamici]], 149 to 111, after [[m:robert-c-bobby-scott|Bobby Scott]], the committee’s top Democrat, dropped out. [[m:maxine-waters|Maxine Waters]] held off [[m:sean-casten|Sean Casten]] on [[c:hsba|Financial Services]], 153 to 107.</p>
<p>House Republicans interview the contenders in their Steering Committee, and the full conference votes on its picks. In December 2026 the panel chose [[m:laurel-m-lee|Laurel Lee]] over [[m:lance-gooden|Lance Gooden]] and [[m:scott-fitzgerald|Scott Fitzgerald]] for the top Republican spot on [[c:hsju|Judiciary]].</p>
<p>In the Senate, Democratic chairs are nominated by the Steering Committee and approved by the party’s conference. Republicans on each committee elect their own leader, and the Republican Conference then votes by secret ballot.</p>
<h3>Term limits</h3>
<p>House Republicans can lead a committee for three consecutive terms, or six years. Senate Republicans get six years as chair and six as ranking member.</p>
<p>Democrats in both chambers adopted limits on December 9, 2026. House Democrats voted 204 to 29 for a cap of four terms, or eight years, with a waiver available if 60 percent of the caucus agrees. Current leaders get two or four more terms before the cap applies to them. Senate Democrats voted 42 to 12 for limits of six years as ranking member and six as chair, starting in 2033.</p>

<h2 id="limits">How many committees a member can join</h2>
<h3>In the House: two</h3>
<p>House rules allow two standing committees and four subcommittees. Both parties also treat five committees as exclusive, meaning a member who gets one usually gives up any others: [[c:hsap|Appropriations]], [[c:hsif|Energy and Commerce]], [[c:hsba|Financial Services]], [[c:hsru|Rules]], and [[c:hswm|Ways and Means]]. The parties can grant waivers.</p>
<h3>In the Senate: a system of three classes</h3>
<p>Senate rules sort committees into groups known as A, B and C. A senator is supposed to serve on two A committees and no more than one B committee, with no limit on C committees. The parties add their own limit on the most sought-after A committees. Democrats generally allow one of [[c:ssap|Appropriations]], [[c:ssas|Armed Services]] and [[c:ssfi|Finance]]. Republicans add [[c:ssfr|Foreign Relations]] to that list.</p>
<p>In practice the Senate waives the limits freely. On the list Democrats released for the 120th Congress, 52 of their 56 senators have three A committees. [[m:jack-reed|Jack Reed]] is on both Appropriations and Armed Services, and Vermont’s two senators, [[m:bernard-sanders|Bernie Sanders]] and [[m:peter-welch|Peter Welch]], are both on Finance, although the party normally keeps senators from the same state off the same committee.</p>

<h2 id="split">How the seats are divided</h2>
<p>Neither chamber’s rules set a party split for most committees. Leaders negotiate it, and it generally follows each party’s share of the chamber. A few committees have rules of their own:</p>
<ul>
<li>The [[c:hsso|House]] and [[c:slet|Senate]] ethics committees are split evenly between the parties.</li>
<li>The [[c:hsru|House Rules Committee]] leans heavily toward the majority, which had 9 of the 13 seats in the 119th Congress. It writes the [[t:special-rule|special rules]] that decide which bills reach the House floor and on what terms.</li>
<li>The [[c:hsbu|House Budget Committee]] must include five members from [[c:hsap|Appropriations]], five from [[c:hswm|Ways and Means]] and one from Rules.</li>
</ul>
<p>Independents get their seats through the party they caucus with. That is how [[m:bernard-sanders|Bernie Sanders]], an independent, came to be named chair of [[c:sshr|a Senate committee]].</p>

<h2 id="losing">How members lose a seat</h2>
<p>When a party loses seats in an election, it loses committee slots too. A House member who leaves their party automatically loses the committee seats that party gave them.</p>
<p>The House can also vote to remove a member. Since 2021 the majority has done it three times to members of the other side:</p>
<ul>
<li>Marjorie Taylor Greene, removed from her committees on February 4, 2021, by a vote of 230 to 199.</li>
<li>[[m:paul-a-gosar|Paul Gosar]], censured and removed from two committees on November 17, 2021, 223 to 207.</li>
<li>[[m:ilhan-omar|Ilhan Omar]], removed from [[c:hsfa|Foreign Affairs]] on February 2, 2023, 218 to 211.</li>
</ul>
<p>Greene and Gosar received new assignments when Republicans won the majority.</p>

<h2 id="subcommittees">Subcommittees</h2>
<p>Most committees split their work among subcommittees. The full chamber has no vote on who joins them. Each committee decides for itself, usually by letting members choose in order of seniority or by leaving it to the chair. The best known belong to Appropriations, which has 12 in the [[c:hsap|House]] and 12 in the [[c:ssap|Senate]], each writing one of the annual spending bills.</p>`;

module.exports = { SOURCES, HOUSE_FLOW, SENATE_FLOW, HOUSE, SENATE, JOINT, intro };
