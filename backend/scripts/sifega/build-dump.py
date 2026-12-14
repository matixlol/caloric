# Package everything scraped into a shareable dump: CSVs + one SQLite file + the
# standalone search page + a README. Usage: build-dump.py <out.zip>
import csv, glob, gzip, html, io, json, os, re, sqlite3, sys, zipfile, datetime

BASE = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data"))
OUT = sys.argv[1]
WORK = OUT + ".d"
os.makedirs(WORK, exist_ok=True)

def fixmoji(t):
    t = t or ""
    if "Ã" in t or "Â" in t:
        for enc in ("cp1252", "latin1"):
            try:
                return t.encode(enc).decode("utf-8")
            except (UnicodeEncodeError, UnicodeDecodeError):
                pass
    return t

def num(v):
    if v in (None, "", "-"):
        return None
    try:
        return float(str(v).replace(",", "."))
    except ValueError:
        return None

tables = {}

# 1) nutrition: INAL search rows (by position) + provincial fichas
NUT_COLS = ["fuente", "rnpa", "marca", "nombre_fantasia", "denominacion", "categoria", "porcion",
            "kcal", "carbohidratos_g", "azucares_g", "proteinas_g", "grasas_totales_g", "grasas_saturadas_g",
            "grasas_trans_g", "fibra_g", "sodio_mg", "ingredientes"]
nut = {}
for l in open(f"{BASE}/sifega-full/nut/informacionNutricional-25.jsonl", encoding="utf-8"):
    r = json.loads(l); c = r.get("rawCells") or []
    if len(c) < 16:
        continue
    v = [num(c[i]) for i in (5, 8, 9, 10, 11, 12, 13, 14, 15)]
    if not any(x for x in v if x):
        continue
    nut[("inal", r["rnpa"])] = ["inal", r["rnpa"], fixmoji(c[2]), fixmoji(c[3]), fixmoji(c[1]), fixmoji(c[4]),
                               " ".join(x for x in (c[7].strip(), c[6].strip()) if x), *v, None]
for l in open(f"{BASE}/sifega-other/match/prov-nutrition.jsonl", encoding="utf-8"):
    x = json.loads(l)
    if not x["has_nutrition"] or not x.get("rnpa"):
        continue
    src = {"assal": "santa_fe_assal", "prov-tucuman": "tucuman", "prov-rionegro": "rio_negro"}[x["source"]]
    ing = x.get("ingredientes") or None
    if ing and re.match(r"^(Instrucciones|No consigna)", ing, re.I):
        ing = None
    nut[(src, x["rnpa"])] = [src, x["rnpa"], fixmoji(x.get("marca")), fixmoji(x.get("fantasia")), fixmoji(x.get("denominacion")), None,
                            x.get("porcion"), x.get("kcal"), x.get("carbs_g"), x.get("sugars_g"), x.get("protein_g"), x.get("fat_g"),
                            x.get("satfat_g"), x.get("transfat_g"), x.get("fiber_g"), x.get("sodium_mg"), fixmoji(ing)]
tables["tablas_nutricionales"] = (NUT_COLS, list(nut.values()))

# 2) registry listing from the national SENASA search (all jurisdictions it exposes)
REG_COLS = ["jurisdiccion", "rnpa", "denominacion", "nombre_fantasia", "marca", "titular", "estado"]
reg = {}
for p in glob.glob(f"{BASE}/sifega-full/reg/registros-*.jsonl"):
    for l in open(p, encoding="utf-8"):
        r = json.loads(l)
        if r.get("rnpa"):
            reg[r["rnpa"]] = [r.get("province"), r["rnpa"], fixmoji(r.get("denominacion")), fixmoji(r.get("nombreFantasia")),
                              fixmoji(r.get("marca")), fixmoji(r.get("titular")), r.get("estado")]
tables["registro_senasa"] = (REG_COLS, list(reg.values()))

# 3) fichas parsed from every portal (identity + establishment-level fields)
FICHA_COLS = ["fuente", "id_interno", "rnpa", "vencimiento", "marca", "nombre_fantasia", "denominacion", "titular",
              "provincia", "rubro", "categoria", "ingredientes", "rne", "adjuntos_pdf"]
fichas = []
def add_fichas(path, fuente):
    for l in open(path, encoding="utf-8"):
        r = json.loads(l)
        fichas.append([fuente, r.get("internalId"), r.get("rnpa"), r.get("vencimiento"), fixmoji(r.get("marca")),
                       fixmoji(r.get("nombreFantasia")), fixmoji(r.get("denominacion")), fixmoji(r.get("titular")),
                       r.get("province"), r.get("rubro"), r.get("categoria"), fixmoji(r.get("ingredientes")),
                       ";".join(r.get("rneList") or []), len(r.get("documents") or [])])
