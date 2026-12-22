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
  }),
  async execute({ probeId, sleepMs }) {
    "use workflow";

    const { workflowRunId } = getWorkflowMetadata();
    const started = await recordCheckpoint(probeId, workflowRunId, "started");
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
