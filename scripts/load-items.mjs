// Loads a batch of pieces into a stage's Square catalog: categories, "Ship weight (lb)" and "Item weight (lb)"
// attributes, then each item with its price, description ("<clay> · <glaze> · <size>" + body copy, parsed for
// 3D dimensions), category (mapped to Google's Product Taxonomy), item scale weight, packed shipping weight,
// cropped photos (see scripts/listing-photo.mjs) and a stock count of 1 at the stage's location.
// Without --go it only prints what it would do. Items whose name is already in the catalog are skipped,
// so a run that stopped part way can be run again.
//   node scripts/load-items.mjs scripts/items/2026-10-13.json --stage staging        dry run
//   node scripts/load-items.mjs scripts/items/2026-10-13.json --stage staging --go   load
//   node scripts/load-items.mjs scripts/items/2026-10-13.json --go                   production
// Options: --photos <folder> overrides the batch file's photoDir; --no-warm skips auto-warming photo caches.
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { currentStage } from "./stage.mjs";
import { squareClient, squareErrorMessage } from "./square-client.mjs";
import { ensureCatalogAttributes, SHIP_LB_KEY, ITEM_LB_KEY } from "./ship-weight-attribute.mjs";
import { listingJpeg } from "./listing-photo.mjs";
import { submitIndexNow } from "./indexnow.mjs";
import { warmPhotos } from "./warm-photos.mjs";
import { parseDimensions, googleCategoryFor } from "../backend/src/piece-page.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const file = args.find((a) => a.endsWith(".json"));
if (!file) throw new Error("Usage: node scripts/load-items.mjs <batch.json> [--stage staging] [--photos <folder>] [--no-warm] [--go]");
const GO = args.includes("--go");
const NO_WARM = args.includes("--no-warm");
const stage = currentStage();
const batch = JSON.parse(readFileSync(file, "utf8"));
const photoDir = opt("--photos") ?? batch.photoDir;

const itemLbOf = (it) => (it.itemLb > 0 ? +Number(it.itemLb).toFixed(2) : it.itemOz > 0 ? +(Number(it.itemOz) / 16).toFixed(2) : null);
const specOf = (it) => [it.clay ?? batch.clay, it.glaze ?? batch.glaze, it.size].filter(Boolean).join(" · ");

// Check everything local before touching Square: category, 3D dimensions, item weight, shipping weight, price and photos.
const problems = [];
for (const it of batch.items) {
  const itemLb = itemLbOf(it);
  const dims = parseDimensions({ ...it, description: specOf(it) });
  if (!it.category) problems.push(`${it.name}: missing category`);
  if (!(dims.depth > 0 && dims.width > 0 && dims.height > 0))
    problems.push(
      `${it.name}: missing 3D dimensions (give size like "9½″ × 3¾″" or "14″ × 9″ × 1½″", or dimensions: { length, width, height })`,
    );
  if (!(itemLb > 0)) problems.push(`${it.name}: missing itemLb / itemOz (all product uploads require an item weight)`);
  if (!(it.shipLb > 0)) problems.push(`${it.name}: missing shipLb (all product uploads require a shipping weight in lb)`);
  if (!(it.price > 0) || !it.photos?.length) problems.push(`${it.name}: incomplete entry (needs price and photos)`);
  for (const p of it.photos ?? [])
    if (!existsSync(path.join(photoDir, p))) problems.push(`${it.name}: missing photo ${path.join(photoDir, p)}`);
}
if (problems.length) throw new Error(`Fix the batch file first:\n  ${problems.join("\n  ")}`);

console.log(
  `${GO ? "Loading" : "Dry run (add --go to load)"}: ${batch.items.length} items into Square ${stage.squareEnv} for stage "${stage.name}", location ${stage.squareLocationId}`,
);
const square = await squareClient(stage);
const createdIds = [];
const createdUrls = [];

