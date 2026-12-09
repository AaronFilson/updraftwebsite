// Queries Google Search Console (sitemaps, search analytics, and live URL/Rich-Result inspection)
// using local gcloud Application Default Credentials (no static service-account keys needed).
//   npm run gsc                        sitemaps + last 28 days analytics + inspect key/piece URLs
//   npm run gsc -- --days 90           analytics over 90 days
//   npm run gsc -- --no-inspect        skip per-URL inspection (faster)
//   npm run gsc -- --inspect <url>     print full URL inspection JSON for one URL
//   npm run gsc -- --submit-sitemap    submit https://updraftpotterystudio.com/sitemap.xml
//   npm run gsc -- --submit-feed       submit https://updraftpotterystudio.com/p/feed.xml
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const SITE_HOST = "updraftpotterystudio.com";
const SITE_URL = `https://${SITE_HOST}`;
const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const days = Math.max(1, Number(opt("--days") ?? 28));
const inspectOne = opt("--inspect");
const skipInspect = args.includes("--no-inspect");
const submitSitemap = args.includes("--submit-sitemap");
const submitFeed = args.includes("--submit-feed");

function loadAdc() {
  const file =
    process.env.GOOGLE_APPLICATION_CREDENTIALS || path.join(homedir(), ".config", "gcloud", "application_default_credentials.json");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(
      `Could not read ADC credentials at ${file} (${err.message}). Run:\n` +
        `  gcloud auth application-default login --scopes=https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/webmasters`,
      { cause: err },
    );
  }
}

async function accessToken(adc) {
  const body = new URLSearchParams({
    client_id: adc.client_id,
    client_secret: adc.client_secret,
    refresh_token: adc.refresh_token,
    grant_type: "refresh_token",
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(`OAuth token refresh failed: ${JSON.stringify(data)}`);
  return data.access_token;
}

const adc = loadAdc();
const quotaProject = process.env.GSC_QUOTA_PROJECT || adc.quota_project_id || "";
const token = await accessToken(adc);

/**
 * @param {string} url
 * @param {{ method?: string, body?: unknown }} [opts]
 */
async function gscFetch(url, { method = "GET", body } = {}) {
  /** @type {Record<string, string>} */
  const headers = { authorization: `Bearer ${token}` };
  if (quotaProject) headers["x-goog-user-project"] = quotaProject;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${url} -> HTTP ${res.status}: ${data.error?.message ?? text}`);
  return data;
}

const { siteEntry = [] } = await gscFetch("https://searchconsole.googleapis.com/webmasters/v3/sites");
const CANDIDATE_PROPERTIES = [
  `sc-domain:${SITE_HOST}`,
  `${SITE_URL}/`,
  `http://${SITE_HOST}/`,
  `https://www.${SITE_HOST}/`,
  `http://www.${SITE_HOST}/`,
];
const match = CANDIDATE_PROPERTIES.map((u) => siteEntry.find((s) => s.siteUrl === u)).find(Boolean);

if (!match) {
  console.log("Accessible Search Console properties:", siteEntry.map((s) => s.siteUrl).join(", ") || "(none)");
  throw new Error(`No Search Console property matching ${SITE_HOST} found for this Google account.`);
}

const property = match.siteUrl;
const encProp = encodeURIComponent(property);
console.log(`Property: ${property} (${match.permissionLevel})`);

if (submitSitemap) {
  const sm = `${SITE_URL}/sitemap.xml`;
  await gscFetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encProp}/sitemaps/${encodeURIComponent(sm)}`, {
    method: "PUT",
  });
  console.log(`Submitted sitemap: ${sm}`);
}

if (submitFeed) {
  const feedUrl = `${SITE_URL}/p/feed.xml`;
  await gscFetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encProp}/sitemaps/${encodeURIComponent(feedUrl)}`, {
    method: "PUT",
  });
  console.log(`Submitted feed: ${feedUrl}`);
}

if (inspectOne) {
  const out = await gscFetch("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
    method: "POST",
    body: { inspectionUrl: inspectOne, siteUrl: property },
  });
  console.log(JSON.stringify(out.inspectionResult, null, 2));
  process.exit(0);
}

