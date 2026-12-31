import { ml_dsa44 } from "/monitor/vendor/noble-mldsa.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const samples = {
  income_certificate: { certificate_no: "DEMO-INC-2026-004213", application_no: "DEMO-SRN-884210", applicant_name: "RAMESH K JADHAV", annual_income_inr: "120000", financial_year: "2026-27", purpose: "SCHOLARSHIP", issued_at: "2027-01-02" },
  caste_certificate: { certificate_no: "DEMO-CAS-2026-001187", application_no: "DEMO-SRN-771204", applicant_name: "ANITA S KALE", category: "OBC", purpose: "EDUCATION", issued_at: "2027-01-03" },
  birth_certificate: { certificate_no: "DEMO-BRT-2026-000981", registration_no: "DEMO-REG-2026-04417", child_name: "AARAV R DESHMUKH", date_of_birth: "2024-08-14", sex: "M", place_of_birth: "PUNE", issued_at: "2027-01-04" },
  land_extract_7_12: { extract_no: "DEMO-712-2027-000117", village: "BANER", gat_no: "117", hissa: "2", area_hectare: "0.40", holder_name: "SUNITA R PATIL", mutation_no: "M-42", mutation_date: "2026-11-12", issued_at: "2027-01-14" },
  rti_reply: { registration_no: "DEMO-RTI-2026-00417", public_authority: "PWD PUNE", cpio_designation: "DESK OFFICER", reply_date: "2026-12-20", pages: "2", sections_invoked: "NONE", subject: "ROAD REPAIRS 2025-26", issued_at: "2026-12-20" },
  tender_award: { tender_no: "DEMO-TND-2026-0031", work_name: "CANAL LINING KM 12-15", awardee: "SAHYADRI INFRA PVT LTD", award_value_inr: "4820000", award_date: "2026-12-18", authority: "IRRIGATION DEPT PUNE", issued_at: "2026-12-18" },
};

let token = sessionStorage.getItem("bharatlog.console.token") || "";
let params;
let keys;
let status;
let selectedType = "income_certificate";
let correction = null;
let revokeTarget = null;
let records = [];
let recordsLoaded = false;
let currentPdfUrl = null;
let detailOpener = null;

class ApiError extends Error {
  constructor(response, body) {
    super(body?.error?.message || "Cannot reach the server.");
    this.status = response.status;
    this.code = body?.error?.code;
    this.details = body?.error?.details || {};
  }
}

function localToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function api(path, options = {}, suppliedToken = token) {
  const headers = new Headers(options.headers || {});
  if (suppliedToken) headers.set("X-Console-Token", suppliedToken);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(path, { ...options, headers }).then(async (response) => {
    if (response.status === 401 && suppliedToken === token) lock("Session expired or token changed. Enter the token again.");
    if (!response.ok) {
      let body = {};
      try { body = await response.json(); } catch { /* error message below is generic */ }
      throw new ApiError(response, body);
    }
    return response;
  });
}

async function jsonApi(path, options = {}, suppliedToken = token) {
  const response = await api(path, options, suppliedToken);
  return response.json();
}

function lock(message = "") {
  token = "";
  window.clearInterval(window.statusTimer);
  sessionStorage.removeItem("bharatlog.console.token");
  $("#shell").hidden = true;
  $("#gate").hidden = false;
  $("#gate-message").textContent = message;
  $("#console-token").value = "";
  $("#console-token").focus();
}

function setGlobalMessage(message, kind = "") {
  const node = $("#global-message");
  node.textContent = message;
  node.className = `banner ${kind}`;
  node.hidden = !message;
}

async function unlock(candidate) {
  const response = await api("/issuer-api/records?limit=1", {}, candidate);
  await response.json();
  token = candidate;
  sessionStorage.setItem("bharatlog.console.token", token);
  $("#gate").hidden = true;
  $("#shell").hidden = false;
  $("#gate-message").textContent = "";
  await boot();
}

