# Automation Contract

## What the local sequencer automates

- selects the next module from the curriculum;
- emits a structured task prompt for Apprentice;
- records task status, evidence paths, source hashes, and test results;
- blocks advancement when required evidence is missing;
- produces a machine-readable progress summary.

Run the sequencer in the existing Apprentice workspace:

~~~bash
python training/apprentice-academy/academy.py next
python training/apprentice-academy/academy.py status
python training/apprentice-academy/academy.py record --module math-discrete --status verified --evidence path/to/report.json --notes "Lean checks passed; transfer task passed"
~~~

The script writes progress.json in the current working directory unless --state is supplied. The ledger should be committed only if the workspace's normal change-control rules permit it.

## What it cannot do by itself

The sequencer is not an LLM and does not launch Apprentice. It has no model credentials or connection to the AutoDev task dispatcher. It prepares deterministic work packets and verifies recorded evidence. The existing AutoDev runner must call academy.py next, pass the emitted prompt to Apprentice, collect its output, run the relevant tests, and call academy.py record.

Do not claim end-to-end autonomous training until that runner integration is implemented and tested with a real Apprentice session.

## Runner adapter contract

The existing runner should:
1. invoke the sequencer with a fixed workspace and bounded runtime;
2. provide only the current module's student materials;
3. give Apprentice scoped access to its own submission directory;
4. run tests and independent evaluation outside the agent's writable area;
5. record raw stdout/stderr, exit status, source hash, commit, and test report;
6. resume from the last durable checkpoint after interruption;
7. avoid replaying completed side effects;
8. stop when the provider has no eligible free quota or the workspace is unavailable.

The runner must not expose instructor-only contracts or answer keys during learning tasks. If it cannot enforce that filesystem boundary, label assessments non-blind.

## Safety and operating limits

- $0 only; no paid inference, fallback, or new hosted runtime.
- No self-modification of the runner, credentials, provider pool, or production configuration.
- No merging or production deployment without explicit human authorization.
- All generated code is untrusted until tested and reviewed.
- Tool access is least-privilege and task-scoped.
- Network access is disabled unless a task explicitly needs it and policy allows it.
