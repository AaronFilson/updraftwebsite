// Summarises cookie-free CloudFront standard logs v2 (JSON / gzipped JSON in S3):
// search & AI bot crawls, feed/sitemap/llms.txt fetches, top human page & piece views,
// external referrers, campaign query tags (utm_source / utm_content), and shop API funnel events.
//   npm run seo-logs                        last 7 days on production
//   npm run seo-logs -- --days 30           last 30 days
//   npm run seo-logs -- --stage staging     staging logs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { currentStage } from "./stage.mjs";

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

/** @type {[string, RegExp][]} */
const AI_AGENTS = [
  ["OpenAI (GPTBot / OAI-SearchBot / ChatGPT-User)", /GPTBot|OAI-SearchBot|ChatGPT-User/i],
  ["Amazonbot", /Amazonbot/i],
  ["Anthropic (ClaudeBot / Claude-SearchBot / Claude-User)", /ClaudeBot|Claude-SearchBot|Claude-User|anthropic-ai/i],
  ["Perplexity", /PerplexityBot|Perplexity-User/i],
  ["Meta AI", /meta-externalagent|meta-externalfetcher/i],
  ["Google-Extended", /Google-Extended/i],
  ["Bytespider", /Bytespider/i],
  ["CommonCrawl (CCBot)", /CCBot/i],
];

const FEED_PATHS = new Set([
  "/sitemap.xml",
  "/sitemap-pages.xml",
  "/p/sitemap.xml",
  "/p/feed.xml",
  "/p/merchant.xml",
  "/p/pinterest.xml",
  "/llms.txt",
]);

const FUNNEL_PATHS = new Set(["/api/subscribe", "/api/quote", "/api/checkout"]);

/**
 * Aggregates raw JSONL CloudFront v2 log lines into bot, feed, page, referrer, campaign, and funnel maps.
 * @param {Iterable<string>} lines
 * @param {{ cutoffMs?: number, siteDomain?: string }} [opts]
 */
export function summarizeLogLines(lines, { cutoffMs = 0, siteDomain = "updraftpotterystudio.com" } = {}) {
  const botHits = new Map();
  const aiHits = new Map();
  const feedHits = new Map();
  const pageHits = new Map();
  const refererHits = new Map();
  const utmHits = new Map();
  const funnelHits = new Map();
  const uniqueHumanIps = new Set();
  let totalRecords = 0;
  let imgThrottles = 0;

  for (const line of lines) {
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
    const method = rec["cs-method"] ?? "GET";
    const query = rec["cs-uri-query"] ?? "";
    const ua = decodeURIComponent(rec["cs(User-Agent)"] ?? "");
    const status = Number(rec["sc-status"] ?? 0);
    const refRaw = rec["cs(Referer)"] ?? rec["cs-referer"] ?? "-";
    const ip = rec["c-ip"] ?? "";

    // Internal Lambda fetches (e.g. Api reading /piece-shell.html via Node undici) are neither bots nor visitors.
    const isInternal = /^node$|undici/i.test(ua);
    const bot = isInternal ? null : (BOTS.find(([, re]) => re.test(ua))?.[0] ?? null);
    if (bot) botHits.set(bot, (botHits.get(bot) ?? 0) + 1);

    if (!isInternal) {
      for (const [label, re] of AI_AGENTS) {
        if (re.test(ua)) aiHits.set(label, (aiHits.get(label) ?? 0) + 1);
      }
    }

    if (!isInternal && FEED_PATHS.has(uri) && status >= 200 && status < 400) {
      const key = `${uri} (${bot ?? "Direct"})`;
      feedHits.set(key, (feedHits.get(key) ?? 0) + 1);
    }

    if (!isInternal && method === "POST" && FUNNEL_PATHS.has(uri)) {
      const key = `POST ${uri} (${status})`;
      funnelHits.set(key, (funnelHits.get(key) ?? 0) + 1);
    }
    if (uri === "/api/img" && status === 429) imgThrottles++;

    const isPage =
      (uri === "/" || uri.endsWith(".html") || (uri.startsWith("/p/") && !uri.endsWith(".xml"))) &&
      uri !== "/piece-shell.html" &&
      uri !== "/error.html";
    if (!bot && !isInternal && isPage && status >= 200 && status < 400) {
      pageHits.set(uri, (pageHits.get(uri) ?? 0) + 1);
      if (ip) uniqueHumanIps.add(ip);
      if (refRaw && refRaw !== "-") {
        try {
          const host = new URL(refRaw).hostname.toLowerCase();
          if (host && host !== siteDomain && !host.endsWith(`.${siteDomain}`)) {
            refererHits.set(host, (refererHits.get(host) ?? 0) + 1);
          }
        } catch {
          /* malformed referer header */
        }
      }
    }

    if (query && query !== "-") {
      const params = new URLSearchParams(query);
      const src = params.get("utm_source");
      const content = params.get("utm_content");
      if (src) {
        const key = content ? `${src} [${content}]` : src;
        utmHits.set(key, (utmHits.get(key) ?? 0) + 1);
      }
    }
  }

  if (imgThrottles > 0) funnelHits.set("GET /api/img (429 throttled)", imgThrottles);

  return {
    totalRecords,
    uniqueHumanIpCount: uniqueHumanIps.size,
    botHits,
    aiHits,
    feedHits,
    pageHits,
    refererHits,
    utmHits,
    funnelHits,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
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

  const allLines = [];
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
        if (line) allLines.push(line);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const summary = summarizeLogLines(allLines, { cutoffMs, siteDomain: stage.domain });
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
    `CloudFront logs (${stage.name}, s3://${bucket}) — last ${days} day(s): ` +
      `${summary.totalRecords} requests across ${recent.length} file(s), ${summary.uniqueHumanIpCount} unique human page-view IP(s)`,
  );
  printTable("Search & Social Bot Crawls", top(summary.botHits));
  if (summary.aiHits.size) printTable("AI & LLM Crawler Breakdown", top(summary.aiHits));
  printTable("Feed, Sitemap & llms.txt Fetches", top(summary.feedHits));
  printTable("Top Human Page & Piece Views", top(summary.pageHits));
  printTable("External Referrers (Human Page Views)", top(summary.refererHits));
  printTable("Campaign Visits (utm_source / utm_content)", top(summary.utmHits));
  printTable("Shop & Newsletter Funnel (/api/*)", top(summary.funnelHits));
}
