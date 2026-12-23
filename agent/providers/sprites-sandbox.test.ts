import { describe, expect, it, vi } from "vitest";
import type { SandboxPrepareContext, SandboxSessionContext } from "eve/sandbox/provider";
import type { WorkspaceCaller } from "../../src/auth/tenant-caller.js";
import {
  SpritesExecAdapterError,
  type SpritesExecProcess,
  type SpritesExecProcessInput,
} from "../../src/sandbox/sprites/exec-process-adapter.js";
import { ManagedSpriteGoneError, type ManagedSprite, type SecureSpriteControlPlane } from "../../src/sandbox/sprites/control-plane.js";
import {
  createSpritesSandboxImplementation,
  SPRITES_WORKSPACE_ROOT,
  type SpritesExecAdapter,
} from "./sprites-sandbox.js";

function stream(bytes = new Uint8Array()): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { if (bytes.byteLength) controller.enqueue(bytes); controller.close(); } });
}
function processResult(): SpritesExecProcess {
  return {
    stdout: stream(),
    stderr: stream(),
    wait: vi.fn(async () => ({ exitCode: 0 })),
    kill: vi.fn(async () => undefined),
  };
}
const caller: WorkspaceCaller = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  userSubject: "user-123",
  tenantRole: "owner",
  principalId: "11111111-1111-4111-8111-111111111111:user-123",
};
const sprite: ManagedSprite = {
  name: "ed-" + "a".repeat(40),
  id: "sprite-id-123",
  externalGroupId: "engineering-director:identity",
  status: "running",
};
const ctx = {
  session: { id: "eve-session-123" },
  kind: "session",
  storagePath: "/tmp/eve-session",
  resolveProjectPath: (path: string) => "/project/" + path,
} as SandboxSessionContext;
const artifact = { protocolVersion: 1 as const, templateKey: "template-key" };

function setup(overrides: {
  controlPlane?: Partial<SecureSpriteControlPlane>;
  execAdapter?: SpritesExecAdapter;
} = {}) {
  const controlPlane = {
    ensureReady: vi.fn(async () => sprite),
    resume: vi.fn(async () => sprite),
    stop: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    ...overrides.controlPlane,
  } as SecureSpriteControlPlane;
  const inputs: SpritesExecProcessInput[] = [];
  const spawn = vi.fn(async (input: SpritesExecProcessInput) => {
    inputs.push(input);
    return processResult();
  });
  const registerSession = vi.fn(async () => undefined);
  const finishSessionProcesses = vi.fn(async () => 0);
  const execAdapter = overrides.execAdapter ?? { spawn };
  const implementation = createSpritesSandboxImplementation({
    token: "test-token",
    controlPlane,
    execAdapter,
    resolveCaller: () => caller,
    registerSession,
    finishSessionProcesses,
  });
  return { implementation, controlPlane, spawn, inputs, execAdapter, registerSession, finishSessionProcesses };
}

