// SIFeGA (ex-ANMAT, now SENASA) product crawler.
//
// After Decreto 697/26 moved INAL into SENASA, the public food registry search
// moved from http://inal.sifega.anmat.gob.ar/consultadealimentos/ to
// https://sifega.senasa.gob.ar/consultaDeAlimentos/ (note the case). The detail
// pages for the national (INAL) registry are served by two endpoints that take a
// sequential internal id (obfuscated into a base64 "token"):
//   - consultaProductoExpo  (national RNPA records)
//   - consultaProductoImpo  (imported RNPA records)
// Both render the same full record: titular, establishments, ingredients, the
// nutrition table and the label (where an EAN usually appears). We reuse the
// repo's existing HTML/EAN parsers, which are regex-over-text and already match
// these labels.
//
// This script enumerates an id range on one endpoint, fetches each detail page,
// parses it, and writes raw HTML + a parsed JSON record per id under --out, plus
// a single batch.jsonl for easy loading. It is intentionally polite: bounded
// concurrency and a per-request delay.
//
// Usage:
//   bun src=backend/scripts/sifega-crawl.ts \
//     --endpoint expo --from 1 --to 300 --concurrency 6 --delay 150 \
//     --out /tmp/sifega-probe/batch-expo
//
// It does NOT write to any database; loading is a separate, reviewable step.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  extractProductMetadataFromHtml,
  htmlToText,
  parseNutritionFromHtml,
  sha256Hex,
} from "../src/providers/anmat/html";
import { parseEansFromHtmlText } from "../src/providers/anmat/ean-parser";

const HOST = "https://sifega.senasa.gob.ar";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";

// id -> obfuscated token. Reverse-engineered from the live site:
// token = base64("key_token" + LEN + DIGITS + CHECKSUM + "key_token")
// where each decimal digit maps to a letter and CHECKSUM = digitSum * 1679524.
const DIGIT_TO_LETTER: Record<string, string> = {
  "0": "r", "1": "a", "2": "d", "3": "c", "4": "z",
  "5": "m", "6": "l", "7": "q", "8": "x", "9": "h",
};

function idToToken(id: number): string {
  const s = String(id);
  const body = s
    .split("")
    .map((d) => DIGIT_TO_LETTER[d])
    .join("");
  const len = DIGIT_TO_LETTER[String(s.length)];
  const checksum = s.split("").reduce((a, d) => a + Number(d), 0) * 1679524;
  return Buffer.from(`key_token${len}${body}${checksum}key_token`, "utf8").toString("base64");
}

type Endpoint = "expo" | "impo";

type CliArgs = {
  endpoint: Endpoint;
  from: number;
  to: number;
  concurrency: number;
  delayMs: number;
  outDir: string;
  timeoutMs: number;
};

function parseArgs(argv: string[]): CliArgs {
  const a: CliArgs = {
    endpoint: "expo",
    from: 1,
    to: 300,
    concurrency: 6,
    delayMs: 150,
    outDir: "/tmp/sifega-probe/batch",
    timeoutMs: 30_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--endpoint" && next) { a.endpoint = next as Endpoint; i += 1; }
    else if (arg === "--from" && next) { a.from = Number(next); i += 1; }
    else if (arg === "--to" && next) { a.to = Number(next); i += 1; }
    else if (arg === "--concurrency" && next) { a.concurrency = Math.max(1, Number(next)); i += 1; }
    else if (arg === "--delay" && next) { a.delayMs = Math.max(0, Number(next)); i += 1; }
    else if (arg === "--out" && next) { a.outDir = next; i += 1; }
    else if (arg === "--timeout" && next) { a.timeoutMs = Math.max(1000, Number(next)); i += 1; }
  }
  return a;
}

function endpointPath(endpoint: Endpoint): string {
  return endpoint === "impo"
    ? "/consultaProductoImpo/index.php"
    : "/consultaProductoExpo/index.php";
}

