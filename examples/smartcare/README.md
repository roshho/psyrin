# SmartCare take-home JSON examples

These files contain synthetic test inputs. Choose the matching chart and review it before each filing in the Appleseed training launcher. [Launcher instructions](../../README.md#run-the-live-sandbox-demo)

| Input | Expected outcome |
| --- | --- |
| [Training batch](training-batch.json) | A, B, and C verify the three assignment rows in order. D stops at `catalog_no_match` because SmartCare has no exact match for `F99.99`. |
| [Corrected training client D](training-client-d-corrected.json) | Upload on D's matching chart using **Upload corrected JSON** after the catalog failure. In the live retest, removing `F99.99` produced one verified **In Progress** draft with the remaining rows. An identical retry verifies the existing draft. |
| [Simulated 13-client batch](simulated-variations.json) | The automated Chrome test files 12 unsigned drafts and reports one catalog miss. The `502xx` chart IDs belong to the local fixture. Use this file with the automated simulation. |

## Diagnosis variations

| Type | Blank severity | Low | Medium | High |
| --- | --- | --- | --- | --- |
| Primary | `14824` | `50201` | `50202` | `50203` |
| Additional | `50204` | `50205` | `50206` | `50207` |
| Provisional | `50208` | `50209` | `50210` | `50211` |

The simulation covers omitted and explicitly blank severity, whitespace and case normalization for ICD-10 codes, and ordered multi-row documents. Client `50212` exercises the simulated catalog miss. The queue test also verifies that the batch survives a launcher restart, successful cases move to history, and the failed case stays active. [Chrome queue tests](../../tests/smartcare-filing-queue.test.cjs)

## Inputs rejected before filing

Each example is a separate upload. The panel reports the validation error before queuing any client in that batch.

| Input | Rejection |
| --- | --- |
| [Empty batch](rejected/empty-batch.json) | A batch needs at least one client. |
| [Duplicate client](rejected/duplicate-client.json) | Each client ID must be unique within the batch. |
| [Numeric client ID](rejected/numeric-client.json) | A client ID must be a string of digits. |
| [Empty diagnoses](rejected/empty-diagnoses.json) | A request needs at least one diagnosis. |
| [Invalid code format](rejected/invalid-code-format.json) | The ICD-10 format is invalid. |
| [Invalid diagnosis type](rejected/invalid-type.json) | `Secondary` is outside the supported types. |
| [Invalid severity](rejected/invalid-severity.json) | `Critical` is outside the supported severities. |
