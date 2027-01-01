// Search and discoverability checks across the built site: structured data (@type), matching visual
// and JSON-LD breadcrumbs, static shop intro without JS, slugged art image filenames, and glossary deep-links.
import { test, expect } from "@playwright/test";
import { mockApi } from "./mock-api.mjs";
import { INDEXNOW_KEY } from "../scripts/indexnow.mjs";

const expectedTypes = [
  ["/", "OnlineStore", null],
  ["/shop.html", "CollectionPage", ["Home", "Shop"]],
  ["/past-work.html", "CollectionPage", ["Home", "Past work"]],
  ["/about.html", "ProfilePage", ["Home", "About the studio"]],
  ["/kilns.html", "CollectionPage", ["Home", "Kiln projects"]],
  ["/glazecalc.html", "WebPage", ["Home", "Glazecalc"]],
  ["/terms.html", "DefinedTermSet", ["Home", "Ceramic terms"]],
  ["/care.html", "WebPage", ["Home", "Shop", "Care & use"]],
  ["/policies.html", "WebPage", ["Home", "Shop", "Shipping, pickup & returns"]],
  ["/gifts.html", "WebPage", ["Home", "Shop", "Pottery gifts"]],
];

for (const [path, type, crumbs] of expectedTypes) {
  test(`${path} has ${type} JSON-LD, Atom feed discovery, and matching breadcrumbs`, async ({ page }) => {
    await mockApi(page);
    await page.goto(path);
    await expect(page.locator('head link[rel="alternate"][type="application/atom+xml"]')).toHaveAttribute("href", /\/p\/feed\.xml$/);
    const schema = JSON.parse(await page.locator('head script[type="application/ld+json"]').first().textContent());
    expect(schema["@graph"][0]["@type"]).toBe(type);
    if (!crumbs) {
      await expect(page.locator("nav.crumbs")).toHaveCount(0);
      expect(schema["@graph"][0].areaServed.map((a) => a.name)).toContain("Tacoma");
      expect(schema["@graph"][0].sameAs).toContain("https://www.pinterest.com/afilsonceramics/");
    } else {
      await expect(page.locator("nav.crumbs li")).toHaveText(crumbs);
      await expect(page.locator("nav.crumbs [aria-current='page']")).toHaveText(crumbs.at(-1));
      const ldCrumbs = schema["@graph"].find((n) => n["@type"] === "BreadcrumbList");
      expect(ldCrumbs.itemListElement.map((c) => c.name)).toEqual(crumbs);
      expect(ldCrumbs.itemListElement.at(-1).item).toBeUndefined();
    }
  });
}

test("canonical 301 redirects resolve /index.html and extensionless page URLs", async ({ request }) => {
  for (const [from, to] of [
    ["/index.html", "/"],
    ["/shop?type=Bowls", "/shop.html?type=Bowls"],
    ["/about/", "/about.html"],
    ["/glazecalc", "/glazecalc.html"],
    ["/past-work", "/past-work.html"],
    ["/gifts", "/gifts.html"],
  ]) {
    const res = await request.get(from, { maxRedirects: 0 });
    expect([from, res.status(), res.headers()["location"]]).toEqual([from, 301, to]);
  }
});

test("past-work exposes VisualArtwork metadata, visible descriptions, and descriptive image filenames", async ({ page }) => {
  await page.goto("/past-work.html");
  const src = await page.locator(".gallery .tile img").first().getAttribute("src");
  expect(src).toMatch(/^\/img\/archive\/01-green-footed-bowl-\d+-[0-9a-f]{8}\.webp$/);
  await expect(page.locator(".gallery .tile figcaption").first()).toContainText("Footed bowl in a green glaze");
  const schema = JSON.parse(await page.locator('head script[type="application/ld+json"]').first().textContent());
  const firstArt = schema["@graph"][0].mainEntity.itemListElement[0].item;
  expect(firstArt).toMatchObject({
    "@type": "VisualArtwork",
    name: "Green footed bowl",
    artform: "Pottery",
  });
  expect(firstArt.description).toContain("Footed bowl in a green glaze");
});

