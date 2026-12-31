# Engineering Workflow

For each task:
1. Inspect before changing.
2. Record scope, assumptions, risks, and acceptance criteria.
3. Verify a recoverable Git checkpoint before risky changes.
4. Implement one coherent increment at a time.
5. Test changed behavior and adjacent critical workflows.
6. Obtain independent architecture or QA review when warranted.
7. Update architecture, roadmap, changelog, testing, known issues, and technical debt.
8. Commit only verified work.
9. Report what is proven, what is not proven, and what remains.

Stop when recovery is unavailable for risky work, the request is materially ambiguous, critical security or data-integrity risks appear, permissions are insufficient, or three repair attempts fail.
