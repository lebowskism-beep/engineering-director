import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { SessionContext } from "eve/context";
import {
  defineSandboxProvider,
  SandboxSessionGoneError,
  type SandboxPrepareContext,
  type SandboxJson,
  type SandboxSessionContext,
} from "eve/sandbox/provider";
import { requireWorkspaceCaller, type WorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { registerAgentSession } from "../../src/db/agent-sessions.js";
import { finishActiveSpritesExecsForSession } from "../../src/db/sprites-exec-registry.js";
import type { SpritesExecIdentity } from "../../src/db/sprites-exec-registry.js";
import { withDatabaseTransaction } from "../../src/db/transaction.js";
import {
  createSpritesExecProcessAdapter,
  type SpritesExecProcess,
  type SpritesExecTransactionRunner,
} from "../../src/sandbox/sprites/exec-process-adapter.js";
import {
  createSecureSpriteControlPlane,
  ManagedSpriteGoneError,
  type ManagedSprite,
  type ManagedSpriteIdentity,
  type SecureSpriteControlPlane,
} from "../../src/sandbox/sprites/control-plane.js";
import {
  createNodeSpritesWebSocketFactory,
  createSpritesWebSocketConnector,
} from "../../src/sandbox/sprites/websocket-connector.js";
import { createSpritesFilesystem } from "../../src/sandbox/sprites/filesystem.js";

export const SPRITES_WORKSPACE_ROOT = "/home/sprite/workspace";
const SPRITES_BOOTSTRAP_DIRECTORY = "/home/sprite";

interface SpritesArtifact extends Record<string, SandboxJson> {
  protocolVersion: 1;
  templateKey: string;
}

interface SpritesProviderState extends Record<string, SandboxJson> {
  protocolVersion: 1;
  tenantId: string;
  workspaceId: string;
  eveSessionId: string;
  spriteName: string;
  spriteId: string;
  externalGroupId: string;
}

export interface SpritesSandboxDependencies {
  token: string;
  fetch?: typeof globalThis.fetch;
  workerId?: string;
  withTransaction?: SpritesExecTransactionRunner;
  controlPlane?: SecureSpriteControlPlane;
  execAdapter?: Pick<ReturnType<typeof createSpritesExecProcessAdapter>, "spawn">;
  resolveCaller?: (ctx: SandboxSessionContext) => WorkspaceCaller;
  registerSession?: (caller: WorkspaceCaller, eveSessionId: string) => Promise<void>;
  finishSessionProcesses?: (input: {
    tenantId: string;
    eveSessionId: string;
    spriteId: string;
    spriteName: string;
    externalGroupId: string;
    outcome: "cancelled" | "lost";
    errorCode: string;
  }) => Promise<number>;
}

function defaultResolveCaller(ctx: SandboxSessionContext): WorkspaceCaller {
  return requireWorkspaceCaller({ session: ctx.session } as SessionContext);
}

async function drain(stream: ReadableStream<Uint8Array>, limit = 64 * 1024): Promise<void> {
  const reader = stream.getReader();
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) return;
      total += item.value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("Sprites bootstrap command produced excessive output.");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function validateWorkspaceDirectory(path: string): string {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.length > 4096 ||
    /[\u0000-\u001f\u007f]/.test(path) ||
    path.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new Error("Sprites command working directory is invalid.");
  }
  const normalized = posix.resolve(path);
  if (normalized !== SPRITES_WORKSPACE_ROOT && !normalized.startsWith(SPRITES_WORKSPACE_ROOT + "/")) {
    throw new Error("Sprites command working directory must stay inside the workspace.");
  }
  return normalized;
}

function managedIdentity(ctx: SandboxSessionContext, caller: WorkspaceCaller): ManagedSpriteIdentity {
  return { namespace: caller.tenantId, sessionId: ctx.session.id };
}

function validateState(
  state: Readonly<SpritesProviderState>,
  ctx: SandboxSessionContext,
  caller: WorkspaceCaller,
): void {
  if (
    state.protocolVersion !== 1 ||
    state.tenantId !== caller.tenantId ||
    state.workspaceId !== caller.workspaceId ||
    state.eveSessionId !== ctx.session.id ||
    !/^ed-[0-9a-f]{40}$/.test(state.spriteName) ||
    typeof state.spriteId !== "string" ||
    state.spriteId.length < 1 ||
    typeof state.externalGroupId !== "string" ||
    state.externalGroupId.length < 1
  ) {
    throw new Error("Stored Sprites provider state does not match the verified tenant session.");
  }
}

