import { randomUUID } from "node:crypto";
import { WebSocket as UndiciWebSocket } from "undici";
import {
  SpritesExecConnectError,
  type SpritesExecConnector,
  type SpritesExecSocket,
  type SpritesExecSocketClose,
  type SpritesExecSocketEventOrClose,
  type SpritesExecSocketRequest,
} from "./exec-process-adapter.js";

const API_BASE_URL = "https://api.sprites.dev/v1";
const API_VERSION = "2026-12-01";

interface SpritesWebSocketMessageEvent {
  data: string | Uint8Array | ArrayBuffer;
}

interface SpritesWebSocketCloseEvent {
  code: number;
  reason?: string | Uint8Array;
}

interface SpritesWebSocketErrorEvent {
  error?: unknown;
  message?: string;
}

/** Minimal surface implemented by Node WebSocket clients that support custom headers. */
export interface SpritesWebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  binaryType: string;
  addEventListener(
    type: "open",
    listener: () => void,
    options?: { once?: boolean },
  ): void;
  addEventListener(
    type: "message",
    listener: (event: SpritesWebSocketMessageEvent) => void,
  ): void;
  addEventListener(
    type: "close",
    listener: (event: SpritesWebSocketCloseEvent) => void,
    options?: { once?: boolean },
  ): void;
  addEventListener(
    type: "error",
    listener: (event: SpritesWebSocketErrorEvent) => void,
    options?: { once?: boolean },
  ): void;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface SpritesWebSocketFactoryOptions {
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export interface SpritesWebSocketHandle {
  socket: SpritesWebSocketLike;
  /** Resolves only after the HTTP upgrade succeeds; rejects with an optional HTTP status. */
  opened: Promise<void>;
}

/**
 * The factory must use a server-side WebSocket implementation that supports
 * handshake headers. It returns the socket immediately plus an upgrade promise,
 * allowing this connector to subscribe to messages before the server can send
 * its first session_info frame. Browser WebSocket is intentionally unsupported.
 */
export type SpritesWebSocketFactory = (
  url: string,
  options: SpritesWebSocketFactoryOptions,
) => SpritesWebSocketHandle;

export interface SpritesWebSocketConnectorOptions {
  token: string;
  webSocketFactory: SpritesWebSocketFactory;
  fetch?: typeof globalThis.fetch;
}

function mapHttpFailure(status: number, message: string): SpritesExecConnectError {
  if (status === 401 || status === 403) {
    return new SpritesExecConnectError("unauthorized", message);
  }
  if (status === 404) {
    return new SpritesExecConnectError("not_found", message);
  }
  if (status === 400 || status === 426) {
    return new SpritesExecConnectError("rejected", message);
  }
  return new SpritesExecConnectError("transient", message);
}

function mapFactoryFailure(error: unknown): SpritesExecConnectError {
  if (error instanceof SpritesExecConnectError) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return mapHttpFailure(error.status, "Sprites rejected the WebSocket upgrade.");
  }
  // Never propagate a low-level WebSocket error message: it may contain the
  // complete URL, including command arguments and temporary paths.
  return new SpritesExecConnectError("transient", "Sprites WebSocket connection failed.");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function createCommandScript(command: string): Uint8Array {
  // Model-authored code belongs in the HTTPS body, not a query string.
  return new TextEncoder().encode(`#!/bin/bash\nrm -f -- "$0" 2>/dev/null || true\n${command}\n`);
}

function closeReason(value: string | Uint8Array | undefined): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return "";
}

const MAX_QUEUED_OUTPUT_BYTES = 1024 * 1024;
const MAX_SINGLE_OUTPUT_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_STDIN_FRAME_BYTES = 256 * 1024;
const MAX_BUFFERED_STDIN_BYTES = 512 * 1024;

function socketEventSize(event: SpritesExecSocketEventOrClose): number {
  if (event.type !== "message") return 0;
  if (typeof event.data === "string") return new TextEncoder().encode(event.data).byteLength;
  if (event.data instanceof ArrayBuffer) return event.data.byteLength;
  return event.data.byteLength;
}

