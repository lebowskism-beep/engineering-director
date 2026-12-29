import { defineTool, toolOutput, toolOutputPart } from "eve/tools";
import { z } from "zod";
import { getHobbyExecutionProvider } from "../../src/sandbox/execution-provider.js";
import { runBobModelInIsolatedSandbox } from "../../src/sandbox/isolated-bob.js";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { requireCallerWorkspaceRepository } from "../lib/workspace-operation.js";

export default defineTool({
  description: "Create a procedural 3D model with Bob, validate its mesh diagnostics, render a preview, and return the editable Bob script plus GLB and PNG artifacts. Use for 3D objects, product models, props, architecture, game assets, and printable geometry. Bob scripts run in a fresh one-vCPU, 2-GB Firecracker microVM with network denied, no credentials, a 100-KB script limit, and a 120-second session cap. This tool uses only the connected Vercel Hobby team's included sandbox allowance; if the free quota is exhausted, Vercel pauses creation rather than charging overage. Print-ready requests should set requireWatertight=true. This is procedural modeling, not freeform sculpting.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    script: z.string().min(1).max(100_000),
    requireWatertight: z.boolean().default(false),
  }),
  async execute({ repository, script, requireWatertight }, ctx) {
    const canonicalRepository = workspaceFilePath(repository, "README.md").repository;
    await requireCallerWorkspaceRepository(ctx, canonicalRepository);
    const provider = getHobbyExecutionProvider();
    return runBobModelInIsolatedSandbox(
      { script, requireWatertight },
      { createSandbox: (options) => provider.create(options) },
      ctx.abortSignal,
    );
  },
  toModelOutput(output) {
    const partSummaries = Object.entries(output.diagnostics.parts).map(([name, part]) => {
      const box = part.bbox_min && part.bbox_max
        ? ` bbox=${JSON.stringify(part.bbox_min)}..${JSON.stringify(part.bbox_max)}`
        : "";
      return `- ${name}: faces=${part.faces ?? "unknown"} watertight=${part.watertight === true ? "yes" : part.watertight === false ? "no" : "unknown"} volume=${part.volume ?? "unknown"}${box}`;
    });
    const summary = [
      `Bob ${output.bobVersion} result: ${output.status}.`,
      `Source commit: ${output.sourceCommit}`,
      `Binary SHA-256: ${output.binarySha256}`,
      ...partSummaries,
      ...output.diagnostics.warnings.map((warning) => `warning: ${warning}`),
      output.glb
        ? `GLB: ${output.glb.filename}, ${output.glb.bytes} bytes, SHA-256 ${output.glb.sha256}, ${output.glb.meshes} meshes, ${output.glb.nodes} nodes.`
        : "No GLB was delivered because the requested geometry validation failed.",
      output.preview
        ? `Preview: ${output.preview.filename}, ${output.preview.width}x${output.preview.height}, ${output.preview.bytes} bytes, SHA-256 ${output.preview.sha256}.`
        : "No preview was generated.",
      "The .pipe source is attached for later revision.",
    ];
    const parts = [
      toolOutputPart.text(summary.join("\n")),
      toolOutputPart.file(
        Buffer.from(output.script, "utf8").toString("base64"),
        { filename: "model.pipe", mediaType: "text/plain" },
      ),
      ...(output.glb
        ? [toolOutputPart.file(output.glb.base64, { filename: output.glb.filename, mediaType: output.glb.mediaType })]
        : []),
      ...(output.preview
        ? [toolOutputPart.file(output.preview.base64, { filename: output.preview.filename, mediaType: output.preview.mediaType })]
        : []),
    ];
    return toolOutput.content(parts);
  },
});
