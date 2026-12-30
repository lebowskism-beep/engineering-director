# S3-Compatible Workspace Storage

AutoDev stores workspace snapshots through a provider-neutral `WorkspaceObjectStorage` contract and a generic S3-compatible adapter. The adapter is not tied to Neon and supports providers that implement path-style S3 requests and AWS Signature Version 4, including Cloudflare R2, AWS S3, and compatible self-hosted services.

The application database and authentication configuration are separate from file storage. Neon PostgreSQL and Neon Managed Auth can remain in place while the object-storage provider changes independently.

## Configuration

Set these server-only environment variables:

- `ED_WORKSPACE_STORAGE_ENDPOINT`: HTTPS S3 API endpoint, without a bucket path.
- `ED_WORKSPACE_STORAGE_REGION`: provider signing region (for example `us-east-1` or `auto`).
- `ED_WORKSPACE_STORAGE_BUCKET`: private bucket name. Defaults to `engineering-workspaces` for backward compatibility.
- `ED_WORKSPACE_STORAGE_ACCESS_KEY_ID`: scoped S3 access key.
- `ED_WORKSPACE_STORAGE_SECRET_ACCESS_KEY`: scoped S3 secret.

Credentials must be restricted to the required private bucket and must never be exposed to browser code. The fixed loopback HTTP exception exists only in the test constructor and accepts exactly `http://127.0.0.1:9090`.

## Integrity and lifecycle

The adapter preserves content-addressed object keys, SHA-256 verification before upload and after download, bounded archive reads, HEAD metadata, idempotent deletion, and safe error reporting. Snapshot metadata remains in PostgreSQL. The application commits a snapshot reference only after reading the uploaded object back and validating its bytes and manifest.

## Local integration tests

CI uses [Adobe S3Mock](https://github.com/adobe/S3Mock) (Apache-2.0) to test the real HTTP adapter without external credentials or storage. The CI service pins S3Mock 5.2.3 and provisions a disposable private-test bucket.

Run S3Mock with Docker:

```sh
docker run --rm -p 9090:9090 \
  -e COM_ADOBE_TESTING_S3MOCK_STORE_REGION=us-east-1 \
  -e COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS=engineering-workspaces \
  adobe/s3mock:5.2.3
```

Then run:

```sh
S3MOCK_INTEGRATION=1 \
S3MOCK_ENDPOINT=http://127.0.0.1:9090 \
pnpm exec vitest run src/storage/s3-compatible-object-storage.integration.test.ts
```

A passing S3Mock test verifies protocol behavior, not a real provider account's IAM policy, durability, billing, or bucket lifecycle. Before release, the selected provider still needs an end-to-end upload, byte-for-byte read-back, delete, and application restore check against its Preview bucket.

The integration test creates and deletes only its content-addressed fixture object in the disposable S3Mock container. No Preview or Production credentials are used.
