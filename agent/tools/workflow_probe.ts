import { writeFile } from "node:fs/promises";
import { defineDynamic } from "eve";
import { defineWorkflowTool } from "eve/tools";
import { getWorkflowMetadata, sleep } from "eve/workflow";
import { z } from "zod";
import { MOCK_MODELS } from "../lib/mock-model.js";

const workflowProbe = defineWorkflowTool({
  description: "Internal CI probe for durable workflow persistence. Not available in normal deployments.",
  inputSchema: z.object({
    probeId: z.string().min(1).max(64),
    sleepMs: z.number().int().min(0).max(30_000).default(250),
    signalFile: z.literal("/tmp/engineering-director-postgres-restart-probe.json").optional(),
  }),
  async execute({ probeId, sleepMs, signalFile }) {
    "use workflow";

    const { workflowRunId } = getWorkflowMetadata();
    const started = await recordCheckpoint(probeId, workflowRunId, "started");
    await signalProbeStarted(probeId, workflowRunId, signalFile);
    await sleep(sleepMs);
    const completed = await recordCheckpoint(probeId, workflowRunId, "completed");

    return {
      checkpoints: [started, completed],
      probeId,
      status: "completed",
      workflowRunId,
    };
  },
});

async function signalProbeStarted(
  probeId: string,
  workflowRunId: string,
  signalFile?: string,
) {
  "use step";
  if (signalFile) {
    await writeFile(signalFile, JSON.stringify({ probeId, workflowRunId }), {
      encoding: "utf8",
      flag: "w",
    });
  }
}

async function recordCheckpoint(
  probeId: string,
  workflowRunId: string,
  phase: "started" | "completed",
) {
  "use step";
  return {
    phase,
    probeId,
    recordedAt: new Date().toISOString(),
    workflowRunId,
  };
}

export default defineDynamic(() => (MOCK_MODELS ? workflowProbe : null));
