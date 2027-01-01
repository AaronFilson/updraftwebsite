import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { INDEXNOW_KEY, submitIndexNow } from "../../../scripts/indexnow.mjs";
import { warmPhotos, warmConcurrencyFor } from "../../../scripts/warm-photos.mjs";
import { summarizeLogLines } from "../../../scripts/seo-logs.mjs";
import { buildPinterestCsv, pinterestBoardFor } from "../../../scripts/pinterest-csv.mjs";
import { minifyHtml } from "../../../scripts/minify-html.mjs";

const SITE = path.resolve(import.meta.dirname, "..", "..");
const PAGES = [
  "index.html",
  "shop.html",
  "past-work.html",
  "about.html",
  "kilns.html",
  "glazecalc.html",
  "terms.html",
  "care.html",
  "policies.html",
  "gifts.html",
];

test("every indexable page has one h1, a title <= 60 chars, and a 70-160 char description", async () => {
  for (const name of PAGES) {
    const html = await readFile(path.join(SITE, name), "utf8");
    const title = (html.match(/<title>(.*?)<\/title>/)?.[1] ?? "").replaceAll("&amp;", "&");
    const desc = (html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? "").replaceAll("&amp;", "&");
    const h1s = html.match(/<h1\b/g) ?? [];
    assert.equal(h1s.length, 1, `${name}: expected one <h1>`);
    for (const [tag, , inner] of html.matchAll(/<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/g)) {
      const text = inner
        .split("<")
        .map((part, i) => (i === 0 ? part : part.slice(part.indexOf(">") + 1)))
        .join("")
        .replaceAll("&nbsp;", "")
        .trim();
      assert.ok(text.length > 0, `${name}: empty heading ${tag}`);
    }
    assert.ok(title.length >= 20 && title.length <= 60, `${name}: title length ${title.length} ("${title}")`);
    assert.ok(desc.length >= 70 && desc.length <= 160, `${name}: description length ${desc.length}`);
    if (name !== "index.html") assert.ok(html.includes("<!--crumbs-->"), `${name}: missing <!--crumbs--> placeholder`);
  }
});

test("every term in terms.json has a unique anchor id and valid link", async () => {
  const terms = JSON.parse(await readFile(path.join(SITE, "data", "terms.json"), "utf8"));
  assert.ok(terms.length >= 18);
  const ids = terms.map((t) => t.id);
  assert.ok(
    ids.every((id) => /^[a-z0-9-]+$/.test(id)),
    "every term must have a lowercase kebab-case id",
  );
  assert.equal(new Set(ids).size, ids.length, "duplicate term id in terms.json");
  for (const t of terms) {
    assert.ok(t.term?.trim() && t.definition?.trim(), `${t.id}: missing term or definition`);
    if (t.link) assert.match(t.link.href, /^(https:\/\/|\/)/, `${t.id}: invalid link href`);
  }
});

test("gallery photos have descriptive, non-repetitive alt text", async () => {
  for (const file of ["work.json", "archive.json", "artist.json", "kiln-shed.json", "soda-kiln.json"]) {
    const entries = JSON.parse(await readFile(path.join(SITE, "data", file), "utf8"));
    for (const e of entries) {
      assert.ok((e.alt ?? "").trim().length >= 15, `${file} (${e.image}): alt too short`);
      assert.ok(!e.alt.startsWith(`${e.title}. `), `${file} (${e.image}): alt repeats "${e.title}. "`);
    }
  }
});

test("submitIndexNow sends deduplicated same-host URLs and never throws on network errors", async () => {
  let sentBody = null;
  const ok = await submitIndexNow(
    "https://updraftpotterystudio.com/",
    [
      "https://updraftpotterystudio.com/",
      "https://updraftpotterystudio.com/",
      "https://updraftpotterystudio.com/shop.html",
      "https://other.example/nope",
    ],
    async (_url, init) => {
      sentBody = JSON.parse(String(init.body));
      return new Response("", { status: 202 });
    },
  );
  assert.deepEqual(ok, { sent: 2, status: 202 });
  assert.deepEqual(sentBody, {
    host: "updraftpotterystudio.com",
    key: INDEXNOW_KEY,
    keyLocation: `https://updraftpotterystudio.com/${INDEXNOW_KEY}.txt`,
    urlList: ["https://updraftpotterystudio.com/", "https://updraftpotterystudio.com/shop.html"],
  });

  const failed = await submitIndexNow("https://updraftpotterystudio.com", ["https://updraftpotterystudio.com/"], async () => {
    throw new Error("offline");
  });
  assert.equal(failed.sent, 0);
  assert.equal(failed.error, "offline");
});

