// Syncs metadata (description + dimensions spec line, category, item weight, and shipping weight) of
// pieces already in a stage's Square catalog from a batch file, preserving photos, stock counts and prices.
// Without --go it only prints what would change (plus parsed 3D dimensions and Google taxonomy category).
//   node scripts/update-items.mjs scripts/items/2026-10-13.json --stage staging        dry run
//   node scripts/update-items.mjs scripts/items/2026-10-13.json --stage staging --go   update staging
//   node scripts/update-items.mjs scripts/items/2026-10-13.json --go                   update production
// Options: --only "<name>" updates one piece.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { currentStage } from "./stage.mjs";
import { squareClient, squareErrorMessage } from "./square-client.mjs";
import { ensureCatalogAttributes, SHIP_LB_KEY, ITEM_LB_KEY } from "./ship-weight-attribute.mjs";
import { submitIndexNow } from "./indexnow.mjs";
import { parseDimensions, googleCategoryFor } from "../backend/src/piece-page.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const file = args.find((a) => a.endsWith(".json"));
if (!file) throw new Error("Usage: node scripts/update-items.mjs <batch.json> [--stage staging] [--only <name>] [--go]");
const GO = args.includes("--go");
const stage = currentStage();
const batch = JSON.parse(readFileSync(file, "utf8"));
const items = batch.items.filter((it) => !opt("--only") || it.name === opt("--only"));
if (!items.length) throw new Error(`No item named "${opt("--only")}" in ${file}`);

const itemLbOf = (it) => (it.itemLb > 0 ? +Number(it.itemLb).toFixed(2) : it.itemOz > 0 ? +(Number(it.itemOz) / 16).toFixed(2) : null);
const attrVal = (obj, key) => {
  const v = Object.values(obj.customAttributeValues ?? {}).find((x) => x?.key === key);
  return v?.numberValue !== undefined ? Number(v.numberValue) : null;
};

console.log(
  `${GO ? "Updating" : "Dry run (add --go to update)"}: metadata of ${items.length} items in Square ${stage.squareEnv} for stage "${stage.name}"`,
);
const square = await squareClient(stage);

try {
  const byName = new Map();
  const categories = new Map();
  for await (const o of await square.catalog.list({ types: "ITEM,CATEGORY" })) {
    if (o.isDeleted) continue;
    if (o.type === "ITEM") byName.set(o.itemData.name, o.id);
    else categories.set(o.categoryData.name, o.id);
  }

  const attrs = await ensureCatalogAttributes(square, { dryRun: !GO });
  if (attrs.itemLb.created) console.log(`"Item weight (lb)" attribute: ${GO ? "created" : "would be created"}`);
  if (attrs.shipLb.created) console.log(`"Ship weight (lb)" attribute: ${GO ? "created" : "would be created"}`);

  for (const name of new Set(items.map((i) => i.category).filter(Boolean))) {
    if (categories.has(name)) continue;
    console.log(`category ${name}: ${GO ? "created" : "would be created"}`);
    if (!GO) continue;
    const { catalogObject } = await square.catalog.object.upsert({
      idempotencyKey: randomUUID(),
      object: { type: "CATEGORY", id: "#category", categoryData: { name } },
    });
    categories.set(name, catalogObject.id);
  }

  const updatedIds = [];

  for (const it of items) {
    const id = byName.get(it.name);
    if (!id) {
      console.log(`skip   ${it.name} (not in the catalog)`);
      continue;
    }
    const spec = [it.clay ?? batch.clay, it.glaze ?? batch.glaze, it.size].filter(Boolean).join(" · ");
    const description = [spec, it.description ?? batch.description].filter(Boolean).join("\n");
    const itemLb = itemLbOf(it);
    const shipLb = it.shipLb > 0 ? Number(it.shipLb) : null;
    const dims = parseDimensions({ ...it, description });
    const gpc = googleCategoryFor({ ...it, description });

    const { object: current } = await square.catalog.object.get({ objectId: id });
    const changes = [];
    if ((current.itemData.description ?? "") !== description) changes.push(`description`);
    const categoryId = it.category ? categories.get(it.category) : null;
    const currentCatId = current.itemData.reportingCategory?.id ?? current.itemData.categories?.[0]?.id ?? null;
    if (it.category && currentCatId !== categoryId) changes.push(`category -> ${it.category}`);
    if (itemLb !== null && attrVal(current, ITEM_LB_KEY) !== itemLb)
      changes.push(`itemLb: ${attrVal(current, ITEM_LB_KEY) ?? "none"} -> ${itemLb}`);
    if (shipLb !== null && attrVal(current, SHIP_LB_KEY) !== shipLb)
      changes.push(`shipLb: ${attrVal(current, SHIP_LB_KEY) ?? "none"} -> ${shipLb}`);

    const dimSummary = [dims.depth, dims.width, dims.height].filter(Boolean).join("×") + "″";
    const noteMissing = itemLb === null && attrVal(current, ITEM_LB_KEY) === null ? " [note: itemLb not set yet]" : "";
    if (!changes.length) {
      console.log(`same   ${it.name}  [GPC ${gpc.codeValue}, dims ${dimSummary}]${noteMissing}`);
      continue;
    }
    console.log(
      `${GO ? "update" : "would update"} ${it.name} (${id}) [${changes.join(", ")}]  (GPC ${gpc.codeValue}, dims ${dimSummary})${noteMissing}`,
    );
    if (!GO) continue;

    current.itemData.description = description;
    if (categoryId) {
      current.itemData.categories = [{ id: categoryId }];
      current.itemData.reportingCategory = { id: categoryId };
    }
    current.customAttributeValues ??= {};
    if (shipLb !== null) {
      current.customAttributeValues[SHIP_LB_KEY] = {
        ...(current.customAttributeValues[SHIP_LB_KEY] ?? { customAttributeDefinitionId: attrs.shipLb.id }),
        numberValue: String(shipLb),
      };
    }
    if (itemLb !== null) {
      current.customAttributeValues[ITEM_LB_KEY] = {
        ...(current.customAttributeValues[ITEM_LB_KEY] ?? { customAttributeDefinitionId: attrs.itemLb.id }),
        numberValue: String(itemLb),
      };
    }
    await square.catalog.object.upsert({ idempotencyKey: randomUUID(), object: current });
    updatedIds.push(id);
    console.log("       done");
  }

  if (GO && stage.indexable && updatedIds.length) {
    const urls = [`${stage.siteUrl}/`, `${stage.siteUrl}/shop.html`, ...updatedIds.map((id) => `${stage.siteUrl}/p/${id}`)];
    const ix = await submitIndexNow(stage.siteUrl, urls);
    console.log(`IndexNow: ${ix.sent ? `notified (${ix.sent} URLs, HTTP ${ix.status})` : `skipped (${ix.error ?? "no URLs"})`}`);
  }
} catch (err) {
  console.error(squareErrorMessage(err));
  process.exitCode = 1;
}
