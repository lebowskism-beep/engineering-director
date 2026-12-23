import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import {
  createNodeSpritesWebSocketFactory,
  createSpritesWebSocketConnector,
  type SpritesWebSocketLike,
} from "./websocket-connector.js";

function fakeFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (init?.method === "PUT") {
      const bytes = init.body as Uint8Array;
      return new Response(JSON.stringify({
        mode: "0644",
        path: url.searchParams.get("path"),
        size: bytes.byteLength,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ name: "test-sprite" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

function fakeSocket() {
  const listeners = new Map<string, (event?: unknown) => void>();
  const socket = {
    readyState: 1,
    binaryType: "blob",
    addEventListener: vi.fn((type: string, listener: (event?: unknown) => void) => {
      listeners.set(type, listener);
    }),
    send: vi.fn(),
    close: vi.fn(),
  } as unknown as SpritesWebSocketLike;
  return { socket, listeners };
}

describe("Sprites authenticated WebSocket connector", () => {
  it("builds a versioned non-TTY exec request with bearer authentication", async () => {
    const fake = fakeSocket();
    const webSocketFactory = vi.fn((_url: string, _options: { headers: Record<string, string> }) => ({ socket: fake.socket, opened: Promise.resolve() }));
    const fetcher = fakeFetch();
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory,
      fetch: fetcher,
    });

    await connector.connect({
      spriteName: `ed-${"a".repeat(40)}`,
      command: "npm test",
      workingDirectory: "/workspace",
    });

    const [rawUrl, options] = webSocketFactory.mock.calls[0]!;
    const url = new URL(rawUrl);
    expect(url.protocol).toBe("wss:");
    expect(url.pathname).toBe(`/v1/sprites/ed-${"a".repeat(40)}/exec`);
    expect(url.searchParams.getAll("cmd").slice(0, 2)).toEqual(["/bin/bash", "-lc"]);
    expect(url.searchParams.getAll("cmd")[2]).toMatch(/^exec \/bin\/bash -- '\/workspace\/\.ed-exec-[0-9a-f-]+\.sh'$/);
    expect(url.searchParams.getAll("cmd")[2]).not.toContain("npm test");
    expect(url.searchParams.get("path")).toBe("/bin/bash");
    expect(url.searchParams.get("dir")).toBe("/workspace");
    expect(url.searchParams.get("tty")).toBe("false");
    expect(url.searchParams.get("stdin")).toBe("true");
    expect(url.searchParams.get("detachable")).toBe("true");
    const write = fetcher.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(write).toBeDefined();
    expect(new TextDecoder().decode(write?.[1]?.body as Uint8Array)).toContain("npm test");
    expect(new TextDecoder().decode(write?.[1]?.body as Uint8Array)).toContain('rm -f -- "$0"');
    expect(options.headers).toEqual({
      authorization: "Bearer server-secret",
      "sprites-api-version": "2026-12-01",
    });
    expect(fake.socket.binaryType).toBe("arraybuffer");
  });

  it("rejects environment forwarding until a dedicated secret-delivery contract exists", async () => {
    const fake = fakeSocket();
    const webSocketFactory = vi.fn((_url: string, _options: { headers: Record<string, string> }) => ({ socket: fake.socket, opened: Promise.resolve() }));
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory,
    });

    await expect(connector.connect({
      spriteName: `ed-${"a".repeat(40)}`,
      command: "npm test",
      workingDirectory: "/workspace",
      env: { API_TOKEN: "do-not-log-this" },
    })).rejects.toMatchObject({ kind: "rejected" });
    expect(webSocketFactory).not.toHaveBeenCalled();
  });

  it("attaches by durable session ID and exact committed output offset", async () => {
    const fake = fakeSocket();
    const webSocketFactory = vi.fn((_url: string, _options: { headers: Record<string, string> }) => ({ socket: fake.socket, opened: Promise.resolve() }));
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory,
      fetch: fakeFetch(),
    });

    await connector.connect({
      spriteName: `ed-${"b".repeat(40)}`,
      sessionId: "remote-exec-42",
      outputOffset: 8192,
    });

    const [rawUrl] = webSocketFactory.mock.calls[0]!;
    const url = new URL(rawUrl);
    expect(url.pathname).toBe("/v1/sprites/ed-" + "b".repeat(40) + "/exec/remote-exec-42");
    expect(url.searchParams.get("output_offset")).toBe("8192");
    expect(url.searchParams.get("stdin")).toBe("true");
    expect(url.searchParams.get("detachable")).toBe("true");
    expect(url.searchParams.has("cmd")).toBe(false);
  });

  it("maps missing sessions and expired credentials to typed connector failures", async () => {
    const missing = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory: vi.fn(() => {
        throw Object.assign(new Error("not found"), { status: 404 });
      }),
      fetch: fakeFetch(),
    });
    await expect(missing.connect({
      spriteName: `ed-${"c".repeat(40)}`,
      sessionId: "missing-session",
    })).rejects.toMatchObject({ kind: "not_found" });

    const unauthorized = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory: vi.fn(() => {
        throw Object.assign(new Error("unauthorized"), { status: 401 });
      }),
      fetch: fakeFetch(),
    });
    await expect(unauthorized.connect({
      spriteName: `ed-${"c".repeat(40)}`,
      sessionId: "remote-exec",
    })).rejects.toMatchObject({ kind: "unauthorized" });
  });

  it("treats an already-missing remote process as successfully cancelled", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }));
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory: vi.fn(() => { const fake = fakeSocket(); return { socket: fake.socket, opened: Promise.resolve() }; }),
      fetch: fetcher,
    });

    await expect(connector.kill({
      spriteName: `ed-${"d".repeat(40)}`,
      sessionId: "remote-exec-9",
    })).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.sprites.dev/v1/sprites/ed-" + "d".repeat(40) + "/exec/remote-exec-9/kill",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("captures an immediate first frame from a synchronous Node WebSocket factory", async () => {
    const fake = fakeSocket();
    const webSocketFactory = vi.fn((_url: string, _options: { headers: Record<string, string>; signal?: AbortSignal }) => {
      queueMicrotask(() => fake.listeners.get("message")?.({
        data: JSON.stringify({ type: "session_info", session_id: "immediate-frame", tty: false }),
      }));
      return { socket: fake.socket, opened: Promise.resolve() };
    });
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory,
      fetch: fakeFetch(),
    });

    const connected = await connector.connect({
      spriteName: `ed-${"f".repeat(40)}`,
      command: "true",
      workingDirectory: "/workspace",
    });
    const iterator = connected.events[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({
      done: false,
      value: {
        type: "message",
        data: JSON.stringify({ type: "session_info", session_id: "immediate-frame", tty: false }),
      },
    });
  });

  it("buffers session_info frames received before the upgrade promise resolves", async () => {
    const fake = fakeSocket();
    const mutableSocket = fake.socket as unknown as { readyState: number };
    mutableSocket.readyState = 0;
    let resolveUpgrade!: () => void;
    const opened = new Promise<void>((resolve) => { resolveUpgrade = resolve; });
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory: vi.fn(() => ({ socket: fake.socket, opened })),
      fetch: fakeFetch(),
    });

    const connecting = connector.connect({
      spriteName: `ed-${"e".repeat(40)}`,
      command: "true",
      workingDirectory: "/workspace",
    });
    await vi.waitFor(() => expect(fake.listeners.has("message")).toBe(true));
    fake.listeners.get("message")?.({
      data: JSON.stringify({ type: "session_info", session_id: "early-frame", tty: false }),
    });
    mutableSocket.readyState = 1;
    resolveUpgrade();

    const connected = await connecting;
    const iterator = connected.events[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({
      done: false,
      value: {
        type: "message",
        data: JSON.stringify({ type: "session_info", session_id: "early-frame", tty: false }),
      },
    });
  });

  it("uses Undici's Node-only handshake headers and waits for the socket to open", async () => {
    const fake = fakeSocket();
    const constructor = vi.fn(function (
      _url: string,
      _options: { headers: Record<string, string> },
    ) {
      return fake.socket;
    });
    const factory = createNodeSpritesWebSocketFactory(
      constructor as unknown as NonNullable<Parameters<typeof createNodeSpritesWebSocketFactory>[0]>,
    );

    const handle = await factory("wss://api.sprites.dev/v1/sprites/test/exec", {
      headers: { authorization: "Bearer server-secret" },
    });
    expect(constructor).toHaveBeenCalledWith(
      "wss://api.sprites.dev/v1/sprites/test/exec",
      { headers: { authorization: "Bearer server-secret" } },
    );
    fake.listeners.get("open")?.();
    await expect(handle.opened).resolves.toBeUndefined();
  });


  it("bounds queued output and requests a replayable reconnect under backpressure", async () => {
    const fake = fakeSocket();
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory: vi.fn(() => ({ socket: fake.socket, opened: Promise.resolve() })),
      fetch: fakeFetch(),
    });
    const connected = await connector.connect({
      spriteName: `ed-${"f".repeat(40)}`,
      command: "true",
      workingDirectory: "/workspace",
    });
    const first = new Uint8Array(700 * 1024);
    first[0] = 1;
    const second = new Uint8Array(700 * 1024);
    second[0] = 1;
    fake.listeners.get("message")?.({ data: first });
    fake.listeners.get("message")?.({ data: second });

    const iterator = connected.events[Symbol.asyncIterator]();
    const queued = await iterator.next();
    const reconnect = await iterator.next();
    expect(queued.value).toMatchObject({ type: "message" });
    expect(reconnect.value).toMatchObject({
      type: "close",
      code: 1013,
      reason: "client_backpressure",
    });
    expect(fake.socket.close).toHaveBeenCalledWith(1013, "client_backpressure");
  });

  it("splits large stdin writes into bounded frames and waits for socket drain", async () => {
    const fake = fakeSocket();
    let bufferedAmount = 600 * 1024;
    Object.defineProperty(fake.socket, "bufferedAmount", {
      get: () => bufferedAmount,
    });
    const connector = createSpritesWebSocketConnector({
      token: "server-secret",
      webSocketFactory: vi.fn(() => ({ socket: fake.socket, opened: Promise.resolve() })),
      fetch: fakeFetch(),
    });
    const connected = await connector.connect({
      spriteName: `ed-${"9".repeat(40)}`,
      command: "true",
      workingDirectory: "/workspace",
    });
    const payload = new Uint8Array(300 * 1024);
    payload.fill(7);
    const encoded = new Uint8Array(payload.byteLength + 1);
    encoded[0] = 0;
    encoded.set(payload, 1);
    const sending = connected.send(encoded);
    setTimeout(() => { bufferedAmount = 0; }, 10);
    await sending;

    const frames = (fake.socket.send as ReturnType<typeof vi.fn>).mock.calls.map(
      ([frame]) => frame as Uint8Array,
    );
    expect(frames).toHaveLength(2);
    expect(frames[0]?.byteLength).toBe(256 * 1024 + 1);
    expect(frames[1]?.byteLength).toBe(44 * 1024 + 1);
    expect(frames.every((frame) => frame[0] === 0)).toBe(true);
    const actual = Buffer.concat(frames.map((frame) => Buffer.from(frame.subarray(1))));
    expect(actual).toEqual(Buffer.from(payload));
  });

});