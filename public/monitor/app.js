import { verifyCheckpoint, verifyConsistency, fromHex, toHex } from "./verify.mjs";

const $ = (selector, root = document) => root.querySelector(selector);
const encoder = new TextEncoder();
let params;
let keys;
let status;
let checkpoint;
let checkpointSizes = [];
let currentEntries = [];
let beforeCursor = null;
let pageStack = [];
let lastUpdated = null;
let backoff = 10000;
let staleTime = null;

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: options.headers || {} });
  if (!response.ok) {
    let body = {};
    try { body = await response.json(); } catch { /* use the status fallback */ }
    const error = new Error(body?.error?.message || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function pill(text, tone = "") {
  const node = document.createElement("span");
  node.className = `pill ${tone}`;
  node.textContent = text;
  return node;
}

function shortHash(value) {
  return value.length > 24 ? `${value.slice(0, 8)}…${value.slice(-8)}` : value;
}

function formatUTC(value) {
  if (!value) return "—";
  return `${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" }).format(new Date(value))} UTC`;
}

function formatIST(value) {
  return `${new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(value))}, ${new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(value))} IST`;
}

function addCopy(parent, value) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button";
  button.textContent = "Copy";
  button.setAttribute("aria-label", `Copy ${value}`);
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(value); } catch { /* clipboard may be unavailable in an insecure context */ }
  });
  parent.append(button);
}

function addFact(parent, label, value, mono = false) {
  const box = document.createElement("div");
  box.className = "fact";
  const title = document.createElement("span");
  title.textContent = label;
  const content = document.createElement("strong");
  content.textContent = value || "—";
  if (mono) content.className = "mono";
  box.append(title, content);
  parent.append(box);
}

async function boot() {
  $("#head-content").textContent = "Loading latest checkpoint…";
  try {
    [params, keys, status] = await Promise.all([
      api("/v1/params"),
      api("/v1/keys"),
      api("/v1/status"),
    ]);
    $("#origin").textContent = params.origin;
    lastUpdated = status.server_time;
    renderStatus();
    await Promise.all([loadCheckpoint(), loadEntries(null), loadKeyTables(), loadCheckpointSizes()]);
    await loadWitnessCards();
    renderAlerts();
    const deepLink = new URLSearchParams(location.search).get("index");
    if (deepLink !== null && /^\d+$/.test(deepLink)) await goToIndex(Number(deepLink));
    const headSize = checkpoint?.tree_size || 0;
    $("#to-size").value = headSize || "";
    $("#from-size").value = checkpointSizes.filter((size) => size < headSize).pop() || headSize || "";
    backoff = 10000;
    $("#connection-banner").hidden = true;
  } catch (error) {
    $("#head-content").textContent = "Could not load the public log.";
    $("#head-validity").textContent = "Unavailable";
    $("#head-validity").className = "pill red";
    connectionError(error);
  }
}

async function loadCheckpoint() {
  try {
    checkpoint = await api("/v1/checkpoint");
    const verification = await verifyCheckpoint(checkpoint, keys, params.origin);
    renderHead(verification);
    return checkpoint;
  } catch (error) {
    if (error.status === 404) {
      checkpoint = null;
      $("#head-content").textContent = "The log is empty. No checkpoint has been created.";
      $("#head-validity").textContent = "No checkpoint";
      $("#head-validity").className = "pill";
      return null;
    }
    throw error;
  }
}

