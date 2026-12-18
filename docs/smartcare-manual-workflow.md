# SmartCare manual diagnosis workflow

Practice in the training portal on client `14815`. The task is to file a Diagnosis Document on an existing chart and leave it **In Progress** for a clinician to review. The manual steps show screenshots from the scratch chart. The [assignment brief](instructions.md) has the input and evaluation criteria.

For the JSON workflow, see [File an unsigned draft with the script](#file-an-unsigned-draft-with-the-script).

## 1. Find the client and check the chart

1. In the top bar, click the person icon labelled **Client Search**. Enter the client ID. Select the matching client if SmartCare shows a result list. In the sandbox, an exact ID sometimes opens the chart as soon as it resolves.
2. Match the ID in the top client banner to the requested ID. If a **Flag Alert** opens, review it before closing it and continuing.
3. Start with **Client Summary** and its **Diagnosis** section to see the diagnosis currently recorded on the chart. Then open **Documents** in the left sidebar to find the actual Diagnosis Documents and their statuses.

![The Client Search field below the top-bar person icon](images/smartcare/01-client-search.png)

![Client Summary showing client ID 14815 and the Documents and Diagnosis Document links](images/smartcare/02-client-summary.png)

## 2. Look for an existing document before starting one

1. In **Documents**, set the date filter to **All Dates**. The list defaulted to **Last 1 Year** in this walkthrough. Start with **All Authors**, **All Documents**, and **All Statuses**, then click **Apply Filter**. Use **In Progress** when you want to narrow the list to drafts. Check the full filtered list.
2. Open the **Diagnosis Document** link in a row to inspect that saved document. Record its effective date, status, version, author, and diagnosis rows. Include each row’s order, code, type, and severity in your comparison.
3. If an **In Progress** draft matches the entire requested list, verify it and use that result. If a draft you know belongs to this filing is missing or has extra rows, correct that same draft. If the draft belongs to someone else or its ownership is unclear, review the two sets of diagnoses with the clinician before changing it. Preserve signed and completed records.

SmartCare permitted two **In Progress** Diagnosis Documents on `14815`. Both rows had the same date, author, and version, so I opened each to distinguish them. `346567` has the three assignment diagnoses, and `346580` is the separate one-row experiment. A repeat save of identical input was untested.

![Documents filtered to All Dates and In Progress showing two separate Diagnosis Document rows](images/smartcare/03-documents.png)

## 3. Create and save an unsigned draft

1. When you need a new draft, click **Diagnosis Document** in the client sidebar. If you already have a Diagnosis Document editor open, the toolbar’s **New** button starts a fresh form. Confirm **Status** is **New**, check the client banner, and review the **Effective** date and **Author**.
2. In **Diagnosis**, enter the first ICD-10 code in **Code** and select the exact result. The magnifying glass opens the **Diagnosis ICD-10** search popup if you need to inspect the results. SmartCare may show several rows for one ICD-10 code with different SNOMED mappings. Examine the descriptions when choosing a row. Resolve every requested code before saving a draft.
3. Choose **Type**, set **Severity** where supplied, and click **Insert**. Check that the row appears in **Diagnosis List** with the intended values. Repeat for every diagnosis. Keep **No Diagnosis** clear when filing rows. To correct a row, select its radio button, edit the fields, then click **Modify**.

| Order | ICD-10 | Type | Severity |
| --- | --- | --- | --- |
| 1 | `F33.1` | Primary | Medium |
| 2 | `F41.1` | Additional | Blank |
| 3 | `Z59.00` | Provisional | Blank |

![New Diagnosis Document with the Code, Type, Severity, Insert, and Save controls](images/smartcare/04-new-diagnosis.png)

![Code search for F41.1 showing alternate SNOMED mappings](images/smartcare/05-code-picker.png)

4. Click **Save** in the top toolbar. Confirm the editor moves to **In Progress**. Open **Documents** and reopen the saved row. Check the client ID, status, and exact ordered list again.
5. Open the toolbar’s **Select Action** menu and choose **Validate**. The scratch draft reported **Document Validated Successfully** and remained **In Progress**. Leave it in that status for clinician review.

![Reopened In Progress draft with all three saved diagnosis rows](images/smartcare/06-saved-draft.png)

### File an unsigned draft with the script

The [live demo launcher](../README.md#run-the-live-sandbox-demo) opens the diagnosis filing panel in a signed-in training chart. The [local simulation](../README.md#run-the-local-simulation) offers the same presentation controls using a temporary simulated chart.

1. Click **Use sample JSON** or upload a diagnosis file to add it to the **Filing queue**. Select the request and review its client ID and ordered diagnoses. The scratch chart uses a two-row sample and the assignment charts use their handout inputs.
2. Check **I checked this chart and reviewed any Flag Alert**. Click **File unsigned draft** and keep the tab open while the panel shows progress.
3. The panel reports **Filed** after verifying the draft and shows its document ID and last observed state, **In Progress**. Confirm chart review again and click **Retry** on the same queue entry to check for **Already filed** with the same ID.

The queue recording opens with the live Chrome result from training client `14815`. The queue reported **Already filed** for existing draft `346641`. Independent before-and-after reads matched the **In Progress** state, version `1`, both diagnosis rows, the Diagnosis Documents list, and the Unsaved Changes list. The live check used only read requests. The earlier live recording shows how `346641` was filed and reread. [Watch the filing queue walkthrough](images/smartcare/filing-queue-demo.mp4) · [Watch the earlier live filing](images/smartcare/live-filing-demo.mp4)

The standalone [bookmark launcher](../README.md#file-in-the-live-training-sandbox) also supports filing and verifying unsigned drafts from an active assignment chart.

### Review a correction or conflict in the filing queue

1. On a verified queue entry, choose **Refile corrected JSON**. Review the new ordered rows and the target document ID. Confirm chart review and click **Confirm refile**. A successful refile updates the same **In Progress** document and adds the amendment to **Filing history**.
2. When the panel reports **Conflict with filed JSON**, compare the current document and any **Unsaved Changes** with the last verified input. **Filing history** shows that input and the blocked amendment with their separate outcomes.
3. Verified requests move to history automatically. Select **Show archived requests** on the matching chart to reopen the JSON and attempt history. A failed request stays active for review and can be moved manually with **Archive request**. **Batch filing history** shows the archived clients and offers the batch report. Select **×** beside a batch to archive the remaining requests once each has an outcome. Archiving preserves the SmartCare documents and browser filing checkpoints.

The simulated Chrome chapter shows all three inputs on document `91001`. A checked refile succeeds on the original unsigned draft. A later simulated clinician edit changes the saved rows under the same version. A second amendment stops with **Conflict with filed JSON**, and **Review simulated Documents** still shows the clinician’s rows. The recording ends by reopening the archived request. [Watch the correction and archive sequence](images/smartcare/filing-queue-demo.mp4)

The live checked-refile recording shows the updated panel replacing a diagnosis row in scratch draft `346641` and then restoring its original rows. Independent SmartCare readback verified the same unsigned document after both saves. [Watch the successful live refile](images/smartcare/live-checked-refile.mp4)

## 4. Check whether someone changed a filed draft

A live checked refile on scratch client `14815` staged a correction to document `346641` as Unsaved Changes item `261`. The panel stopped before save because SmartCare returned the pending editor when the runner requested the saved revision. The test left the item available for review. In this case use **Review Later** if SmartCare offers to discard all changes, since the chart also has earlier pending work. [Watch the live refile attempt](images/smartcare/live-refile-recovery.mp4)

1. Reopen the saved row from **Documents** and compare it with the notes you made at filing. Look for a new status, version, author, effective date, or a row change. Check for added or removed rows and changes to type, severity, or order.
2. In the editor, click the **More Detail** plus icon at the right of the document header. It exposes **Other Versions**, signer information, and acknowledgements. A change to the current rows can be meaningful even when the version or author is the same. The comparison shows what changed. It may take a clinician’s confirmation to determine who changed it or why.
3. If the draft changed unexpectedly or moved to **Signed** or **Completed**, pause and reconcile with the clinician who owns it before creating or editing anything further.

## 5. Remove a row or discard a scratch draft

**Remove one diagnosis.** In **Diagnosis List**, click the **Delete** icon on that specific row, check the **Do you want to delete this record?** prompt, and confirm the row removal. Review the resulting list before using **Save** to keep that correction. I verified the row-removal action on a pending addition to scratch draft `346580`, then discarded the pending edits.

**Delete the entire draft.** Open the intended unsigned scratch document from **Documents**. Verify the chart and rows, then use the toolbar’s **Select Action** menu and choose **Delete**. SmartCare asks **Are you sure you want to delete this document for …?** Check the document before confirming. Afterwards, reopen **Documents** with the same filters and verify the intended row is gone. I reached this confirmation on `346580` and chose **Cancel**. The later [scratch tests](smartcare-exploration.md#interrupted-filing) confirmed deletion and readback on a separate disposable draft.

![Whole-document Delete confirmation with OK and Cancel buttons](images/smartcare/08-delete-document.png)

## 6. Recover from a lost session, stalled save, or interrupted edit

1. If **Save** is still spinning or the result is unclear, pause before pressing it again. Note the client, the document you were editing, and the intended diagnoses. If SmartCare reports another active session, return to the original tab if it is still open. If that session is gone, sign in again and confirm the chart.
2. In **Documents**, check **All Dates** and **All Statuses** for the saved record. Open the matching row and verify the status and exact diagnoses. Also check the top-bar briefcase labelled **Unsaved Changes** for pending work on that client.

   | What you find | What to do |
   | --- | --- |
   | An **In Progress** draft with the exact rows | Treat the save as complete and keep that draft. |
   | A known draft with partial or outdated rows | Review the pending changes and correct the same draft to the full intended list. Save once and reopen it to verify. |
   | A pending entry without a confirmed saved draft | Open it from **Unsaved Changes**, check the client and rows, then complete or discard it based on the corrected input. |
   | Several plausible drafts, a changed author or status, or an inaccessible chart | Pause and resolve which document belongs to the filing before retrying. |
   | An accessible chart with a confirmed empty result in both places | Start one new document after checking the filters and input. |

3. To abandon your own pending edits, close the editor. At **Do you want to save the current data?**, **No** discards the pending edits, **Yes** saves them, and **Cancel** returns to the editor. Reopen the saved document and check the rows after discarding.

**Verified recovery drill.** I inserted `F41.1` into `346580` without pressing **Save**. The briefcase showed one pending item, and a browser reload restored the editor with the pending row and badge intact. I removed the pending row, closed the editor, chose **No**, and reopened `346580`. Its saved list still contained only `F33.1`, and the pending count was zero. Later training trials exercised SmartCare's expiry path, lost save responses, and a stale save from a second browser context. [Shared-session findings](smartcare-exploration.md#working-alongside-a-clinician)

![Unsaved Changes briefcase showing a pending Diagnosis Document on the scratch chart](images/smartcare/09-unsaved-changes.png)

![Close prompt asking whether to save the current data, with Yes, No, and Cancel](images/smartcare/11-discard-unsaved.png)

## Assignment charts reviewed

These were the read-only observations before automated filing. See the [filing results](smartcare-exploration.md#assignment-runs) for the later A–D runs.

| Client | What the portal showed | What to do when filing |
| --- | --- | --- |
| A `14824` | Documents showed zero results with **All Dates** and **All Statuses**. | Recheck the chart and any pending work, then start a new draft. |
| B `14838` | Client Summary showed `F43.23` as Primary. The all-date list had 105 other documents and no **Diagnosis Document** row. | Record the existing chart diagnosis before deciding how to file the requested update. Check the new draft for any carried-forward rows. |
| C `14873` | The chart opened with a **Flag Alert**. The all-date list contained one **Signed** Diagnosis Document at version 1. | Review the alert and the signed document, then use a separate unsigned draft for any permitted update. |
| D `14840` | Documents showed zero results. The scratch code lookup for `F99.99` returned **No data to display**. | Resolve the exact code before opening or saving a draft. If the lookup still has no result, report the invalid input. |