add_fichas(f"{BASE}/sifega-full/detail/detail-expo.jsonl", "inal_nacional")
add_fichas(f"{BASE}/sifega-full/detail/detail-impo.jsonl", "inal_importados")
for b in ("25", "26", "27"):
    add_fichas(f"{BASE}/sifega-prov/ba{b}/detail-ba.jsonl", "buenos_aires")
add_fichas(f"{BASE}/sifega-prov/detail-assal.jsonl", "santa_fe_assal")
add_fichas(f"{BASE}/sifega-prov/detail-prov-tucuman.jsonl", "tucuman")
add_fichas(f"{BASE}/sifega-prov/detail-prov-rionegro.jsonl", "rio_negro")
# dedupe (resumed crawls can append twice)
seen, uniq = set(), []
for r in fichas:
    k = (r[0], r[1])
    if k not in seen:
        seen.add(k); uniq.append(r)
tables["fichas"] = (FICHA_COLS, uniq)

# 4) Chubut portal listings
CH_COLS = ["tipo", "registro", "denominacion", "marca", "empresa", "establecimiento", "estado"]
ch = []
for tipo in ("rnpa", "rpadb"):
    for l in open(f"{BASE}/sifega-other/chubut/{tipo}.jsonl", encoding="utf-8"):
        c = json.loads(l)["cells"]
        if len(c) >= 6:
            ch.append([tipo] + (c[-6:] if len(c) >= 6 else c))
tables["chubut_productos"] = (CH_COLS, ch)

# 5) SEPA EAN catalog + matches
db = sqlite3.connect(f"{BASE}/sifega-other/sepa/sepa-catalog.sqlite")
tables["sepa_ean"] = (["ean", "descripcion", "marca", "cantidad", "unidad", "primera_vez", "ultima_vez"],
                      [list(r) for r in db.execute("""SELECT v.ean, v.descripcion, v.marca, v.cantidad, v.unidad, e.first_seen, e.last_seen
                                                      FROM variant v JOIN ean e USING(ean) GROUP BY v.ean""")])
M_COLS = ["ean", "sepa_descripcion", "sepa_marca", "fuente", "rnpa", "registro_marca", "registro_denominacion", "puntaje", "confianza"]
SRC = {"inal": "inal", "assal": "santa_fe_assal", "prov-tucuman": "tucuman", "prov-rionegro": "rio_negro"}
CONF = {"high": "alta", "medium": "media", "ambiguous": "ambigua"}
mt = []
for l in open(f"{BASE}/sifega-other/match/sepa-registry-matches.jsonl", encoding="utf-8"):
    m = json.loads(l)
    mt.append([m["ean"], m["sepa_desc"], m["sepa_marca"], SRC[m["source"]], m["rnpa"], fixmoji(m["reg_marca"]),
               fixmoji(m["reg_denominacion"]), m["score"], CONF[m["confidence"]]])
tables["ean_a_registro"] = (M_COLS, mt)

# write CSVs + SQLite
sq_path = f"{WORK}/alimentos.sqlite"
if os.path.exists(sq_path):
    os.remove(sq_path)
sq = sqlite3.connect(sq_path)
for name, (cols, rows) in tables.items():
    with open(f"{WORK}/{name}.csv", "w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh); w.writerow(cols); w.writerows(rows)
    sq.execute(f"CREATE TABLE {name} ({', '.join(cols)})")
    sq.executemany(f"INSERT INTO {name} VALUES ({','.join('?' * len(cols))})", rows)
sq.execute("CREATE INDEX ix_nut_rnpa ON tablas_nutricionales(rnpa)")
sq.execute("CREATE INDEX ix_match_ean ON ean_a_registro(ean)")
sq.execute("CREATE INDEX ix_match_rnpa ON ean_a_registro(rnpa)")
sq.commit(); sq.execute("VACUUM"); sq.close()

counts = {k: len(v[1]) for k, v in tables.items()}
readme = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "dump-LEEME.md"), encoding="utf-8").read()
readme = readme.replace("{{FECHA}}", datetime.date.today().isoformat())
for k, v in counts.items():
    readme = readme.replace("{{" + k + "}}", f"{v:,}".replace(",", "."))
open(f"{WORK}/LEEME.md", "w", encoding="utf-8").write(readme)

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    top = os.path.basename(OUT)[:-4]
    for name in ["LEEME.md", "alimentos.sqlite"] + [f"{n}.csv" for n in tables]:
        z.write(f"{WORK}/{name}", f"{top}/{name}")
    z.write(f"{BASE}/nutri-browser.html", f"{top}/buscador.html")
print(counts, os.path.getsize(OUT))
