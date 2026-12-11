// Photo resizing requests, the catalog's photos and types, and the /p/<piece> pages and their sitemap.
import test from "node:test";
import assert from "node:assert/strict";
import { handler, _setSquare } from "../src/handler.mjs";
import sharp from "sharp";
import { parseRequest, handler as images, _resetCatalog, _catalogWaits } from "../src/images.mjs";
import { _resetShell } from "../src/piece.mjs";
import {
  renderPiece,
  structuredData,
  pieceTitle,
  photoAlt,
  parseDimensions,
  googleCategoryFor,
  colorOf,
  productHighlightsFor,
  morePieces,
  GOOGLE_TAXONOMY,
} from "../src/piece-page.mjs";

const SQUARE_PHOTO = "https://items-images-sandbox.s3.us-west-2.amazonaws.com/files/abc/original.jpeg";

test("photo requests only accept the stage's Square photo host, fixed widths and three formats", () => {
  assert.deepEqual(parseRequest({ u: SQUARE_PHOTO, w: "800", f: "avif" }), { url: SQUARE_PHOTO, width: 800, format: "avif" });
  const live = SQUARE_PHOTO.replace("-sandbox", "-production");
  assert.equal(parseRequest({ u: live, w: "800", f: "avif" }, "production").url, live);
  assert.ok(parseRequest({ u: live, w: "800", f: "avif" }, "sandbox").error, "a sandbox stage takes sandbox photos only");
  assert.ok(parseRequest({ u: SQUARE_PHOTO, w: "800", f: "avif" }, "production").error, "and the other way round");
  for (const u of [
    "https://example.com/x.jpg",
    // Other spellings of the same photo would each be a new cache entry, so only Square's own is taken.
    `${SQUARE_PHOTO}?v=2`,
    `${SQUARE_PHOTO}#a`,
    SQUARE_PHOTO.replace("items-images", "ITEMS-images"),
    SQUARE_PHOTO.replace("/files/", "/files/./"),
    SQUARE_PHOTO.replace("https://", "https://items-images-sandbox.s3.us-west-2.amazonaws.com:443@"),
    "http://items-images-sandbox.s3.us-west-2.amazonaws.com/files/abc/original.jpeg",
    "https://items-images-sandbox.s3.us-west-2.amazonaws.com:8443/x.jpeg",
    "https://user:pw@items-images-sandbox.s3.us-west-2.amazonaws.com/x.jpeg",
    "https://items-images-sandbox.s3.us-west-2.amazonaws.com.evil.example/x.jpeg",
    "not a url",
  ])
    assert.ok(parseRequest({ u, w: "800", f: "avif" }).error, u);
  for (const w of ["801", "0800", "+800", "800.0", "8e2", " 800"])
    assert.ok(parseRequest({ u: SQUARE_PHOTO, w, f: "avif" }).error, `non-canonical width "${w}" must be rejected`);
  assert.ok(parseRequest({ u: SQUARE_PHOTO, w: "800", f: "gif" }).error);
  assert.ok(parseRequest({ u: SQUARE_PHOTO, w: "800", f: "constructor" }).error);
});

test("the photo function answers bad requests without fetching anything", async () => {
  const bad = await images({
    requestContext: { http: { method: "GET" } },
    queryStringParameters: { u: "https://example.com/a.jpg", w: "400", f: "webp" },
  });
  assert.equal(bad.statusCode, 400);
  const cacheBust = await images({
    requestContext: { http: { method: "GET" } },
    rawQueryString: `u=${SQUARE_PHOTO.replace("https", "%68ttps")}&w=400&f=webp`,
    queryStringParameters: { u: SQUARE_PHOTO, w: "400", f: "webp" },
  });
  assert.equal(cacheBust.statusCode, 400, "percent-encoded unreserved ASCII characters are rejected");
  const normalEncoded = await images({
    requestContext: { http: { method: "GET" } },
    rawQueryString: `u=${encodeURIComponent("https://example.com/a.jpg")}&w=400&f=webp`,
    queryStringParameters: { u: "https://example.com/a.jpg", w: "400", f: "webp" },
  });
  assert.equal(normalEncoded.statusCode, 400);
  assert.equal((await images({ requestContext: { http: { method: "POST" } } })).statusCode, 405);
});

