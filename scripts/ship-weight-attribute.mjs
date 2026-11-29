// Creates the "Ship weight (lb)" and "Item weight (lb)" custom attributes on Square items, once per
// Square account. Shipping is priced from ship_lb (backend/src/shipping.mjs) and OfferShippingDetails;
// item_lb is the unpacked scale weight for Google Merchant Center (Product.weight). Fill both in for
// each item in Square Dashboard, or load/update items with scripts/load-items.mjs / update-items.mjs.
//   node scripts/ship-weight-attribute.mjs                     production
//   node scripts/ship-weight-attribute.mjs --stage staging     staging
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { currentStage } from "./stage.mjs";
import { squareClient, squareErrorMessage } from "./square-client.mjs";

export const SHIP_LB_KEY = "ship_lb"; // must match SHIP_LB_KEY in backend/src/catalog.mjs
export const ITEM_LB_KEY = "item_lb"; // must match ITEM_LB_KEY in backend/src/catalog.mjs

const DEFINITIONS = {
  [SHIP_LB_KEY]: {
    id: "#ship_lb",
    name: "Ship weight (lb)",
    description: "Billed weight of the packed box, from the pack-and-ship planner. Shipping is priced from it; empty = pickup only.",
    precision: 1,
  },
  [ITEM_LB_KEY]: {
    id: "#item_lb",
    name: "Item weight (lb)",
    description: "Unpacked scale weight of the piece in pounds (e.g. 1.75), sent to Google Merchant Center as product_weight.",
    precision: 2,
  },
};

async function existingAttrIds(square) {
  const found = new Map();
  for await (const o of await square.catalog.list({ types: "CUSTOM_ATTRIBUTE_DEFINITION" })) {
    if (!o.isDeleted && o.customAttributeDefinitionData?.key) found.set(o.customAttributeDefinitionData.key, o.id);
  }
  return found;
}

async function ensureOne(square, found, key, { dryRun = false } = {}) {
  if (!Object.hasOwn(DEFINITIONS, key)) throw new Error(`Unknown attribute key: ${key}`);
  if (found.has(key)) return { id: found.get(key), created: false };
  if (dryRun) return { id: null, created: true };
  const def = DEFINITIONS[key];
  const { catalogObject } = await square.catalog.object.upsert({
    idempotencyKey: randomUUID(),
    object: {
      type: "CUSTOM_ATTRIBUTE_DEFINITION",
      id: def.id,
      customAttributeDefinitionData: {
        type: "NUMBER",
        name: def.name,
        description: def.description,
        key,
        allowedObjectTypes: ["ITEM"],
        sellerVisibility: "SELLER_VISIBILITY_READ_WRITE_VALUES",
        appVisibility: "APP_VISIBILITY_READ_WRITE_VALUES",
        numberConfig: { precision: def.precision },
      },
    },
  });
  return { id: catalogObject.id, created: true };
}

/** Ensures "Ship weight (lb)" exists in Square and returns { id, created }. */
export async function ensureShipWeightAttribute(square, opts = {}) {
  return ensureOne(square, await existingAttrIds(square), SHIP_LB_KEY, opts);
}

/** Ensures both "Ship weight (lb)" and "Item weight (lb)" exist in Square. */
export async function ensureCatalogAttributes(square, opts = {}) {
  const found = await existingAttrIds(square);
  return {
    shipLb: await ensureOne(square, found, SHIP_LB_KEY, opts),
    itemLb: await ensureOne(square, found, ITEM_LB_KEY, opts),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stage = currentStage();
  try {
    const attrs = await ensureCatalogAttributes(await squareClient(stage));
    for (const { key, res } of [
      { key: SHIP_LB_KEY, res: attrs.shipLb },
      { key: ITEM_LB_KEY, res: attrs.itemLb },
    ]) {
      console.log(`${res.created ? "Created" : "Already there:"} "${DEFINITIONS[key].name}" in Square ${stage.squareEnv} (${res.id}).`);
    }
  } catch (err) {
    console.error(squareErrorMessage(err));
    process.exitCode = 1;
  }
}
