# Local S3-Compatible Storage Integration Tests

AutoDev uses its provider-neutral workspace object-storage contract with a Neon S3-compatible endpoint in deployed environments.

The CI suite uses [Adobe S3Mock](https://github.com/adobe/S3Mock) (Apache-2.0) to exercise the real HTTP adapter without Neon credentials or external storage. CI pins the Docker image to S3Mock 5.2.3 and provisions the workspace bucket in the disposable service container.

## What the integration test verifies

- Signed path-style request construction reaches an S3-compatible HTTP endpoint.
- Archive upload and content-length metadata work.
- Downloaded bytes match the immutable SHA-256 digest.
- HEAD metadata is returned.
- Delete succeeds and missing-object reads return null.
- Repeated deletion is idempotent.

The test-only endpoint override accepts exactly `http://127.0.0.1:9090`. Normal application configuration continues to require a branch-matched HTTPS Neon storage hostname. Never enable the test override in application runtime code.

## Local execution

Run S3Mock with Docker:

```sh
docker run --rm -p 9090:9090 \
  -e COM_ADOBE_TESTING_S3MOCK_STORE_REGION=us-east-1 \
  -e COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS=engineering-workspaces \
  adobe/s3mock:5.2.3
```

After the service is healthy, run:

```sh
S3MOCK_INTEGRATION=1 \
S3MOCK_ENDPOINT=http://127.0.0.1:9090 \
pnpm exec vitest run src/storage/neon-object-storage.integration.test.ts
```

## Limitations

S3Mock implements a subset of S3. A passing local integration test is not proof of Neon provider behavior, access-key policy, object durability, or Preview bucket lifecycle. The release gate still requires a separately authorized Preview upload, byte-for-byte read-back, deletion, and restore check against the actual Neon bucket.

The test creates and deletes only its content-addressed fixture object in the disposable S3Mock container. No production or Preview storage credentials are used.
