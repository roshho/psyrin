# SmartCare findings

## Verified in the training portal

- Scratch client `14815` has the user’s Diagnosis Document `346567` at version 1, **In Progress**. Reopening it showed `F33.1` Primary with Medium severity, `F41.1` Additional, and `Z59.00` Provisional. **Validate** reported **Document Validated Successfully** while the document remained unsigned.
- Starting **New**, choosing a diagnosis, and clicking **Insert** sent `InsertCustomGrid` to `BasePages/Detail.aspx`. The grid showed the row while the document status still read **New**. The Save flow called `AjaxUnSavedChanges.aspx` and received an `UnsavedChangeId`. It then posted `action=update` to `BasePages/Documents.aspx` with that ID and `ActionSignOrComplete=false`.
- The scratch experiment saved `346580`, an **In Progress** document with one row, `F33.1` Primary with Medium severity. The list returned both scratch drafts. SmartCare permits multiple unsigned Diagnosis Documents on one client. An identical second save was untested.
- Direct HTTP requests to `BasePages/List.aspx` and `BasePages/Documents.aspx` returned the stored documents and rows. The readback probe verified both scratch drafts and reported a mismatch for deliberately different input. It also stopped on a wrong chart and on a browser showing the active-session warning.
- `F33.1` returned several SNOMED mappings. The full **Diagnosis ICD-10** popup returned 12 matching rows for `F33.1` and **No data to display** for `F99.99`. Resolve the full input before opening a new draft so an unresolved code cannot leave a partial filing.

## Checks identified during exploration

1. Resolve the entire input in SmartCare before writing. Record how the script chooses among multiple catalog rows for one ICD-10 code. Match only the exact code requested and check that the selected mappings make sense for an unsigned document.
2. Read the existing documents and keep the target client, observed starting state, and any document ID the run creates. Test document-list filters and pagination before treating an absent row as proof that the client has no draft.
3. Replay the unsigned save flow and verify the stored client ID, document ID, **In Progress** status, and exact diagnosis rows with independent reads. Reuse the same verified draft on an identical repeat run. A corrected retry requires a verified restoration path for the state found in SmartCare.
4. Interrupt separate trials after **Insert**, after autosave, and after the final update is sent. Re-read before attempting another write and report an unclear outcome if the session prevents verification. The trial results are recorded below.
5. Treat a different selected client, session replacement, a changed draft, or an ambiguous existing draft as a reason to stop before writing. The production sharing risks are inferred from the session-dependent requests and observed active-session warning.

## Implementation results

The [filing script](../scripts/smartcare-file.ts) requests server validation and independently checks the saved diagnosis rows and In Progress status. It reads the all-date Documents list and the pending-work endpoint before filing, and repeats both checks after restoring a failed attempt. The runs below used the training portal. No new clients were created.

| Client | Verified filing outcome |
| --- | --- |
| A `14824` | Created `346618`, In Progress, with the three ordered rows. An identical rerun returned `already_filed` with the same ID. The all-date list showed one Diagnosis Document. |
| B `14838` | The starting all-date Documents list contained 105 other documents and no Diagnosis Document. SmartCare carried `F43.23` into the new draft, causing a duplicate diagnosis order warning on the first attempt. After restoration, the retry removed the temporary copy and independently verified the three requested rows in In Progress document `346620`. Client Summary still showed `F43.23` as Primary. |
| C `14873` | The operator reviewed the Flag Alert, which listed coverage and copay flags, before running the filing. The script independently verified the requested rows in unsigned In Progress document `346621`. An all-date read confirmed that the prior document `611` remained Signed at version 1. |
| D `14840` | The direct catalog lookup returned no exact match for `F99.99`. The script reported `catalog_no_match` for that code before opening a draft. Independent Documents and Unsaved Changes reads confirmed both lists remained empty. |

The [B–D regression tests](../tests/smartcare-records.test.cjs) run the JSON-file entry point against simulated SmartCare HTTP responses. They verify the exact B and C filings, protection for a draft on a later all-date page, and safe stops on incomplete document reads or unrecognized pending work. D's simulated chart starts with saved and pending work to check its preservation when a code is absent, a recorded mapping is stale, or multiple exact matches have no verified selection. C's simulation starts after the operator's alert review. The live evidence above comes from the recorded training runs.

## Additional protocol findings

