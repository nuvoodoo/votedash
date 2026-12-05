import json,sys
sys.path.insert(0,'C:/Users/russg/AppData/Local/Temp/claude/s/359353218246/scratchpad')
import sum2
R=sum2.R
S=json.load(open(R+'summaries.json'))
fixed=0; bad=[]
for k,v in list(S.items()):
    if not v.get('err'): continue
    r=sum2.parse(int(k))
    keys=[x for x in r if x not in('form','err','txt')]
    if r.get('err'): bad.append((k,r['err'])); continue
    mx=19 if any(x in r for x in ('19','20')) else 18
    top=20 if mx==19 else 18
    out={}; blank=[]
    # period/primary keep from old
    for a in ('from','to','primary'):
        if a in v: out[a]=v[a]
    lab_ok=True
    for i in range(1,top+1):
        if i==3:
            if '3' in r: val=r['3']
            elif '3a' in r or '3b' in r: val=r.get('3a',0)+r.get('3b',0)
            else: val=None
            if val is None: blank.append(3); val=0
            out['l3']=val
            if '3a' in r: out['l3a']=r['3a']
            if '3b' in r: out['l3b']=r['3b']
            continue
        if str(i) in r: out['l%d'%i]=r[str(i)]
        else: blank.append(i); out['l%d'%i]=0
    if blank: out['blank']=blank
    S[k]=out; fixed+=1
json.dump(S,open(R+'summaries.json','w'))
print('fixed',fixed,'bad',bad[:5],len(bad))
