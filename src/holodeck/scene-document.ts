import { z } from "zod";

const uuid = z.string().uuid();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const finite = z.number().finite();
const positive = finite.positive();

export const HOLODECK_SCENE_SCHEMA_VERSION = 1 as const;
export const HOLODECK_MAX_ENTITIES = 10_000;
export const HOLODECK_MAX_ASSET_BYTES = 2_000_000_000;

const vector3 = z.tuple([finite, finite, finite]);
const positiveScale = z.tuple([positive, positive, positive]);
const quaternion = z.tuple([finite, finite, finite, finite]).superRefine((value, context) => {
  const length = Math.hypot(...value);
  if (Math.abs(length - 1) > 1e-4) {
    context.addIssue({
      code: "custom",
      message: "Rotation quaternion must be normalized.",
    });
  }
});

const transformSchema = z.object({
  positionMeters: vector3,
  rotation: quaternion,
  scale: positiveScale,
}).strict();

const pbrMaterialSchema = z.object({
  baseColor: z.tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
  ]),
  metallic: z.number().min(0).max(1),
  roughness: z.number().min(0).max(1),
  emissive: z.tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
  ]),
}).strict();

const primitiveGeometrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("box"), sizeMeters: positiveScale }).strict(),
  z.object({ kind: z.literal("sphere"), radiusMeters: positive }).strict(),
  z.object({
    kind: z.literal("cylinder"),
    radiusMeters: positive,
    heightMeters: positive,
    radialSegments: z.number().int().min(8).max(256),
  }).strict(),
  z.object({
    kind: z.literal("plane"),
    sizeMeters: z.tuple([positive, positive]),
  }).strict(),
]);

const assetReferenceSchema = z.object({
  uri: z.string().min(1).max(2048),
  mediaType: z.enum([
    "model/gltf+json",
    "model/gltf-binary",
    "application/vnd.usdz+zip",
    "model/obj",
  ]),
  sha256,
  bytes: z.number().int().positive().max(HOLODECK_MAX_ASSET_BYTES),
  sourceKind: z.enum(["generated", "user-import", "licensed-library", "photogrammetry", "lidar", "cad-bim"]),
  attribution: z.string().max(2000).nullable(),
  license: z.string().max(500).nullable(),
  capturedAt: z.string().datetime().nullable(),
  coordinateReference: z.string().max(200).nullable(),
  geometricAccuracyMeters: z.number().nonnegative().nullable(),
}).strict();

const colliderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("box"), sizeMeters: positiveScale }).strict(),
  z.object({ kind: z.literal("sphere"), radiusMeters: positive }).strict(),
  z.object({
    kind: z.literal("capsule"),
    radiusMeters: positive,
    halfHeightMeters: positive,
  }).strict(),
  z.object({
    kind: z.literal("convex-hull"),
    assetSha256: sha256,
  }).strict(),
]);

const physicalSchema = z.object({
  bodyType: z.enum(["static", "dynamic", "kinematic"]),
  massKg: positive.nullable(),
  collider: colliderSchema,
  friction: z.number().min(0).max(2),
  restitution: z.number().min(0).max(1),
}).strict().superRefine((value, context) => {
  if (value.bodyType === "dynamic" && value.massKg === null) {
    context.addIssue({
      code: "custom",
      path: ["massKg"],
      message: "Dynamic bodies require an explicit positive mass in kilograms.",
    });
  }
  if (value.bodyType !== "dynamic" && value.massKg !== null) {
    context.addIssue({
      code: "custom",
      path: ["massKg"],
      message: "Static and kinematic bodies must not declare dynamic mass.",
    });
  }
});

export const HolodeckEntitySchema = z.object({
  id: uuid,
  name: z.string().min(1).max(160),
  parentId: uuid.nullable(),
  transform: transformSchema,
  visual: z.object({
    geometry: z.union([primitiveGeometrySchema, assetReferenceSchema]),
    material: pbrMaterialSchema,
    visible: z.boolean(),
  }).strict(),
  physics: physicalSchema.nullable(),
  tags: z.array(z.string().min(1).max(64)).max(32),
}).strict();

export const HolodeckSceneDocumentSchema = z.object({
  schemaVersion: z.literal(HOLODECK_SCENE_SCHEMA_VERSION),
  sceneId: uuid,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  name: z.string().min(1).max(160),
  units: z.literal("SI"),
  coordinateSystem: z.object({
    handedness: z.literal("right"),
    upAxis: z.literal("Y"),
    forwardAxis: z.literal("-Z"),
    origin: z.tuple([finite, finite, finite]),
    gravityMetersPerSecondSquared: z.tuple([finite, finite, finite]),
  }).strict(),
  entities: z.array(HolodeckEntitySchema).max(HOLODECK_MAX_ENTITIES),
  metadata: z.object({
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    sourceBriefSha256: sha256.nullable(),
  }).strict(),
}).strict().superRefine((scene, context) => {
  const ids = new Set<string>();
  const parentById = new Map<string, string | null>();
  const assetHashes = new Set<string>();
  for (const [index, entity] of scene.entities.entries()) {
    if (ids.has(entity.id)) {
      context.addIssue({
        code: "custom",
        path: ["entities", index, "id"],
        message: "Scene entity IDs must be unique.",
      });
    }
    ids.add(entity.id);
    parentById.set(entity.id, entity.parentId);
    if ("sha256" in entity.visual.geometry) {
      assetHashes.add(entity.visual.geometry.sha256);
    }
  }

  for (const [index, entity] of scene.entities.entries()) {
    if (entity.parentId === entity.id) {
      context.addIssue({
        code: "custom",
        path: ["entities", index, "parentId"],
        message: "An entity cannot parent itself.",
      });
    } else if (entity.parentId !== null && !ids.has(entity.parentId)) {
      context.addIssue({
        code: "custom",
        path: ["entities", index, "parentId"],
        message: "Parent entity must exist in the same scene document.",
      });
    }
    if (entity.physics?.collider.kind === "convex-hull" &&
        !assetHashes.has(entity.physics.collider.assetSha256)) {
      context.addIssue({
        code: "custom",
        path: ["entities", index, "physics", "collider", "assetSha256"],
        message: "Convex-hull collider must reference an asset in this scene document.",
      });
    }
  }

  // Parent relationships form a forest. Reject cycles before any renderer or
  // physics adapter consumes the document.
  for (const [index, entity] of scene.entities.entries()) {
    const visited = new Set<string>([entity.id]);
    let parentId = entity.parentId;
    while (parentId !== null && parentById.has(parentId)) {
      if (visited.has(parentId)) {
        context.addIssue({
          code: "custom",
          path: ["entities", index, "parentId"],
          message: "Scene hierarchy must not contain parent cycles.",
        });
        break;
      }
      visited.add(parentId);
      parentId = parentById.get(parentId) ?? null;
    }
  }
});

export type HolodeckEntity = z.infer<typeof HolodeckEntitySchema>;
export type HolodeckSceneDocument = z.infer<typeof HolodeckSceneDocumentSchema>;

/** Parse untrusted scene input without executing scripts or loading referenced assets. */
export function parseHolodeckSceneDocument(input: unknown): HolodeckSceneDocument {
  return HolodeckSceneDocumentSchema.parse(input);
}
