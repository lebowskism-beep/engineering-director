# Roadmap

## Phase 0: repository baseline
- [x] Confirm repository was empty.
- [x] Establish first recoverable Git commit.
- [x] Create isolated feature branch.

## Phase 1: safe agent foundation
- [x] Eve agent definition and operating instructions.
- [x] Deterministic action classification.
- [x] Repository target validation.
- [x] Structured planning tool.
- [x] Architect and QA reviewer subagents.
- [x] Project documentation and CI workflow.
- [x] Verify dependency installation, typecheck, unit tests, and Eve build.

## Phase 2: read-only project inspection
- [x] Add a fixed-host, GET-only GitHub API adapter.
- [x] Inspect repository metadata.
- [x] List repository directory entries with a bounded result.
- [x] Read bounded UTF-8 text files.
- [x] Validate repository targets, paths, refs, permissions, and response sizes.
- [ ] Configure and verify a fine-grained read-only GitHub token in the runtime.
- [ ] Verify live private-repository inspection in an Eve session.
- [ ] Generate architecture inventory and risk report from inspected evidence.

## Phase 3: controlled implementation
- [ ] Provision isolated execution sandbox.
- [ ] Add scoped file read/write and terminal tools.
- [ ] Require branch-scoped changes and verified checkpoints.
- [ ] Add diff review, test evidence, and regression tracking.

## Phase 4: approvals and durable delivery
- [ ] Add durable approval workflow and audit trail.
- [ ] Add specialist review orchestration and bounded retries.
- [ ] Add release readiness checks.
- [ ] Add deployment tools behind explicit human approval.
- [ ] Add evaluations for security, recovery, quality, and interruption handling.

## Release policy
No production deployment is configured or permitted by default. A human must explicitly authorize any production release.