- **Verified.** SmartCare exposes both catalog mappings marked with `*` and plain ICD-10 variants. The script uses the code ID and SNOMED mapping from successfully validated scratch document `346567` for the three assignment codes, and verifies that pair still exists in the live catalog before using it.
- **Verified.** The opening Documents grid uses a limited date filter. The all-date request uses `DateFilter=112`, and the script checks the chart and walks the returned page count. It also reads the Unsaved Changes list separately.
- **Verified in simulation.** A Diagnosis Document with a missing status or version makes the starting Documents list unconfirmed. An unrecognized link or click handler in Unsaved Changes blocks filing even when the list also contains the filing's own pending item.
- **Verified.** The Validate button submits an `update` with `ActionSignOrComplete=true` so SmartCare performs its server validation. After the response, the web application branches between reporting successful validation and invoking separate signature or completion processing. The script reads the validation fields directly and confirms the saved document is In Progress. The scratch and assignment runs remained unsigned.
- **Verified.** The editing page's raw HTTP response has a blank status label. SmartCare fills it in after loading the page metadata. The readback uses the document ID and status from that metadata along with the Documents list and the ordered stored rows.
- **Verified.** A new draft may contain a copy of the chart diagnosis, as with B. The copy had a negative row ID and a provisional document version ID of `-1`. Removing such a row from the new draft was tested on scratch data before retrying B. The chart diagnosis remained visible afterwards.
- **Verified.** Direct HTTP deletion of disposable scratch draft `346608` restored the prior Documents list and left the Unsaved Changes list empty. The script also rolled back a simulated validation failure after saving three rows in `346617`. It independently confirmed the starting state in both cases.
- **Verified in SmartCare.** Choosing Validate on the existing matching scratch draft sent an update with a zero pending ID. SmartCare reported successful validation and kept the draft In Progress. The update changed its stored modification time.
- **Verified with simulated responses.** When an existing draft has the exact ordered rows and lacks attributable validation evidence, filing returns `filing_blocked` with the matching ID and reports pending work if present. A differing draft or multiple In Progress drafts return `draft_conflict`. The tests confirm the saved rows, status, version, document count, and Unsaved Changes are preserved. All of these filing outcomes use only reads.
- **Unproven.** The available protocol has yet to establish either a read-only Validate action or stored evidence of successful unsigned validation for the exact document, version, and ordered rows. Acceptance requires that evidence and independent confirmation that the modification time, rows, status, document count, and Unsaved Changes are preserved.

## Correcting a verified filing

- **Verified in simulation.** With changed input, the script reads the recorded draft and checks Unsaved Changes if the saved rows, version, and status still match. It reports `draft_conflict` for a changed draft, pending work, or missing correction and restoration proof. The tests confirm that the filing journal, saved documents, and pending work are preserved.
- **Live proof unavailable.** The supplied signed-in tab belonged to another session, and a separate tab reached the SmartCare sign-in page with an active-session warning. The check stopped before reaching scratch client `14815`. Earlier scratch work verified discarding an unsaved edit and deleting a draft created by the filing. A saved in-place correction and its restoration still require direct HTTP proof on a disposable filing-owned draft. Independently confirm the same document ID, successful unsigned validation, In Progress status, and the exact corrected rows in order. Then verify that restoration returns that ID to In Progress with its original ordered rows and clears the attempt's pending work.

## Shared-session findings

- **Verified.** The readback probe encountered an active-session warning after another session took over. Treat this as a stop condition and inspect the saved document and pending edits after signing back in.
- **Inferred.** A clinician can change the selected chart between two requests. Compare the target context before and after each request. If it changes during a write, inspect SmartCare's stored state before attempting recovery.
- **Inferred.** A clinician can edit or sign an unsigned draft between an ownership check and a write. Re-read status, version, rows, and pending edits before relying on a recorded filing state. Separate browser session context or server-side version checks would reduce the remaining race if SmartCare supports them.
- **Inferred.** A clinician can create pending work after the starting check. The script checks Unsaved Changes again before saving and requires it to show only the identified filing item. The browser lock covers runs in one profile. An operator can coordinate a filing window with the clinician to reduce changes between HTTP requests.

On scratch data, capture the pending-list markup for other document types to verify which controls identify individual edits. Check whether the catalog exposes an authoritative default that can resolve multiple exact matches beyond the three scratch-verified codes.

## Interruption points

