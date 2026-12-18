import "./smartcare-core.js";

export type SmartCareFilingInput = {
  clientId: string;
  diagnoses: readonly { icd10: string; type: string; severity?: string }[];
};

export type SmartCarePreflightResult =
  | { status: "input_cancelled" | "invalid_input"; reason: string }
  | { status: "preflight_failed"; clientId?: string; icd10?: string; reason: string }
  | { status: "session_unavailable" | "wrong_client"; clientId: string; reason: string }
  | { status: "draft_conflict"; clientId: string; documentIds: string[]; reason: string }
  | { status: "catalog_no_match" | "catalog_ambiguous"; clientId: string; icd10: string; reason: string }
  | { status: "filing_blocked"; clientId: string; matchingDocumentId?: string; reason: string };

export type SmartCareFilingResult = (
  | SmartCarePreflightResult
  | { status: "filed" | "already_filed"; clientId: string; documentId: string }
  | { status: "filing_failed"; clientId: string; reason: string }
  | { status: "recovery_required"; clientId: string; documentId?: string; pendingReviewId?: string; reason: string }
) & { checkpointChanges?: string[] };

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
  onTiming?: (timing: SmartCareTiming) => void;
};

export const fileDiagnosisDraft: (
  input: SmartCareFilingInput, options?: SmartCareFilingOptions,
) => Promise<SmartCareFilingResult> = globalThis.smartCareFileDiagnosisDraft;
