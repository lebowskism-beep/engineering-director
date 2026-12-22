import { create, WriteEntry } from "tar";
import { describe, expect, it } from "vitest";
import {
  inspectNpmTarball,
  MAX_NPM_TARBALL_EXPANDED_BYTES,
} from "./npm-tarball-preflight.js";

async function makeTarball(
  items: WriteEntry[],
  preservePaths = false,
): Promise<Uint8Array> {
  const stream = create({
    gzip: true,
    ...(preservePaths ? { preservePaths: true } : {}),
  }, items);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function validEntries(): WriteEntry[] {
  return [
    new WriteEntry({ path: "package/", type: "Directory" }),
    new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
    new WriteEntry({ path: "package/index.js" }, "module.exports = 42;\n"),
  ];
}

describe("inspectNpmTarball", () => {
  it("accepts a normal npm package archive and returns bounded metadata", async () => {
    const bytes = await makeTarball(validEntries());
    const report = await inspectNpmTarball(bytes);
    expect(report).toMatchObject({
      packageName: "fixture",
      packageVersion: "1.0.0",
      compressedBytes: bytes.byteLength,
      entryCount: 3,
      fileCount: 2,
      directoryCount: 1,
      expandedFileBytes: Buffer.byteLength('{"name":"fixture","version":"1.0.0"}') + Buffer.byteLength("module.exports = 42;\n"),
      maxPathDepth: 2,
    });
    expect(report.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(report.expandedBytes).toBeGreaterThan(report.expandedFileBytes);
  });

  it("rejects empty, oversized, and non-gzip artifacts", async () => {
    await expect(inspectNpmTarball(new Uint8Array()))
      .rejects.toThrow("empty or exceeds");
    await expect(inspectNpmTarball(new Uint8Array([1, 2, 3])))
      .rejects.toThrow("not a gzip-compressed tarball");
    await expect(inspectNpmTarball(new Uint8Array(50 * 1024 * 1024 + 1)))
      .rejects.toThrow("empty or exceeds");
  });

  it("rejects corrupt gzip streams and non-tar payloads", async () => {
    const notTar = await new Response(
      new Blob(["not a tar archive"]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer();
    await expect(inspectNpmTarball(new Uint8Array(notTar)))
      .rejects.toThrow("malformed or unsupported tar archive");
    const valid = await makeTarball(validEntries());
    const corrupted = valid.slice();
    corrupted[corrupted.length - 5] ^= 0xff;
    await expect(inspectNpmTarball(corrupted)).rejects.toThrow();
  });

  it("rejects traversal, absolute, and outside-package paths", async () => {
    const traversal = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
      new WriteEntry({ path: "package/../outside.txt" }, "escape"),
    ], true);
    await expect(inspectNpmTarball(traversal)).rejects.toThrow("outside package/");

    const absolute = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
      new WriteEntry({ path: "/package/absolute.txt" }, "escape"),
    ], true);
    await expect(inspectNpmTarball(absolute)).rejects.toThrow("absolute");

    const outside = await makeTarball([
      new WriteEntry({ path: "outside/package.json" }, "{}"),
    ], true);
    await expect(inspectNpmTarball(outside)).rejects.toThrow("outside package/");
  });

  it("rejects symbolic links, hard links, and special archive entries", async () => {
    for (const type of ["SymbolicLink", "Link", "FIFO"] as const) {
      const bytes = await makeTarball([
        new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
        new WriteEntry({
          path: "package/unsafe",
          type,
          linkpath: "../../outside",
        }),
      ]);
      await expect(inspectNpmTarball(bytes)).rejects.toThrow("unsupported");
    }
  });

  it("rejects duplicate paths, case collisions, and file/parent conflicts", async () => {
    const duplicate = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
      new WriteEntry({ path: "package/index.js" }, "one"),
      new WriteEntry({ path: "package/index.js" }, "two"),
    ]);
    await expect(inspectNpmTarball(duplicate)).rejects.toThrow("duplicate or case-colliding");

    const caseCollision = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
      new WriteEntry({ path: "package/Readme.md" }, "one"),
      new WriteEntry({ path: "package/README.md" }, "two"),
    ]);
    await expect(inspectNpmTarball(caseCollision)).rejects.toThrow("duplicate or case-colliding");

    const parentConflict = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
      new WriteEntry({ path: "package/a" }, "file"),
      new WriteEntry({ path: "package/a/b.js" }, "child"),
    ]);
    await expect(inspectNpmTarball(parentConflict)).rejects.toThrow("parent directory");
  });

  it("requires package/package.json", async () => {
    const bytes = await makeTarball([
      new WriteEntry({ path: "package/index.js" }, "module.exports = true;"),
    ]);
    await expect(inspectNpmTarball(bytes)).rejects.toThrow("does not contain a valid package/package.json identity");
  });

  it("enforces caller-selected stricter entry, path, and expanded-byte limits", async () => {
    const bytes = await makeTarball(validEntries());
    await expect(inspectNpmTarball(bytes, { maxEntries: 2 }))
      .rejects.toThrow("more than 2 entries");
    await expect(inspectNpmTarball(bytes, { maxPathDepth: 1 }))
      .rejects.toThrow("traversal segment");
    await expect(inspectNpmTarball(bytes, { maxExpandedBytes: 128 }))
      .rejects.toThrow("expands beyond the 128-byte");
    await expect(inspectNpmTarball(bytes, {
      maxExpandedBytes: MAX_NPM_TARBALL_EXPANDED_BYTES + 1,
    })).rejects.toThrow("no greater than");
  });

  it("rejects malformed or incomplete package identity metadata", async () => {
    const invalidJson = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, "{"),
    ]);
    await expect(inspectNpmTarball(invalidJson))
      .rejects.toThrow("not valid JSON");

    const missingIdentity = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture"}'),
    ]);
    await expect(inspectNpmTarball(missingIdentity))
      .rejects.toThrow("invalid name or version metadata");
  });

  it("rejects excessive gzip compression ratios before tar parsing", async () => {
    const bytes = await makeTarball([
      new WriteEntry({ path: "package/package.json" }, '{"name":"fixture","version":"1.0.0"}'),
      new WriteEntry({ path: "package/repeated.txt" }, "x".repeat(100_000)),
    ]);
    await expect(inspectNpmTarball(bytes, { maxDecompressionRatio: 10 }))
      .rejects.toThrow("decompression ratio");
  });
});
