import { describe, expect, it } from "vitest";
import {
  HOLODECK_SCENE_SCHEMA_VERSION,
  HOLODECK_MAX_ENTITIES,
  HolodeckSceneDocumentSchema,
  parseHolodeckSceneDocument,
} from "./scene-document.js";

const entityId = "11111111-1111-4111-8111-111111111111";
const sceneId = "22222222-2222-4222-8222-222222222222";

function validEntity() {
  return {
    id: entityId,
    name: "Ground",
    parentId: null,
    transform: {
      positionMeters: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [10, 1, 10],
    },
    visual: {
      geometry: { kind: "plane", sizeMeters: [100, 100] },
      material: {
        baseColor: [0.3, 0.35, 0.28, 1],
        metallic: 0,
        roughness: 0.9,
        emissive: [0, 0, 0],
      },
      visible: true,
    },
    physics: {
      bodyType: "static",
      massKg: null,
      collider: { kind: "box", sizeMeters: [100, 1, 100] },
      friction: 0.8,
      restitution: 0,
    },
    tags: ["terrain", "benchmark"],
  };
}

function validScene() {
  return {
    schemaVersion: HOLODECK_SCENE_SCHEMA_VERSION,
    sceneId,
    revision: 1,
    name: "Benchmark scene",
    units: "SI",
    coordinateSystem: {
      handedness: "right",
      upAxis: "Y",
      forwardAxis: "-Z",
      origin: [0, 0, 0],
      gravityMetersPerSecondSquared: [0, -9.80665, 0],
    },
    entities: [validEntity()],
    metadata: {
      createdAt: "2026-12-30T12:00:00.000Z",
      updatedAt: "2026-12-30T12:00:00.000Z",
      sourceBriefSha256: null,
    },
  };
}

describe("Holodeck scene document", () => {
  it("parses a bounded SI scene with stable entity identity", () => {
    const parsed = parseHolodeckSceneDocument(validScene());
    expect(parsed.sceneId).toBe(sceneId);
    expect(parsed.entities[0]?.id).toBe(entityId);
    expect(parsed.coordinateSystem.gravityMetersPerSecondSquared[1]).toBe(-9.80665);
  });

  it("rejects duplicate entity IDs", () => {
    const scene = validScene();
    scene.entities = [validEntity(), validEntity()];
    expect(HolodeckSceneDocumentSchema.safeParse(scene).success).toBe(false);
  });

  it("rejects missing parent references and self-parenting", () => {
    const base = validEntity();
    const missingParent = {
      ...validScene(),
      entities: [{ ...base, parentId: "33333333-3333-4333-8333-333333333333" }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(missingParent).success).toBe(false);

    const selfParent = { ...validScene(), entities: [{ ...base, parentId: entityId }] };
    expect(HolodeckSceneDocumentSchema.safeParse(selfParent).success).toBe(false);
  });

  it("rejects cyclic parent hierarchies", () => {
    const base = validEntity();
    const childId = "33333333-3333-4333-8333-333333333333";
    const root = { ...base, parentId: childId };
    const child = { ...base, id: childId, name: "Child", parentId: entityId };
    const scene = { ...validScene(), entities: [root, child] };
    expect(HolodeckSceneDocumentSchema.safeParse(scene).success).toBe(false);
  });

  it("requires convex-hull colliders to reference an asset in the same scene", () => {
    const base = validEntity();
    const scene = {
      ...validScene(),
      entities: [{
        ...base,
        physics: {
          ...base.physics,
          collider: { kind: "convex-hull", assetSha256: "a".repeat(64) },
        },
      }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(scene).success).toBe(false);
  });

  it("rejects non-normalized rotations and non-positive scales", () => {
    const base = validEntity();
    const badRotation = {
      ...validScene(),
      entities: [{ ...base, transform: { ...base.transform, rotation: [0, 0, 0, 2] } }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(badRotation).success).toBe(false);

    const badScale = {
      ...validScene(),
      entities: [{ ...base, transform: { ...base.transform, scale: [1, 0, 1] } }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(badScale).success).toBe(false);
  });

  it("requires explicit mass for dynamic bodies and forbids it for static bodies", () => {
    const base = validEntity();
    const dynamicWithoutMass = {
      ...validScene(),
      entities: [{ ...base, physics: { ...base.physics, bodyType: "dynamic" as const } }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(dynamicWithoutMass).success).toBe(false);

    const staticWithMass = {
      ...validScene(),
      entities: [{ ...base, physics: { ...base.physics, massKg: 5 } }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(staticWithMass).success).toBe(false);
  });

  it("rejects arbitrary fields such as scripts and commands", () => {
    const base = validEntity();
    const withScript = {
      ...validScene(),
      entities: [{ ...base, script: "fetch('https://example.test')" }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(withScript).success).toBe(false);
  });

  it("rejects unsupported scene versions instead of silently coercing them", () => {
    const scene = { ...validScene(), schemaVersion: 999 };
    expect(HolodeckSceneDocumentSchema.safeParse(scene).success).toBe(false);
  });

  it("rejects invalid PBR ranges and oversized entity collections", () => {
    const base = validEntity();
    const invalidMaterial = {
      ...validScene(),
      entities: [{
        ...base,
        visual: { ...base.visual, material: { ...base.visual.material, roughness: 3 } },
      }],
    };
    expect(HolodeckSceneDocumentSchema.safeParse(invalidMaterial).success).toBe(false);

    const tooMany = {
      ...validScene(),
      entities: Array.from({ length: HOLODECK_MAX_ENTITIES + 1 }, (_, index) => ({
        ...base,
        id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
      })),
    };
    expect(HolodeckSceneDocumentSchema.safeParse(tooMany).success).toBe(false);
  });
});
