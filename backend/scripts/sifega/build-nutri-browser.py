# Build a self-contained HTML search page over every registry product that has a
# nutrition table (INAL + ASSAL + Tucumán + Río Negro), with SEPA EAN matches.
import os
import json, collections, re

BASE = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + ""
OUT = f"{BASE}/nutri-browser.html"

def f(v):
    if v in (None, "", "-"):
        return None
    try:
        x = float(str(v).replace(",", "."))
        return int(x) if x == int(x) else round(x, 1)
    except ValueError:
        return None

rows = {}
def fixmoji(t):
    t = t or ""
    if "Ã" in t or "Â" in t:
        for enc in ("cp1252", "latin1"):
            try:
                return t.encode(enc).decode("utf-8")
            except (UnicodeEncodeError, UnicodeDecodeError):
                pass
        return t
    return t

# INAL nutrition search rows. Cell order (live header): RNPA, Denominación, Marca, Fantasía, Categoría,
# kcal, Unidad, Porción, Carbohidratos, Azúcar, Proteínas, Grasas Totales, Saturadas, Trans, Fibra, Sodio.
for l in open(f"{BASE}/sifega-full/nut/informacionNutricional-25.jsonl", encoding="utf-8"):
    r = json.loads(l); c = r.get("rawCells") or []
    if len(c) < 16:
        continue
    kcal, carb, sug, prot, fat, sat, trans, fib, sod = (f(c[i]) for i in (5, 8, 9, 10, 11, 12, 13, 14, 15))
    if not any(v for v in (kcal, carb, sug, prot, fat, sat, fib, sod) if v):
        continue
    por = " ".join(x for x in (str(c[7]).strip(), str(c[6]).strip()) if x)
    rows[("I", r["rnpa"])] = ["I", r["rnpa"], fixmoji(c[2]), fixmoji(c[3]), fixmoji(c[1]), fixmoji(c[4]), por,
                             kcal, carb, sug, prot, fat, sat, fib, sod, "", []]
SRC = {"assal": "S", "prov-tucuman": "T", "prov-rionegro": "R"}
for l in open(f"{BASE}/sifega-other/match/prov-nutrition.jsonl", encoding="utf-8"):
    x = json.loads(l)
    if not x["has_nutrition"] or not x.get("rnpa"):
        continue
    s = SRC[x["source"]]
    ing = (x.get("ingredientes") or "")
    if re.match(r"^(Instrucciones|No consigna)", ing, re.I):
        ing = ""
    rows[(s, x["rnpa"])] = [s, x["rnpa"], fixmoji(x.get("marca")), fixmoji(x.get("fantasia")), fixmoji(x.get("denominacion")), "",
                            (x.get("porcion") or "")[:60], f(x.get("kcal")), f(x.get("carbs_g")), f(x.get("sugars_g")), f(x.get("protein_g")),
                            f(x.get("fat_g")), f(x.get("satfat_g")), f(x.get("fiber_g")), f(x.get("sodium_mg")), ing[:240], []]
SRCMAP = {"inal": "I", "assal": "S", "prov-tucuman": "T", "prov-rionegro": "R"}
for l in open(f"{BASE}/sifega-other/match/sepa-registry-matches.jsonl", encoding="utf-8"):
    m = json.loads(l)
    if m["confidence"] == "ambiguous":
        continue
    k = (SRCMAP[m["source"]], m["rnpa"])
    if k in rows:
        rows[k][16].append([m["ean"], m["sepa_desc"][:70], "A" if m["confidence"] == "high" else "M"])

data = list(rows.values())
cnt = collections.Counter(r[0] for r in data)
neans = sum(len(r[16]) for r in data)
html = open(f"{BASE}/sifega-scripts/nutri-browser.tpl.html", encoding="utf-8").read()
html = html.replace("/*DATA*/[]", json.dumps(data, ensure_ascii=False, separators=(",", ":")))
html = html.replace("/*STATS*/{}", json.dumps({"total": len(data), "bySrc": cnt, "eans": neans}))
open(OUT, "w", encoding="utf-8").write(html)
print(len(data), dict(cnt), "eans", neans, "bytes", len(html.encode()))
