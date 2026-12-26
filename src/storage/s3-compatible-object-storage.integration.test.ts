import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createS3CompatibleObjectStorage } from "./s3-compatible-object-storage.js";

const enabled = process.env.S3MOCK_INTEGRATION === "1";

describe.skipIf(!enabled)("S3Mock workspace object-storage integration", () => {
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
