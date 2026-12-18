# SmartCare diagnosis filing findings

## Live bookmark run

**Verified in the Appleseed training portal.** The locally generated bookmark opened the panel in the authenticated assignment session. Each runner request stayed on the training origin and application base. Chart requests and responses used the selected assignment chart. The runner did not request the account-wide Unsaved Changes list. Its write path used the pending ID returned to its own autosave, read the exact staged rows, saved unsigned, and independently checked the stored document. [Request inventory](smartcare-request-inventory.md)

| Client | Result with the current build |
| --- | --- |
| A `14824` | SmartCare saved document `346639`. Independent editor and list reads verified one In Progress Diagnosis Document with all three ordered rows. An identical rerun returned `already_filed` for `346639` with zero writes. |
| B `14838` | Read-only validation and fresh readback verified existing document `346620`. The chart still showed `F43.23`. |
| C `14873` | Opened the native Flag Alert before running the panel. Read-only validation and fresh readback verified existing document `346621`. The signed document `611` remained Signed at version 1. |
| D `14840` | The exact catalog lookup rejected `F99.99` before a draft or autosave request. |

The live A run stopped after an autosave rejection and held its checkpoint. Before retrying, the native Unsaved Changes menu showed no pending work for A, and a fresh independent Documents read confirmed the starting state. The corrected runner then filed A’s three requested rows. A second readback stop after save was recovered from the recorded receipt. Scratch chart `14815` already had unsigned documents and pending work. The current build preserved them. The local assignment-contract test exercises interruption after a recorded autosave, operator-confirmed discard, and filing only the corrected rows. Earlier scratch experiments are recorded below. No new clients were created.

The verified boundary is the runner’s traffic in the training environment. The tests reject a different origin, application, organization, operator, or chart before dispatch. SmartCare’s internal isolation and the outcome of a concurrent session change at the instant of a save remain unverified. Use a dedicated browser profile and pause activity on that chart while filing.

## Earlier assignment runs

All four runs used the training portal. The filing script requested unsigned validation, then independently checked the saved document ID, In Progress status, and exact ordered diagnosis rows. No clients were created. The temporary setup inquiry was removed.

| Client | Verified outcome in SmartCare |
| --- | --- |
| A · `14824` | Created validated, unsigned document `346618` with all three requested rows. The identical rerun returned `already_filed` for the same ID. The all-date list showed one Diagnosis Document. |
| B · `14838` | The chart already showed `F43.23` as Primary. Its all-date Documents list contained 105 other records and no Diagnosis Document. SmartCare copied the chart diagnosis into the new draft, causing a duplicate-order warning on the first attempt. After restoration, the retry removed the temporary copy and saved the three requested rows in unsigned document `346620`. Client Summary still showed `F43.23` as Primary. |
| C · `14873` | The operator reviewed the Flag Alert before filing. The script verified the requested rows in unsigned document `346621`. The prior document `611` remained Signed at version 1. |
| D · `14840` | The catalog returned no exact match for `F99.99`. The script reported `catalog_no_match` before opening a draft. Independent reads showed empty Documents and Unsaved Changes lists. |

## Live launcher verification

**Verified in training on December 18, 2026.** The Chrome launcher used the earlier runner to file document `346640` on scratch client `14815`. Independent readback returned **In Progress**, version `1`, with `F33.1` Primary and Low severity followed by `F41.1` Additional with blank severity. Submitting the same sample again returned **Already filed** with document ID `346640`.

The all-date Documents list showed exactly one new document. The original drafts `346567`, `346580`, and `346634` remained In Progress at version `1`. Unsaved Changes still contained item `237` for `346634`. The launcher treats those recorded scratch items as existing work and leaves them in place.

No clients were created. The attempt to register a separate synthetic client saved inquiry `638`. The Create New Client Record control stayed disabled, so the live filing used the assigned scratch chart.

**Verified in training during the recorded reset.** SmartCare’s **Select Action → Delete** removed only demo draft `346640`. The runner recognized the restored starting state and filed new draft `346641`. Independent readback confirmed version `1`, both requested rows, and **In Progress** status. An identical rerun returned **Already filed** with `346641`. The original scratch drafts and pending item `237` remained present.

### Live batch retry and corrected input

**Verified in training.** With client `14824` open, the native Unsaved Changes link for item `237` supplied `14815` as the item owner and `14824` as the current navigation chart. The launcher now uses the owner to scope pending work and accepts the open chart as the navigation context. The same item remained in Unsaved Changes throughout the retest.

