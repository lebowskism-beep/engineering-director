# Changelog

## Unreleased
- Added a fixed-host, GET-only GitHub adapter for repository metadata, directory listings, and bounded UTF-8 file reads.
- Added Eve tools for read-only repository inspection, directory exploration, and file reading.
- Added tests for authentication headers, target validation, path traversal, response limits, UTF-8 handling, and permission failures.
- Enabled unauthenticated public-repository inspection; retained optional fine-grained read-only token support for private repositories and higher API rate limits.
- Documented optional token setup and Phase 2 capability limits.

## Phase 1
- Established private repository baseline and recovery anchor.
- Added Eve-based agent foundation with default tools disabled.
- Added deterministic action classification with fail-closed validation.
- Added GitHub repository target validation and structured project planning.
- Added architect and independent QA reviewer agent definitions.
- Added engineering workflow, approval policy, security model, and project documentation.
- Added GitHub Actions CI for typecheck, unit tests, and Eve build.
- Verified Phase 1 CI successfully on the feature branch.

- Defined the Phase 3 controlled-execution design: isolated ephemeral sandbox, deny-all network, no credentials in the VM, bounded commands/output, cleanup, and human-reviewed diffs only. Documentation only; no sandbox tools or external write capabilities are enabled.
