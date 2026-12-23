import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  registerSelectedLocalUnrealProject,
  verifyRegisteredLocalUnrealProject,
  type LocalUnrealProjectRegistration,
  type LocalUnrealProjectRegistryStore,
} from "./local-project-registration.js";

const roots: string[] = [];

async function makeProject() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ed-unreal-registration-"));
  roots.push(root);
  await mkdir(path.join(root, "Source", "Game"), { recursive: true });
  const descriptorPath = path.join(root, "Game.uproject");
  await writeFile(descriptorPath, JSON.stringify({
    FileVersion: 3,
    EngineAssociation: "5.6",
    Modules: [{ Name: "Game", Type: "Runtime" }],
  }));
  await writeFile(path.join(root, "Source", "Game", "Game.cpp"), "fixture");
  return { projectRoot: root, descriptorPath };
}

function makeStore() {
  const records = new Map<string, LocalUnrealProjectRegistration>();
  const store: LocalUnrealProjectRegistryStore = {
    async insertIfAbsent(record) {
      if (records.has(record.canonicalRoot)) return false;
      records.set(record.canonicalRoot, record);
      return true;
    },
  };
  return { store, records };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("trusted local Unreal project registration", () => {
  it("registers only a project returned by the trusted local picker", async () => {
    const project = await makeProject();
    const { store, records } = makeStore();
    const result = await registerSelectedLocalUnrealProject(
      async () => project,
      store,
      new Date("2026-12-23T12:00:00.000Z"),
    );

    expect(result).toMatchObject({
      ok: true,
      registration: {
        schemaVersion: 1,
        canonicalRoot: project.projectRoot,
        descriptorRelativePath: "Game.uproject",
        registeredAt: "2026-12-23T12:00:00.000Z",
      },
    });
    expect(records.size).toBe(1);
    expect([...records.values()][0]?.projectId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("does not register when the user cancels the native picker", async () => {
    const { store, records } = makeStore();
    expect(await registerSelectedLocalUnrealProject(async () => null, store)).toMatchObject({
      ok: false,
      reason: "selection_cancelled",
    });
    expect(records.size).toBe(0);
  });

  it("rejects a descriptor outside the user-selected root", async () => {
    const project = await makeProject();
    const outside = await mkdtemp(path.join(os.tmpdir(), "ed-unreal-outside-"));
    roots.push(outside);
    const descriptorPath = path.join(outside, "Outside.uproject");
    await writeFile(descriptorPath, "{}");
    const { store, records } = makeStore();

    expect(await registerSelectedLocalUnrealProject(
      async () => ({ projectRoot: project.projectRoot, descriptorPath }),
      store,
    )).toMatchObject({ ok: false, reason: "descriptor_outside_root" });
    expect(records.size).toBe(0);
  });

  it("rejects a symlinked descriptor", async () => {
    const project = await makeProject();
    const linkedDescriptor = path.join(project.projectRoot, "Linked.uproject");
    await symlink(project.descriptorPath, linkedDescriptor);
    const { store, records } = makeStore();

    expect(await registerSelectedLocalUnrealProject(
      async () => ({ projectRoot: project.projectRoot, descriptorPath: linkedDescriptor }),
      store,
    )).toMatchObject({ ok: false, reason: "project_invalid" });
    expect(records.size).toBe(0);
  });

  it("rejects duplicate canonical roots atomically", async () => {
    const project = await makeProject();
    const { store } = makeStore();
    const select = async () => project;
    const first = await registerSelectedLocalUnrealProject(select, store);
    const second = await registerSelectedLocalUnrealProject(select, store);

    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, reason: "project_already_registered" });
  });

  it("fails closed when registry persistence is unavailable", async () => {
    const project = await makeProject();
    const failingStore: LocalUnrealProjectRegistryStore = {
      async insertIfAbsent() { throw new Error("storage unavailable"); },
    };
    expect(await registerSelectedLocalUnrealProject(async () => project, failingStore)).toMatchObject({
      ok: false,
      reason: "registry_unavailable",
    });
  });

  it("rejects non-absolute paths returned by an invalid picker adapter", async () => {
    const { store, records } = makeStore();
    expect(await registerSelectedLocalUnrealProject(
      async () => ({ projectRoot: "relative", descriptorPath: "Game.uproject" }),
      store,
    )).toMatchObject({ ok: false, reason: "invalid_selection" });
    expect(records.size).toBe(0);
  });

  it("revalidates a registered project before reuse", async () => {
    const project = await makeProject();
    const { store } = makeStore();
    const registered = await registerSelectedLocalUnrealProject(async () => project, store);
    expect(registered.ok).toBe(true);
    if (!registered.ok) throw new Error("fixture registration failed");

    const verified = await verifyRegisteredLocalUnrealProject(registered.registration);
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.project.discovery.project.name).toBe("Game");
  });

  it("rejects a registered root replaced after registration", async () => {
    const project = await makeProject();
    const { store } = makeStore();
    const registered = await registerSelectedLocalUnrealProject(async () => project, store);
    expect(registered.ok).toBe(true);
    if (!registered.ok) throw new Error("fixture registration failed");

    const movedRoot = `${project.projectRoot}-original`;
    await rename(project.projectRoot, movedRoot);
    roots.push(movedRoot);
    await mkdir(project.projectRoot, { recursive: true });
    await writeFile(path.join(project.projectRoot, "Game.uproject"), JSON.stringify({
      FileVersion: 3,
      EngineAssociation: "5.6",
      Modules: [{ Name: "Game", Type: "Runtime" }],
    }));

    expect(await verifyRegisteredLocalUnrealProject(registered.registration)).toMatchObject({
      ok: false,
      reason: "project_root_changed",
    });
  });

});
