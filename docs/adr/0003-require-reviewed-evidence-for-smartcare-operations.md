# Require reviewed evidence for SmartCare operations

[ADR 0004](0004-enable-the-appleseed-assignment-sandbox.md) records the assignment-specific profile. The general deployment policy below continues to apply elsewhere.

## Context

SmartCare IDs can overlap across deployments. The signed-in page exposes the active chart and session details, while some private HTTP operations resolve their target from shared session state. The operator's broader SmartCare permissions can exceed the scope approved for filing. The same update route can reject validation before saving or after creating an In Progress draft. [ADR 0002](0002-prove-restoration-before-post-save-validation.md) requires direct restoration for any filing that relies on post-save validation.

## Decision

Ship an empty deployment policy. The integration owner reviews each enrollment for the exact HTTPS origin and application base, training clinic, effective account and role, authorized charts, and expiration. Enrollment requires independent evidence that the authenticated session is bound to the approved account and clinic and that each operation enforces its reviewed scope and effect when applied. The shared request boundary checks that policy for every operation and verifies response identity before using its data. Operation-specific requirements live in the [request inventory](../smartcare-request-inventory.md).

Approve unsigned save only when independent evidence establishes that the exact update remains unsigned and a definitively processed validation rejection leaves no active pending edit from the attempt, including when it saves a draft. A saved rejection also requires a separately approved rollback that can delete the filing-owned In Progress draft at its exact verified revision. Fresh scoped Documents and Unsaved Changes reads must confirm the starting state. Contradictory results or surviving pending work stop the run with `recovery_required` and preserve the checkpoint. An interrupted write can still use the operator-confirmed pending recovery workflow when its ownership and starting state can be established.

## Alternatives and consequences

Authorizing an entire deployment by host or relying on the active chart and response checks would leave requests dependent on SmartCare's ambient session for access control. Fetching a broad pending list and filtering it locally would expose records before the scope check. Allowing automated pending deletion would require its own guarantee of scope, ownership, and unchanged contents at the point of use. That guarantee remains unverified, so `pending_delete` stays disabled.

The empty policy means the shipped scripts cannot access SmartCare until explicitly enrolled. New filing write support and its evidence are exercised only in simulated tests. Enabling a live operation requires its reviewed server guarantees, including any required restoration contract.

## Assignment sandbox demo

The assignment authorizes writes to synthetic training charts. Its separate launcher compiles a pinned pre-enrollment runner and limits it to the exact sandbox application in a dedicated browser profile. This decision applies to the current integration build. [Assignment brief](../instructions.md) · [Sandbox launcher](../../README.md#run-the-live-sandbox-demo)
