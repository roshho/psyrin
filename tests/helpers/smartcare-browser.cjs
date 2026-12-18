const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const location = new URL("https://smartcare.example/AppleseedSmartcareTrain/BasePages/Application.aspx");
const scripts = ["readback", "preflight", "file"].map(name => {
  const filename = resolve(__dirname, `../../dist/smartcare-${name}.js`);
  return new vm.Script(readFileSync(filename, "utf8"), { filename });
});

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

function pendingEntry({ id, clientId, documentId, screen = "978", html, token }) {
  const filters = token ? `%5e%23text%3dPsyrinFilingAttempt%3d${token}` : "";
  return html ?? `<a href="#" onclick="OpenUnsavedChangesDocument(0,${screen},unescape('Training%20draft'),0,
    unescape('Training%20Client'),${clientId},${clientId},0,unescape('Diagnosis%20Document'),0,${id},${documentId},
    '/AppleseedSmartcareTrain/',unescape('${filters}'))">
    Training draft</a>`.replaceAll("\n", " ");
}

function editor(document, clientId) {
  const rows = document.diagnoses.map(({ icd10, type, severity }, index) =>
    `<tr id="ctl00_DiagnosisDocumentTabPage_GridViewInsert_DXDataRow${index}">
      <td></td><td></td><td></td><td>${index + 1}</td><td>${icd10}</td><td></td>
      <td></td><td></td><td></td><td>${type}</td><td>${severity ?? ""}</td></tr>`);
  return hiddenInput("ctl00_Hidden_ClientId", clientId) + metadata(document.metadata ?? {
    ObjectDocumentInformation: { DocumentId: document.documentId, CurrentVersionStatusName: document.status },
  }) + `<script>var doc = "${String.raw`\u003cDocumentId\u003e`}${document.documentId}${String.raw`\u003c/DocumentId\u003e`}";</script>
    <table>${rows.join("")}</table>`;
}

function openTab(t, globals, timestamp = "training-tab") {
  const window = new JSDOM(hiddenInput("ctl00_hiddenFieldHistoryXML", "<History/>") +
    hiddenInput("BrowserWindowTimeStamp", timestamp), { url: location.href }).window;
  t.after(() => window.close());
  const tab = vm.createContext({
    location, URL, URLSearchParams, AbortSignal, Blob, TextEncoder, performance, crypto: webcrypto,
    document: window.document, DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer,
    localStorage: window.localStorage,
    ...globals,
  });
  for (const script of scripts) script.runInContext(tab);
  return tab;
}

function loadPanel(tab) {
  const filename = resolve(__dirname, "../../dist/smartcare.js");
  new vm.Script(readFileSync(filename, "utf8"), { filename }).runInContext(tab);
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

module.exports = { openTab, loadPanel, hiddenInput, metadata, documentGrid, pendingEntry, editor, parseDiagnosisRow };
