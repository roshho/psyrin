type SmartCarePreflightResult =
  | { status: "input_cancelled" | "invalid_input"; reason: string }
  | { status: "preflight_failed"; clientId?: string; icd10?: string; reason: string }
  | { status: "session_unavailable" | "wrong_client"; clientId: string; reason: string }
  | { status: "draft_conflict"; clientId: string; documentIds: string[]; reason: string }
  | { status: "catalog_no_match" | "catalog_ambiguous"; clientId: string; icd10: string; reason: string }
  | { status: "filing_blocked"; clientId: string; matchingDocumentId?: string; reason: string };

type SmartCareFilingInput = {
  clientId: string;
  diagnoses: SmartCareDiagnosisInput[];
};

type SmartCareDraftInspection = SmartCarePreflightResult
  | { status: "no_draft" }
  | { status: "matching_draft"; documentId: string };

type SmartCareCatalogMapping = {
  ICD10CodeId: number;
  SNOMEDCTCode: string;
  SNOMEDCTCodeId: number;
  SNOMEDCTDescription: string;
  DSMDescription: string;
  Billable: string;
};

type SmartCarePreparedInput = SmartCareFilingInput & {
  status: "prepared";
  documents: SmartCareDocument[];
  mappings: Map<string, SmartCareCatalogMapping>;
};

declare var smartCarePreflight: (file?: Blob) => Promise<SmartCarePreflightResult>;
declare var smartCarePrepare: (file?: Blob) => Promise<SmartCarePreflightResult | SmartCarePreparedInput>;
declare var smartCareInspectDrafts: (
  input: SmartCareFilingInput, documents: SmartCareDocument[],
) => Promise<SmartCareDraftInspection>;

var smartCareDiagnosisTypes = new Map([["Primary", 140], ["Additional", 142], ["Provisional", 141]]);
var smartCareDiagnosisSeverities = new Map<string, number | null>([["", null], ["Low", 150], ["Medium", 151], ["High", 152]]);

