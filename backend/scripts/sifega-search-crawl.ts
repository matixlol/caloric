// SIFeGA (ex-ANMAT, now SENASA) paginated search crawler.
//
// The public food registry search moved to
// https://sifega.senasa.gob.ar/consultaDeAlimentos/ after Decreto 697/26. An
// empty query scoped to a jurisdiction code paginates the *entire* registry for
// that jurisdiction (10 rows/page), so we can enumerate everything without
// guessing keywords. Two modes:
//   - registros              -> RNPA, denominación, marca, titular, estado + a
//                               detail token (for ingredients/EAN via the detail
//                               endpoint; see sifega-crawl.ts)
//   - informacionNutricional -> the same identity columns PLUS the full macro row
//                               inline (kcal, carbs, sugar, protein, fat, fibre,
//                               sodium). This is the exhaustive nutrition source;
//                               no detail fetch is needed for macros.
//
// Jurisdiction codes (form `codigo`): 25=INAL(national), 2=Buenos Aires,
// 4=Córdoba, 3=Catamarca, 5=Corrientes, 16=Chaco, 17=Chubut, 6=Entre Ríos,
// 18=Formosa, 7=Jujuy, 19=La Pampa, 8=La Rioja, 9=Mendoza, 20=Misiones,
// 21=Neuquén, 22=Río Negro, 10=Salta, 11=San Juan, 12=San Luis, 23=Santa Cruz,
// 13=Santa Fe, 14=Santiago del Estero, 15=Tucumán, 24=Tierra del Fuego.
// (Provinces whose backend is unreachable through this host report 0 pages.)
//
// Reuses the repo's existing parsers (parseSearchResponse / parseProductsFromHtml
// from providers/anmat/client.ts), which already understand both result layouts.
//
// Writes one JSONL per (mode, code) under --out. No database writes here.
//
// Usage:
//   bun src=backend/scripts/sifega-search-crawl.ts \
//     --mode informacionNutricional --codigo 25 --from 1 --to 15 \
//     --delay 200 --out /tmp/sifega-probe/search-nut-inal

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseProductsFromHtml, parseSearchResponse, type SearchMode } from "../src/providers/anmat/client";
import { extractDetailToken } from "../src/providers/anmat/client";
import { normalizeTextValue } from "../src/providers/anmat/html";

// Result cells are latin1/utf8 double-encoded (e.g. "BAÃ‘O"); normalizeTextValue
// repairs the mojibake. Apply to every stored string.
const fix = (v: string | null | undefined): string | null => normalizeTextValue(v ?? null);
function fixExtra(extra: Record<string, string> | undefined): Record<string, string> | null {
  if (!extra) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(extra)) out[fix(k) ?? k] = fix(v) ?? "";
  return out;
}

const HOST = "https://sifega.senasa.gob.ar";
const BASE = `${HOST}/consultaDeAlimentos/`;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";

type CliArgs = {
  mode: SearchMode;
  codigo: string;
  from: number;
  to: number; // 0 = until last page reported by the server
  delayMs: number;
  outDir: string;
  timeoutMs: number;
  denominacion: string;
  marca: string;
  resume: boolean;
};

function parseArgs(argv: string[]): CliArgs {
  const a: CliArgs = {
    mode: "registros",
    codigo: "25",
    from: 1,
    to: 0,
    delayMs: 200,
    outDir: "/tmp/sifega-probe/search",
    timeoutMs: 60_000,
    denominacion: "",
    marca: "",
    resume: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--resume") { a.resume = true; }
    else if (arg === "--mode" && next) { a.mode = next as SearchMode; i += 1; }
    else if (arg === "--codigo" && next) { a.codigo = next; i += 1; }
    else if (arg === "--from" && next) { a.from = Number(next); i += 1; }
    else if (arg === "--to" && next) { a.to = Number(next); i += 1; }
    else if (arg === "--delay" && next) { a.delayMs = Math.max(0, Number(next)); i += 1; }
    else if (arg === "--out" && next) { a.outDir = next; i += 1; }
    else if (arg === "--timeout" && next) { a.timeoutMs = Math.max(1000, Number(next)); i += 1; }
    else if (arg === "--denominacion" && next) { a.denominacion = next; i += 1; }
    else if (arg === "--marca" && next) { a.marca = next; i += 1; }
  }
  return a;
}