test("the photo function only resizes photos in the shop's own catalog, and survives bad ones", async (t) => {
  process.env.ALLOWED_ORIGIN = "https://shop.example";
  _resetCatalog();
  const NOT_AN_IMAGE = SQUARE_PHOTO.replace("abc", "txt");
  const STRANGER = SQUARE_PHOTO.replace("abc", "someone-else");
  const photo = await sharp({ create: { width: 100, height: 1000, channels: 3, background: "#6a9" } })
    .jpeg()
    .toBuffer();
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(String(url));
    if (url === "https://shop.example/api/catalog")
      return Response.json({ items: [{ image: SQUARE_PHOTO, images: [SQUARE_PHOTO, NOT_AN_IMAGE] }] });
    if (url === SQUARE_PHOTO) return new Response(photo);
    if (url === NOT_AN_IMAGE) return new Response("<html>not a photo</html>");
    return new Response("", { status: 404 });
  });
  const get = (u, w = "400", rawQueryString = `u=${encodeURIComponent(u)}&w=${w}&f=webp`) =>
    images({ requestContext: { http: { method: "GET" } }, rawQueryString, queryStringParameters: { u, w, f: "webp" } });
  const catalogReads = () => asked.filter((u) => u.endsWith("/api/catalog")).length;

  const ok = await get(SQUARE_PHOTO);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers["content-type"], "image/webp");
  assert.match(ok.headers["cache-control"], /max-age=31536000/);
  // Never enlarged, and a tall photo is held to twice the width: 100×1000 fits 400×800 as 80×800.
  const meta = await sharp(Buffer.from(ok.body, "base64")).metadata();
  assert.deepEqual([meta.width, meta.height], [80, 800]);

  const stranger = await get(STRANGER);
  assert.equal(stranger.statusCode, 404);
  assert.ok(!asked.includes(STRANGER), "a photo outside the catalog is never fetched");
  await get(STRANGER.replace("someone", "another"));
  assert.equal(catalogReads(), 1, "unknown photos re-read the catalog at most every 20 seconds");

  const broken = await get(NOT_AN_IMAGE);
  assert.equal(broken.statusCode, 422, "bytes sharp can't read are a 422, not a crash");
});

test("the photo function waits out a busy API instead of failing the photo, but not forever", async (t) => {
  process.env.ALLOWED_ORIGIN = "https://shop.example";
  _catalogWaits.base = 1;
  t.after(() => (_catalogWaits.base = 300));
  const photo = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#6a9" } })
    .jpeg()
    .toBuffer();
  let busy;
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url !== "https://shop.example/api/catalog") return new Response(photo);
    reads++;
    return busy-- > 0 ? new Response("", { status: 429 }) : Response.json({ items: [{ image: SQUARE_PHOTO }] });
  });
  const get = () =>
    images({ requestContext: { http: { method: "GET" } }, queryStringParameters: { u: SQUARE_PHOTO, w: "400", f: "webp" } });

  _resetCatalog();
  busy = 2; // throttled twice (the API's concurrency cap), then answers
  assert.equal((await get()).statusCode, 200);
  assert.equal(reads, 3);

  _resetCatalog();
  reads = 0;
  busy = 99; // still busy after every try: the page falls back to Square's original
  assert.equal((await get()).statusCode, 503);
  assert.equal(reads, 4);
});

