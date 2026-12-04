# Governor job approval by state and year from the CES cumulative file (weighted direct estimates).
# Download cumulative_2006-2025.feather from Harvard Dataverse doi:10.7910/DVN/II2DB6, then:
#   python tools/state/approval.py cum.feather server/congress/data/state-approval.json
# Keeps state-years with at least 50 respondents and a margin of error of 10 points or less.
import sys, json, math
import pyarrow.feather as f
d = f.read_table(sys.argv[1], columns=['year', 'weight', 'st', 'approval_gov', 'gov_current']).to_pandas()
d = d[d.year >= 2019]
print(d.approval_gov.astype(str).value_counts().to_dict())
d = d[d.approval_gov.notna() & d.weight.notna() & d.gov_current.notna()]
# codes per the CES cumulative guide: 1 strongly approve, 2 approve / somewhat approve, 3 disapprove / somewhat
# disapprove, 4 strongly disapprove, 5 never heard / not sure
a = d.approval_gov.astype(float)
d['ap'] = a.isin([1, 2])
d['dis'] = a.isin([3, 4])
out = {}
for (yr, st, gov), g in d.groupby(['year', 'st', 'gov_current'], observed=True):
    w = g.weight.astype(float)
    W = w.sum()
    if W <= 0 or len(g) < 50:
        continue
    neff = W * W / (w * w).sum()
    ap, di = (w * g.ap).sum() / W, (w * g.dis).sum() / W
    moe = 1.96 * math.sqrt(max(ap * (1 - ap), di * (1 - di)) / neff) * 100
    if moe > 10:
        continue
    out.setdefault(str(st), []).append(dict(year=int(yr), gov=str(gov), approve=round(ap * 100), disapprove=round(di * 100), unsure=max(0, 100 - round(ap * 100) - round(di * 100)), n=int(len(g)), moe=round(moe)))
for v in out.values():
    v.sort(key=lambda r: -r['year'])
json.dump({'source': 'Cooperative Election Study, cumulative file 2006-2025 (Harvard Dataverse doi:10.7910/DVN/II2DB6)', 'states': out}, open(sys.argv[2], 'w'), separators=(',', ':'))
print(len(out), 'states', out.get('MA', [])[:3])
