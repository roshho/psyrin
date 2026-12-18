const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const location = new URL("https://smartcare.example/AppleseedSmartcareTrain/BasePages/Application.aspx");
const dist = resolve(__dirname, "../../dist");
const approvalsByTab = new WeakMap();
const legacyOperations = [
  "catalog_lookup", "documents_list", "documents_page", "document_editor", "pending_editor",
  "pending_list", "draft_new", "grid_delete", "grid_insert", "autosave", "unsigned_save",
  "draft_delete",
];
const chartReadOperations = ["documents_list", "documents_page", "document_editor", "pending_list", "pending_editor"];

function simulatedAccount(clientIds, operations) {
  return {
    role: "Synthetic restricted operator",
    sessionEvidence: "Simulated server binds this account and role to the test clinic and charts.",
    clientIds,
    operationEvidence: Object.fromEntries(operations.map(operation => [operation, simulatedEvidence(operation, clientIds[0])])),
  };
}

function simulatedEvidence(operation, clientId) {
  if (chartReadOperations.includes(operation)) return {
    serverScope: "Simulated server constrains this operation to the enrolled chart.", clinicIdentity: "server_scope",
    ...(operation === "document_editor" ? {
      revisionDataset: "optional", filingOwnership: "Synthetic editor confirms the originally persisted filing and operator.",
    } : {}),
    ...(operation === "pending_list" ? { clientId, filingReference: "Synthetic server preserves the original pending reference." } : {}),
  };
  if (operation === "draft_delete") return {
    targetAtUse: "Synthetic server checks clinic, chart, operator, saved revision, starting Documents and pending state at deletion.",
  };
  if (["draft_new", "grid_delete", "grid_insert", "autosave", "unsigned_save"].includes(operation)) return {
    targetAtUse: "Synthetic server enforces the original clinic, operator, chart and expected draft state when applying the write.",
    receiptBinding: "Synthetic server binds the receipt to the original scope, operation and write target.",
    ...(operation === "unsigned_save" ? {
      unsignedValidation: "Synthetic update on the checked pending item validates and can persist only an In Progress draft.",
      rejectionCleanup: "Synthetic processed validation rejection consumes the pending edit whether or not a draft was saved.",
    } : {}),
  };
  return "Simulated server contract";
}

const catalogApproval = {
  origin: location.origin,
  applicationBase: "/AppleseedSmartcareTrain",
  environment: "training",
  clinic: "Synthetic clinic",
  validUntil: "2099-01-01T00:00:00.000Z",
  accounts: { 81: simulatedAccount(["4101"], ["catalog_lookup"]) },
};

const legacyApproval = {
  ...catalogApproval,
  accounts: {
    1: simulatedAccount(["14815", "14824", "14838", "14840", "14873"], legacyOperations),
    2: simulatedAccount(["14815"], legacyOperations),
    51: simulatedAccount(["14824"], legacyOperations),
    52: simulatedAccount(["14824"], legacyOperations),
  },
};

function sourceFor(filename, approval, simulateWrites = approval === legacyApproval) {
  const source = readFileSync(filename, "utf8");
  if (!approval) return source;
  // Install static evidence only in the isolated test artifact, before any page code is evaluated.
  const enrollment = "const approvedDeployments = [];";
  assert.ok(source.includes(enrollment), "The build must ship with an empty deployment policy.");
  const configured = source.replace(enrollment, `const approvedDeployments = ${JSON.stringify([approval])};`);
  if (!simulateWrites) return configured;
  const support = 'const supportedOperations = ["catalog_lookup", ...chartReadOperations, "draft_delete"];';
  assert.ok(configured.includes(support), "New filing writes and pending deletion must remain disabled in the shipped artifacts.");
  return configured.replace(support, `const supportedOperations = ${JSON.stringify(legacyOperations)};`);
}

