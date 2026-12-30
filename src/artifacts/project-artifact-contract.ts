import { z } from "zod";

export const MAX_PROJECT_ARTIFACT_BYTES = 25_000_000;
export const PROJECT_ARTIFACT_BUCKET = "engineering-workspaces";

const UUID = z.string().uuid();
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const SOURCE_REVISION = z.string().regex(/^[0-9a-f]{40}$/);
const SAFE_FILENAME = z.string().min(1).max(180).refine((value) =>
  value === value.trim() &&
  value !== "." &&
  value !== ".." &&
  !/[\\/\u0000-\u001f\u007f]/.test(value),
  "Filename must be a safe basename without path separators or control characters.",
);
const ARTIFACT_NAME = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/);
const MEDIA_TYPE = z.string().min(3).max(127).regex(
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/,
);

export type ArtifactValidationStatus = "passed" | "failed" | "skipped" | "unverified";

export const ArtifactValidationEvidenceSchema = z.object({
  checkId: z.string().min(1).max(100).regex(/^[a-z0-9][a-z0-9._-]*$/),
  name: z.string().min(1).max(200),
  status: z.enum(["passed", "failed", "skipped", "unverified"]),
  command: z.string().max(1_000).nullable(),
  exitCode: z.number().int().min(-1).max(255).nullable(),
  verifier: z.enum(["apprentice", "independent", "user", "ci"]),
  observedAt: z.string().datetime({ offset: true }),
  logSha256: SHA256.nullable(),
}).strict().superRefine((evidence, context) => {
  if (evidence.status === "passed" && evidence.exitCode !== null && evidence.exitCode !== 0) {
    context.addIssue({ code: "custom", path: ["exitCode"], message: "A passed command must have exit code zero." });
  }
  if (evidence.status === "failed" && evidence.exitCode === 0) {
    context.addIssue({ code: "custom", path: ["exitCode"], message: "A failed command cannot have exit code zero." });
  }
});

export const ProjectArtifactManifestSchema = z.object({
  schemaVersion: z.literal(1),
  artifactId: UUID,
  tenantId: UUID,
  workspaceId: UUID,
  orchestrationId: UUID,
  taskId: UUID.nullable(),
  artifactName: ARTIFACT_NAME,
  version: z.number().int().min(1).max(2_147_483_647),
  filename: SAFE_FILENAME,
  mediaType: MEDIA_TYPE,
  byteSize: z.number().int().min(1).max(MAX_PROJECT_ARTIFACT_BYTES),
  sha256: SHA256,
  storage: z.object({
    provider: z.literal("neon_object_storage"),
    bucket: z.literal(PROJECT_ARTIFACT_BUCKET),
    objectKey: z.string().min(1).max(1_024),
  }).strict(),
  sourceCommit: SOURCE_REVISION.nullable(),
  sourceSnapshotSha256: SHA256.nullable(),
  producingLane: z.enum(["apprentice", "nova-chat", "nova-coding", "specialist", "local-worker", "user-upload"]),
  validation: z.array(ArtifactValidationEvidenceSchema).max(100),
  acceptanceStatus: z.enum(["pending", "passed", "failed", "accepted_with_exception"]),
  acceptanceNote: z.string().min(1).max(2_000).nullable(),
  acceptedBySubject: z.string().min(1).max(255).nullable(),
  acceptedAt: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true }),
}).strict().superRefine((manifest, context) => {
  const expectedKey = createProjectArtifactObjectKey({
    tenantId: manifest.tenantId,
    workspaceId: manifest.workspaceId,
    orchestrationId: manifest.orchestrationId,
    artifactId: manifest.artifactId,
    version: manifest.version,
    sha256: manifest.sha256,
  });
  if (manifest.storage.objectKey !== expectedKey) {
    context.addIssue({ code: "custom", path: ["storage", "objectKey"], message: "Artifact object key must be derived from the manifest scope, version, and digest." });
  }
  const checkIds = manifest.validation.map((item) => item.checkId);
  if (new Set(checkIds).size !== checkIds.length) {
    context.addIssue({ code: "custom", path: ["validation"], message: "Validation check identifiers must be unique." });
  }
  if (manifest.acceptanceStatus === "passed" &&
      (manifest.validation.length === 0 || manifest.validation.some((item) => item.status !== "passed"))) {
    context.addIssue({ code: "custom", path: ["acceptanceStatus"], message: "Passed acceptance requires non-empty evidence with every required check passed." });
  }
  if (manifest.acceptanceStatus === "failed" &&
      !manifest.validation.some((item) => item.status === "failed")) {
    context.addIssue({ code: "custom", path: ["acceptanceStatus"], message: "Failed acceptance requires at least one failed check." });
  }
  if (manifest.acceptanceStatus === "accepted_with_exception" &&
      (!manifest.acceptanceNote || !manifest.acceptedBySubject || !manifest.acceptedAt)) {
    context.addIssue({ code: "custom", path: ["acceptanceStatus"], message: "An exception requires a recorded note and explicit user acceptance identity and time." });
  }
  if (manifest.acceptanceStatus !== "accepted_with_exception" &&
      (manifest.acceptanceNote !== null || manifest.acceptedBySubject !== null || manifest.acceptedAt !== null)) {
    context.addIssue({ code: "custom", path: ["acceptanceStatus"], message: "Exception acceptance fields are only valid for accepted_with_exception." });
  }
});

export type ProjectArtifactManifest = z.infer<typeof ProjectArtifactManifestSchema>;

export function createProjectArtifactObjectKey(input: {
  tenantId: string;
  workspaceId: string;
  orchestrationId: string;
  artifactId: string;
  version: number;
  sha256: string;
}): string {
  const tenantId = UUID.parse(input.tenantId);
  const workspaceId = UUID.parse(input.workspaceId);
  const orchestrationId = UUID.parse(input.orchestrationId);
  const artifactId = UUID.parse(input.artifactId);
  const version = z.number().int().min(1).max(2_147_483_647).parse(input.version);
  const sha256 = SHA256.parse(input.sha256);
  return `tenants/${tenantId}/workspaces/${workspaceId}/artifacts/${orchestrationId}/${artifactId}/v${version}/${sha256}.artifact`;
}

/** Validates metadata only. The caller must independently verify stored bytes,
 * authorization, object existence, and the SHA-256 digest before delivery.
 */
export function validateProjectArtifactManifest(candidate: unknown): ProjectArtifactManifest {
  return ProjectArtifactManifestSchema.parse(candidate);
}