$("#unlock-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const candidate = $("#console-token").value;
  $("#gate-message").textContent = "Checking token…";
  try {
    await unlock(candidate);
  } catch (error) {
    $("#gate-message").textContent = error.status === 401 ? "That token was not accepted." : "Cannot reach the server. Try again.";
    $("#console-token").value = "";
    $("#console-token").focus();
  }
});

$("#lock-button").addEventListener("click", () => lock());
$("#close-detail").addEventListener("click", closeRecordDetail);
$("#record-detail").addEventListener("click", (event) => {
  if (event.target === $("#record-detail")) closeRecordDetail();
});
$("#record-detail").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeRecordDetail();
    return;
  }
  if (event.key === "Tab") {
    const focusable = $$('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])', $("#record-detail"));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
});
$("#close-pdf").addEventListener("click", closePdf);
$("#cancel-revoke").addEventListener("click", () => $("#revoke-dialog").close());
$("#confirm-revoke").addEventListener("click", performRevocation);

function selectTab(name) {
  const tab = ["issue", "records", "keys"].includes(name) ? name : "issue";
  if (tab !== "records" && !$("#record-detail").hidden) closeRecordDetail(false);
  location.hash = tab;
  $$("[data-tab]").forEach((button) => {
    button.setAttribute("aria-current", button.dataset.tab === tab ? "page" : "false");
  });
  $$(".tab-panel").forEach((panel) => { panel.hidden = panel.id !== `${tab}-tab`; });
  if (tab === "records") loadRecords();
  if (tab === "keys") loadKeys();
}

$$("[data-tab]").forEach((button) => button.addEventListener("click", () => selectTab(button.dataset.tab)));
window.addEventListener("hashchange", () => selectTab(location.hash.slice(1)));

async function boot() {
  try {
    [params, keys, status] = await Promise.all([
      jsonApi("/v1/params", {}, ""),
      jsonApi("/v1/keys", {}, ""),
      jsonApi("/v1/status", {}, ""),
    ]);
    renderTypes();
    renderFilters();
    renderForm();
    renderStatus();
    selectTab(location.hash.slice(1) || "issue");
    setGlobalMessage("");
    loadRecords();
    window.clearInterval(window.statusTimer);
    window.statusTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshStatus();
    }, 15000);
  } catch (error) {
    setGlobalMessage(error.message || "Cannot reach the server.");
  }
}

async function refreshStatus() {
  try {
    status = await jsonApi("/v1/status", {}, "");
    renderStatus();
  } catch (error) {
    setGlobalMessage(`Status refresh failed: ${error.message}`, "amber");
  }
}

function renderStatus() {
  $("#tree-status").textContent = `Tree: ${(status.tree_size || 0).toLocaleString()} entries`;
  const witnesses = status.witnesses || [];
  const cosigned = witnesses.filter((item) => item.lag === 0 && item.last_cosigned_size === status.tree_size).length;
  const badge = $("#witness-status");
  badge.textContent = `${cosigned} of ${witnesses.length} witnesses`;
  badge.className = `pill ${cosigned === witnesses.length ? "green" : cosigned ? "amber" : "red"}`;
}

function renderTypes() {
  const picker = $("#type-picker");
  picker.replaceChildren();
  Object.entries(params.record_types).forEach(([name, schema]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "type-card";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", name === selectedType ? "true" : "false");
    button.append(document.createTextNode(schema.title));
    const code = document.createElement("small");
    code.textContent = schema.issuer_key_id;
    button.append(code);
    button.addEventListener("click", () => {
      if (name === selectedType) return;
      const dirty = [...$("#record-fields").querySelectorAll("input,select")].some((input) => input.value);
      if (dirty && !window.confirm(`Clear the form and switch to ${schema.title}?`)) return;
      selectedType = name;
      correction = null;
      $("#correction-banner").hidden = true;
      renderTypes();
      renderForm();
    });
    picker.append(button);
  });
}

