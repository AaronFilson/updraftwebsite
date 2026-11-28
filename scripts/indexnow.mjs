// IndexNow (Bing, DuckDuckGo, Ecosia, Yahoo, Yandex): tells participating search engines whenever
// production pages or Square pieces change, instead of waiting days or weeks for a re-crawl.
// build.mjs writes dist/<INDEXNOW_KEY>.txt on indexable stages so engines can verify host ownership.
//   node scripts/indexnow.mjs             notify IndexNow of all sitemap + piece URLs on production
//   node scripts/indexnow.mjs --dry-run   list the URLs that would be sent
import { pathToFileURL } from "node:url";
import { currentStage } from "./stage.mjs";

export const INDEXNOW_KEY = "b8f4c2e9a1d740639e5c82b1f7a3d904";

/**
 * Submits changed canonical URLs to IndexNow. Never throws: search notification must never fail a deploy.
 * @param {string} siteUrl e.g. https://updraftpotterystudio.com
 * @param {string[]} urls full https:// URLs on the same host
 * @param {typeof fetch} [fetchFn]
 */
export async function submitIndexNow(siteUrl, urls, fetchFn = fetch) {
  const base = siteUrl.replace(/\/$/, "");
  const host = new URL(base).host;
  const urlList = [...new Set(urls)].filter((u) => {
    try {
      return new URL(u).host === host;
    } catch {
      return false;
    }
  });
  if (!urlList.length) return { sent: 0, status: 0 };
  try {
    const res = await fetchFn("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host,
        key: INDEXNOW_KEY,
        keyLocation: `${base}/${INDEXNOW_KEY}.txt`,
        urlList,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    return { sent: urlList.length, status: res.status };
  } catch (err) {
    return { sent: 0, status: 0, error: err.message };
  }
}

async function sitemapLocs(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(6_000) });
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  const xml = await res.text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stage = currentStage();
  if (!stage.indexable) throw new Error(`Stage "${stage.name}" is not indexable; IndexNow only runs for indexable stages.`);
  const dry = process.argv.includes("--dry-run");
  const [pages, pieces] = await Promise.all([
    sitemapLocs(`${stage.siteUrl}/sitemap-pages.xml`),
    sitemapLocs(`${stage.siteUrl}/p/sitemap.xml`),
  ]);
  const urls = [...new Set([...pages, ...pieces])];
  if (dry) {
    console.log(`Dry run: would submit ${urls.length} URLs for ${stage.siteUrl}:\n  ${urls.join("\n  ")}`);
  } else {
    const res = await submitIndexNow(stage.siteUrl, urls);
    console.log(`IndexNow: ${res.sent ? `notified (${res.sent} URLs, HTTP ${res.status})` : `failed (${res.error ?? "no URLs"})`}`);
    if (!res.sent || res.status >= 400) process.exitCode = 1;
  }
}
