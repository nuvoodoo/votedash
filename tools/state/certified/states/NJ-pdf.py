# Text lines of a PDF with their positions, for states/NJ.js: [[ [x0, y0, x1, text], ... ] per page] as JSON on stdout.
# PyMuPDF keeps the Division of Elections' column layout (name / address / party / county / slogan / tally) and decodes
# the 2016 presidential file's embedded font, whose digits pdftotext drops.
import sys, json, pymupdf
out = []
for p in pymupdf.open(sys.argv[1]):
    rows = []
    for bl in p.get_text("dict")["blocks"]:
        for ln in bl.get("lines", []):
            t = "".join(s["text"] for s in ln["spans"]).strip()
            if t:
                x0, y0, x1, y1 = ln["bbox"]
                rows.append([round(x0, 1), round(y0, 1), round(x1, 1), t])
    out.append(rows)
sys.stdout.write(json.dumps(out))