test("warmPhotos polls catalog until newly uploaded items/photos appear and warms all variants", async () => {
  let reads = 0;
  const warmed = [];
  const tally = await warmPhotos(
    { siteUrl: "https://example.test" },
    {
      waitForIds: ["ITEM_NEW"],
      waitForUrls: ["https://cdn.example/p1.jpeg"],
      pollMs: 1,
      maxWaitMs: 200,
      retryBusyBaseMs: 1,
      fetchImpl: async (url) => {
        if (url === "https://example.test/api/catalog") {
          reads++;
          const items = reads === 1 ? [] : [{ id: "ITEM_NEW", images: ["https://cdn.example/p1.jpeg"] }];
          return Response.json({ items });
        }
        warmed.push(url);
        const hit = url.includes("f=jpeg");
        return new Response("ok", { status: 200, headers: hit ? { "x-cache": "Hit from cloudfront" } : {} });
      },
    },
  );
  assert.equal(reads, 2);
  assert.equal(warmed.length, 7);
  assert.deepEqual(tally, { hit: 1, made: 6, failed: [], timedOut: false });
});

test("warmPhotos retries network errors without aborting other variants", async () => {
  let brokenAttempts = 0;
  const tally = await warmPhotos(
    { siteUrl: "https://example.test" },
    {
      pollMs: 1,
      maxWaitMs: 50,
      retryBusyBaseMs: 1,
      fetchImpl: async (url) => {
        if (url === "https://example.test/api/catalog") {
          return Response.json({ items: [{ id: "I1", images: ["https://cdn.example/p1.jpeg"] }] });
        }
        if (url.includes("f=jpeg")) {
          brokenAttempts++;
          throw new Error("socket reset");
        }
        return new Response("ok", { status: 200 });
      },
    },
  );
  assert.equal(brokenAttempts, 5);
  assert.equal(tally.made, 6);
  assert.equal(tally.failed.length, 1);
  assert.match(tally.failed[0], /^socket reset .*f=jpeg$/);
  assert.equal(tally.timedOut, false);
});

test("warmPhotos sets timedOut when catalog propagation misses the deadline", async () => {
  const tally = await warmPhotos(
    { siteUrl: "https://example.test" },
    {
      waitForIds: ["ITEM_MISSING"],
      pollMs: 1,
      maxWaitMs: 5,
      retryBusyBaseMs: 1,
      fetchImpl: async (url) => {
        if (url === "https://example.test/api/catalog") return Response.json({ items: [] });
        throw new Error(`unexpected fetch ${url}`);
      },
    },
  );
  assert.deepEqual(tally, { hit: 0, made: 0, failed: [], timedOut: true });
});

test("summarizeLogLines tallies referrers, utm_content tags, AI crawlers, and shop funnel events", () => {
  const lines = [
    JSON.stringify({
      timestamp: "2000000000",
      "cs-method": "GET",
      "cs-uri-stem": "/past-work.html",
      "cs-uri-query": "utm_source=pinterest&utm_medium=pin&utm_content=slab-platter",
      "cs(User-Agent)": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      "cs(Referer)": "https://www.pinterest.com/pin/123/",
      "sc-status": "200",
      "c-ip": "203.0.113.10",
    }),
    JSON.stringify({
      timestamp: "2000000001",
      "cs-method": "GET",
      "cs-uri-stem": "/p/pinterest.xml",
      "cs(User-Agent)": "Pinterestbot/1.0",
      "sc-status": "200",
      "c-ip": "203.0.113.11",
    }),
    JSON.stringify({
      timestamp: "2000000002",
      "cs-method": "GET",
      "cs-uri-stem": "/llms.txt",
      "cs(User-Agent)": "OAI-SearchBot/1.0",
      "sc-status": "200",
      "c-ip": "203.0.113.12",
    }),
    JSON.stringify({
      timestamp: "2000000003",
      "cs-method": "POST",
      "cs-uri-stem": "/api/subscribe",
      "cs(User-Agent)": "Mozilla/5.0",
      "sc-status": "200",
      "c-ip": "203.0.113.10",
    }),
  ];
  const s = summarizeLogLines(lines, { cutoffMs: 1_000_000_000_000, siteDomain: "updraftpotterystudio.com" });
  assert.equal(s.uniqueHumanIpCount, 1);
  assert.equal(s.refererHits.get("www.pinterest.com"), 1);
  assert.equal(s.utmHits.get("pinterest [slab-platter]"), 1);
  assert.equal(s.feedHits.get("/p/pinterest.xml (Pinterestbot)"), 1);
  assert.equal(s.aiHits.get("OpenAI (GPTBot / OAI-SearchBot / ChatGPT-User)"), 1);
  assert.equal(s.funnelHits.get("POST /api/subscribe (200)"), 1);
});

