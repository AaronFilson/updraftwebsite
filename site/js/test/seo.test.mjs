import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { INDEXNOW_KEY, submitIndexNow } from "../../../scripts/indexnow.mjs";
import { warmPhotos } from "../../../scripts/warm-photos.mjs";

const SITE = path.resolve(import.meta.dirname, "..", "..");
const PAGES = [
  "index.html",
  "shop.html",
  "past-work.html",
  "about.html",
  "kilns.html",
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
