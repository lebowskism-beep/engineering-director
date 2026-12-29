# Instructor-Controlled Assessments

The grading harness separates the student's proof file from an instructor-controlled Lean contract.

## Contract pattern

The contract imports the student's module, then asserts the exact expected type by assigning the student's theorem to an example with the required type.

For example, if the student's module is Student.Work and it defines add_zero_student:

~~~lean
import Student.Work

example (n : Nat) : n + 0 = n := add_zero_student
~~~

Lean rejects the contract if the theorem is missing, has the wrong type, or cannot prove the expected proposition.

## Rules

- Keep the contract outside Apprentice's readable workspace until assessment ends.
- The contract must import the module corresponding to the student's file path.
- Use a fresh theorem name and unseen variant for transfer assessment.
- Do not place answer keys in directories Apprentice can browse.
- A successful compile verifies this contract in this environment; it does not prove broad competence.
