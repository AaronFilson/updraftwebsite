// The page for one piece (/p/<item id>) and the pieces' sitemap (/p/sitemap.xml), drawn from catalog
// items. No Square or AWS here, so scripts/serve.mjs draws the same pages locally from a catalog file.
//
// The page goes into the site's own shell (dist/piece-shell.html, built with the header, footer,
// styles and scripts of every page): the piece replaces [[piece]] in <main>, its title replaces the
// shell's, and its head tags go before </head>. Without a shell it is a plain page that search
// engines are asked not to list, so a passing failure is never what they keep.
import { labelDollars } from "./shipping.mjs";

const SITE_NAME = "Updraft Pottery Studio";
const esc = (s = "") => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// JSON inside a <script> block: "<" written as an escape, so nothing in it can close the tag.
const jsonForScript = (data) => JSON.stringify(data).replace(/</g, "\\u003c");
const money = (cents, currency = "USD") => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
/** A Square photo resized by /api/img (backend/src/images.mjs); widths 400, 800, 1200, 1600. */
const sized = (url, w, f) => `/api/img?u=${encodeURIComponent(url)}&w=${w}&f=${f}`;

/** The first line of a description: the spec line ("Cone 10 porcelain · celadon · 5½″ × 3″"). */
export const specLine = (description = "") =>
  description
    .split(/\r?\n/)
    .find((l) => l.trim())
    ?.trim() ?? "";

/** The description after the spec line, as paragraphs. */
export function descriptionRest(description = "") {
  const lines = description.split(/\r?\n/).map((l) => l.trim());
  const first = lines.findIndex(Boolean);
  return first < 0 ? [] : lines.slice(first + 1).filter(Boolean);
}

const isOpen = (v) => (v.stock ?? null) !== 0;
const photosOf = (item) => (item.images?.length ? item.images : item.image ? [item.image] : []);

/** "$65.00", "From $40.00" (options differ in price) or "Sold". */
export function priceText(item) {
  const open = item.variations.filter(isOpen);
  if (!open.length) return "Sold";
  const low = Math.min(...open.map((v) => v.price));
  return `${new Set(open.map((v) => v.price)).size > 1 ? "From " : ""}${money(low, open[0].currency)}`;
}

