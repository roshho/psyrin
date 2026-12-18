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
  "unsigned_validation", "pending_delete", "draft_delete",
];
const chartReadOperations = ["documents_list", "documents_page", "document_editor", "pending_list", "pending_editor"];

function simulatedAccount(clientIds, operations) {
  return {
    role: "Synthetic restricted operator",
    sessionEvidence: "Simulated server binds this account and role to the test clinic and charts.",
    clientIds,
    operationEvidence: Object.fromEntries(operations.map(operation => [operation, chartReadOperations.includes(operation)
      ? { serverScope: "Simulated server constrains this operation to the enrolled chart.", clinicIdentity: "server_scope",
        ...(operation === "pending_list" ? { clientId: clientIds[0] } : {}) }
      : "Simulated server contract"])),
  };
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
  const support = 'const supportedOperations = ["catalog_lookup", ...chartReadOperations];';
  assert.ok(configured.includes(support), "Only catalog and chart-scoped reads are supported in the shipped artifacts.");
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

function loadPanel(tab) {
  const filename = join(dist, "smartcare.js");
  const { approval, simulateWrites } = approvalsByTab.get(tab);
  new vm.Script(sourceFor(filename, approval, simulateWrites), { filename }).runInContext(tab);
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
  openTab, loadPanel, loadModule, catalogApproval, legacyApproval,
  hiddenInput, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow,
};
