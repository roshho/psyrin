---
name: ambitious-objective
description: Propose a substantially stronger, measurable objective for a requested improvement. Use when the user asks to raise the ambition, explore an order-of-magnitude improvement, or reconsider the target of a performance or developer workflow project.
---

# Propose an ambitious objective

1. State the improvement the request targets. Identify its unit of measure, scope, and current baseline if measured.
2. Explore a 10x or 100x improvement along the same dimension when the baseline supports that framing. Consider eliminating work, simplifying the design, enforcing invariants structurally, or automating repeated steps.
3. Preserve the original acceptance criteria and list the behavioral, security, and compatibility invariants. Keep adjacent improvements outside the task.
4. Specify a reproducible verification method with the workload, environment, metric, sample size or repetitions, and threshold. Mark unmeasured baselines and results as such.
5. Select the strongest objective that is realistic within the time and constraints. Explain the evidence for the choice and any consequential uncertainty.
6. Present the rewritten task, invariants, and proof requirements. Request approval before implementation.

Invoke this skill when a material change warrants a stronger objective or when the user explicitly asks for it. Routine edits can proceed through ordinary implementation and verification.
