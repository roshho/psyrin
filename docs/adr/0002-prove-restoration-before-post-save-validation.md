# Prove restoration before relying on post-save validation

SmartCare can validate a saved Diagnosis Document while it remains In Progress. When a filing path requires saving before it can validate, verify that the script can restore the starting state through direct HTTP requests before attempting that path. This makes safe restoration a prerequisite for filing on assignment charts, even when the HTTP save and readback already work.

Use fresh SmartCare reads to confirm that no active draft or pending edit remains from a rolled-back creation. For a rolled-back edit, confirm the same document is In Progress with its prior ordered rows and no additional pending edit. Preserve unrelated records and let SmartCare retain its audit history. After session loss, resume recovery only after confirming the session, target, and expected filing state. External draft changes require operator review.