test("terms glossary anchors match DefinedTerm deep-links", async ({ page }) => {
  await page.goto("/terms.html");
  const schema = JSON.parse(await page.locator('head script[type="application/ld+json"]').first().textContent());
  const terms = schema["@graph"][0].hasDefinedTerm;
  expect(terms.length).toBeGreaterThanOrEqual(18);
  for (const term of terms) {
    const id = term.url.split("#")[1];
    await expect(page.locator(`dt#${id}`)).toHaveCount(1);
  }
});

test("sitemap-pages.xml includes lastmod and high-res gallery images, and IndexNow, favicon.ico, and llms.txt are served", async ({
  request,
}) => {
  const keyRes = await request.get(`/${INDEXNOW_KEY}.txt`);
  expect(keyRes.status()).toBe(200);
  expect((await keyRes.text()).trim()).toBe(INDEXNOW_KEY);

  const icoRes = await request.get("/favicon.ico");
  expect(icoRes.status()).toBe(200);
  expect(icoRes.headers()["content-type"]).toContain("image/x-icon");
  const icoBuf = await icoRes.body();
  expect([icoBuf.readUInt16LE(0), icoBuf.readUInt16LE(2), icoBuf.readUInt16LE(4)]).toEqual([0, 1, 3]);

  const llmsRes = await request.get("/llms.txt");
  expect(llmsRes.status()).toBe(200);
  const llmsText = await llmsRes.text();
  expect(llmsText).toContain("# Updraft Pottery Studio");
  expect(llmsText).toContain("/glazecalc.html");
  expect(llmsText).toContain("105 languages");
  expect(llmsText).toContain("/p/merchant.xml");
  expect(llmsText).toContain("/p/pinterest.xml");
  expect(llmsText).toContain("https://www.pinterest.com/afilsonceramics/");

  const res = await request.get("/sitemap-pages.xml");
  test.skip(res.status() === 404, "built without SITE_URL");
  const xml = await res.text();
  const lastmods = [...xml.matchAll(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)];
  expect(lastmods.length).toBeGreaterThanOrEqual(8);
  const locs = [...xml.matchAll(/<image:loc>([^<]+)<\/image:loc>/g)].map((m) => new URL(m[1]).pathname);
  expect(locs.length).toBeGreaterThanOrEqual(120); // work + archive + artist + kilns
  expect(locs.some((p) => /^\/img\/archive\/01-green-footed-bowl-1600-[0-9a-f]{8}\.webp$/.test(p))).toBe(true);
  const img = await request.get(locs[0]);
  expect(img.status()).toBe(200);

  const indexRes = await request.get("/sitemap.xml");
  expect(indexRes.status()).toBe(200);
  const indexXml = await indexRes.text();
  expect(indexXml).toMatch(/<loc>https:\/\/[^<]+\/sitemap-pages\.xml<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
});

test("the Atom feed (/p/feed.xml) lists available pieces and skips sold ones", async ({ request }) => {
  const res = await request.get("/p/feed.xml");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/atom+xml");
  const xml = await res.text();
  expect(xml).toContain("Celadon footed bowl · $65.00");
  expect(xml).toContain("Everyday mug · $30.00");
  expect(xml).not.toContain("Tenmoku jar"); // sold
});

test("the Merchant Center feed (/p/merchant.xml) exposes Google Shopping fields and omits sold items", async ({ request }) => {
  const res = await request.get("/p/merchant.xml");
  expect(res.status()).toBe(200);
  const xml = await res.text();
  expect(xml).toContain('xmlns:g="http://base.google.com/ns/1.0"');
  expect(xml).toContain("<g:id>fixture-bowl</g:id>");
  expect(xml).toContain("<g:identifier_exists>no</g:identifier_exists>");
  expect(xml).not.toContain("<g:brand>");
  expect(xml).toContain("<g:color>Celadon green</g:color>");
  expect(xml).toContain(
    "<g:product_highlight>One-of-a-kind handmade porcelain pottery by Aaron Filson in Tacoma, WA</g:product_highlight>",
  );
  expect(xml).toContain("<g:product_length>5.5 in</g:product_length>");
  expect(xml).toContain("<g:product_weight>1.75 lb</g:product_weight>");
  expect(xml).toContain("<g:shipping_weight>14 lb</g:shipping_weight>");
  expect(xml).toContain("<g:availability>in_stock</g:availability>");
  expect(xml).not.toContain("fixture-jar"); // permanently sold OOAK item omitted

  const pinRes = await request.get("/p/pinterest.xml");
  expect(pinRes.status()).toBe(200);
  const pinXml = await pinRes.text();
  expect(pinXml).toContain("<g:availability>in stock</g:availability>");
  expect(pinXml).toContain("<g:brand>Updraft Pottery Studio</g:brand>");
  expect(pinXml).not.toContain("<g:identifier_exists>");
  expect(pinXml).not.toContain("fixture-jar");
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("shop shows its heading and opening description for non-JS crawlers", async ({ page }) => {
    await page.goto("/shop.html");
    await expect(page.locator("h1")).toHaveText("Shop");
    await expect(page.locator(".shop-lede").first()).toContainText("One-of-a-kind porcelain and stoneware");
  });
});

test("about, glazecalc, kilns, and terms cross-link the studio pottery tools and entity schema", async ({ page }) => {
  await page.goto("/about.html");
  await expect(page.locator('#projects a[href="https://glazecalcapp.com"]')).toHaveCount(1);
  await expect(page.locator('#projects a[href="/glazecalc.html"]')).toHaveCount(1);
  await expect(page.locator("#projects")).toContainText("105 language translations");
  const schema = JSON.parse(await page.locator('head script[type="application/ld+json"]').first().textContent());
  const person = schema["@graph"][0].mainEntity;
  expect(person.sameAs).toContain("https://github.com/AaronFilson");
  expect(person.sameAs).toContain("https://glazecalcapp.com/about");
  expect(person.sameAs).toContain("https://www.pinterest.com/afilsonceramics/");
  await expect(page.locator('footer a[href="https://www.pinterest.com/afilsonceramics/"]')).toHaveCount(1);
  await expect(page.locator('footer a[href="/glazecalc.html"]')).toHaveCount(1);
  const app = schema["@graph"].find((n) => n["@type"] === "WebApplication");
  expect(app).toMatchObject({ name: "Glazecalc", url: "https://glazecalcapp.com/" });
  expect(app.author["@id"]).toMatch(/\/about\.html#aaron$/);

  await page.goto("/glazecalc.html");
  await expect(page.locator('main a.btn[href="https://glazecalcapp.com"]')).toHaveCount(1);
  await expect(page.locator("#translations")).toContainText("Translated into 105 languages");
  await expect(page.locator("#regional")).toContainText("Regional materials, cones, and safety info");
  await expect(page.locator("main")).toContainText("106 countries");
  const gcSchema = JSON.parse(await page.locator('head script[type="application/ld+json"]').first().textContent());
  expect(gcSchema["@graph"][0].mainEntity).toEqual({ "@id": "https://glazecalcapp.com/#app" });
  const gcApp = gcSchema["@graph"].find((n) => n["@type"] === "WebApplication");
  expect(gcApp).toMatchObject({ name: "Glazecalc", url: "https://glazecalcapp.com/", isAccessibleForFree: true });

  await page.goto("/kilns.html");
  await expect(page.locator('#soda-kiln a[href="https://github.com/AaronFilson/kilndesigner"]')).toHaveCount(1);
  await expect(page.locator('#soda-kiln a[href="https://github.com/AaronFilson/kilnscrub"]')).toHaveCount(1);

  await page.goto("/terms.html");
  await expect(page.locator('dd a[href="https://glazecalcapp.com"]')).toHaveCount(1);
});
