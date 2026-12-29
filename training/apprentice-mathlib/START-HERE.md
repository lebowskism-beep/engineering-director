# Start Here: Teaching Apprentice

## Before the first lesson

1. Open the existing Apprentice project workspace.
2. Find its actual Lean project root. It should contain lean-toolchain and a Lake configuration such as lakefile.lean or lakefile.toml.
3. Confirm lake --version and lake env lean --version work there.
4. Do not create a new machine, sandbox, provider, paid account, or hosted runtime.
5. Copy student-facing lessons and exercises into a dedicated training directory. Keep answer keys and hidden contracts outside Apprentice's accessible workspace.
6. Give Apprentice STUDENT-PROMPT.md and the student-facing course files.

If no existing Lean environment is available, stop and record the blocker. Do not report that training began.

## Run a graded session

From the root of the existing Lean project:

~~~bash
python /path/to/engineering-director/training/apprentice-mathlib/scripts/grade.py \
  --student path/to/ApprenticeSubmission.lean \
  --contract path/to/InstructorContract.lean \
  --out training-results/session-001.json
~~~

All paths must be relative to the Lean project root. The contract must import the student's module and assert its exact expected type. See assessments/README.md.

The script compiles the student source first, then the instructor contract. It records commands, exit codes, output, timestamp, Git HEAD when available, tool versions, and source SHA-256 hashes. It does not install dependencies, modify proofs, or execute commands supplied by Apprentice.

## Session sequence

1. Ask Apprentice to explain the lesson in its own words.
2. Give one worked example, then an independent exercise.
3. Require a proof in a student-owned file.
4. Ask for an explanation of the proof and its key reasoning.
5. Run the grading harness with a hidden instructor contract.
6. Give an unseen variation before revealing the contract.
7. Save the report and update the learning ledger using demonstrated skills, not self-reported confidence.

## Pass criteria

The student file compiles; the hidden contract compiles against the exact theorem name and expected type; no proof holes or unauthorized axioms are present; Apprentice can explain the proof; and it can solve an unseen variation. A compiler pass alone is not a mastery claim.

## Copy/paste kickoff

~~~text
You are Apprentice. Begin the Mathlib training course using only the student-facing lesson and exercise files provided to you.

First perform a read-only preflight. Identify the project root, Lean and Lake versions, active toolchain, Mathlib dependency, and whether you can create a student-owned Lean file and compile it with lake env lean.

Do not install, upgrade, or change dependencies or toolchains. Do not create a new machine, provider, account, or paid service. If the existing environment cannot compile a minimal Lean file, stop and report the exact blocker.

Work through one lesson at a time. For each exercise, restate the theorem, explain the relevant definitions and hypotheses, write a proof in a student-owned file, compile it, diagnose any compiler error, make the smallest justified correction, explain why the final proof works, and record the file path, theorem name, compiler exit code, and result.

Never use sorry, admit, or introduce axioms to bypass a proof. Do not weaken a theorem statement. Do not read instructor answer keys or hidden assessment contracts. Do not claim success without actual compiler output.

When a lesson is complete, wait for the next exercise or unseen transfer problem. Preserve all work and report blockers without guessing.
~~~