The recorded training trials used disposable work on scratch client `14815`. The simulated validation failure on saved document `346617` exercised real SmartCare deletion and fresh reads of both the Documents and Unsaved Changes lists. Those reads showed that both lists matched the starting state. The recorded trials do not include an interruption before the first write.

| Point | Current evidence | Check on retry |
| --- | --- | --- |
| After a grid insert | **Verified with the script.** Stopped after the first insert request and before autosave. The retry with `Z59.00` removed successfully filed only the other two rows in `346627`. The later cleanup restored the starting lists. The earlier UI test also showed that an autosaved edit to an existing draft can survive a reload. | Check the pending item against the recorded attempt and compare it with the saved document. |
| After recording the autosave ID | **Verified in SmartCare.** Stopped after recording pending item `223`. The saved document list stayed the same. On retry with `Z59.00` removed, the script discarded that pending item and verified only the remaining two rows in `346622`. The disposable draft was then removed and both lists matched the starting state. | Confirm the recorded pending ID and compare the saved state before discarding the item. |
| After sending autosave, before receiving its response | **Verified in simulation.** The pending item retained all original rows while the browser recorded `awaiting: "autosave"` without a pending ID. The retry with `F41.1` removed returned `recovery_required` and preserved the attempt record, the pending item, and the signed document. | Require SmartCare evidence tying the pending ID to the attempt before discarding pending work or filing corrected rows. |
| After SmartCare saves the final update, before filing receives the response | **Verified in training with an injected lost response.** SmartCare saved `346626`. The corrected retry returned `recovery_required` and left the draft intact. The scratch harness retained the original response outside the filing script and used its document ID to identify and remove the disposable draft afterwards. | The response supplied the link to the attempt in this trial. The saved draft's presence and matching diagnosis rows alone give insufficient evidence of ownership. |
| After recording the save result, before independent readback | **Verified with the script.** Stopped after recording `346624`. The corrected retry removed that unfinished filing and verified `346625` with `F41.1` removed. The later cleanup restored the starting lists. | Confirm the recorded ID, exact original rows, and status before restoring or applying corrected input. |
| After a manual save and before Validate | **Verified manually.** Save can leave a draft In Progress before the operator uses Validate. The automated path requests validation as part of its save. | Read back the saved rows and pending items before acting on a known document. |

### Simulated recovery regression checks

The recorded training trial already had the ID from the autosave response. Unsaved Changes identifies a pending item, its client, and its document. The recorded evidence contains no verified link between that item and a filing attempt that lost its response. **Inferred.** A single new Diagnosis Document item for the same client could belong to a clinician sharing the session. The script preserves it for review.

The [public filing tests](../tests/smartcare-recovery.test.cjs) interrupt the JSON-file entry point before the first write, after a grid insert, after recording the autosave ID, and after recording the saved draft ID. A corrected retry independently reads back only `F33.1` Primary with Medium severity and `Z59.00` Provisional, in that order. The unrelated signed document remains and the pending list is empty.

The tests verify that a restored validation failure returns `filing_failed` after fresh reads of both lists. They also exercise session replacement, an authentication failure, an operator switch during preflight, missing or incomplete readback, changed rows or version, signing, and pending work that appears during verification. The filing retains the attempt for review when it cannot confirm its target. If deletion was recorded and the session dropped before confirmation, a retry can proceed after fresh saved and pending reads match the starting state.

**Verified in simulation.** SmartCare persists the final update and consumes its Unsaved Changes item before the HTTP response is lost. Independent readback shows one new In Progress draft at version 1 with the exact original rows. Filing still returns `recovery_required` for both identical input and input with `F41.1` removed. Both retries retain the original attempt, including its pending ID, without assigning a document ID. The draft, the unrelated signed document, and pending work added before the corrected retry are preserved. The retries issue no filing or deletion writes.

Recovery expects version 1 for a newly saved draft before its first independent readback, consistent with the observed scratch draft. Shared-session activity can still occur between the final check and a write. These regression checks used simulated HTTP responses and made no new training portal writes.

Continue by establishing server evidence that ties a lost save response to its resulting document. Current retry behavior preserves the chart and reports `recovery_required` if the connection between the attempt and SmartCare's stored state is unclear. For existing matching drafts, check whether SmartCare exposes a validation result tied to the stored version and rows or can validate with the modification time preserved.