try {
  const existing = new Set();
  const categories = new Map();
  for await (const o of await square.catalog.list({ types: "ITEM,CATEGORY" })) {
    if (o.isDeleted) continue;
    if (o.type === "ITEM") existing.add(o.itemData.name);
    else categories.set(o.categoryData.name, o.id);
  }

  const attrs = await ensureCatalogAttributes(square, { dryRun: !GO });
  console.log(`"Ship weight (lb)" attribute: ${attrs.shipLb.created ? (GO ? "created" : "would be created") : "already there"}`);
  console.log(`"Item weight (lb)" attribute: ${attrs.itemLb.created ? (GO ? "created" : "would be created") : "already there"}`);

  for (const name of new Set(batch.items.map((i) => i.category))) {
    if (categories.has(name)) continue;
    console.log(`category ${name}: ${GO ? "created" : "would be created"}`);
    if (!GO) continue;
    const { catalogObject } = await square.catalog.object.upsert({
      idempotencyKey: randomUUID(),
      object: { type: "CATEGORY", id: "#category", categoryData: { name } },
    });
    categories.set(name, catalogObject.id);
  }

  for (const it of batch.items) {
    if (existing.has(it.name)) {
      console.log(`skip   ${it.name} (already in the catalog)`);
      continue;
    }
    const spec = specOf(it);
    const description = [spec, it.description ?? batch.description].filter(Boolean).join("\n");
    const itemLb = itemLbOf(it);
    const dims = parseDimensions({ ...it, description });
    const gpc = googleCategoryFor({ ...it, description });
    console.log(
      `${GO ? "create" : "would create"} ${it.name}  $${it.price}  [${it.category} -> GPC ${gpc.codeValue}]  ` +
        `${dims.depth}×${dims.width}×${dims.height}″  item ${itemLb} lb  ship ${it.shipLb} lb  ${it.photos.length} photo(s)`,
    );
    if (!GO) continue;
    const categoryId = categories.get(it.category);
    const { catalogObject: item } = await square.catalog.object.upsert({
      idempotencyKey: randomUUID(),
      object: {
        type: "ITEM",
        id: "#item",
        customAttributeValues: {
          [SHIP_LB_KEY]: { customAttributeDefinitionId: attrs.shipLb.id, numberValue: String(it.shipLb) },
          [ITEM_LB_KEY]: { customAttributeDefinitionId: attrs.itemLb.id, numberValue: String(itemLb) },
        },
        itemData: {
          name: it.name,
          description,
          categories: [{ id: categoryId }],
          reportingCategory: { id: categoryId },
          productType: "REGULAR",
          variations: [
            {
              type: "ITEM_VARIATION",
              id: "#variation",
              itemVariationData: {
                name: "Regular",
                pricingType: "FIXED_PRICING",
                priceMoney: { amount: BigInt(Math.round(it.price * 100)), currency: "USD" },
                trackInventory: true,
              },
            },
          ],
        },
      },
    });
    // Photos in the order listed; the first is the main one.
    for (const [i, photo] of it.photos.entries()) {
      const jpeg = await listingJpeg(path.join(photoDir, photo), batch.crops?.[photo], batch.fill);
      const { image } = await square.catalog.images.create({
        request: {
          idempotencyKey: randomUUID(),
          objectId: item.id,
          isPrimary: i === 0,
          image: { type: "IMAGE", id: "#image", imageData: { name: `${it.name} ${i + 1}`, caption: it.name } },
        },
        imageFile: new Blob([jpeg], { type: "image/jpeg" }),
      });
      if (image?.imageData?.url) createdUrls.push(image.imageData.url);
    }
    await square.inventory.batchCreateChanges({
      idempotencyKey: randomUUID(),
      changes: [
        {
          type: "PHYSICAL_COUNT",
          physicalCount: {
            catalogObjectId: item.itemData.variations[0].id,
            locationId: stage.squareLocationId,
            state: "IN_STOCK",
            quantity: "1",
            occurredAt: new Date().toISOString(),
          },
        },
      ],
    });
    createdIds.push(item.id);
    console.log(`       done: ${item.id}`);
  }
} catch (err) {
  console.error(squareErrorMessage(err));
  process.exitCode = 1;
}
const warmCmd = `npm run warm-photos${stage.name === "prod" ? "" : ` -- --stage ${stage.name}`}`;
if (GO && !process.exitCode && createdIds.length) {
  if (NO_WARM) {
    console.log(`In a minute, once the shop shows the new photos, run: ${warmCmd}`);
  } else {
    try {
      const tally = await warmPhotos(stage, { waitForIds: createdIds, waitForUrls: createdUrls });
      if (tally.failed.length || tally.timedOut) {
        console.log(`Some photos failed to warm; re-run: ${warmCmd}`);
        process.exitCode = 1;
      }
    } catch (err) {
      console.error(err?.message ?? err);
      console.log(`Some photos failed to warm; re-run: ${warmCmd}`);
      process.exitCode = 1;
    }
  }
  if (stage.indexable) {
    const urls = [`${stage.siteUrl}/`, `${stage.siteUrl}/shop.html`, ...createdIds.map((id) => `${stage.siteUrl}/p/${id}`)];
    const ix = await submitIndexNow(stage.siteUrl, urls);
    console.log(`IndexNow: ${ix.sent ? `notified (${ix.sent} URLs, HTTP ${ix.status})` : `skipped (${ix.error ?? "no URLs"})`}`);
  }
}
