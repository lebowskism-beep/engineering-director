# Automation Contract

## Actual model-driven runner

The Academy curriculum is executed by the existing Engineering Director Kernel task engine. The runner integration lives on the separate branch:

https://github.com/lebowskism-beep/engineering-director-kernel/tree/feat/apprentice-academy-runner

It reuses the existing kernel's provider pool, $0 eligibility gates, quota accounting, fallback, durable task ledger, checkpoints, test execution, and different-family review.

From the kernel repository root, run one module:

~~~bash
npm run academy -- run \
  --workspace /absolute/path/to/apprentice-student-workspace \
  --curriculum /absolute/path/to/engineering-director/training/apprentice-academy/curriculum.json
~~~

The runner stores progress and its SQLite event ledger under ~/.apprentice-academy, outside the student workspace. If the project does not use npm test, set APPRENTICE_TEST_COMMAND to a JSON array containing the command and arguments. Example:

~~~bash
APPRENTICE_TEST_COMMAND='["lake",["env","lean","ApprenticeSubmission.lean"]]' npm run academy -- run --workspace /path/to/lean-project --curriculum /path/to/curriculum.json
~~~

It runs one module per invocation. If interrupted, repeat the same command to resume the same task from the kernel ledger. Provider quota exhaustion stops at the last durable checkpoint; no paid fallback is attempted.

## Approval gate

After the kernel reports a task complete, it is pending independent approval. Inspect the report under ~/.apprentice-academy/reports, run module-specific checks and an unseen transfer task, and save the independent review evidence outside the student workspace. Then approve:

~~~bash
npm run academy -- approve --module math-discrete --evidence /absolute/path/to/independent-review.json --workspace /path/to/apprentice-student-workspace --curriculum /path/to/curriculum.json
~~~

Only approved modules unlock their dependents. Status:

~~~bash
npm run academy -- status --workspace /path/to/apprentice-student-workspace --curriculum /path/to/curriculum.json
~~~

## Offline sequencer

academy.py remains available for offline task generation and a simple evidence ledger. It does not invoke an LLM. Use the kernel runner above for model-driven work.

## What is and is not automated

Automated: selecting the next prerequisite-eligible module, task prompting, bounded model execution, provider fallback under the existing $0 policy, checkpoint/resume, project test execution, independent model-family review, report generation, and durable attempt tracking.

Operator approval remains required before a module is marked mastered. The runner is a command-line entry point, not a background schedule. A continuously scheduled launch still requires an active AutoDev scheduler/host to invoke it; this branch does not create a new host or paid service.

## Safety and operating limits

- $0 only; no paid inference, fallback, or new hosted runtime.
- No self-modification of the runner, credentials, provider pool, or production configuration.
- No merging or production deployment without explicit human authorization.
- All generated code is untrusted until tested and reviewed.
- Tool access is confined to the configured student workspace.
- State, SQLite ledger, and approval evidence stay outside the student workspace.
- The agent does not receive instructor answer keys or hidden assessment contracts.