| Client | Live batch result |
| --- | --- |
| `14824` | **Already filed**, document `346639` verified In Progress. |
| `14838` | **Already filed**, document `346620` verified In Progress. |
| `14873` | **Already filed**, document `346621` verified In Progress after reviewing its Flag Alert. |
| `14840` | **Failed** for `F99.99` with an empty Documents list. Dismiss hid the explanation and kept the failure status. After the operator removed the unmatched code in corrected JSON, the same queue entry reported **Filed**. Fresh readback verified document `346642` In Progress with the three requested rows. |

The batch API reported `catalog_no_match` and `correct_input` before the amendment and `filed` with input version `2` afterward. The downloaded JSON matched the batch API response. Filing history retained the failed original and the verified amendment.

## Performance after reusing the Documents list

| Measurement | Before | After |
| --- | ---: | ---: |
| Live identical retry on scratch draft `346641`, median of four runs per build | 3.74 s, 17 requests | 2.29 s, 11 requests |
| Guarded runner on the one-page local fixture, fresh filing | 27 requests | 25 requests |
| Guarded runner on the same fixture, identical retry | 11 requests | 9 requests |
| Browser build, median of three runs per build | 4.14 s | 1.42 s |
| Sandbox runner preparation on subsequent launches | 1.26 s with recompilation | 38 ms with a cache hit |

Both live measurements returned **Already filed** with `346641`. The runner reused an all-date listing already confirmed in the same run. It still reads the saved editor on both sides of the pending-work check and refreshes Documents after the final editor read. Fresh filing request counts above come from simulation. The cache timing measures runner preparation and excludes opening Chrome, loading SmartCare, and signing in.

An outcome comparison in Chrome covered fresh filing, identical retries, invalid input, conflicting diagnoses, pending work, session loss, and a same-version row change during verification. The guarded runner checks Documents before looking up codes, so a wrong-chart response takes precedence over an invalid code. It refreshes the Documents list again before staging.

## SmartCare behavior

| Evidence | Filing behavior |
| --- | --- |
| **Verified in training.** One ICD-10 code can return several code and SNOMED mappings. The full catalog popup returned 12 rows for `F33.1`. | The script uses the pairs from validated scratch document `346567` for the three assignment codes and verifies they still exist in the live catalog. Other codes require an unambiguous exact match. It resolves the full input before writing. |
| **Verified in training.** The default Documents view limits dates. Multiple unsigned Diagnosis Documents can exist on one chart. The saved editor's status is in the page metadata. | The script uses the all-date filter, checks every page and the separate Unsaved Changes list, and confirms the editor's document ID and status. In simulation it stops on incomplete reads, conflicting drafts, and unrecognized pending entries. |
| **Verified in training.** Insert stages a grid row. Autosave assigns an Unsaved Changes ID, then `Documents.aspx` saves the draft. A save with `ActionSignOrComplete=true` requests unsigned validation. The separate `validatedocument` action validated saved rows without changing their modification timestamps and reported an error on an empty disposable draft. | Filing requires fresh readback. The separate validation action requires independent evidence of server-side scope and effect before use. |
| **Verified in training.** A new draft can inherit chart diagnoses as temporary rows with negative IDs. It can also persist a saved draft before validation or before the caller receives the response. | Remove only identified temporary rows from the new draft. Check saved and pending state independently after saving or restoring. |

## Working alongside a clinician

- **Verified in training.** A second tab in the same browser profile displayed the active-session warning. The original tab still read the chart. A separate profile signed in with the same sandbox account, and both profiles could read the chart concurrently. The filing script uses the original tab's authenticated chart context. Its browser lock coordinates script runs on the same chart in one profile.
- **Verified in training.** Two profiles opened scratch draft `346635` at version 1, with `F33.1` severity Medium. The first saved Low. The second still showed Medium and saved High. Independent readback confirmed Low and then High at version 1. SmartCare displayed no lock or conflict message for that stale save. Recovery checked the stored rows against a checkpoint seeded from the captured save receipt. It returned `recovery_required` and issued zero writes even though the version matched.
- **Verified in training.** SmartCare exposed a 60-minute timeout. In an accelerated trial, setting the activity timestamp to 59 minutes earlier kept the tab open. At 61 minutes, SmartCare's timer signed that tab out. The expired tab made zero filing requests, and a different authenticated profile could still read the chart. Replaying a previously successful read from the expired session returned HTTP 200 with `ErrorInfo: "SessionExpired"`. The script now classifies that response as `session_unavailable`, with a regression test for the observed metadata.
- **Inferred.** A chart switch or new pending item can change the state between requests. The script checks context around HTTP calls and reads the pending list again before saving. The overlay blocks interaction in the filing tab until the result is ready for review. Work from another tab or session can still race a write. In a supervised workflow, the clinician can pause SmartCare editing during filing and review the verified unsigned draft afterward.