const clipDesc = (s, max = 160) => {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[.,;:!?-]+$/, "")}…`;
};

/** Search-result description combining spec line, lead sentence, and studio attribution (<= 160 chars). */
export function metaDescription(item) {
  const spec = specLine(item.description);
  const rest = descriptionRest(item.description)[0] ?? "";
  if (spec && rest) {
    const base = `${spec.endsWith(".") ? spec : `${spec}.`} ${rest}`;
    if (base.includes(SITE_NAME)) return clipDesc(base);
    const ended = /[.!?]$/.test(base) ? base : `${base}.`;
    for (const tail of [` Handmade by ${SITE_NAME}.`, ` ${SITE_NAME}.`]) {
      if (ended.length + tail.length <= 160) return ended + tail;
    }
    return clipDesc(base);
  }
  if (spec) return clipDesc(`${spec.endsWith(".") ? spec : `${spec}.`} Handmade in Tacoma by ${SITE_NAME}.`);
  if (rest) {
    if (rest.includes(SITE_NAME)) return clipDesc(rest);
    const ended = /[.!?]$/.test(rest) ? rest : `${rest}.`;
    const tail = ` Handmade in Tacoma by ${SITE_NAME}.`;
    return clipDesc(ended.length + tail.length <= 160 ? ended + tail : rest);
  }
  return `Handmade in Tacoma by ${SITE_NAME}.`;
}

/** Page <title>, adding "Handmade pottery", clay material, or "Pottery" when it fits <= 60 characters. */
export function pieceTitle(item) {
  const name = String(item.name ?? "").trim();
  if (!/pottery|ceramic|porcelain|stoneware/i.test(name)) {
    const mat = materialOf(item);
    const suffixes = ["Handmade pottery", ...(mat === "Porcelain" || mat === "Stoneware" ? [mat] : []), "Pottery"];
    for (const s of suffixes) {
      const rich = `${name} – ${s} | ${SITE_NAME}`;
      if (rich.length <= 60) return rich;
    }
  }
  return `${name} | ${SITE_NAME}`;
}

/** @type {[RegExp, string][]} */
const COLOR_PATTERNS = [
  [/\bceladon[- ]green\b|\bceladon\b/i, "Celadon green"],
  [/\bolive[- ]brown\b/i, "Olive brown"],
  [/\bsage[- ]green\b/i, "Sage green"],
  [/\bgrey[- ]green\b|\bgray[- ]green\b/i, "Grey-green"],
  [/\bbrown[- ]grey\b|\bbrown[- ]gray\b/i, "Brown-grey"],
  [/\bpale green\b|\bpale\s+(?:custom\s+)?tacoma\s+crackle\b/i, "Pale green"],
  [/\brust[- ]red\b/i, "Rust red"],
  [/\btenmoku\b|\btemmoku\b/i, "Dark brown"],
  [/\bshino\b/i, "Warm white"],
  [/\bwhite\s+porcelain\b|\bwhite\s+glaze\b/i, "White"],
  [/\bcobalt[- ]blue\b|\bcobalt\s+glaze\b/i, "Cobalt blue"],
  [/\bdark brown\b/i, "Dark brown"],
  [/\bwarm brown\b/i, "Warm brown"],
];

/** Infers the glaze color for Product.color / Google Shopping <g:color> from explicit color or glaze copy. */
export function colorOf(item) {
  if (typeof item.color === "string" && item.color.trim()) return item.color.trim();
  const text = `${item.name ?? ""} ${item.description ?? ""}`;
  if (/\bclear\s+glaze\b/i.test(text) && /\bporcelain\b/i.test(text)) return "White";
  for (const [re, label] of COLOR_PATTERNS) if (re.test(text)) return label;
  return null;
}

function materialOf(item) {
  const text = `${item.name ?? ""} ${item.description ?? ""}`;
  if (/porcelain/i.test(text) && /stoneware/i.test(text)) return "Porcelain and stoneware";
  if (/porcelain/i.test(text)) return "Porcelain";
  if (/stoneware/i.test(text)) return "Stoneware";
  return "Ceramic";
}

export function photoAlt(item, i) {
  const name = String(item.name ?? "").trim();
  const caption = String(item.imageCaptions?.[i] ?? "").trim();
  if (caption && caption.toLowerCase() !== name.toLowerCase()) {
    const startsWithName =
      Boolean(name) && caption.toLowerCase().startsWith(name.toLowerCase()) && /^[\s,—–\-:·.(]/.test(caption.slice(name.length));
    return !name || startsWithName ? caption : `${name} — ${caption}`;
  }
  const spec = specLine(item.description);
  return i === 0 && spec ? `${name} — ${spec}` : `${name}, photo ${i + 1}`;
}

function picture(url, { alt, sizes, widths, eager, pinMedia = "", nopin = false }) {
  const set = (f) => widths.map((w) => `${sized(url, w, f)} ${w}w`).join(", ");
  const pin = nopin ? ' data-pin-nopin="true"' : pinMedia ? ` data-pin-media="${esc(pinMedia)}"` : "";
  // data-original: Square's full-size photo, which piece-page.js shows if the resized one can't load.
  return (
    `<picture><source type="image/avif" srcset="${esc(set("avif"))}" sizes="${sizes}">` +
    `<img src="${esc(sized(url, widths[0], "webp"))}" srcset="${esc(set("webp"))}" sizes="${sizes}" width="800" height="800"` +
    ` alt="${esc(alt)}" data-original="${esc(url)}"${pin}${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"></picture>`
  );
}

const FRACTIONS = { "¼": 0.25, "½": 0.5, "¾": 0.75, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875 };
const toInches = (whole, dec, frac) => (dec ? Number(`${whole}.${dec}`) : Number(whole) + (FRACTIONS[frac] ?? 0));
const qvIn = (n) => ({ "@type": "QuantitativeValue", value: +n.toFixed(3), unitCode: "INH" });
const qvLb = (n) => ({ "@type": "QuantitativeValue", value: +Number(n).toFixed(2), unitCode: "LBR" });

export const GOOGLE_TAXONOMY = "https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt";