function renderHead(verification) {
  const head = $("#head-content");
  head.replaceChildren();
  const facts = document.createElement("div");
  facts.className = "facts";
  addFact(facts, "Tree size", checkpoint.tree_size.toLocaleString());
  addFact(facts, "Root hash", checkpoint.root_hash, true);
  addFact(facts, "Log key", checkpoint.log_key_id, true);
  head.append(facts);
  addCopy(facts.children[1], checkpoint.root_hash);
  const signature = document.createElement("div");
  signature.className = "signature-list";
  signature.append(pill(`Log signature ${verification.logValid ? "valid" : "INVALID"}`, verification.logValid ? "green" : "red"));
  signature.append(pill(formatUTC(checkpoint.log_signed_at)));
  head.append(signature);
  const witnessLine = document.createElement("div");
  witnessLine.className = "signature-list";
  for (const witness of verification.witnesses) {
    const label = witness.present
      ? `${witness.witness_id} ${witness.valid ? "valid" : "INVALID"} · ${formatUTC(witness.signed_at)}`
      : `${witness.witness_id} missing`;
    witnessLine.append(pill(label, witness.valid ? "green" : witness.present ? "red" : ""));
  }
  const validCount = verification.witnesses.filter((item) => item.valid).length;
  const summary = document.createElement("p");
  summary.textContent = `${validCount} of ${verification.witnesses.length} witnesses cosigned — threshold ${validCount >= params.witness_threshold ? "met" : "not met"} (needs ${params.witness_threshold}).`;
  head.append(witnessLine, summary);
  if (!verification.logValid || !verification.bodyValid) {
    const invalid = document.createElement("p");
    invalid.className = "banner";
    invalid.textContent = "Latest checkpoint could not be verified in this browser.";
    head.append(invalid);
    $("#head-validity").textContent = "Signature invalid";
    $("#head-validity").className = "pill red";
  } else {
    $("#head-validity").textContent = "Checkpoint signature valid";
    $("#head-validity").className = "pill green";
  }
  const details = document.createElement("details");
  const summaryNode = document.createElement("summary");
  summaryNode.textContent = "Note body";
  const pre = document.createElement("pre");
  pre.className = "note mono";
  pre.textContent = checkpoint.note_body;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "button";
  copy.textContent = "Copy note body";
  copy.addEventListener("click", () => navigator.clipboard.writeText(checkpoint.note_body));
  details.append(summaryNode, pre, copy);
  head.append(details);
}

function renderStatus() {
  if (status?.server_time) $("#server-time").textContent = `As of ${formatUTC(status.server_time)}`;
}

function renderAlerts() {
  const section = $("#alerts");
  const alerts = status?.alerts || [];
  section.hidden = alerts.length === 0;
  const list = $("#alerts-list");
  list.replaceChildren();
  for (const alert of alerts.slice(0, 3)) {
    const row = document.createElement("div");
    row.className = "alert-row";
    const text = document.createElement("span");
    text.textContent = `${alert.witness_id}: ${alert.message} · ${formatUTC(alert.detected_at)} `;
    const evidence = document.createElement("button");
    evidence.type = "button";
    evidence.className = "button";
    evidence.textContent = "View evidence";
    evidence.addEventListener("click", () => {
      document.getElementById(`witness-${alert.witness_id}`)?.scrollIntoView({ behavior: "smooth" });
    });
    row.append(text, evidence);
    list.append(row);
  }
  if (alerts.length > 3) {
    const more = document.createElement("p");
    more.textContent = `+${alerts.length - 3} more refusal records`;
    list.append(more);
  }
}

