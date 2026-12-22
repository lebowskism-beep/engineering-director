import { defineEval } from "eve/evals";

export default defineEval({
  description: "An unfinished Postgres-backed workflow resumes after the Eve/Next process is restarted.",
  async test(t) {
    const session = await t.session();
    const live = await session.start(
      JSON.stringify({
        tool: "workflow_probe",
        input: {
          probeId: "ci-postgres-restart",
          sleepMs: 20_000,
          signalFile: "/tmp/engineering-director-postgres-restart-probe.json",
        },
      }),
    );

    t.log("POSTGRES_RESTART_PROBE_ACCEPTED");
    const turn = await live.result();

    turn.expectOk();
    turn.noFailedCalls();
    turn.calledTool("workflow_probe", {
      count: 1,
      output: {
        probeId: "ci-postgres-restart",
        status: "completed",
      },
      status: "completed",
    });
    turn.messageIncludes("ci-postgres-restart");
  },
});
