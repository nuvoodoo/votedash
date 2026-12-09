# Text pieces of a PDF with their positions, for states/NJ.js: [[ [x0, y0, x1, text, [char x0, ...]], ... ] per page]
# as JSON on stdout. PyMuPDF keeps the Division of Elections' column layout (name / address / party / county / slogan /
# tally) and decodes the 2016 presidential file's embedded font, whose digits pdftotext drops. Characters of one line
# separated by a gap of more than 6 points start a new piece; each character's x is kept so that a piece running across
# two columns (a name printed against its address) can be cut at the column edge.
import sys, json, pymupdf
out = []
for p in pymupdf.open(sys.argv[1]):
    rows = []
    for bl in p.get_text("rawdict")["blocks"]:
        for ln in bl.get("lines", []):
            y = round(ln["bbox"][1], 1)
            cur = None
            for s in ln["spans"]:
                for ch in s["chars"]:
                    c, (x0, _, x1, _) = ch["c"], ch["bbox"]
                    if cur and (x0 - cur[2] > 6):
                        rows.append(cur); cur = None
                    if cur is None:
                        if not c.strip():
                            continue
                        cur = [x0, y, x1, "", []]
                    cur[2] = max(cur[2], x1); cur[3] += c; cur[4].append(round(x0, 1))
            if cur: rows.append(cur)
    res = []
    for r in rows:
        t = r[3].rstrip()
        cx = r[4][:len(t)]
        res.append([round(r[0], 1), r[1], round(r[2], 1), t, cx])
    out.append(res)
sys.stdout.write(json.dumps(out))
