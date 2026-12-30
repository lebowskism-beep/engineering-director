import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MAX_NPM_ARTIFACT_BYTES } from "./npm-integrity.js";
import {
  fetchVerifiedNpmArtifact,
  validateNpmTarballUrl,
} from "./npm-acquisition.js";

const artifact = Buffer.from("known npm package bytes");
const integrity = "sha512-" + createHash("sha512").update(artifact).digest("base64");
const tarballUrl = "https://registry.npmjs.org/example/-/example-1.0.0.tgz";

function response(
  body: BodyInit | null = artifact,
  status = 200,
  headers: HeadersInit = { "content-length": String(artifact.byteLength) },
): Response {
  return new Response(body, { status, headers });
}

function fetchStub(result: Response): typeof fetch {
  return vi.fn(async () => result) as unknown as typeof fetch;
}

describe("validateNpmTarballUrl", () => {
  it("accepts only the fixed HTTPS npm registry origin", () => {
    expect(validateNpmTarballUrl(tarballUrl).origin).toBe("https://registry.npmjs.org");
    expect(() => validateNpmTarballUrl("http://registry.npmjs.org/example.tgz")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org:444/example.tgz")).toThrow();
    expect(() => validateNpmTarballUrl("https://packages.example.test/example.tgz")).toThrow();
    expect(() => validateNpmTarballUrl("https://user:pass@registry.npmjs.org/example.tgz")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org/example.tgz?redirect=1")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org/example.tgz#fragment")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org/example.tgz?")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org/example.tgz#")).toThrow();
    expect(() => validateNpmTarballUrl("https://@registry.npmjs.org/example.tgz")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org\\example.tgz")).toThrow();
    expect(() => validateNpmTarballUrl("https://registry.npmjs.org/example.zip")).toThrow();
  });
});

describe("fetchVerifiedNpmArtifact", () => {
  it("downloads and verifies a single artifact without forwarding credentials or redirects", async () => {
    const fetchImpl = fetchStub(response());
    const result = await fetchVerifiedNpmArtifact(tarballUrl, integrity, { fetchImpl });

    expect(result.bytes).toEqual(artifact);
    expect(result.byteLength).toBe(artifact.byteLength);
    expect(result.integrityAlgorithm).toBe("sha512");
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0];
    expect(String(url)).toBe(tarballUrl);
    expect(init).toMatchObject({
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
  });

  it("rejects redirects instead of following them", async () => {
    const fetchImpl = fetchStub(response(null, 302, { location: "https://attacker.example/payload.tgz" }));
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, { fetchImpl }))
      .rejects.toThrow("redirected");
  });

  it("cancels rejected response bodies", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const redirect = new Response(body, { status: 302 });
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl: fetchStub(redirect),
    })).rejects.toThrow("redirected");
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects non-200 responses including partial content", async () => {
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl: fetchStub(response(artifact, 206)),
    })).rejects.toThrow("HTTP 206");
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl: fetchStub(response(artifact, 404)),
    })).rejects.toThrow("HTTP 404");
  });

  it("rejects oversized declared content before reading the body", async () => {
    const fetchImpl = fetchStub(response(null, 200, {
      "content-length": String(MAX_NPM_ARTIFACT_BYTES + 1),
    }));
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, { fetchImpl }))
      .rejects.toThrow("50 MiB");
  });

  it("enforces the streaming limit when Content-Length is absent", async () => {
    const oversizedChunk = new Uint8Array(MAX_NPM_ARTIFACT_BYTES + 1);
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversizedChunk);
      },
      cancel,
    });
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl: fetchStub(new Response(body, { status: 200 })),
    })).rejects.toThrow("streaming download limit");
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects incorrect declared lengths and empty bodies", async () => {
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl: fetchStub(response(artifact, 200, { "content-length": "1" })),
    })).rejects.toThrow("did not match Content-Length");
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl: fetchStub(response(new Uint8Array(0), 200, { "content-length": "0" })),
    })).rejects.toThrow("empty artifact");
  });

  it("rejects an artifact whose bytes do not match valid lockfile integrity", async () => {
    const differentBytes = Buffer.from("different package bytes");
    const differentIntegrity = "sha512-" + createHash("sha512").update(differentBytes).digest("base64");
    await expect(fetchVerifiedNpmArtifact(tarballUrl, differentIntegrity, {
      fetchImpl: fetchStub(response()),
    })).rejects.toThrow("integrity verification failed");
  });

  it("rejects missing, malformed, and SHA-1-only metadata before network access", async () => {
    const fetchImpl = vi.fn(async () => response()) as unknown as typeof fetch;
    await expect(fetchVerifiedNpmArtifact(tarballUrl, "sha512-YWJj", { fetchImpl }))
      .rejects.toThrow("integrity metadata is malformed");
    await expect(fetchVerifiedNpmArtifact(tarballUrl, null, { fetchImpl }))
      .rejects.toThrow("integrity metadata is missing");
    const sha1 = "sha1-" + createHash("sha1").update(artifact).digest("base64");
    await expect(fetchVerifiedNpmArtifact(tarballUrl, sha1, { fetchImpl }))
      .rejects.toThrow("SHA-1-only");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects an already-aborted caller signal before making a request", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => response()) as unknown as typeof fetch;
    await expect(fetchVerifiedNpmArtifact(tarballUrl, integrity, {
      fetchImpl,
      signal: controller.signal,
    })).rejects.toBeDefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
