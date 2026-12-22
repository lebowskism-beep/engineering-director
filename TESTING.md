# Testing

## Commands
- `pnpm typecheck`: TypeScript static checks.
- `pnpm test`: deterministic unit tests.
- `pnpm build`: eve agent compilation.
- `pnpm check`: all checks in sequence.

## Planned automated coverage
- Action policy: safe actions, approval-required actions, and destructive actions without verified recovery.
- Repository target parser: canonical GitHub identifiers and rejection of hostile URLs.

## Required before release
- All CI checks pass.
- Review the complete diff.
- Verify no secrets or production credentials are present.
- Verify default agent tools remain disabled until sandbox boundaries are implemented.
- Record checks not performed; never infer success from a successful build alone.
