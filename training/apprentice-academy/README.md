# Apprentice Academy

The Academy sequences a broad, project-based curriculum for engineering capable AI agents and chatbots.

Start with:
- CURRICULUM.md: academic map and portfolio outcomes.
- OPERATOR-GUIDE.md: how to run and supervise sessions.
- AUTOMATION.md: what is automated and what still needs a runtime adapter.
- academy.py: local curriculum sequencer and evidence ledger.
- curriculum.json: machine-readable module catalog.
- progress.example.json: progress schema example.

The curriculum is executed by the model-driven runner in [engineering-director-kernel](https://github.com/lebowskism-beep/engineering-director-kernel/tree/feat/apprentice-academy-runner). That runner reuses the existing provider pool, quota gates, checkpoints, test runner, and review gate. See AUTOMATION.md for the command. The local academy.py sequencer itself does not call a model.

The existing Mathlib training branch remains separate under training/apprentice-mathlib/.