## Interrupted filing

| Interruption point | Evidence and recovery |
| --- | --- |
| Before the first write | **Verified in simulation.** A corrected retry filed only the corrected rows. |
| After a grid insert, before autosave | **Verified in training.** The corrected retry removed `Z59.00` and filed only the other two rows in `346627`. Fresh reads confirmed cleanup restored both starting lists. |
| After the autosave ID is recorded | **Verified in training and simulation.** An earlier scratch trial discarded known item `223` and filed the corrected rows in `346622`. The guarded runner asks the operator to review and discard the identified item. It checks both lists before restarting. |
| After autosave persists, before its response arrives | **Verified in training.** SmartCare returned the generated filing reference in the pending list and the original rows in the pending editor. The updated runner recovered disposable item `251` and filed the corrected rows in draft `346638`. Independent readback verified the draft, and the unrelated pending item remained. The scratch harness preserved the existing draft list, so the runner's one-active-draft check still reported review. |
| After the final save persists, before its response arrives | **Verified in training.** SmartCare consumed item `242` and saved draft `346635`. Replaying an already consumed pending ID in a separate experiment returned whichever disposable document was open in server page history. The guarded runner preserves the checkpoint and requests operator review when the response is lost. |
| After the save receipt is recorded, before independent verification | **Verified in training.** The corrected retry removed verified unfinished draft `346624` and filed `346625` without `F41.1`. In simulation a same-client receipt also survives a context change before readback. |
| After a failed validation or an uncertain delete | **Verified in training and simulation.** An injected validation failure exercised real deletion of scratch draft `346617` and fresh reads of both starting lists. Simulation covers resuming after a lost delete response once independent reads confirm restoration. |

The live fault harness admitted the three known starting drafts on scratch client `14815` and filtered its pre-existing pending item `237` only while staging a disposable test. Corrected retries and cleanup used unfiltered reads. SmartCare returned HTTP 200 after one delete attempt while the draft remained listed. Deleting it from a freshly authenticated profile worked. Final readback confirmed exactly the three starting drafts and item `237`. The test checkpoint was then removed.

**Verified in training.** Direct HTTP edits to disposable draft `346636` kept the same document ID. SmartCare saved an empty draft before returning a validation error. Reinstating the original ordered rows restored the same In Progress draft. A second trial injected a validation rejection after SmartCare processed the correction through the earlier filing runner. The runner restored the prior rows on `346636`, returned `filing_failed`, and independently verified the restored rows. SmartCare can return a pending overlay even when the editor request specifies a saved document ID. The current runner distinguishes the two using the response metadata. Fresh reads after cleanup confirmed the three original scratch drafts and their existing pending item `237`.

### Live checked refile

**Verified in training.** The first checked refile on scratch draft `346641` attempted to change `F33.1` severity from Low to Medium. SmartCare returned Unsaved Changes item `261` when the runner requested the saved editor, so the runner stopped before saving. An explicit pending read confirmed the item's ownership and exact ordered rows. With the later recovery change, Retry verified the original rows and revision after the operator discarded item `261`, then returned **Already filed**. [Recording of the original recovery stop](images/smartcare/live-refile-recovery.mp4)

The updated launcher uses SmartCare’s native unsigned update with the verified document dataset and no pending item. It checks the persisted revision and ordered rows immediately before sending the update, then checks the independently saved result. On client `14815`, the panel changed `346641` to `F33.1` Primary with Low severity followed by `Z59.00` Provisional. A second checked refile restored the original `F41.1` Additional row. Both reads confirmed the same document ID, version `1`, and **In Progress** status. The Documents list stayed the same, and the final Unsaved Changes list contained only the existing item `237` for draft `346634`. [Live checked refile recording](images/smartcare/live-checked-refile.mp4)

## Next steps

1. Find a durable SmartCare link between a new saved document and the consumed pending item. Read-only inspection of the native scratch editor found saved document and version IDs, revision and audit timestamps, and the current Unsaved Changes state. It did not expose the consumed pending ID. The native version view starts from a version ID already obtained from the saved document, so it provides no independent link to the filing attempt. That link is needed before an automated correction can change a differing draft after a lost initial final-save response.
2. Look for a server-side lock or conditional update that rejects stale writes on this screen. The script rechecks the revision and rows before writing, and an independent browser can still change the draft between requests.

[Manual workflow and recovery](smartcare-manual-workflow.md) · [Filing tests](../tests/smartcare-filing.test.cjs) · [Record and session tests](../tests/smartcare-records.test.cjs) · [Recovery tests](../tests/smartcare-recovery.test.cjs)