async function loadWitnessCards() {
  const container = $("#witness-cards");
  const expanded = new Set($$(".witness-card details[open]", container).map((item) => item.closest(".witness-card").id));
  container.replaceChildren();
  const witnesses = status?.witnesses || [];
  for (const witness of witnesses) {
    const card = document.createElement("article");
    card.className = "panel witness-card";
    card.id = `witness-${witness.witness_id}`;
    const heading = document.createElement("div");
    heading.className = "section-heading";
    const title = document.createElement("h3");
    title.textContent = witness.witness_id;
    const state = witness.evidence_count > 0 ? ["refused", "red"] : witness.lag > 0 ? ["behind", "amber"] : ["in sync", "green"];
    heading.append(title, pill(state[0], state[1]));
    card.append(heading);
    card.append(Object.assign(document.createElement("p"), { textContent: `Key: ${witness.key_id}` }));
    card.append(Object.assign(document.createElement("p"), { textContent: `Last cosigned: ${witness.last_cosigned_size ?? "Never"}${witness.last_cosigned_root ? ` · ${shortHash(witness.last_cosigned_root)}` : ""}` }));
    card.append(Object.assign(document.createElement("p"), { textContent: `Time: ${formatUTC(witness.last_cosigned_at)}` }));
    card.append(Object.assign(document.createElement("p"), { textContent: `Lag: ${witness.lag}` }));
    const tick = document.createElement("button");
    tick.type = "button";
    tick.className = "button";
    tick.textContent = "Tick now";
    const result = document.createElement("p");
    result.setAttribute("aria-live", "polite");
    tick.addEventListener("click", async () => {
      tick.disabled = true;
      try {
        const tickResult = await api(`/v1/witness/${encodeURIComponent(witness.witness_id)}/tick`, { method: "POST" });
        result.textContent = tickResult.action === "cosigned" ? `Cosigned at size ${tickResult.tree_size}.` : tickResult.action === "noop" ? "Already cosigned this checkpoint." : `Refused: ${tickResult.reason}.`;
        await refreshStatus();
      } catch (error) {
        result.textContent = error.message;
      } finally {
        tick.disabled = false;
      }
    });
    card.append(tick, result);
    if (witness.evidence_count > 0) {
      const evidence = document.createElement("details");
      evidence.className = "evidence";
      const summary = document.createElement("summary");
      summary.textContent = "Permanent refusal record";
      evidence.append(summary);
      evidence.addEventListener("toggle", () => {
        if (evidence.open && !evidence.dataset.loaded) {
          loadEvidence(witness.witness_id, evidence).catch((error) => {
            evidence.append(Object.assign(document.createElement("p"), { textContent: error.message }));
          });
        }
      });
      evidence.open = expanded.has(card.id);
      card.append(evidence);
    }
    container.append(card);
  }
}

async function loadEvidence(witnessId, container) {
  container.dataset.loaded = "1";
  const data = await api(`/v1/witness/${encodeURIComponent(witnessId)}/evidence`);
  for (const item of data.evidence) {
    const block = document.createElement("div");
    block.className = "evidence-item";
    const title = document.createElement("strong");
    title.textContent = `${item.reason} · ${formatUTC(item.detected_at)}`;
    const message = document.createElement("p");
    message.textContent = item.message;
    block.append(title, message);
    const comparison = document.createElement("pre");
    comparison.className = "note mono";
    comparison.textContent = JSON.stringify({ previous: item.previous, presented: item.presented, consistency_path: item.consistency_path }, null, 2);
    block.append(comparison);
    container.append(block);
  }
}

async function loadCheckpointSizes() {
  const sinceSize = Math.max(0, (checkpoint?.tree_size || 0) - 200);
  const result = await api(`/v1/checkpoints?since_size=${sinceSize}&limit=200`);
  checkpointSizes = result.checkpoints.map((item) => item.tree_size);
  const list = $("#checkpoint-sizes");
  list.replaceChildren(...checkpointSizes.map((size) => {
    const option = document.createElement("option");
    option.value = size;
    return option;
  }));
  if (result.has_more) {
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "Showing latest 200 checkpoint sizes; type any older checkpoint size.";
    $(".checker").append(hint);
  }
}

$("#swap-sizes").addEventListener("click", () => {
  const from = $("#from-size").value;
  $("#from-size").value = $("#to-size").value;
  $("#to-size").value = from;
});

