# Operator Guide

## One-time setup

1. Use the existing Apprentice/AutoDev workspace, not a new machine.
2. Bring this directory into that workspace.
3. Confirm Python is available. For Lean modules, confirm the existing Lean/Lake/Mathlib toolchain.
4. Keep instructor assessments outside the agent's readable/writable workspace.
5. Ask the existing AutoDev runner to invoke the sequencer as described in AUTOMATION.md.

## Normal session

1. Run python training/apprentice-academy/academy.py next.
2. Give the emitted task to Apprentice.
3. Let it work only in the assigned student workspace.
4. Run tests and independent evaluation.
5. Record the result with academy.py record.
6. Run academy.py status to see verified progress.
7. Continue only when prerequisites and evidence requirements are satisfied.

## What counts as evidence

- source files and SHA-256 hashes;
- exact commands and exit codes;
- test output and test environment;
- commit SHA or immutable artifact reference;
- explanation and unseen transfer result;
- reviewer identity or automated evaluator version.

A self-reported completion message is not evidence.

## Review cadence

Use short modules with one concrete artifact each. Revisit failed objectives with a different problem rather than repeating the same answer. Re-test older skills periodically to detect regression. Reserve capstones for integrating multiple disciplines.

## Human checkpoints

Human approval is required for paid services, provider changes, credential changes, external publication, destructive operations, production deployment, and merging to protected branches.
