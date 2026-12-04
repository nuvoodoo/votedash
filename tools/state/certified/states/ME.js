'use strict';
// Maine: Secretary of State, Bureau of Corporations, Elections and Commissions (maine.gov/sos). Every results file the
// Bureau publishes for 2016-2026 on its Election Results pages (election-results-2016-2017, -2018, -2019, -2020,
// node/1956 = 2022, -2023, node/2479 = 2024, previous-election-results = 2021/2025, election-results-data = 2026):
// generals, primaries, referendums, special elections; federal, state, county offices and ballot questions.
// Workbooks list municipality rows (DIST / CTY / TOWN label columns) under a multi-row header (candidate, residence,
// party, BLANK, TBC/Total Ballots Cast, sometimes Others) with stated total rows (per district, county, state).
// Ranked-choice contests: the Bureau's RCV summary report (round 1 = first choices) is imported; municipal first-choice
// files are compared against it as checks; the later rounds go in a note.
const fs = require('fs');
const path = require('path');
const { RAW, get, xlsx, csv, text, pdf, builder, write, num } = require('../lib');
const st = 'ME';
const B = 'https://www.maine.gov/sos/sites/maine.gov.sos/files/';
const url = p => B + p.replace(/^A\//, 'content/assets/').replace(/^I\//, 'inline-files/');
// raw file names: files fetched under the earlier importer keep their names; everything else goes under RAW/ME/{year}/
const OLD = { 'I/State%20Senate.xlsx': '2022-State Senate.xlsx', 'I/Rep%20to%20the%20Legislature.xlsx': '2022-Rep to the Legislature.xlsx', 'I/Governor.xlsx': '2022-Governor.xlsx' };
const ROOT = ['statesenate16corr.xlsx', 'staterep16.xlsx', 'StateSenate11-6.xlsx', 'State-Rep11-6.xlsx', 'governor11-6.xlsx', 'statesenate1120.xlsx', 'replegislature1120.xlsx', 'State-20Senator-20FINAL.xlsx', 'Rep-20to-20the-20Legislature-20FINAL-20--20Corrected.xlsx', 'State Senate - FINAL.xlsx', 'Representative to the Legislature - FINAL.xlsx', 'Governor - FINAL.xlsx'];
const rawName = (y, p) => { if (OLD[p]) return OLD[p]; const b = decodeURIComponent(p.split('/').pop()); return ROOT.includes(b) ? b : y + '/' + b; };

// [year, election as the state names it, path (A/ = content/assets/, I/ = inline-files/), label as linked, opts]
// opts: p = primary party; sp = special election; st = 'unofficial'; sheets = sheets to read (default: all);
// kind: 'ref' ballot questions | 'rcv' RCV summary report (xls) | 'rcvpdf' RCV report as a PDF, transcribed to CSV |
// 'rcvcsv' RCV report CSV | 'check' municipal first-choice file compared with the RCV report | 'cd' President by CD
// summary: a sheet of stated CG / statewide totals (checks only)
const E16G = 'November 8, 2016 General Election', E16R = 'November 8, 2016 Referendum Election', E16P = 'June 14, 2016 Primary Election';
const E18G = 'November 6, 2018 General Election', E18R = 'November 6, 2018 Referendum Election', E18P = 'June 12, 2018 Primary Election';
const E20G = 'November 3, 2020 General Election', E20P = 'July 14, 2020 Primary Election';
const E22G = 'November 8, 2022 General Election', E22P = 'June 14, 2022 Primary Election';
const E24G = 'November 5, 2024 General Election', E24R = 'November 5, 2024 Referendum Election', E24P = 'June 11, 2024 State Primary Election', E24PP = 'March 5, 2024 Presidential Primary Election';
const E26G = 'November 3, 2026 General Election', E26R = 'November 3, 2026 Referendum Election', E26P = 'June 9, 2026 Primary Election';
const D = 'Democratic', R = 'Republican', G = 'Green Independent', L = 'Libertarian';
const FILES = [
  // ---- 2016
  [2016, E16G, 'A/president.xlsx', 'U.S. President'],
  [2016, E16G, 'I/repcongress16-1.xlsx', 'Representative to Congress - District 1'],
  [2016, E16G, 'A/repcongress16.xlsx', 'Representative to Congress - District 2'],
  [2016, E16G, 'A/statesenate16corr.xlsx', 'State Senate (District 8 corrected 1/2017)'],
  [2016, E16G, 'A/staterep16.xlsx', 'Representative to the Legislature'],
  [2016, E16G, 'A/arocounty16.xlsx', 'Aroostook County Finance'],
  [2016, E16G, 'A/countycomm16.xlsx', 'County Commissioners'],
  [2016, E16G, 'A/judgepro16.xlsx', 'Judge of Probate'],
  [2016, E16G, 'A/kennjp16.xlsx', 'Kennebec County Judge of Probate - Special Election', { sp: true }],
  [2016, E16G, 'A/knoxcounty16.xlsx', 'Knox County Budget Committee'],
  [2016, E16G, 'A/regdeeds16.xlsx', 'Register of Deeds'],
  [2016, E16G, 'A/regprobate16.xlsx', 'Register of Probate'],
  [2016, E16G, 'A/sheriff16.xlsx', 'Sheriff'],
  [2016, E16R, 'A/referendum16.xlsx', 'State Referendum (includes changes from the Question 1 recount)', { kind: 'ref' }],
  [2016, E16P, 'A/Rep-20to-20Congress-20DEM.xlsx', 'U.S. Congress - Democrat', { p: D }],
  [2016, E16P, 'A/Rep-20to-20Congress-20REP.xlsx', 'U.S. Congress - Republican', { p: R }],
  [2016, E16P, 'A/State-20Senate-20DEM.xlsx', 'State Senator - Democrat', { p: D }],
  [2016, E16P, 'A/State-20Senate-20GRE.xlsx', 'State Senator - Green Independent', { p: G }],
  [2016, E16P, 'A/State-20Senate-20REP.xlsx', 'State Senator - Republican', { p: R }],
  [2016, E16P, 'A/State-20Rep-20DEM.xlsx', 'State Representative - Democrat', { p: D }],
  [2016, E16P, 'A/State-20Rep-20GRE.xlsx', 'State Representative - Green Independent', { p: G }],
  [2016, E16P, 'A/State-20Rep-20REP.xlsx', 'State Representative - Republican', { p: R }],
  [2016, E16P, 'A/Judge-20of-20Probate-20DEM.xlsx', 'Judge of Probate - Democrat', { p: D }],
  [2016, E16P, 'A/Judge-20of-20Probate-20REP.xlsx', 'Judge of Probate - Republican', { p: R }],
  [2016, E16P, 'A/Register-20of-20Probate-20DEM.xlsx', 'Register of Probate - Democrat', { p: D }],
  [2016, E16P, 'A/Register-20of-20Probate-20REP.xlsx', 'Register of Probate - Republican', { p: R }],
  [2016, E16P, 'A/Sheriff-20DEM.xlsx', 'Sheriff - Democrat', { p: D }],
  [2016, E16P, 'A/Sheriff-20REP.xlsx', 'Sheriff - Republican', { p: R }],
  [2016, E16P, 'A/County-20Commissioner-20DEM.xlsx', 'County Commissioner - Democrat', { p: D }],
  [2016, E16P, 'A/County-20Commissioner-20REP.xlsx', 'County Commissioner - Republican', { p: R }],
  // ---- 2017
  [2017, 'November 7, 2017 Referendum Election', 'A/results1117.xlsx', 'Referendum Election - Tabulation of Votes', { kind: 'ref' }],
  [2017, 'November 7, 2017 Special Election State Representative District 56', 'A/sr56results1117.xlsx', 'Special Election State Representative District 56 - Tabulation of Votes', { sp: true }],
  [2017, 'June 13, 2017 Special Referendum Election', 'A/results61317.xlsx', 'Special Referendum Election - Tabulation of Votes', { kind: 'ref' }],
  // ---- 2018
  [2018, E18G, 'A/updated-summary-report-CD2.xls', 'Representative to Congress - District 2 - Results Certified to the Governor 11/26/18 (RCV summary report)', { kind: 'rcv' }],
  [2018, E18G, 'A/Rep-congress-results.xlsx', 'Representative to Congress - District 2 - Unofficial Election Results Reported by the Towns', { st: 'unofficial', kind: 'check' }],
  [2018, E18G, 'A/us-senate11-6.xlsx', 'U.S. Senate'],
  [2018, E18G, 'A/rep-cd1-11-6.xlsx', 'Representative to Congress District 1'],
  [2018, E18G, 'A/governor11-6.xlsx', 'Governor'],
  [2018, E18G, 'A/StateSenate11-6.xlsx', 'State Senate'],
  [2018, E18G, 'A/State-Rep11-6.xlsx', 'State Representative'],
  [2018, E18G, 'A/judge-probate11-6-.xlsx', 'Judge of Probate'],
  [2018, E18G, 'A/register-probate11-6.xlsx', 'Register of Probate'],
  [2018, E18G, 'A/ctytreasurer11--206.xlsx', 'County Treasurer'],
  [2018, E18G, 'A/aroostookctyregdeeds-2011-6.xlsx', 'Aroostook County Register of Deeds'],
  [2018, E18G, 'A/registerdeeds11-6.xlsx', 'Register of Deeds'],
  [2018, E18G, 'A/sheriff11-6.xlsx', 'Sheriff'],
  [2018, E18G, 'A/da11-6.xlsx', 'District Attorney'],
  [2018, E18G, 'A/ctycommissioner-2011-6.xlsx', 'County Commissioner'],
  [2018, E18G, 'A/aroostook-cty-finance11-6.xlsx', 'Aroostook County Finance Committee'],
  [2018, E18G, 'A/knox-cty-budget-comm11-6.xlsx', 'Knox County Budget Committee'],
  [2018, E18R, 'A/referendum11-6.xlsx', 'Referendum', { kind: 'ref' }],
  [2018, E18P, 'A/democraticgovfinal.xls', 'Governor - Democrat (RCV summary report)', { p: D, kind: 'rcv' }],
  [2018, E18P, 'A/Democraticcgfinal.xls', 'Representative to Congress District 2 - Democrat (RCV summary report)', { p: D, kind: 'rcv' }],
  [2018, E18P, 'A/ussend.xlsx', 'U.S. Senate - Democrat', { p: D }],
  [2018, E18P, 'A/ussenr.xlsx', 'U.S. Senate - Republican', { p: R }],
  [2018, E18P, 'A/govr.xlsx', 'Governor - Republican', { p: R }],
  [2018, E18P, 'A/uscongd1d.xlsx', 'U.S. Congress District 1 - Democrat', { p: D }],
  [2018, E18P, 'A/uscongd1r.xlsx', 'U.S. Congress District 1 - Republican', { p: R }],
  [2018, E18P, 'A/uscongd2r.xlsx', 'U.S. Congress District 2 - Republican', { p: R }],
  [2018, E18P, 'A/statesend.xlsx', 'State Senator - Democrat', { p: D }],
  [2018, E18P, 'A/statesenr.xlsx', 'State Senator - Republican', { p: R }],
  // two sheets: 'Sheet1' lists Fournier, April D. in District 42; 'NO FOURNIER' (the later copy, with every district's
  // Total row) does not. The 'NO FOURNIER' sheet is imported; a note gives both.
  [2018, E18P, 'A/staterepd.xlsx', 'State Representative - Democrat', { p: D, sheets: ['NO FOURNIER'] }],
  [2018, E18P, 'A/staterepgi.xlsx', 'State Representative - Green Independent', { p: G }],
  [2018, E18P, 'A/staterepl.xlsx', 'State Representative - Libertarian', { p: L }],
  [2018, E18P, 'A/staterepr.xlsx', 'State Representative - Republican', { p: R }],
  [2018, E18P, 'A/judgeprobated.xlsx', 'Judge of Probate - Democrat', { p: D }],
  [2018, E18P, 'A/judgeprobater.xlsx', 'Judge of Probate - Republican', { p: R }],
  [2018, E18P, 'A/regprobated.xlsx', 'Register of Probate - Democrat', { p: D }],
  [2018, E18P, 'A/regprobater.xlsx', 'Register of Probate - Republican', { p: R }],
  [2018, E18P, 'A/cntytreasd.xlsx', 'County Treasurer - Democrat', { p: D }],
  [2018, E18P, 'A/cntytreasr.xlsx', 'County Treasurer - Republican', { p: R }],
  [2018, E18P, 'A/regdeedsd.xlsx', 'Register of Deeds - Democrat', { p: D }],
  [2018, E18P, 'A/regdeedsr.xlsx', 'Register of Deeds - Republican', { p: R }],
  [2018, E18P, 'A/sheriffd.xlsx', 'Sheriff - Democrat', { p: D }],
  [2018, E18P, 'A/sheriffr.xlsx', 'Sheriff - Republican', { p: R }],
  [2018, E18P, 'A/dad.xlsx', 'District Attorney - Democrat', { p: D }],
  [2018, E18P, 'A/dar.xlsx', 'District Attorney - Republican', { p: R }],
  [2018, E18P, 'A/cntycomd.xlsx', 'County Commissioner - Democrat', { p: D }],
  [2018, E18P, 'A/cntycomr.xlsx', 'County Commissioner - Republican', { p: R }],
  [2018, 'June 12, 2018 Special Referendum Election', 'A/referendum618.xlsx', 'Special Referendum', { kind: 'ref', sheets: ['FINAL'] }],
  // ---- 2019
  [2019, 'November 5, 2019 State Referendum Election', 'A/refer1119.xlsx', 'State Referendum Election - Tabulation of Votes', { kind: 'ref', sheets: ['Sheet1'] }],
  [2019, 'June 11, 2019 Special Election State Representative District 45', 'A/sr45results.xlsx', 'Special Election State Representative District 45 - Tabulation of Votes', { sp: true }],
  [2019, 'April 2, 2019 Special Election State Representative District 52', 'A/sr52results.xlsx', 'Special Election State Representative District 52 - Tabulation of Votes', { sp: true }],
  [2019, 'March 12, 2019 Special Election State Representative District 124', 'A/sr124results.xlsx', 'Special Election State Representative District 124 - Tabulation of Votes', { sp: true }],
  // ---- 2020
  [2020, E20G, 'A/presandvisecnty1120.xlsx', 'U.S. President by County/Town'],
  [2020, E20G, 'A/presandvice1120.xlsx', 'U.S. President by Congressional District', { kind: 'cd' }],
  [2020, E20G, 'A/ussenator1120.xlsx', 'United States Senator'],
  [2020, E20G, 'A/repcongress1120.xlsx', 'Representative to Congress'],
  [2020, E20G, 'A/statesenate1120.xlsx', 'State Senator'],
  [2020, E20G, 'A/replegislature1120.xlsx', 'Representative to the Legislature'],
  [2020, E20G, 'A/judgeofprobate1120.xlsx', 'Judge of Probate'],
  [2020, E20G, 'A/regofprobate1120.xlsx', 'Register of Probate'],
  [2020, E20G, 'A/sheriff1120.xlsx', 'Sheriff'],
  [2020, E20G, 'A/cc1120.xlsx', 'County Commissioner'],
  [2020, E20G, 'A/acf1120.xlsx', 'Aroostook County Finance Committee'],
  [2020, E20G, 'A/knoxcntybudget1120.xlsx', 'Knox County Budget Committee'],
  [2020, E20P, 'A/offcg2summary.xls', 'Representative to Congress - District 2 - Republican - OFFICIAL - 8/3/2020 (RCV summary report)', { p: R, kind: 'rcv' }],
  [2020, E20P, 'A/offss11summary.xls', 'State Senate - District 11 - Democratic - OFFICIAL - 8/3/2020 (RCV summary report)', { p: D, kind: 'rcv' }],
  [2020, E20P, 'A/offsr41summary.xls', 'State Representative - District 41 - Democratic - OFFICIAL - 8/3/2020 (RCV summary report)', { p: D, kind: 'rcv' }],
  [2020, E20P, 'A/offsr47summary.xls', 'State Representative - District 47 - Democratic - OFFICIAL - 8/3/2020 (RCV summary report)', { p: D, kind: 'rcv' }],
  [2020, E20P, 'A/offsr49summary.xls', 'State Representative - District 49 - Democratic - OFFICIAL - 8/3/2020 (RCV summary report)', { p: D, kind: 'rcv' }],
  [2020, E20P, 'A/offsr90summary.xls', 'State Representative - District 90 - Democratic - OFFICIAL - 8/3/2020 (RCV summary report)', { p: D, kind: 'rcv' }],
  [2020, E20P, 'A/sendemnr.xlsx', 'U.S. Senate - Democrat', { p: D }],
  [2020, E20P, 'A/senrepnr.xlsx', 'U.S. Senate - Republican', { p: R }],
  [2020, E20P, 'A/cg1demnr.xlsx', 'U.S. Congress District 1 - Democrat', { p: D }],
  [2020, E20P, 'A/cg1repnr.xlsx', 'U.S. Congress District 1 - Republican', { p: R }],
  [2020, E20P, 'A/cg2demnr.xlsx', 'U.S. Congress District 2 - Democrat', { p: D }],
  [2020, E20P, 'A/ssdemnr.xlsx', 'State Senator - Democrat', { p: D }],
  [2020, E20P, 'A/ssrepnr.xlsx', 'State Senator - Republican', { p: R }],
  [2020, E20P, 'A/srdemnr.xlsx', 'State Representative - Democrat', { p: D }],
  [2020, E20P, 'A/srgreennr.xlsx', 'State Representative - Green Independent', { p: G }],
  [2020, E20P, 'A/srrepnr.xlsx', 'State Representative - Republican', { p: R }],
  [2020, E20P, 'A/jpdemnr.xlsx', 'Judge of Probate - Democrat', { p: D }],
  [2020, E20P, 'A/jprepnr.xlsx', 'Judge of Probate - Republican', { p: R }],
  [2020, E20P, 'A/rpdemnr.xlsx', 'Register of Probate - Democrat', { p: D }],
  [2020, E20P, 'A/rprepnr.xlsx', 'Register of Probate - Republican', { p: R }],
  [2020, E20P, 'A/sherdemnr.xlsx', 'Sheriff - Democrat', { p: D }],
  [2020, E20P, 'A/sherrepnr.xlsx', 'Sheriff - Republican', { p: R }],
  [2020, E20P, 'A/ccdemnr.xlsx', 'County Commissioner - Democrat', { p: D }],
  [2020, E20P, 'A/ccrepnr.xlsx', 'County Commissioner - Republican', { p: R }],
  // sheets PIS and PEN are the Piscataquis and Penobscot county questions voted the same day
  [2020, 'July 14, 2020 Special Referendum Election', 'A/reftab720.xlsx', 'Special Referendum Election - Tabulation of the vote', { kind: 'ref' }],
  [2020, 'March 3, 2020 Presidential Primary Election', 'A/demprim320.xlsx', 'Presidential Primary - Democratic', { p: D, sheets: ['DEM'], summary: 'SUMMARY' }],
  [2020, 'March 3, 2020 Presidential Primary Election', 'A/reppres320.xlsx', 'Presidential Primary - Republican', { p: R, sheets: ['REP'], summary: 'SUMMARY' }],
  [2020, 'March 3, 2020 Special Referendum Election', 'A/ref320.xlsx', 'Special Referendum', { kind: 'ref' }],
  [2020, 'March 3, 2020 Special Election State Representative District 128', 'A/sr128320.xlsx', 'Special Election State Representative District 128 - Tabulation of Votes', { sp: true }],
  // ---- 2021
  [2021, 'November 2, 2021 Referendum Election', 'I/ref1121.xlsx', 'Referendum Election Tabulation of Vote', { kind: 'ref' }],
  [2021, 'November 2, 2021 Special Election State Representative District 86', 'I/sr86_1121.xlsx', 'Special Election State Representative District 86 Tabulation of Votes', { sp: true }],
  [2021, 'March 9, 2021 Special Election State Senate District 14', 'I/ss14result.xlsx', 'Special Election State Senate District 14 Tabulation of Votes', { sp: true }],
  // ---- 2022
  [2022, 'January 11, 2022 Special Election State Representative District 27', 'I/1%2011%2022%20SR%2027%20Results.xlsx', 'Special Election - State Representative, District 27', { sp: true }],
  [2022, E22G, 'I/Rep%20to%20Congress%20Dist%202%20RCV%20results.pdf', 'Rep. to Congress District 2 - Copy of Certified results reported to the Governor for the ranked-choice central count on 11/16/22', { kind: 'rcvpdftext' }],
  [2022, E22G, 'I/CG%202%20First%20Choice%20Results.xlsx', 'Rep. to Congress District 2 - First choice results - unofficial Election Day', { st: 'unofficial', kind: 'check' }],
  [2022, E22G, 'I/Rep%20to%20Congress%20Dist.%201.xlsx', 'Representative to Congress - District 1'],
  [2022, E22G, 'I/Governor.xlsx', 'Governor'],
  [2022, E22G, 'I/State%20Senate.xlsx', 'State Senator'],
  [2022, E22G, 'I/Rep%20to%20the%20Legislature.xlsx', 'Representative to the Legislature'],
  [2022, E22G, 'I/Judge%20of%20Probate.xlsx', 'Judge of Probate'],
  [2022, E22G, 'I/Register%20of%20Probate.xlsx', 'Register of Probate'],
  [2022, E22G, 'I/County%20Treasuer.xlsx', 'County Treasurer'],
  [2022, E22G, 'I/Register%20of%20Deeds.xlsx', 'Register of Deeds'],
  [2022, E22G, 'I/Sheriff.xlsx', 'Sheriff'],
  [2022, E22G, 'I/District%20Attorney.xlsx', 'District Attorney'],
  [2022, E22G, 'I/County%20Commissioner.xlsx', 'County Commissioner'],
  [2022, E22G, 'I/Aroostook%20County%20Finance%20Committee.xlsx', 'Aroostook County Finance Committee'],
  [2022, E22G, 'I/Knox%20County%20Budget%20Committee.xlsx', 'Knox County Budget Committee'],
  [2022, E22P, 'I/govd622.xlsx', 'Governor - Democrat', { p: D }],
  [2022, E22P, 'I/govr622.xlsx', 'Governor - Republican', { p: R }],
  [2022, E22P, 'I/dist1reptocong622.xlsx', 'Representative to Congress - District 1 - Democrat', { p: D }],
  [2022, E22P, 'I/dist1reptocongr622.xlsx', 'Representative to Congress - District 1 - Republican', { p: R }],
  [2022, E22P, 'I/dist2reptocong622.xlsx', 'Representative to Congress - District 2 - Democrat', { p: D }],
  [2022, E22P, 'I/dist2reptocongr622.xlsx', 'Representative to Congress - District 2 - Republican', { p: R }],
  [2022, E22P, 'I/ssd622.xlsx', 'State Senator - Democrat', { p: D }],
  [2022, E22P, 'I/ssr622.xlsx', 'State Senator - Republican', { p: R }],
  [2022, E22P, 'I/replegd622.xlsx', 'State Representative - Democrat', { p: D }],
  [2022, E22P, 'I/greenreptoleg622.xlsx', 'State Representative - Green Independent', { p: G }],
  [2022, E22P, 'I/replegr622.xlsx', 'State Representative - Republican', { p: R }],
  [2022, E22P, 'I/jopd622.xlsx', 'Judge of Probate - Democrat', { p: D }],
  [2022, E22P, 'I/jopr622.xlsx', 'Judge of Probate - Republican', { p: R }],
  [2022, E22P, 'I/ropd622.xlsx', 'Register of Probate - Democrat', { p: D }],
  [2022, E22P, 'I/ropr622.xlsx', 'Register of Probate - Republican', { p: R }],
  [2022, E22P, 'I/ctd622.xlsx', 'County Treasurer - Democrat', { p: D }],
  [2022, E22P, 'I/ctr622.xlsx', 'County Treasurer - Republican', { p: R }],
  [2022, E22P, 'I/rod622.xlsx', 'Register of Deeds - Democrat', { p: D }],
  [2022, E22P, 'I/rodr622.xlsx', 'Register of Deeds - Republican', { p: R }],
  [2022, E22P, 'I/sherd622.xlsx', 'Sheriff - Democrat', { p: D }],
  [2022, E22P, 'I/sherr622.xlsx', 'Sheriff - Republican', { p: R }],
  [2022, E22P, 'I/dad622.xlsx', 'District Attorney - Democrat', { p: D }],
  [2022, E22P, 'I/dar622.xlsx', 'District Attorney - Republican', { p: R }],
  [2022, E22P, 'I/ccd622.xlsx', 'County Commissioner - Democrat', { p: D }],
  [2022, E22P, 'I/ccr622.xlsx', 'County Commissioner - Republican', { p: R }],
  [2022, E22P, 'I/ss16rep622.xls', 'State Senate - District 16 - Republican - Ranked Choice Office 6/16/2022 (RCV summary report)', { p: R, kind: 'rcv' }],
  [2022, 'June 14, 2022 Special Election State Senate District 7', 'I/ss7spc622.xlsx', 'Special Election - State Senate - District 7', { sp: true }],
  // ---- 2023
  [2023, 'November 7, 2023 Referendum Election', 'A/referendum-20election-20nov.xlsx', 'Referendum Election - Tabulation of Votes', { kind: 'ref' }],
  // ---- 2024
  [2024, E24G, 'I/President%20and%20Vice%20President%20FINAL-Corrected%2020241205.xlsx', 'U.S. President by County/Town (FINAL, corrected 12/05/2024)'],
  [2024, E24G, 'I/President%20and%20Vice%20President%20by%20Congressional%20District%202024.xlsx', 'U.S. President by Congressional District', { kind: 'cd' }],
  [2024, E24G, 'I/US%20Senator%20FINAL-Corrected%2020241205.xlsx', 'United States Senator (FINAL, corrected 12/05/2024)'],
  [2024, E24G, 'I/Rep%20to%20Congress%20-%20District%201%20FINAL-Corrected%2020241206.xlsx', 'Representative to Congress District 1 (FINAL, corrected 12/06/2024)'],
  [2024, E24G, 'A/State-20Senator-20FINAL.xlsx', 'State Senator (FINAL)'],
  [2024, E24G, 'A/Rep-20to-20the-20Legislature-20FINAL-20--20Corrected.xlsx', 'Representative to the Legislature (FINAL, corrected)'],
  [2024, E24G, 'A/Judge-20of-20Probate-20FINAL.xlsx', 'Judge of Probate (FINAL)'],
  [2024, E24G, 'A/Register-20of-20Probate-20FINAL.xlsx', 'Register of Probate (FINAL)'],
  [2024, E24G, 'A/County-20Treasurer.xlsx', 'County Treasurer'],
  [2024, E24G, 'A/Register-20of-20Deeds-20FINAL.xlsx', 'Register of Deeds (FINAL)'],
  [2024, E24G, 'A/Sheriff-20FINAL.xlsx', 'Sheriff (FINAL)'],
  [2024, E24G, 'A/County-20Commissioner-20FINAL.xlsx', 'County Commissioner (FINAL)'],
  [2024, E24G, 'A/Nov24-20RCV-20CG2-20Summary-20Report.pdf', 'Rep. to Congress District 2 - Copy of Certified results reported to the Governor for the ranked-choice central count on 11/15/24 (scanned PDF)', { kind: 'rcvpdf', csv: '2024-Nov24 RCV CG2 Summary Report.csv' }],
  [2024, E24G, 'A/Nov24-20CG2-201st-20Choices.xlsx', 'Rep. to Congress District 2 - 1st Choice results reported by the municipalities', { kind: 'check' }],
  [2024, E24R, 'A/State-20Referendum-20FINAL.xlsx', 'State Referendum - Tabulation of Votes (FINAL)', { kind: 'ref' }],
  [2024, E24R, 'A/Somerset-20County-20Referendum-20FINAL.xlsx', 'Somerset County Referendum - Tabulation of Votes (FINAL)', { kind: 'ref', jur: 'Somerset County' }],
  [2024, E24P, 'A/1-20US-20Senate-20Dem-20--20FINAL.xlsx', 'U.S. Senate - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/1-20US-20Senate-20Rep-20--20FINAL.xlsx', 'U.S. Senate - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/2-20Rep-20to-20Congress-20Dist-201-20Dem-20--20FINAL.xlsx', 'U.S. Representative District 1 - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/Green-20Rep-20to-20Congress-20--20FINAL.xlsx', 'U.S. Representative District 1 - Green Independent (FINAL)', { p: G }],
  [2024, E24P, 'A/2-20Rep-20to-20Congress-20Dist-201-20Rep-20-FINAL.xlsx', 'U.S. Representative District 1 - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/3-20Rep-20to-20Congress-20Dist-202-20Dem--20FINAL.xlsx', 'U.S. Representative District 2 - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/3-20Rep-20to-20Congress-20Dist-202-20Rep-20-FINAL.xlsx', 'U.S. Representative District 2 - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/4-20State-20Senate-20Dem-20--20FINAL.xlsx', 'State Senate - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/4-20State-20Senate-20Rep-20--20FINAL.xlsx', 'State Senate - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/5-20Rep-20to-20the-20Legislature-20Dem--20FINAL.xlsx', 'Representative to Legislature - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/5-20Rep-20to-20the-20Legislature-20Rep-20--20FINAL.xlsx', 'Representative to Legislature - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/6-20Judge-20of-20Probate-20Dem-20--20FINAL.xlsx', 'Judge of Probate - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/6-20Judge-20of-20Probate-20Rep-20--20FINAL.xlsx', 'Judge of Probate - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/7-20Register-20of-20Probate-20Dem-20--20FINAL.xlsx', 'Register of Probate - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/7-20Register-20of-20Probate-20Rep-20--20FINAL.xlsx', 'Register of Probate - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/8-20Sheriff-20Dem-20--20FINAL.xlsx', 'Sheriff - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/8-20Sheriff-20Rep-20--20FINAL.xlsx', 'Sheriff - Republican (FINAL)', { p: R }],
  [2024, E24P, 'A/9-20County-20Commissioner-20Dem-20--20FINAL.xlsx', 'County Commissioner - Democratic (FINAL)', { p: D }],
  [2024, E24P, 'A/9-20County-20Commissioner-20Rep-20--20FINAL.xlsx', 'County Commissioner - Republican (FINAL)', { p: R }],
  [2024, E24PP, 'A/DEM-20Presidential-20Primary-203.5.2024.xlsx', 'Presidential Primary - Democratic', { p: D, sheets: ['ROVC DEM 3.5.2024'], summary: 'Summary' }],
  [2024, E24PP, 'A/REP-20Presidential-20Primary-203.5.2024.xlsx', 'Presidential Primary - Republican', { p: R, sheets: ['ROVC REP 3.5.2024'], summary: 'SUMMARY' }],
  // ---- 2025
  [2025, 'November 4, 2025 Referendum Election', 'I/Nov25%20Statewide%20REF%20Tabulation.xlsx', 'State Referendum', { kind: 'ref' }],
  [2025, 'November 4, 2025 Referendum Election', 'I/Nov25%20SOM%20REF%20Tabulation.xlsx', 'Somerset County Referendum', { kind: 'ref', jur: 'Somerset County' }],
  [2025, 'November 4, 2025 Referendum Election', 'I/Nov25%20WAS%20Bond%20Tabulation.xlsx', 'Washington County Referendum', { kind: 'ref', jur: 'Washington County' }],
  [2025, 'February 25, 2025 Special Election State Representative District 24', 'I/SR%2024%20Results.xlsx', 'SE24 February 25, 2025 Results', { sp: true, office: 'State Representative District 24' }],
  // ---- 2026
  [2026, E26G, 'I/US%20Senate%20-%20FINAL.xlsx', 'U.S. Senate (FINAL)'],
  [2026, E26G, 'I/Rep%20to%20Congress%20District%201%20-%20FINAL.xlsx', 'Representative to Congress, District 1 (FINAL)'],
  [2026, E26G, 'I/Governor%20-%20FINAL.xlsx', 'Governor (FINAL)'],
  [2026, E26G, 'I/State%20Senate%20-%20FINAL.xlsx', 'State Senate (FINAL)'],
  [2026, E26G, 'I/Representative%20to%20the%20Legislature%20-%20FINAL.xlsx', 'Representative to the Legislature (FINAL)'],
  [2026, E26G, 'I/Judge%20of%20Probate%20-%20FINAL.xlsx', 'Judge of Probate (FINAL)'],
  [2026, E26G, 'I/Register%20of%20Probate%20-%20FINAL_0.xlsx', 'Register of Probate (FINAL)'],
  [2026, E26G, 'I/County%20Treasurer%20-%20FINAL.xlsx', 'County Treasurer (FINAL)'],
  [2026, E26G, 'I/Register%20of%20Deeds%20-%20FINAL.xlsx', 'Register of Deeds (FINAL)'],
  [2026, E26G, 'I/Sheriff%20-%20FINAL.xlsx', 'Sheriff (FINAL)'],
  [2026, E26G, 'I/District%20Attorney%20-%20FINAL.xlsx', 'District Attorney (FINAL)'],
  [2026, E26G, 'I/County%20Commissioner%20-%20FINAL.xlsx', 'County Commissioner (FINAL)'],
  [2026, E26G, 'I/Aroostook%20County%20Charter%20Commission%20-%20FINAL.xlsx', 'Aroostook County Charter Commission (FINAL)'],
  [2026, E26G, 'I/Knox%20County%20Budget%20Committee%20-%20FINAL.xlsx', 'Knox County Budget Committee (FINAL)'],
  [2026, E26G, 'I/Nov26%20CG2%20RCV%20Summary%20Report%2020261112_0.csv', 'Representative to Congress, District 2 - CG2 RCV Summary Report', { kind: 'rcvcsv' }],
  [2026, E26G, 'I/Rep%20to%20Congress%20District%202.xlsx', 'Representative to Congress, District 2 - CG2 First Choice Votes', { kind: 'check', sheets: ['Final'] }],
  [2026, E26G, 'I/Representative%20to%20Congress%20District%202.xlsx', 'Representative to Congress District 2 (listed with the Cast Vote Records)', { kind: 'check', sheets: ['Final'] }],
  [2026, E26R, 'I/Franklin%20County%20Referendum_0.xlsx', 'Franklin County Referendum - Tabulation of Votes', { kind: 'ref', jur: 'Franklin County' }],
  [2026, E26R, 'I/Penobscot%20County%20Referendum_0.xlsx', 'Penobscot County Referendum - Tabulation of Votes', { kind: 'ref', jur: 'Penobscot County' }],
  [2026, E26R, 'I/Washington%20County%20Referendum_0.xlsx', 'Washington County Referendum - Tabulation of Votes', { kind: 'ref', jur: 'Washington County' }],
  [2026, E26R, 'I/York%20County%20Referendum_0.xlsx', 'York County Referendum - Tabulation of Votes', { kind: 'ref', jur: 'York County' }],
  [2026, E26P, 'I/CG2%20Democratic%20RCV%20Summary%20Report.pdf', 'Jun26 DEM CG2 RCV Summary Report', { p: D, kind: 'rcvpdf', csv: '2026-CG2 Democratic RCV Summary Report.csv', office: 'Representative to Congress, District 2' }],
  [2026, E26P, 'I/Representative%20to%20Congress%20District%202%20-%20Democratic.xlsx', 'Representative to Congress, District 2 - Democratic - RCV Central Count first choice votes', { p: D, kind: 'check' }],
  [2026, E26P, 'I/GOV%20Democratic%20RCV%20Summary%20Report.pdf', 'Jun26 DEM Gov RCV Summary Report', { p: D, kind: 'rcvpdf', csv: '2026-GOV Democratic RCV Summary Report.csv', office: 'Governor' }],
  [2026, E26P, 'I/Governor%20-%20Democratic.xlsx', 'Governor - Democratic - RCV Central Count first choice votes', { p: D, kind: 'check' }],
  [2026, E26P, 'I/GOV%20Republican%20RCV%20Summary%20Reportxlsx.pdf', 'Jun26 REP Gov RCV Summary Report', { p: R, kind: 'rcvpdf', csv: '2026-GOV Republican RCV Summary Report.csv', office: 'Governor' }],
  [2026, E26P, 'I/Governor%20-%20Republican.xlsx', 'Governor - Republican - RCV Central Count first choice votes', { p: R, kind: 'check' }],
  [2026, E26P, 'I/REP%20SS4%20RCV%20Summary%20Report.pdf', 'Jun26 REP SS4 RCV Summary Report', { p: R, kind: 'rcvpdf', csv: '2026-REP SS4 RCV Summary Report.csv', office: 'State Senate District 4' }],
  [2026, E26P, 'I/Senate%20District%204%20-%20Republican.xlsx', 'Senate District 4 - Republican - RCV Central Count first choice votes', { p: R, kind: 'check' }],
  [2026, E26P, 'I/REP%20SR58%20RCV%20Summary%20Report.pdf', 'Jun26 REP SR58 RCV Summary Report', { p: R, kind: 'rcvpdf', csv: '2026-REP SR58 RCV Summary Report.csv', office: 'House District 58' }],
  [2026, E26P, 'I/House%20District%2058%20-%20Republican.xlsx', 'House District 58 - Republican - RCV Central Count first choice votes', { p: R, kind: 'check' }],
  [2026, E26P, 'I/US%20Senate%20DEM%20-%20FINAL.xlsx', 'U.S. Senate - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/US%20Senate%20REP%20-%20FINAL.xlsx', 'U.S. Senate - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Rep%20to%20Congress%20Dist%201%20FINAL.xlsx', 'Representative to Congress, District 1 - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/Rep%20to%20Congress%20Dis%201%20REP%20-%20FINAL.xlsx', 'Representative to Congress, District 1 - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Rep%20to%20Congress%20Dis%202%20REP%20-%20FINAL.xlsx', 'Representative to Congress, District 2 - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/State%20Senate%20DEM%20-%20FINAL.xlsx', 'State Senate - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/State%20Senate%20REP%20-%20FINAL.xlsx', 'State Senate - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Rep%20to%20the%20Legislature%20DEM%20-%20FINAL.xlsx', 'Representative to the Legislature - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/Rep%20to%20Legislature%20Green%20Independent.xlsx', 'Representative to the Legislature - Green Independent', { p: G }],
  [2026, E26P, 'I/Rep%20to%20the%20Legislature%20REP%20-%20FINAL.xlsx', 'Representative to the Legislature - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Judge%20of%20Probate%20DEM%20-%20FINAL.xlsx', 'Judge of Probate - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/Judge%20of%20Probate%20REP%20-%20FINAL.xlsx', 'Judge of Probate - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Register%20of%20Probate%20-%20FINAL.xlsx', 'Register of Probate - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/County%20Treasurer%20DEM%20-%20FINAL.xlsx', 'County Treasurer - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/County%20Treasurer%20REP%20-%20FINAL.xlsx', 'County Treasurer - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Register%20of%20Deeds%20DEM%20-%20FINAL.xlsx', 'Register of Deeds - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/Register%20of%20Deeds%20REP%20-%20FINAL.xlsx', 'Register of Deeds - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/Sheriff%20DEM%20-%20FINAL.xlsx', 'Sheriff - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/Sheriff%20REP%20-%20FINAL.xlsx', 'Sheriff - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/District%20Attorney%20DEM%20-%20FINAL.xlsx', 'District Attorney - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/District%20Attorney%20Rep%20-%20FINAL.xlsx', 'District Attorney - Republican (FINAL)', { p: R }],
  [2026, E26P, 'I/County%20Commissioner%20DEM%20-%20FINAL.xlsx', 'County Commissioner - Democratic (FINAL)', { p: D }],
  [2026, E26P, 'I/County%20Commissioner%20REP%20-%20FINAL.xlsx', 'County Commissioner - Republican (FINAL)', { p: R }],
  // 'SR' = State Representative: the Bureau's own usage, e.g. 'SR 27 Results' listed as 'Special Election - State Representative, District 27'
  [2026, 'June 9, 2026 SR 29 Special Election', 'I/SR%2029%20Results.xlsx', 'SR 29 Special Election Results', { sp: true, office: 'State Representative District 29' }],
  // a PDF of a table (image-like text layer): read from the rendered page and transcribed to RAW/ME/transcribed/
  [2026, 'February 24, 2026 SR 94 Special Election', 'I/SR%2094%20Results.pdf', 'SR 94 Special Election Results', { sp: true, kind: 'pdftable', csv: '2026-SR 94 Results.csv', office: 'Representative to the Legislature District 94' }],
];

// ---------------------------------------------------------------------------------------------------------------
const s = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const isNum = v => typeof v === 'number' || /^-?\d[\d,]*$/.test(s(v));
const PARTY = /democrat|republican|green|libertarian|independent|unenrolled|unenrolld|conservative|alliance|party|non-?partisan|^ind\.?$|^dem$|^rep$/i;
const LABEL = /^(DIST(RICT)?|DIS|DST|CG|AREA|CTY|COUNTY|CITY|TOWN|MUNI\w*|TYP|W-P|OFFICE|WARD-PRECINCT)$/i;
const ROLEOF = { DIST: 'dist', DISTRICT: 'dist', DIS: 'dist', DST: 'dist', CG: 'dist', AREA: 'area', CTY: 'cty', COUNTY: 'cty', CITY: 'cty', TOWN: 'town', MUNI: 'town', MUNICIPALITY: 'town', TYP: 'x', 'W-P': 'prec', OFFICE: 'x', 'WARD-PRECINCT': 'prec' };
const digits = t => { const m = /(\d+)/.exec(t || ''); return m ? String(+m[1]) : null; };
const cgOf = t => { const m = /\bCG ?(\d)\b/i.exec(t || ''); return m ? m[1] : null; };

// office, o and how contests split (level) from the file's label
function officeOf(label, opts) {
  const t = opts.office || label;
  if (opts.kind === 'ref') return { o: 'b', office: opts.jur ? 'COUNTY REFERENDUM' : 'STATE REFERENDUM', level: 'ref' };
  if (/President/i.test(t)) return { o: 'f', office: 'U.S. PRESIDENT', level: opts.kind === 'cd' ? 'cd' : 'state' };
  if (/U\.?\s?S\.? Senat|United States Senator/i.test(t)) return { o: 'f', office: 'U.S. SENATOR', level: 'state' };
  if (/Congress|U\.S\. Representative/i.test(t)) return { o: 'f', office: 'REPRESENTATIVE TO CONGRESS', level: 'cd' };
  if (/Governor/i.test(t)) return { o: 'x', office: 'GOVERNOR', level: 'state' };
  if (/State Senat|Senate District/i.test(t)) return { o: 'u', office: 'STATE SENATOR', level: 'leg' };
  if (/Legislature|State Representative|House District/i.test(t)) return { o: 'l', office: 'REPRESENTATIVE TO THE LEGISLATURE', level: 'leg' };
  if (/Judge of Probate/i.test(t)) return { o: 'c', office: 'JUDGE OF PROBATE', level: 'county' };
  if (/Register of Probate/i.test(t)) return { o: 'k', office: 'REGISTER OF PROBATE', level: 'county' };
  if (/County Treasurer/i.test(t)) return { o: 'k', office: 'COUNTY TREASURER', level: 'county' };
  if (/Register of Deeds/i.test(t)) return { o: 'k', office: 'REGISTER OF DEEDS', level: 'county' };
  if (/Sheriff/i.test(t)) return { o: 'k', office: 'SHERIFF', level: 'county' };
  if (/District Attorney/i.test(t)) return { o: 'k', office: 'DISTRICT ATTORNEY', level: 'da' };
  if (/County Commissioner/i.test(t)) return { o: 'k', office: 'COUNTY COMMISSIONER', level: 'county' };
  if (/Aroostook County Finance/i.test(t)) return { o: 'k', office: 'COUNTY FINANCE COMMITTEE', level: 'county' };
  if (/Knox County Budget/i.test(t)) return { o: 'k', office: 'COUNTY BUDGET COMMITTEE', level: 'county' };
  if (/Charter Commission/i.test(t)) return { o: 'k', office: 'COUNTY CHARTER COMMISSION', level: 'county' };
  throw new Error('no office for ' + label);
}

// a sheet -> blocks: { cols, lab (label-column roles), recs: [{ t: 'data'|'total', cells }] }
function blocksOf(rows, where) {
  const blocks = []; let hdr = [], cur = null, prev = null;
  for (const r of rows) {
    const cells = r.map(s);
    if (!cells.some(Boolean)) continue;
    const nums = cells.map((v, i) => (isNum(r[i]) ? i : -1)).filter(i => i > 0);
    const filled = cells.filter(Boolean);
    if (!nums.length && filled.length === 1 && /^\*|^note/i.test(filled[0])) { footnotes.push(where + ': ' + filled[0]); continue; }   // the file's own footnote
    if (!nums.length) { if (cur) { prev = cur; cur = null; } hdr.push(cells); continue; }
    if (!cur) { cur = makeBlock(hdr.length ? hdr : null, prev, where); blocks.push(cur); hdr = []; }
    const labs = cells.slice(0, cur.c0);
    if (labs.some(x => x === '%')) continue;                                   // percentage rows
    const tot = !labs.some(Boolean) || labs.some(x => /tot+al/i.test(x));       // one file spells it "Tottal"
    cur.recs.push({ t: tot ? 'total' : 'data', cells, raw: r });
  }
  return blocks;
}
function makeBlock(hdr, prev, where) {
  if (!hdr) { if (!prev) throw new Error(where + ': numbers before any header'); return { ...prev, recs: [] }; }
  const width = Math.max(...hdr.map(r => r.length));
  const texts = c => hdr.map(r => s(r[c])).filter(x => x && !/^VOTES\d+$/i.test(x));
  let c0 = -1; const lab = [];
  for (let c = 0; c < width; c++) {
    const t = texts(c), l = t.find(x => LABEL.test(x)), other = t.filter(x => !LABEL.test(x));
    if (other.length && !l) { c0 = c; break; }                // a column headed DIST / CTY / TOWN ... is a label column
    lab.push(l ? ROLEOF[l.toUpperCase().replace(/^MUNI.*/, 'MUNI')] || 'x' : null);
  }
  if (c0 < 0) throw new Error(where + ': no vote columns in header ' + JSON.stringify(hdr));
  // unnamed label columns: inferred from how many there are
  if (lab.every(x => !x)) { const k = lab.length; const inf = { 1: ['town'], 2: ['cty', 'town'], 3: ['dist', 'cty', 'town'], 4: ['dist', 'area', 'cty', 'town'] }[k]; if (!inf) throw new Error(where + ': ' + k + ' unnamed label columns'); inf.forEach((x, i) => (lab[i] = x)); }
  const cols = []; let q = null;
  for (let c = c0; c < width; c++) {
    const t = texts(c); if (!t.length) continue;
    const qt = t.find(x => /^(question|q\d)/i.test(x)); if (qt) q = qt;            // a ballot question spans YES/NO/BLANK
    if (t.some(x => /^blanks?\b/i.test(x))) cols.push({ c, role: 'blank', name: 'BLANK', q: t.some(x => /^(TBC|TOTAL)/i.test(x)) ? null : q });
    else if (t.some(x => /^(TBC|TOTAL VOTES CAST|TOTAL BALLOTS CAST|TBC by Town)$/i.test(x))) cols.push({ c, role: 'total', name: t.find(x => /^(TBC|TOTAL)/i.test(x)) });
    else if (t.some(x => /^others?\b/i.test(x))) cols.push({ c, role: 'writein', name: 'Others' });
    else if (t.some(x => /^(YES|NO)$/i.test(x))) cols.push({ c, role: 'cand', name: t.find(x => /^(YES|NO)$/i.test(x)).toUpperCase(), q });
    else cols.push({ c, role: 'cand', name: t[0], party: t.slice(1).find(x => PARTY.test(x)) || '' });
  }
  return { c0, lab, cols, recs: [] };
}

// ---------------------------------------------------------------------------------------------------------------
const b = builder(st), checks = [], sources = {}, notes = [];
const rcvRound1 = new Map();        // contest key -> { cand: Map(name -> votes), w, label } from RCV reports
const firstChoice = [];             // municipal first-choice sums to compare with the RCV reports
const countyName = {};              // county code -> name, read from the files' own "<Name> County Totals" rows
const footnotes = [];               // footnotes printed inside the workbooks
const uocavaRows = [];              // "UOCAVA Totals" rows read as the UOCAVA vote (no UOCAVA rows above them)
const chk = (what, ours, official) => checks.push({ what, ours, official });
const ckey = (y, el, office, d, p) => [y, el, office, d, p].join('|');

function importSheet(y, el, label, opts, src, sheetName, rows, sink) {
  const { o, office, level } = officeOf(label, opts);
  const where = `${y} ${label}${sheetName ? ' [' + sheetName + ']' : ''}`;
  const blocks = blocksOf(rows, where);
  const lbl = opts.office || label;
  const fixedD = level === 'cd' ? (digits(/District\s*\d/i.test(lbl) ? lbl : '') || digits(sheetName)) : level === 'leg' ? digits(lbl.replace(/\d{4}/g, '')) : null;
  const cum = new Map();                 // contest -> column name -> sum (across blocks)
  const seen = [];                       // every data row: contest, district, county, values
  let lastKey = null, lastGeo = null;
  const out = [];
  for (const blk of blocks) {
    const at = role => blk.lab.indexOf(role);
    let part = new Map();
    const geo = cells => {
      const g = {}; blk.lab.forEach((r, i) => { if (r && cells[i]) g[r] = cells[i]; });
      return g;
    };
    const keyOf = g => {
      let d = null, jur = null;
      if (level === 'leg' || level === 'cd' || level === 'da') d = g.dist ? digits(g.dist) || g.dist : fixedD;
      if (level === 'county') { jur = g.cty || (lastGeo && lastGeo.jur) || null; d = [g.dist, g.area].filter(Boolean).join(' ') || null; }
      if (level === 'county' && !jur) jur = /^(\w+) County/i.exec(label) ? /^(\w+) County/i.exec(label)[1] + ' County' : null;
      return { d, jur };
    };
    const recs = blk.recs;
    for (let i = 0; i < recs.length; i++) {
      const { cells } = recs[i]; let t = recs[i].t;
      const vals = blk.cols.map(x => (cells[x.c] === '' ? null : num(cells[x.c])));
      const lab = blk.lab.map((r, j) => cells[j]).filter(Boolean).join(' ');
      if (t === 'total' && vals.some(v => v != null && !Number.isInteger(v))) continue;      // an unlabelled percentage row
      // a "UOCAVA Totals" row with no UOCAVA rows above it is the UOCAVA vote itself
      const uoData = t === 'total' && /uocava/i.test(lab) && !/grand|statewide|state total|includes/i.test(lab) && !part.size;
      if (uoData) { t = 'data'; uocavaRows.push(`${where}: ${lab}`); }
      if (t === 'data') {
        const g = uoData ? { town: 'UOCAVA', dist: cgOf(lab) } : geo(cells);
        let { d, jur } = keyOf(g);
        if (/UOCAVA/i.test(g.town || cells.join(' ')) || (!g.town && !g.cty)) { if (lastGeo) { if (!jur) jur = lastGeo.jur; if (d == null && level !== 'state' && level !== 'ref') d = lastGeo.d; } }
        if ((level === 'leg' || level === 'cd') && d == null) throw new Error(where + ': no district for ' + JSON.stringify(cells));
        if (level === 'county' && !jur) throw new Error(where + ': no county for ' + JSON.stringify(cells));
        lastGeo = { d, jur };
        const k = [d, jur].join('|'); lastKey = k;
        if (!cum.has(k)) cum.set(k, new Map());
        const rowm = new Map(); seen.push({ k, dist: digits(g.dist) || cgOf(lab), cty: g.cty || null, m: rowm });
        blk.cols.forEach((x, j) => {
          const v = vals[j] == null ? 0 : vals[j];
          if (!(v >= 0)) throw new Error(`${where}: bad cell '${cells[x.c]}' in ${JSON.stringify(cells)}`);
          const key = (x.q || '') + '|' + x.name + '|' + x.role;
          part.set(key, (part.get(key) || 0) + v); cum.get(k).set(key, (cum.get(k).get(key) || 0) + v);
          rowm.set(key, v);
          if (x.role === 'cand' || x.role === 'writein') {
            const dd = level === 'ref' ? x.q : d;
            out.push({ d: dd, jur: opts.jur || jur, name: x.name, party: x.party, votes: v, writein: x.role === 'writein' });
          }
        });
        // a contest whose ballot had no candidates (BLANK only) still ships
        if (!blk.cols.some(x => x.role === 'cand' || x.role === 'writein')) out.push({ d, jur: opts.jur || jur, empty: true });
        continue;
      }
      // a stated total row
      const next = recs.slice(i + 1).find(x => x.t === 'total' || x.t === 'data');
      const m = /^(\w+) County Totals?:?$/i.exec(lab);
      if (m && lastGeo && lastGeo.jur && /^[A-Z]{3}$/.test(lastGeo.jur)) countyName[lastGeo.jur] = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() + ' County';
      // what the stated total covers: rows since the last total, one congressional district, one county (recap
      // rows after the detail), or the whole contest
      const sumOf = f => { const a = new Map(); for (const r of seen) if (r.k === lastKey && f(r)) for (const [kk, v] of r.m) a.set(kk, (a.get(kk) || 0) + v); return a; };
      const cgN = /\b(?:cg|district|dist\.?)\s*(\d)\b/i.exec(lab), ctyCode = blk.lab.map((r, j) => (r === 'cty' ? cells[j] : '')).find(x => /^[A-Z]{3}$/.test(x));
      let ref;
      const distCode = digits(blk.lab.map((r, j) => (r === 'dist' ? cells[j] : '')).find(Boolean));
      if (/grand|statewide|state total/i.test(lab)) ref = cum.get(lastKey);
      else if (/uocava/i.test(lab)) ref = part;
      else if (/county|\bcty\b|^[A-Z]{3} total/i.test(lab)) ref = !part.size && ctyCode ? sumOf(r => r.cty === ctyCode && (!distCode || r.dist === distCode)) : part;
      else if (cgN && (level === 'state' || level === 'ref')) ref = sumOf(r => r.dist === cgN[1]);
      else if (cgN) ref = cum.get(lastKey);
      else if (/final|--/.test(lab) || !next) ref = cum.get(lastKey);
      else ref = part;
      if (!ref) throw new Error(where + ': total row before data ' + JSON.stringify(cells));
      const ctx = level === 'ref' ? '' : lastGeo && (lastGeo.d || lastGeo.jur) ? ` ${[lastGeo.jur, lastGeo.d ? 'district ' + lastGeo.d : ''].filter(Boolean).join(' ')}` : '';
      const desc = `${y} ${el} ${label}${sheetName && blocks.length && !/^Sheet/.test(sheetName) ? ' [' + sheetName + ']' : ''}${ctx} ${lab || 'total row'}`;
      let votesSum = new Map(), tbc = new Map();
      blk.cols.forEach((x, j) => {
        const key = (x.q || '') + '|' + x.name + '|' + x.role;
        chk(`${desc}: ${x.q ? x.q + ' ' : ''}${x.role === 'total' ? x.name + ' column' : x.name}: sum of rows vs stated total`, ref.get(key) || 0, vals[j]);
        if (x.role === 'total') tbc.set(x.name, vals[j]);
        else votesSum.set(x.q || '', (votesSum.get(x.q || '') || 0) + (ref.get(key) || 0));
      });
      // ballots: candidates + Others + BLANK against the stated ballots-cast total (single-seat contests / each question)
      const T = [...tbc.values()][0];
      if (tbc.size) for (const [q, v] of votesSum) chk(`${desc}: ${q ? q + ' ' : ''}votes + BLANK (sum of rows) vs stated ${[...tbc.keys()][0]}`, v, T);
      part = new Map();
    }
  }
  return { o, office, level, out };
}

function importFile([y, el, p, label, opts = {}]) {
  const u = url(p), src = { url: u, label };
  const st8 = opts.st || 'official';
  (sources[y] ||= []).push({ label: label + (st8 === 'unofficial' ? ' (unofficial)' : ''), url: u });
  const f = get(st, u, rawName(y, p));
  const primary = opts.p || null;
  const add = (o, office, r) => {
    if (r.empty) { b.add({ y, el, status: st8, o, office, d: r.d, jur: r.jur, sp: !!opts.sp, primary, name: 'none', votes: 0, writein: true, src }); return; }
    b.add({ y, el, status: st8, o, office, d: r.d, jur: r.jur, sp: !!opts.sp, primary, name: r.name, party: r.party, votes: r.votes, writein: r.writein, src });
  };
  if (opts.kind === 'rcv' || opts.kind === 'rcvcsv' || opts.kind === 'rcvpdf' || opts.kind === 'rcvpdftext') return importRcv(y, el, label, opts, f, src, st8, primary);
  if (opts.kind === 'pdftable') {
    const t = path.join(RAW, st, 'transcribed', opts.csv);
    sources[y].push({ label: label + ' - transcribed from the PDF page image', url: 'transcribed/' + opts.csv });
    const rows = csv(text(t)).filter(r => r.some(Boolean));
    const hdr = rows[0].slice(2).map(h => h.split('|'));
    const { o, office } = officeOf(label, opts);
    const d = digits((opts.office || label).replace(/\d{4}/g, ''));
    const sums = hdr.map(() => 0);
    for (const r of rows.slice(1)) {
      const v = r.slice(2).map(num);
      if (/^totals?$/i.test(r[1])) { hdr.forEach((h, j) => chk(`${y} ${el} ${label} (transcribed, page ${r[0]}) ${h[0]}: sum of rows vs stated Totals`, sums[j], v[j])); continue; }
      hdr.forEach((h, j) => { sums[j] += v[j]; if (!/^blank$|total/i.test(h[0])) add(o, office, { d, name: h[0], party: h[2], votes: v[j] }); });
    }
    const T = sums[hdr.length - 1]; chk(`${y} ${el} ${label} (transcribed): candidates + Blank vs Total Ballots Cast`, sums.slice(0, -1).reduce((a, c) => a + c, 0), T);
    notes.push({ y, text: `Read from the scanned ${label} (${decodeURIComponent(p.split('/').pop())}): the PDF's text layer is out of order, so the figures were transcribed from the rendered page into transcribed/${opts.csv}.` });
    return;
  }
  const wb = xlsx(f);
  const names = (opts.sheets || Object.keys(wb)).filter(n => wb[n] && wb[n].some(r => r.some(v => s(v))));
  for (const n of names) {
    const res = importSheet(y, el, label, opts, src, names.length > 1 || opts.sheets ? n : null, wb[n]);
    if (opts.kind === 'check') {
      const tot = new Map(); let w = 0;
      for (const r of res.out) { if (r.empty) continue; if (r.writein) w += r.votes; else tot.set(r.name, (tot.get(r.name) || 0) + r.votes); }
      firstChoice.push({ y, el, office: res.office, d: res.out.find(r => r.d) ? res.out.find(r => r.d).d : null, primary, tot, w, label: label + (opts.sheets ? ' [' + n + ']' : '') });
      continue;
    }
    // a county question sheet (PIS / PEN) inside the statewide referendum workbook
    const cq = opts.kind === 'ref' && /^[A-Z]{3}$/.test(n) && !opts.jur;
    for (const r of res.out) add(res.o, cq ? 'COUNTY REFERENDUM' : res.office, cq ? { ...r, jur: n } : r);
  }
  if (opts.summary) {
    // stated CG and statewide totals on the summary sheet, against the CG column of the detail sheet
    const det = blocksOf(wb[opts.sheets[0]], label);
    const byCg = new Map(); let cols = null;
    for (const blk of det) { cols = blk.cols; for (const rec of blk.recs) if (rec.t === 'data') { const cg = digits(rec.cells[blk.lab.indexOf('dist')]) || cgOf(rec.cells.slice(0, blk.c0).join(' ')) || 'UOCAVA'; const a = byCg.get(cg) || blk.cols.map(() => 0); blk.cols.forEach((x, j) => (a[j] += num(rec.cells[x.c]) || 0)); byCg.set(cg, a); } }
    for (const blk of blocksOf(wb[opts.summary], label + ' summary')) for (const rec of blk.recs) {
      const lab = rec.cells.slice(0, blk.c0).filter(Boolean).join(' ') || rec.cells.find(Boolean);
      const cg = /CG ?(\d)/i.exec(lab);
      const ours = cg ? byCg.get(cg[1]) : [...byCg.values()].reduce((a, v) => a.map((x, j) => x + v[j]), cols.map(() => 0));
      blk.cols.forEach(x => { const j = cols.findIndex(z => z.name === x.name); chk(`${y} ${el} ${label} [${opts.summary}] ${lab} ${x.name}: sum of municipalities vs stated total`, j < 0 ? null : ours[j], num(rec.cells[x.c])); });
    }
  }
}

// RCV summary reports: round 1 = first choices (imported); the remaining rounds go in a note
function importRcv(y, el, label, opts, f, src, st8, primary) {
  const { o, office, level } = officeOf(label, opts);
  const d = level === 'state' ? null : digits((opts.office || label).replace(/\d+\/\d+\/\d+|\d{4}/g, '').replace(/^.*?(District|Senate|House)\s*/i, ''));
  let rounds = [], cands = [], other = {};   // cands: [{ name, v: [round votes] }], other: { label: [round values] }
  let doc = decodeURIComponent(f.split(/[\\/]/).pop());
  if (opts.kind === 'rcv') {
    const rows = Object.values(xlsx(f))[0].map(r => r.map(s));
    const hi = rows.findIndex(r => r[0] === 'Candidate Names');
    const vcols = rows[hi].map((x, i) => (x === 'Votes' ? i : -1)).filter(i => i >= 0);
    for (const r of rows.slice(hi + 1)) {
      if (!r[0] || /^Ballot Exhausted$/i.test(r[0])) continue;
      if (/^Generated|^Total =|^Winning Threshold =|^"\*"/i.test(r[0])) break;
      const v = vcols.map(i => (r[i] === '' ? null : num(r[i])));
      if (/^(By |Continuing|TOTAL|Winning threshold)/i.test(r[0])) other[r[0]] = v; else cands.push({ name: r[0], v });
    }
  } else if (opts.kind === 'rcvpdftext') {
    const lines = pdf(f).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const hi = lines.findIndex(x => /^Candidate Names/.test(x));
    for (const x of lines.slice(hi + 1)) {
      if (/^Generated/.test(x)) break;
      const m = /^(.*?)\s{2,}(.*)$/.exec(x); if (!m || /^Ballot Exhausted$/.test(m[1].trim())) continue;
      const nums = m[2].split(/\s+/).filter(t => /^-?\d+$/.test(t)).map(Number);
      const name = m[1].trim();
      // candidate rows: votes, percent, transfer, votes, percent, transfer; other rows: votes, transfer, votes
      const v = /%/.test(m[2]) ? [nums[0], nums[2]] : [nums[0], nums[2]];
      if (/^(By |Continuing|TOTAL|Winning threshold)/i.test(name)) other[name] = /threshold/i.test(name) ? [nums[0], nums[1]] : v; else cands.push({ name, v });
    }
  } else if (opts.kind === 'rcvcsv') {
    const rows = csv(text(f)).map(r => r.map(s));
    const hi = rows.findIndex(r => r[0] === 'Rounds');
    const vcols = rows[hi].map((x, i) => (/Round \d+ Votes/.test(x) ? i : -1)).filter(i => i >= 0);
    for (const r of rows.slice(hi + 1)) {
      if (!r[0] || /^(Eliminated|Elected)$/.test(r[0])) continue;
      const v = vcols.map(i => (r[i] === '' ? null : num(r[i])));
      if (/^(Active Ballots|Current Round Threshold|Inactive Ballots)/.test(r[0])) other[r[0]] = v; else cands.push({ name: r[0], v });
    }
    for (const r of rows.slice(0, hi)) if (/^(Total Number of Ballots|Number of Undervotes|Winner|Final Threshold)/.test(r[0])) other[r[0]] = [num(r[1]) >= 0 ? num(r[1]) : r[1]];
  } else {           // rcvpdf: transcribed CSV
    const t = path.join(RAW, st, 'transcribed', opts.csv);
    sources[y].push({ label: label + ' - transcribed from the page image', url: 'transcribed/' + opts.csv });
    for (const r of csv(text(t)).slice(1).filter(r => r.some(Boolean))) {
      const [, line, rnd, v] = r;
      if (!rnd) { other[line] = [v]; continue; }
      const tgt = /^(Exhausted Ballots|Ballots Exhausted|Continuing Ballots|TOTAL|Winning threshold)$/i.test(line) ? (other[line] ||= []) : ((cands.find(c => c.name === line) || (cands.push({ name: line, v: [] }), cands[cands.length - 1])).v);
      tgt[+rnd - 1] = num(v);
    }
    notes.push({ y, text: `Read from the scanned ${label} (${doc}): round figures transcribed from the rendered page into transcribed/${opts.csv}.` });
  }
  const nR = Math.max(...cands.map(c => c.v.length));
  const k = ckey(y, el, office, d, primary);
  const r1 = new Map(); let w = 0;
  for (const c of cands) {
    if (/^write-?in$/i.test(c.name)) { w += c.v[0]; b.add({ y, el, status: st8, o, office, d, primary, name: 'Write-in', votes: c.v[0], writein: true, src }); }
    else { r1.set(c.name, c.v[0]); b.add({ y, el, status: st8, o, office, d, primary, name: c.name, votes: c.v[0], src }); }
  }
  rcvRound1.set(k, { r1, w, label });
  // the report's own arithmetic, round by round
  const sumR = i => cands.reduce((a, c) => a + (c.v[i] || 0), 0);
  for (let i = 0; i < nR; i++) {
    const cont = other['Continuing Ballots'] || other['Active Ballots'];
    if (cont && cont[i] != null) chk(`${y} ${el} ${label} round ${i + 1}: candidates + write-in vs stated ${other['Continuing Ballots'] ? 'Continuing' : 'Active'} Ballots`, sumR(i), cont[i]);
    const ex = other['Exhausted Ballots'] || other['Ballots Exhausted'];
    if (!cont && ex) chk(`${y} ${el} ${label} round ${i + 1}: candidates + exhausted vs round 1 candidates + exhausted`, sumR(i) + (ex[i] || 0), sumR(0) + (ex[0] || 0));
    if (other.TOTAL && other.TOTAL[i] != null) {
      const parts = ['By Overvotes', 'By Undervotes', 'By Exhausted Choices', 'Ballots Exhausted'].filter(x => other[x]).reduce((a, x) => a + (other[x][i] || 0), 0);
      chk(`${y} ${el} ${label} round ${i + 1}: exhausted + continuing vs stated TOTAL`, parts + (other['Continuing Ballots'] ? other['Continuing Ballots'][i] : 0), other.TOTAL[i]);
    }
  }
  if (other['Total Number of Ballots']) chk(`${y} ${el} ${label} round 1: active + inactive ballots vs stated Total Number of Ballots`, other['Active Ballots'][0] + other['Inactive Ballots Total'][0] + (other['Number of Undervotes (No Rankings)'] ? other['Number of Undervotes (No Rankings)'][0] : 0), other['Total Number of Ballots'][0]);
  if (nR > 1) {
    const fin = cands.filter(c => c.v[nR - 1] > 0).map(c => `${c.name} ${c.v[nR - 1]}`).join(', ');
    notes.push({ y, text: `${y} ${el}, ${office}${d ? ' District ' + d : ''}${primary ? ' (' + primary + ' primary)' : ''}: ranked-choice tabulation per ${label}. Round 1 (first choices, shown here): ${cands.map(c => `${c.name} ${c.v[0]}`).join(', ')}. Final round ${nR}: ${fin}.` });
  } else notes.push({ y, text: `${y} ${el}, ${office}${d ? ' District ' + d : ''}: ranked-choice contest decided in round 1 per ${label}.` });
}

for (const F of FILES) importFile(F);

// municipal first-choice files against the RCV report's round 1
for (const fc of firstChoice) {
  const k = ckey(fc.y, fc.el, fc.office, fc.d, fc.primary), r = rcvRound1.get(k);
  if (!r) throw new Error('no RCV report for first-choice file ' + fc.label + ' ' + k);
  const diffs = [];
  for (const [n, v] of fc.tot) { const off = r.r1.get(n); chk(`${fc.y} ${fc.el} ${fc.label}: ${n} vs round 1 of ${r.label}`, v, off == null ? null : off); if (off !== v) diffs.push(`${n} ${v} vs ${off == null ? 'not listed' : off}`); }
  if (diffs.length) notes.push({ y: fc.y, text: `${fc.office}${fc.d ? ' District ' + fc.d : ''}${fc.primary ? ' (' + fc.primary + ' primary)' : ''}: "${fc.label}" gives different first-choice figures from "${r.label}" (round 1, imported): ${diffs.join('; ')}${fc.w ? `; Others/write-in ${fc.w} vs ${r.w}` : ''}.` });
}

notes.push({ y: 2018, text: 'June 12, 2018 Democratic primary, Representative to the Legislature District 42: the workbook staterepd.xlsx has two sheets. Sheet "Sheet1" lists Collings, Benjamin T. 547, Fournier, April D. 150, BLANK 739, Total Ballots Cast 1436; sheet "NO FOURNIER" lists Collings, Benjamin T. 547, BLANK 889, Total Ballots Cast 1436. The "NO FOURNIER" sheet (the later copy, which also carries a Total row for every district) is imported.' });

for (const f of new Set(footnotes)) notes.push({ y: +f.slice(0, 4), text: 'Footnote printed in the workbook (' + f.slice(5) + ')' });

const contests = b.contests().map(c => (c.jur && countyName[c.jur] ? { ...c, jur: countyName[c.jur] } : c))
  .map(c => (c.c.length === 1 && c.c[0][0] === 'NONE' && c.c[0][2] === 0 ? { ...c, c: [] } : c));
write(st, { authority: 'Maine Secretary of State, Bureau of Corporations, Elections and Commissions', sources, contests, checks, notes });