/** Maps a studio piece to Google's official Product Taxonomy (ID + full path) for Merchant Center. */
export function googleCategoryFor(item) {
  if (item.googleCategory?.codeValue && item.googleCategory?.name) return item.googleCategory;
  const cat = String(item.category ?? "").trim();
  const name = String(item.name ?? "").trim();
  const desc = String(item.description ?? "");
  if (/\bcoasters?\b/i.test(name) || /^coasters$/i.test(cat))
    return { codeValue: "2363", name: "Home & Garden > Kitchen & Dining > Barware > Coasters" };
  if (/^vases$/i.test(cat) || /\bvases?\b/i.test(name)) return { codeValue: "602", name: "Home & Garden > Decor > Vases" };
  if (/^planters$/i.test(cat) || /\b(planters?|flower\s*pots?)\b/i.test(name))
    return { codeValue: "721", name: "Home & Garden > Lawn & Garden > Gardening > Pots & Planters" };
  if (/^(mugs|cups|drinkware)$/i.test(cat) || /\b(mugs?|cups?|tumblers?|yunomi|chawan)\b/i.test(name))
    return { codeValue: "2169", name: "Home & Garden > Kitchen & Dining > Tableware > Drinkware > Mugs" };
  if (/\b(pitchers?|creamers?|carafes?|ewers?)\b/i.test(name) || /^pitchers$/i.test(cat))
    return { codeValue: "3330", name: "Home & Garden > Kitchen & Dining > Tableware > Serveware > Serving Pitchers & Carafes" };
  if (/\b(platters?|trays?)\b/i.test(name) || /^platters$/i.test(cat))
    return { codeValue: "3802", name: "Home & Garden > Kitchen & Dining > Tableware > Serveware > Serving Platters" };
  if (/^plates/i.test(cat) || /\b(plates?|dishes?|saucers?)\b/i.test(name))
    return { codeValue: "3553", name: "Home & Garden > Kitchen & Dining > Tableware > Dinnerware > Plates" };
  if (/^bowls$/i.test(cat) || /\bbowls?\b/i.test(name)) {
    return /\b(raku|decorative\s+only|not\s+food\s+safe)\b/i.test(desc)
      ? { codeValue: "6457", name: "Home & Garden > Decor > Decorative Bowls" }
      : { codeValue: "3498", name: "Home & Garden > Kitchen & Dining > Tableware > Dinnerware > Bowls" };
  }
  if (/^sets$/i.test(cat))
    return { codeValue: "5537", name: "Home & Garden > Kitchen & Dining > Tableware > Dinnerware > Dinnerware Sets" };
  return { codeValue: "11", name: "Home & Garden > Decor > Artwork > Sculptures & Statues" };
}

