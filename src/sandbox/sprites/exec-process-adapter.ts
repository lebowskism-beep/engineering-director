import {
  advanceSpritesExecOutputOffset,
  claimSpritesExecAttachment,
  createStartingSpritesExec,
  finishSpritesExec,
  finishStartingSpritesExec,
  findSpritesExec,
  recordSpritesExecSession,
  renewSpritesExecAttachment,
  type SpritesExecIdentity,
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
  send(data: Uint8Array): void;
  close(): void;
}

export interface SpritesExecSocketRequest {
  spriteName: string;
  command?: string;
  workingDirectory?: string;
  env?: Record<string, string>;
  sessionId?: string;
  outputOffset?: number;
  signal?: AbortSignal;
}

export interface SpritesExecConnector {
  /** Opens a detached, non-TTY exec socket or attaches to an existing session. */
  connect(request: SpritesExecSocketRequest): Promise<SpritesExecSocket>;
  /** Signals the remote process tree. A missing session must be treated as success. */
  kill(input: {
    spriteName: string;
    sessionId: string;
    signal?: AbortSignal;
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

export class SpritesExecAdapterError extends Error {
  constructor(
    readonly code:
      | "already_exists"
      | "not_found"
      | "lease_conflict"
      | "session_info_invalid"
      | "session_lost"
      | "token_expired"
      | "provider_failed"
      | "stale_worker",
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

function createByteChannel(maxQueuedBytes = 1024 * 1024): ByteChannel {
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
    },
  }, { highWaterMark: 1 });

  return {
    stream,
    async push(data) {
      if (closed || failure !== undefined || data.byteLength === 0) return;
      if (data.byteLength > maxQueuedBytes) {
        throw new SpritesExecAdapterError(
          "provider_failed",
          "A Sprites output frame exceeded the bounded stream buffer.",
        );
      }
      while (!closed && failure === undefined && queuedBytes + data.byteLength > maxQueuedBytes) {
        await new Promise<void>((resolve) => spaceWaiters.push(resolve));
      }
      if (closed || failure !== undefined) return;
      queue.push(data.slice());
      queuedBytes += data.byteLength;
      flush();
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

function validateProcessInput(input: SpritesExecProcessInput): void {
  if (
    typeof input.command !== "string" ||
    input.command.length === 0 ||
    input.command.length > 256 * 1024 ||
    input.command.includes("\u0000") ||
    typeof input.workingDirectory !== "string" ||
    !input.workingDirectory.startsWith("/") ||
    input.workingDirectory.includes("\u0000")
  ) {
    throw new SpritesExecAdapterError("provider_failed", "Sprites command input is invalid.");
  }
  if (input.env && Object.entries(input.env).some(([key, value]) =>
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
    typeof value !== "string" ||
    value.includes("\u0000")
  )) {
    throw new SpritesExecAdapterError("provider_failed", "Sprites process environment is invalid.");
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
    leaseDurationMs > 30_000 ||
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

  function createProcess(
    record: SpritesExecRecord,
    socket: SpritesExecSocket,
    signal?: AbortSignal,
    stdinEnabled = false,
  ): SpritesExecProcess & { ready: Promise<void> } {
    const stdout = createByteChannel();
    const stderr = createByteChannel();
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
    let resolveReady!: () => void;
    let rejectReady!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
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
      await options.connector.kill({
        spriteName: currentRecord.spriteName,
        sessionId: currentRecord.execSessionId,
        signal,
      });
    }

    function settleError(error: unknown): void {
      if (settled) return;
      settled = true;
      stdout.error(error);
      stderr.error(error);
      rejectWait(error);
      closeQuietly(activeSocket);
      activeSocket = undefined;
      if (!readySettled) {
        readySettled = true;
        rejectReady(error);
      }
    }

    let readySettled = false;
    async function handleSocketEvent(event: SpritesExecSocketEventOrClose): Promise<void> {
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
        throw new SocketReconnectSignal();
      }
      if (typeof event.data === "string") {
        throw new SpritesExecAdapterError(
          "provider_failed",
          "Unexpected text message after Sprites session_info.",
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

      const expectedOffset = currentRecord.outputOffset;
      const nextOffset = expectedOffset + frame.data.byteLength;
      if (!Number.isSafeInteger(nextOffset)) {
        throw new SpritesExecAdapterError("provider_failed", "Sprites output offset exceeded safe integer bounds.");
      }
      // Enqueue before committing the offset. A crash in this narrow window
      // can replay a chunk, but committing first could permanently lose it.
      if (frame.type === "stdout") await stdout.push(frame.data);
      else await stderr.push(frame.data);
      const advanced = await options.withTransaction((client) =>
        advanceSpritesExecOutputOffset(client, {
          ...scope,
          owner: options.workerId,
          expectedVersion: currentRecord.version,
          expectedOffset,
          nextOffset,
        }),
      );
      assertUpdated(advanced, "stale_worker", "The Sprites output stream lost its database fencing lease.");
      currentRecord = advanced.record;
    }

    async function pump(): Promise<void> {
      try {
        let reconnectStartedAt: number | null = null;
        while (!settled) {
          const iterator = activeSocket!.events[Symbol.asyncIterator]();
          let reconnect = false;
          while (!settled) {
            const pendingNext = iterator.next();
            let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
            const result = await Promise.race([
              pendingNext.then((value) => ({ kind: "event" as const, value })),
              new Promise<{ kind: "heartbeat" }>((resolve) => {
                heartbeatTimer = setTimeout(() => resolve({ kind: "heartbeat" }), heartbeatIntervalMs);
              }),
            ]);
            if (heartbeatTimer) clearTimeout(heartbeatTimer);
            if (result.kind === "heartbeat") {
              // Keep the same pending iterator read. Concurrent next() calls
              // would violate the async-iterator contract and could drop frames.
              currentRecord = await renew(scope, currentRecord.version);
              while (true) {
                let nextTimer: ReturnType<typeof setTimeout> | undefined;
                const nextResult = await Promise.race([
                  pendingNext.then((value) => ({ kind: "event" as const, value })),
                  new Promise<{ kind: "heartbeat" }>((resolve) => {
                    nextTimer = setTimeout(() => resolve({ kind: "heartbeat" }), heartbeatIntervalMs);
                  }),
                ]);
                if (nextTimer) clearTimeout(nextTimer);
                if (nextResult.kind === "heartbeat") {
                  currentRecord = await renew(scope, currentRecord.version);
                  continue;
                }
                if (nextResult.value.done) {
                  reconnect = true;
                  break;
                }
                const event = nextResult.value.value;
                await handleSocketEvent(event);
                break;
              }
              if (reconnect) break;
              continue;
            }
            if (result.value.done) {
              reconnect = true;
              break;
            }
            const event = result.value.value;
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

            if (typeof event.data === "string") {
              throw new SpritesExecAdapterError(
                "provider_failed",
                "Unexpected text message after Sprites session_info.",
              );
            }
            await handleSocketEvent(event);
          }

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
          currentRecord = await renew(scope, currentRecord.version);
          await delay(250, signal);
          activeSocket = await options.connector.connect({
            spriteName: currentRecord.spriteName,
            sessionId: currentRecord.execSessionId!,
            outputOffset: currentRecord.outputOffset,
            signal,
          });
          const attachedIterator = activeSocket.events[Symbol.asyncIterator]();
          const first = await attachedIterator.next();
          if (first.done || assertSessionInfo(first.value) !== currentRecord.execSessionId) {
            throw new SpritesExecAdapterError(
              "session_info_invalid",
              "Reattached Sprites exec session did not match the durable registry.",
            );
          }
          // Preserve the iterator's first event by wrapping the remaining stream.
          const original = activeSocket;
          activeSocket = {
            ...original,
            events: (async function* () {
              yield first.value;
              while (true) {
                const item = await attachedIterator.next();
                if (item.done) return;
                yield item.value;
              }
            })(),
          };
          reconnectStartedAt = null;
        }
      } catch (error) {
        const outcome = error instanceof SpritesExecAdapterError &&
          error.code === "session_lost" ? "lost" : "failed";
        try {
          if (currentRecord.state === "running") {
            await finish(scope, currentRecord.version, outcome, undefined,
              error instanceof SpritesExecAdapterError ? error.code : "transport_error");
          }
        } catch {
          // Preserve the transport failure; a later reconciler can inspect the lease.
        }
        settleError(error);
      }
    }

    const stdin = stdinEnabled
      ? new WritableStream<Uint8Array>({
          write(chunk) {
            if (!activeSocket || settled) throw new Error("Sprites stdin is not connected.");
            activeSocket.send(encodeSpritesExecStdin(chunk));
          },
          close() {
            if (activeSocket && !settled) activeSocket.send(encodeSpritesExecStdinEof());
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

    void pump().finally(() => {
      signal?.removeEventListener("abort", onAbort);
    });

    return {
      stdout: stdout.stream,
      stderr: stderr.stream,
      ...(stdin ? { stdin } : {}),
      wait: () => wait,
      kill,
      ready,
    };
  }

  return {
    async spawn(input: SpritesExecProcessInput): Promise<SpritesExecProcess> {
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
        const first = await iterator.next();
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
        const { ready: _ready, ...publicProcess } = process;
        return publicProcess;
      } catch (error) {
        closeQuietly(socket);
        await options.withTransaction((client) =>
          finishStartingSpritesExec(client, {
            tenantId: record.tenantId,
            eveSessionId: record.eveSessionId,
            providerProcessId: record.providerProcessId,
            expectedVersion: record.version,
            outcome: "failed",
            errorCode: "spawn_failed",
          }),
        ).catch(() => undefined);
        throw error;
      }
    },

    async resume(input: SpritesExecResumeInput): Promise<SpritesExecProcess> {
      if (input.signal?.aborted) throw input.signal.reason ?? new Error("Operation aborted.");
      const record = await readRecord(input.scope);
      if (!record) throw new SpritesExecAdapterError("not_found", "No durable Sprites exec process exists for this session.");
      if (record.state !== "running" || !record.execSessionId) {
        throw new SpritesExecAdapterError("session_lost", "The durable Sprites exec process is not recoverable.");
      }
      const claimed = await claim(input.scope, record.version);
      const socket = await options.connector.connect({
        spriteName: claimed.spriteName,
        sessionId: claimed.execSessionId!,
        outputOffset: claimed.outputOffset,
        signal: input.signal,
      });
      const iterator = socket.events[Symbol.asyncIterator]();
      const first = await iterator.next();
      if (first.done || assertSessionInfo(first.value) !== claimed.execSessionId) {
        closeQuietly(socket);
        throw new SpritesExecAdapterError("session_info_invalid", "Attached Sprites exec session did not match the durable registry.");
      }
      const wrappedSocket: SpritesExecSocket = {
        send: (data) => socket.send(data),
        close: () => socket.close(),
        events: (async function* () {
          while (true) {
            const item = await iterator.next();
            if (item.done) return;
            yield item.value;
          }
        })(),
      };
      return createProcess(claimed, wrappedSocket, input.signal);
    },
  };
}
