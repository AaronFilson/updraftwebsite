// Builds a verified Pinterest Business "Bulk create Pins" CSV from the live shop catalog,
// mapping each available piece to its themed Pinterest board, checking primary photo dimensions >= 1000px,
// and tagging each destination link with a unique utm_content slug so Pinterest never deduplicates rows.
//   npm run pinterest-csv                                  all available pieces -> .cache/pinterest/catalog-pins.csv
//   npm run pinterest-csv -- --since 2026-12-01            only pieces updated on/after date
//   npm run pinterest-csv -- --out /path/to/pins.csv       custom output path
//   npm run pinterest-csv -- --board "Custom Board Name"   override target board
//   npm run pinterest-csv -- --no-verify-images            skip HTTP image dimension verification
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { colorOf, specLine, descriptionRest } from "../backend/src/piece-page.mjs";
import { currentStage } from "./stage.mjs";

const HEADER = ["Title", "Media URL", "Pinterest board", "Thumbnail", "Description", "Link", "Publish date", "Keywords"];

const slugify = (s = "") =>
  String(s)
    .toLowerCase()
    .replace(/['’"]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, 48) || "piece";

const clip = (s, max) => {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > Math.floor(max * 0.5) ? cut.slice(0, sp) : cut).replace(/[.,;:!?-]+$/, "")}…`;
};

const csvCell = (v = "") => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function materialWord(item) {
  const text = `${item.name ?? ""} ${item.description ?? ""}`;
  if (/porcelain/i.test(text)) return "porcelain";
  if (/stoneware/i.test(text)) return "stoneware";
  return "ceramic";
}

/** Maps a catalog item to its live board on https://www.pinterest.com/afilsonceramics/. */
export function pinterestBoardFor(item) {
  const cat = String(item.category ?? "").trim();
  const name = String(item.name ?? "").trim();
  if (/^bowls$/i.test(cat) || /\bbowls?\b/i.test(name)) return "Handmade Porcelain & Stoneware Bowls";
  if (/^(vases|planters)$/i.test(cat) || /\b(vases?|planters?|bottles?|vessels?)\b/i.test(name)) {
    return "Handmade Ceramic Vases & Home Decor";
  }
  return "Handmade Pottery Gifts & Tableware";
}

function pinTitleFor(item) {
  const name = String(item.name ?? "").trim();
  const mat = materialWord(item);
  const cat = String(item.category ?? "").toLowerCase();
  const noun = /\bbowl/i.test(name)
    ? "bowl"
    : /\bvase/i.test(name)
      ? "vase"
      : /\bplate/i.test(name)
        ? "plate"
        : /\bdish/i.test(name)
          ? "dish"
          : /\bmug|cup/i.test(name)
            ? "mug"
            : /\bcoaster/i.test(name)
              ? "coasters"
              : cat.includes("set")
                ? "pottery set"
                : "pottery";
  const rich = `${name} — Handmade ${mat} ${noun}`;
  return rich.length <= 100 ? rich : clip(name, 100);
}

function pinDescriptionFor(item) {
  const spec = specLine(item.description);
  const rest = descriptionRest(item.description).join(" ");
  const joined = [spec ? (/[.!?]$/.test(spec) ? spec : `${spec}.`) : "", rest].filter(Boolean).join(" ");
  const base = joined || `One-of-a-kind handmade ${materialWord(item)} pottery by Aaron Filson at Updraft Pottery Studio in Tacoma, WA.`;
  return clip(base, 500);
}

function pinKeywordsFor(item) {
  const mat = materialWord(item);
  const color = colorOf(item)?.toLowerCase();
  const cat = String(item.category ?? "").toLowerCase();
  const tags = [
    `handmade ${mat} pottery`,
    ...(color ? [`${color} glaze`] : []),
    ...(cat && cat !== "sets" ? [`handmade ${cat.replace(/&/g, "and")}`] : []),
    "wheel thrown ceramics",
    "one of a kind pottery",
    "Tacoma pottery",
  ];
  return [...new Set(tags)].join(", ");
}

/**
 * Formats available catalog items into Pinterest's Bulk Create CSV schema.
 * @param {any[]} items
 * @param {{ siteUrl?: string, boardOverride?: string, since?: string }} [opts]
 */
export function buildPinterestCsv(items, { siteUrl = "https://updraftpotterystudio.com", boardOverride = "", since = "" } = {}) {
  const base = siteUrl.replace(/\/$/, "");
  const eligible = items.filter((item) => {
    const inStock = (item.variations ?? []).some((v) => (v.stock ?? null) !== 0);
    if (!inStock) return false;
    const photo = item.images?.[0] ?? item.image;
    if (!photo) return false;
    if (since && item.updatedAt && item.updatedAt.slice(0, 10) < since) return false;
    return true;
  });

  const rows = eligible.map((item) => {
    const mediaUrl = item.images?.[0] ?? item.image;
    const board = boardOverride || pinterestBoardFor(item);
    const title = pinTitleFor(item);
    const description = pinDescriptionFor(item);
    const slug = `${slugify(item.name)}-${String(item.id).slice(-6).toLowerCase()}`;
    const link = `${base}/p/${encodeURIComponent(item.id)}?utm_source=pinterest&utm_medium=pin&utm_content=${slug}`;
    const keywords = pinKeywordsFor(item);
    return { id: item.id, name: item.name, title, mediaUrl, board, description, link, keywords };
  });

  const csv =
    [
      HEADER.join(","),
      ...rows.map((r) => [r.title, r.mediaUrl, r.board, "", r.description, r.link, "", r.keywords].map(csvCell).join(",")),
    ].join("\n") + "\n";

  return { csv, rows };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const since = opt("--since") ?? "";
  const boardOverride = opt("--board") ?? "";
  const verifyImages = !args.includes("--no-verify-images");
  const stage = currentStage();
  const outPath = path.resolve(opt("--out") ?? path.join(".cache", "pinterest", "catalog-pins.csv"));

  const res = await fetch(`${stage.siteUrl}/api/catalog`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GET ${stage.siteUrl}/api/catalog -> HTTP ${res.status}`);
  const { items = [] } = await res.json();

  const { csv, rows } = buildPinterestCsv(items, { siteUrl: stage.siteUrl, boardOverride, since });
  if (!rows.length) {
    console.log("No matching in-stock items found for Pinterest CSV export.");
    process.exit(0);
  }

  if (verifyImages) {
    for (const r of rows) {
      const imgRes = await fetch(r.mediaUrl, { signal: AbortSignal.timeout(15_000) });
      if (!imgRes.ok) throw new Error(`Photo fetch failed (${imgRes.status}) for ${r.name}: ${r.mediaUrl}`);
      const meta = await sharp(Buffer.from(await imgRes.arrayBuffer())).metadata();
      if ((meta.width ?? 0) < 1000 || (meta.height ?? 0) < 1000) {
        console.warn(`WARNING: ${r.name} primary photo is ${meta.width}×${meta.height} (< 1000px recommended by Pinterest)`);
      }
    }
  }

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, csv);
  console.log(`Wrote ${rows.length} Pinterest pin(s) to ${outPath}`);
}
