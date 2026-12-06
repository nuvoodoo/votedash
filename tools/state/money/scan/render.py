# Render a scanned report PDF to page images for transcription.
# python -I render.py <pdf> <outdir> [dpi] [first] [last]  -> writes outdir/p001.png ... and prints one line per page: path, and
# the page's text-layer length (0 = image only)
import sys, os, pymupdf
pdf, out = sys.argv[1], sys.argv[2]
dpi = int(sys.argv[3]) if len(sys.argv) > 3 else 110
doc = pymupdf.open(pdf)
first = int(sys.argv[4]) if len(sys.argv) > 4 else 1
last = int(sys.argv[5]) if len(sys.argv) > 5 else doc.page_count
os.makedirs(out, exist_ok=True)
print('pages', doc.page_count)
for i in range(first - 1, min(last, doc.page_count)):
    p = doc[i]
    f = os.path.join(out, 'p%03d.png' % (i + 1))
    if not os.path.exists(f):
        p.get_pixmap(dpi=dpi).save(f)
    print(f, len(p.get_text().strip()))
