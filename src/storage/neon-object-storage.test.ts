import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createNeonObjectStorage, type NeonObjectStorageConfig } from "./neon-object-storage.js";

const config: NeonObjectStorageConfig = {
  endpoint: "https://br-morning-bar-bm4iwmge.storage.c-18.us-east-1.aws.neon.tech",
  region: "us-east-1",
  branchId: "br-morning-bar-bm4iwmge",
  accessKeyId: "nak_test_access",
  secretAccessKey: "nsk_test_secret",
};
function objectKeyFor(body: Buffer): string {
  const digest = createHash("sha256").update(body).digest("hex");
  return (
    "tenants/11000000-0000-4000-8000-000000000001/workspaces/33000000-0000-4000-8000-000000000003/snapshots/" +
    digest +
    ".snapshot.gz"
  );
}
const objectKey = objectKeyFor(Buffer.from("placeholder"));
const now = () => new Date("2026-12-22T21:00:00.000Z");

describe("Neon workspace object storage", () => {
  it("uploads only integrity-checked archives using signed path-style requests", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });
    const body = Buffer.from("archive bytes");
    const digest = createHash("sha256").update(body).digest("hex");
    const targetKey = objectKeyFor(body);
    const controller = new AbortController();

    await storage.putArchive({ objectKey: targetKey, body, sha256: digest, signal: controller.signal });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [input, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(input.toString()).toBe(`https://br-morning-bar-bm4iwmge.storage.c-18.us-east-1.aws.neon.tech/engineering-workspaces/${targetKey}`);
    expect(init.method).toBe("PUT");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("x-amz-content-sha256")).toBe(digest);
    expect(new Headers(init.headers).get("x-amz-date")).toBe("20261222T210000Z");
    expect(new Headers(init.headers).get("content-type")).toBe("application/gzip");
    expect(new Headers(init.headers).get("authorization")).toContain(
      "SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date",
    );
    expect(new Headers(init.headers).get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=nak_test_access\/20261222\/us-east-1\/s3\/aws4_request,/,
    );
    expect(new Headers(init.headers).get("authorization")).toContain(
      "Signature=26b3b1ca61db984066548d1dfb6e42a87d70dfe8206729f3b3cec533f8a1fb76",
    );
    expect(Buffer.from(init.body as Uint8Array).equals(body)).toBe(true);
    expect(init.signal).toBe(controller.signal);
  });

  it("extracts a safe S3 error code without exposing the provider response body", async () => {
    const body = Buffer.from("temporary archive bytes");
    const digest = createHash("sha256").update(body).digest("hex");
    const targetKey = objectKeyFor(body);
    const fetchMock = vi.fn(async () => new Response(
      "<Error><Code>SignatureDoesNotMatch</Code><Message>secret provider detail</Message></Error>",
      { status: 403, headers: { "content-type": "application/xml" } },
    ));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });

    const result = await storage.putArchive({
      objectKey: targetKey,
      body,
      sha256: digest,
    }).catch((error: unknown) => error);

    expect(result).toBeInstanceOf(Error);
    const storageError = result as Error & { status?: number; s3Code?: string | null };
    expect(storageError).toMatchObject({
      status: 403,
      s3Code: "SignatureDoesNotMatch",
    });
    expect(storageError.message).toBe("Workspace archive upload failed (HTTP 403).");
    expect(storageError.message).not.toContain("secret provider detail");
  });

  it("cancels provider error responses after the diagnostic byte limit", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<Error><Code>SlowDown</Code></Error>" + "x".repeat(16_384)));
      },
      cancel() { cancelled = true; },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 503 }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });
    const body = Buffer.from("bounded error test");
    const digest = createHash("sha256").update(body).digest("hex");
    const error = await storage.putArchive({ objectKey: objectKeyFor(body), body, sha256: digest }).catch((value: unknown) => value);
    expect(error).toMatchObject({ status: 503, s3Code: "SlowDown" });
    expect(cancelled).toBe(true);
  });

  it("rejects invalid endpoints, cross-region endpoints, and unsafe object keys", async () => {
    expect(() => createNeonObjectStorage({
      ...config,
      endpoint: "https://example.com",
    })).toThrow("not configured correctly");
    expect(() => createNeonObjectStorage({
      ...config,
      region: "us-east-2",
    })).toThrow("not configured correctly");
    expect(() => createNeonObjectStorage({
      ...config,
      branchId: "br-production",
    })).toThrow("not configured correctly");
    expect(() => createNeonObjectStorage({
      ...config,
      endpoint: "http://example.com:9090",
    }, { allowLoopbackHttpForTests: true })).toThrow("not configured correctly");
    expect(() => createNeonObjectStorage({
      ...config,
      endpoint: "http://127.0.0.1:9091",
    }, { allowLoopbackHttpForTests: true })).toThrow("not configured correctly");

    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });
    await expect(storage.deleteArchive("../outside")).rejects.toThrow("object key is invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects oversized and mismatched archive bytes before upload", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });
    const body = Buffer.from("not the declared digest");

    await expect(storage.putArchive({
      objectKey,
      body,
      sha256: "0".repeat(64),
    })).rejects.toThrow("integrity checks");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads bounded objects and verifies the declared content length", async () => {
    const body = Buffer.from("archive bytes");
    const targetKey = objectKeyFor(body);
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(body), {
      status: 200,
      headers: { "content-length": String(body.byteLength), etag: '"archive-etag"' },
    }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });

    const result = await storage.getArchive(targetKey);

    expect(result?.body.equals(body)).toBe(true);
    expect(result?.contentLength).toBe(body.byteLength);
    expect(result?.etag).toBe('"archive-etag"');
  });


  it("rejects downloaded bytes whose digest does not match the immutable key", async () => {
    const expected = Buffer.from("expected archive");
    const targetKey = objectKeyFor(expected);
    const tampered = Buffer.from("tampered archive");
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(tampered), {
      status: 200,
      headers: { "content-length": String(tampered.byteLength) },
    }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });

    await expect(storage.getArchive(targetKey)).rejects.toThrow("does not match its immutable object key");
  });

  it("treats missing objects as absent and makes deletion idempotent", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "DELETE"
        ? new Response(null, { status: 404 })
        : new Response(null, { status: 404 }),
    );
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });

    await expect(storage.getArchive(objectKey)).resolves.toBeNull();
    await expect(storage.headArchive(objectKey)).resolves.toBeNull();
    await expect(storage.deleteArchive(objectKey)).resolves.toBeUndefined();
  });
  it("stores and retrieves binary artifacts with a separate immutable key policy", async () => {
    const body = Buffer.from([0, 255, 1, 2, 128, 10]);
    const digest = createHash("sha256").update(body).digest("hex");
    const artifactKey =
      "tenants/11000000-0000-4000-8000-000000000001/workspaces/33000000-0000-4000-8000-000000000003/artifacts/44000000-0000-4000-8000-000000000004/55000000-0000-4000-8000-000000000005/v1/" +
      digest + ".artifact";
    const responses = [
      new Response(null, { status: 200 }),
      new Response(new Uint8Array(body), {
        status: 200,
        headers: { "content-length": String(body.byteLength), "content-type": "application/vnd.android.package-archive", etag: '"artifact-etag"' },
      }),
    ];
    const fetchMock = vi.fn(async () => responses.shift()!);
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });

    await storage.putArtifact({
      objectKey: artifactKey,
      body,
      sha256: digest,
      contentType: "application/vnd.android.package-archive",
    });
    const stored = await storage.getArtifact(artifactKey);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, putInit] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new Headers(putInit.headers).get("content-type")).toBe("application/vnd.android.package-archive");
    expect(Buffer.from(putInit.body as Uint8Array).equals(body)).toBe(true);
    expect(stored?.body.equals(body)).toBe(true);
    expect(stored?.contentLength).toBe(body.byteLength);
    expect(stored?.contentType).toBe("application/vnd.android.package-archive");
    expect(stored?.etag).toBe('"artifact-etag"');
  });

  it("rejects artifact keys outside the dedicated artifact namespace", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const storage = createNeonObjectStorage(config, { fetch: fetchMock as typeof fetch, now });
    await expect(storage.putArtifact({
      objectKey,
      body: Buffer.from("not an artifact key"),
      sha256: "0".repeat(64),
      contentType: "application/octet-stream",
    })).rejects.toThrow("artifact object key is invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

});
