# SIFeGA / official food-registry scraping

Tools used to pull every public record from Argentina's food registries after INAL moved
from ANMAT to SENASA (Decreto 697/26). Data lives outside the repo, in `$SIFEGA_DATA`
(default `~/sifega-data`).

## Sources

| Source | Endpoint | What it has |
|---|---|---|
| INAL national search | `sifega.senasa.gob.ar/consultaDeAlimentos/` (xajax) | full registry listing per jurisdiction; `informacionNutricional` mode has macros |
| INAL fichas | `sifega.senasa.gob.ar/consultaProductoExpo` / `Impo` (POST `id1`) | titular, establishments, ingredients |
| Buenos Aires | `buenosaires-sifega.senasa.gob.ar/consultaProducto/index.php?<8-digit RNPA>` | identity, envase, vencimiento (no nutrition) |
| Santa Fe (ASSAL) | `www.assal.gov.ar/assa/consultaProducto/index.php?<id>` | full ficha with nutrition table and ingredients |
| Tucumán / Río Negro | `<prov>-sifega.senasa.gob.ar/consultaProducto/index.php?<token>` | ficha with nutrition table |
| Chubut | `dsachubut.sytes.net/consulta-publica` | RNPA + provincial RPADB listing |
| SEPA prices | datos.produccion.gob.ar `sepa-precios` / catdevnull archive | EAN + description + brand |

Registry fichas never contain barcodes. EANs come only from SEPA, matched by brand + text.
Attachments (labels/PDFs) are behind login on every host. Córdoba's endpoint denies all ids.

## Pipeline

1. `../sifega-search-crawl.ts` — paginated registry + nutrition search.
2. `../sifega-detail-crawl.ts --endpoint expo|impo|ba|assal|prov-<name>` — fichas (gzip HTML + JSONL), resumable.
3. `chubut.py` — Chubut portal.
4. `prov-nutrition.py` — parse nutrition tables from provincial fichas.
5. `sepa-history.py <index.md>` — fold SEPA dumps into an EAN catalog (SQLite).
6. `match-sepa.py` — SEPA EAN → registry product with nutrition.
7. `build-nutri-browser.py` — standalone HTML search page.
8. `../sifega-build-sql.ts` — D1 import SQL (`sifega_products`, `sifega_nutrition`, `sifega_detail`).

`token.py <id>` prints the SIFeGA obfuscated token for an internal id.

Run long crawls under `systemd-run --user` so they survive the shell session, and keep
concurrency low on the Buenos Aires host (it saturates above ~2 requests per process).