const iter = (arr) => ({
  async *[Symbol.asyncIterator]() {
    yield* arr;
  },
});
function fakeCatalog({
  name = "Celadon bowl",
  description = "Cone 10 porcelain · celadon · 8″ × 3½″\nThrown in Tacoma.",
  shipLb = 14,
  itemLb = 2.25,
} = {}) {
  const customAttributeValues = {
    ...(shipLb ? { ship_lb: { key: "ship_lb", numberValue: String(shipLb) } } : {}),
    ...(itemLb ? { item_lb: { key: "item_lb", numberValue: String(itemLb) } } : {}),
  };
  return {
    catalog: {
      list: async () =>
        iter([
          { type: "CATEGORY", id: "C1", categoryData: { name: "Bowls" } },
          // load-items.mjs / replace-photos.mjs set Square imageData.caption to the item's name by default.
          { type: "IMAGE", id: "M1", imageData: { url: SQUARE_PHOTO, caption: name } },
          { type: "IMAGE", id: "M2", imageData: { url: SQUARE_PHOTO.replace("abc", "def"), caption: name } },
          {
            type: "ITEM",
            id: "I1",
            updatedAt: "2026-10-15T18:04:00.000Z",
            ...(Object.keys(customAttributeValues).length ? { customAttributeValues } : {}),
            itemData: {
              name,
              description,
              imageIds: ["M1", "M2"],
              categories: [{ id: "C1" }],
              variations: [
                { id: "V1", itemVariationData: { name: "R", priceMoney: { amount: 6500n, currency: "USD" }, trackInventory: true } },
              ],
            },
          },
        ]),
    },
    inventory: { batchGetCounts: async () => iter([{ catalogObjectId: "V1", quantity: "1", calculatedAt: "2000-01-01T00:00:00Z" }]) },
  };
}
const get = (path) => handler({ requestContext: { http: { method: "GET" } }, rawPath: path });

test("the catalog lists every photo, in order, the piece's type and its item and shipping weights", async () => {
  _setSquare(fakeCatalog());
  const res = await get("/api/catalog");
  assert.equal(res.headers["x-robots-tag"], "noindex");
  const { items } = JSON.parse(res.body);
  assert.equal(items[0].image, SQUARE_PHOTO);
  assert.deepEqual(items[0].images, [SQUARE_PHOTO, SQUARE_PHOTO.replace("abc", "def")]);
  assert.equal(items[0].category, "Bowls");
  assert.equal(items[0].shipLb, 14);
  assert.equal(items[0].itemLb, 2.25);
  assert.equal(items[0].imageCaptions, undefined, "captions identical to item.name are omitted");
});

test("photoAlt ignores captions duplicating the piece name while keeping custom captions", () => {
  const base = {
    name: "Slim lantern vase",
    description: "Cone 6 stoneware · Tacoma crackle 26 glaze · 9½″ × 4¾″\nThrown in Tacoma.",
  };
  assert.equal(
    photoAlt({ ...base, imageCaptions: ["Slim lantern vase", "  slim lantern vase "] }, 0),
    "Slim lantern vase — Cone 6 stoneware · Tacoma crackle 26 glaze · 9½″ × 4¾″",
  );
  assert.equal(photoAlt({ ...base, imageCaptions: ["Slim lantern vase", "Slim lantern vase"] }, 1), "Slim lantern vase, photo 2");
  assert.equal(
    photoAlt({ ...base, imageCaptions: ["Interior lantern motif", "Foot ring detail"] }, 1),
    "Slim lantern vase — Foot ring detail",
  );
  assert.equal(
    photoAlt({ ...base, imageCaptions: ["Slim lantern vase — foot ring detail"] }, 0),
    "Slim lantern vase — foot ring detail",
    "does not double-prefix captions that already begin with the piece name",
  );
  assert.equal(
    photoAlt({ name: "Mug", description: "", imageCaptions: ["Mugwort ash glaze closeup"] }, 0),
    "Mug — Mugwort ash glaze closeup",
    "prefix check respects word boundary",
  );
});

// The JSON-LD block of a page.
const ld = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);

