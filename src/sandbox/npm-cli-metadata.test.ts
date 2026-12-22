import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  fetchNpmCliRegistryMetadata,
  MAX_NPM_CLI_METADATA_BYTES,
  validateNpmCliRegistryMetadata,
} from "./npm-cli-metadata.js";

const version = "10.8.2";
const integrity = `sha512-${createHash("sha512").update("npm cli fixture").digest("base64")}`;

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    name: "npm",
    version,
    engines: { node: "^18.17.0 || >=20.5.0" },
    dist: {
      tarball: `https://registry.npmjs.org/npm/-/npm-${version}.tgz`,
      integrity,
    },
    ...overrides,
  };
}

function response(
  body: string,
  init: ResponseInit = {},
): Response {
  const headers = new Headers({ "content-type": "application/json" });
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  return new Response(body, {
    ...init,
    status: init.status ?? 200,
    headers,
  });
}

describe("validateNpmCliRegistryMetadata", () => {
  it("accepts exact npm identity, exact tarball URL, strong SRI, and a valid Node engine", () => {
    expect(validateNpmCliRegistryMetadata(metadata(), version)).toEqual({
      name: "npm",
      version,
      nodeEngine: "^18.17.0 || >=20.5.0",
      tarballUrl: `https://registry.npmjs.org/npm/-/npm-${version}.tgz`,
      integrity,
    });
  });

  it("rejects non-exact requested versions", () => {
    expect(() => validateNpmCliRegistryMetadata(metadata(), "10.8")).toThrow("exact major.minor.patch");
    expect(() => validateNpmCliRegistryMetadata(metadata(), "latest")).toThrow("exact major.minor.patch");
  });

  it("rejects wrong package names and mismatched versions", () => {
    expect(() => validateNpmCliRegistryMetadata(metadata({ name: "other" }), version)).toThrow("exact requested");
    expect(() => validateNpmCliRegistryMetadata(metadata({ version: "10.8.3" }), version)).toThrow("exact requested");
  });

  it("rejects missing or invalid Node engine ranges", () => {
    expect(() => validateNpmCliRegistryMetadata(metadata({ engines: {} }), version)).toThrow("engine range");
    expect(() => validateNpmCliRegistryMetadata(metadata({ engines: { node: "not a range" } }), version)).toThrow("invalid Node.js");
  });

  it("rejects missing or malformed distribution metadata", () => {
    expect(() => validateNpmCliRegistryMetadata(metadata({ dist: {} }), version)).toThrow("missing bounded tarball");
    expect(() => validateNpmCliRegistryMetadata(metadata({
      dist: { tarball: "https://registry.npmjs.org/npm/-/npm-10.8.2.tgz", integrity: "sha512-invalid" },
    }), version)).toThrow("strong SRI");
  });

  it("rejects weak SHA-1-only integrity metadata", () => {
    const weak = `sha1-${createHash("sha1").update("fixture").digest("base64")}`;
    expect(() => validateNpmCliRegistryMetadata(metadata({
      dist: {
        tarball: `https://registry.npmjs.org/npm/-/npm-${version}.tgz`,
        integrity: weak,
      },
    }), version)).toThrow("strong SRI");
  });

  it("rejects external, credentialed, query-bearing, and version-mismatched tarball URLs", () => {
    for (const tarball of [
      "https://evil.example/npm.tgz",
      "https://user@registry.npmjs.org/npm/-/npm-10.8.2.tgz",
      "https://registry.npmjs.org/npm/-/npm-10.8.2.tgz?redirect=1",
      "https://registry.npmjs.org/npm/-/npm-10.8.3.tgz",
    ]) {
      expect(() => validateNpmCliRegistryMetadata(metadata({
        dist: { tarball, integrity },
      }), version)).toThrow();
    }
  });
});

describe("fetchNpmCliRegistryMetadata", () => {
  it("fetches only the exact version from the fixed registry without credentials or redirects", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      response(JSON.stringify(metadata()))
    );
    const result = await fetchNpmCliRegistryMetadata(version, { fetchImpl });

    expect(result.version).toBe(version);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`https://registry.npmjs.org/npm/${version}`);
    expect(init).toMatchObject({
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("rejects redirects and non-200 responses", async () => {
    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => response("redirect", { status: 302 })),
    })).rejects.toThrow("redirected");

    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => response("missing", { status: 404 })),
    })).rejects.toThrow("HTTP 404");
  });

  it("rejects non-JSON content types and malformed JSON", async () => {
    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => response("{}", {
        headers: { "content-type": "text/plain" },
      })),
    })).rejects.toThrow("non-JSON");

    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => response("{invalid")),
    })).rejects.toThrow("invalid UTF-8 or malformed JSON");
  });

  it("rejects declared metadata bodies larger than 1 MiB before reading", async () => {
    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => response("{}", {
        headers: { "content-length": String(MAX_NPM_CLI_METADATA_BYTES + 1) },
      })),
    })).rejects.toThrow("1 MiB response limit");
  });

  it("enforces the streaming metadata limit when Content-Length is absent", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_NPM_CLI_METADATA_BYTES));
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    });
    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
      })),
    })).rejects.toThrow("streaming response limit");
  });

  it("rejects metadata length mismatches and pre-aborted requests", async () => {
    await expect(fetchNpmCliRegistryMetadata(version, {
      fetchImpl: vi.fn(async () => response("{}", {
        headers: { "content-length": "100" },
      })),
    })).rejects.toThrow("did not match Content-Length");

    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn();
    await expect(fetchNpmCliRegistryMetadata(version, {
      signal: controller.signal,
      fetchImpl,
    })).rejects.toThrow("cancelled");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
