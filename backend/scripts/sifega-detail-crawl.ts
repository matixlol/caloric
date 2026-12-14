// SIFeGA detail-page crawler — captures literally everything on each product's
// record page: the full raw HTML (gzip-compressed, so nothing is ever lost and
// any field can be re-parsed later) plus a structured parse of the high-value
// fields (identity, ingredients, EAN, nutrition, establishments, attached-doc
// filenames).
//
// Two id spaces for the INAL national registry, both POST a tokenized id1:
//   consultaProductoExpo  (national)   and   consultaProductoImpo (imported).
// We enumerate an id range on an endpoint; absent ids return a tiny stub.
//
// Streaming + resumable: each found record's HTML is written immediately and a
// per-endpoint cursor file records the last id tried, so a multi-hour run
// resumes with --resume.
//
// Usage:
//   bun src=backend/scripts/sifega-detail-crawl.ts \
//     --endpoint expo --from 1 --to 40000 --concurrency 6 --delay 120 \
//     --out /tmp/sifega-full/detail --resume

import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { join } from "node:path";
import {
  extractField,
  htmlToText,
  parseNutritionFromHtml,
  sha256Hex,
} from "../src/providers/anmat/html";
import { parseEansFromHtmlText } from "../src/providers/anmat/ean-parser";

const HOST = "https://sifega.senasa.gob.ar";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";

const DIGIT_TO_LETTER: Record<string, string> = {
  "0": "r", "1": "a", "2": "d", "3": "c", "4": "z",
  "5": "m", "6": "l", "7": "q", "8": "x", "9": "h",
};
function idToToken(id: number): string {
  const s = String(id);
  const body = s.split("").map((d) => DIGIT_TO_LETTER[d]).join("");
  const len = DIGIT_TO_LETTER[String(s.length)];
  const checksum = s.split("").reduce((a, d) => a + Number(d), 0) * 1679524;
  return Buffer.from(`key_token${len}${body}${checksum}key_token`, "utf8").toString("base64");
}

// expo/impo: INAL national registry on sifega.senasa.gob.ar (POST id1).
// ba: Buenos Aires provincial registry, GET ?<8-digit RNPA> (02500000..02799999).
// assal: Santa Fe (ASSAL) registry, GET ?<integer id>.
// prov-<name>: other provincial SENASA hosts (<name>-sifega.senasa.gob.ar), GET ?<token>.
type Endpoint = string;
type CliArgs = {
  endpoint: Endpoint;
  from: number;
  to: number;
  concurrency: number;
  delayMs: number;
  outDir: string;
  timeoutMs: number;
  resume: boolean;
  maxConsecutiveEmpty: number;
  reparse: boolean;
  idsFile?: string;
};

function parseArgs(argv: string[]): CliArgs {
  const a: CliArgs = {
    endpoint: "expo", from: 1, to: 40000, concurrency: 6, delayMs: 120,
    outDir: "/tmp/sifega-full/detail", timeoutMs: 30_000, resume: false,
    maxConsecutiveEmpty: 0, reparse: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]; const next = argv[i + 1];
    if (arg === "--resume") a.resume = true;
    else if (arg === "--reparse") a.reparse = true;
    else if (arg === "--endpoint" && next) { a.endpoint = next as Endpoint; i += 1; }
    else if (arg === "--from" && next) { a.from = Number(next); i += 1; }
    else if (arg === "--to" && next) { a.to = Number(next); i += 1; }
    else if (arg === "--concurrency" && next) { a.concurrency = Math.max(1, Number(next)); i += 1; }
    else if (arg === "--delay" && next) { a.delayMs = Math.max(0, Number(next)); i += 1; }
    else if (arg === "--out" && next) { a.outDir = next; i += 1; }
    else if (arg === "--timeout" && next) { a.timeoutMs = Math.max(1000, Number(next)); i += 1; }
    else if (arg === "--ids" && next) { a.idsFile = next; i += 1; }
    else if (arg === "--max-empty" && next) { a.maxConsecutiveEmpty = Math.max(0, Number(next)); i += 1; }
  }
  return a;
}