test("a piece's page has its name, price, photos, words and product data, and no longer forwards to the shop", async () => {
  _setSquare(fakeCatalog());
  const res = await get("/p/I1");
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.body, /<h1>Celadon bowl<\/h1>/);
  assert.match(res.body, /<p class="piece-spec">Cone 10 porcelain · celadon · 8″ × 3½″<\/p>/);
  assert.match(res.body, /<p>Thrown in Tacoma\.<\/p>/);
  assert.match(res.body, /<p class="price">\$65\.00<\/p>/);
  assert.match(res.body, /<a class="btn" href="\/shop\.html#p-I1">Buy in the shop<\/a>/, "works without the script");
  assert.match(res.body, /alt="Celadon bowl — Cone 10 porcelain · celadon · 8″ × 3½″"/);
  assert.match(res.body, /alt="Celadon bowl, photo 2"/);
  assert.ok(!res.body.includes("data-pin-media="), "omits relative data-pin-media when ALLOWED_ORIGIN is unset");
  assert.match(res.body, /<meta property="og:title" content="Celadon bowl · \$65\.00">/);
  assert.match(res.body, /<meta property="og:description" content="Cone 10 porcelain · celadon · 8″ × 3½″">/);
  assert.match(res.body, /<meta property="og:image:alt" content="Celadon bowl — Cone 10 porcelain · celadon · 8″ × 3½″">/);
  assert.match(
    res.body,
    /<meta name="description" content="Cone 10 porcelain · celadon · 8″ × 3½″\. Thrown in Tacoma\. Handmade by Updraft Pottery Studio\.">/,
  );
  assert.match(res.body, /<meta property="product:price:amount" content="65\.00">/);
  assert.match(res.body, /<link rel="canonical" href="\/p\/I1">/);
  assert.match(
    res.body,
    /<li><a href="\/">Home<\/a><\/li><li><a href="\/shop\.html">Shop<\/a><\/li><li><a href="\/shop\.html\?type=Bowls">Bowls<\/a><\/li>/,
    "breadcrumbs",
  );
  assert.ok(!res.body.includes("p.js"), "no redirect to the shop any more");
  const [product, crumbs] = ld(res.body)["@graph"];
  assert.equal(product["@type"], "Product");
  assert.deepEqual(product.category, [
    "Bowls",
    {
      "@type": "CategoryCode",
      name: "Home & Garden > Kitchen & Dining > Tableware > Dinnerware > Bowls",
      codeValue: "3498",
      inCodeSet: GOOGLE_TAXONOMY,
    },
  ]);
  assert.equal(product.material, "Porcelain");
  assert.equal(product.color, "Celadon green");
  assert.equal(product.countryOfOrigin, "US");
  assert.match(res.body, /class="zoom"/);
  assert.match(res.body, /Double-boxed insured US shipping/);
  assert.deepEqual(product.depth, { "@type": "QuantitativeValue", value: 8, unitCode: "INH" });
  assert.deepEqual(product.width, { "@type": "QuantitativeValue", value: 8, unitCode: "INH" });
  assert.deepEqual(product.height, { "@type": "QuantitativeValue", value: 3.5, unitCode: "INH" });
  assert.deepEqual(product.weight, { "@type": "QuantitativeValue", value: 2.25, unitCode: "LBR" });
  assert.equal(product.offers[0].price, "65.00");
  assert.equal(product.offers[0].availability, "https://schema.org/InStock");
  assert.deepEqual(product.offers[0].availableDeliveryMethod, ["https://schema.org/OnSitePickup", "https://schema.org/ParcelService"]);
  assert.deepEqual(
    product.offers[0].shippingDetails.map((s) => [s.shippingDestination.addressRegion ?? "US", s.shippingRate.value, s.weight.value]),
    [
      ["WA", "33.00", 14],
      ["US", "52.00", 14],
    ],
  );
  assert.equal(product.image.length, 2);
  assert.deepEqual(
    crumbs.itemListElement.map((c) => c.name),
    ["Home", "Shop", "Bowls", "Celadon bowl"],
  );
  assert.equal(crumbs.itemListElement.at(-1).item, undefined, "current page crumb omits item URL");
  const data = JSON.parse(res.body.match(/<script type="application\/json" id="piece-data">(.*?)<\/script>/)[1]);
  assert.deepEqual(data.variations, [{ id: "V1", name: "R", price: 6500, currency: "USD", stock: 1 }]);
});