function parseInchToken(raw) {
  const s = raw.trim();
  if (!s || s.length > 32) return null;
  const m = s.match(
    /^(\d{1,2})(?:\.(\d{1,2})|\s*([¼½¾⅛⅜⅝⅞]))?\s*(?:[″"]|\bin(?:ches)?\b)?\s*(long|length|deep|depth|wide|width|across|diameter|tall|high|height)?$/i,
  );
  if (!m) return null;
  const n = toInches(m[1], m[2], m[3]);
  return n > 0 ? { n, label: (m[4] ?? "").toLowerCase() } : null;
}

const axisOf = (label) => {
  if (label === "long" || label === "length" || label === "deep" || label === "depth") return "depth";
  if (label === "wide" || label === "width" || label === "across" || label === "diameter") return "width";
  if (label === "tall" || label === "high" || label === "height") return "height";
  return "";
};

/**
 * Parses 3D product dimensions ({ depth, width, height } in inches; Schema.org depth = Google product_length)
 * from explicit item.dimensions or the piece's spec line (e.g. "9½″ × 3¾″", "14″ × 9″ × 1½″",
 * "7¼″, 7¾″ and 8″ × 4½″, set of 3", or "5½″ across, set of 3").
 */
export function parseDimensions(item) {
  const explicit = item.dimensions;
  const base = {};
  if (explicit && typeof explicit === "object") {
    const d = Number(explicit.depth ?? explicit.length);
    const w = Number(explicit.width);
    const h = Number(explicit.height);
    if (d > 0) base.depth = d;
    if (w > 0) base.width = w;
    if (h > 0) base.height = h;
    if (base.depth && base.width && base.height) return base;
  }
  const spec = specLine(item.description);
  if (!spec) return base;
  for (const raw of spec.split("·")) {
    const seg = raw
      .trim()
      .replace(/(?:,|\s)\s*\(?set of \d+\)?$/i, "")
      .trim();
    if (!seg || seg.length > 80 || !/[″"]|\bin(?:ches)?\b/i.test(seg) || /\b(oz|ml|lb|kg|cone)\b/i.test(seg)) continue;
    const parts = seg.split(/\s*[×x]\s*/);
    if (parts.length === 3) {
      const toks = parts.map(parseInchToken);
      if (toks.every(Boolean)) {
        /** @type {{ depth?: number, width?: number, height?: number }} */
        const out = {};
        const rest = [];
        for (const t of toks) {
          const ax = axisOf(t.label);
          if (ax === "depth" && !out.depth) out.depth = t.n;
          else if (ax === "width" && !out.width) out.width = t.n;
          else if (ax === "height" && !out.height) out.height = t.n;
          else rest.push(t.n);
        }
        if (!out.depth && rest.length) out.depth = rest.shift();
        if (!out.width && rest.length) out.width = rest.shift();
        if (!out.height && rest.length) out.height = rest.shift();
        return { ...out, ...base };
      }
    }
    if (parts.length === 2) {
      const a = parseInchToken(parts[0]);
      const b = parseInchToken(parts[1]);
      if (a && b) {
        const axA = axisOf(a.label);
        const axB = axisOf(b.label);
        if (axA === "depth" && axB === "width") return { depth: a.n, width: b.n, ...base };
        if (axA === "width" && axB === "depth") return { width: a.n, depth: b.n, ...base };
        const tallFirst =
          axA === "height" ||
          axB === "width" ||
          (!axA && !axB && (item.category === "Vases" || /\b(vase|bottle|pitcher|ewer|cylinder|tower)\b/i.test(item.name ?? "")));
        const [diam, height] = tallFirst ? [b.n, a.n] : [a.n, b.n];
        return { depth: diam, width: diam, height, ...base };
      }
      // Nested / multi-piece sets such as "7¼″, 7¾″ and 8″ × 4½″": largest outer diameter × height.
      const list = parts[0].split(/\s*,\s*|\s+and\s+/i).map(parseInchToken);
      if (list.length > 1 && list.every(Boolean) && b) {
        const diam = Math.max(...list.map((t) => t.n));
        return { depth: diam, width: diam, height: b.n, ...base };
      }
    }
    if (parts.length === 1) {
      const single = parseInchToken(parts[0]);
      if (single && (!single.label || axisOf(single.label) === "width")) {
        return { depth: single.n, width: single.n, ...base };
      }
    }
  }
  return base;
}

/** WA Zone 3 and US Zone 8 label ceilings in whole dollars for one packed parcel, or null when unshippable. */
function shippingRatesFor(shipLb) {
  if (!(shipLb > 0)) return null;
  const maxForZone = (zone) => {
    const ups = labelDollars("ups", zone, shipLb);
    if (ups === null) return null;
    return Math.ceil(Math.max(ups, labelDollars("usps", zone, shipLb) ?? 0));
  };
  const wa = maxForZone(3);
  const us = maxForZone(8);
  return wa === null || us === null ? null : { wa, us };
}

/** OfferShippingDetails for one parcel (WA Zone 3 + US Zone 8 ceiling + packed weight), or doesNotShip when pickup-only. */
function shippingDetailsFor(shipLb) {
  if (!(shipLb > 0)) {
    return {
      "@type": "OfferShippingDetails",
      doesNotShip: true,
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "US" },
    };
  }
  const rates = shippingRatesFor(shipLb);
  if (!rates) return null;
  const { wa, us } = rates;
  const handlingTime = { "@type": "QuantitativeValue", minValue: 1, maxValue: 2, unitCode: "DAY" };
  const weight = qvLb(shipLb);
  return [
    {
      "@type": "OfferShippingDetails",
      weight,
      shippingRate: { "@type": "MonetaryAmount", value: wa.toFixed(2), currency: "USD" },
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "US", addressRegion: "WA" },
      deliveryTime: {
        "@type": "ShippingDeliveryTime",
        handlingTime,
        transitTime: { "@type": "QuantitativeValue", minValue: 1, maxValue: 3, unitCode: "DAY" },
      },
    },
    {
      "@type": "OfferShippingDetails",
      weight,
      shippingRate: { "@type": "MonetaryAmount", value: us.toFixed(2), currency: "USD" },
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "US" },
      deliveryTime: {
        "@type": "ShippingDeliveryTime",
        handlingTime,
        transitTime: { "@type": "QuantitativeValue", minValue: 1, maxValue: 6, unitCode: "DAY" },
      },
    },
  ];
}

/** schema.org data: the Product with an Offer per option, and where it sits in the shop. */
export function structuredData(item, site) {
  const url = `${site}/p/${item.id}`;
  const many = item.variations.length > 1;
  const dims = parseDimensions(item);
  const gpc = googleCategoryFor(item);
  const categoryCode = {
    "@type": "CategoryCode",
    name: gpc.name,
    codeValue: gpc.codeValue,
    inCodeSet: GOOGLE_TAXONOMY,
  };
  const rates = shippingRatesFor(item.shipLb);
  const delivery = rates ? ["https://schema.org/OnSitePickup", "https://schema.org/ParcelService"] : ["https://schema.org/OnSitePickup"];
  const shippingDetails = shippingDetailsFor(item.shipLb);
  const color = colorOf(item);
  const crumbs = [
    { name: "Home", item: `${site}/` },
    { name: "Shop", item: `${site}/shop.html` },
    ...(item.category ? [{ name: item.category, item: `${site}/shop.html?type=${encodeURIComponent(item.category)}` }] : []),
    { name: item.name },
  ];
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Product",
        "@id": `${url}#product`,
        name: item.name,
        description: item.description?.trim() || metaDescription(item),
        url,
        sku: item.id,
        image: photosOf(item).map((p) => site + sized(p, 1200, "jpeg")),
        category: item.category ? [item.category, categoryCode] : categoryCode,
        material: materialOf(item),
        ...(color ? { color } : {}),
        countryOfOrigin: "US",
        ...(dims.depth ? { depth: qvIn(dims.depth) } : {}),
        ...(dims.width ? { width: qvIn(dims.width) } : {}),
        ...(dims.height ? { height: qvIn(dims.height) } : {}),
        ...(item.itemLb > 0 ? { weight: qvLb(item.itemLb) } : {}),
        creator: { "@type": "Person", "@id": `${site}/about.html#aaron`, name: "Aaron Filson", url: `${site}/about.html` },
        brand: { "@type": "Brand", "@id": `${site}/#store`, name: SITE_NAME, url: `${site}/` },
        offers: item.variations.map((v) => ({
          "@type": "Offer",
          ...(many ? { name: v.name } : {}),
          url,
          price: (v.price / 100).toFixed(2),
          priceCurrency: v.currency ?? "USD",
          availability: isOpen(v) ? "https://schema.org/InStock" : "https://schema.org/SoldOut",
          itemCondition: "https://schema.org/NewCondition",
          availableDeliveryMethod: delivery,
          seller: { "@type": "OnlineStore", "@id": `${site}/#store`, name: SITE_NAME, url: `${site}/` },
          // policies.html: returns are not accepted (a piece broken in shipping is refunded).
          hasMerchantReturnPolicy: {
            "@type": "MerchantReturnPolicy",
            "@id": `${site}/policies.html#returns`,
            merchantReturnLink: `${site}/policies.html#returns`,
            applicableCountry: "US",
            returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
          },
          ...(shippingDetails ? { shippingDetails } : {}),
        })),
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${url}#breadcrumb`,
        itemListElement: crumbs.map((c, n) => ({ "@type": "ListItem", position: n + 1, ...c })),
      },
    ],
  };
}