// 1. Sitemaps
console.log("\n== Sitemaps");
const { sitemap = [] } = await gscFetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encProp}/sitemaps`);
if (!sitemap.length) {
  console.log("  (none submitted — run: npm run gsc -- --submit-sitemap)");
} else {
  for (const s of sitemap) {
    const counts = (s.contents ?? []).map((c) => `${c.type}: ${c.submitted ?? 0} submitted / ${c.indexed ?? 0} indexed`).join(", ");
    console.log(
      `  ${s.path}  lastRead=${s.lastDownloaded?.slice(0, 16) ?? "never"}  errors=${s.errors ?? 0}  warnings=${s.warnings ?? 0}${counts ? `  [${counts}]` : ""}`,
    );
  }
}

// 2. Search Analytics
const fmtDate = (d) => d.toISOString().slice(0, 10);
const end = new Date();
const start = new Date(Date.now() - days * 86_400_000);
const queryAnalytics = (dimensions, rowLimit = 15) =>
  gscFetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encProp}/searchAnalytics/query`, {
    method: "POST",
    body: { startDate: fmtDate(start), endDate: fmtDate(end), dimensions, rowLimit },
  });

const [totals, byQuery, byPage] = await Promise.all([queryAnalytics([]), queryAnalytics(["query"], 15), queryAnalytics(["page"], 15)]);
const tRow = totals.rows?.[0];
console.log(
  `\n== Search Performance (${fmtDate(start)} to ${fmtDate(end)}): ` +
    (tRow
      ? `${tRow.clicks} clicks, ${tRow.impressions} impressions, CTR ${(tRow.ctr * 100).toFixed(1)}%, avg pos ${tRow.position.toFixed(1)}`
      : "no clicks/impressions recorded yet"),
);

if (byQuery.rows?.length) {
  console.log("\n== Top Queries");
  for (const r of byQuery.rows) {
    console.log(
      `  ${String(r.clicks).padStart(4)} clicks  ${String(r.impressions).padStart(5)} impr  pos ${r.position.toFixed(1).padStart(4)}  ${r.keys[0]}`,
    );
  }
}

if (byPage.rows?.length) {
  console.log("\n== Top Pages");
  for (const r of byPage.rows) {
    console.log(
      `  ${String(r.clicks).padStart(4)} clicks  ${String(r.impressions).padStart(5)} impr  pos ${r.position.toFixed(1).padStart(4)}  ${r.keys[0]}`,
    );
  }
}

// 3. URL Inspection across static pages + live pieces
if (!skipInspect) {
  const staticUrls = [
    "/",
    "/shop.html",
    "/past-work.html",
    "/about.html",
    "/kilns.html",
    "/terms.html",
    "/care.html",
    "/policies.html",
    "/gifts.html",
  ].map((p) => `${SITE_URL}${p}`);
  let pieceUrls = [];
  try {
    const xml = await (await fetch(`${SITE_URL}/p/sitemap.xml`, { signal: AbortSignal.timeout(8_000) })).text();
    pieceUrls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  } catch {
    /* optional */
  }
  const urls = [...staticUrls, ...pieceUrls];
  console.log(`\n== URL Inspection (${urls.length} URLs)`);
  for (const u of urls) {
    const { inspectionResult: r } = await gscFetch("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
      method: "POST",
      body: { inspectionUrl: u, siteUrl: property },
    });
    const idx = r.indexStatusResult ?? {};
    const rich = (r.richResultsResult?.detectedItems ?? [])
      .map((d) => {
        const type = d.richResultType || "Profile/Entity";
        const issues = (d.items ?? []).flatMap((i) => i.issues ?? []).map((x) => `${x.severity}:${x.issueMessage}`);
        return issues.length ? `${type}(${issues.join("; ")})` : type;
      })
      .join(", ");
    const crawled = idx.lastCrawlTime ? idx.lastCrawlTime.slice(0, 16) : "never";
    const pathLabel = u.replace(SITE_URL, "") || "/";
    console.log(
      `  ${(idx.verdict ?? "UNKNOWN").padEnd(7)}  ${(idx.coverageState ?? "unknown").padEnd(32)}  crawled=${crawled}  ${pathLabel}${rich ? `  [${rich}]` : ""}`,
    );
  }
}