function helperText(spec) {
  if (spec.kind === "enum") return `Choose one: ${spec.values.join(", ")}`;
  return `Exact pattern: ${spec.pattern}`;
}

function renderForm(values = {}, lockedNames = []) {
  const container = $("#record-fields");
  container.replaceChildren();
  const schema = params.record_types[selectedType];
  for (const spec of schema.fields) {
    const wrapper = document.createElement("div");
    wrapper.className = "field";
    const id = `field-${spec.name}`;
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = spec.label;
    let input;
    if (spec.kind === "enum") {
      input = document.createElement("select");
      const blank = new Option("Choose…", "");
      input.add(blank);
      for (const value of spec.values) input.add(new Option(value, value));
    } else {
      input = document.createElement("input");
      input.type = spec.kind === "date" ? "date" : "text";
      input.inputMode = ["int", "decimal"].includes(spec.kind) ? "numeric" : "text";
      input.autocapitalize = "characters";
      input.spellcheck = false;
      input.placeholder = spec.example;
    }
    input.id = id;
    input.name = spec.name;
    input.required = true;
    input.value = values[spec.name] || "";
    input.setAttribute("aria-describedby", `${id}-help ${id}-error`);
    if (lockedNames.includes(spec.name)) {
      input.disabled = true;
      input.title = "Natural-key field is locked for corrections.";
    }
    const help = document.createElement("small");
    help.id = `${id}-help`;
    help.className = "help";
    help.textContent = lockedNames.includes(spec.name) ? "Locked: identifies this record." : helperText(spec);
    const error = document.createElement("small");
    error.id = `${id}-error`;
    error.className = "field-error";
    error.setAttribute("aria-live", "polite");
    wrapper.append(label, input, help, error);
    input.addEventListener("blur", () => validateField(input, spec));
    container.append(wrapper);
  }
  $("#issued-at").value = values.issued_at || localToday();
  $("#issued-at").required = !correction;
  $("#type-picker").hidden = Boolean(correction);
  $("#form-title").textContent = correction ? "Correct a synthetic record" : "Issue a synthetic record";
  $("#submit-record").textContent = correction ? "Log correction" : "Issue & log record";
}

function validateField(input, spec) {
  const value = input.value.trim();
  let message = "";
  if (!value) message = "This field is required.";
  else if (spec.kind === "enum" && !spec.values.includes(value)) message = "Choose one of the listed values.";
  else if (spec.pattern && !new RegExp(spec.pattern).test(value)) message = "Value does not match the required format.";
  if (!message && spec.kind === "date") {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) message = "Enter a real calendar date.";
  }
  input.setCustomValidity(message);
  $(`#${input.id}-error`).textContent = message;
  return !message;
}

function collectFields() {
  const values = {};
  let valid = true;
  let firstInvalid = null;
  const schema = params.record_types[selectedType];
  for (const spec of schema.fields) {
    const input = $(`#field-${spec.name}`);
    values[spec.name] = input.value.trim();
    if (!validateField(input, spec)) {
      valid = false;
      firstInvalid ||= input;
    }
  }
  if (!valid) firstInvalid?.focus();
  return valid ? values : null;
}

$("#fill-sample").addEventListener("click", () => {
  if (correction) return;
  renderForm(samples[selectedType]);
});
$("#clear-form").addEventListener("click", () => renderForm());

function showProgress() {
  $("#result-empty").hidden = true;
  const content = $("#result-content");
  content.hidden = false;
  content.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = "Working…";
  const list = document.createElement("ol");
  list.className = "phase-list";
  ["Validate fields", "Render document and fingerprint it (h_doc)", "Sign and append to the log", "Collect witness cosignatures", "Store the final PDF"].forEach((phase) => {
    const li = document.createElement("li");
    li.textContent = phase;
    list.append(li);
  });
  content.append(heading, list);
}