test("3D dimensions, Google categories, and separate item vs shipping weights are derived cleanly", () => {
  assert.deepEqual(parseDimensions({ name: "Lantern bowl", category: "Bowls", description: "Crackle · 9½″ × 3¾″" }), {
    depth: 9.5,
    width: 9.5,
    height: 3.75,
  });
  assert.deepEqual(parseDimensions({ name: "Tall flared lantern vase", category: "Vases", description: "Crackle · 11¾″ × 6½″" }), {
    depth: 6.5,
    width: 6.5,
    height: 11.75,
  });
  assert.deepEqual(parseDimensions({ name: "Bowl", description: "Cone 10 · 5½″ wide × 3″ tall" }), {
    depth: 5.5,
    width: 5.5,
    height: 3,
  });
  assert.deepEqual(parseDimensions({ name: "Nested bowls", description: "7¼″, 7¾″ and 8″ × 4½″, set of 3" }), {
    depth: 8,
    width: 8,
    height: 4.5,
  });
  assert.deepEqual(parseDimensions({ name: "Coasters", description: "Porcelain · 5½″ across, set of 3" }), {
    depth: 5.5,
    width: 5.5,
  });
  assert.deepEqual(parseDimensions({ name: "Slab platter", description: "Stoneware · 14″ × 9″ × 1½″" }), {
    depth: 14,
    width: 9,
    height: 1.5,
  });
  assert.deepEqual(parseDimensions({ name: "Mug", description: "Cone 6 stoneware · holds 12 oz" }), {});

  assert.equal(googleCategoryFor({ name: '"T O P" coasters, set of 3', category: "Sets" }).codeValue, "2363");
  assert.equal(googleCategoryFor({ name: "Nested lantern bowls, set of 3", category: "Sets" }).codeValue, "3498");
  assert.equal(googleCategoryFor({ name: "Tall flared lantern vase", category: "Vases" }).codeValue, "602");
  assert.equal(googleCategoryFor({ name: "Scalloped lantern dish", category: "Plates & dishes" }).codeValue, "3553");
  assert.equal(googleCategoryFor({ name: "Everyday mug" }).codeValue, "2169");

  const pickupOnly = structuredData(
    { id: "P1", name: "Large sculpture", description: "Cone 10 · 8″ × 5″", variations: [{ id: "V", name: "R", price: 20000, stock: 1 }] },
    "https://s.example",
  )["@graph"][0];
  assert.deepEqual(pickupOnly.depth, { "@type": "QuantitativeValue", value: 8, unitCode: "INH" });
  assert.deepEqual(pickupOnly.width, { "@type": "QuantitativeValue", value: 8, unitCode: "INH" });
  assert.deepEqual(pickupOnly.height, { "@type": "QuantitativeValue", value: 5, unitCode: "INH" });
  assert.equal(pickupOnly.weight, undefined, "shipLb/itemLb absent leaves Product.weight unset rather than faking it");
  assert.ok(pickupOnly.category.codeValue === "11");
  assert.equal(pickupOnly.offers[0].shippingDetails.doesNotShip, true);
  assert.deepEqual(pickupOnly.offers[0].availableDeliveryMethod, ["https://schema.org/OnSitePickup"]);
  const pickupHtml = renderPiece({
    item: {
      id: "P1",
      name: "Large sculpture",
      description: "Cone 10 · 8″ × 5″",
      variations: [{ id: "V", name: "R", price: 20000, stock: 1 }],
    },
    items: [],
    shell: null,
    site: "",
  });
  assert.match(pickupHtml, /Tacoma studio pickup only — not available for shipping/);
});

