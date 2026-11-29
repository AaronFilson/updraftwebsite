// Best-effort post-sale refresh: clears CloudFront's 5-minute /p/* cache for sold pieces and their
// feeds, and notifies IndexNow on production. Never throws, so a CDN or IndexNow hiccup cannot affect
// an already-completed payment response.
const INDEXNOW_KEY = "b8f4c2e9a1d740639e5c82b1f7a3d904";

let cfClientPromise;
function cloudFrontInvalidate(distributionId, paths) {
  cfClientPromise ??= (async () => {
    const pkg = "@aws-sdk/client-cloudfront";
    const { CloudFrontClient, CreateInvalidationCommand } = await import(pkg);
    const client = new CloudFrontClient({ region: "us-east-1" });
    return (distId, items) =>
      client.send(
        new CreateInvalidationCommand({
          DistributionId: distId,
          InvalidationBatch: {
            CallerReference: `sale-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            Paths: { Quantity: items.length, Items: items },
          },
        }),
        { abortSignal: AbortSignal.timeout(3_000) },
      );
  })().catch((err) => {
    cfClientPromise = undefined;
    throw err;
  });
  return cfClientPromise.then((send) => send(distributionId, paths));
}

let customInvalidator = null;
/** @param {((distId: string, paths: string[]) => Promise<unknown>) | null} fn */
export function _setInvalidator(fn) {
  customInvalidator = fn;
}

/**
 * Clears cached piece pages/feeds and pings IndexNow after a completed checkout.
 * @param {string[]} itemIds Square catalog ITEM ids included in the completed order
 */
export async function afterSale(itemIds) {
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (!ids.length) return;

  const distId = (process.env.DISTRIBUTION_ID ?? "").trim();
  const origin = (process.env.ALLOWED_ORIGIN ?? "").replace(/\/$/, "");
  const prod = process.env.SQUARE_ENV === "production" && /^https:\/\/[^/]+$/.test(origin);

  const tasks = [];
  if (distId) {
    const paths = [...ids.map((id) => `/p/${encodeURIComponent(id)}`), "/p/sitemap.xml", "/p/feed.xml", "/p/merchant.xml"];
    const run = customInvalidator ?? cloudFrontInvalidate;
    tasks.push(
      run(distId, paths).catch((err) => {
        console.error("SALE_INVALIDATE_FAILED", err?.message ?? err);
      }),
    );
  }

  if (prod) {
    const host = new URL(origin).host;
    const urlList = [`${origin}/`, `${origin}/shop.html`, ...ids.map((id) => `${origin}/p/${encodeURIComponent(id)}`)];
    tasks.push(
      fetch("https://api.indexnow.org/indexnow", {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          host,
          key: INDEXNOW_KEY,
          keyLocation: `${origin}/${INDEXNOW_KEY}.txt`,
          urlList,
        }),
        signal: AbortSignal.timeout(3_000),
      })
        .then((res) => {
          if (res.status >= 400) console.error("SALE_INDEXNOW_FAILED", `HTTP ${res.status}`);
        })
        .catch((err) => {
          console.error("SALE_INDEXNOW_FAILED", err?.message ?? err);
        }),
    );
  }

  if (tasks.length) await Promise.allSettled(tasks);
}
