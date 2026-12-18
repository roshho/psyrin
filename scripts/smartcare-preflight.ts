type SmartCarePreflightResult = import("./smartcare-api.mjs").SmartCarePreflightResult;
type SmartCareCatalogResult = import("./smartcare-api.mjs").SmartCareCatalogResult;
type SmartCareFilingInput = import("./smartcare-api.mjs").SmartCareFilingInput;

type SmartCareFilingSource = { file: Blob | undefined } | { input: unknown };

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

declare var smartCarePreflight: (file?: Blob) => Promise<SmartCarePreflightResult | SmartCareCatalogResult>;
declare var smartCareParseFiling: (source: SmartCareFilingSource) => Promise<SmartCareFilingInput | SmartCarePreflightResult>;
declare var smartCarePrepare: (
  input: SmartCareFilingInput, run: SmartCareRun,
) => Promise<SmartCarePreflightResult | SmartCarePreparedInput>;
declare var smartCareInspectDrafts: (
  input: SmartCareFilingInput, documents: SmartCareDocument[], run: SmartCareRun,
) => Promise<SmartCareDraftInspection>;

var smartCareDiagnosisTypes = new Map([["Primary", 140], ["Additional", 142], ["Provisional", 141]]);
var smartCareDiagnosisSeverities = new Map<string, number | null>([["", null], ["Low", 150], ["Medium", 151], ["High", 152]]);

(() => {
  // These pairs occur in scratch document 346567, which SmartCare validated while In Progress.
  const scratchMappings = new Map<string, readonly [number, string]>([
    ["F33.1", [69991, "16264901000119109"]],
    ["F41.1", [70013, "191708009"]],
    ["Z59.00", [74477, "105526001"]],
  ]);

  globalThis.smartCarePrepare = (input, run) => prepare(input, run, "filing");

  globalThis.smartCareParseFiling = async source => {
    try {
      if ("file" in source) {
        let file: Blob | undefined;
        try {
          file = source.file ?? await pickDiagnosisFile();
        } catch {
          return { status: "preflight_failed", reason: "Could not open the JSON file picker. Pass the selected File directly." };
        }
        if (!file) return { status: "input_cancelled", reason: "No diagnosis file was selected." };
        source = { input: JSON.parse(await file.text()) };
      }
      return parseFilingInput(source.input);
    } catch (error) {
      const reason = error instanceof InvalidFilingInput ? error.message : "Use a readable JSON diagnosis file.";
      return { status: "invalid_input", reason };
    }
  };

  async function prepare(input: SmartCareFilingInput, run: SmartCareRun, mode: "filing"): Promise<SmartCarePreflightResult | SmartCarePreparedInput>;
  async function prepare(input: SmartCareFilingInput, run: SmartCareRun, mode: "preflight"): Promise<SmartCarePreflightResult | SmartCarePreparedInput | SmartCareCatalogResult>;
  async function prepare(input: SmartCareFilingInput, run: SmartCareRun, mode: "filing" | "preflight") {
    const { clientId } = input;
    try {
      run.requireOperation(clientId, "catalog_lookup");
      if (mode === "filing") run.requireFiling(clientId);
      let documents: SmartCareDocument[] | undefined;
      if (mode === "filing" || (run.permits(clientId, "documents_list") && run.permits(clientId, "documents_page"))) {
        const list = await readSmartCare({ clientId, allDates: true }, run);
        if (list.status !== "listed") return reportReadbackFailure(list, clientId);
        documents = list.documents;
      }

      const catalog = await checkCatalog(input, run);
      if (!(catalog instanceof Map)) return catalog;
      if (documents) return { status: "prepared" as const, ...input, documents, mappings: catalog };
      return {
        status: "catalog_resolved" as const,
        mappings: [...catalog].map(([icd10, mapping]) => ({
          icd10, ICD10CodeId: mapping.ICD10CodeId,
          SNOMEDCTCode: mapping.SNOMEDCTCode, SNOMEDCTCodeId: mapping.SNOMEDCTCodeId,
        })),
      };
    } catch (error) {
      if (error instanceof SmartCareContextError) return error.failure;
      return { status: "preflight_failed" as const, reason: "An unexpected error prevented SmartCare preflight from completing." };
    }
  }

  globalThis.smartCarePreflight = async function smartCarePreflight(file) {
    if (!globalThis.document || !globalThis.location || typeof startSmartCareRun !== "function") {
      return { status: "preflight_failed", reason: "Open the SmartCare browser tab and load smartcare-readback.js before preflight." };
    }
    const run = startSmartCareRun("preflight");
    const input = await smartCareParseFiling({ file });
    if ("status" in input) return input;
    const prepared = await prepare(input, run, "preflight");
    if (prepared.status !== "prepared") return prepared;
    const { clientId, documents } = prepared;
    try {
      const draft = await smartCareInspectDrafts(prepared, documents, run);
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

  globalThis.smartCareInspectDrafts = async function smartCareInspectDrafts({ clientId, diagnoses }, documents, run) {
    const candidates = documents.filter(document => document.status === "In Progress");
    const draft = candidates[0];
    if (!draft) return { status: "no_draft" };
    const documentIds = candidates.map(document => document.documentId);
    if (candidates.length > 1) {
      return { status: "draft_conflict", clientId, documentIds, reason: "Multiple In Progress drafts were returned." };
    }

    const readback = await readSmartCare({ clientId, documentId: draft.documentId, diagnoses, allDates: true }, run);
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
    const diagnoses = Array.from(value.diagnoses, (row: unknown, index) => {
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
    run: SmartCareRun,
  ): Promise<SmartCarePreflightResult | Map<string, SmartCareCatalogMapping>> {
    const mappings = new Map<string, SmartCareCatalogMapping>();

    for (const icd10 of new Set(diagnoses.map(row => row.icd10))) {
      let json: unknown;
      try {
        const responseText = await run.lookupCatalog(clientId, icd10);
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
      if (typeof mapping.SNOMEDCTCode !== "string" || !/^[1-9]\d*$/.test(mapping.SNOMEDCTCode) ||
          !Number.isSafeInteger(mapping.SNOMEDCTCodeId) || mapping.SNOMEDCTCodeId < 1 ||
          typeof mapping.SNOMEDCTDescription !== "string" || typeof mapping.DSMDescription !== "string" ||
          !["Y", "N"].includes(mapping.Billable)) {
        return { status: "preflight_failed", clientId, icd10, reason: "The selected SmartCare catalog entry is incomplete." };
      }
      const { ICD10CodeId, SNOMEDCTCode, SNOMEDCTCodeId, SNOMEDCTDescription, DSMDescription, Billable } = mapping;
      mappings.set(icd10, { ICD10CodeId, SNOMEDCTCode, SNOMEDCTCodeId, SNOMEDCTDescription, DSMDescription, Billable });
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
    if ("operation" in result) return result;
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