$("#record-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#form-error").hidden = true;
  const fields = collectFields();
  if (!fields) return;
  const issuedAt = $("#issued-at").value || undefined;
  if (!correction && !issuedAt) {
    $("#form-error").textContent = "Issued on is required.";
    $("#form-error").hidden = false;
    $("#issued-at").focus();
    return;
  }
  const button = $("#submit-record");
  button.disabled = true;
  button.textContent = correction ? "Logging…" : "Issuing…";
  showProgress();
  try {
    const path = correction ? `/issuer-api/records/${correction.record_id}/correct` : "/issuer-api/issue";
    const body = correction
      ? { kind: "correction", fields, ...(issuedAt ? { issued_at: issuedAt } : {}) }
      : { record_type: selectedType, fields, ...(issuedAt ? { issued_at: issuedAt } : {}) };
    const response = await jsonApi(path, { method: "POST", body: JSON.stringify(body) });
    renderResult(response);
    correction = null;
    $("#correction-banner").hidden = true;
    renderTypes();
    renderForm();
    await loadRecords();
  } catch (error) {
    $("#result-content").hidden = true;
    $("#result-empty").hidden = false;
    showFormError(error);
  } finally {
    button.disabled = false;
    button.textContent = correction ? "Log correction" : "Issue & log record";
  }
});

function showFormError(error) {
  const banner = $("#form-error");
  banner.replaceChildren(document.createTextNode(error.message || "Cannot reach the server."));
  if (error.code === "DUPLICATE_LIVE_RECORD" && error.details.existing_index !== undefined) {
    banner.append(document.createTextNode(` Entry #${error.details.existing_index} is already live.`));
    if (error.details.existing_record_id) {
      const button = document.createElement("button");
      button.className = "button";
      button.type = "button";
      button.textContent = "Open existing record";
      button.addEventListener("click", () => openRecord(error.details.existing_record_id));
      banner.append(" ", button);
    }
  }
  if (error.details.errors) {
    for (const item of error.details.errors) {
      const input = $(`#field-${CSS.escape(item.field)}`);
      if (input) {
        input.setCustomValidity(item.message);
        $(`#${input.id}-error`).textContent = item.message;
      }
    }
  }
  banner.hidden = false;
}

