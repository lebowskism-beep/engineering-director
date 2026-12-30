import test from "node:test";
import assert from "node:assert/strict";
import { runDiscovery } from "./capability-discovery.mjs";

const release = {
  id: 123,
  tag_name: "v1.2.3",
  name: "Release 1.2.3",
  html_url: "https://github.com/example/project/releases/tag/v1.2.3",
  published_at: "2026-12-29T12:00:00Z",
  target_commitish: "main",
  draft: false,
  prerelease: false,
  body: "New model runtime features.",
  assets: [{ name: "source.tar.gz", browser_download_url: "https://example.test/source.tar.gz", size: 1024 }],
};

test("discovery normalizes release metadata without granting admission", async () => {
  const report = await runDiscovery({
    now: () => new Date("2026-12-30T12:00:00Z"),
    sources: [{ owner: "example", repo: "project", category: "inference-runtime" }],
    fetchImpl: async (url, options) => {
      assert.match(url, /releases\?per_page=5$/);
      assert.equal(options.headers["User-Agent"], "Axiom-Capability-Discovery/1.0");
      return { ok: true, status: 200, json: async () => [release] };
    },
  });

  assert.equal(report.mode, "discovery-only");
  assert.equal(report.candidateCount, 1);
  assert.equal(report.candidates[0].candidateId, "example/project@v1.2.3");
  assert.equal(report.candidates[0].licenseStatus, "unverified");
  assert.equal(report.candidates[0].admissionStatus, "discovery-only");
  assert.equal(report.policy.executesCandidateCode, false);
  assert.equal(report.policy.downloadsReleaseAssets, false);
  assert.equal(report.policy.admitsCandidates, false);
  assert.match(report.candidates[0].artifactDigestSha256, /^[a-f0-9]{64}$/);
});

test("discovery deduplicates repeated releases and ignores drafts", async () => {
  const draft = { ...release, id: 124, tag_name: "draft", draft: true };
  const report = await runDiscovery({
    sources: [{ owner: "example", repo: "project", category: "runtime" }],
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [release, release, draft] }),
  });
  assert.equal(report.candidateCount, 1);
});

test("unavailable sources are recorded without fabricating candidates", async () => {
  const report = await runDiscovery({
    sources: [{ owner: "example", repo: "private", category: "runtime" }],
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  assert.equal(report.candidateCount, 0);
  assert.deepEqual(report.sources[0], {
    repository: "example/private",
    status: "unavailable",
    httpStatus: 404,
  });
});

test("malformed provider payload is rejected as source evidence", async () => {
  const report = await runDiscovery({
    sources: [{ owner: "example", repo: "broken", category: "runtime" }],
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ releases: [] }) }),
  });
  assert.equal(report.candidateCount, 0);
  assert.equal(report.sources[0].status, "invalid-response");
});
