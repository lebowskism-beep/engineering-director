# Approval Policy

## Autonomous (once the relevant boundary is implemented)
Read-only inspection, planning, documentation, isolated test execution, and branch-scoped source edits.

## Explicit approval required
- Production deployment or production configuration changes.
- Destructive file, repository, infrastructure, or data operations.
- Irreversible or high-impact database migrations.
- External spending, paid resource creation, or quota upgrades.
- Credential creation, rotation, disclosure, or permission changes.
- Export or external disclosure of sensitive information.

## Blocked until recovery exists
Irreversible operations must not proceed unless a recovery path is verified. Human approval does not override this prerequisite.

## Approval record
Every request must show exact action, target, scope, impact, cost, recovery plan, and expiration. Approval is bound to exact parameters and cannot be reused for materially different actions.
