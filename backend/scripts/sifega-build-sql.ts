// Build one D1-importable .sql file from the crawl JSONL outputs. Raw HTML stays
// on disk (optionally pushed to R2 later); only structured rows go to D1, into
// fresh sifega_* tables that do not touch the legacy anmat_* cache.
//
// Usage:
//   bun src=backend/scripts/sifega-build-sql.ts \
//     --reg /tmp/sifega-full/reg --nut /tmp/sifega-full/nut \
//     --detail /tmp/sifega-full/detail --out /tmp/sifega-full/load.sql

import { createReadStream } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";

type Args = { reg: string; nut: string; detail: string; out: string };
function parseArgs(argv: string[]): Args {
  const a: Args = { reg: "", nut: "", detail: "", out: "/tmp/sifega-full/load.sql" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i], next = argv[i + 1];
    if (arg === "--reg" && next) { a.reg = next; i += 1; }
    else if (arg === "--nut" && next) { a.nut = next; i += 1; }
    else if (arg === "--detail" && next) { a.detail = next; i += 1; }
    else if (arg === "--out" && next) { a.out = next; i += 1; }
  }
  return a;
}

const q = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "NULL";
  return "'" + String(v).replace(/'/g, "''") + "'";
};
const num = (v: unknown): string => {
  if (v === null || v === undefined || v === "" || v === "-") return "NULL";
  const s = String(v).replace(",", ".").match(/-?\d+(?:\.\d+)?/);
  return s ? s[0] : "NULL";
};

