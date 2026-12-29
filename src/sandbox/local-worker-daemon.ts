import type { LocalWorkerJob, LocalWorkerResult } from "./local-worker-protocol.js";
import { LocalWorkerHttpClient, LocalWorkerHttpError } from "./local-worker-client.js";
import {
  runLocalWorkerNodeTests,
  type LocalWorkerOciTestResult,
} from "./local-worker-oci-runner.js";

export type LocalWorkerJobExecution =
  | { kind: "idle" }
  | { kind: "accepted"; resultId: string }
  | { kind: "lease-lost" }
  | { kind: "stopped" };

export interface LocalWorkerDaemonOptions {
  client: LocalWorkerHttpClient;
  signal: AbortSignal;
  pollIntervalMs?: number;
  onEvent?: (event: {
    type: "heartbeat" | "idle" | "claimed" | "result" | "lease_lost" | "stopped" | "retrying";
    retryInMs?: number;
    jobId?: string;
    resultId?: string;
  }) => void;
  execute?: typeof runLocalWorkerNodeTests;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

function waitFor(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolveWait) => {
    const timer = setTimeout(finish, milliseconds);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolveWait();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

function makeResult(job: LocalWorkerJob, result: LocalWorkerOciTestResult): LocalWorkerResult {
  return {
    protocolVersion: 1,
    jobId: job.jobId,
    attemptId: job.attemptId,
    workerId: job.workerId,
    fencingToken: job.fencingToken,
    capability: job.capability,
    status: result.status,
    exitCode: result.exitCode,
    snapshotSha256: job.snapshotSha256,
    durationMs: Math.min(job.maxRuntimeMs, Math.max(0, Math.floor(result.durationMs))),
    runtimeId: result.runtimeId,
    stdout: result.stdout,
    stderr: result.stderr,
    artifacts: [],
  };
}

/**
 * Executes one server-authorized job. Lease renewal starts before snapshot
 * transfer and continues through execution. Losing the lease aborts local
 * work and prevents submission of stale evidence.
 */
export async function executeClaimedLocalWorkerJob(
  client: LocalWorkerHttpClient,
  job: LocalWorkerJob,
  dependencies: {
    execute?: typeof runLocalWorkerNodeTests;
    renewEveryMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<LocalWorkerJobExecution> {
  const controller = new AbortController();
  let leaseLost = false;
  let stopped = false;
  let renewalStopped = false;
  const onExternalAbort = () => {
    stopped = true;
    controller.abort();
  };
  if (dependencies.signal?.aborted) onExternalAbort();
  else dependencies.signal?.addEventListener("abort", onExternalAbort, { once: true });
  let renewalInFlight: Promise<void> | null = null;
  let submittingResult = false;
  const renew = async () => {
    if (leaseLost || renewalStopped || controller.signal.aborted || renewalInFlight) return;
    renewalInFlight = client.renewLease(job, controller.signal).then((state) => {
      if (!state.renewed) {
        if (submittingResult) {
          // A terminal job can make renewal report stale after a committed
          // result whose acknowledgement was lost. Stop renewing but permit
          // the exact idempotent result replay to recover its original ID.
          renewalStopped = true;
        } else {
          leaseLost = true;
          controller.abort();
        }
      }
    }).catch(() => {
      if (submittingResult) {
        renewalStopped = true;
      } else if (!controller.signal.aborted) {
        leaseLost = true;
        controller.abort();
      }
    }).finally(() => {
      renewalInFlight = null;
    });
    await renewalInFlight;
  };
  const timer = setInterval(() => { void renew(); }, dependencies.renewEveryMs ?? job.heartbeatIntervalMs);
  let result: LocalWorkerOciTestResult;
  let acceptedResultId: string | null = null;
  try {
    const snapshot = await client.downloadSnapshot(job, controller.signal);
    if (stopped) return { kind: "stopped" };
    if (leaseLost || controller.signal.aborted) return { kind: "lease-lost" };
    result = await (dependencies.execute ?? runLocalWorkerNodeTests)({
      archive: snapshot.archive,
      expectedArchiveSha256: job.snapshotSha256,
      expectedManifestSha256: snapshot.manifestSha256,
      expectedRepository: snapshot.repository,
      signal: controller.signal,
    });
    // Keep lease renewal active until the server acknowledges the result.
    // An acknowledgement may be lost after commit; the server accepts only
    // an exact digest-matching replay and returns the original result ID.
    submittingResult = true;
    acceptedResultId = await submitWorkerResultWithRetry(
      client,
      makeResult(job, result),
      controller.signal,
    );
  } catch (error) {
    if (stopped) return { kind: "stopped" };
    if (leaseLost || controller.signal.aborted) return { kind: "lease-lost" };
    // Transport/API failures are not evidence that the job itself is blocked.
    // Let the daemon's retry policy handle transient failures; fail closed on
    // non-retryable HTTP errors instead of recording a false terminal result.
    if (error instanceof LocalWorkerHttpError && error.status === 409) return { kind: "lease-lost" };
    if (error instanceof LocalWorkerHttpError || error instanceof TypeError) throw error;
    result = {
      status: "blocked",
      exitCode: null,
      durationMs: 0,
      runtimeId: "apprentice-worker:snapshot-transfer",
      stdout: "",
      stderr: "The committed snapshot could not be safely transferred or verified.",
    };
  } finally {
    clearInterval(timer);
    if (renewalInFlight) await renewalInFlight;
    dependencies.signal?.removeEventListener("abort", onExternalAbort);
  }

  if (stopped) return { kind: "stopped" };
  // A renewal can race with a result transaction that already committed but
  // whose HTTP acknowledgement was lost. An idempotent result replay is
  // stronger evidence than the now-terminal lease state.
  if (acceptedResultId) return { kind: "accepted", resultId: acceptedResultId };
  if (leaseLost || controller.signal.aborted) return { kind: "lease-lost" };
  throw new Error("Worker result was not acknowledged.");
  return { kind: "accepted", resultId: acceptedResultId };
}

/**
 * Runs only when explicitly invoked by the local operator. It never starts
 * itself on boot, creates jobs, or widens the paired worker capability.
 */
function isRetryableWorkerTransportError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!(error instanceof LocalWorkerHttpError)) return false;
  return [408, 425, 429, 500, 502, 503, 504].includes(error.status);
}

async function submitWorkerResultWithRetry(
  client: LocalWorkerHttpClient,
  result: LocalWorkerResult,
  signal: AbortSignal,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (signal.aborted) throw new Error("Worker result submission was aborted.");
    try {
      return await client.submitResult(result, signal);
    } catch (error) {
      if (signal.aborted || !isRetryableWorkerTransportError(error) || attempt === 5) throw error;
      lastError = error;
      await waitFor(Math.min(1_000 * (2 ** attempt), 16_000), signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Worker result acknowledgement failed.");
}

export async function runLocalWorkerDaemon(options: LocalWorkerDaemonOptions): Promise<void> {
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1_000 || pollIntervalMs > 30_000) {
    throw new Error("Local worker poll interval is outside the supported range.");
  }
  const wait = options.wait ?? waitFor;
  let consecutiveTransportFailures = 0;
  while (!options.signal.aborted) {
    try {
      await options.client.heartbeat(options.signal);
      options.onEvent?.({ type: "heartbeat" });
      const job = await options.client.claim(options.signal);
      if (!job) {
        consecutiveTransportFailures = 0;
        options.onEvent?.({ type: "idle" });
        await wait(pollIntervalMs, options.signal);
        continue;
      }
      options.onEvent?.({ type: "claimed", jobId: job.jobId });
      const outcome = await executeClaimedLocalWorkerJob(options.client, job, {
        execute: options.execute,
        signal: options.signal,
      });
      if (outcome.kind === "accepted") {
        options.onEvent?.({ type: "result", jobId: job.jobId, resultId: outcome.resultId });
      } else if (outcome.kind === "lease-lost") {
        options.onEvent?.({ type: "lease_lost", jobId: job.jobId });
      } else if (outcome.kind === "stopped") {
        options.onEvent?.({ type: "stopped", jobId: job.jobId });
      }
      consecutiveTransportFailures = 0;
    } catch (error) {
      if (options.signal.aborted) break;
      if (!isRetryableWorkerTransportError(error)) throw error;
      consecutiveTransportFailures += 1;
      const retryInMs = Math.min(1_000 * (2 ** Math.min(consecutiveTransportFailures - 1, 5)), 30_000);
      options.onEvent?.({ type: "retrying", retryInMs });
      await wait(retryInMs, options.signal);
    }
  }
}