// Detail pages use HTML entities (&oacute;, &ntilde;, &nbsp;, &#243;...). Bun has
// no DOMParser, so html.ts's decodeEntities is a no-op there; decode here before
// field extraction so regexes and stored text are clean.
const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ordm: "º", ordf: "ª",
  deg: "°", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ",
  uuml: "ü", Uuml: "Ü", iquest: "¿", iexcl: "¡", reg: "®", trade: "™", copy: "©",
  auml: "ä", ouml: "ö", agrave: "à", egrave: "è", ccedil: "ç", mdash: "—", ndash: "–",
};
function decodeEnt(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-zA-Z]+);/g, (m, n) => (n in NAMED ? NAMED[n] : m));
}

const path = (e: Endpoint) => e === "impo" ? "/consultaProductoImpo/index.php" : "/consultaProductoExpo/index.php";

function getUrl(e: Endpoint, id: number): string {
  if (e === "ba") return `https://buenosaires-sifega.senasa.gob.ar/consultaProducto/index.php?${String(id).padStart(8, "0")}`;
  if (e === "assal") return `https://www.assal.gov.ar/assa/consultaProducto/index.php?${id}`;
  if (e.startsWith("prov-")) return `https://${e.slice(5)}-sifega.senasa.gob.ar/consultaProducto/index.php?${idToToken(id)}`;
  throw new Error(`unknown endpoint ${e}`);
}

// Provincial servers mix UTF-8 and latin1 pages; decode strictly, fall back.
function decodeBody(buf: ArrayBuffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return new TextDecoder("latin1").decode(buf); }
}