function base64Bytes(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function verifySignature(signature, message, publicKey) {
  try {
    return ml_dsa44.verify(base64Bytes(signature), new TextEncoder().encode(message), base64Bytes(publicKey));
  } catch {
    return false;
  }
}

async function checkpointState(checkpoint) {
  const logKey = keys.log_keys.find((key) => key.key_id === checkpoint.log_key_id);
  const logValid = Boolean(logKey && await verifySignature(checkpoint.log_sig, checkpoint.note_body, logKey.public_key));
  const witnesses = await Promise.all(keys.witness_keys.map(async (key) => {
    const signed = checkpoint.witnesses.find((item) => item.witness_id === key.witness_id);
    return { witness_id: key.witness_id, signed: Boolean(signed), valid: Boolean(signed && await verifySignature(signed.sig, checkpoint.note_body, key.public_key)), signed_at: signed?.signed_at };
  }));
  return { logValid, witnesses };
}

async function renderResult(data) {
  const content = $("#result-content");
  content.replaceChildren();
  content.hidden = false;
  $("#result-empty").hidden = true;
  const heading = document.createElement("h2");
  heading.textContent = data.kind === "correction" ? "Correction logged" : data.kind === "revocation" ? "Revocation logged" : "Logged and signed";
  const entry = document.createElement("p");
  entry.className = "entry-number";
  entry.textContent = `Entry #${data.index}`;
  const code = document.createElement("p");
  code.className = "receipt-code mono";
  code.textContent = data.receipt.receipt_code;
  const copy = document.createElement("button");
  copy.className = "button";
  copy.type = "button";
  copy.textContent = "Copy receipt code";
  copy.addEventListener("click", () => navigator.clipboard.writeText(data.receipt.receipt_code).catch(() => {}));
  content.append(heading, entry, code, copy);
  if (data.backfilled) {
    const warning = document.createElement("p");
    warning.className = "banner amber";
    warning.textContent = `Backfilled — issued on ${data.issued_at}, logged today. The log proves this record is unchanged since it was logged, not since it was issued.`;
    content.append(warning);
  }
  if (data.supersedes_index !== undefined) {
    const line = document.createElement("p");
    line.textContent = `Supersedes entry #${data.supersedes_index}.`;
    content.append(line);
  }
  const facts = document.createElement("div");
  facts.className = "result-facts";
  facts.append(fact("Tree size", Number(data.tree_size).toLocaleString()));
  facts.append(fact("Logged at", formatTime(data.logged_at)));
  facts.append(fact("Issued on", data.issued_at));
  content.append(facts);
  const checkpoint = document.createElement("section");
  checkpoint.className = "checkpoint";
  const checkpointHeading = document.createElement("h3");
  checkpointHeading.textContent = "Checkpoint";
  checkpoint.append(checkpointHeading);
  const root = document.createElement("p");
  root.className = "mono";
  root.textContent = `Root: ${shortHash(data.checkpoint.root_hash)}`;
  root.title = data.checkpoint.root_hash;
  checkpoint.append(root);
  const state = await checkpointState(data.checkpoint);
  checkpoint.append(statusPill(`Log signature ${state.logValid ? "verified" : "invalid"}`, state.logValid ? "green" : "red"));
  for (const witness of state.witnesses) {
    const label = witness.signed ? `${witness.witness_id} ${witness.valid ? "valid" : "INVALID"} (${formatUTC(witness.signed_at)})` : `${witness.witness_id} missing`;
    checkpoint.append(statusPill(label, witness.valid ? "green" : witness.signed ? "red" : ""));
  }
  const missing = state.witnesses.filter((item) => !item.signed).map((item) => item.witness_id);
  if (missing.length) {
    const ask = document.createElement("button");
    ask.type = "button";
    ask.className = "button";
    ask.textContent = "Ask witnesses again";
    ask.addEventListener("click", async () => {
      for (const id of missing) await jsonApi(`/v1/witness/${encodeURIComponent(id)}/tick`, { method: "POST" }, "");
      data.checkpoint = await jsonApi(`/v1/checkpoint?size=${data.tree_size}`, {}, "");
      renderResult(data);
    });
    checkpoint.append(ask);
  }
  content.append(checkpoint);

  const actions = document.createElement("div");
  actions.className = "result-actions";
  addAction(actions, "Open PDF", () => openPdf(data.pdf_url), "primary");
  addAction(actions, "Download PDF", () => openPdf(data.pdf_url, true));
  addAction(actions, "Print", () => openPdf(data.pdf_url, false, true));
  addAction(actions, "Issue another", () => {
    correction = null;
    renderForm();
    $("#form-error").hidden = true;
    $("#result-content").hidden = true;
    $("#result-empty").hidden = false;
  });
  addAction(actions, "View record", () => {
    selectTab("records");
    if (data.record_id) openRecord(data.record_id);
  });
  content.append(actions);
  const verifier = document.createElement("a");
  verifier.href = "/verify/";
  verifier.target = "_blank";
  verifier.rel = "noopener";
  verifier.textContent = "Verify with the Bharat Log verifier";
  content.append(verifier);
}

function fact(label, value) {
  const row = document.createElement("div");
  row.className = "fact";
  const left = document.createElement("span");
  left.className = "muted";
  left.textContent = label;
  const right = document.createElement("strong");
  right.textContent = value || "—";
  row.append(left, right);
  return row;
}

function statusPill(text, color = "") {
  const pill = document.createElement("span");
  pill.className = `pill ${color}`;
  pill.textContent = text;
  return pill;
}

function addAction(parent, label, action, style = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button ${style}`;
  button.textContent = label;
  button.addEventListener("click", action);
  parent.append(button);
}

function shortHash(value) {
  return value.length > 24 ? `${value.slice(0, 8)}…${value.slice(-8)}` : value;
}

function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return `${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(date)} IST`;
}

function formatUTC(value) {
  if (!value) return "—";
  return `${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC" }).format(new Date(value))} UTC`;
}

function renderFilters() {
  const select = $("#filter-type");
  for (const [name, schema] of Object.entries(params.record_types)) select.add(new Option(schema.title, name));
}

let searchTimer;
$("#search-records").addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(loadRecords, 300);
});
$("#filter-type").addEventListener("change", loadRecords);
$("#filter-status").addEventListener("change", loadRecords);
$("#refresh-records").addEventListener("click", loadRecords);