(() => {
  const catalogPath = "/AppleseedSmartcareTrain/ICD10Diagnosis/GenericHandlers/ICDTenDiagnosisDocumentHandler.ashx";
  // These pairs occur in scratch document 346567, which SmartCare validated while In Progress.
  const scratchMappings = new Map<string, readonly [number, string]>([
    ["F33.1", [69991, "16264901000119109"]],
    ["F41.1", [70013, "191708009"]],
    ["Z59.00", [74477, "105526001"]],
  ]);

  globalThis.smartCarePrepare = async function smartCarePrepare(file) {
    try {
      file ??= await pickDiagnosisFile();
    } catch {
      return { status: "preflight_failed", reason: "Could not open the JSON file picker. Pass the selected File directly." };
    }
    if (!file) return { status: "input_cancelled", reason: "No diagnosis file was selected." };

    let input: SmartCareFilingInput;
    try {
      input = parseFilingInput(JSON.parse(await file.text()));
    } catch (error) {
      const reason = error instanceof InvalidFilingInput ? error.message : "Use a readable JSON diagnosis file.";
      return { status: "invalid_input", reason };
    }

    const { clientId } = input;
    try {
      if (typeof globalThis.smartCareReadback !== "function") {
        return { status: "preflight_failed", reason: "Load smartcare-readback.js before smartcare-preflight.js." };
      }

      const context = smartCareContext();
      const list = await globalThis.smartCareReadback({ clientId, allDates: true });
      if (list.status !== "listed") return reportReadbackFailure(list, clientId);

      const catalog = await checkCatalog(input, context);
      if (!(catalog instanceof Map)) return catalog;
      return { status: "prepared", ...input, documents: list.documents, mappings: catalog };
    } catch (error) {
      if (error instanceof SmartCareContextError) return { status: error.status, clientId, reason: error.message };
      return { status: "preflight_failed", reason: "An unexpected error prevented SmartCare preflight from completing." };
    }
  };

  globalThis.smartCarePreflight = async function smartCarePreflight(file) {
    const prepared = await smartCarePrepare(file);
    if (prepared.status !== "prepared") return prepared;
    const { clientId, documents } = prepared;
    try {
      const draft = await smartCareInspectDrafts(prepared, documents);
      if (draft.status === "no_draft") {
        return {
          status: "filing_blocked",
          clientId,
          reason: "No In Progress draft was found. Filing also requires a pending-edits check and a verified write path.",
        };
      }
      if (draft.status !== "matching_draft") return draft;
      return {
        status: "filing_blocked",
        clientId,
        matchingDocumentId: draft.documentId,
        reason: "The draft rows match. Unsigned validation and a pending-edits check are still required.",
      };
    } catch {
      return { status: "preflight_failed", reason: "An unexpected error prevented SmartCare preflight from completing." };
    }
  };

  globalThis.smartCareInspectDrafts = async function smartCareInspectDrafts({ clientId, diagnoses }, documents) {
    const candidates = documents.filter(document => document.status === "In Progress");
    const draft = candidates[0];
    if (!draft) return { status: "no_draft" };
    const documentIds = candidates.map(document => document.documentId);
    if (candidates.length > 1) {
      return { status: "draft_conflict", clientId, documentIds, reason: "Multiple In Progress drafts were returned." };
    }

    const readback = await smartCareReadback({ clientId, documentId: draft.documentId, diagnoses, allDates: true });
    if (readback.status === "mismatch") {
      return { status: "draft_conflict", clientId, documentIds, reason: "The saved draft differs from the requested diagnoses." };
    }
    if (readback.status !== "verified") return reportReadbackFailure(readback, clientId);
    if (readback.document.version !== draft.version) {
      return { status: "draft_conflict", clientId, documentIds, reason: "The draft version changed during the readback checks." };
    }
    return { status: "matching_draft", documentId: draft.documentId };
  };

  class InvalidFilingInput extends Error {}

  function parseFilingInput(value: unknown): SmartCareFilingInput {
    if (!isJsonObject(value) || typeof value.clientId !== "string" || !/^[1-9]\d*$/.test(value.clientId)) {
      throw new InvalidFilingInput("Provide clientId as a string of digits for the SmartCare chart.");
    }
    if (!Array.isArray(value.diagnoses) || value.diagnoses.length === 0) {
      throw new InvalidFilingInput("Provide at least one diagnosis in the diagnoses array.");
    }
    const diagnoses = value.diagnoses.map((row: unknown, index: number) => {
      if (!isJsonObject(row) || typeof row.icd10 !== "string" || typeof row.type !== "string") {
        throw new InvalidFilingInput(`Diagnosis ${index + 1} needs an ICD-10 code and a type.`);
      }
      const icd10 = row.icd10.trim().toUpperCase();
      const type = row.type.trim();
      if (!/^[A-Z][0-9][A-Z0-9](?:\.[A-Z0-9]{1,4})?$/.test(icd10)) {
        throw new InvalidFilingInput(`Diagnosis ${index + 1} has an invalid ICD-10 code format.`);
      }
      if (!smartCareDiagnosisTypes.has(type)) {
        throw new InvalidFilingInput(`Diagnosis ${index + 1} needs a SmartCare diagnosis type.`);
      }
      const severity = typeof row.severity === "string" ? row.severity.trim() : row.severity;
      if (severity !== undefined && (typeof severity !== "string" || !smartCareDiagnosisSeverities.has(severity))) {
        throw new InvalidFilingInput(`Diagnosis ${index + 1} needs a SmartCare severity when one is supplied.`);
      }
      return { icd10, type, severity };
    });
    return { clientId: value.clientId, diagnoses };
  }

  function isJsonObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  async function checkCatalog(
    { clientId, diagnoses }: SmartCareFilingInput,
    context: ReturnType<typeof smartCareContext>,
  ): Promise<SmartCarePreflightResult | Map<string, SmartCareCatalogMapping>> {
    const mappings = new Map<string, SmartCareCatalogMapping>();
    const url = new URL(catalogPath, location.origin);

    for (const icd10 of new Set(diagnoses.map(row => row.icd10))) {
      const requestParametersValues = [
        "CustomAction=TypeSearchICDKeyword",
        "DXSearchPreference1=0",
        "DXSearchPreference2=0",
        "DXSearchPreference3=0",
        "SearchType=ICDCode",
        `SearchKeyWord=${icd10}`,
      ].join("^");
      let json: unknown;
      try {
        const responseText = await smartCarePost(url, { requestParametersValues },
          () => assertSmartCareContext(context, clientId, "catalog lookup"));
        json = JSON.parse(responseText);
      } catch (error) {
        if (error instanceof SmartCareContextError) throw error;
        return { status: "preflight_failed", clientId, icd10, reason: "The SmartCare catalog lookup could not be read." };
      }
      if (!Array.isArray(json) || json.some(row => !isJsonObject(row) || typeof row.ICD10Code !== "string")) {
        return { status: "preflight_failed", clientId, icd10, reason: "SmartCare returned an unrecognized catalog response." };
      }
      const matches = json.filter(row => row.ICD10Code === icd10 || row.ICD10Code === `${icd10}*`);
      if (matches.length === 0) {
        return { status: "catalog_no_match", clientId, icd10, reason: "The SmartCare catalog returned no exact code match." };
      }
      const verified = scratchMappings.get(icd10);
      const recordedMatch = verified && matches.find(row =>
        row.ICD10CodeId === verified[0] && row.SNOMEDCTCode === verified[1]);
      const only = matches[0];
      const singleExactMatch = !verified && matches.length === 1 && only.ICD10Code === icd10 &&
        Number.isSafeInteger(only.ICD10CodeId) && only.ICD10CodeId > 0;
      if (!recordedMatch && !singleExactMatch) {
        return { status: "catalog_ambiguous", clientId, icd10, reason: "No verified mapping could be selected for the exact code." };
      }
      const mapping = recordedMatch || only;
      if (typeof mapping.SNOMEDCTCode !== "string" || !Number.isSafeInteger(mapping.SNOMEDCTCodeId) ||
          typeof mapping.SNOMEDCTDescription !== "string" || typeof mapping.DSMDescription !== "string" ||
          !["Y", "N"].includes(mapping.Billable)) {
        return { status: "preflight_failed", clientId, icd10, reason: "The selected SmartCare catalog entry is incomplete." };
      }
      mappings.set(icd10, mapping);
    }
    return mappings;
  }

  function pickDiagnosisFile(): Promise<File | undefined> {
    return new Promise(resolve => {
      const picker = document.createElement("input");
      picker.type = "file";
      picker.accept = "application/json,.json";
      picker.addEventListener("change", () => resolve(picker.files?.[0]), { once: true });
      picker.addEventListener("cancel", () => resolve(undefined), { once: true });
      picker.showPicker();
    });
  }

  function reportReadbackFailure(result: SmartCareReadbackResult, clientId: string): SmartCarePreflightResult {
    if (result.status === "session_unavailable" || result.status === "wrong_client") {
      return { status: result.status, clientId, reason: result.reason };
    }
    if (result.status === "not_in_list_response" || result.status === "not_in_progress") {
      const documentId = result.status === "not_in_progress" ? result.document.documentId : result.documentId;
      return {
        status: "draft_conflict", clientId, documentIds: [documentId], reason: "The draft could not be confirmed as In Progress.",
      };
    }
    return {
      status: "preflight_failed",
      reason: "reason" in result ? result.reason : "SmartCare did not return the requested readback.",
    };
  }
})();