async function fetchDetail(endpoint: Endpoint, id: number, timeoutMs: number): Promise<string | null> {
  const token = idToToken(id);
  const body = new URLSearchParams();
  body.set("id1", token);
  const res = await fetch(new URL(endpointPath(endpoint), HOST), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": USER_AGENT,
      accept: "text/html",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const html = await res.text();
  // Empty/absent records come back as a tiny stub ("Acceso denegado" or 15 bytes).
  if (html.length < 200 || /Acceso denegado/i.test(html)) {
    return null;
  }
  return html;
}

type ParsedRecord = {
  endpoint: Endpoint;
  internalId: number;
  rnpa: string | null;
  denominacion: string | null;
  nombreFantasia: string | null;
  marca: string | null;
  titular: string | null;
  province: string | null;
  nutritionFound: boolean;
  calories: number | null;
  proteinGrams: string | null;
  carbsGrams: string | null;
  fatGrams: string | null;
  fiberGrams: string | null;
  sugarsGrams: string | null;
  sodiumMg: number | null;
  servingText: string | null;
  servingQuantity: number | null;
  servingUnit: string | null;
  ean: string | null;
  eanSource: string | null;
  eanCandidateCount: number;
  htmlSha256: string;
  htmlBytes: number;
};

function parse(endpoint: Endpoint, id: number, html: string): ParsedRecord {
  const text = htmlToText(html);
  const meta = extractProductMetadataFromHtml(text, {});
  const nutrition = parseNutritionFromHtml(html);
  const ean = parseEansFromHtmlText(html, { includeHtmlAny: true });
  return {
    endpoint,
    internalId: id,
    rnpa: meta.rnpa ?? null,
    denominacion: meta.denominacion ?? null,
    nombreFantasia: meta.nombreFantasia ?? null,
    marca: meta.marca ?? null,
    titular: meta.titular ?? null,
    province: meta.province ?? null,
    nutritionFound: nutrition.nutritionFound,
    calories: nutrition.calories,
    proteinGrams: nutrition.proteinGrams,
    carbsGrams: nutrition.carbsGrams,
    fatGrams: nutrition.fatGrams,
    fiberGrams: nutrition.fiberGrams,
    sugarsGrams: nutrition.sugarsGrams,
    sodiumMg: nutrition.sodiumMg,
    servingText: nutrition.servingText,
    servingQuantity: nutrition.servingQuantity,
    servingUnit: nutrition.servingUnit,
    ean: ean.bestEan,
    eanSource: ean.bestSource,
    eanCandidateCount: ean.candidates.length,
    htmlSha256: sha256Hex(html),
    htmlBytes: Buffer.byteLength(html, "utf8"),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(join(args.outDir, "html"), { recursive: true });

  const ids: number[] = [];
  for (let id = args.from; id <= args.to; id += 1) ids.push(id);

  const records: ParsedRecord[] = [];
  let found = 0;
  let empty = 0;
  let errors = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < ids.length) {
      const id = ids[cursor];
      cursor += 1;
      try {
        const html = await fetchDetail(args.endpoint, id, args.timeoutMs);
        if (!html) {
          empty += 1;
        } else {
          const record = parse(args.endpoint, id, html);
          records.push(record);
          await writeFile(join(args.outDir, "html", `${args.endpoint}-${id}.html`), html);
          found += 1;
        }
      } catch (error) {
        errors += 1;
        console.error(`id=${id} error=${error instanceof Error ? error.message : String(error)}`);
      }
      if (args.delayMs) await sleep(args.delayMs);
      const done = found + empty + errors;
      if (done % 50 === 0) {
        console.log(`progress done=${done}/${ids.length} found=${found} empty=${empty} errors=${errors}`);
      }
    }
  }

  await Promise.all(Array.from({ length: args.concurrency }, () => worker()));

  records.sort((a, b) => a.internalId - b.internalId);
  const jsonl = records.map((r) => JSON.stringify(r)).join("\n");
  await writeFile(join(args.outDir, "batch.jsonl"), jsonl);
  await writeFile(
    join(args.outDir, "summary.json"),
    JSON.stringify(
      {
        endpoint: args.endpoint,
        from: args.from,
        to: args.to,
        found,
        empty,
        errors,
        withNutrition: records.filter((r) => r.nutritionFound).length,
        withEan: records.filter((r) => r.ean).length,
      },
      null,
      2,
    ),
  );
  console.log(`done found=${found} empty=${empty} errors=${errors} out=${args.outDir}`);
}

void main();
