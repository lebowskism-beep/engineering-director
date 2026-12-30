import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createS3CompatibleObjectStorage } from "./s3-compatible-object-storage.js";

const enabled = process.env.S3MOCK_INTEGRATION === "1";

describe.skipIf(!enabled)("S3Mock workspace object-storage integration", () => {
  it("round-trips binary artifact bytes with the declared media type and artifact-only key", async () => {
    const endpoint = process.env.S3MOCK_ENDPOINT;
    if (endpoint !== "http://127.0.0.1:9090") {
      throw new Error("S3Mock integration must use the fixed loopback endpoint.");
    }
    const storage = createS3CompatibleObjectStorage({
      endpoint,
      region: "us-east-1",
      bucket: "engineering-workspaces",
      accessKeyId: "s3mock-access",
      secretAccessKey: "s3mock-secret",
    }, { allowLoopbackHttpForTests: true });

    const body = Buffer.from([0, 255, 1, 2, 128, 10, 13, 0]);
    const digest = createHash("sha256").update(body).digest("hex");
    const objectKey =
      "tenants/11000000-0000-4000-8000-000000000001/" +
      "workspaces/33000000-0000-4000-8000-000000000003/" +
      "artifacts/44000000-0000-4000-8000-000000000004/" +
      "55000000-0000-4000-8000-000000000005/v1/" + digest + ".artifact";

    await storage.putArtifact({
      objectKey,
      body,
      sha256: digest,
      contentType: "application/octet-stream",
    });
    const downloaded = await storage.getArtifact(objectKey);
    expect(downloaded?.body.equals(body)).toBe(true);
    expect(downloaded?.contentLength).toBe(body.byteLength);
    expect(downloaded?.contentType).toBe("application/octet-stream");
    expect(createHash("sha256").update(downloaded!.body).digest("hex")).toBe(digest);
  });

  it("uploads, reads back with byte integrity, reports metadata, and deletes an archive", async () => {
    const endpoint = process.env.S3MOCK_ENDPOINT;
    if (endpoint !== "http://127.0.0.1:9090") {
      throw new Error("S3Mock integration must use the fixed loopback endpoint.");
    }

    const storage = createS3CompatibleObjectStorage({
      endpoint,
      region: "us-east-1",
      bucket: "engineering-workspaces",
      accessKeyId: "s3mock-access",
      secretAccessKey: "s3mock-secret",
    }, { allowLoopbackHttpForTests: true });

    const body = Buffer.from("AutoDev S3Mock integration archive\n", "utf8");
    const digest = createHash("sha256").update(body).digest("hex");
    const objectKey =
      "tenants/11000000-0000-4000-8000-000000000001/" +
      "workspaces/33000000-0000-4000-8000-000000000003/" +
      `snapshots/${digest}.snapshot.gz`;

    await expect(storage.getArchive(objectKey)).resolves.toBeNull();
    await storage.putArchive({ objectKey, body, sha256: digest });

    await expect(storage.headArchive(objectKey)).resolves.toMatchObject({
      contentLength: body.byteLength,
    });

    const downloaded = await storage.getArchive(objectKey);
    expect(downloaded?.contentLength).toBe(body.byteLength);
    expect(downloaded?.body.equals(body)).toBe(true);
    expect(createHash("sha256").update(downloaded!.body).digest("hex")).toBe(digest);

    await storage.deleteArchive(objectKey);
    await expect(storage.getArchive(objectKey)).resolves.toBeNull();
    await expect(storage.deleteArchive(objectKey)).resolves.toBeUndefined();
  });
});