test("piece titles include 'Handmade pottery', clay material, or 'Pottery' when <= 60 characters", () => {
  assert.equal(pieceTitle({ name: "Lantern bowl" }), "Lantern bowl – Handmade pottery | Updraft Pottery Studio");
  assert.equal(
    pieceTitle({ name: "Celadon footed bowl", description: "Cone 10 porcelain" }),
    "Celadon footed bowl – Porcelain | Updraft Pottery Studio",
  );
  assert.equal(pieceTitle({ name: "Celadon footed bowl" }), "Celadon footed bowl – Pottery | Updraft Pottery Studio");
  assert.equal(pieceTitle({ name: "Ceramic vessel" }), "Ceramic vessel | Updraft Pottery Studio");
  assert.ok(pieceTitle({ name: "Lantern bowl" }).length <= 60);
  assert.ok(pieceTitle({ name: "Celadon footed bowl", description: "Cone 10 porcelain" }).length <= 60);

  assert.equal(colorOf({ name: "Bowl", description: "Sage-green Tacoma crackle" }), "Sage green");
  assert.equal(
    colorOf({
      name: '"T O P" coasters, set of 3',
      description: "Cone 6 porcelain · Clear glaze · 5½″ across\nRound porcelain coasters in clear glaze, hand-brushed in cobalt and iron.",
    }),
    "White",
    "clear glaze on porcelain is White, not hijacked by cobalt brushwork",
  );
  assert.equal(colorOf({ name: "Mug", description: "Cone 6 stoneware · cobalt glaze" }), "Cobalt blue");
  assert.equal(colorOf({ name: "Plain pot", description: "Cone 10 stoneware" }), null);

  assert.deepEqual(
    productHighlightsFor({
      name: "Lantern bowl",
      description: "Cone 6 porcelain · Clear glaze · 7″ × 4″\nFood, dishwasher, and microwave safe.",
      shipLb: 13,
      variations: [{ id: "V1", price: 4000, stock: 1 }],
    }),
    [
      "One-of-a-kind handmade porcelain pottery by Aaron Filson in Tacoma, WA",
      "Cone 6 porcelain · Clear glaze · 7″ × 4″",
      "Food safe with lead-free glazes; dishwasher and microwave safe",
      "Double-boxed US shipping in 1–2 business days, or local Tacoma studio pickup",
    ],
  );

  const mk = (id, category, stock = 1) => ({
    id,
    name: id,
    category,
    description: "",
    variations: [{ id: `${id}v`, price: 1000, stock }],
  });
  const catalog = [
    mk("B1", "Bowls"),
    mk("B2", "Bowls"),
    mk("V1", "Vases"),
    mk("P1", "Plates"),
    mk("B3", "Bowls"),
    mk("V2", "Vases"),
    mk("M1", "Mugs"),
  ];
  const siblingsForV1 = morePieces(catalog[2], catalog, 4);
  assert.equal(siblingsForV1[0].id, "V2", "same-category piece is prioritized first");
  assert.equal(siblingsForV1.length, 4);
  const siblingsForB1 = morePieces(catalog[0], catalog, 4);
  assert.deepEqual(
    siblingsForB1.slice(0, 2).map((i) => i.category),
    ["Bowls", "Bowls"],
  );
});

test("a piece's page goes into the site's shell; without one it's a plain page kept out of search", async (t) => {
  const SHELL =
    '<!DOCTYPE html><html lang="en"><head><title>Piece | Updraft Pottery Studio</title><style>x</style></head>' +
    '<body><nav><a href="/policies.html">Shipping</a></nav><main id="main">[[piece]]</main></body></html>';
  const { ALLOWED_ORIGIN } = await import("../src/config.mjs");
  const site = ALLOWED_ORIGIN === "*" ? "" : ALLOWED_ORIGIN;
  const html = renderPiece({
    item: {
      id: "I1",
      name: "Bowl",
      description: "",
      image: SQUARE_PHOTO,
      variations: [{ id: "V", name: "R", price: 100, stock: 0 }],
    },
    items: [],
    shell: SHELL,
    site: "https://s.example",
  });
  assert.match(html, /<title>Bowl – Handmade pottery \| Updraft Pottery Studio<\/title>/);
  assert.match(html, /data-pin-media="https:\/\/s\.example\/api\/img\?u=[^"]+&amp;w=1200&amp;f=jpeg"/);
  assert.match(html, /<link rel="canonical" href="https:\/\/s\.example\/p\/I1">.*<\/head>/);
  assert.match(html, /<main id="main"><div class="wrap piece-page">/);
  assert.match(html, /<a href="\/policies\.html">Shipping, pickup &amp; returns<\/a>/, "the shell's menu has the policy page");
  assert.match(html, /<p class="price">Sold<\/p>/);
  assert.match(html, /<span class="sold-badge">Sold<\/span>/);
  assert.match(html, /href="#signup"/);
  assert.ok(!html.includes("Buy in the shop"), "a sold piece has no way to buy");
  assert.ok(!html.includes("noindex"));
  assert.equal(ld(html)["@graph"][0].offers[0].availability, "https://schema.org/SoldOut");

  // Through the handler: with no site to read a shell from (tests run with ALLOWED_ORIGIN unset), the
  // plain page. Reading the shell from the site: piece-shell.test.mjs.
  assert.equal(site, "");
  _resetShell();
  _setSquare(fakeCatalog());
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response(SHELL));
  const plain = await get("/p/I1");
  assert.match(plain.body, /<meta name="robots" content="noindex">/);
  assert.equal(plain.headers["x-robots-tag"], "noindex");
  assert.match(plain.headers["cache-control"], /max-age=60/, "kept briefly, so the styled page soon takes over");
  assert.equal(fetched.mock.callCount(), 0);
});

