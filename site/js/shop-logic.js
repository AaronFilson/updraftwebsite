// The shop's decisions, kept free of the page so they can be unit-tested (site/js/test/).
import { lineMax } from "./cart.js";

/** @typedef {{ variationId: string, itemName: string, variationName?: string, price: number, quantity: number, max?: number }} Line */
/** @typedef {Map<string, { stock: number | null, name: string }>} StockById */

/**
 * Brings a saved cart in line with the latest catalog: drops pieces that sold or disappeared and
 * caps quantities at what is in stock (stock null = no limit).
 * @param {Line[]} lines
 * @param {StockById} stockById
 * @returns {{ lines: Line[], gone: string[] }}
 */
export function reconcile(lines, stockById) {
  const gone = [];
  const kept = [];
  for (const l of lines) {
    const s = stockById.get(l.variationId);
    if (!s || s.stock === 0) {
      gone.push(s?.name ?? l.itemName);
      continue;
    }
    const max = s.stock ?? undefined;
    kept.push({ ...l, max, quantity: Math.min(l.quantity, lineMax({ max })) });
  }
  return { lines: kept, gone };
}

/** @typedef {{ id: string, name: string, description?: string, category?: string | null, image?: string | null, images?: string[], imageCaptions?: string[], variations: { id: string, price: number, stock?: number | null }[] }} Item */

/**
 * Pieces that can still be bought (any option not sold out; no stock count = no limit), up to n.
 * When at least two categories have available pieces, picks round-robin across categories so the
 * home page strip shows variety; otherwise preserves catalog order.
 * @param {Item[]} items
 * @param {number} n
 */
export function availableNow(items, n) {
  const open = items.filter((i) => i.variations.some((v) => (v.stock ?? null) !== 0));
  /** @type {Map<string, Item[]>} */
  const byCat = new Map();
  /** @type {Item[]} */
  const uncategorized = [];
  for (const item of open) {
    const cat = /** @type {any} */ (item).category?.trim();
    if (!cat) {
      uncategorized.push(item);
      continue;
    }
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(item);
  }
  if (byCat.size < 2) return open.slice(0, n);
  const buckets = [...byCat.values()];
  const out = [];
  for (let round = 0; out.length < n; round++) {
    let added = false;
    for (const bucket of buckets) {
      if (round < bucket.length && out.length < n) {
        out.push(bucket[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  for (const item of uncategorized) {
    if (out.length >= n) break;
    out.push(item);
  }
  return out;
}

/** The lowest price among a piece's options that aren't sold out, and whether others cost more. @param {Item} item */
export function fromPrice(item) {
  const prices = item.variations.filter((v) => (v.stock ?? null) !== 0).map((v) => v.price);
  return { price: Math.min(...prices), varies: new Set(prices).size > 1 };
}

/** The first non-empty line of a description: the spec line ("Cone 10 porcelain · celadon · 5½″ × 3″"). */
export const specLine = (/** @type {string} */ description = "") =>
  description
    .split(/\r?\n/)
    .find((l) => l.trim())
    ?.trim() ?? "";

/**
 * Descriptive alt text for a piece photo: custom caption (unless duplicating item.name),
 * else "<Name> — <Spec line>" on photo 1, else "<Name>, photo N" (or "<Name>" when card=true and no spec).
 * @param {{ name?: string, description?: string, imageCaptions?: string[] }} item
 * @param {number} [i]
 * @param {{ card?: boolean }} [opts]
 */
export function photoAlt(item, i = 0, { card = false } = {}) {
  const name = String(item.name ?? "").trim();
  const caption = String(item.imageCaptions?.[i] ?? "").trim();
  if (caption && caption.toLowerCase() !== name.toLowerCase()) {
    const startsWithName =
      Boolean(name) && caption.toLowerCase().startsWith(name.toLowerCase()) && /^[\s,—–\-:·.(]/.test(caption.slice(name.length));
    return !name || startsWithName ? caption : `${name} — ${caption}`;
  }
  const spec = specLine(item.description);
  if (i === 0 && spec) return `${name} — ${spec}`;
  return card && i === 0 ? name : `${name}, photo ${i + 1}`;
}

/** The description after the spec line, as paragraphs. */
export function descriptionRest(/** @type {string} */ description = "") {
  const lines = description.split(/\r?\n/).map((l) => l.trim());
  const first = lines.findIndex(Boolean);
  return first < 0 ? [] : lines.slice(first + 1).filter(Boolean);
}

// Type filters (Square categories) appear once there are enough pieces to need them.
export const FILTER_MIN_PIECES = 8;

/** Piece counts per type, most common first. @param {Item[] & { category?: string | null }[]} items */
export function typeCounts(items) {
  const counts = new Map();
  for (const i of items) if (i.category) counts.set(i.category, (counts.get(i.category) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Show type filters with at least FILTER_MIN_PIECES pieces in two or more types, or whenever the
 * URL already asks for a known type (e.g. from a piece page's category breadcrumb).
 * @param {any[]} items
 * @param {string} [requestedType]
 */
export function showTypeFilters(items, requestedType = "") {
  const types = typeCounts(items);
  if (requestedType && types.some((t) => t.name === requestedType)) return true;
  return items.length >= FILTER_MIN_PIECES && types.length >= 2;
}

/**
 * schema.org list of the shop's pieces, each by its own page (/p/ITEM), which carries the piece's
 * Product data (backend/src/piece-page.mjs): Google looks for products on their own pages.
 * @param {any[]} items
 * @param {string} origin e.g. https://updraftpotterystudio.com
 */
export function productData(items, origin) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: items.map((i, n) => ({ "@type": "ListItem", position: n + 1, url: `${origin}/p/${i.id}`, name: i.name })),
  };
}

/** "A has sold and was removed…" / "A and B have sold and were removed…" @param {string[]} names */
export const goneMessage = (names) =>
  `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} sold and ${names.length > 1 ? "were" : "was"} removed from your cart.`;

/** Appends the right "It was / They were removed" to the server's "just sold" message. */
export const removedMessage = (/** @type {string} */ message, /** @type {number} */ count) =>
  `${message} ${count > 1 ? "They were" : "It was"} removed from your cart.`;

/** @param {Line[]} cart */
export const subtotal = (cart) => cart.reduce((n, l) => n + l.price * l.quantity, 0);

/** Identifies a cart + fulfillment for tax quotes, so an unchanged cart isn't looked up again. */
export const quoteKey = (
  /** @type {Line[]} */ cart,
  /** @type {string} */ fulfillment,
  /** @type {{state: string, postalCode: string, line1: string, line2: string} | null} */ destination = null,
) => JSON.stringify([cart.map((l) => [l.variationId, l.quantity]), fulfillment, destination]);

/** Optional phone: empty is fine, otherwise 10-15 digits in any common format. */
export function phoneOk(/** @type {string} */ value) {
  if (!value.trim()) return true;
  const digits = value.replace(/\D/g, "").length;
  return digits >= 10 && digits <= 15;
}

/** A label's text as it reads in an error message: "ZIP code" stays, "Full name" -> "full name". */
export const fieldName = (/** @type {string} */ labelText) =>
  labelText
    .trim()
    .replace(/\s*\(.*\)$/, "")
    .split(" ")
    .map((w) => (w === w.toUpperCase() ? w : w.toLowerCase()))
    .join(" ");
