import { defineEval } from "eve/evals";

export default defineEval({
  description: "A deterministic workflow tool executes durable steps and a persisted sleep on the Postgres world.",
  async test(t) {
    const turn = await t.send(
      JSON.stringify({
        tool: "workflow_probe",
        input: { probeId: "ci-postgres-workflow" },
      }),
    );

    turn.expectOk();
    turn.noFailedCalls();
    turn.calledTool("workflow_probe", {
      count: 1,
      output: {
        probeId: "ci-postgres-workflow",
        status: "completed",
      },
      status: "completed",
    });
    turn.messageIncludes("ci-postgres-workflow");
  },
});