async function createSession(timeoutMs: number): Promise<string> {
  const res = await fetch(new URL("index.php", BASE), {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("no PHPSESSID returned");
  return cookie;
}

function buildQuery(args: CliArgs): string {
  const q = new URLSearchParams();
  q.set("tipo-busqueda", args.mode);
  q.set("options", "3");
  for (const k of ["rb", "id1", "arrTipo", "pagina"]) q.set(k, "");
  q.set("codigo", args.codigo);
  q.set("codigo_pais", "0");
  q.set("rnpa", "");
  q.set("denominacion", args.denominacion);
  q.set("fantasia", "");
  q.set("marca", args.marca);
  q.set("vigencia", "0");
  for (const k of ["rne_titular", "razon_social_titular", "rne_elaborador", "razon_social_elaborador", "rne_participe", "razon_social_participe"]) q.set(k, "");
  for (const k of ["producto", "pais", "pais-destino", "pais-procedencia", "rubro", "categoria-producto", "comercializacion_inal", "poblacion_destino_inal", "condicion_inal", "clave_inal", "atributo_inal"]) q.set(k, "0");
  return q.toString();
}

async function fetchPage(cookie: string, args: CliArgs, page: number): Promise<string> {
  const params = new URLSearchParams();
  params.set("xajax", "search");
  params.set("xajaxr", String(Date.now()));
  params.append("xajaxargs[]", `<xjxquery><q>${buildQuery(args)}</q></xjxquery>`);
  if (page > 1) params.append("xajaxargs[]", String(page));
  const res = await fetch(new URL("index.server.php", BASE), {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/x-www-form-urlencoded",
      "x-requested-with": "XMLHttpRequest",
      "user-agent": USER_AGENT,
      referer: BASE,
    },
    body: params.toString(),
    signal: AbortSignal.timeout(args.timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on page ${page}`);
  return res.text();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(args.outDir, { recursive: true });
  const cookie = await createSession(args.timeoutMs);

  const outPath = join(args.outDir, `${args.mode}-${args.codigo}.jsonl`);
  const cursorPath = join(args.outDir, `${args.mode}-${args.codigo}.cursor`);

  // Resume: skip past the last checkpointed page (its rows are already written).
  if (args.resume) {
    try {
      const cur = Number((await readFile(cursorPath, "utf8")).trim());
      if (Number.isFinite(cur) && cur >= args.from) {
        args.from = cur + 1;
        console.log(`resuming codigo=${args.codigo} mode=${args.mode} from page ${args.from}`);
      }
    } catch { /* no cursor yet */ }
  }

  // Probe page 1 to learn the total page count. `registros` reports a reliable
  // lastPageSearch; `informacionNutricional` under-reports it, so for that mode
  // (when --to is not given) we crawl until a page returns no rows.
  const first = parseSearchResponse(await fetchPage(cookie, args, args.from));
  const untilEmpty = args.to === 0 && args.mode === "informacionNutricional";
  const HARD_CAP = 20_000;
  const lastPage = args.to > 0 ? args.to : untilEmpty ? HARD_CAP : first.totalPages;
  console.log(`mode=${args.mode} codigo=${args.codigo} totalPages=${first.totalPages} untilEmpty=${untilEmpty} crawling ${args.from}..${lastPage === HARD_CAP ? "(empty)" : lastPage}`);

  // Stream rows to JSONL (append) and checkpoint the last completed page, so a
  // multi-hour run survives a crash and can resume with --resume.
  let rows = 0;
  let empties = 0; // consecutive empty pages (tolerate transient gaps)
  let buffer = "";

  for (let page = args.from; page <= lastPage; page += 1) {
    let xml: string;
    try {
      xml = page === args.from ? "" : await fetchPage(cookie, args, page);
    } catch (error) {
      console.error(`page=${page} error=${error instanceof Error ? error.message : String(error)}`);
      await sleep(Math.max(args.delayMs, 1000));
      page -= 1; // retry this page
      continue;
    }
    const parsed = page === args.from ? first : parseSearchResponse(xml);
    const products = parseProductsFromHtml(parsed.resultsHtml, args.mode);
    let pageRows = 0;
    for (const p of products) {
      if (!p.rnpa && !p.denominacion) continue; // skip placeholder/empty rows
      buffer += JSON.stringify({
        mode: args.mode,
        codigo: args.codigo,
        page,
        province: fix(p.province),
        rnpa: fix(p.rnpa),
        denominacion: fix(p.denominacion),
        nombreFantasia: fix(p.nombreFantasia),
        marca: fix(p.marca),
        titular: fix(p.titular),
        estado: fix(p.estado),
        detailToken: extractDetailToken(p.detailUrl),
        detailUrl: p.detailUrl,
        extra: fixExtra(p.extra),
        rawCells: p.rawCells ? p.rawCells.map((c) => fix(c) ?? "") : null,
      }) + "\n";
      rows += 1;
      pageRows += 1;
    }
    if (buffer) { await appendFile(outPath, buffer); buffer = ""; }
    await writeFile(cursorPath, String(page));
    if (page % 25 === 0 || page === lastPage) {
      console.log(`page=${page}/${lastPage === HARD_CAP ? "(empty)" : lastPage} rows=${rows}`);
    }
    if (pageRows === 0) {
      empties += 1;
      if (untilEmpty && empties >= 2) {
        console.log(`stopping after ${empties} empty pages at ${page}`);
        break;
      }
    } else {
      empties = 0;
    }
    if (args.delayMs) await sleep(args.delayMs);
  }

  console.log(`done rows=${rows} out=${outPath}`);
}

void main();
