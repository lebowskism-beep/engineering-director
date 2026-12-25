export class SessionRestoreTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionRestoreTimeoutError";
  }
}

/**
 * Bounds UI waiting for an operation that may be backed by native storage or network I/O.
 * The underlying operation is not cancelled; callers must treat a timeout as an unknown
 * outcome and must not infer that stored credentials are absent.
 */
export async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be a positive finite number.");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SessionRestoreTimeoutError(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