function showRecordsError(message, retryAction = loadRecords) {
  const banner = $("#records-error");
  const text = document.createElement("span");
  text.textContent = message;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "button";
  retry.textContent = "Retry";
  retry.addEventListener("click", retryAction);
  banner.replaceChildren(text, retry);
  banner.hidden = false;
}

async function loadRecords() {
  if (!token || !params) return;
  if (!recordsLoaded) $("#records-loading").hidden = false;
  const query = new URLSearchParams({ limit: "100" });
  if ($("#search-records").value) query.set("q", $("#search-records").value.trim());
  if ($("#filter-type").value) query.set("record_type", $("#filter-type").value);
  if ($("#filter-status").value) query.set("status", $("#filter-status").value);
  try {
    const result = await jsonApi(`/issuer-api/records?${query}`);
    records = result.records;
    recordsLoaded = true;
    renderRecords();
    $("#records-error").hidden = true;
  } catch (error) {
    $("#records-loading").hidden = true;
    showRecordsError(recordsLoaded
      ? "Could not refresh records. Showing the last loaded results."
      : error.message || "Cannot load records.");
  }
}

function renderRecords() {
  const body = $("#records-body");
  body.replaceChildren();
  for (const record of records) {
    const row = document.createElement("tr");
    const values = [
      [`#${record.index}`, "Index"],
      [record.record_type_title, "Type"],
      [record.summary, "Summary"],
      [`${record.issued_at}${record.backfilled ? " · Backfilled" : ""}`, "Issued"],
      [formatTime(record.logged_at), "Logged"],
    ];
    for (const [value, label] of values) {
      const cell = document.createElement("td");
      cell.dataset.label = label;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "record-link";
      button.textContent = value;
      button.addEventListener("click", () => openRecord(record.record_id));
      cell.append(button);
      row.append(cell);
    }
    const statusCell = document.createElement("td");
    statusCell.dataset.label = "Status";
    statusCell.append(statusPill(record.status, record.status === "current" ? "green" : record.status === "revoked" ? "red" : "amber"));
    row.append(statusCell);
    const pdfCell = document.createElement("td");
    pdfCell.dataset.label = "PDF";
    const pdf = document.createElement("button");
    pdf.type = "button";
    pdf.className = "button";
    pdf.textContent = "Open";
    pdf.setAttribute("aria-label", `Open PDF for entry ${record.index}`);
    pdf.addEventListener("click", () => openPdf(record.pdf_url, false));
    pdfCell.append(pdf);
    row.append(pdfCell);
    body.append(row);
  }
  $("#records-loading").hidden = true;
  $("#records-table-wrap").hidden = records.length === 0;
  $("#records-empty").hidden = records.length > 0;
  const filtered = Boolean($("#search-records").value.trim() || $("#filter-type").value || $("#filter-status").value);
  $("#records-empty").textContent = records.length ? "" : filtered ? "No records match these filters." : "No records yet. Issue the first one from the Issue tab.";
}

