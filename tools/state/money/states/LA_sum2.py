import fitz, json, sys, re
fitz.TOOLS.mupdf_display_errors(False)
R='C:/Users/russg/ClaudeCode/KinstaSites/votedash-money-raw/LA/'
def cents(s):
    neg=s.startswith('(') or s.startswith('-'); v=round(float(re.sub(r'[()\-,]','',s))*100); return -v if neg else v
def parse(n):
    try: d=fitz.open(f'{R}pdf/{n//1000}/{n}.pdf')
    except Exception as e: return {'err':'unreadable pdf'}
    cand=[]
    for pg in d:
        t=pg.get_text()
        if re.search(r'SUMMARY\s*PAGE',t) and 'RECEIPTS' in t and not re.search(r'SUMMARY\s*PAGE\s*\(continued',t): cand.append(pg)
    if not cand: return {'err':'no summary page','txt':d[0].get_text()[:80] if len(d) else ''}
    pg=cand[0]; W=pg.get_text('words')
    full=d[0].get_text()
    form='F202' if re.search(r"COMMITTEE'?S REPORT",full) else 'F102'
    labs={}
    for w in W:
        m=re.fullmatch(r'(\d{1,2})([ab]?)\.',w[4])
        if m and w[0]<130: labs[m.group(1)+m.group(2)]=(w[1]+w[3])/2
    am=[((w[1]+w[3])/2,cents(w[4])) for w in W if w[0]>300 and re.fullmatch(r'\(?-?[\d,]*\.\d\d\)?',w[4])]
    out={'form':form}; used=set()
    top=max(labs.values()) if labs else 0
    for k,y in labs.items():
        best=None
        for i,(ay,v) in enumerate(am):
            if abs(ay-y)<=6 and (best is None or abs(ay-y)<abs(am[best][0]-y)): best=i
        if best is not None and best not in used: used.add(best); out[k]=am[best][1]
    return out
if __name__=='__main__':
    s=json.load(open(R+'summaries.json'))
    ns=[int(k) for k,v in s.items() if v.get('err')] if len(sys.argv)<2 else [int(a) for a in sys.argv[1:]]
    res={}; bad={}
    for n in ns:
        r=parse(n); res[n]=r
    json.dump(res,open('C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad/sum2.json','w'))
    c={}
    for n,r in res.items():
        keys=[k for k in r if k not in('form','err','txt')]
        k=(r.get('form'),r.get('err'),len(keys)); c[k]=c.get(k,0)+1
    for k,v in sorted(c.items(),key=str): print(k,v)