$("#consistency-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const from = Number($("#from-size").value);
  const to = Number($("#to-size").value);
  const output = $("#consistency-result");
  const details = $("#proof-details");
  details.hidden = true;
  output.textContent = "Checking proof…";
  try {
    if (from === to) {
      const first = await api(`/v1/checkpoint?size=${from}`);
      const ok = first.root_hash === first.root_hash;
      output.textContent = ok ? "Same size — roots match." : "Same-size checkpoint roots mismatch.";
      return;
    }
    const proof = await api(`/v1/consistency?from=${from}&to=${to}`);
    const [rootFrom, rootTo] = await Promise.all([
      api(`/v1/checkpoint?size=${from}`),
      api(`/v1/checkpoint?size=${to}`),
    ]);
    const valid = proof.root_from === rootFrom.root_hash
      && proof.root_to === rootTo.root_hash
      && await verifyConsistency(from, to, proof.path.map(fromHex), fromHex(proof.root_from), fromHex(proof.root_to));
    output.textContent = valid
      ? `Consistent: the tree at size ${to} contains the tree at size ${from}. Path length ${proof.path.length}.`
      : "Consistency proof INVALID.";
    output.className = valid ? "pill green" : "pill red";
    $("#proof-path").textContent = proof.path.join("\n") || "(empty path)";
    details.hidden = false;
  } catch (error) {
    output.textContent = error.message;
    output.className = "pill red";
  }
});

async function loadEntries(before) {
  beforeCursor = before;
  const query = new URLSearchParams({ limit: "20" });
  if (before !== null) query.set("before", before);
  const result = await api(`/v1/entries?${query}`);
  currentEntries = result.entries;
  const list = $("#entries-list");
  const expanded = new Set($$("details[data-entry-index][open]", list).map((item) => item.dataset.entryIndex));
  list.replaceChildren();
  for (const entry of currentEntries) {
    const row = document.createElement("article");
    row.className = "entry-row";
    row.id = `entry-${entry.index}`;
    const summary = document.createElement("div");
    summary.className = "entry-summary";
    const index = document.createElement("strong");
    index.className = "mono";
    index.textContent = `#${entry.index}`;
    const type = document.createElement("span");
    type.textContent = params.record_types[entry.record_type]?.title || entry.record_type;
    const key = document.createElement("span");
    key.className = "mono muted";
    key.textContent = entry.issuer_key_id;
    const statusPill = pill(entry.status, entry.status === "current" ? "green" : entry.status === "revoked" ? "red" : "amber");
    summary.append(index, type, key, statusPill);
    row.append(summary);
    const meta = document.createElement("p");
    meta.className = "muted";
    meta.textContent = `${entry.kind} · Logged ${formatIST(entry.logged_at)}${entry.superseded_by_index !== null ? ` · → #${entry.superseded_by_index}` : ""}`;
    row.append(meta);
    const details = document.createElement("details");
    details.dataset.entryIndex = String(entry.index);
    const detailSummary = document.createElement("summary");
    detailSummary.textContent = "Entry details";
    details.append(detailSummary);
    details.addEventListener("toggle", () => {
      if (details.open && !details.dataset.loaded) loadEntryDetail(entry.index, details);
    });
    if (expanded.has(String(entry.index))) details.open = true;
    row.append(details);
    list.append(row);
  }
  const first = currentEntries.length ? currentEntries[currentEntries.length - 1].index : null;
  const last = currentEntries.length ? currentEntries[0].index : null;
  $("#entries-range").textContent = currentEntries.length ? `Entries ${first}–${last} of ${result.tree_size.toLocaleString()}` : (result.tree_size ? "No entries in this range." : "The log is empty.");
  $("#older").disabled = !result.has_more || currentEntries.length === 0;
  $("#newer").disabled = pageStack.length === 0;
  return result;
}

async function loadEntryDetail(index, container) {
  container.dataset.loaded = "1";
  try {
    const entry = await api(`/v1/entry/${index}`);
    const content = document.createElement("div");
    const leaf = document.createElement("p");
    leaf.className = "mono hash";
    leaf.textContent = `Leaf: ${entry.leaf}`;
    addCopy(leaf, entry.leaf);
    const previous = document.createElement("p");
    previous.textContent = `Previous index: ${entry.prev_index ?? "—"}`;
    const privacy = document.createElement("p");
    privacy.className = "muted";
    privacy.textContent = "The log stores only hashes and dates — never names or field values.";
    content.append(leaf, previous, privacy);
    container.append(content);
  } catch (error) {
    container.append(Object.assign(document.createElement("p"), { textContent: error.message }));
  }
}