async function openRecord(id) {
  if ($("#record-detail").hidden) detailOpener = document.activeElement;
  if ($("#records-tab").hidden) selectTab("records");
  try {
    const result = await jsonApi(`/issuer-api/records/${encodeURIComponent(id)}`);
    renderDetail(result);
    $("#records-error").hidden = true;
    $("#record-detail").hidden = false;
    document.body.classList.add("detail-open");
    $("#close-detail").focus();
  } catch (error) {
    showRecordsError(error.message || "Could not load record details.", () => openRecord(id));
  }
}

function closeRecordDetail(restoreFocus = true) {
  $("#record-detail").hidden = true;
  document.body.classList.remove("detail-open");
  const opener = detailOpener && detailOpener.isConnected && !detailOpener.closest("[hidden]")
    ? detailOpener
    : $("#records-heading");
  detailOpener = null;
  if (restoreFocus) opener.focus();
}

function renderDetail({ record, chain }) {
  $("#detail-title").textContent = `Entry #${record.index} — ${record.summary}`;
  const container = $("#detail-content");
  container.replaceChildren();
  container.append(statusPill(record.status, record.status === "current" ? "green" : record.status === "revoked" ? "red" : "amber"));
  const table = document.createElement("table");
  table.className = "detail-table";
  for (const spec of params.record_types[record.record_type].fields) {
    const row = table.insertRow();
    row.insertCell().textContent = spec.label;
    const value = row.insertCell();
    value.className = "mono";
    value.textContent = record.fields[spec.name];
  }
  container.append(table);
  const heading = document.createElement("h3");
  heading.textContent = "Record chain";
  container.append(heading);
  const list = document.createElement("ol");
  list.className = "chain";
  chain.forEach((item) => {
    const line = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "record-link";
    button.textContent = `#${item.index} · ${item.kind} · ${item.status}`;
    button.addEventListener("click", () => openRecord(item.record_id));
    line.append(button);
    const metadata = document.createElement("p");
    metadata.className = "muted";
    metadata.textContent = `Issued ${item.issued_at}; logged ${formatTime(item.logged_at)}`;
    line.append(metadata);
    list.append(line);
  });
  container.append(list);
  const leaf = document.createElement("p");
  leaf.className = "mono";
  leaf.textContent = `Leaf: ${shortHash(record.leaf)}`;
  leaf.title = record.leaf;
  container.append(leaf);
  const previous = document.createElement("p");
  previous.className = "mono";
  previous.textContent = `Previous leaf: ${record.prev_leaf}`;
  container.append(previous);
  const receipt = document.createElement("p");
  receipt.className = "mono";
  receipt.textContent = `Receipt code: ${record.receipt_code} · QR payload ${record.qr_b64.length} base64 characters`;
  container.append(receipt);
  const actions = document.createElement("div");
  actions.className = "result-actions";
  addAction(actions, "Open PDF", () => openPdf(record.pdf_url));
  addAction(actions, "Download PDF", () => openPdf(record.pdf_url, true));
  if (record.status === "current") {
    addAction(actions, "Issue correction", () => startCorrection(record));
    addAction(actions, "Revoke record", () => revokeRecord(record));
  }
  container.append(actions);
}

function startCorrection(record) {
  correction = record;
  selectedType = record.record_type;
  const banner = $("#correction-banner");
  banner.replaceChildren(document.createTextNode(`Correcting entry #${record.index} — ${record.summary}. Natural-key fields are locked. `));
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => {
    correction = null;
    banner.hidden = true;
    renderTypes();
    renderForm();
    selectTab("records");
  });
  banner.append(cancel);
  banner.hidden = false;
  const natural = params.record_types[selectedType].natural_key_fields;
  renderTypes();
  renderForm({ ...record.fields, issued_at: localToday() }, natural);
  selectTab("issue");
  $("#form-title").focus();
}

async function revokeRecord(record) {
  revokeTarget = record;
  $("#revoke-title").textContent = `Revoke entry #${record.index}?`;
  $("#revoke-dialog").showModal();
}

