# Testing

## Commands
- `pnpm typecheck`: TypeScript static checks.
- `pnpm test`: deterministic unit tests.
- `pnpm build`: eve agent compilation.
- `pnpm check`: all checks in sequence.

## Automated coverage
- Action policy: routine reads, production approval, destructive recovery gate, external spending, missing targets, and invalid cost estimates.
- Repository target parser: canonical GitHub identifiers, hostile hosts, nested paths, embedded credentials, and empty targets.
- Project planning: phased plan generation, canonical repository normalization, invalid repository rejection, and required input validation.

## CI evidence
The latest verified GitHub Actions run for the Phase 1 implementation completed successfully:
- Dependency installation: passed.
- TypeScript typecheck: passed.
- Unit tests: passed.
- Eve agent build: passed.

Run URL: https://github.com/lebowskism-beep/engineering-director/actions/runs/51079994446

## Required before release
- Review the complete diff.
- Verify no secrets or production credentials are present.
- Verify default agent tools remain disabled until sandbox boundaries are implemented.
- Record checks not performed; never infer success from a successful build alone.
