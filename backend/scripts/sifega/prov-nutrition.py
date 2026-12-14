# Parse the nutrition table + identity fields out of provincial fichas
# (ASSAL Santa Fe, Tucumán, Río Negro) saved as gzip HTML by sifega-detail-crawl.
# Output: one JSONL row per ficha with nutrition values (first table = per serving).
import os
import glob, gzip, html, json, re, sys

ROOT = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-prov/html"
OUT = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/match/prov-nutrition.jsonl"

def text(s):
    s = re.sub(r"<script.*?</script>|<style.*?</style>", " ", s, flags=re.S)
    s = re.sub(r"</t[dh]>", " | ", s)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s)))

def num(x):
    if x is None: return None
    x = x.replace(",", ".")
    try: return float(x)
    except ValueError: return None

def field(t, pat):
    m = re.search(pat, t, re.I)
    return m.group(1).strip(" |") if m else None

FIELDS = {
    "kcal": r"Valor energ[ée]tico:\s*\|?\s*([\d.,]+)\s*kcal",
    "carbs_g": r"Carbohidratos:\s*\|?\s*([\d.,]+)\s*g",
    "sugars_g": r"Az[uú]cares(?: totales)?:\s*\|?\s*([\d.,]+)\s*g",
    "protein_g": r"Prote[ií]nas:\s*\|?\s*([\d.,]+)\s*g",
    "fat_g": r"Grasas Totales:\s*\|?\s*([\d.,]+)\s*g",
    "satfat_g": r"Grasas Saturadas:\s*\|?\s*([\d.,]+)\s*g",
    "transfat_g": r"Grasas Trans:\s*\|?\s*([\d.,]+)\s*g",
    "fiber_g": r"Fibra Alimentaria:\s*\|?\s*([\d.,]+)\s*g",
    "sodium_mg": r"Sodio:\s*\|?\s*([\d.,]+)\s*mg",
}

n = real = 0
with open(OUT, "w", encoding="utf-8") as o:
    for p in glob.glob(f"{ROOT}/*/*.html.gz"):
        ep = p.split("/")[-2]
        t = text(gzip.open(p).read().decode("utf-8", "replace"))
        n += 1
        i = re.search(r"INFORMACI[OÓ]N NUTRICIONAL", t, re.I)
        block = t[i.start(): i.start() + 2500] if i else ""
        vals = {k: num(field(block, v)) for k, v in FIELDS.items()} if block else {}
        has = any(v for v in vals.values() if v)
        real += has
        o.write(json.dumps({
            "source": ep, "file": p.split("/")[-1],
            "rnpa": field(t, r"RNPA\s+N\S*:\s*([0-9-]+)"),
            "marca": field(t, r"Marca:\s*(.+?)\s*Nombre (?:de Fantas[ií]a|Comercial o Fantas[ií]a):"),
            "fantasia": field(t, r"Nombre (?:de Fantas[ií]a|Comercial o Fantas[ií]a):\s*(.*?)\s*Denominaci[oó]n:"),
            "denominacion": field(t, r"Denominaci[oó]n:\s*(.+?)\s*(?:Modo de Comercializaci|Condiciones de Conservaci|Unidad de Consumo)"),
            "titular": field(t, r"Raz[oó]n Social:\s*(.+?)\s*Provincia:"),
            "ingredientes": field(t, r"Ingredientes:\s*(.+?)\s*Instrucciones de Preparaci"),
            "porcion": field(block, r"NUTRICIONAL\s*\|?\s*(.{0,60}?)\s*\|?\s*Cantidad") if block else None,
            "has_nutrition": has, **vals,
        }, ensure_ascii=False) + "\n")
print(f"fichas={n} with_nutrition_values={real}")
