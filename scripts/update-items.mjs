// Updates the description (spec line + body copy) of pieces already in a stage's Square catalog
// from a batch file, preserving photos, stock counts, variations, categories and shipping weights.
// Without --go it only prints what would change.
//   node scripts/update-items.mjs scripts/items/2026-10-13.json --stage staging        dry run
//   node scripts/update-items.mjs scripts/items/2026-10-13.json --stage staging --go   update staging
//   node scripts/update-items.mjs scripts/items/2026-10-13.json --go                   update production
// Options: --only "<name>" updates one piece.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { currentStage } from "./stage.mjs";
import { squareClient, squareErrorMessage } from "./square-client.mjs";
import { submitIndexNow } from "./indexnow.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const file = args.find((a) => a.endsWith(".json"));
if (!file) throw new Error("Usage: node scripts/update-items.mjs <batch.json> [--stage staging] [--only <name>] [--go]");
const GO = args.includes("--go");
const stage = currentStage();
const batch = JSON.parse(readFileSync(file, "utf8"));
const items = batch.items.filter((it) => !opt("--only") || it.name === opt("--only"));
if (!items.length) throw new Error(`No item named "${opt("--only")}" in ${file}`);

console.log(
  `${GO ? "Updating" : "Dry run (add --go to update)"}: descriptions of ${items.length} items in Square ${stage.squareEnv} for stage "${stage.name}"`,
);
const square = await squareClient(stage);

try {
  const byName = new Map();
  for await (const o of await square.catalog.list({ types: "ITEM" })) if (!o.isDeleted) byName.set(o.itemData.name, o.id);
  const updatedIds = [];

  for (const it of items) {
    const id = byName.get(it.name);
    if (!id) {
      console.log(`skip   ${it.name} (not in the catalog)`);
      continue;
    }
    const spec = [it.clay ?? batch.clay, it.glaze ?? batch.glaze, it.size].filter(Boolean).join(" · ");
    const description = [spec, it.description ?? batch.description].filter(Boolean).join("\n");
    const { object: current } = await square.catalog.object.get({ objectId: id });
    if (current.itemData.description === description) {
      console.log(`same   ${it.name}`);
      continue;
    }
    console.log(`${GO ? "update" : "would update"} ${it.name} (${id}):`);
    console.log(`  was: ${JSON.stringify(current.itemData.description ?? "")}`);
    console.log(`  now: ${JSON.stringify(description)}`);
    if (!GO) continue;
    current.itemData.description = description;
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
