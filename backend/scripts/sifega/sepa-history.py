# Build an EAN catalog from the full SEPA history archived by catdevnull
# (sepa-precios-metadata index.md -> Backblaze tar.zst dumps).
# Streams each dump, extracts only productos.csv + comercio.csv, and folds them
# into a SQLite catalog: one row per EAN plus every distinct (descripcion, marca,
# presentacion) variant seen, with first/last seen dates and store counts.
# Resumable: finished dump URLs are recorded in the `done` table.
import csv, io, os, re, shutil, sqlite3, subprocess, sys, tempfile, time

csv.field_size_limit(10**9)
INDEX = sys.argv[1] if len(sys.argv) > 1 else "/tmp/sepa-index.md"
DB = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/sepa/sepa-catalog.sqlite"
WORK = os.environ.get("SIFEGA_DATA", os.path.expanduser("~/sifega-data")) + "/sifega-other/sepa/work"
os.makedirs(WORK, exist_ok=True)

db = sqlite3.connect(DB)
db.executescript("""
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS done(url TEXT PRIMARY KEY, day TEXT, rows INTEGER, eans INTEGER, finished_at TEXT);
CREATE TABLE IF NOT EXISTS ean(ean TEXT PRIMARY KEY, first_seen TEXT, last_seen TEXT, days INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS variant(ean TEXT, descripcion TEXT, marca TEXT, cantidad TEXT, unidad TEXT,
  first_seen TEXT, last_seen TEXT, days INTEGER DEFAULT 0, PRIMARY KEY(ean, descripcion, marca, cantidad, unidad));
CREATE TABLE IF NOT EXISTS ean_comercio(ean TEXT, comercio TEXT, PRIMARY KEY(ean, comercio));
CREATE TABLE IF NOT EXISTS comercio(comercio TEXT PRIMARY KEY, razon_social TEXT, bandera TEXT, last_seen TEXT);
""")

# One dump per day: the last ✅ link listed under each day header.
entries, day = [], None
for line in open(INDEX, encoding="utf-8"):
    m = re.match(r"\* \S+, (\d{2})/(\d{2})/(\d{4}):", line)
    if m:
        day = f"{m.group(3)}-{m.group(2)}-{m.group(1)}"; continue
    u = re.search(r"\(?(https://f004\.backblazeb2\.com/[^)\s]+)\)", line)
    if u and day:
        entries.append((day, u.group(1)))
per_day = {}
for d, u in entries:
    per_day.setdefault(d, []).append(u)
todo = sorted(per_day.items(), reverse=True)  # newest first
done = {r[0] for r in db.execute("SELECT url FROM done")}
print(f"days={len(todo)} done={len(done)}", flush=True)

def process(day, url):
    tmp = tempfile.mkdtemp(dir=WORK)
    try:
        cmd = f"curl -sfL --retry 3 -m 1800 '{url}' | zstd -dc | tar -x -C '{tmp}' --wildcards '*productos.csv' '*comercio.csv'"
        r = subprocess.run(["bash", "-o", "pipefail", "-c", cmd], capture_output=True, text=True)
        if r.returncode != 0:
            print(f"FAIL {day} rc={r.returncode} {r.stderr[:200]}", flush=True); return False
        variants, ean_com, rows = {}, set(), 0
        for root, _, files in os.walk(tmp):
            for fn in files:
                p = os.path.join(root, fn)
                with open(p, encoding="utf-8-sig", errors="replace", newline="") as fh:
                    rd = csv.DictReader(fh, delimiter="|")
                    if fn == "comercio.csv":
                        for c in rd:
                            cid = (c.get("id_comercio") or "").strip()
                            if cid:
                                db.execute("INSERT INTO comercio VALUES(?,?,?,?) ON CONFLICT(comercio) DO UPDATE SET razon_social=excluded.razon_social, bandera=excluded.bandera, last_seen=excluded.last_seen",
                                           (cid, c.get("comercio_razon_social"), c.get("comercio_bandera_nombre"), day))
                        continue
                    for row in rd:
                        rows += 1
                        e = (row.get("id_producto") or "").strip()
                        if not e.isdigit() or len(e) < 8:
                            continue
                        key = (e, (row.get("productos_descripcion") or "").strip(), (row.get("productos_marca") or "").strip(),
                               (row.get("productos_cantidad_presentacion") or "").strip(), (row.get("productos_unidad_medida_presentacion") or "").strip())
                        variants[key] = 1
                        ean_com.add((e, (row.get("id_comercio") or "").strip()))
        eans = {k[0] for k in variants}
        db.executemany("INSERT INTO ean(ean, first_seen, last_seen, days) VALUES(?,?,?,1) ON CONFLICT(ean) DO UPDATE SET first_seen=min(first_seen, excluded.first_seen), last_seen=max(last_seen, excluded.last_seen), days=days+1",
                       [(e, day, day) for e in eans])
        db.executemany("INSERT INTO variant VALUES(?,?,?,?,?,?,?,1) ON CONFLICT DO UPDATE SET first_seen=min(first_seen, excluded.first_seen), last_seen=max(last_seen, excluded.last_seen), days=days+1",
                       [(*k, day, day) for k in variants])
        db.executemany("INSERT OR IGNORE INTO ean_comercio VALUES(?,?)", list(ean_com))
        db.execute("INSERT OR REPLACE INTO done VALUES(?,?,?,?,datetime('now'))", (url, day, rows, len(eans)))
        db.commit()
        print(f"ok {day} rows={rows} eans={len(eans)} total_eans={db.execute('SELECT count(*) FROM ean').fetchone()[0]}", flush=True)
        return True
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

for day, urls in todo:
    if any(u in done for u in urls):
        continue
    for u in reversed(urls):  # latest revision first; fall back to earlier ones
        if process(day, u):
            break
print("finished", flush=True)
