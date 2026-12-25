import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getLicenseReviewReasons } from "./license-policy.mjs";

const outputPath = process.env.DEPENDENCY_LICENSE_REPORT ?? "artifacts/dependency-licenses.json";
const raw = execFileSync("pnpm", ["licenses", "list", "--json"], {
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});
const grouped = JSON.parse(raw);
if (!grouped || typeof grouped !== "object" || Array.isArray(grouped)) {
  throw new Error("pnpm licenses returned an unexpected report shape.");
}

const packages = [];
for (const [license, entries] of Object.entries(grouped)) {
  if (!Array.isArray(entries)) {
    throw new Error(`License group "${license}" did not contain a package list.`);
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== "string" || !Array.isArray(entry.versions) || entry.versions.length === 0 || entry.versions.some((version) => typeof version !== "string")) {
      throw new Error(`License group "${license}" contained an invalid package record.`);
    }
    packages.push({
      name: entry.name,
      versions: entry.versions,
      license,
      ...(Array.isArray(entry.paths) ? { paths: entry.paths.filter((path) => typeof path === "string") } : {}),
      ...(typeof entry.author === "string" ? { author: entry.author } : {}),
      ...(typeof entry.homepage === "string" ? { homepage: entry.homepage } : {}),
    });
  }
}

packages.sort((a, b) => a.name.localeCompare(b.name) || a.versions[0].localeCompare(b.versions[0]));
const unknown = packages.filter(({ license }) =>
  /^(?:unknown|unlicensed|noassertion)$/i.test(license.trim()) ||
  /^licenseref-/i.test(license.trim()) ||
  /see license in/i.test(license),
);
const policyReview = packages.flatMap((item) => {
  const reasons = getLicenseReviewReasons(item.license);
  return reasons.length > 0
    ? [{ name: item.name, versions: item.versions, license: item.license, reasons }]
    : [];
});
const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  source: "pnpm licenses list --json",
  packageCount: packages.length,
  licenseGroups: [...new Set(packages.map((item) => item.license))].sort(),
  packages,
  needsReview: unknown,
  needsReviewCount: unknown.length,
  policyReview,
  policyReviewCount: policyReview.length,
};
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
process.stdout.write(`Dependency license inventory: ${packages.length} packages across ${report.licenseGroups.length} license groups.\n`);
if (unknown.length > 0) {
  process.stdout.write(`Packages requiring manual license review: ${unknown.map((item) => `${item.name}@${item.versions.join(",")}`).join(", ")}\n`);
} else {
  process.stdout.write("No packages with missing or unrecognized license declarations were reported.\n");
}

if (policyReview.length > 0) {
  process.stdout.write(
    `Packages with license policy review flags: ${policyReview.map((item) => `${item.name}@${item.versions.join(",")}`).join(", ")}\n`,
  );
} else {
  process.stdout.write("No copyleft, attribution, or alternative-license review flags were reported.\n");
}
