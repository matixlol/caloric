import urllib.request,ssl,re,html,json,time,gzip,sys,os
ctx=ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE
B="https://dsachubut.sytes.net/consulta-publica"
OUT=os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/chubut"
def get(u):
    for a in range(4):
        try:
            r=urllib.request.urlopen(urllib.request.Request(u,headers={"User-Agent":"Mozilla/5.0"}),context=ctx,timeout=40); return r.read().decode('utf-8','replace')
        except Exception as e: time.sleep(3*(a+1))
    return ""
def rows(s):
    out=[]
    for tr in re.findall(r'<tr[^>]*>(.*?)</tr>',s,re.S):
        cells=[re.sub(r'\s+',' ',html.unescape(re.sub(r'<[^>]+>',' ',c))).strip() for c in re.findall(r'<td[^>]*>(.*?)</td>',tr,re.S)]
        links=re.findall(r'href="([^"]+)"',tr)
        if cells: out.append({"cells":cells,"links":links})
    return out
for tab,q in [("rnpa","tab=productos&tipo=rnpa"),("rpadb","tab=productos&tipo=rpadb"),("establecimientos","tab=establecimientos")]:
    if os.path.exists(f"{OUT}/{tab}.done"): continue
    f=open(f"{OUT}/{tab}.jsonl","w"); p=1; last=None
    while True:
        s=get(f"{B}?{q}&q=&page={p}")
        open(f"{OUT}/{tab}-p{p}.html.gz","wb").write(gzip.compress(s.encode()))
        rs=rows(s)
        if not rs or rs==last: break
        for r in rs: f.write(json.dumps({"page":p,**r},ensure_ascii=False)+"\n")
        last=rs; p+=1; time.sleep(0.3)
        if p>2000: break
    f.close(); open(f"{OUT}/{tab}.done","w").close(); print(tab,"pages",p-1,flush=True)
# detail pages for rnpa
ids=set()
for l in open(f"{OUT}/rnpa.jsonl"):
    for h in json.loads(l)["links"]:
        m=re.search(r'/rnpa/(\d+)',h)
        if m: ids.add(int(m.group(1)))
os.makedirs(f"{OUT}/detail",exist_ok=True)
for i in sorted(ids):
    if os.path.exists(f"{OUT}/detail/rnpa-{i}.html.gz"): continue
    s=get(f"{B}/rnpa/{i}")
    open(f"{OUT}/detail/rnpa-{i}.html.gz","wb").write(gzip.compress(s.encode())); time.sleep(0.2)
print("details",len(ids))