test("buildPinterestCsv maps catalog items to themed boards with unique utm_content links and skips sold items", () => {
  assert.equal(pinterestBoardFor({ name: "Nested lantern bowls, set of 3", category: "Sets" }), "Handmade Porcelain & Stoneware Bowls");
  assert.equal(pinterestBoardFor({ name: "Slim lantern vase", category: "Vases" }), "Handmade Ceramic Vases & Home Decor");
  assert.equal(pinterestBoardFor({ name: '"T O P" coasters, set of 3', category: "Sets" }), "Handmade Pottery Gifts & Tableware");

  const { csv, rows } = buildPinterestCsv(
    [
      {
        id: "ITEM_BOWL_1",
        name: "Lantern bowl",
        category: "Bowls",
        description: "Cone 6 porcelain · Tacoma crackle 26 glaze · 9½″ × 3¾″\nWheel-thrown in Tacoma.",
        images: ["https://cdn.example/bowl.jpeg"],
        updatedAt: "2026-12-09T10:00:00Z",
        variations: [{ id: "V1", price: 7000, stock: 1 }],
      },
      {
        id: "ITEM_SOLD_2",
        name: "Sold jar",
        category: "Vases",
        images: ["https://cdn.example/jar.jpeg"],
        variations: [{ id: "V2", price: 9000, stock: 0 }],
      },
    ],
    { siteUrl: "https://updraftpotterystudio.com" },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].board, "Handmade Porcelain & Stoneware Bowls");
  assert.match(rows[0].link, /^https:\/\/updraftpotterystudio\.com\/p\/ITEM_BOWL_1\?utm_source=pinterest&utm_medium=pin&utm_content=/);
  assert.ok(csv.startsWith("Title,Media URL,Pinterest board,Thumbnail,Description,Link,Publish date,Keywords\n"));
  assert.ok(!csv.includes("ITEM_SOLD_2"));
});

test("prod photo resizer concurrency covers high-output weekly drops and site.yaml shields the images origin", async () => {
  const ROOT = path.resolve(SITE, "..");
  const stages = JSON.parse(await readFile(path.join(ROOT, "deploy", "stages.json"), "utf8"));
  assert.ok(stages.prod.imagesConcurrency >= 25, "prod imagesConcurrency should cover large weekly pottery drops and feed crawls");
  assert.ok(
    stages.prod.imagesConcurrency <= stages.prod.apiConcurrency,
    "prod imagesConcurrency should stay within apiConcurrency for cold catalog checks",
  );
  assert.equal(warmConcurrencyFor(stages.staging.imagesConcurrency), 2);
  assert.equal(warmConcurrencyFor(stages.prod.imagesConcurrency), 8);

  const siteYaml = (await readFile(path.join(ROOT, "deploy", "site.yaml"), "utf8"))
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const imagesOrigin =
    siteYaml.match(/- Id: images\b[\s\S]*?(?=\n\s*(?:- !Ref AWS::NoValue|- !If\b|- Id:|DefaultCacheBehavior:)|$)/)?.[0] ?? "";
  assert.match(imagesOrigin, /\bOriginShield:[\s\S]*?\bEnabled:\s*true\b/);
  assert.match(imagesOrigin, /\bOriginShield:[\s\S]*?\bOriginShieldRegion:\s*us-east-1\b/);
  assert.equal((siteYaml.match(/\bOriginShield:/g) ?? []).length, 1, "only the cached images origin should use OriginShield");
});

test("minifyHtml strips comments and structural whitespace while preserving inline phrasing and raw blocks", () => {
  const input = `<!DOCTYPE html>
<html lang="en">
  <!-- build comment -->
  <body>
    <header class="site-header" data-rule="a > b">
      <a class="cart-link" href="/shop.html#cart">Cart <span class="badge">0</span><span class="vh"> items</span></a>
    </header>
    <main>
      <h1>Pottery shaped by hand,<br> fired in Tacoma.</h1>
      <p>
        Powered by
        <a href="https://example.com/a">core</a>
        <a href="https://example.com/b">catalog</a>.
      </p>
      <script type="application/ld+json">{"a": "keep   spaces <!-- not a comment -->"}</script>
    </main>
  </body>
</html>`;
  assert.equal(
    minifyHtml(input),
    '<!doctype html><html lang="en"><body><header class="site-header" data-rule="a > b">' +
      '<a class="cart-link" href="/shop.html#cart">Cart <span class="badge">0</span><span class="vh"> items</span></a>' +
      "</header><main><h1>Pottery shaped by hand,<br> fired in Tacoma.</h1>" +
      '<p>Powered by <a href="https://example.com/a">core</a> <a href="https://example.com/b">catalog</a>.</p>' +
      '<script type="application/ld+json">{"a": "keep   spaces <!-- not a comment -->"}</script></main></body></html>',
  );
});