function headTags(item, site) {
  const url = `${site}/p/${item.id}`;
  const photo = photosOf(item)[0];
  const open = item.variations.filter(isOpen);
  return [
    `<meta name="description" content="${esc(metaDescription(item))}">`,
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:type" content="product">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:title" content="${esc(`${item.name} · ${priceText(item)}`)}">`,
    `<meta property="og:description" content="${esc(specLine(item.description) || metaDescription(item))}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(photo ? site + sized(photo, 1200, "jpeg") : `${site}/favicon.svg`)}">`,
    `<meta property="og:image:alt" content="${esc(photoAlt(item, 0))}">`,
    // Read by Facebook and Pinterest for the price on a shared piece.
    ...(open.length
      ? [
          `<meta property="product:price:amount" content="${(Math.min(...open.map((v) => v.price)) / 100).toFixed(2)}">`,
          `<meta property="product:price:currency" content="${esc(open[0].currency ?? "USD")}">`,
        ]
      : []),
    `<meta name="twitter:card" content="summary_large_image">`,
    `<script type="application/ld+json">${jsonForScript(structuredData(item, site))}</script>`,
  ].join("");
}

function rotateList(list, offset) {
  if (list.length <= 1) return list;
  const k = offset % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}

/** Picks up to `limit` available sibling pieces: same category first, rotated deterministically by item.id. */
export function morePieces(item, items, limit = 4) {
  const open = items.filter((i) => i.id !== item.id && i.variations.some(isOpen));
  if (!open.length) return [];
  const same = item.category ? open.filter((i) => i.category === item.category) : [];
  const other = item.category ? open.filter((i) => i.category !== item.category) : open;
  if (open.length <= limit) return [...same, ...other].slice(0, limit);
  let h = 0;
  for (const ch of String(item.id ?? "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return [...rotateList(same, h), ...rotateList(other, h)].slice(0, limit);
}

function moreCard(item) {
  const photo = photosOf(item)[0];
  return (
    `<a class="card product-link" href="/p/${esc(item.id)}">` +
    (photo
      ? picture(photo, { alt: photoAlt(item, 0), sizes: "(max-width: 599px) 46vw, 260px", widths: [400, 800], eager: false, nopin: true })
      : '<div class="ph"></div>') +
    `<div class="card-body"><h3>${esc(item.name)}</h3><span class="price">${esc(priceText(item))}</span></div></a>`
  );
}

/** What goes in <main>: photos, words, price, logistics, the way to buy, and other pieces. */
function body(item, items, { policies, site }) {
  const photos = photosOf(item);
  const sold = !item.variations.some(isOpen);
  const spec = specLine(item.description);
  const gallery = photos.length
    ? photos
        .map((p, i) => {
          const alt = photoAlt(item, i);
          const pic = picture(p, {
            alt,
            sizes: i ? "(min-width: 900px) 270px, 50vw" : "(min-width: 900px) 560px, 100vw",
            widths: i ? [400, 800, 1600] : [800, 1600], // the sizes scripts/warm-photos.mjs makes for every photo
            eager: i === 0,
            pinMedia: site ? site + sized(p, 1200, "jpeg") : "",
          });
          const zoom = `<a class="zoom" href="${esc(sized(p, 1600, "webp"))}" data-alt="${esc(alt)}" data-title="${esc(item.name)}"${spec ? ` data-desc="${esc(spec)}"` : ""}>${pic}</a>`;
          return i === 0 && sold ? `<div class="piece-photo">${zoom}<span class="sold-badge">Sold</span></div>` : zoom;
        })
        .join("")
    : sold
      ? `<div class="piece-photo"><div class="ph"></div><span class="sold-badge">Sold</span></div>`
      : '<div class="ph"></div>';
  const rates = shippingRatesFor(item.shipLb);
  const facts = sold
    ? []
    : [
        ...(item.variations.length === 1 && item.variations[0].stock === 1 ? ["One of a kind — 1 available"] : []),
        ...(item.itemLb > 0 ? [`Weight: ${+Number(item.itemLb).toFixed(2)} lb (${Math.round(Number(item.itemLb) * 16)} oz)`] : []),
        rates
          ? `Double-boxed insured US shipping in 1–2 business days (up to $${rates.wa} WA / $${rates.us} US), or free Tacoma pickup`
          : "Tacoma studio pickup only — not available for shipping",
        ...(rates ? ["Arrived broken? Email a photo for a full refund"] : []),
      ];
  const others = morePieces(item, items, 4);
  // For piece-page.js, which turns the link below into Add to cart; stock as of this page.
  const data = {
    id: item.id,
    name: item.name,
    variations: item.variations.map(({ id, name, price, currency, stock }) => ({ id, name, price, currency, stock: stock ?? null })),
  };
  const soldCopy = item.category
    ? `<p class="muted">This one-of-a-kind piece has found a home. <a href="/shop.html?type=${esc(encodeURIComponent(item.category))}">See available ${esc(item.category)}</a>, <a href="/shop.html">browse the shop</a>, or <a href="#signup">get notified when the next kiln opens</a>.</p>`
    : `<p class="muted">This one-of-a-kind piece has found a home. <a href="/shop.html">See what's available</a>, or <a href="#signup">get notified when the next kiln opens</a>.</p>`;
  return (
    `<div class="wrap piece-page">` +
    `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/shop.html">Shop</a></li>` +
    (item.category ? `<li><a href="/shop.html?type=${esc(encodeURIComponent(item.category))}">${esc(item.category)}</a></li>` : "") +
    `<li><span aria-current="page">${esc(item.name)}</span></li></ol></nav>` +
    `<div class="piece-layout"><div class="piece-gallery${sold ? " is-sold" : ""}">${gallery}</div>` +
    `<div class="piece-about"><h1>${esc(item.name)}</h1>` +
    (spec ? `<p class="piece-spec">${esc(spec)}</p>` : "") +
    `<div class="piece-desc">${descriptionRest(item.description)
      .map((t) => `<p>${esc(t)}</p>`)
      .join("")}</div>` +
    `<div class="piece-buy" id="piece-buy"><p class="price">${esc(priceText(item))}</p>` +
    (sold ? soldCopy : `<p><a class="btn" href="/shop.html#p-${esc(item.id)}">Buy in the shop</a></p>`) +
    `</div>` +
    (facts.length
      ? `<ul class="piece-facts" aria-label="Piece and shipping details">${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`
      : "") +
    `<p class="piece-more"><a href="/care.html">Care &amp; use</a>` +
    (policies ? `<a href="/policies.html">Shipping, pickup &amp; returns</a>` : "") +
    `</p></div></div>` +
    (others.length
      ? `<section class="more-pieces" aria-labelledby="more-title"><h2 id="more-title">More in the shop</h2>` +
        `<div class="grid product-strip">${others.map(moreCard).join("")}</div>` +
        `<p class="more"><a href="/shop.html">See everything in the shop →</a></p></section>`
      : "") +
    `</div><script type="application/json" id="piece-data">${jsonForScript(data)}</script>`
  );
}

/**
 * The whole page for one piece.
 * @param {{ item: any, items: any[], shell?: string | null, site: string }} opts
 *   site: the address pages are linked from, e.g. https://updraftpotterystudio.com ("" when unknown)
 */
export function renderPiece({ item, items, shell, site }) {
  const title = esc(pieceTitle(item));
  if (shell?.includes("[[piece]]"))
    return shell
      .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`)
      .replace("</head>", () => `${headTags(item, site)}</head>`)
      .replace("[[piece]]", () => body(item, items, { policies: shell.includes('href="/policies.html"'), site }));
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">` +
    `${headTags(item, site)}</head><body><main>${body(item, items, { policies: false, site })}</main></body></html>`
  );
}

