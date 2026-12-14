# Match SEPA EANs (barcode + supermarket description + brand) to registry products
# that carry a nutrition table (INAL nutrition search rows; provincial fichas later).
# For every EAN we pick the best registry product of the same brand by IDF-weighted
# token overlap between the SEPA description and the registry denominación/fantasía.
import json, math, re, sqlite3, sys, unicodedata, collections

SEPA_DB = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/sepa/sepa-catalog.sqlite"
NUT = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-full/nut/informacionNutricional-25.jsonl"
OUT = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/match/sepa-registry-matches.jsonl"

STOP = set("""DE DEL LA EL LOS LAS CON Y E EN A AL SIN X P POR PARA SABOR TIPO PACK UN UNA
GR G GRS GRM KG KGS ML CC LT LTS L LITRO LITROS UNI UN UNID UNIDADES CM MM BOT BOTELLA PET
TETRA LATA SACHET DOYPACK PAQ PAQUETE CAJA ENV ENVASE FRASCO POTE BOLSA DOY VID VIDRIO""".split())

def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().upper()
    return re.sub(r"[^A-Z0-9]+", " ", s).strip()

def toks(s):
    return [t for t in norm(s).split() if t not in STOP and not t.isdigit() and not re.fullmatch(r"\d+[A-Z]{0,3}", t) and len(t) > 1]

# --- registry side (INAL nutrition rows with values) ---
reg = []
for l in open(NUT, encoding="utf-8"):
    r = json.loads(l); e = r.get("extra") or {}
    vals = [str(e.get(k, "")).strip() for k in ("Valor energético (Kcal)", "Carbohidratos", "Proteinas", "Grasas")]
    if not any(v not in ("", "0", "-") for v in vals):
        continue
    reg.append({"rnpa": r["rnpa"], "marca": r.get("marca") or "", "denominacion": r.get("denominacion") or "",
                "fantasia": r.get("nombreFantasia") or "", "extra": e})
for r in reg:
    r["source"] = "inal"
PROV = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/match/prov-nutrition.jsonl"
for l in open(PROV, encoding="utf-8"):
    x = json.loads(l)
    if not x["has_nutrition"] or not x.get("rnpa"):
        continue
    reg.append({"rnpa": x["rnpa"], "marca": x.get("marca") or "", "denominacion": x.get("denominacion") or "",
                "fantasia": x.get("fantasia") or "", "source": x["source"],
                "extra": {k: x.get(k) for k in ("porcion", "kcal", "carbs_g", "sugars_g", "protein_g", "fat_g", "satfat_g", "transfat_g", "fiber_g", "sodium_mg", "ingredientes")}})
# dedupe by (source, rnpa)
reg = list({(r["source"], r["rnpa"]): r for r in reg}.values())

by_brand = collections.defaultdict(list)
for i, r in enumerate(reg):
    b = norm(r["marca"])
    if b:
        by_brand[b].append(i)

# --- SEPA side ---
db = sqlite3.connect(SEPA_DB)
sepa = collections.defaultdict(list)  # ean -> [(desc, marca)]
for ean, desc, marca, days in db.execute("SELECT ean, descripcion, marca, days FROM variant ORDER BY days DESC"):
    sepa[ean].append((desc, marca))

# IDF over registry + sepa descriptions
df = collections.Counter()
docs = 0
for r in reg:
    df.update(set(toks(r["denominacion"] + " " + r["fantasia"]))); docs += 1
for ean, vs in sepa.items():
    df.update(set(toks(vs[0][0]))); docs += 1
idf = lambda t: math.log((docs + 1) / (df[t] + 1)) + 1

brand_keys = list(by_brand)
brand_tok_index = collections.defaultdict(set)
for b in brand_keys:
    for t in b.split():
        brand_tok_index[t].add(b)

def candidate_brands(sepa_marca, sepa_desc):
    m = norm(sepa_marca)
    out = set()
    if m in by_brand:
        out.add(m)
    nd = " " + norm(sepa_desc) + " "
    # registry brands whose full text appears in the SEPA brand or description
    for t in set(m.split()) | set(nd.split()):
        for b in brand_tok_index.get(t, ()):
            if (" " + b + " ") in (" " + m + " ") or (" " + b + " ") in nd:
                out.add(b)
    return out

def score(sepa_desc, r, brand):
    a = set(toks(sepa_desc)) - set(brand.split())
    b = set(toks(r["denominacion"] + " " + r["fantasia"])) - set(brand.split())
    if not a or not b:
        return 0.0
    inter = sum(idf(t) for t in a & b)
    return inter / min(sum(idf(t) for t in a), sum(idf(t) for t in b))

import os
os.makedirs(os.path.dirname(OUT), exist_ok=True)
stats = collections.Counter()
with open(OUT, "w", encoding="utf-8") as o:
    for ean, vs in sepa.items():
        desc, marca = vs[0]
        brands = candidate_brands(marca, desc)
        if not brands:
            stats["no_brand"] += 1; continue
        cands = []
        for b in brands:
            for i in by_brand[b]:
                cands.append((score(desc, reg[i], b), i, b))
        cands.sort(reverse=True)
        best = cands[0]
        second = cands[1][0] if len(cands) > 1 else 0.0
        if best[0] < 0.5:
            stats["low_score"] += 1; continue
        conf = "high" if best[0] >= 0.75 and best[0] - second >= 0.15 else ("ambiguous" if best[0] - second < 0.05 else "medium")
        stats[conf] += 1
        r = reg[best[1]]
        o.write(json.dumps({"ean": ean, "sepa_desc": desc, "sepa_marca": marca, "rnpa": r["rnpa"], "source": r["source"],
                            "reg_marca": r["marca"], "reg_denominacion": r["denominacion"], "reg_fantasia": r["fantasia"],
                            "score": round(best[0], 3), "second": round(second, 3), "confidence": conf,
                            "nutrition": r["extra"]}, ensure_ascii=False) + "\n")
print("registry products with nutrition:", len(reg), "brands:", len(by_brand))
print("sepa eans:", len(sepa))
print(dict(stats))
