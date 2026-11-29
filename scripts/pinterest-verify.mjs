// Adds or updates a Pinterest domain-verification TXT value on updraftpotterystudio.com in Route 53
// while preserving Google Search Console's TXT value (and any other existing TXT entries).
//   node scripts/pinterest-verify.mjs <verification-code> --dry-run
//   node scripts/pinterest-verify.mjs <verification-code>
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DOMAIN = "updraftpotterystudio.com.";
const ZONE = "Z88UBBDI22ZJ9";
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const raw = args
  .find((a) => !a.startsWith("--"))
  ?.trim()
  .replace(/^pinterest-site-verification=/i, "");

if (!raw || !/^[A-Za-z0-9_-]{16,64}$/.test(raw)) {
  throw new Error("Usage: node scripts/pinterest-verify.mjs <pinterest-verification-code> [--dry-run]");
}

const aws = (...a) => execFileSync("aws", a, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const sets = JSON.parse(aws("route53", "list-resource-record-sets", "--hosted-zone-id", ZONE, "--output", "json")).ResourceRecordSets;
const existing = sets.find((r) => r.Name === DOMAIN && r.Type === "TXT");

const unquoted = (existing?.ResourceRecords ?? [])
  .map((r) => r.Value.replace(/^"|"$/g, ""))
  .filter((v) => !/^pinterest-site-verification=/i.test(v));
unquoted.push(`pinterest-site-verification=${raw}`);

const batch = {
  Comment: "Add/update Pinterest domain verification TXT record",
  Changes: [
    {
      Action: "UPSERT",
      ResourceRecordSet: {
        Name: DOMAIN,
        Type: "TXT",
        TTL: existing?.TTL ?? 300,
        ResourceRecords: unquoted.map((v) => ({ Value: `"${v}"` })),
      },
    },
  ],
};

console.log(JSON.stringify(batch, null, 2));
if (dry) process.exit(0);

const file = path.join(tmpdir(), `updraft-pinterest-${Date.now()}.json`);
writeFileSync(file, JSON.stringify(batch));
try {
  const out = JSON.parse(
    aws("route53", "change-resource-record-sets", "--hosted-zone-id", ZONE, "--change-batch", `file://${file}`, "--output", "json"),
  );
  console.log(`\nSubmitted ${out.ChangeInfo.Id} (${out.ChangeInfo.Status}). Route 53 applies it within about a minute.`);
} finally {
  rmSync(file, { force: true });
}