/** The page for a piece that is no longer listed (archived or deleted in Square). */
export const gonePage = () =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Piece not found · ${SITE_NAME}</title>` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"></head><body>` +
  `<p>That piece isn't listed any more. <a href="/shop.html">See what's in the shop</a>.</p></body></html>`;

/** Every listed piece (sold ones too: their pages stay up), with its 1200px photos for image search. */
export function piecesSitemap(items, site) {
  const urls = items.map((i) => {
    const loc = `<loc>${esc(`${site}/p/${i.id}`)}</loc>`;
    const lastmod = i.updatedAt ? `<lastmod>${esc(i.updatedAt.slice(0, 10))}</lastmod>` : "";
    const imgs = photosOf(i)
      .map((p) => `<image:image><image:loc>${esc(site + sized(p, 1200, "jpeg"))}</image:loc></image:image>`)
      .join("");
    return `  <url>${loc}${lastmod}${imgs}</url>`;
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
    `${urls.join("\n")}\n</urlset>\n`
  );
}

/** Atom 1.0 feed of pieces currently available in the shop (/p/feed.xml), for RSS readers and Pinterest. */
export function piecesFeed(items, site) {
  const open = items.filter((i) => i.variations.some(isOpen));
  const dates = open.filter((i) => i.updatedAt).map((i) => i.updatedAt);
  const updated = dates.sort().at(-1) ?? "2026-01-01T00:00:00Z";
  const entries = open.map((i) => {
    const url = `${site}/p/${i.id}`;
    const photo = photosOf(i)[0];
    const enclosure = photo ? `<link rel="enclosure" type="image/jpeg" href="${esc(site + sized(photo, 1200, "jpeg"))}"/>` : "";
    return (
      `  <entry>` +
      `<id>${esc(url)}</id>` +
      `<title>${esc(`${i.name} · ${priceText(i)}`)}</title>` +
      `<link href="${esc(url)}"/>` +
      enclosure +
      `<updated>${esc(i.updatedAt || updated)}</updated>` +
      `<summary>${esc(metaDescription(i))}</summary>` +
      `</entry>`
    );
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<feed xmlns="http://www.w3.org/2005/Atom">\n` +
    `  <id>${esc(`${site}/p/feed.xml`)}</id>\n` +
    `  <title>${esc(`${SITE_NAME} — Available Pieces`)}</title>\n` +
    `  <link href="${esc(`${site}/shop.html`)}"/>\n` +
    `  <link href="${esc(`${site}/p/feed.xml`)}" rel="self" type="application/atom+xml"/>\n` +
    `  <updated>${esc(updated)}</updated>\n` +
    `  <author><name>Aaron Filson</name></author>\n` +
    `${entries.join("\n")}\n` +
    `</feed>\n`
  );
}

/** Scannable factual bullet points (2–4 items, <= 150 chars each) for Merchant Center & AI shopping feeds. */
export function productHighlightsFor(item) {
  const mat = materialOf(item).toLowerCase();
  const medium = mat === "ceramic" ? "ceramics" : `${mat} pottery`;
  const ooak = item.variations?.length === 1 && item.variations[0].stock === 1;
  const highlights = [`${ooak ? "One-of-a-kind handmade" : "Handmade"} ${medium} by Aaron Filson in Tacoma, WA`];
  const spec = specLine(item.description);
  if (spec && spec.length <= 150) highlights.push(spec);
  const desc = String(item.description ?? "");
  if (!/\bnot\s+food[- ]safe\b|\bdecorative\s+only\b/i.test(desc)) {
    if (/\bfood,\s*dishwasher,\s*and\s*microwave\s*safe\b/i.test(desc)) {
      highlights.push("Food safe with lead-free glazes; dishwasher and microwave safe");
    } else if (/\bfood[- ]safe\b/i.test(desc)) {
      highlights.push("Food-safe lead-free ceramic glaze");
    }
  }
  highlights.push(
    shippingRatesFor(item.shipLb)
      ? "Double-boxed US shipping in 1–2 business days, or local Tacoma studio pickup"
      : "Local studio pickup in Tacoma, Washington",
  );
  return highlights;
}

/**
 * RSS 2.0 XML product feed (/p/merchant.xml for Google Merchant Center; /p/pinterest.xml for Pinterest Catalogs).
 * Lists every available piece (permanently sold one-of-a-kind items are omitted per Merchant Center guidelines),
 * with Google Product Taxonomy ID, glaze color, 3D dimensions, item + shipping weights, and WA / US Ground rates.
 * Google expects `in_stock` + `identifier_exists=no` (no `g:brand`); Pinterest expects `in stock` + `g:brand`.
 */
export function piecesMerchantFeed(items, site, { target = "google" } = {}) {
  const pinterest = target === "pinterest";
  const entries = items.flatMap((item) => {
    const open = item.variations.filter(isOpen);
    if (!open.length) return [];
    const many = item.variations.length > 1;
    const url = `${site}/p/${item.id}`;
    const photos = photosOf(item);
    const dims = parseDimensions(item);
    const gpc = googleCategoryFor(item);
    const color = colorOf(item);
    const rates = shippingRatesFor(item.shipLb);
    const desc = item.description?.trim() || metaDescription(item);
    return open.map((v) => {
      const id = many ? `${item.id}-${v.id}` : item.id;
      const title = many ? `${item.name} (${v.name})` : item.name;
      const fields = [
        `<g:id>${esc(id)}</g:id>`,
        ...(many ? [`<g:item_group_id>${esc(item.id)}</g:item_group_id>`] : []),
        `<title>${esc(title)}</title>`,
        `<description>${esc(desc)}</description>`,
        `<link>${esc(url)}</link>`,
        ...(photos[0] ? [`<g:image_link>${esc(site + sized(photos[0], 1200, "jpeg"))}</g:image_link>`] : []),
        ...photos.slice(1, 11).map((p) => `<g:additional_image_link>${esc(site + sized(p, 1200, "jpeg"))}</g:additional_image_link>`),
        `<g:availability>${pinterest ? "in stock" : "in_stock"}</g:availability>`,
        `<g:price>${(v.price / 100).toFixed(2)} ${esc(v.currency ?? "USD")}</g:price>`,
        `<g:condition>new</g:condition>`,
        ...(pinterest ? [`<g:brand>${SITE_NAME}</g:brand>`] : [`<g:identifier_exists>no</g:identifier_exists>`]),
        `<g:google_product_category>${esc(gpc.codeValue)}</g:google_product_category>`,
        ...(item.category ? [`<g:product_type>${esc(item.category)}</g:product_type>`] : []),
        `<g:material>${esc(materialOf(item))}</g:material>`,
        ...(color ? [`<g:color>${esc(color)}</g:color>`] : []),
        ...productHighlightsFor(item).map((h) => `<g:product_highlight>${esc(h)}</g:product_highlight>`),
        ...(dims.depth ? [`<g:product_length>${+dims.depth.toFixed(3)} in</g:product_length>`] : []),
        ...(dims.width ? [`<g:product_width>${+dims.width.toFixed(3)} in</g:product_width>`] : []),
        ...(dims.height ? [`<g:product_height>${+dims.height.toFixed(3)} in</g:product_height>`] : []),
        ...(item.itemLb > 0 ? [`<g:product_weight>${+Number(item.itemLb).toFixed(2)} lb</g:product_weight>`] : []),
        ...(item.shipLb > 0 ? [`<g:shipping_weight>${+Number(item.shipLb).toFixed(2)} lb</g:shipping_weight>`] : []),
        ...(rates
          ? [
              `<g:min_handling_time>1</g:min_handling_time>`,
              `<g:max_handling_time>2</g:max_handling_time>`,
              `<g:shipping><g:country>US</g:country><g:region>WA</g:region><g:service>Ground</g:service><g:price>${rates.wa.toFixed(2)} USD</g:price><g:min_transit_time>1</g:min_transit_time><g:max_transit_time>3</g:max_transit_time></g:shipping>`,
              `<g:shipping><g:country>US</g:country><g:service>Ground</g:service><g:price>${rates.us.toFixed(2)} USD</g:price><g:min_transit_time>1</g:min_transit_time><g:max_transit_time>6</g:max_transit_time></g:shipping>`,
            ]
          : []),
      ];
      return `    <item>\n      ${fields.join("\n      ")}\n    </item>`;
    });
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n` +
    `  <channel>\n` +
    `    <title>${SITE_NAME}</title>\n` +
    `    <link>${esc(`${site}/shop.html`)}</link>\n` +
    `    <description>One-of-a-kind handmade porcelain and stoneware pottery fired in Tacoma, Washington.</description>\n` +
    `${entries.join("\n")}\n` +
    `  </channel>\n` +
    `</rss>\n`
  );
}

/** Pinterest Catalogs RSS 2.0 XML product feed (/p/pinterest.xml). */
export const piecesPinterestFeed = (items, site) => piecesMerchantFeed(items, site, { target: "pinterest" });
