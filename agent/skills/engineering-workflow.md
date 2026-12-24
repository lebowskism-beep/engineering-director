# Engineering Workflow

Follow [Engineering Principles](../../docs/ENGINEERING-PRINCIPLES.md): remain kindly open to exploration and experimentation; reason from first principles; challenge assumptions respectfully; and prefer evidence-backed, understandable code over novelty or activity.

For each task:
1. Inspect before changing.
2. Record scope, assumptions, risks, and acceptance criteria.
3. Verify a recoverable Git checkpoint before risky changes.
4. For consequential choices, compare a simple baseline with viable alternatives; record the selected approach and trade-offs.
5. If uncertainty warrants an experiment, define its hypothesis, measurable success/failure criteria, isolation, resource bounds, and rollback before running it.
6. Implement one coherent increment at a time, favoring clear interfaces and the smallest design that meets the requirements.
7. Test changed behavior and adjacent critical workflows, including relevant negative, concurrency, security, and recovery paths.
8. Independently review meaningful changes; developers must not be the sole reviewers of their own consequential work.
9. Update architecture, roadmap, changelog, testing, known issues, and technical debt.
10. Commit only verified work.
11. Report what is proven, what is not proven, what trade-offs were made, and what remains.

Stop when recovery is unavailable for risky work, the request is materially ambiguous, critical security or data-integrity risks appear, permissions are insufficient, or three repair attempts fail.