function createSocketEvents(socket: SpritesWebSocketLike): AsyncIterable<SpritesExecSocketEventOrClose> {
  const queue: Array<{ event: SpritesExecSocketEventOrClose; size: number }> = [];
  const waiters: Array<(value: IteratorResult<SpritesExecSocketEventOrClose>) => void> = [];
  let queuedBytes = 0;
  let ended = false;

  function end(): void {
    ended = true;
    while (waiters.length > 0 && queue.length === 0) {
      waiters.shift()!({ done: true, value: undefined });
    }
  }

  function terminate(code: number, reason: string): void {
    if (ended) return;
    const closeEvent: SpritesExecSocketClose = { type: "close", code, reason };
    const waiter = waiters.shift();
    if (waiter) waiter({ done: false, value: closeEvent });
    else queue.push({ event: closeEvent, size: 0 });
    end();
    try {
      socket.close(code, reason);
    } catch {
      // The socket may already have closed.
    }
  }

  function push(event: SpritesExecSocketEventOrClose): void {
    if (ended) return;
    const waiter = waiters.shift();
    if (waiter) {
      waiter({ done: false, value: event });
      return;
    }
    const size = socketEventSize(event);
    if (size > MAX_SINGLE_OUTPUT_FRAME_BYTES) {
      terminate(1011, "Sprites output frame exceeded the client limit.");
      return;
    }
    if (queue.length > 0 && queuedBytes + size > MAX_QUEUED_OUTPUT_BYTES) {
      // Drop this uncommitted frame and reconnect from the durable byte offset.
      // Sprites will replay it, avoiding unbounded memory growth or data loss.
      terminate(1013, "client_backpressure");
      return;
    }
    queue.push({ event, size });
    queuedBytes += size;
    if (queuedBytes > MAX_QUEUED_OUTPUT_BYTES) {
      // Permit one large frame, then reconnect immediately after it is consumed.
      terminate(1013, "client_backpressure");
    }
  }

  socket.addEventListener("message", (event) => {
    if (
      typeof event.data === "string" ||
      event.data instanceof ArrayBuffer ||
      event.data instanceof Uint8Array
    ) {
      push({ type: "message", data: event.data });
    } else {
      terminate(1011, "Sprites WebSocket returned an unsupported message type.");
    }
  });

  socket.addEventListener("error", () => {
    terminate(1013, "Sprites WebSocket transport error.");
  });

  socket.addEventListener("close", (event) => {
    push({ type: "close", code: event.code, reason: closeReason(event.reason) });
    end();
  });

  return {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<SpritesExecSocketEventOrClose>> {
          if (queue.length > 0) {
            const item = queue.shift()!;
            queuedBytes = Math.max(0, queuedBytes - item.size);
            return { done: false, value: item.event };
          }
          if (ended) return { done: true, value: undefined };
          return new Promise((resolve) => waiters.push(resolve));
        },
      };
    },
  };
}

