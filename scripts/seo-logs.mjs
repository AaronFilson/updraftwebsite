// Summarises cookie-free CloudFront standard logs v2 (JSON / gzipped JSON in S3):
// search-bot crawls, top page & piece views, and campaign query tags (e.g. ?utm_source=share).
//   npm run seo-logs                        last 7 days on production
//   npm run seo-logs -- --days 30           last 30 days
//   npm run seo-logs -- --stage staging     staging logs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { currentStage } from "./stage.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const days = Math.max(1, Number(opt("--days") ?? 7));
const stage = currentStage();

const aws = (...a) => execFileSync("aws", ["--region", "us-east-1", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const outputs = Object.fromEntries(
  JSON.parse(
    aws("cloudformation", "describe-stacks", "--stack-name", stage.siteStack, "--query", "Stacks[0].Outputs", "--output", "json"),
  ).map((o) => [o.OutputKey, o.OutputValue]),
);
const bucket = outputs.LogsBucketName;
if (!bucket) throw new Error(`Stack "${stage.siteStack}" has no LogsBucketName output yet; deploy with EnableAccessLogs=true first.`);

const cutoffMs = Date.now() - days * 86_400_000;
const listed = JSON.parse(aws("s3api", "list-objects-v2", "--bucket", bucket, "--output", "json")).Contents ?? [];
const recent = listed.filter((o) => Date.parse(o.LastModified) >= cutoffMs);

if (!recent.length) {
  console.log(`No CloudFront log files in s3://${bucket} from the last ${days} day(s) yet.`);
  process.exit(0);
}

/** @type {[string, RegExp][]} */
const BOTS = [
  ["Googlebot", /Googlebot|GoogleOther|Google-Extended|Storebot-Google|Google-InspectionTool|google-xrawler/i],
  ["Bingbot", /bingbot|adidxbot|BingPreview/i],
  ["DuckDuckBot", /DuckDuckBot/i],
  ["Pinterestbot", /Pinterestbot/i],
  ["Applebot", /Applebot/i],
  ["Social Previews", /facebookexternalhit|Facebot|Twitterbot|Slackbot|Discordbot|LinkedInBot|WhatsApp/i],
  [
    "AI Crawlers",
    /GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|anthropic-ai|PerplexityBot|Perplexity-User|Amazonbot|meta-externalagent|meta-externalfetcher|ExaSearchBot|Bytespider|CCBot|cohere-ai/i,
  ],
  [
    "Other Bots",
    /bot|crawler|spider|slurp|HeadlessChrome|Go-http-client|python-requests|^curl\/|Palo Alto Networks|Chrome Privacy Preserving Prefetch/i,
  ],
];

const FEED_PATHS = new Set(["/sitemap.xml", "/sitemap-pages.xml", "/p/sitemap.xml", "/p/feed.xml", "/p/merchant.xml", "/llms.txt"]);

const botHits = new Map();
const feedHits = new Map();
const pageHits = new Map();
const utmHits = new Map();
let totalRecords = 0;

const dir = mkdtempSync(path.join(tmpdir(), "updraft-logs-"));
try {
  aws("s3", "sync", `s3://${bucket}`, dir, "--no-progress");
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));

  for (const file of files) {
    const raw = readFileSync(file);
    const text = file.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith("#")) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const ts = rec.timestamp ? Number(rec.timestamp) * 1000 : Date.parse(`${rec.date ?? ""}T${rec.time ?? "00:00:00"}Z`);
      if (Number.isFinite(ts) && ts < cutoffMs) continue;
      totalRecords++;

      const uri = rec["cs-uri-stem"] ?? "/";
      const query = rec["cs-uri-query"] ?? "";
      const ua = decodeURIComponent(rec["cs(User-Agent)"] ?? "");
      const status = Number(rec["sc-status"] ?? 0);

      // Internal Lambda fetches (e.g. Api reading /piece-shell.html via Node undici) are neither bots nor visitors.
      const isInternal = /^node$|undici/i.test(ua);
      const bot = isInternal ? null : (BOTS.find(([, re]) => re.test(ua))?.[0] ?? null);
      if (bot) botHits.set(bot, (botHits.get(bot) ?? 0) + 1);

      if (!isInternal && FEED_PATHS.has(uri) && status >= 200 && status < 400) {
        const key = `${uri} (${bot ?? "Direct"})`;
        feedHits.set(key, (feedHits.get(key) ?? 0) + 1);
      }

      const isPage =
        (uri === "/" || uri.endsWith(".html") || (uri.startsWith("/p/") && !uri.endsWith(".xml"))) &&
        uri !== "/piece-shell.html" &&
        uri !== "/error.html";
      if (!bot && !isInternal && isPage && status >= 200 && status < 400) {
        pageHits.set(uri, (pageHits.get(uri) ?? 0) + 1);
      }

      if (query && query !== "-") {
        const params = new URLSearchParams(query);
        const src = params.get("utm_source");
        if (src) utmHits.set(src, (utmHits.get(src) ?? 0) + 1);
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const top = (map, n = 15) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
const printTable = (title, rows) => {
  console.log(`\n== ${title}`);
  if (!rows.length) {
    console.log("  (none)");
    return;
  }
  for (const [k, v] of rows) console.log(`  ${String(v).padStart(6)}  ${k}`);
};

console.log(
  `CloudFront logs (${stage.name}, s3://${bucket}) — last ${days} day(s): ${totalRecords} requests across ${recent.length} file(s)`,
);
printTable("Search & Social Bot Crawls", top(botHits));
printTable("Feed, Sitemap & llms.txt Fetches", top(feedHits));
printTable("Top Human Page & Piece Views", top(pageHits));
printTable("Campaign Visits (utm_source)", top(utmHits));
