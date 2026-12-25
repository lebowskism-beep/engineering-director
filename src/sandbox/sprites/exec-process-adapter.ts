import {
  appendSpritesExecOutputChunk,
  SpritesExecRegistryError,
  claimSpritesExecAttachment,
  claimSpritesExecTermination,
  enqueueSpritesExecTermination,
  createStartingSpritesExec,
  finishSpritesExec,
  finishStartingSpritesExec,
  findSpritesExec,
  recordSpritesExecSession,
  renewSpritesExecAttachment,
  listSpritesExecOutputChunks,
  resolveSpritesExecTermination,
  retrySpritesExecTermination,
  type SpritesExecIdentity,
  type SpritesExecMutation,
  type SpritesExecRecord,
  type SpritesExecScope,
} from "../../db/sprites-exec-registry.js";
import type { DatabaseTransactionClient } from "../../db/transaction.js";
import {
  decodeSpritesExecFrame,
  decodeSpritesExecSessionInfo,
  encodeSpritesExecStdin,
  encodeSpritesExecStdinEof,
} from "./exec-protocol.js";

export interface SpritesExecSocketEvent {
  type: "message";
  data: string | Uint8Array | ArrayBuffer;
}

export interface SpritesExecSocketClose {
  type: "close";
  code: number;
  reason: string;
}

export type SpritesExecSocketEventOrClose =
  | SpritesExecSocketEvent
  | SpritesExecSocketClose;

export interface SpritesExecSocket {
  readonly events: AsyncIterable<SpritesExecSocketEventOrClose>;
  send(data: Uint8Array): void | Promise<void>;
  close(): void;
}

