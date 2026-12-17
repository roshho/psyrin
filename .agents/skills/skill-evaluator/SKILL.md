---
name: skill-evaluator
description: Evaluate Codex skill behavior, compare baseline and candidate versions, or test whether a skill activates for relevant prompts and stays idle for unrelated prompts.
---

# Skill evaluator

Use OpenAI’s `$skill-creator` to author or revise the skill. Keep the original skill, proposed candidate and evaluator cases in separate directories. Review skill resources before any live run.

1. Define a suite with positive, unrelated and representative implementation prompts. Write independent assertions for observable actions, files, check exit codes, invariants and unwanted behavior.
2. Run `dev-kit eval compare --baseline ORIGINAL --candidate CANDIDATE --suite SUITE --dry-run`, then repeat with `--mock` to validate the grader. Use `--baseline none` for a control with the same fixtures and no target skill.
3. Ask for the live model, trial count and run budget if these have not been authorized. Use `--live` with explicit limits and a dedicated credential. Keep model, environment and fixture equal across variants. Run `dev-kit eval compare --help` for flag details.
4. Inspect `dev-kit eval report`. Distinguish failed assertions, execution failures and measured costs. When subjective judgment matters, pass `--blind` and have an independent reviewer rank the anonymous answers against a fixed rubric before opening the key.
5. Report regressions and the exact number of completed trials. Obtain explicit authorization before promoting a candidate. Treat mock results as tests of the evaluator itself.