async function waitForSocketDrain(
  socket: SpritesWebSocketLike,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while ((socket.bufferedAmount ?? 0) > MAX_BUFFERED_STDIN_BYTES) {
    if (signal?.aborted) throw signal.reason ?? new Error("Operation aborted.");
    if (socket.readyState !== 1) {
      throw new SpritesExecConnectError("transient", "Sprites WebSocket closed while sending stdin.");
    }
    if (Date.now() >= deadline) {
      throw new SpritesExecConnectError("transient", "Sprites stdin backpressure deadline expired.");
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  if (signal?.aborted) throw signal.reason ?? new Error("Operation aborted.");
  if (socket.readyState !== 1) {
    throw new SpritesExecConnectError("transient", "Sprites WebSocket is not open.");
  }
}

async function sendSpritesStdin(
  socket: SpritesWebSocketLike,
  data: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  if (data.byteLength === 0) return;
  if (data[0] !== 0 || data.byteLength === 1) {
    await waitForSocketDrain(socket, signal);
    socket.send(data);
    return;
  }
  for (let offset = 1; offset < data.byteLength; offset += MAX_STDIN_FRAME_BYTES) {
    await waitForSocketDrain(socket, signal);
    const payload = data.subarray(offset, Math.min(offset + MAX_STDIN_FRAME_BYTES, data.byteLength));
    const frame = new Uint8Array(payload.byteLength + 1);
    frame[0] = 0;
    frame.set(payload, 1);
    socket.send(frame);
  }
}

function validateRequest(request: SpritesExecSocketRequest): void {
  if (
    !/^ed-[0-9a-f]{40}$/.test(request.spriteName) ||
    (request.sessionId !== undefined &&
      (!request.sessionId || request.sessionId.length > 255 || /[\u0000-\u001f]/.test(request.sessionId))) ||
    (request.outputOffset !== undefined &&
      (!Number.isSafeInteger(request.outputOffset) || request.outputOffset < 0))
  ) {
    throw new SpritesExecConnectError("rejected", "Sprites exec connection identity is invalid.");
  }
  if (request.sessionId === undefined) {
    if (
      typeof request.command !== "string" ||
      request.command.length === 0 ||
      request.command.length > 256 * 1024 ||
      typeof request.workingDirectory !== "string" ||
      !request.workingDirectory.startsWith("/") ||
      request.workingDirectory.length > 4096 ||
      /[\u0000-\u001f]/.test(request.workingDirectory) ||
      request.workingDirectory === "/tmp" ||
      request.workingDirectory.startsWith("/tmp/") ||
      request.workingDirectory === "/var/tmp" ||
      request.workingDirectory.startsWith("/var/tmp/") ||
      request.command.includes("\u0000")
    ) {
      throw new SpritesExecConnectError("rejected", "Sprites exec command request is invalid.");
    }
  }
}

interface HeaderCapableNodeWebSocketConstructor {
  new (
    url: string,
    options: { headers: Record<string, string> },
  ): SpritesWebSocketLike;
}

/**
 * Uses Undici's Node-only WebSocketInit.headers extension. The global browser-
 * compatible WebSocket deliberately does not support custom handshake headers.
 */
export function createNodeSpritesWebSocketFactory(
  WebSocketConstructor?: HeaderCapableNodeWebSocketConstructor,
): SpritesWebSocketFactory {
  const Constructor = WebSocketConstructor ??
    (UndiciWebSocket as unknown as HeaderCapableNodeWebSocketConstructor);

  return (url, options) => {
    let socket: SpritesWebSocketLike;
    try {
      socket = new Constructor(url, { headers: options.headers });
    } catch {
      throw new SpritesExecConnectError("transient", "Unable to create the Sprites WebSocket connection.");
    }

    let settled = false;
    let resolveOpened!: () => void;
    let rejectOpened!: (error: unknown) => void;
    const opened = new Promise<void>((resolve, reject) => {
      resolveOpened = resolve;
      rejectOpened = reject;
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.close();
      rejectOpened(options.signal?.reason ?? new Error("Operation aborted."));
    };

    socket.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveOpened();
    }, { once: true });
    socket.addEventListener("error", () => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.close();
      rejectOpened(new SpritesExecConnectError("transient", "Sprites WebSocket handshake failed."));
    }, { once: true });
    socket.addEventListener("close", () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectOpened(new SpritesExecConnectError("transient", "Sprites WebSocket closed before opening."));
    }, { once: true });
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    if (!settled) {
      timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.close();
        rejectOpened(new SpritesExecConnectError("transient", "Sprites WebSocket handshake timed out."));
      }, 10_000);
    }

    return { socket, opened };
  };
}