test("other pieces still for sale are linked from a piece's page, and its text is escaped", () => {
  const piece = (id, name, stock) => ({ id, name, description: "", variations: [{ id: `${id}v`, name: "R", price: 1000, stock }] });
  const items = [
    piece("A", 'Bowl <b>"x"</b>', 1),
    { ...piece("B", "Mug", 1), image: SQUARE_PHOTO },
    piece("C", "Jar", 0),
    piece("D", "Cup", null),
  ];
  const html = renderPiece({ item: items[0], items, shell: null, site: "" });
  assert.ok(!html.includes("<b>"));
  assert.match(html, /<h1>Bowl &lt;b&gt;&quot;x&quot;&lt;\/b&gt;<\/h1>/);
  assert.match(html, /href="\/p\/B"/);
  assert.match(html, /data-pin-nopin="true"/, "related 'More in the shop' thumbnails are excluded from URL pin scrapers");
  assert.match(html, /href="\/p\/D"/);
  assert.ok(!html.includes('href="/p/C"'), "sold pieces aren't offered");
  // A "<" in the product data can't close its script block.
  const evil = { ...items[0], name: "</script><script>alert(1)</script>" };
  const out = renderPiece({ item: evil, items: [], shell: null, site: "" });
  assert.equal(out.match(/<script/g).length, 2, "only the two data blocks");
  assert.equal(structuredData(evil, "")["@graph"][0].name, evil.name);
});

