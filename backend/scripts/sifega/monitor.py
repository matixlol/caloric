# Daily check for official food-registry endpoints that went away after the
# ANMAT→SENASA move. Each probe reports whether the endpoint is serving data again;
# anything up, or whose state flipped since the last run, is printed as CHANGED.
# State and history go to $SIFEGA_DATA/monitor. Exit 10 if anything changed.
import base64, json, os, re, ssl, sys, time, urllib.parse, urllib.request, http.cookiejar

BASE = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data"))
DIR = f"{BASE}/monitor"
os.makedirs(DIR, exist_ok=True)
CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36"

M = "radczmlqxh"
def tok(n):
    s = str(n)
    raw = f"key_token{M[len(s)]}{''.join(M[int(c)] for c in s)}{sum(map(int, s)) * 1679524}key_token"
    return base64.b64encode(raw.encode()).decode()

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None

def fetch(url, data=None, headers=None, follow=False, opener=None):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
    op = opener or (urllib.request.build_opener(urllib.request.HTTPSHandler(context=CTX)) if follow
                    else urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=CTX)))
    try:
        r = op.open(req, timeout=40)
        return r.status, r.read().decode("utf-8", "replace"), r.headers.get("Location")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, body, e.headers.get("Location")
    except Exception as e:
        return 0, f"ERR {type(e).__name__}: {e}", None

def looks_like_ficha(body):
    return bool(re.search(r"RNPA\s+N\S*:\s*[0-9]", body)) and "PHP Exception" not in body

probes = []
def probe(name, fn):
    try:
        up, detail = fn()
    except Exception as e:
        up, detail = False, f"probe error {e}"
    probes.append({"name": name, "up": bool(up), "detail": detail})

# 1. Old national hosts / apps
def old_inal():
    s, b, _ = fetch("https://inal.sifega.anmat.gob.ar/consultadealimentos/")
    return s == 200 and "xajax" in b, f"HTTP {s}"
probe("old INAL search host (inal.sifega.anmat.gob.ar)", old_inal)

def alg():
    s, b, _ = fetch("https://listadoalg.anmat.gob.ar/Home", follow=True)
    return s == 200 and "mantenimiento" not in b.lower(), f"HTTP {s}"
probe("ANMAT listado ALG sin TACC (listadoalg.anmat.gob.ar)", alg)

def anmat_asp():
    s, b, _ = fetch("https://www.anmat.gob.ar/aplicaciones_net/applications/alimentos/alimentos_registrados/asp/consulta_inicial.asp",
                    data=b"&marca=CITRIC", headers={"Content-Type": "application/x-www-form-urlencoded"})
    return s == 200, f"HTTP {s}"
probe("ANMAT consulta de registros de alimentos (consulta_inicial.asp)", anmat_asp)

# 2. Córdoba product ficha (endpoint exists but denies every id format)
def cordoba():
    hits = []
    for q in ("04068570", "04007097", tok(1000), "04" + tok(1000)):
        s, b, _ = fetch(f"https://cordoba-sifega.senasa.gob.ar/consultaProducto/index.php?{q}")
        if looks_like_ficha(b):
            hits.append(q[:12])
    return bool(hits), f"fichas for {hits}" if hits else "Acceso denegado for all formats"
probe("Córdoba consultaProducto", cordoba)

# 3. Provinces with no public product ficha (new SENASA hosts and old ANMAT hosts)
PROVS = ["entrerios", "chaco", "mendoza", "salta", "catamarca", "jujuy", "corrientes", "chubut", "sanjuan", "neuquen",
         "misiones", "santiagodelestero", "larioja", "lapampa", "sanluis", "santacruz", "tierradelfuego", "formosa", "caba", "santafe"]
for p in PROVS:
    def prov(p=p):
        out = []
        for host in (f"{p}-sifega.senasa.gob.ar", f"{p}.sifega.anmat.gob.ar"):
            s = None
            for i in (10, 1000, 3000):
                s, b, _ = fetch(f"https://{host}/consultaProducto/index.php?{tok(i)}")
                if looks_like_ficha(b):
                    return True, f"{host} id {i} returns a ficha"
            out.append(f"{host}:{s}")
        return False, " ".join(out)
    probe(f"{p} consultaProducto", prov)

# 4. SENASA national search: jurisdictions that list ~0 products, and provincial nutrition
def senasa_search(mode, codigo):
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj), urllib.request.HTTPSHandler(context=CTX))
    fetch("https://sifega.senasa.gob.ar/consultaDeAlimentos/index.php", opener=op)
    q = f"<xjxquery><q>tipo-busqueda={mode}&codigo={codigo}&options=3</q></xjxquery>"
    data = urllib.parse.urlencode({"xajax": "search", "xajaxargs[]": q}).encode()
    s, b, _ = fetch("https://sifega.senasa.gob.ar/consultaDeAlimentos/index.server.php", data=data,
                    headers={"Content-Type": "application/x-www-form-urlencoded"}, opener=op)
    m = re.search(r'lastPageSearch" p="innerHTML"><!\[CDATA\[(\d+)', b)
    rows = len(re.findall(r"<tr>", b))
    return (int(m.group(1)) if m else 0), rows
for codigo, name in [("2", "Buenos Aires"), ("4", "Córdoba"), ("9", "Mendoza"), ("13", "Santa Fe"), ("16", "Chaco"),
                     ("20", "Misiones"), ("21", "Neuquén"), ("15", "Tucumán"), ("10", "Salta")]:
    def reg(codigo=codigo):
        pages, rows = senasa_search("registros", codigo)
        return pages > 2, f"lastPage={pages} rows={rows}"
    probe(f"SENASA registros listing: {name} (codigo {codigo})", reg)
def nut_prov():
    pages, rows = senasa_search("informacionNutricional", "6")
    return rows > 1, f"rows={rows}"
probe("SENASA nutrition search for provinces (Entre Ríos)", nut_prov)

# 5. Label/PDF attachments (login-gated)
def pdf():
    s, b, loc = fetch("https://tucuman-sifega.senasa.gob.ar/archivos/1001269710df7524e03.85079488.pdf")
    return s == 200 and b.startswith("%PDF"), f"HTTP {s} -> {loc or ''}"
probe("SIFeGA attachments /archivos/*.pdf", pdf)

# compare with previous run
state_path = f"{DIR}/state.json"
prev = json.load(open(state_path)) if os.path.exists(state_path) else {}
now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
changed = []
for p in probes:
    was = prev.get(p["name"], {}).get("up", False)
    if p["up"] or p["up"] != was:
        changed.append({**p, "was_up": was})
json.dump({p["name"]: p for p in probes}, open(state_path, "w"), ensure_ascii=False, indent=1)
with open(f"{DIR}/history.jsonl", "a") as h:
    h.write(json.dumps({"at": now, "probes": probes}, ensure_ascii=False) + "\n")

print(f"checked {len(probes)} endpoints at {now}")
for c in changed:
    print(f"CHANGED  {c['name']}: {'UP' if c['up'] else 'down again'} — {c['detail']}")
if not changed:
    print("no changes: all previously missing endpoints are still down")
sys.exit(10 if changed else 0)