export function createSpritesWebSocketConnector(
  options: SpritesWebSocketConnectorOptions,
): SpritesExecConnector {
  const token = options.token.trim();
  if (!token || token.length > 8192) {
    throw new Error("A valid server-side Sprites API token is required.");
  }
  const fetcher = options.fetch ?? globalThis.fetch;

  async function verifyUpgradeAccess(request: SpritesExecSocketRequest): Promise<void> {
    // Verify the Sprite and token without using the session-list endpoint:
    // recently exited sessions can remain attachable for the provider's
    // post-exit retention window even if they no longer appear as open.
    const resourcePath = `sprites/${encodeURIComponent(request.spriteName)}`;
    let response: Response;
    try {
      response = await fetcher(new URL(resourcePath, `${API_BASE_URL}/`), {
        headers: {
          authorization: `Bearer ${token}`,
          "sprites-api-version": API_VERSION,
        },
        ...(request.signal ? { signal: request.signal } : {}),
        redirect: "error",
      });
    } catch (error) {
      if (request.signal?.aborted) {
        const reason = request.signal.reason ?? error;
        if (typeof reason === "object" && reason !== null && "name" in reason && reason.name === "TimeoutError") {
          throw new SpritesExecConnectError("transient", "Sprites access verification timed out.");
        }
        throw reason;
      }
      throw new SpritesExecConnectError("transient", "Unable to verify Sprites WebSocket access.");
    }
    if (!response.ok) {
      await response.text();
      throw mapHttpFailure(response.status, "Sprites rejected the WebSocket access check.");
    }
    await response.text();
  }

  async function connect(request: SpritesExecSocketRequest): Promise<SpritesExecSocket> {
    validateRequest(request);
    if (request.signal?.aborted) {
      throw request.signal.reason ?? new Error("Operation aborted.");
    }
    const connectTimeoutMs = request.connectTimeoutMs ?? 10_000;
    if (!Number.isSafeInteger(connectTimeoutMs) || connectTimeoutMs < 1 || connectTimeoutMs > 10_000) {
      throw new SpritesExecConnectError("rejected", "Sprites connection timeout is invalid.");
    }
    const defaultTimeout = AbortSignal.timeout(connectTimeoutMs);
    const signal = request.signal
      ? AbortSignal.any([request.signal, defaultTimeout])
      : defaultTimeout;
    const connectedRequest = { ...request, signal };
    if (request.sessionId === undefined && Object.keys(request.env ?? {}).length > 0) {
      throw new SpritesExecConnectError(
        "rejected",
        "Sprites environment forwarding is disabled until a separate secret-delivery contract is implemented.",
      );
    }
    try {
      await verifyUpgradeAccess(connectedRequest);
    } catch (error) {
      if (
        request.sessionId === undefined &&
        error instanceof SpritesExecConnectError &&
        error.kind === "transient"
      ) {
        throw new SpritesExecConnectError("rejected", "Sprites access preflight failed before command start.");
      }
      throw error;
    }

    const path = request.sessionId === undefined
      ? `sprites/${encodeURIComponent(request.spriteName)}/exec`
      : `sprites/${encodeURIComponent(request.spriteName)}/exec/${encodeURIComponent(request.sessionId)}`;
    const url = new URL(path, `${API_BASE_URL}/`);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("stdin", "true");
    url.searchParams.set("detachable", "true");
    url.searchParams.set("tty", "false");
    if (request.sessionId === undefined) {
      const scriptName = `.ed-exec-${randomUUID()}.sh`;
      const scriptBytes = createCommandScript(request.command!);
      const writeUrl = new URL(
        `sprites/${encodeURIComponent(request.spriteName)}/fs/write`,
        `${API_BASE_URL}/`,
      );
      writeUrl.searchParams.set("path", scriptName);
      writeUrl.searchParams.set("workingDir", request.workingDirectory!);
      writeUrl.searchParams.set("mode", "0644");
      writeUrl.searchParams.set("mkdirParents", "false");
      const scriptBody = new ArrayBuffer(scriptBytes.byteLength);
      new Uint8Array(scriptBody).set(scriptBytes);
      let writeResponse: Response;
      try {
        writeResponse = await fetcher(writeUrl, {
          method: "PUT",
          headers: {
            authorization: `Bearer ${token}`,
            "sprites-api-version": API_VERSION,
            "content-type": "application/octet-stream",
          },
          body: scriptBody,
          signal: connectedRequest.signal,
          redirect: "error",
        });
      } catch {
        throw new SpritesExecConnectError("rejected", "Unable to stage the command script before process start.");
      }
      if (!writeResponse.ok) {
        await writeResponse.text();
        throw new SpritesExecConnectError("rejected", "Sprites rejected command-script staging.");
      }
      let writeResult: unknown;
      try {
        writeResult = await writeResponse.json();
      } catch {
        throw new SpritesExecConnectError("rejected", "Sprites returned an invalid command-script write result.");
      }
      if (
        typeof writeResult !== "object" ||
        writeResult === null ||
        !("size" in writeResult) ||
        writeResult.size !== scriptBytes.byteLength
      ) {
        throw new SpritesExecConnectError("rejected", "Sprites did not confirm the complete command-script write.");
      }

      // Only a random path and a fixed wrapper are exposed in the WebSocket URL.
      url.searchParams.set("path", "/bin/bash");
      url.searchParams.append("cmd", "/bin/bash");
      url.searchParams.append("cmd", "-lc");
      const scriptPath = `${request.workingDirectory!.replace(/\/+$/, "")}/${scriptName}`;
      url.searchParams.append("cmd", `exec /bin/bash -- ${shellQuote(scriptPath)}`);
      url.searchParams.set("dir", request.workingDirectory!);
    } else if (request.outputOffset !== undefined) {
      url.searchParams.set("output_offset", String(request.outputOffset));
    }

    let handle: SpritesWebSocketHandle;
    try {
      // The factory returns the socket synchronously plus a separate upgrade
      // promise, so we can subscribe before the first server frame arrives.
      handle = options.webSocketFactory(url.toString(), {
        headers: {
          authorization: `Bearer ${token}`,
          "sprites-api-version": API_VERSION,
        },
        signal: connectedRequest.signal,
      });
    } catch (error) {
      throw mapFactoryFailure(error);
    }

    const socket = handle.socket;
    socket.binaryType = "arraybuffer";
    // Subscribe before waiting for the upgrade. Sprites sends session_info as
    // its first server frame, and that frame must never be lost in a race.
    const events = createSocketEvents(socket);
    try {
      if (request.signal?.aborted) throw request.signal.reason ?? new Error("Operation aborted.");
      await handle.opened;
    } catch (error) {
      socket.close();
      if (request.signal?.aborted) {
        throw request.signal.reason ?? new Error("Operation aborted.");
      }
      throw mapFactoryFailure(error);
    }
    if (socket.readyState !== 1) {
      socket.close();
      throw new SpritesExecConnectError("transient", "Sprites WebSocket closed during the upgrade.");
    }
    if (request.signal?.aborted) {
      socket.close();
      throw request.signal.reason ?? new Error("Operation aborted.");
    }
    return {
      events,
      async send(data) {
        await sendSpritesStdin(socket, data, request.signal);
      },
      close() {
        if (socket.readyState === 0 || socket.readyState === 1) socket.close();
      },
    };
  }

  async function kill(input: {
    spriteName: string;
    sessionId: string;
  }): Promise<void> {
    if (
      !/^ed-[0-9a-f]{40}$/.test(input.spriteName) ||
      !input.sessionId ||
      input.sessionId.length > 255
    ) {
      throw new SpritesExecConnectError("rejected", "Sprites kill identity is invalid.");
    }
    const response = await fetcher(
      `${API_BASE_URL}/sprites/${encodeURIComponent(input.spriteName)}/exec/${encodeURIComponent(input.sessionId)}/kill`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "sprites-api-version": API_VERSION,
          "content-type": "application/json",
        },
        body: JSON.stringify({ signal: "TERM" }),
        // Termination is a cleanup action and must not inherit the caller's
        // already-aborted execution signal.
        signal: AbortSignal.timeout(8_000),
        redirect: "error",
      },
    );
    if (response.ok || response.status === 404) {
      await response.text();
      return;
    }
    throw mapHttpFailure(response.status, "Sprites rejected the remote process cancellation request.");
  }

  return { connect, kill };
}
