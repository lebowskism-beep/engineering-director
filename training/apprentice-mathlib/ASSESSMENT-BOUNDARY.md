# Assessment Boundary and Trust Model

The grading script is a reproducibility aid, not a sandbox or anti-cheating system.

## Critical limitation

If Apprentice has unrestricted shell or filesystem access to the same project root, it may be able to read the instructor contract, alter its own submission after grading, or inspect the grading script. A hidden filename, a dot-directory, or a Git-ignored file does not provide a security boundary.

Therefore:

1. Use the contract only after Apprentice has stopped working on the submission.
2. Keep the instructor contract outside every path and tool surface Apprentice can read.
3. If the agent has unrestricted access to the host filesystem, do not claim the assessment was blind. Use an operator-controlled environment or a genuinely separate permission boundary before treating it as a blind test.
4. Record the exact student source hash and contract hash in the grading report.
5. Preserve the raw report and do not let Apprentice rewrite it.

## What the harness establishes

- Lean accepted the student file in the recorded Lake environment.
- Lean accepted the instructor's expected-type assertion against the student's theorem.
- The report records source hashes, compiler output, exit codes, versions, and Git HEAD when available.

## What it does not establish

- It does not prove the agent reasoned independently.
- It does not prevent access to hidden answers.
- It does not prevent the agent from modifying files outside the submitted source.
- It does not certify general mathematical competence.
- It does not guarantee reproducibility if dependencies or the environment later change.

A blind assessment requires a real access-control boundary, not merely a convention.