export interface SpritesExecSocketRequest {
  spriteName: string;
  command?: string;
  workingDirectory?: string;
  env?: Record<string, string>;
  sessionId?: string;
  outputOffset?: number;
  connectTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface SpritesExecConnector {
  /** Opens a detached, non-TTY exec socket or attaches to an existing session. */
  connect(request: SpritesExecSocketRequest): Promise<SpritesExecSocket>;
  /** Signals the remote process tree. A missing session must be treated as success. */
  kill(input: {
    spriteName: string;
    sessionId: string;
  }): Promise<void>;
}

export interface SpritesExecTransactionRunner {
  <T>(work: (client: DatabaseTransactionClient) => Promise<T>): Promise<T>;
}

export interface SpritesExecProcessInput {
  identity: SpritesExecIdentity;
  command: string;
  workingDirectory: string;
  env?: Record<string, string>;
  stdin?: boolean;
  signal?: AbortSignal;
}

export interface SpritesExecResumeInput {
  scope: SpritesExecScope;
  signal?: AbortSignal;
}

export interface SpritesExecProcess {
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  stdin?: WritableStream<Uint8Array>;
  wait(): Promise<{ exitCode: number }>;
  kill(): Promise<void>;
}

export class SpritesExecConnectError extends Error {
  constructor(
    readonly kind: "not_found" | "unauthorized" | "transient" | "rejected",
    message: string,
  ) {
    super(message);
    this.name = "SpritesExecConnectError";
  }
}

export class SpritesExecAdapterError extends Error {
  constructor(
    readonly code:
      | "already_exists"
      | "not_found"
      | "lease_conflict"
      | "session_info_invalid"
      | "session_info_timeout"
      | "session_lost"
      | "token_expired"
      | "provider_failed"
      | "stale_worker"
      | "output_limit_exceeded"
      | "tenant_quota_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "SpritesExecAdapterError";
  }
}

export interface SpritesExecAdapterOptions {
  connector: SpritesExecConnector;
  withTransaction: SpritesExecTransactionRunner;
  workerId: string;
  reconnectWindowMs?: number;
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
}

interface ByteChannel {
  stream: ReadableStream<Uint8Array>;
  push(data: Uint8Array): Promise<void>;
  close(): void;
  error(error: unknown): void;
}

function createByteChannel(maxQueuedBytes = 1024 * 1024, onCancel?: () => void): ByteChannel {
  const queue: Uint8Array[] = [];
  let queuedBytes = 0;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  let failure: unknown;
  let spaceWaiters: Array<() => void> = [];

  function flush(): void {
    if (!controller) return;
    if (failure !== undefined) {
      controller.error(failure);
      return;
    }
    if (queue.length > 0 && (controller.desiredSize ?? 0) > 0) {
      const next = queue.shift()!;
      queuedBytes -= next.byteLength;
      controller.enqueue(next);
      for (const wake of spaceWaiters) wake();
      spaceWaiters = [];
    } else if (closed && queue.length === 0) {
      controller.close();
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
    pull() {
      flush();
    },
    cancel() {
      closed = true;
      queue.length = 0;
      queuedBytes = 0;
      for (const wake of spaceWaiters) wake();
      spaceWaiters = [];
      onCancel?.();
    },
  }, { highWaterMark: 1 });

  return {
    stream,
    async push(data) {
      if (closed || failure !== undefined || data.byteLength === 0) return;
      // Split large provider frames so the bounded queue never requires one
      // frame to fit entirely inside its backpressure budget.
      for (let offset = 0; offset < data.byteLength; offset += 64 * 1024) {
        const chunk = data.subarray(offset, Math.min(offset + 64 * 1024, data.byteLength));
        while (!closed && failure === undefined && queuedBytes + chunk.byteLength > maxQueuedBytes) {
          await new Promise<void>((resolve) => spaceWaiters.push(resolve));
        }
        if (closed || failure !== undefined) return;
        queue.push(chunk.slice());
        queuedBytes += chunk.byteLength;
        flush();
      }
    },
    close() {
      closed = true;
      flush();
    },
    error(error) {
      failure = error;
      flush();
      for (const wake of spaceWaiters) wake();
      spaceWaiters = [];
    },
  };
}
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Operation aborted."));
      return;
    }
    const timer = setTimeout(done, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason ?? new Error("Operation aborted."));
    };
    function done() {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function waitFor<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  message: string,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error("Operation aborted."));
  }
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new SpritesExecAdapterError("session_info_timeout", message));
    }, timeoutMs);
    const onAbort = () => {
      cleanup();
      reject(signal?.reason ?? new Error("Operation aborted."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function validateProcessInput(input: SpritesExecProcessInput): void {
  if (
    typeof input.command !== "string" ||
    input.command.length === 0 ||
    input.command.length > 256 * 1024 ||
    input.command.includes("\u0000") ||
    typeof input.workingDirectory !== "string" ||
    input.workingDirectory.length > 4096 ||
    !input.workingDirectory.startsWith("/") ||
    input.workingDirectory.includes("\u0000")
  ) {
    throw new SpritesExecAdapterError("provider_failed", "Sprites command input is invalid.");
  }
  if (input.env) {
    const entries = Object.entries(input.env);
    const totalBytes = entries.reduce((total, [key, value]) =>
      total + Buffer.byteLength(key, "utf8") + (typeof value === "string" ? Buffer.byteLength(value, "utf8") : 0),
    0);
    if (
      entries.length > 64 ||
      totalBytes > 64 * 1024 ||
      entries.some(([key, value]) =>
        key.length > 128 ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
        typeof value !== "string" ||
        Buffer.byteLength(value, "utf8") > 32 * 1024 ||
        value.includes("\u0000")
      )
    ) {
      throw new SpritesExecAdapterError("provider_failed", "Sprites process environment is invalid or exceeds provider limits.");
    }
  }
}

function assertUpdated<T extends { status: string }>(
  result: T,
  code: SpritesExecAdapterError["code"],
  message: string,
): asserts result is T & { status: "updated"; record: SpritesExecRecord } {
  if (result.status !== "updated") {
    throw new SpritesExecAdapterError(code, message);
  }
}

function assertSessionInfo(event: SpritesExecSocketEventOrClose): string {
  if (event.type !== "message" || typeof event.data !== "string") {
    throw new SpritesExecAdapterError(
      "session_info_invalid",
      "Sprites did not send session_info as the first WebSocket message.",
    );
  }
  return decodeSpritesExecSessionInfo(event.data).sessionId;
}

function closeQuietly(socket: SpritesExecSocket | undefined): void {
  try {
    socket?.close();
  } catch {
    // A closed socket is already released.
  }
}

/**
 * Coordinates detached Sprites exec sessions with the tenant-scoped SQL registry.
 *
 * The connector owns the actual authenticated WebSocket handshake. This layer
 * owns idempotency, session persistence, leases, output replay, and lifecycle.
 */
export function createSpritesExecProcessAdapter(options: SpritesExecAdapterOptions) {
  const reconnectWindowMs = options.reconnectWindowMs ?? 25_000;
  const leaseDurationMs = options.leaseDurationMs ?? 10_000;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 4_000;
  if (
    !options.workerId ||
    options.workerId.length > 255 ||
    reconnectWindowMs < 1_000 ||
    reconnectWindowMs > 28_000 ||
    leaseDurationMs < 1_000 ||
    leaseDurationMs > 10_000 ||
    heartbeatIntervalMs < 250 ||
    heartbeatIntervalMs >= leaseDurationMs
  ) {
    throw new RangeError("Sprites exec adapter timing or worker identity is invalid.");
  }

  async function readRecord(scope: SpritesExecScope): Promise<SpritesExecRecord | null> {
    return options.withTransaction((client) => findSpritesExec(client, scope));
  }

  async function claim(
    scope: SpritesExecScope,
    version: number,
  ): Promise<SpritesExecRecord> {
    const result = await options.withTransaction((client) =>
      claimSpritesExecAttachment(client, {
        ...scope,
        owner: options.workerId,
        expectedVersion: version,
        leaseDurationMs,
      }),
    );
    assertUpdated(result, "lease_conflict", "Another worker owns the Sprites exec attachment lease.");
    return result.record;
  }

  async function renew(
    scope: SpritesExecScope,
    version: number,
  ): Promise<SpritesExecRecord> {
    const result = await options.withTransaction((client) =>
      renewSpritesExecAttachment(client, {
        ...scope,
        owner: options.workerId,
        expectedVersion: version,
        leaseDurationMs,
      }),
    );
    assertUpdated(result, "stale_worker", "The Sprites exec attachment lease was lost.");
    return result.record;
  }

  async function finish(
    scope: SpritesExecScope,
    version: number,
    outcome: "exited" | "cancelled" | "lost" | "failed",
    exitCode?: number,
    errorCode?: string,
  ): Promise<SpritesExecRecord | null> {
    const result = await options.withTransaction((client) =>
      finishSpritesExec(client, {
        ...scope,
        owner: options.workerId,
        expectedVersion: version,
        outcome,
        exitCode: exitCode ?? null,
        errorCode: errorCode ?? null,
      }),
    );
    return result.status === "updated" ? result.record : null;
  }

  async function reconcileTerminations(input: {
    limit?: number;
    scope?: SpritesExecScope;
  } = {}): Promise<{ attempted: number; resolved: number; deferred: number }> {
    const limit = input.limit ?? 10;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("Sprites termination reconciliation limit is invalid.");
    }
    let attempted = 0;
    let resolved = 0;
    let deferred = 0;
    while (attempted < limit) {
      const lease = await options.withTransaction((client) =>
        claimSpritesExecTermination(client, {
          owner: options.workerId,
          leaseDurationMs: 20_000,
          ...(input.scope ? { scope: input.scope } : {}),
        }),
      );
      if (!lease) break;
      attempted += 1;
      try {
        await options.connector.kill({
          spriteName: lease.spriteName,
          sessionId: lease.execSessionId,
        });
        const completed = await options.withTransaction((client) =>
          resolveSpritesExecTermination(client, lease),
        );
        if (completed) resolved += 1;
        else deferred += 1;
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error))
          .replace(/[\u0000-\u001f\u007f]/g, " ")
          .slice(0, 1000) || "provider_termination_failed";
        const delayMs = Math.min(300_000, 1_000 * 2 ** Math.min(lease.attempts, 8));
        const deferredToRetry = await options.withTransaction((client) =>
          retrySpritesExecTermination(client, {
            ...lease,
            delayMs,
            error: message,
          }),
        );
        if (deferredToRetry) deferred += 1;
        else deferred += 1;
      }
    }
    return { attempted, resolved, deferred };
  }

  function kickTerminationReconciliation(): void {
    void reconcileTerminations({ limit: 10 }).catch(() => undefined);
  }

  function createCompletedProcess(record: SpritesExecRecord): SpritesExecProcess {
    if (record.exitCode === null) {
      throw new SpritesExecAdapterError("provider_failed", "Completed Sprites process has no persisted exit code.");
    }
    const stdout = createByteChannel(1024 * 1024);
    const stderr = createByteChannel(1024 * 1024);
    let resolveWait!: (result: { exitCode: number }) => void;
    let rejectWait!: (error: unknown) => void;
    const wait = new Promise<{ exitCode: number }>((resolve, reject) => {
      resolveWait = resolve;
      rejectWait = reject;
    });
    const scope: SpritesExecScope = {
      tenantId: record.tenantId,
      eveSessionId: record.eveSessionId,
      providerProcessId: record.providerProcessId,
    };

    async function replay(): Promise<void> {
      let replayOffset = 0;
      while (replayOffset < record.outputOffset) {
        const page = await options.withTransaction((client) =>
          listSpritesExecOutputChunks(client, {
            ...scope,
            fromOffset: replayOffset,
            limit: 128,
          }),
        );
        if (page.length === 0) {
          throw new SpritesExecAdapterError(
            "session_lost",
            "The completed Sprites output ledger has a gap; refusing to return an incomplete result.",
          );
        }
        for (const chunk of page) {
          if (chunk.startOffset !== replayOffset || chunk.endOffset > record.outputOffset) {
            throw new SpritesExecAdapterError(
              "session_lost",
              "The completed Sprites output ledger is not contiguous; refusing to return an ambiguous result.",
            );
          }
          if (chunk.channel === "stdout") await stdout.push(chunk.bytes);
          else await stderr.push(chunk.bytes);
          replayOffset = chunk.endOffset;
        }
      }
      stdout.close();
      stderr.close();
      resolveWait({ exitCode: record.exitCode! });
    }

    void replay().catch((error) => {
      try { stdout.error(error); } catch { /* stream may already be cancelled */ }
      try { stderr.error(error); } catch { /* stream may already be cancelled */ }
      rejectWait(error);
    });

    return {
      stdout: stdout.stream,
      stderr: stderr.stream,
      wait: () => wait,
      // The remote process is already terminal; cancellation only affects the
      // consumer's replay stream, never the completed command.
      kill: async () => undefined,
    };
  }

  function createProcess(
    record: SpritesExecRecord,
    socket: SpritesExecSocket,
    signal?: AbortSignal,
    stdinEnabled = false,
    replayPersistedOutput = false,
  ): SpritesExecProcess {
    const stdout = createByteChannel(1024 * 1024, () => { void kill().catch(() => undefined); });
    const stderr = createByteChannel(1024 * 1024, () => { void kill().catch(() => undefined); });
    let activeSocket: SpritesExecSocket | undefined = socket;
    let currentRecord = record;
    let killed = false;
    let settled = false;
    let resolveWait!: (value: { exitCode: number }) => void;
    let rejectWait!: (error: unknown) => void;
    const wait = new Promise<{ exitCode: number }>((resolve, reject) => {
      resolveWait = resolve;
      rejectWait = reject;
    });
    const scope: SpritesExecScope = {
      tenantId: record.tenantId,
      eveSessionId: record.eveSessionId,
      providerProcessId: record.providerProcessId,
    };

    async function kill(): Promise<void> {
      if (killed || settled) return;
      killed = true;
      if (!currentRecord.execSessionId) {
        const result = await options.withTransaction((client) =>
          finishStartingSpritesExec(client, {
            ...scope,
            expectedVersion: currentRecord.version,
            outcome: "cancelled",
          }),
        );
        if (result.status !== "updated") {
          throw new SpritesExecAdapterError("stale_worker", "Unable to cancel a process before session_info.");
        }
        currentRecord = result.record;
        settleError(new SpritesExecAdapterError("provider_failed", "Sprites command was cancelled before it started."));
        return;
      }
      // Commit the intent before making the provider request. If the worker
      // dies or the provider is unavailable, another worker can retry it.
      await options.withTransaction((client) =>
        enqueueSpritesExecTermination(client, scope),
      );
      const reconciliation = await reconcileTerminations({ limit: 1, scope });
      if (reconciliation.deferred > 0) {
        throw new SpritesExecAdapterError(
          "provider_failed",
          "Remote termination is durably queued for retry.",
        );
      }
    }

    function settleError(error: unknown): void {
      if (settled) return;
      settled = true;
      stdout.error(error);
      stderr.error(error);
      rejectWait(error);
      closeQuietly(activeSocket);
      activeSocket = undefined;
    }

    async function pushWithHeartbeat(channel: ByteChannel, data: Uint8Array): Promise<void> {
      const pending = channel.push(data);
      while (true) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let result: { kind: "pushed" } | { kind: "heartbeat" };
        try {
          result = await Promise.race([
            pending.then(() => ({ kind: "pushed" as const })),
            new Promise<{ kind: "heartbeat" }>((resolve) => {
              timer = setTimeout(() => resolve({ kind: "heartbeat" }), heartbeatIntervalMs);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (result.kind === "pushed") return;
        // Output backpressure can pause the socket pump. Keep the attachment
        // lease alive while the consumer catches up.
        currentRecord = await renew(scope, currentRecord.version);
      }
    }

    async function handleSocketEvent(event: SpritesExecSocketEventOrClose): Promise<void> {
      if (event.type !== "message" || typeof event.data === "string") {
        throw new SpritesExecAdapterError(
          "provider_failed",
          "Unexpected non-binary message after Sprites session_info.",
        );
      }
      const frame = decodeSpritesExecFrame(event.data);
      if (frame.type === "exit") {
        const terminal = await finish(
          scope,
          currentRecord.version,
          killed ? "cancelled" : "exited",
          killed ? undefined : frame.exitCode,
        );
        if (!terminal) {
          throw new SpritesExecAdapterError("stale_worker", "The terminal event could not be committed by the current lease owner.");
        }
        currentRecord = terminal;
        settled = true;
        stdout.close();
        stderr.close();
        resolveWait({ exitCode: frame.exitCode });
        closeQuietly(activeSocket);
        activeSocket = undefined;
        return;
      }

      if (frame.data.byteLength === 0) return;
      // Commit each bounded binary chunk before exposing it to the consumer.
      // The offset and byte ledger row share one SQL transaction, so recovery
      // never skips bytes that were acknowledged by the database.
      for (let offset = 0; offset < frame.data.byteLength; offset += 64 * 1024) {
        const bytes = frame.data.subarray(offset, Math.min(offset + 64 * 1024, frame.data.byteLength));
        const persisted: SpritesExecMutation = await options.withTransaction(
          (client): Promise<SpritesExecMutation> => appendSpritesExecOutputChunk(client, {
            ...scope,
            owner: options.workerId,
            expectedVersion: currentRecord.version,
            expectedOffset: currentRecord.outputOffset,
            channel: frame.type,
            bytes,
          }),
        );
        assertUpdated(persisted, "stale_worker", "The Sprites output stream lost its database fencing lease.");
        currentRecord = persisted.record;
        if (frame.type === "stdout") await pushWithHeartbeat(stdout, bytes);
        else await pushWithHeartbeat(stderr, bytes);
      }
    }

    async function nextWithHeartbeat(
      iterator: AsyncIterator<SpritesExecSocketEventOrClose>,
    ): Promise<IteratorResult<SpritesExecSocketEventOrClose>> {
      const pending = iterator.next();
      while (true) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          pending.then((value) => ({ kind: "event" as const, value })),
          new Promise<{ kind: "heartbeat" }>((resolve) => {
            timer = setTimeout(() => resolve({ kind: "heartbeat" }), heartbeatIntervalMs);
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (result.kind === "event") return result.value;
        currentRecord = await renew(scope, currentRecord.version);
      }
    }

    async function pump(): Promise<void> {
      try {
        if (replayPersistedOutput) {
          // Replay only the bytes committed before this worker claimed the
          // attachment. The live socket is already attached at that offset.
          const replayUntilOffset = currentRecord.outputOffset;
          let replayOffset = 0;
          while (replayOffset < replayUntilOffset) {
            const page = await options.withTransaction((client) =>
              listSpritesExecOutputChunks(client, {
                ...scope,
                fromOffset: replayOffset,
                limit: 128,
              }),
            );
            if (page.length === 0) {
              throw new SpritesExecAdapterError(
                "session_lost",
                "The durable output ledger has a gap; refusing to present incomplete command output.",
              );
            }
            for (const chunk of page) {
              if (chunk.startOffset !== replayOffset || chunk.endOffset > replayUntilOffset) {
                throw new SpritesExecAdapterError(
                  "session_lost",
                  "The durable output ledger is not contiguous; refusing to replay ambiguous output.",
                );
              }
              if (chunk.channel === "stdout") await pushWithHeartbeat(stdout, chunk.bytes);
              else await pushWithHeartbeat(stderr, chunk.bytes);
              replayOffset = chunk.endOffset;
            }
          }
        }
        let reconnectStartedAt: number | null = null;
        while (!settled) {
          const iterator = activeSocket!.events[Symbol.asyncIterator]();
          let reconnect = false;
          while (!settled) {
            const item = await nextWithHeartbeat(iterator);
            if (item.done) {
              reconnect = true;
              break;
            }
            const event = item.value;
            if (event.type === "close") {
              if (event.code === 1000) {
                throw new SpritesExecAdapterError(
                  "session_lost",
                  "Sprites closed the exec socket without an exit-status frame.",
                );
              }
              if (event.code === 1008) {
                throw new SpritesExecAdapterError(
                  "token_expired",
                  "The Sprites API token expired while the command was running.",
                );
              }
              if (event.code === 1011) {
                throw new SpritesExecAdapterError(
                  "provider_failed",
                  `Sprites reported an exec failure: ${event.reason || "unknown"}.`,
                );
              }
              if (event.code !== 1012 && event.code !== 1013 && event.code !== 1006) {
                throw new SpritesExecAdapterError(
                  "provider_failed",
                  `Sprites closed the exec socket unexpectedly (code ${event.code}).`,
                );
              }
              reconnect = true;
              break;
            }
            await handleSocketEvent(event);
          }

          if (settled) return;
          if (!reconnect) break;
          closeQuietly(activeSocket);
          activeSocket = undefined;
          reconnectStartedAt ??= Date.now();
          if (Date.now() - reconnectStartedAt >= reconnectWindowMs) {
            throw new SpritesExecAdapterError(
              "session_lost",
              "The Sprites exec reattach window expired before the process could be recovered.",
            );
          }
          while (!activeSocket) {
            const elapsed = Date.now() - reconnectStartedAt;
            const remaining = reconnectWindowMs - elapsed;
            if (remaining <= 0) {
              throw new SpritesExecAdapterError(
                "session_lost",
                "The Sprites exec reattach window expired before the process could be recovered.",
              );
            }
            currentRecord = await renew(scope, currentRecord.version);
            await delay(Math.min(250, remaining), signal);
            try {
              activeSocket = await options.connector.connect({
                spriteName: currentRecord.spriteName,
                sessionId: currentRecord.execSessionId!,
                outputOffset: currentRecord.outputOffset,
                connectTimeoutMs: Math.min(8_000, remaining),
                signal,
              });
            } catch (error) {
              if (signal?.aborted) throw error;
              if (error instanceof SpritesExecConnectError) {
                if (error.kind === "not_found") {
                  throw new SpritesExecAdapterError(
                    "session_lost",
                    "The remote Sprites exec session no longer exists.",
                  );
                }
                if (error.kind === "unauthorized") {
                  throw new SpritesExecAdapterError(
                    "token_expired",
                    "The Sprites token is no longer authorized to attach to this session.",
                  );
                }
                if (error.kind === "rejected") {
                  throw new SpritesExecAdapterError("provider_failed", error.message);
                }
              } else {
                throw error;
              }
              if (Date.now() - reconnectStartedAt >= reconnectWindowMs) {
                throw new SpritesExecAdapterError(
                  "session_lost",
                  "The Sprites exec reattach window expired before the process could be recovered.",
                );
              }
              continue;
            }
            const attachedIterator = activeSocket.events[Symbol.asyncIterator]();
            let first: IteratorResult<SpritesExecSocketEventOrClose>;
            try {
              first = await waitFor(
                attachedIterator.next(),
                Math.min(8_000, remaining),
                signal,
                "Timed out waiting for Sprites session_info after reattachment.",
              );
            } catch (error) {
              closeQuietly(activeSocket);
              activeSocket = undefined;
              if (error instanceof SpritesExecAdapterError && error.code === "session_info_timeout") {
                continue;
              }
              throw error;
            }
            if (first.done || assertSessionInfo(first.value) !== currentRecord.execSessionId) {
              closeQuietly(activeSocket);
              activeSocket = undefined;
              throw new SpritesExecAdapterError(
                "session_info_invalid",
                "Reattached Sprites exec session did not match the durable registry.",
              );
            }
            const original = activeSocket;
            activeSocket = {
              send: (data) => original.send(data),
              close: () => original.close(),
              events: (async function* () {
                while (true) {
                  const item = await attachedIterator.next();
                  if (item.done) return;
                  yield item.value;
                }
              })(),
            };
          }
          reconnectStartedAt = null;
        }
      } catch (error) {
        const adapterError = error instanceof SpritesExecAdapterError
          ? error
          : error instanceof SpritesExecRegistryError &&
              (error.code === "output_limit_exceeded" || error.code === "tenant_quota_exceeded")
            ? new SpritesExecAdapterError(error.code, error.message)
            : undefined;
        const outcome = killed
          ? "cancelled"
          : adapterError?.code === "session_lost"
            ? "lost"
            : adapterError?.code === "token_expired" || adapterError?.code === "stale_worker"
              ? null
              : "failed";
        try {
          // Token expiry is recoverable by another worker with a fresh token.
          // Leave the running record intact and let this worker's lease expire.
          if (currentRecord.state === "running" && outcome !== null) {
            await finish(
              scope,
              currentRecord.version,
              outcome,
              undefined,
              outcome === "cancelled" ? undefined :
                adapterError?.code ?? "transport_error",
            );
          }
        } catch {
          // Preserve the transport failure; a later reconciler can inspect the lease.
        }
        if (outcome !== null) {
          // The terminal transition inserted an outbox intent transactionally.
          // Make one immediate attempt; durable retries remain available if it fails.
          try {
            await reconcileTerminations({ limit: 1, scope });
          } catch {
            // Preserve the original execution error; the outbox remains pending.
          }
        }
        settleError(error);
      }
    }

    const stdin = stdinEnabled
      ? new WritableStream<Uint8Array>({
          async write(chunk) {
            if (!activeSocket || settled) throw new Error("Sprites stdin is not connected.");
            await activeSocket.send(encodeSpritesExecStdin(chunk));
          },
          async close() {
            if (activeSocket && !settled) await activeSocket.send(encodeSpritesExecStdinEof());
          },
          async abort() {
            await kill();
          },
        })
      : undefined;

    const onAbort = () => {
      void kill().catch(settleError);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();

    void pump().finally(() => {
      signal?.removeEventListener("abort", onAbort);
    });

    return {
      stdout: stdout.stream,
      stderr: stderr.stream,
      ...(stdin ? { stdin } : {}),
      wait: () => wait,
      kill,
        };
  }

  return {
    reconcileTerminations,
    async spawn(input: SpritesExecProcessInput): Promise<SpritesExecProcess> {
      kickTerminationReconciliation();
      validateProcessInput(input);
      if (input.signal?.aborted) throw input.signal.reason ?? new Error("Operation aborted.");
      const { record, created } = await options.withTransaction((client) =>
        createStartingSpritesExec(client, input.identity),
      );
      if (!created) {
        throw new SpritesExecAdapterError(
          "already_exists",
          "This provider process ID already has a durable record. It will not be spawned a second time.",
        );
      }

      let socket: SpritesExecSocket | undefined;
      try {
        socket = await options.connector.connect({
          spriteName: record.spriteName,
          command: input.command,
          workingDirectory: input.workingDirectory,
          env: input.env,
          signal: input.signal,
        });
        const iterator = socket.events[Symbol.asyncIterator]();
        const first = await waitFor(
          iterator.next(),
          10_000,
          input.signal,
          "Timed out waiting for Sprites session_info after spawn.",
        );
        if (first.done) throw new SpritesExecAdapterError("session_info_invalid", "Sprites closed before session_info.");
        const sessionId = assertSessionInfo(first.value);
        const persisted = await options.withTransaction((client) =>
          recordSpritesExecSession(client, {
            tenantId: record.tenantId,
            eveSessionId: record.eveSessionId,
            providerProcessId: record.providerProcessId,
            execSessionId: sessionId,
            expectedVersion: record.version,
          }),
        );
        assertUpdated(persisted, "stale_worker", "Unable to persist the remote Sprites exec session ID.");
        const claimed = await claim({
          tenantId: record.tenantId,
          eveSessionId: record.eveSessionId,
          providerProcessId: record.providerProcessId,
        }, persisted.record.version);
        if (!input.stdin) await socket.send(encodeSpritesExecStdinEof());

        // Keep the first session_info consumed and pass all subsequent frames through.
        const wrappedSocket: SpritesExecSocket = {
          send: (data) => socket!.send(data),
          close: () => socket!.close(),
          events: (async function* () {
            while (true) {
              const item = await iterator.next();
              if (item.done) return;
              yield item.value;
            }
          })(),
        };
        const process = createProcess(claimed, wrappedSocket, input.signal, input.stdin ?? false);
        return process;
      } catch (error) {
        closeQuietly(socket);
        const definitelyRejected = error instanceof SpritesExecConnectError &&
          (error.kind === "not_found" || error.kind === "unauthorized" || error.kind === "rejected");
        await options.withTransaction((client) =>
          finishStartingSpritesExec(client, {
            tenantId: record.tenantId,
            eveSessionId: record.eveSessionId,
            providerProcessId: record.providerProcessId,
            expectedVersion: record.version,
            // Once a WebSocket start was attempted but session_info was not
            // durably recorded, the remote outcome is uncertain. Never label
            // it as a clean failure and never retry the command automatically.
            outcome: definitelyRejected ? "failed" : "lost",
            errorCode: definitelyRejected ? "spawn_rejected" : "spawn_outcome_unknown",
          }),
        ).catch(() => undefined);
        throw error;
      }
    },

    async resume(input: SpritesExecResumeInput): Promise<SpritesExecProcess> {
      kickTerminationReconciliation();
      if (input.signal?.aborted) throw input.signal.reason ?? new Error("Operation aborted.");
      let record = await readRecord(input.scope);
      if (!record) throw new SpritesExecAdapterError("not_found", "No durable Sprites exec process exists for this session.");
      if (record.state === "exited") return createCompletedProcess(record);
      if (record.state !== "running" || !record.execSessionId) {
        throw new SpritesExecAdapterError("session_lost", "The durable Sprites exec process is not recoverable.");
      }

      // A crashed worker cannot release its lease. The lease expiry gives a
      // conservative estimate of when its socket disappeared. Keep the whole
      // recovery attempt inside the provider's 30-second post-disconnect window.
      const leaseExpiry = record.attachLeaseExpiresAt
        ? Date.parse(record.attachLeaseExpiresAt)
        : Date.now();
      const resumeDeadline = Math.min(
        (Number.isFinite(leaseExpiry) ? leaseExpiry : Date.now()) + 18_000,
        Date.now() + reconnectWindowMs,
      );
      let claimed: SpritesExecRecord | undefined;
      while (!claimed) {
        try {
          claimed = await claim(input.scope, record.version);
        } catch (error) {
          if (!(error instanceof SpritesExecAdapterError) || error.code !== "lease_conflict") throw error;
          if (Date.now() >= resumeDeadline) {
            throw new SpritesExecAdapterError(
              "lease_conflict",
              "Another worker still owns the Sprites exec attachment lease.",
            );
          }
          await delay(250, input.signal);
          const latest = await readRecord(input.scope);
          if (!latest || latest.state !== "running" || !latest.execSessionId) {
            throw new SpritesExecAdapterError("session_lost", "The Sprites exec process is no longer running.");
          }
          record = latest;
        }
      }

      // If the lease did not expire until after the recovery deadline, do not
      // steal or revive a process whose provider reattach window has elapsed.
      if (Date.now() >= resumeDeadline) {
        await finish(input.scope, claimed.version, "lost", undefined, "reattach_window_expired");
        throw new SpritesExecAdapterError("session_lost", "The Sprites exec reattach window expired.");
      }
      let currentRecord = claimed;
      let socket: SpritesExecSocket | undefined;
      let iterator: AsyncIterator<SpritesExecSocketEventOrClose> | undefined;

      while (!socket) {
        const remaining = resumeDeadline - Date.now();
        if (remaining <= 0) {
          await finish(input.scope, currentRecord.version, "lost", undefined, "reattach_window_expired");
          throw new SpritesExecAdapterError("session_lost", "The Sprites exec reattach window expired.");
        }
        currentRecord = await renew(input.scope, currentRecord.version);
        try {
          socket = await options.connector.connect({
            spriteName: currentRecord.spriteName,
            sessionId: currentRecord.execSessionId!,
            outputOffset: currentRecord.outputOffset,
            connectTimeoutMs: Math.min(8_000, remaining),
            signal: input.signal,
          });
        } catch (error) {
          if (input.signal?.aborted) throw input.signal.reason ?? error;
          if (error instanceof SpritesExecConnectError) {
            if (error.kind === "not_found") {
              await finish(input.scope, currentRecord.version, "lost", undefined, "session_not_found");
              throw new SpritesExecAdapterError("session_lost", "The remote Sprites exec session no longer exists.");
            }
            if (error.kind === "unauthorized") {
              throw new SpritesExecAdapterError("token_expired", "The Sprites token cannot attach to this session.");
            }
            if (error.kind === "rejected") {
              throw new SpritesExecAdapterError("provider_failed", error.message);
            }
          } else {
            throw error;
          }
          await delay(250, input.signal);
          continue;
        }

        iterator = socket.events[Symbol.asyncIterator]();
        let first: IteratorResult<SpritesExecSocketEventOrClose>;
        try {
          first = await waitFor(
            iterator.next(),
            Math.min(8_000, resumeDeadline - Date.now()),
            input.signal,
            "Timed out waiting for Sprites session_info after attach.",
          );
        } catch (error) {
          closeQuietly(socket);
          socket = undefined;
          iterator = undefined;
          if (error instanceof SpritesExecAdapterError && error.code === "session_info_timeout") {
            continue;
          }
          throw error;
        }
        if (first.done || assertSessionInfo(first.value) !== currentRecord.execSessionId) {
          closeQuietly(socket);
          throw new SpritesExecAdapterError(
            "session_info_invalid",
            "Attached Sprites exec session did not match the durable registry.",
          );
        }
      }

      // The original worker's stdin stream cannot survive a worker restart.
      // EOF prevents the recovered process from waiting forever on an orphaned pipe.
      await socket.send(encodeSpritesExecStdinEof());
      const attachedSocket = socket;
      const attachedIterator = iterator!;
      const wrappedSocket: SpritesExecSocket = {
        send: (data) => attachedSocket.send(data),
        close: () => attachedSocket.close(),
        events: (async function* () {
          while (true) {
            const item = await attachedIterator.next();
            if (item.done) return;
            yield item.value;
          }
        })(),
      };
      return createProcess(currentRecord, wrappedSocket, input.signal, false, true);
    },
  };
}
