// Makes every resized copy of the shop's photos that the site asks for, so the first visitors after
// new pieces go up get them from CloudFront's cache instead of all waiting on the resizer at once (it
// handles imagesConcurrency at a time, deploy/stages.json; past that it answers 429).
// Run automatically at the end of load-items and replace-photos, or manually via:
//   npm run warm-photos                     production
//   npm run warm-photos -- --stage staging  staging
import path from "node:path";
import { fileURLToPath } from "node:url";
import { currentStage } from "./stage.mjs";

const MIN_AT_ONCE = 2;
const MAX_AT_ONCE = 8;

/**
 * Picks a parallel warm worker count from a stage's imagesConcurrency (up to 1/3 of the cap,
 * clamped to 2..8), speeding up big weekly batches while leaving most capacity free for shoppers.
 * @param {number} [imagesConcurrency]
 */
export function warmConcurrencyFor(imagesConcurrency = 5) {
  return Math.min(MAX_AT_ONCE, Math.max(MIN_AT_ONCE, Math.floor(Number(imagesConcurrency || 5) / 3)));
}

// The sizes the site uses (site/js/shop.js cards, site/js/piece-view.js, and backend/src/piece-page.mjs:
// the piece page's photos, and the 1200px JPEGs in its preview and product data).
const MAIN = [
  [400, "avif"],
  [400, "webp"],
  [800, "avif"],
  [800, "webp"],
  [1600, "avif"],
  [1600, "webp"],
  [1200, "jpeg"],
];
const OTHER = MAIN;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Polls `/api/catalog` until optional newly uploaded item IDs / photo URLs are visible, then warms
 * every resized `/api/img` variant for the stage's catalog through CloudFront.
 * @param {{ siteUrl: string, imagesConcurrency?: number }} stage
 * @param {{ waitForIds?: string[], waitForUrls?: string[], concurrency?: number, pollMs?: number, maxWaitMs?: number, retryNotFoundMs?: number, retryBusyBaseMs?: number, fetchImpl?: typeof fetch }} [opts]
 */
export async function warmPhotos(
  stage,
  {
    waitForIds = [],
    waitForUrls = [],
    concurrency = warmConcurrencyFor(stage.imagesConcurrency),
    pollMs = 5_000,
    maxWaitMs = 60_000,
    retryNotFoundMs = 65_000,
    retryBusyBaseMs = 1000,
    fetchImpl = fetch,
  } = {},
) {
  const readCatalog = async () => {
    const res = await fetchImpl(`${stage.siteUrl}/api/catalog`);
    if (!res.ok) throw new Error(`${stage.siteUrl}/api/catalog answered ${res.status}`);
    const body = await res.json();
    return body.items ?? body;
  };
  const ready = (items) => {
    const itemIds = new Set(items.map((i) => i.id));
    const photoUrls = new Set(items.flatMap((i) => (i.images?.length ? i.images : [i.image].filter(Boolean))));
    return waitForIds.every((id) => itemIds.has(id)) && waitForUrls.every((u) => photoUrls.has(u));
  };

  let items = [];
  const needWait = waitForIds.length > 0 || waitForUrls.length > 0;
  const deadline = Date.now() + maxWaitMs;
  let waited = false;
  let timedOut = false;
  for (;;) {
    try {
      items = await readCatalog();
      if (!needWait || ready(items)) break;
    } catch (err) {
      if (!needWait || Date.now() >= deadline) throw err;
    }
    if (Date.now() >= deadline) {
      console.warn("Catalog did not show all newly uploaded items/photos yet; warming current catalog.");
      timedOut = true;
      break;
    }
    if (!waited) {
      console.log(`Waiting for ${stage.siteUrl}/api/catalog to pick up newly uploaded pieces/photos...`);
      waited = true;
    }
    await sleep(pollMs);
  }

  const urls = items.flatMap((item) =>
    (item.images?.length ? item.images : [item.image].filter(Boolean)).flatMap((photo, i) =>
      (i === 0 ? MAIN : OTHER).map(([w, f]) => `${stage.siteUrl}/api/img?u=${encodeURIComponent(photo)}&w=${w}&f=${f}`),
    ),
  );
  const atOnce = Math.max(1, concurrency);
  console.log(`Warming ${urls.length} photo copies on ${stage.siteUrl}, ${atOnce} at a time`);

  const tally = { hit: 0, made: 0, failed: [], timedOut };
  async function warm(url) {
    for (let attempt = 1; attempt <= 5; attempt++) {
      let r;
      try {
        r = await fetchImpl(url);
        await r.arrayBuffer();
      } catch (err) {
        if (attempt < 5) {
          await sleep(retryBusyBaseMs * 2 ** attempt);
          continue;
        }
        return tally.failed.push(`${err?.message ?? err} ${url}`);
      }
      if (r.ok) return tally[/hit/i.test(r.headers.get("x-cache") ?? "") ? "hit" : "made"]++;
      // 429/5xx: the resizer is busy. 404: the resizer hasn't seen the new catalog yet, and CloudFront
      // keeps that answer for a minute.
      if (r.status === 404 && attempt < 3) await sleep(retryNotFoundMs);
      else if ((r.status === 429 || r.status >= 500) && attempt < 5) await sleep(retryBusyBaseMs * 2 ** attempt);
      else return tally.failed.push(`${r.status} ${url}`);
    }
  }
  const queue = [...urls];
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      while (queue.length) await warm(queue.shift());
    }),
  );
  console.log(`Done: ${tally.made} made, ${tally.hit} already cached, ${tally.failed.length} failed`);
  if (tally.failed.length) console.log(tally.failed.join("\n"));
  return tally;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stage = currentStage();
  const tally = await warmPhotos(stage);
  if (tally.failed.length || tally.timedOut) process.exitCode = 1;
}
