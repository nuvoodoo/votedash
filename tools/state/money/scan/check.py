# Validate a transcription file and (re)compute its sums against the printed totals.
# python -I check.py <transcription.json>  -> rewrites the file's "sums" list; prints a one-line result as JSON.
# Schema (every amount a number in dollars, or null when the page prints none / it is unreadable):
# { doc, state, pdf, pages: [{page, kind}],
#   header: {filer, candidate, office, report, period_from, period_to, filed, amended},
#   summary: [{line, label, amount, cumulative}],          # every line of the summary/cover page as printed
#   begin, income, expenses, end,                          # the form's stated beginning balance, total receipts, total
#                                                          # expenditures, ending balance (null when the form has none)
#   tables: [{label, dir, total_printed, items: [{page, date, name, address, employer, occupation, description, amount, aggregate, note}]}],
#   unreadable: [{page, what}], notes: [str], sums: [...] }
import sys, json
f = sys.argv[1]
d = json.load(open(f, encoding='utf-8'))
need = ['doc', 'state', 'pages', 'header', 'summary', 'tables', 'unreadable', 'notes']
missing = [k for k in need if k not in d]
if missing:
    print(json.dumps({'file': f, 'error': 'missing keys', 'keys': missing})); sys.exit(1)
bad = []
for t in d['tables']:
    if t.get('dir') not in ('in', 'out', 'note'): bad.append('table %r dir' % t.get('label'))
    for i, it in enumerate(t.get('items', [])):
        a = it.get('amount')
        if a is not None and not isinstance(a, (int, float)): bad.append('table %r item %d amount %r' % (t.get('label'), i, a))
for s in d['summary']:
    for k in ('amount', 'cumulative'):
        v = s.get(k)
        if v is not None and not isinstance(v, (int, float)): bad.append('summary line %r %s %r' % (s.get('line'), k, v))
if bad:
    print(json.dumps({'file': f, 'error': 'bad values', 'bad': bad[:20]})); sys.exit(1)
sums = []
for t in d['tables']:
    ours = round(sum(it['amount'] for it in t.get('items', []) if it.get('amount') is not None), 2)
    p = t.get('total_printed')
    if p is not None:
        sums.append({'what': '%s: items transcribed vs the printed total' % t['label'], 'ours': ours, 'printed': p, 'ok': abs(ours - p) < 0.005})
b, i_, e, n = d.get('begin'), d.get('income'), d.get('expenses'), d.get('end')
if None not in (b, i_, e, n):
    ours = round(b + i_ - e, 2)
    sums.append({'what': 'beginning balance + income - expenses vs the stated ending balance', 'ours': ours, 'printed': n, 'ok': abs(ours - n) < 0.005})
d['sums'] = sums
json.dump(d, open(f, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
items = sum(len(t.get('items', [])) for t in d['tables'])
print(json.dumps({'file': f, 'ok': True, 'pages': len(d['pages']), 'items': items, 'sums': len(sums), 'failed': [s for s in sums if not s['ok']], 'unreadable': len(d['unreadable'])}))