async function performRevocation() {
  if (!revokeTarget) return;
  const record = revokeTarget;
  revokeTarget = null;
  $("#revoke-dialog").close();
  try {
    const result = await jsonApi(`/issuer-api/records/${record.record_id}/correct`, {
      method: "POST",
      body: JSON.stringify({ kind: "revocation" }),
    });
    renderResult(result);
    await loadRecords();
  } catch (error) {
    setGlobalMessage(error.message, "amber");
  }
}

async function openPdf(path, download = false, print = false) {
  try {
    const response = await api(`${path}${download ? "?download=1" : ""}`);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    if (download) {
      const anchor = document.createElement("a");
      anchor.href = url;
      const disposition = response.headers.get("Content-Disposition") || "";
      anchor.download = disposition.match(/filename="([^"]+)"/i)?.[1] || "bharatlog-record.pdf";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      return;
    }
    closePdf();
    currentPdfUrl = url;
    if (print) {
      $("#pdf-frame").addEventListener("load", () => $("#pdf-frame").contentWindow?.print(), { once: true });
    }
    $("#pdf-frame").src = url;
    $("#pdf-dialog").showModal();
  } catch (error) {
    setGlobalMessage(error.message || "Could not open the PDF.", "amber");
  }
}

function closePdf() {
  if ($("#pdf-dialog").open) $("#pdf-dialog").close();
  $("#pdf-frame").removeAttribute("src");
  if (currentPdfUrl) URL.revokeObjectURL(currentPdfUrl);
  currentPdfUrl = null;
}

async function loadKeys() {
  if (!keys) keys = await jsonApi("/v1/keys", {}, "");
  const target = $("#keys-content");
  target.replaceChildren();
  const groups = [
    {
      title: "Issuer keys",
      headings: ["Key ID", "Record type", "Issuer", "Algorithm", "Status", "Valid from", "Revoked"],
      rows: keys.issuer_keys.map((key) => [
        key.key_id,
        params.record_types[key.record_type]?.title || key.record_type,
        key.display_name,
        key.alg,
        key.status,
        key.not_before,
        key.revoked_at || "—",
      ]),
    },
    {
      title: "Log keys",
      headings: ["Key ID", "Algorithm", "Status", "Valid from", "Revoked"],
      rows: keys.log_keys.map((key) => [key.key_id, key.alg, key.status, key.not_before, key.revoked_at || "—"]),
    },
    {
      title: "Witness keys",
      headings: ["Witness", "Key ID", "Algorithm", "Status", "Valid from", "Revoked"],
      rows: keys.witness_keys.map((key) => [key.witness_id, key.key_id, key.alg, key.status, key.not_before, key.revoked_at || "—"]),
    },
  ];
  for (const group of groups) {
    const heading = document.createElement("h2");
    heading.textContent = group.title;
    target.append(heading);
    if (!group.rows.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = `No ${group.title.toLowerCase()} are registered.`;
      target.append(empty);
      continue;
    }
    const table = document.createElement("table");
    table.className = "data-table key-table";
    const header = table.createTHead().insertRow();
    group.headings.forEach((label) => {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      header.append(cell);
    });
    const body = table.createTBody();
    for (const rowData of group.rows) {
      const row = body.insertRow();
      rowData.forEach((value, index) => {
        const cell = row.insertCell();
        cell.dataset.label = group.headings[index];
        if (group.headings[index] === "Status") {
          const tone = value === "active" ? "green" : value === "revoked" ? "red" : "neutral";
          cell.append(statusPill(value, tone));
        } else {
          cell.textContent = value ?? "—";
          if (["Key ID", "Witness", "Valid from", "Revoked"].includes(group.headings[index])) cell.className = "mono";
        }
      });
    }
    const wrapper = document.createElement("div");
    wrapper.className = "table-wrap";
    wrapper.append(table);
    target.append(wrapper);
  }
}

if (token) {
  $("#gate").hidden = true;
  $("#shell").hidden = false;
  boot();
}