test("unknown or odd ids are gone (410), never an error", async () => {
  _setSquare(fakeCatalog());
  // 410 rather than 404, which CloudFront would replace with the site's generic error page.
  const gone = await get("/p/NOPE");
  assert.equal(gone.statusCode, 410);
  assert.equal(gone.headers["x-robots-tag"], "noindex");
  assert.match(gone.body, /isn't listed any more/);
  assert.equal((await get("/p/..%2Fapi%2Fcatalog")).statusCode, 410);
  assert.equal((await get("/p/%E0")).statusCode, 410, "a malformed escape is not an unhandled error");
});

test("the pieces' sitemap and Atom feed list pieces with dates and photos", async () => {
  _setSquare(fakeCatalog());
  const res = await get("/p/sitemap.xml");
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /application\/xml/);
  assert.match(res.body, /xmlns:image="http:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1"/);
  assert.match(res.body, /<url><loc>\/p\/I1<\/loc><lastmod>2026-10-15<\/lastmod><image:image><image:loc>\/api\/img\?u=/);
  assert.equal([...res.body.matchAll(/<image:loc>/g)].length, 2);

  const atom = await get("/p/feed.xml");
  assert.equal(atom.statusCode, 200);
  assert.match(atom.headers["content-type"], /application\/atom\+xml/);
  assert.ok(atom.body.includes("<title>Celadon bowl · $65.00</title>"));
  assert.ok(atom.body.includes('rel="enclosure" type="image/jpeg"'));

  const merchant = await get("/p/merchant.xml");
  assert.equal(merchant.statusCode, 200);
  assert.match(merchant.headers["content-type"], /application\/xml/);
  assert.ok(merchant.body.includes('xmlns:g="http://base.google.com/ns/1.0"'));
  assert.ok(merchant.body.includes("<g:id>I1</g:id>"));
  assert.ok(merchant.body.includes("<g:identifier_exists>no</g:identifier_exists>"));
  assert.ok(!merchant.body.includes("<g:brand>"), "omit g:brand when identifier_exists=no");
  assert.ok(merchant.body.includes("<g:availability>in_stock</g:availability>"));
  assert.ok(merchant.body.includes("<g:price>65.00 USD</g:price>"));
  assert.ok(merchant.body.includes("<g:google_product_category>3498</g:google_product_category>"));
  assert.ok(merchant.body.includes("<g:product_type>Bowls</g:product_type>"));
  assert.ok(merchant.body.includes("<g:material>Porcelain</g:material>"));
  assert.ok(merchant.body.includes("<g:color>Celadon green</g:color>"));
  assert.ok(
    merchant.body.includes(
      "<g:product_highlight>One-of-a-kind handmade porcelain pottery by Aaron Filson in Tacoma, WA</g:product_highlight>",
    ),
  );
  assert.ok(merchant.body.includes("<g:product_length>8 in</g:product_length>"));
  assert.ok(merchant.body.includes("<g:product_width>8 in</g:product_width>"));
  assert.ok(merchant.body.includes("<g:product_height>3.5 in</g:product_height>"));
  assert.ok(merchant.body.includes("<g:product_weight>2.25 lb</g:product_weight>"));
  assert.ok(merchant.body.includes("<g:shipping_weight>14 lb</g:shipping_weight>"));
  assert.ok(merchant.body.includes("<g:region>WA</g:region><g:service>Ground</g:service><g:price>33.00 USD</g:price>"));
  assert.ok(merchant.body.includes("<g:country>US</g:country><g:service>Ground</g:service><g:price>52.00 USD</g:price>"));
  assert.equal([...merchant.body.matchAll(/<g:image_link>/g)].length, 1);
  assert.equal([...merchant.body.matchAll(/<g:additional_image_link>/g)].length, 1);

  const pinterest = await get("/p/pinterest.xml");
  assert.equal(pinterest.statusCode, 200);
  assert.match(pinterest.headers["content-type"], /application\/xml/);
  assert.ok(pinterest.body.includes("<g:availability>in stock</g:availability>"), "Pinterest requires space-separated 'in stock'");
  assert.ok(pinterest.body.includes("<g:brand>Updraft Pottery Studio</g:brand>"));
  assert.ok(!pinterest.body.includes("<g:identifier_exists>"));

  const soldMerchant = await (async () => {
    const sold = fakeCatalog();
    sold.inventory = { batchGetCounts: async () => iter([{ catalogObjectId: "V1", quantity: "0", calculatedAt: "2000-01-01T00:00:00Z" }]) };
    _setSquare(sold);
    assert.ok(!(await get("/p/pinterest.xml")).body.includes("<g:id>I1</g:id>"));
    return get("/p/merchant.xml");
  })();
  assert.ok(!soldMerchant.body.includes("<g:id>I1</g:id>"), "permanently sold one-of-a-kind piece omitted from merchant.xml");
});

test("HEAD requests on read routes mirror GET status and headers with an empty body", async () => {
  _setSquare(fakeCatalog());
  const head = (rawPath) => handler({ requestContext: { http: { method: "HEAD" } }, rawPath });
  for (const path of ["/api/catalog", "/p/sitemap.xml", "/p/feed.xml", "/p/merchant.xml", "/p/pinterest.xml", "/p/I1"]) {
    const g = await get(path);
    const h = await head(path);
    assert.equal(h.statusCode, 200, path);
    assert.equal(h.headers["content-type"], g.headers["content-type"], path);
    assert.equal(h.headers["cache-control"], g.headers["cache-control"], path);
    assert.equal(h.body, "", path);
  }
  const gone = await head("/p/NOPE");
  assert.equal(gone.statusCode, 410);
  assert.equal(gone.body, "");
  assert.equal((await head("/api/checkout")).statusCode, 404);
});