async function fetchDetail(e: Endpoint, id: number, timeoutMs: number): Promise<string | null> {
  let res: Response;
  if (e === "expo" || e === "impo") {
    // Expo takes the obfuscated token; Impo takes the raw integer id.
    const body = new URLSearchParams(); body.set("id1", e === "impo" ? String(id) : idToToken(id));
    res = await fetch(new URL(path(e), HOST), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA, accept: "text/html" },
      body: body.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } else {
    res = await fetch(getUrl(e, id), { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(timeoutMs) });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = decodeBody(await res.arrayBuffer());
  if (html.length < 200 || /Acceso denegado/i.test(html)) return null;
  // Provincial hosts answer unknown ids with a blank template or a PHP exception page.
  if (e !== "expo" && e !== "impo" && (!/RNPA\s+N/i.test(html) || /PHP Exception/i.test(html))) return null;
  return html;
}

function extractIngredients(text: string): string | null {
  const raw =
    extractField(text, /Ingredientes:\s*(.+?)\s*Instrucciones de Preparaci[oó]n/i) ||
    extractField(text, /Ingredientes:\s*(.+?)\s*(?:INFORMACI[OÓ]N NUTRICIONAL|Documentaci[oó]n adjunta)/i) ||
    extractField(text, /Ingredientes:\s*(.+?)\s{3,}/i);
  if (!raw) return null;
  // Empty ingredient fields let the regex bleed into the next label.
  if (/^(Instrucciones de Preparaci|INFORMACI[OÓ]N|Documentaci)/i.test(raw)) return null;
  return raw;
}

function extractDocuments(html: string): string[] {
  const docs = new Set<string>();
  for (const m of html.matchAll(/verAdjunto\(["']([^"']+)["']\)/g)) docs.add(m[1]);
  return [...docs];
}

function extractRne(text: string): string[] {
  const rnes = new Set<string>();
  for (const m of text.matchAll(/\b(\d{2}-\d{6})\b/g)) rnes.add(m[1]);
  return [...rnes];
}

type Record_ = {
  endpoint: Endpoint; internalId: number;
  rnpa: string | null; vencimiento: string | null;
  denominacion: string | null; nombreFantasia: string | null; marca: string | null;
  titular: string | null; province: string | null;
  rubro: string | null; categoria: string | null;
  ingredientes: string | null; rneList: string[];
  nutritionFound: boolean; calories: number | null;
  proteinGrams: string | null; carbsGrams: string | null; fatGrams: string | null;
  fiberGrams: string | null; sugarsGrams: string | null; sodiumMg: number | null;
  servingText: string | null;
  ean: string | null; eanSource: string | null; eanCandidateCount: number;
  documents: string[];
  htmlSha256: string; htmlBytes: number; htmlGzPath: string;
};

// Two detail templates exist. Older pages label it "Nombre de Fantasía", newer
// ones "Nombre Comercial o Fantasía"; the shared extractProductMetadataFromHtml
// only knows the first, so marca/fantasía come back null on newer (often the
// consumer-food) records. These local extractors handle both.
const FANT = "Nombre (?:de Fantas[ií]a|Comercial o Fantas[ií]a)";
function extractFields(text: string) {
  return {
    rnpa: extractField(text, /RNPA\s+N\S*:\s*([0-9-]+)/i),
    denominacion: extractField(text, new RegExp(String.raw`Denominaci[oó]n:\s*(.+?)\s*(?:Modo de Comercializaci[oó]n|Ingredientes:|Instrucciones de)`, "i"))
      || extractField(text, /Denominaci[oó]n:\s*(.+?)\s{3,}/i),
    nombreFantasia: extractField(text, new RegExp(`${FANT}:\\s*(.+?)\\s*Denominaci[oó]n:`, "i")),
    marca: extractField(text, new RegExp(`Marca:\\s*(.+?)\\s*${FANT}:`, "i")),
    titular: extractField(text, /Raz[oó]n Social:\s*(.+?)\s*Provincia:/i),
    province: extractField(text, /Provincia:\s*(.+?)\s*Localidad:/i),
  };
}

function parse(e: Endpoint, id: number, html: string, gzPath: string): Record_ {
  const text = decodeEnt(htmlToText(html));
  const f = extractFields(text);
  const nutrition = parseNutritionFromHtml(html);
  // Registry fichas carry no barcode. Scanning raw HTML "finds" EAN-shaped digits inside
  // asset version strings (formulario.css?version=...), so only look at labelled visible text.
  const ean = parseEansFromHtmlText(text, { includeHtmlAny: false });
  return {
    endpoint: e, internalId: id,
    rnpa: f.rnpa,
    vencimiento: extractField(text, /Fecha de Vencimiento:\s*([0-9/-]+)/i),
    denominacion: f.denominacion,
    nombreFantasia: f.nombreFantasia,
    marca: f.marca,
    titular: f.titular,
    province: f.province,
    rubro: extractField(text, /Rubro de establecimiento:\s*(.+?)\s*Categoria de Producto:/i),
    categoria: extractField(text, /Categoria de Producto:\s*(.+?)\s*Marca:/i),
    ingredientes: extractIngredients(text),
    rneList: extractRne(text),
    nutritionFound: nutrition.nutritionFound,
    calories: nutrition.calories,
    proteinGrams: nutrition.proteinGrams, carbsGrams: nutrition.carbsGrams, fatGrams: nutrition.fatGrams,
    fiberGrams: nutrition.fiberGrams, sugarsGrams: nutrition.sugarsGrams, sodiumMg: nutrition.sodiumMg,
    servingText: nutrition.servingText,
    ean: ean.bestEan, eanSource: ean.bestSource, eanCandidateCount: ean.candidates.length,
    documents: extractDocuments(html),
    htmlSha256: sha256Hex(html), htmlBytes: Buffer.byteLength(html, "utf8"), htmlGzPath: gzPath,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Re-derive the JSONL from already-downloaded HTML (no network). Use after a
// parser improvement so prior crawls pick up the new fields.
async function reparse(args: CliArgs) {
  const htmlDir = join(args.outDir, "html", args.endpoint);
  const jsonlPath = join(args.outDir, `detail-${args.endpoint}.jsonl`);
  const tmpPath = `${jsonlPath}.reparse`;
  let files: string[] = [];
  try { files = (await readdir(htmlDir)).filter((f) => f.endsWith(".html.gz")); } catch { console.log("no html dir"); return; }
  let n = 0, buf = "";
  await writeFile(tmpPath, "");
  for (const f of files) {
    const m = f.match(new RegExp(`^${args.endpoint}-(\\d+)\\.html\\.gz$`));
    if (!m) continue;
    const id = Number(m[1]);
    const html = gunzipSync(await readFile(join(htmlDir, f))).toString("utf8");
    buf += JSON.stringify(parse(args.endpoint, id, html, join("html", args.endpoint, f))) + "\n";
    n += 1;
    if (buf.length > 1_000_000) { await appendFile(tmpPath, buf); buf = ""; }
    if (n % 2000 === 0) console.log(`reparsed ${n}`);
  }
  if (buf) await appendFile(tmpPath, buf);
  await writeFile(jsonlPath, await readFile(tmpPath));
  console.log(`reparse done endpoint=${args.endpoint} records=${n} -> ${jsonlPath}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.reparse) { await reparse(args); return; }
  const htmlDir = join(args.outDir, "html", args.endpoint);
  await mkdir(htmlDir, { recursive: true });
  const jsonlPath = join(args.outDir, `detail-${args.endpoint}.jsonl`);
  const cursorPath = join(args.outDir, `detail-${args.endpoint}${args.idsFile ? ".retry" : ""}.cursor`);

  if (args.resume) {
    try {
      const cur = Number((await readFile(cursorPath, "utf8")).trim());
      if (Number.isFinite(cur) && cur >= args.from) { args.from = cur + 1; console.log(`resuming ${args.endpoint} from id ${args.from}`); }
    } catch { /* none */ }
  }

  let idList: number[] | null = null;
  if (args.idsFile) {
    idList = [...new Set((await readFile(args.idsFile, "utf8")).split(/\s+/).filter(Boolean).map(Number))].sort((x, y) => x - y);
    args.from = 0; args.to = idList.length - 1; args.resume = false;
  }
  let found = 0, empty = 0, errors = 0;
  let nextId = args.from;
  let highestDone = args.from - 1;
  const inflight = new Set<number>();
  let consecutiveEmptyHigh = 0;
  let stop = false;

  // Checkpoint the lowest contiguous completed id.
  const completed = new Set<number>();
  function advanceCursor() {
    while (completed.has(highestDone + 1)) { highestDone += 1; completed.delete(highestDone); }
  }

  async function worker() {
    while (!stop) {
      const idx = nextId;
      if (idx > args.to) return;
      nextId += 1;
      const id = idList ? idList[idx] : idx;
      inflight.add(id);
      try {
        const html = await fetchDetail(args.endpoint, id, args.timeoutMs);
        if (!html) {
          empty += 1;
          consecutiveEmptyHigh = id > highestDone ? consecutiveEmptyHigh + 1 : consecutiveEmptyHigh;
          if (args.maxConsecutiveEmpty > 0 && consecutiveEmptyHigh >= args.maxConsecutiveEmpty) stop = true;
        } else {
          consecutiveEmptyHigh = 0;
          const gzName = `${args.endpoint}-${id}.html.gz`;
          await writeFile(join(htmlDir, gzName), gzipSync(Buffer.from(html, "utf8")));
          const rec = parse(args.endpoint, id, html, join("html", args.endpoint, gzName));
          await appendFile(jsonlPath, JSON.stringify(rec) + "\n");
          found += 1;
        }
      } catch (error) {
        errors += 1;
        console.error(`id=${id} error=${error instanceof Error ? error.message : String(error)}`);
        await appendFile(join(args.outDir, `detail-${args.endpoint}.errors`), `${id}\n`);
      } finally {
        inflight.delete(id);
        completed.add(idx);
        advanceCursor();
      }
      if (idx % 250 === 0) {
        await writeFile(cursorPath, String(highestDone));
        console.log(`progress endpoint=${args.endpoint} highestDone=${highestDone} found=${found} empty=${empty} errors=${errors}`);
      }
      if (args.delayMs) await sleep(args.delayMs);
    }
  }

  await Promise.all(Array.from({ length: args.concurrency }, () => worker()));
  await writeFile(cursorPath, String(highestDone));
  console.log(`done endpoint=${args.endpoint} found=${found} empty=${empty} errors=${errors}`);
}

void main();
