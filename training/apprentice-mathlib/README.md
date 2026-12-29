# Apprentice Mathlib Training

This directory contains the operator workflow and a reproducible Lean grading harness. It is isolated from application runtime code and does not change provider routing, production behavior, deployment configuration, or agent execution policy.

## Start here

1. Read START-HERE.md.
2. Confirm the existing Apprentice workspace has a Lean toolchain and Lake project configuration.
3. Keep instructor contracts and answer keys outside Apprentice's readable workspace until assessment is complete.
4. Run scripts/grade.py from the root of the existing Lean project.
5. Preserve each JSON report as session evidence.

## Files

- START-HERE.md: operator procedure and kickoff prompt.
- STUDENT-PROMPT.md: standing student instructions.
- scripts/grade.py: compiles student source and an instructor-controlled contract.
- assessments/contract-template.lean: exact-type assessment template.
- assessments/README.md: assessment design guidance.
- ASSESSMENT-BOUNDARY.md: limitations of blind grading and required access controls.
- LEARNING-LEDGER.md: evidence-based progress record.

## Meaning of a pass

A pass means the submitted Lean source and instructor contract compiled in the recorded environment. It does not establish broad mathematical understanding by itself. Use unseen variants, explanations, and repeated sessions before claiming mastery.

## Constraints

- $0 only. No paid inference, services, or fallback.
- Do not weaken theorem statements to obtain a pass.
- No sorry, admit, or new axioms in student proofs.
- Keep instructor contracts and answer keys hidden until assessment ends.
- Do not merge this branch or deploy production without explicit authorization.
- A missing Lean runtime is a blocker, not a successful run.
