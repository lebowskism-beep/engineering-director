export type SpritesExecOutputFrame =
  | { readonly type: "stdout"; readonly data: Uint8Array }
  | { readonly type: "stderr"; readonly data: Uint8Array }
  | { readonly type: "exit"; readonly exitCode: number };

export interface SpritesExecSessionInfo {
  readonly sessionId: string;
  readonly tty: false;
}

function asBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

/**
 * Parses one complete Sprites 2 binary WebSocket message.
 *
 * WebSocket implementations deliver each binary message after WebSocket-level
 * fragmentation has been reassembled. The first byte is the Sprites exec
 * channel marker; the remaining bytes are opaque process output.
 */
export function decodeSpritesExecFrame(
  input: Uint8Array | ArrayBuffer,
): SpritesExecOutputFrame {
  const bytes = asBytes(input);
  if (bytes.byteLength === 0) {
    throw new Error("Sprites exec frame is empty.");
  }

  const payload = bytes.slice(1);
  switch (bytes[0]) {
    case 1:
      return { type: "stdout", data: payload };
    case 2:
      return { type: "stderr", data: payload };
    case 3:
      if (payload.byteLength !== 1) {
        throw new Error("Sprites exec exit frame must contain exactly one exit-status byte.");
      }
      return { type: "exit", exitCode: payload[0] };
    default:
      throw new Error(`Unsupported inbound Sprites exec frame type: ${bytes[0]}.`);
  }
}

/** Parses the mandatory first text message sent after an exec WebSocket opens. */
export function decodeSpritesExecSessionInfo(input: string): SpritesExecSessionInfo {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    throw new Error("Sprites exec session-info message is not valid JSON.");
  }

  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Reflect.get(value, "type") !== "session_info" ||
    typeof Reflect.get(value, "session_id") !== "string" ||
    Reflect.get(value, "session_id").length === 0 ||
    Reflect.get(value, "tty") !== false
  ) {
    throw new Error("Sprites exec WebSocket did not provide a valid session_info message.");
  }

  return { sessionId: Reflect.get(value, "session_id") as string, tty: false };
}

/** Encodes stdin bytes using the Sprites 2 exec channel marker. */
export function encodeSpritesExecStdin(input: Uint8Array): Uint8Array {
  const frame = new Uint8Array(input.byteLength + 1);
  frame[0] = 0;
  frame.set(input, 1);
  return frame;
}

/** Encodes EOF for a Sprites 2 exec process's stdin channel. */
export function encodeSpritesExecStdinEof(): Uint8Array {
  return Uint8Array.of(4);
}