describe("Sprites Eve session sandbox provider", () => {
  it("creates a tenant-scoped Sprite, registers the Eve session, and prepares the workspace", async () => {
    const { implementation, controlPlane, spawn, inputs, registerSession } = setup();

    const result = await implementation.start(ctx, undefined, artifact);

    expect(registerSession).toHaveBeenCalledWith(caller, ctx.session.id);
    expect(controlPlane.ensureReady).toHaveBeenCalledWith({
      namespace: caller.tenantId,
      sessionId: ctx.session.id,
    });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(inputs[0]?.command).toBe("mkdir -p -- " + SPRITES_WORKSPACE_ROOT);
    expect(inputs[0]?.workingDirectory).toBe("/home/sprite");
    expect(inputs[0]?.identity.tenantId).toBe(caller.tenantId);
    expect(inputs[0]?.identity.eveSessionId).toBe(ctx.session.id);
    expect(result.connection.workspaceRoot).toBe(SPRITES_WORKSPACE_ROOT);
    expect(result.state).toMatchObject({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      eveSessionId: ctx.session.id,
      spriteName: sprite.name,
      spriteId: sprite.id,
    });
  });

  it("refuses per-command environment forwarding rather than exposing secrets", async () => {
    const { implementation } = setup();
    const result = await implementation.start(ctx, undefined, artifact);

    await expect(result.connection.spawn({
      command: "env",
      env: { API_KEY: "do-not-forward" },
      workingDirectory: SPRITES_WORKSPACE_ROOT,
    })).rejects.toThrow("environment forwarding is disabled");
  });

  it("resumes the exact stored Sprite and revalidates the tenant session", async () => {
    const { implementation, controlPlane, registerSession } = setup();
    const started = await implementation.start(ctx, undefined, artifact);

    const connection = await implementation.resume(ctx, artifact, started.state);

    expect(registerSession).toHaveBeenCalledTimes(2);
    expect(controlPlane.resume).toHaveBeenCalledWith({
      namespace: caller.tenantId,
      sessionId: ctx.session.id,
    });
    expect(connection.workspaceRoot).toBe(SPRITES_WORKSPACE_ROOT);
  });

  it("maps a missing remote Sprite to Eve's sandbox-gone recovery signal", async () => {
    const { implementation } = setup({
      controlPlane: {
        resume: vi.fn(async () => { throw new ManagedSpriteGoneError("Sprite missing"); }),
      },
    });
    const started = await implementation.start(ctx, undefined, artifact);

    await expect(implementation.resume(ctx, artifact, started.state))
      .rejects.toMatchObject({ name: "SandboxSessionGoneError" });
  });

  it("rejects stored state that belongs to another workspace before contacting the provider", async () => {
    const { implementation, controlPlane } = setup();
    const started = await implementation.start(ctx, undefined, artifact);
    const wrongState = { ...started.state, workspaceId: "33333333-3333-4333-8333-333333333333" };

    await expect(implementation.resume(ctx, artifact, wrongState))
      .rejects.toThrow("does not match the verified tenant session");
    expect(controlPlane.resume).not.toHaveBeenCalled();
  });

  it("stops compute and fences active process records on idle and session end", async () => {
    const { implementation, controlPlane, finishSessionProcesses } = setup();
    const started = await implementation.start(ctx, undefined, artifact);

    await implementation.onSessionIdle(ctx, started.state, {});
    await implementation.onSessionEnd(ctx, started.state, { reason: "completed" });

    expect(controlPlane.stop).toHaveBeenCalledWith({
      namespace: caller.tenantId,
      sessionId: ctx.session.id,
    }, undefined);
    expect(controlPlane.delete).toHaveBeenCalledWith({
      namespace: caller.tenantId,
      sessionId: ctx.session.id,
    }, undefined);
    expect(finishSessionProcesses.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(controlPlane.stop).mock.invocationCallOrder[0]!,
    );
    expect(finishSessionProcesses.mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(controlPlane.delete).mock.invocationCallOrder[0]!,
    );
    expect(finishSessionProcesses).toHaveBeenNthCalledWith(1, expect.objectContaining({
      tenantId: caller.tenantId,
      eveSessionId: ctx.session.id,
      spriteId: sprite.id,
      spriteName: sprite.name,
      externalGroupId: sprite.externalGroupId,
      outcome: "cancelled",
      errorCode: "sandbox_idle_stopped",
    }));
    expect(finishSessionProcesses).toHaveBeenNthCalledWith(2, expect.objectContaining({
      tenantId: caller.tenantId,
      eveSessionId: ctx.session.id,
      spriteId: sprite.id,
      spriteName: sprite.name,
      externalGroupId: sprite.externalGroupId,
      outcome: "cancelled",
      errorCode: "sandbox_session_ended",
    }));
  });

  it("rejects command working directories outside the configured workspace", async () => {
    const { implementation, spawn } = setup();
    const started = await implementation.start(ctx, undefined, artifact);

    await expect(started.connection.spawn({
      command: "pwd",
      env: {},
      workingDirectory: "/home/sprite/.ssh",
    })).rejects.toThrow("must stay inside the workspace");
    await expect(started.connection.spawn({
      command: "pwd",
      env: {},
      workingDirectory: "/home/sprite/workspace/../.ssh",
    })).rejects.toThrow("invalid");
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("refuses to silently ignore authored sandbox files during template preparation", async () => {
    const { implementation } = setup();
    const prepareContext = {
      isEmpty: false,
      files: { list: vi.fn(async () => ["bootstrap.sh"]) },
      templateKey: vi.fn(() => "template-key"),
    } as unknown as SandboxPrepareContext;

    await expect(implementation.prepare(prepareContext)).rejects.toThrow("empty prepared template");
  });

  it("derives stable process and payload identity from the Eve call ID", async () => {
    const { implementation, inputs } = setup();
    const started = await implementation.start(ctx, undefined, artifact);
    const runDurable = started.connection.extensions.runDurable;
    const input = {
      callId: "call_stable_123",
      command: "printf 'hello'",
      workingDirectory: SPRITES_WORKSPACE_ROOT,
    };

    await runDurable(input);
    await runDurable(input);

    const first = inputs[1]?.identity;
    const retry = inputs[2]?.identity;
    expect(first?.eveCallId).toBe("call_stable_123");
    expect(first?.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(retry?.providerProcessId).toBe(first?.providerProcessId);
    expect(retry?.id).toBe(first?.id);
    expect(retry?.payloadHash).toBe(first?.payloadHash);
  });

  it("reattaches to an existing process when the same Eve call is retried", async () => {
    const inputs: SpritesExecProcessInput[] = [];
    const spawn = vi.fn(async (input: SpritesExecProcessInput) => {
      inputs.push(input);
      if (inputs.length === 3) {
        throw new SpritesExecAdapterError("already_exists", "duplicate durable invocation");
      }
      return processResult();
    });
    const resume = vi.fn(async () => processResult());
    const { implementation } = setup({ execAdapter: { spawn, resume } });
    const started = await implementation.start(ctx, undefined, artifact);
    const runDurable = started.connection.extensions.runDurable;
    const input = {
      callId: "call_retry_attach",
      command: "node --version",
      workingDirectory: SPRITES_WORKSPACE_ROOT,
    };

    await runDurable(input);
    await runDurable(input);

    expect(inputs[1]?.identity.providerProcessId).toBe(inputs[2]?.identity.providerProcessId);
    expect(resume).toHaveBeenCalledWith({
      scope: {
        tenantId: caller.tenantId,
        eveSessionId: ctx.session.id,
        providerProcessId: inputs[1]!.identity.providerProcessId,
      },
    });
  });

  it("rejects invalid call IDs before spawning a durable command", async () => {
    const { implementation, spawn } = setup();
    const started = await implementation.start(ctx, undefined, artifact);
    await expect(started.connection.extensions.runDurable({
      callId: " ",
      command: "pwd",
      workingDirectory: SPRITES_WORKSPACE_ROOT,
    })).rejects.toThrow("Eve call ID is invalid");
    expect(spawn).toHaveBeenCalledTimes(1);
  });

});