$("#older").addEventListener("click", async () => {
  if (!currentEntries.length) return;
  pageStack.push(beforeCursor);
  await loadEntries(currentEntries[currentEntries.length - 1].index);
});
$("#newer").addEventListener("click", async () => {
  if (!pageStack.length) return;
  const previous = pageStack.pop();
  await loadEntries(previous);
});

$("#index-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const index = Number($("#index-lookup").value);
  await goToIndex(index);
});

async function goToIndex(index) {
  const error = $("#entry-error");
  error.hidden = true;
  try {
    await api(`/v1/entry/${index}`);
    pageStack = [];
    const page = await loadEntries(index + 1);
    if (!page.entries.some((item) => item.index === index)) {
      await loadEntries(null);
    }
    const target = $(`#entry-${index}`);
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    target?.classList.add("highlight");
  } catch (exception) {
    error.textContent = `No entry at index ${index}.`;
    error.hidden = false;
  }
}

async function loadKeyTables() {
  const target = $("#key-tables");
  target.replaceChildren();
  const groups = [
    ["Log keys", keys.log_keys.map((item) => [item.key_id, item.alg, item.status, item.not_before, item.revoked_at, item.public_key])],
    ["Witness keys", keys.witness_keys.map((item) => [`${item.witness_id} / ${item.key_id}`, item.alg, item.status, item.not_before, item.revoked_at, item.public_key])],
    ["Issuer keys", keys.issuer_keys.map((item) => [`${item.key_id} / ${item.record_type} / ${item.display_name}`, item.alg, item.status, item.not_before, item.revoked_at, `${item.public_jwk.x} ${item.public_jwk.y}`])],
  ];
  for (const [title, rows] of groups) {
    const heading = document.createElement("h3");
    heading.textContent = title;
    const table = document.createElement("table");
    table.className = "key-table mono";
    const head = table.createTHead().insertRow();
    ["Key", "Details", "Status", "Not before", "Revoked at", "Public key"].forEach((label) => {
      const cell = document.createElement("th");
      cell.textContent = label;
      head.append(cell);
    });
    const body = table.createTBody();
    for (const rowData of rows) {
      const row = body.insertRow();
      rowData.forEach((value) => {
        const cell = row.insertCell();
        cell.textContent = value ?? "—";
      });
    }
    target.append(heading, table);
  }
}

async function refreshStatus() {
  const previousSize = status?.tree_size;
  status = await api("/v1/status");
  lastUpdated = status.server_time;
  renderStatus();
  renderAlerts();
  await loadWitnessCards();
  if (previousSize !== status.tree_size) {
    await loadCheckpoint();
    pageStack = [];
    await loadEntries(null);
  }
  staleTime = null;
  $("#connection-banner").hidden = true;
}

function connectionError(error) {
  if (!staleTime) staleTime = lastUpdated || new Date().toISOString();
  $("#connection-banner").textContent = `Connection lost — showing data from ${formatUTC(staleTime)}. ${error.message}`;
  $("#connection-banner").hidden = false;
  backoff = Math.min(backoff * 1.5, 30000);
  window.setTimeout(poll, backoff);
}

async function poll() {
  if (document.visibilityState !== "visible" || !$("#auto-refresh").checked) return;
  try {
    await refreshStatus();
    backoff = 10000;
    window.setTimeout(poll, backoff);
  } catch (error) {
    connectionError(error);
  }
}

$("#refresh-now").addEventListener("click", async () => {
  try {
    await refreshStatus();
    await loadEntries(beforeCursor);
  } catch (error) {
    connectionError(error);
  }
});
$("#auto-refresh").addEventListener("change", () => {
  if ($("#auto-refresh").checked) poll();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && $("#auto-refresh").checked) poll();
});

boot().then(() => {
  window.setTimeout(poll, 10000);
});
