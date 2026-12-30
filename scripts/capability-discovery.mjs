import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DISCOVERY_SOURCES = [
  { owner: "ollama", repo: "ollama", category: "inference-runtime" },
  { owner: "vllm-project", repo: "vllm", category: "inference-runtime" },
  { owner: "huggingface", repo: "transformers", category: "model-runtime" },
  { owner: "modelcontextprotocol", repo: "typescript-sdk", category: "tool-protocol" },
  { owner: "vercel", repo: "ai", category: "agent-framework" },
  { owner: "langchain-ai", repo: "langgraph", category: "agent-orchestration" },
  { owner: "ggml-org", repo: "llama.cpp", category: "inference-runtime" },
  { owner: "BerriAI", repo: "litellm", category: "provider-routing" },
];

const USER_AGENT = "Axiom-Capability-Discovery/1.0";
const ACCEPT = "application/vnd.github+json";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeRelease(source, release) {
  const sourceUrl = `https://github.com/${source.owner}/${source.repo}/releases`;
  const releaseUrl = typeof release.html_url === "string" ? release.html_url : sourceUrl;
  const version = typeof release.tag_name === "string" ? release.tag_name : "";
  const publishedAt = typeof release.published_at === "string" ? release.published_at : null;
  const body = typeof release.body === "string" ? release.body.slice(0, 12000) : "";
  const immutableEvidence = JSON.stringify({
    repository: `${source.owner}/${source.repo}`,
    id: release.id ?? null,
    tag: version,
    target: release.target_commitish ?? null,
    publishedAt,
    releaseUrl,
    body,
  });
  return {
    candidateId: `${source.owner}/${source.repo}@${version || String(release.id ?? "unknown")}`,
    candidateType: source.category,
    repository: `${source.owner}/${source.repo}`,
    version,
    title: typeof release.name === "string" && release.name ? release.name : version,
    sourceUrl,
    releaseUrl,
    publishedAt,
    prerelease: release.prerelease === true,
    draft: release.draft === true,
    evidenceDigestSha256: digest(immutableEvidence),
    licenseStatus: "unverified",
    costStatus: "not-applicable-to-source-discovery",
    admissionStatus: "discovery-only",
    claims: body,
    assets: Array.isArray(release.assets)
      ? release.assets.slice(0, 20).map((asset) => ({
          name: typeof asset.name === "string" ? asset.name : "unknown",
          url: typeof asset.browser_download_url === "string" ? asset.browser_download_url : null,
          sizeBytes: Number.isSafeInteger(asset.size) ? asset.size : null,
        }))
      : [],
  };
}

export async function runDiscovery({
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  sources = DISCOVERY_SOURCES,
} = {}) {
  const checkedAt = now().toISOString();
  const candidates = [];
  const sourceResults = [];

  for (const source of sources) {
    const repository = `${source.owner}/${source.repo}`;
    const url = `https://api.github.com/repos/${repository}/releases?per_page=5`;
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: ACCEPT, "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        sourceResults.push({ repository, status: "unavailable", httpStatus: response.status });
        continue;
      }
      const releases = await response.json();
      if (!Array.isArray(releases)) {
        sourceResults.push({ repository, status: "invalid-response" });
        continue;
      }
      const normalized = releases
        .filter((release) => release && release.draft !== true)
        .map((release) => normalizeRelease(source, release));
      candidates.push(...normalized);
      sourceResults.push({ repository, status: "checked", releasesFound: normalized.length });
    } catch (error) {
      sourceResults.push({
        repository,
        status: "error",
        error: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  const unique = new Map();
  for (const candidate of candidates) {
    if (!unique.has(candidate.candidateId)) unique.set(candidate.candidateId, candidate);
  }
  const ordered = [...unique.values()].sort((a, b) =>
    (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") ||
    a.candidateId.localeCompare(b.candidateId));

  return {
    schemaVersion: 1,
    generatedAt: checkedAt,
    mode: "discovery-only",
    policy: {
      executesCandidateCode: false,
      downloadsReleaseAssets: false,
      grantsRuntimeAuthority: false,
      admitsCandidates: false,
      paidInferenceUsed: false,
    },
    sources: sourceResults,
    candidateCount: ordered.length,
    candidates: ordered,
  };
}

async function main() {
  const outputPath = resolve(process.argv[2] ?? "artifacts/capability-discovery.json");
  const report = await runDiscovery();
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  const checked = report.sources.filter((source) => source.status === "checked").length;
  console.log(`Capability discovery: ${checked}/${report.sources.length} sources checked; ${report.candidateCount} release candidates recorded.`);
  if (checked === 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
