# SmartCare diagnosis filing

This context covers recording a requested set of diagnoses in a SmartCare training chart for clinician review.

## Language

**Client**:
A person with a SmartCare chart, identified by a SmartCare client ID.
_Avoid_ Patient, account

**Chart diagnosis**:
A diagnosis shown on the client's Client Summary. A diagnosis can appear there even when the Documents list has no Diagnosis Document.

**Diagnosis Document**:
A SmartCare document containing the diagnosis rows for a client. Each row records an ICD-10 code, a diagnosis type, and an optional severity.

**In Progress**:
SmartCare's status for a saved, unsigned Diagnosis Document available for clinician review.
_Avoid_ Pending, complete

**Unsaved Changes**:
SmartCare's queue of pending edits. An item can represent a new Diagnosis Document or edits to an existing one.

**Filing**:
Recording the requested diagnoses for a client as an In Progress Diagnosis Document.

**Filing-owned draft**:
An In Progress Diagnosis Document established as having been created by the filing. A matching draft may satisfy the request without becoming filing-owned.
