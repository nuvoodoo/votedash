# Merge the page-range transcriptions of one long report into a single transcription file.
# python -I merge.py <transcribed dir> <doc>   reads <doc>.p<first>-<last>.json parts (in page order), writes <doc>.json.
# Tables continuing across parts (same label, same direction) are joined in page order; a table's printed total is kept
# from the part that prints it. Header fields and summary lines come from the first part that has them.
import sys, os, re, json
d, doc = sys.argv[1], sys.argv[2]
parts = sorted([f for f in os.listdir(d) if re.fullmatch(re.escape(doc) + r'\.p(\d+)-(\d+)\.json', f)], key=lambda f: int(re.search(r'\.p(\d+)-', f).group(1)))
if not parts:
    print(json.dumps({'doc': doc, 'error': 'no parts'})); sys.exit(1)
out = None
for f in parts:
    p = json.load(open(os.path.join(d, f), encoding='utf-8'))
    if out is None:
        out = {k: p.get(k) for k in ('doc', 'state', 'pdf')}
        out.update(pages=[], header={}, summary=[], begin=None, income=None, expenses=None, end=None, tables=[], unreadable=[], notes=[])
    out['pages'] += p.get('pages', [])
    for k, v in (p.get('header') or {}).items():
        if v not in (None, '', False) and out['header'].get(k) in (None, '', False): out['header'][k] = v
        out['header'].setdefault(k, v)
    if p.get('summary') and not out['summary']: out['summary'] = p['summary']
    for k in ('begin', 'income', 'expenses', 'end'):
        if out[k] is None and p.get(k) is not None: out[k] = p[k]
    # only a table from an EARLIER part can continue here (tables within one part stay as that part's agent made them),
    # and only the earlier part's last table or one with no printed total yet
    earlier, last = list(out['tables']), (out['tables'][-1] if out['tables'] else None)
    for t in p.get('tables', []):
        same = next((x for x in reversed(earlier) if x['label'].strip().lower() == t['label'].strip().lower() and x['dir'] == t['dir']), None)
        if same is not None and (same is last or same['total_printed'] is None):
            earlier.remove(same)
            same['items'] += t.get('items', [])
            if t.get('total_printed') is not None: same['total_printed'] = t['total_printed']
        else:
            out['tables'].append({'label': t['label'], 'dir': t['dir'], 'total_printed': t.get('total_printed'), 'items': list(t.get('items', []))})
    out['unreadable'] += p.get('unreadable', [])
    out['notes'] += ['pages %s: %s' % (re.search(r'\.p(\d+-\d+)\.json', f).group(1), n) for n in p.get('notes', [])]
out['notes'].append('Transcribed in page ranges: ' + ', '.join(re.search(r'\.p(\d+-\d+)\.json', f).group(1) for f in parts))
json.dump(out, open(os.path.join(d, doc + '.json'), 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
print(json.dumps({'doc': doc, 'parts': len(parts), 'pages': len(out['pages']), 'tables': len(out['tables'])}))
