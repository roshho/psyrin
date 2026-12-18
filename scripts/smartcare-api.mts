import "./smartcare-core.js";

export type SmartCareFilingInput = {
  clientId: string;
  diagnoses: readonly { icd10: string; type: string; severity?: string }[];
};

export type SmartCarePreflightResult =
  | { status: "input_cancelled" | "invalid_input"; reason: string }
  | { status: "preflight_failed"; clientId?: string; icd10?: string; reason: string }
  | SmartCareRequestFailure
  | { status: "draft_conflict"; clientId: string; documentIds: string[]; reason: string }
  | { status: "catalog_no_match" | "catalog_ambiguous"; clientId: string; icd10: string; reason: string }
  | { status: "filing_blocked"; clientId: string; matchingDocumentId?: string; reason: string };

export type SmartCareCatalogResult = {
  status: "catalog_resolved";
  mappings: { icd10: string; ICD10CodeId: number; SNOMEDCTCode: string; SNOMEDCTCodeId: number }[];
};

export type SmartCareOperation =
  | "catalog_lookup" | "documents_list" | "documents_page" | "document_editor" | "pending_editor"
  | "pending_list" | "draft_new" | "grid_delete" | "grid_insert" | "autosave" | "unsigned_save"
  | "unsigned_validation" | "draft_delete";

type SmartCareRequestDiagnostic = {
  reason: string;
  operation: SmartCareOperation;
  phase: SmartCarePhase;
  runRef?: string;
};

export type SmartCareRequestFailure = SmartCareRequestDiagnostic & {
  status: "scope_denied" | "session_unavailable" | "wrong_client";
};

export type SmartCareFilingResult = (
  | SmartCarePreflightResult
  | { status: "filed" | "already_filed"; clientId: string; documentId: string }
  | { status: "filing_failed"; clientId: string; reason: string }
  | { status: "recovery_required"; clientId: string; documentId?: string; pendingReviewId?: string; reason: string }
  | ({ status: "recovery_required"; clientId?: never; documentId?: never; pendingReviewId?: never } & SmartCareRequestDiagnostic)
) & { checkpointChanges?: string[]; pendingItemIds?: string[] };

export type SmartCarePhase = "preflight" | "check_chart" | "recovery" | "stage" | "save" | "verify";
export type SmartCareTiming = {
  elapsedMs: number;
  phase: SmartCarePhase;
  finished: boolean;
  phases: { phase: SmartCarePhase; elapsedMs: number }[];
  requests: { operation: string; elapsedMs: number; count: number }[];
};

export type SmartCareFilingOptions = {
  confirmedDiscardedPendingId?: string;
  // The sandbox runner does not request the account-wide Unsaved Changes list.
  reviewedAssignmentPending?: boolean;
  onTiming?: (timing: SmartCareTiming) => void;
};

export const fileDiagnosisDraft: (
  input: SmartCareFilingInput, options?: SmartCareFilingOptions,
) => Promise<SmartCareFilingResult> = globalThis.smartCareFileDiagnosisDraft;