function assertManagedSprite(sprite: ManagedSprite, state: Readonly<SpritesProviderState>): void {
  if (
    sprite.name !== state.spriteName ||
    sprite.id !== state.spriteId ||
    sprite.externalGroupId !== state.externalGroupId
  ) {
    throw new Error("Resumed Sprites resource does not match the provider's durable identity.");
  }
}

export function createSpritesSandboxImplementation(dependencies: SpritesSandboxDependencies) {
  const token = dependencies.token.trim();
  if (!token || token.length > 8192) {
    throw new Error("SPRITES_API_TOKEN is required to enable the Sprites session sandbox.");
  }
  const withTransaction = dependencies.withTransaction ?? withDatabaseTransaction;
  const controlPlane = dependencies.controlPlane ??
    createSecureSpriteControlPlane({ token, fetch: dependencies.fetch });
  const connector = createSpritesWebSocketConnector({
    token,
    fetch: dependencies.fetch,
    webSocketFactory: createNodeSpritesWebSocketFactory(),
  });
  const adapter = dependencies.execAdapter ?? createSpritesExecProcessAdapter({
    connector,
    withTransaction,
    workerId: dependencies.workerId ?? randomUUID(),
  });
  const resolveCaller = dependencies.resolveCaller ?? defaultResolveCaller;
  const registerSession = dependencies.registerSession ?? (async (caller, eveSessionId) => {
    await withTransaction((client) => registerAgentSession(client, {
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      eveSessionId,
      tenantPrincipalId: caller.principalId,
    }));
  });
  const finishSessionProcesses = dependencies.finishSessionProcesses ?? (async (input) =>
    withTransaction((client) => finishActiveSpritesExecsForSession(client, input)));

  function processIdentity(
    ctx: SandboxSessionContext,
    caller: WorkspaceCaller,
    sprite: ManagedSprite,
  ): SpritesExecIdentity {
    return {
      id: randomUUID(),
      tenantId: caller.tenantId,
      eveSessionId: ctx.session.id,
      providerProcessId: randomUUID(),
      spriteId: sprite.id,
      spriteName: sprite.name,
      externalGroupId: sprite.externalGroupId,
    };
  }

  async function runChecked(
    ctx: SandboxSessionContext,
    caller: WorkspaceCaller,
    sprite: ManagedSprite,
    command: string,
    workingDirectory: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const process = await adapter.spawn({
      identity: processIdentity(ctx, caller, sprite),
      command,
      workingDirectory,
      signal,
    });
    const [_, __, result] = await Promise.all([
      drain(process.stdout),
      drain(process.stderr),
      process.wait(),
    ]);
    if (result.exitCode !== 0) {
      throw new Error("Sprites workspace bootstrap failed (exit " + result.exitCode + ").");
    }
  }

  async function createConnection(
    ctx: SandboxSessionContext,
    caller: WorkspaceCaller,
    sprite: ManagedSprite,
  ) {
    const filesystem = createSpritesFilesystem({
      workspaceRoot: SPRITES_WORKSPACE_ROOT,
      spawn: (command, options) => adapter.spawn({
        identity: processIdentity(ctx, caller, sprite),
        command,
        workingDirectory: SPRITES_WORKSPACE_ROOT,
        ...(options?.stdin ? { stdin: true } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      }),
    });

    return {
      workspaceRoot: SPRITES_WORKSPACE_ROOT,
      async spawn(input: {
        command: string;
        env: Readonly<Record<string, string>>;
        workingDirectory: string;
        stdin?: boolean;
        signal?: AbortSignal;
      }): Promise<SpritesExecProcess> {
        if (Object.keys(input.env).length > 0) {
          throw new Error("Per-command environment forwarding is disabled until a secret-safe transport is implemented.");
        }
        const workingDirectory = validateWorkspaceDirectory(input.workingDirectory);
        return adapter.spawn({
          identity: processIdentity(ctx, caller, sprite),
          command: input.command,
          workingDirectory,
          ...(input.stdin ? { stdin: true } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
      },
      readFile: ({ path, signal }: { path: string; signal?: AbortSignal }) =>
        filesystem.readFile(path, signal),
      writeFiles: ({ files, signal }: {
        files: readonly { path: string; content: Uint8Array }[];
        signal?: AbortSignal;
      }) => filesystem.writeFiles(files, signal),
      removePath: ({ path, force, recursive, signal }: {
        path: string;
        force?: boolean;
        recursive?: boolean;
        signal?: AbortSignal;
      }) => filesystem.removePath(path, { force, recursive, signal }),
      stop: () => controlPlane.stop(managedIdentity(ctx, caller)),
      close: async () => undefined,
    };
  }

  return {
    async prepare(ctx: SandboxPrepareContext): Promise<SpritesArtifact> {
      const authoredFiles = await ctx.files.list();
      if (!ctx.isEmpty || authoredFiles.length > 0) {
        throw new Error("Sprites provider currently requires an empty prepared template; seed-file transfer is not yet enabled.");
      }
      return {
        protocolVersion: 1,
        templateKey: ctx.templateKey({ provider: "sprites-2", protocolVersion: 1 }),
      };
    },

    async start(ctx: SandboxSessionContext, _options: undefined, artifact: Readonly<SpritesArtifact>) {
      if (artifact.protocolVersion !== 1) throw new Error("Unsupported Sprites provider artifact version.");
      const caller = resolveCaller(ctx);
      await registerSession(caller, ctx.session.id);
      const identity = managedIdentity(ctx, caller);
      const sprite = await controlPlane.ensureReady(identity);
      try {
        await runChecked(ctx, caller, sprite, "mkdir -p -- " + SPRITES_WORKSPACE_ROOT, SPRITES_BOOTSTRAP_DIRECTORY);
      } catch (error) {
        await controlPlane.stop(identity).catch(() => undefined);
        throw error;
      }
      const state: SpritesProviderState = {
        protocolVersion: 1,
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        eveSessionId: ctx.session.id,
        spriteName: sprite.name,
        spriteId: sprite.id,
        externalGroupId: sprite.externalGroupId,
      };
      return { connection: await createConnection(ctx, caller, sprite), state };
    },

    async resume(
      ctx: SandboxSessionContext,
      artifact: Readonly<SpritesArtifact>,
      state: Readonly<SpritesProviderState>,
    ) {
      if (artifact.protocolVersion !== 1) throw new Error("Unsupported Sprites provider artifact version.");
      const caller = resolveCaller(ctx);
      await registerSession(caller, ctx.session.id);
      validateState(state, ctx, caller);
      let sprite: ManagedSprite;
      try {
        sprite = await controlPlane.resume(managedIdentity(ctx, caller));
      } catch (error) {
        if (error instanceof ManagedSpriteGoneError) {
          throw new SandboxSessionGoneError(error.message);
        }
        throw error;
      }
      assertManagedSprite(sprite, state);
      await runChecked(ctx, caller, sprite, "mkdir -p -- " + SPRITES_WORKSPACE_ROOT, SPRITES_BOOTSTRAP_DIRECTORY);
      return createConnection(ctx, caller, sprite);
    },

    async onSessionIdle(
      ctx: SandboxSessionContext,
      state: Readonly<SpritesProviderState> | null,
      options: { signal?: AbortSignal },
    ) {
      const caller = resolveCaller(ctx);
      if (state) validateState(state, ctx, caller);
      await controlPlane.stop(managedIdentity(ctx, caller), options.signal);
      if (state) {
        await finishSessionProcesses({
          tenantId: state.tenantId,
          eveSessionId: state.eveSessionId,
          spriteId: state.spriteId,
          spriteName: state.spriteName,
          externalGroupId: state.externalGroupId,
          outcome: "cancelled",
          errorCode: "sandbox_idle_stopped",
        });
      }
    },

    async onSessionEnd(
      ctx: SandboxSessionContext,
      state: Readonly<SpritesProviderState> | null,
      options: { signal?: AbortSignal; reason: "completed" | "expired" | "failed" | "deleted" },
    ) {
      const caller = resolveCaller(ctx);
      if (state) validateState(state, ctx, caller);
      await controlPlane.delete(managedIdentity(ctx, caller), options.signal);
      if (state) {
        await finishSessionProcesses({
          tenantId: state.tenantId,
          eveSessionId: state.eveSessionId,
          spriteId: state.spriteId,
          spriteName: state.spriteName,
          externalGroupId: state.externalGroupId,
          outcome: "cancelled",
          errorCode: "sandbox_session_ended",
        });
      }
    },
  };
}

export function createSpritesSandboxProvider(dependencies: SpritesSandboxDependencies) {
  return defineSandboxProvider({
    name: "sprites-2",
    stateProtocolVersion: 1,
    environment() {
      return createSpritesSandboxImplementation(dependencies);
    },
  });
}