async function loadModule(t, approval) {
  const directory = mkdtempSync(join(tmpdir(), "psyrin-api-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const api = "smartcare-api.mjs";
  const core = "smartcare-core.js";
  copyFileSync(join(dist, api), join(directory, api));
  writeFileSync(join(directory, core), sourceFor(join(dist, core), approval));
  return import(pathToFileURL(join(directory, api)).href);
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function hiddenInput(id, value) {
  return `<input type="hidden" id="${id}" value="${escapeHtml(value)}">`;
}

function metadata(data) {
  return hiddenInput("ctl00_HiddenFieldPageResponse",
    `##STARTPAGERESPONSEVALUE##${JSON.stringify(data)}##ENDPAGERESPONSEVALUE##`);
}

function documentGrid(documents) {
  const rows = documents.map(({ documentId, status, version, name = "Diagnosis Document" }) => {
    const screen = name === "Diagnosis Document" ? 978 : 100;
    return `<tr><td></td><td><span class="GridLinks" title="${name}"
      onclick="OpenDocument(0, ${screen}, ${documentId}, 0)">${name}</span></td>
      <td></td><td>${status}</td><td>${version}</td></tr>`;
  });
  return `<table id="GridViewDocumentListRadGrid">${rows.join("")}</table>`;
}

function pendingEntry({ id, clientId, documentId, linkedDocumentId = "0", screen = "978", html, token }) {
  const filters = token ? `%5e%23text%3dPsyrinFilingAttempt%3d${token}` : "";
  return html ?? `<a href="#" onclick="OpenUnsavedChangesDocument(0,${screen},unescape('Training%20draft'),0,
    unescape('Training%20Client'),${clientId},${clientId},${linkedDocumentId},unescape('Diagnosis%20Document'),0,${id},${documentId},
    '/AppleseedSmartcareTrain/',unescape('${filters}'))">
    Training draft</a>`.replaceAll("\n", " ");
}

function filingScope(approval, clientId, operator) {
  return [approval.origin, approval.applicationBase, approval.clinic, clientId, operator];
}

function filingCheckpointKey(approval, clientId, operator) {
  return `psyrin:filing:v2:${JSON.stringify(filingScope(approval, clientId, operator))}`;
}

function simulatedStorage(records, methods = {}) {
  return new Proxy({
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
    ...methods,
  }, {
    ownKeys: () => [...records.keys()],
    getOwnPropertyDescriptor: (_target, key) => records.has(key) ? { enumerable: true, configurable: true } : undefined,
  });
}

function receiptIdentity(approval, clientId, operator, history, action) {
  return { ClientId: clientId, ClinicId: approval.clinic, OperatorId: operator, HistoryId: history, ScreenId: 978, Action: action };
}

function stageReceipt(approval, clientId, operator, history, action, fields) {
  return metadata({ ...receiptIdentity(approval, clientId, operator, history, action),
    DocumentId: 0, RequestProcessed: true, ErrorInfo: "", ErrorHTML: "", ...fields });
}

function draftRevisionXml({ documentId, version, modified = "2026-04-01T18:15:00" }) {
  return `<DataSetDocumentMaster><Documents><DocumentId>${documentId}</DocumentId><ModifiedDate>${modified}</ModifiedDate></Documents>
    <DocumentVersions><DocumentId>${documentId}</DocumentId><DocumentVersionId>${documentId}</DocumentVersionId>
    <RevisionNumber>${version}</RevisionNumber><ModifiedDate>${modified}</ModifiedDate></DocumentVersions></DataSetDocumentMaster>`;
}

function editor(document, clientId, scope = {}) {
  const rows = document.diagnoses.map(({ icd10, type, severity }, index) =>
    `<tr id="ctl00_DiagnosisDocumentTabPage_GridViewInsert_DXDataRow${index}">
      <td></td><td></td><td></td><td>${index + 1}</td><td>${icd10}</td><td></td>
      <td></td><td></td><td></td><td>${type}</td><td>${severity ?? ""}</td></tr>`);
  return hiddenInput("ctl00_Hidden_ClientId", clientId) + metadata(document.metadata ?? {
    ObjectDocumentInformation: { DocumentId: document.documentId, CurrentVersionStatusName: document.status },
    ...scope,
  }) + `<script>var doc = "${String.raw`\u003cDocumentId\u003e`}${document.documentId}${String.raw`\u003c/DocumentId\u003e`}";</script>
    <table id="ctl00_DiagnosisDocumentTabPage_GridViewInsert">${rows.join("")}</table>`;
}

function pendingEditor(id, diagnoses, approval, clientId) {
  return editor({ documentId: "0", status: "New", diagnoses }, clientId, {
    ClinicId: approval.clinic, ClientId: clientId, UnsavedChangeId: id, ScreenWithUnsavedChanges: "Y",
  });
}

function openTab(t, globals, { timestamp = "training-tab", approval, simulateWrites = approval === legacyApproval,
  address = location.href } = {}) {
  if (approval === legacyApproval) {
    const operator = String(globals.ApplicationLoggedInUserID);
    const account = approval.accounts[operator];
    const clientId = String(globals.ClientID);
    if (account?.clientIds.includes(clientId)) {
      approval = { ...approval, accounts: { ...approval.accounts, [operator]: { ...account, operationEvidence: {
        ...account.operationEvidence, pending_list: { ...account.operationEvidence.pending_list, clientId },
      } } } };
    }
  }
  const window = new JSDOM(hiddenInput("ctl00_hiddenFieldHistoryXML", "<History/>") +
    hiddenInput("BrowserWindowTimeStamp", timestamp), { url: address }).window;
  t.after(() => window.close());
  const tab = vm.createContext({
    location: window.location, URL, URLSearchParams, AbortSignal, Blob, TextEncoder, performance, crypto: webcrypto,
    document: window.document, DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer,
    localStorage: window.localStorage,
    ...globals,
  });
  for (const name of ["readback", "preflight", "file"]) {
    const filename = join(dist, `smartcare-${name}.js`);
    const source = name === "readback" ? sourceFor(filename, approval, simulateWrites) : sourceFor(filename);
    new vm.Script(source, { filename }).runInContext(tab);
  }
  approvalsByTab.set(tab, { approval, simulateWrites });
  return tab;
}

function panelSource(tab) {
  const { approval, simulateWrites } = approvalsByTab.get(tab);
  return sourceFor(join(dist, "smartcare.js"), approval, simulateWrites);
}

function loadPanel(tab) {
  new vm.Script(panelSource(tab), { filename: "smartcare.js" }).runInContext(tab);
  const panel = tab.document.getElementById("psyrin-smartcare-panel").shadowRoot;
  const dialog = panel.querySelector("dialog");
  // JSDOM has no dialog top layer. Track the modal lifecycle in the fixture.
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  return panel;
}

function parseDiagnosisRow(tab, form, versionId = "-1") {
  const xml = new tab.DOMParser().parseFromString(form.get("xmlstring"), "application/xml");
  assert.equal(xml.documentElement.localName, "MainDataSet");
  const row = xml.querySelector("MainDataSet > DocumentDiagnosisCodes");
  assert.ok(row, "The grid request must contain a diagnosis XML row");
  const field = name => row.querySelector(name).textContent;
  assert.equal(field("DocumentVersionId"), versionId);
  assert.equal(field("PushToClientClinicalProblem"), "N");

  const type = { 140: "Primary", 142: "Additional", 141: "Provisional" }[field("DiagnosisType")];
  assert.ok(type, "The grid request must use the SmartCare diagnosis type ID");
  const severityElement = row.querySelector("Severity");
  const severity = { 150: "Low", 151: "Medium", 152: "High" }[severityElement.textContent];
  if (!severity) assert.equal(severityElement.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "nil"), "true");

  return {
    icd10: field("ICD10Code"), icd10Id: field("ICD10CodeId"), snomedCode: field("SNOMEDCODE"),
    order: Number(field("DiagnosisOrder")), type, severity: severity ?? "",
  };
}

module.exports = {
  openTab, loadPanel, panelSource, loadModule, catalogApproval, legacyApproval,
  hiddenInput, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow,
  filingScope, filingCheckpointKey, receiptIdentity, stageReceipt, draftRevisionXml, pendingEditor, simulatedStorage,
};