async function* readJsonl(dir: string, prefix: string): AsyncGenerator<any> {
  let files: string[] = [];
  try { files = (await readdir(dir)).filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl")); } catch { return; }
  for (const f of files) {
    const rl = createInterface({ input: createReadStream(join(dir, f)), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      try { yield JSON.parse(line); } catch { /* skip bad line */ }
    }
  }
}

const SCHEMA = `
DROP TABLE IF EXISTS sifega_products;
DROP TABLE IF EXISTS sifega_nutrition;
DROP TABLE IF EXISTS sifega_detail;
CREATE TABLE sifega_products (
  rnpa TEXT PRIMARY KEY, codigo TEXT, province TEXT, denominacion TEXT,
  nombre_fantasia TEXT, marca TEXT, titular TEXT, estado TEXT, detail_token TEXT, detail_url TEXT
);
CREATE TABLE sifega_nutrition (
  rnpa TEXT PRIMARY KEY, codigo TEXT, province TEXT, categoria TEXT, denominacion TEXT, marca TEXT,
  kcal REAL, unidad TEXT, porcion TEXT, carbohidratos REAL, azucar REAL, proteinas REAL,
  grasas REAL, grasas_totales REAL, grasas_saturadas REAL, grasas_trans REAL, fibra REAL, sodio REAL, raw TEXT
);
CREATE TABLE sifega_detail (
  endpoint TEXT, internal_id INTEGER, rnpa TEXT, vencimiento TEXT, rubro TEXT, categoria TEXT,
  marca TEXT, denominacion TEXT, nombre_fantasia TEXT, titular TEXT, province TEXT,
  ingredientes TEXT, ean TEXT, ean_source TEXT, ean_candidates INTEGER, rne_list TEXT, documents TEXT,
  nutrition_found INTEGER, calories INTEGER, protein_grams TEXT, carbs_grams TEXT, fat_grams TEXT,
  fiber_grams TEXT, sugars_grams TEXT, sodium_mg INTEGER, serving_text TEXT,
  html_sha256 TEXT, html_bytes INTEGER, html_gz_path TEXT,
  PRIMARY KEY (endpoint, internal_id)
);
CREATE INDEX sifega_detail_rnpa_idx ON sifega_detail(rnpa);
CREATE INDEX sifega_detail_ean_idx ON sifega_detail(ean);
CREATE INDEX sifega_products_marca_idx ON sifega_products(marca);
CREATE INDEX sifega_nutrition_marca_idx ON sifega_nutrition(marca);
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const parts: string[] = [SCHEMA];
  const counts = { products: 0, nutrition: 0, detail: 0 };

  // Buffer multi-row INSERTs; flush when the statement nears a byte cap. D1/SQLite
  // reject over-long statements (SQLITE_TOOBIG), and detail rows carry long
  // ingredient text, so size by bytes rather than a fixed row count.
  const MAX_STMT_BYTES = 60_000;
  async function emit<T>(gen: AsyncGenerator<T>, header: string, row: (r: T) => string, seen?: Set<string>, key?: (r: T) => string | null) {
    let buf: string[] = [];
    let bytes = 0;
    const flush = () => { if (buf.length) { parts.push(`${header} VALUES ${buf.join(",")};`); buf = []; bytes = 0; } };
    for await (const r of gen) {
      if (seen && key) { const k = key(r); if (k === null) continue; if (seen.has(k)) continue; seen.add(k); }
      const v = row(r);
      if (buf.length && bytes + v.length > MAX_STMT_BYTES) flush();
      buf.push(v);
      bytes += v.length + 1;
    }
    flush();
  }

  const seenProd = new Set<string>();
  await emit(readJsonl(args.reg, "registros-"),
    "INSERT OR REPLACE INTO sifega_products (rnpa,codigo,province,denominacion,nombre_fantasia,marca,titular,estado,detail_token,detail_url)",
    (r: any) => { counts.products += 1; return `(${q(r.rnpa)},${q(r.codigo)},${q(r.province)},${q(r.denominacion)},${q(r.nombreFantasia)},${q(r.marca)},${q(r.titular)},${q(r.estado)},${q(r.detailToken)},${q(r.detailUrl)})`; },
    seenProd, (r: any) => r.rnpa || null);

  const seenNut = new Set<string>();
  await emit(readJsonl(args.nut, "informacionNutricional-"),
    "INSERT OR REPLACE INTO sifega_nutrition (rnpa,codigo,province,categoria,denominacion,marca,kcal,unidad,porcion,carbohidratos,azucar,proteinas,grasas,grasas_totales,grasas_saturadas,grasas_trans,fibra,sodio,raw)",
    (r: any) => {
      counts.nutrition += 1;
      const e = r.extra || {};
      // Cell order of the live table: ... Proteínas, Grasas Totales, Saturadas, Trans, Fibra, Sodio.
      // The `extra` header map is misaligned (Grasas has colspan=3), so read nutrients by position.
      const c: string[] = r.rawCells || [];
      return `(${q(r.rnpa)},${q(r.codigo)},${q(r.province)},${q(e["Categoría producto"])},${q(r.denominacion)},${q(r.marca)},${num(e["Valor energético (Kcal)"])},${q(e["Unidad"])},${q(e["Porción"])},${num(c[8])},${num(c[9])},${num(c[10])},${num(c[11])},${num(c[11])},${num(c[12])},${num(c[13])},${num(c[14])},${num(c[15])},${q(JSON.stringify(e))})`;
    },
    seenNut, (r: any) => r.rnpa || null);

  await emit(readJsonl(args.detail, "detail-"),
    "INSERT OR REPLACE INTO sifega_detail (endpoint,internal_id,rnpa,vencimiento,rubro,categoria,marca,denominacion,nombre_fantasia,titular,province,ingredientes,ean,ean_source,ean_candidates,rne_list,documents,nutrition_found,calories,protein_grams,carbs_grams,fat_grams,fiber_grams,sugars_grams,sodium_mg,serving_text,html_sha256,html_bytes,html_gz_path)",
    (r: any) => {
      counts.detail += 1;
      return `(${q(r.endpoint)},${r.internalId},${q(r.rnpa)},${q(r.vencimiento)},${q(r.rubro)},${q(r.categoria)},${q(r.marca)},${q(r.denominacion)},${q(r.nombreFantasia)},${q(r.titular)},${q(r.province)},${q(r.ingredientes)},${q(r.ean)},${q(r.eanSource)},${r.eanCandidateCount ?? 0},${q(JSON.stringify(r.rneList ?? []))},${q(JSON.stringify(r.documents ?? []))},${r.nutritionFound ? 1 : 0},${num(r.calories)},${q(r.proteinGrams)},${q(r.carbsGrams)},${q(r.fatGrams)},${q(r.fiberGrams)},${q(r.sugarsGrams)},${num(r.sodiumMg)},${q(r.servingText)},${q(r.htmlSha256)},${r.htmlBytes ?? 0},${q(r.htmlGzPath)})`;
    });

  await writeFile(args.out, parts.join("\n"));
  console.log(`wrote ${args.out} products=${counts.products} nutrition=${counts.nutrition} detail=${counts.detail}`);
}

void main();
