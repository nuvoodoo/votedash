import sys,pymupdf
# TN-ref-render.py <pdf> <out-prefix> <pages>: renders the first pages of a scanned filing to PNG
d=pymupdf.open(sys.argv[1])
for i,p in enumerate(d):
    if i>=int(sys.argv[3]):break
    p.get_pixmap(dpi=200).save(f"{sys.argv[2]}_{i+1}.png")
