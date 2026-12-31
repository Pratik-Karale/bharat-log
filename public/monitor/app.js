import { verifyCheckpoint, verifyConsistency, fromHex } from "./verify.mjs";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let params;
let keys;
let status;
let checkpoint;
let checkpointLoaded = false;
let entriesLoaded = false;
let checkpointSizes = [];
let currentEntries = [];
let beforeCursor = null;
let pageStack = [];
let lastUpdated = null;
let backoff = 10000;
let staleTime = null;
let pollTimer = null;
let lastConsistency = null;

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

function friendlyError(error) {
  if (Number.isInteger(error?.status)) {
    return error.message || `The request failed (${error.status}).`;
  }
  return "We couldn't connect to the log. Check your connection and try again.";
}

function showState(selector, kind, message, retry) {
  const target = $(selector);
  target.replaceChildren();
  target.className = `section-state state-${kind}`;
  if (kind === "loading") {
    const skeleton = document.createElement("div");
    skeleton.className = "skeleton-row";
    skeleton.setAttribute("aria-label", message);
    for (let index = 0; index < 3; index += 1) {
      const block = document.createElement("span");
      block.className = "skeleton-block";
      skeleton.append(block);
    }
    target.append(skeleton);
    return;
  }
  if (message) {
    const text = document.createElement("p");
    text.textContent = message;
    target.append(text);
  }
  if (retry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button";
    button.textContent = "Retry";
    button.addEventListener("click", retry);
    target.append(button);
  }
}

function clearState(selector) {
  const target = $(selector);
  target.replaceChildren();
  target.className = "section-state";
}

function appendHash(parent, value, label = "hash") {
  const group = document.createElement("div");
  group.className = "hash-value";
  const text = document.createElement("span");
  text.className = "mono";
  text.textContent = shortHash(value);
  text.title = value;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "button copy-button";
  copy.textContent = "Copy";
  copy.setAttribute("aria-label", `Copy full ${label}`);
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      copy.textContent = "Copied";
      window.setTimeout(() => { copy.textContent = "Copy"; }, 1200);
    } catch {
      copy.textContent = "Unavailable";
      window.setTimeout(() => { copy.textContent = "Copy"; }, 1500);
    }
  });
  group.append(text, copy);
  parent.append(group);
}

async function boot() {
  showState("#head-state", "loading", "Loading log status");
  showState("#witness-state", "loading", "Loading witnesses");
  showState("#entries-state", "loading", "Loading entries");
  showState("#key-state", "loading", "Loading public keys");
  for (const kind of ["log", "witness", "issuer"]) {
    showState(`#key-${kind}-state`, "loading", `Loading ${kind} keys`);
  }
  try {
    [params, keys, status] = await Promise.all([
      api("/v1/params"),
      api("/v1/keys"),
      api("/v1/status"),
    ]);
    $("#origin").textContent = params.origin;
    lastUpdated = status.server_time;
    renderStatus();
    await Promise.all([loadCheckpoint(), loadEntries(null), loadKeyTables()]);
    await loadCheckpointSizes();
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
    $("#head-validity").textContent = "Unavailable";
    $("#head-validity").className = "pill red";
    for (const selector of ["#head-state", "#witness-state", "#entries-state", "#key-state"]) {
      showState(selector, "error", friendlyError(error), boot);
    }
    for (const kind of ["log", "witness", "issuer"]) {
      showState(`#key-${kind}-state`, "error", friendlyError(error), boot);
    }
    connectionError(error);
  }
}

async function loadCheckpoint() {
  try {
    checkpoint = await api("/v1/checkpoint");
    checkpointLoaded = true;
    const verification = await verifyCheckpoint(checkpoint, keys, params.origin);
    renderHead(verification);
    clearState("#head-state");
    return checkpoint;
  } catch (error) {
    if (error.status === 404) {
      checkpoint = null;
      checkpointLoaded = true;
      renderEmptyHead();
      showState("#head-state", "empty", "No signed checkpoint has been created yet.");
      $("#head-validity").textContent = "No checkpoint";
      $("#head-validity").className = "pill";
      return null;
    }
    showState(
      "#head-state",
      checkpointLoaded ? "stale" : "error",
      checkpointLoaded ? "Checkpoint refresh failed. Showing the last loaded checkpoint." : friendlyError(error),
      loadCheckpoint,
    );
    $("#head-validity").textContent = checkpointLoaded ? "Showing saved data" : "Unavailable";
    $("#head-validity").className = checkpointLoaded ? "pill amber" : "pill red";
    return checkpoint;
  }
}

function renderHead(verification) {
  const head = $("#head-content");
  const noteWasOpen = $("details", head)?.open || false;
  head.replaceChildren();
  const facts = document.createElement("div");
  facts.className = "status-grid";
  addFact(facts, "Log size", checkpoint.tree_size.toLocaleString(), true);
  const root = document.createElement("div");
  root.className = "fact";
  root.append(Object.assign(document.createElement("span"), { textContent: "Root hash" }));
  appendHash(root, checkpoint.root_hash);
  facts.append(root);
  addFact(facts, "Last checkpoint", formatUTC(checkpoint.log_signed_at), true);
  const validCount = verification.witnesses.filter((item) => item.valid).length;
  addFact(facts, "Witnesses verified", `${validCount} of ${verification.witnesses.length}`, true);
  head.append(facts);

  const signature = document.createElement("div");
  signature.className = "signature-list";
  signature.append(pill(`Log signature ${verification.logValid && verification.bodyValid ? "valid" : "invalid"}`, verification.logValid && verification.bodyValid ? "green" : "red"));
  signature.append(pill(`Log key ${checkpoint.log_key_id}`, ""));
  head.append(signature);

  const witnessLine = document.createElement("div");
  witnessLine.className = "signature-list";
  for (const witness of verification.witnesses) {
    const label = witness.present
      ? `${witness.witness_id} ${witness.valid ? "valid" : "INVALID"} · ${formatUTC(witness.signed_at)}`
      : `${witness.witness_id} missing`;
    witnessLine.append(pill(label, witness.valid ? "green" : witness.present ? "red" : ""));
  }
  const summary = document.createElement("p");
  summary.className = "muted";
  summary.textContent = `Witness threshold ${validCount >= params.witness_threshold ? "met" : "not met"}; ${params.witness_threshold} valid witness signature required.`;
  head.append(witnessLine, summary);
  if (!verification.logValid || !verification.bodyValid) {
    const invalid = document.createElement("p");
    invalid.className = "inline-error";
    invalid.textContent = "The checkpoint signature could not be verified in this browser.";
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
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(checkpoint.note_body);
      copy.textContent = "Copied";
      window.setTimeout(() => { copy.textContent = "Copy note body"; }, 1200);
    } catch {
      copy.textContent = "Copy unavailable";
    }
  });
  details.append(summaryNode, pre, copy);
  details.open = noteWasOpen;
  head.append(details);
}

function renderEmptyHead() {
  const head = $("#head-content");
  head.replaceChildren();
  const facts = document.createElement("div");
  facts.className = "status-grid";
  addFact(facts, "Log size", (status?.tree_size ?? 0).toLocaleString(), true);
  addFact(facts, "Root hash", "Not available");
  addFact(facts, "Last checkpoint", "Not available");
  addFact(facts, "Witnesses verified", `0 of ${keys?.witness_keys?.length ?? 0}`, true);
  head.append(facts);
}

function renderStatus() {
  if (status?.server_time) $("#server-time").textContent = `Updated ${formatUTC(status.server_time)}`;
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
  clearState("#witness-state");
  if (!witnesses.length) {
    showState("#witness-state", "empty", "No witnesses are configured.");
    return;
  }
  for (const witness of witnesses) {
    const card = document.createElement("article");
    card.className = "witness-card";
    card.id = `witness-${witness.witness_id}`;
    const heading = document.createElement("div");
    heading.className = "section-heading";
    const title = document.createElement("h3");
    title.textContent = witness.witness_id;
    const state = witness.evidence_count > 0 ? ["refused", "red"] : witness.lag > 0 ? ["behind", "amber"] : ["in sync", "green"];
    heading.append(title, pill(state[0], state[1]));
    card.append(heading);
    const keyLine = document.createElement("p");
    keyLine.append(document.createTextNode("Key "));
    const keyId = document.createElement("span");
    keyId.className = "mono";
    keyId.textContent = witness.key_id;
    keyLine.append(keyId);
    card.append(keyLine);
    const signed = document.createElement("div");
    signed.className = "witness-fact";
    addFact(signed, "Last cosigned size", witness.last_cosigned_size === null ? "Never" : Number(witness.last_cosigned_size).toLocaleString(), true);
    addFact(signed, "Last cosigned at", formatUTC(witness.last_cosigned_at), true);
    addFact(signed, "Lag", Number(witness.lag).toLocaleString(), true);
    card.append(signed);
    if (witness.last_cosigned_root) {
      const root = document.createElement("div");
      root.className = "witness-root";
      root.append(Object.assign(document.createElement("span"), { textContent: "Last cosigned root" }));
      appendHash(root, witness.last_cosigned_root);
      card.append(root);
    }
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
        result.textContent = friendlyError(error);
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
            evidence.dataset.loaded = "";
            const retry = document.createElement("button");
            retry.type = "button";
            retry.className = "button";
            retry.textContent = "Retry";
            retry.addEventListener("click", () => loadEvidence(witness.witness_id, evidence));
            evidence.append(Object.assign(document.createElement("p"), { textContent: friendlyError(error) }), retry);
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
  container.querySelectorAll(".evidence-item, .state-message, .button").forEach((item) => item.remove());
  const loading = document.createElement("p");
  loading.className = "state-message";
  loading.textContent = "Loading refusal evidence…";
  container.append(loading);
  let data;
  try {
    data = await api(`/v1/witness/${encodeURIComponent(witnessId)}/evidence`);
  } catch (error) {
    loading.remove();
    throw error;
  }
  loading.remove();
  if (!data.evidence.length) {
    container.append(Object.assign(document.createElement("p"), { className: "state-message", textContent: "No refusal evidence is recorded." }));
    return;
  }
  for (const item of data.evidence) {
    const block = document.createElement("div");
    block.className = "evidence-item";
    const title = document.createElement("strong");
    title.textContent = `${item.reason} · ${formatUTC(item.detected_at)}`;
    const message = document.createElement("p");
    message.textContent = item.message;
    block.append(title, message);
    const comparison = document.createElement("div");
    comparison.className = "evidence-comparison";
    for (const [label, point] of [["Previous cosigned", item.previous], ["Presented", item.presented]]) {
      const side = document.createElement("section");
      const sideTitle = document.createElement("h4");
      sideTitle.textContent = label;
      side.append(sideTitle);
      if (point) {
        const size = document.createElement("p");
        size.textContent = `Size ${point.tree_size ?? "—"}`;
        side.append(size);
        if (point.root_hash) {
          const root = document.createElement("div");
          root.append(Object.assign(document.createElement("span"), { textContent: "Root " }));
          appendHash(root, point.root_hash, "root hash");
          side.append(root);
        }
        if (point.log_key_id) {
          const key = document.createElement("p");
          key.textContent = `Log key ${point.log_key_id}`;
          side.append(key);
        }
        if (point.log_signed_at) {
          const signedAt = document.createElement("p");
          signedAt.textContent = `Signed ${formatUTC(point.log_signed_at)}`;
          side.append(signedAt);
        }
        if (point.note_body) {
          const note = document.createElement("details");
          const noteSummary = document.createElement("summary");
          noteSummary.textContent = "Signed note body";
          const pre = document.createElement("pre");
          pre.className = "note mono";
          pre.textContent = point.note_body;
          note.append(noteSummary, pre);
          side.append(note);
        }
        if (point.log_sig) {
          const signature = document.createElement("div");
          signature.append(Object.assign(document.createElement("span"), { textContent: "Log signature " }));
          appendHash(signature, point.log_sig, "log signature");
          side.append(signature);
        }
      } else {
        side.append(Object.assign(document.createElement("p"), { textContent: "No prior checkpoint." }));
      }
      comparison.append(side);
    }
    block.append(comparison);
    if (item.consistency_path?.length) {
      const proof = document.createElement("details");
      const proofSummary = document.createElement("summary");
      proofSummary.textContent = `Consistency path (${item.consistency_path.length} hashes)`;
      const path = document.createElement("div");
      path.className = "proof-hashes";
      item.consistency_path.forEach((value) => appendHash(path, value, "proof hash"));
      proof.append(proofSummary, path);
      block.append(proof);
    }
    container.append(block);
  }
}

async function loadCheckpointSizes() {
  const sinceSize = Math.max(0, (checkpoint?.tree_size || 0) - 200);
  if (!checkpointSizes.length && !lastConsistency) {
    showState("#consistency-state", "loading", "Loading checkpoint sizes");
  }
  try {
    const result = await api(`/v1/checkpoints?since_size=${sinceSize}&limit=200`);
    checkpointSizes = result.checkpoints.map((item) => item.tree_size);
    const list = $("#checkpoint-sizes");
    list.replaceChildren(...checkpointSizes.map((size) => {
      const option = document.createElement("option");
      option.value = size;
      return option;
    }));
    const hint = $("#checkpoint-hint");
    hint.hidden = sinceSize === 0;
    hint.textContent = "Showing the latest 200 checkpoint sizes; enter an older size manually.";
    if (!lastConsistency) {
      showState("#consistency-state", "empty", "Choose two checkpoint sizes to begin.");
    }
  } catch (error) {
    showState(
      "#consistency-state",
      checkpointSizes.length ? "stale" : "error",
      checkpointSizes.length ? "Checkpoint suggestions could not be refreshed. Existing suggestions remain available." : "Checkpoint suggestions could not be loaded. You can still enter sizes manually.",
      loadCheckpointSizes,
    );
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
  lastConsistency = { from, to };
  await runConsistency(from, to);
});

async function runConsistency(from, to) {
  const details = $("#proof-details");
  const button = $("#check-consistency");
  details.hidden = true;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
    showState("#consistency-state", "error", "Enter checkpoint sizes where 1 ≤ from size ≤ to size.");
    return;
  }
  showState("#consistency-state", "loading", "Checking consistency");
  button.disabled = true;
  try {
    const proof = await api(`/v1/consistency?from=${from}&to=${to}`);
    const [rootFrom, rootTo] = await Promise.all([
      api(`/v1/checkpoint?size=${from}`),
      api(`/v1/checkpoint?size=${to}`),
    ]);
    const valid = proof.root_from === rootFrom.root_hash
      && proof.root_to === rootTo.root_hash
      && await verifyConsistency(from, to, proof.path.map(fromHex), fromHex(proof.root_from), fromHex(proof.root_to));
    const message = valid
      ? from === to
        ? "Same size — roots match."
        : `Consistent: the tree at size ${to} contains the tree at size ${from}. Path length ${proof.path.length}.`
      : "The consistency proof is invalid.";
    showState("#consistency-state", valid ? "success" : "error", message, () => runConsistency(from, to));
    const path = $("#proof-path");
    path.replaceChildren();
    if (proof.path.length) {
      proof.path.forEach((value) => appendHash(path, value, "proof hash"));
    } else {
      path.textContent = "(empty path)";
    }
    details.hidden = false;
  } catch (error) {
    showState("#consistency-state", "error", friendlyError(error), () => runConsistency(from, to));
  } finally {
    button.disabled = false;
  }
}

async function loadEntries(before) {
  showState("#entries-state", "loading", "Loading entries");
  const query = new URLSearchParams({ limit: "20" });
  if (before !== null) query.set("before", before);
  try {
    const result = await api(`/v1/entries?${query}`);
    beforeCursor = before;
    entriesLoaded = true;
    currentEntries = result.entries;
    const list = $("#entries-list");
    const expanded = new Set($$("details[data-entry-index][open]", list).map((item) => item.dataset.entryIndex));
    list.replaceChildren();
    clearState("#entries-state");
    if (!currentEntries.length) {
      $("#entries-range").textContent = `0 of ${result.tree_size.toLocaleString()} entries`;
      showState(
        "#entries-state",
        "empty",
        result.tree_size === 0 ? "The log is empty." : "No entries in this range.",
      );
    } else {
      const wrapper = document.createElement("div");
      wrapper.className = "table-wrap";
      const table = document.createElement("table");
      table.className = "data-table";
      const head = table.createTHead().insertRow();
      ["Index", "Record type", "Issuer key", "Logged", "Kind", "Status", "Details"].forEach((label) => {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = label;
        head.append(cell);
      });
      const body = table.createTBody();
      for (const entry of currentEntries) {
        const row = body.insertRow();
        row.id = `entry-${entry.index}`;
        const cells = [
          [`#${entry.index}`, "Index", "mono"],
          [params.record_types[entry.record_type]?.title || entry.record_type, "Record type", ""],
          [entry.issuer_key_id, "Issuer key", "mono"],
          [formatIST(entry.logged_at), "Logged", "mono"],
          [entry.kind, "Kind", ""],
        ];
        for (const [value, label, className] of cells) {
          const cell = row.insertCell();
          cell.dataset.label = label;
          cell.textContent = value;
          if (className) cell.className = className;
        }
        const statusCell = row.insertCell();
        statusCell.dataset.label = "Status";
        statusCell.append(pill(entry.status, entry.status === "current" ? "green" : entry.status === "revoked" ? "red" : "amber"));
        const detailCell = row.insertCell();
        detailCell.dataset.label = "Details";
        const details = document.createElement("details");
        details.dataset.entryIndex = String(entry.index);
        const detailSummary = document.createElement("summary");
        detailSummary.textContent = "View";
        details.append(detailSummary);
        details.addEventListener("toggle", () => {
          if (details.open && !details.dataset.loaded) loadEntryDetail(entry.index, details);
        });
        if (expanded.has(String(entry.index))) details.open = true;
        detailCell.append(details);
        body.append(row);
      }
      wrapper.append(table);
      list.append(wrapper);
      const first = currentEntries[currentEntries.length - 1].index;
      const last = currentEntries[0].index;
      $("#entries-range").textContent = `Entries ${first}–${last} of ${result.tree_size.toLocaleString()}`;
    }
    $("#older").disabled = !result.has_more || currentEntries.length === 0;
    $("#newer").disabled = pageStack.length === 0;
    return result;
  } catch (error) {
    showState(
      "#entries-state",
      entriesLoaded ? "stale" : "error",
      entriesLoaded ? "Entries could not be refreshed. Showing the previous page." : friendlyError(error),
      () => loadEntries(before),
    );
    return null;
  }
}

async function loadEntryDetail(index, container) {
  container.dataset.loaded = "1";
  const loading = document.createElement("p");
  loading.className = "state-message";
  loading.textContent = "Loading entry details…";
  container.append(loading);
  try {
    const entry = await api(`/v1/entry/${index}`);
    loading.remove();
    const content = document.createElement("div");
    const leaf = document.createElement("div");
    leaf.className = "entry-leaf";
    leaf.append(Object.assign(document.createElement("span"), { textContent: "Leaf hash" }));
    appendHash(leaf, entry.leaf, "leaf hash");
    const previous = document.createElement("p");
    previous.textContent = `Previous index: ${entry.prev_index ?? "—"}`;
    const privacy = document.createElement("p");
    privacy.className = "muted";
    privacy.textContent = "The log stores only hashes and dates — never names or field values.";
    content.append(leaf, previous, privacy);
    container.append(content);
  } catch (error) {
    const failure = document.createElement("p");
    failure.className = "inline-error";
    failure.textContent = friendlyError(error);
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => {
      container.dataset.loaded = "";
      loadEntryDetail(index, container);
    });
    container.append(failure, retry);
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
    if (!page) return;
    if (!page.entries.some((item) => item.index === index)) {
      if (!await loadEntries(null)) return;
    }
    const target = $(`#entry-${index}`);
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    target?.classList.add("highlight");
  } catch (exception) {
    error.textContent = exception.status === 404 ? `No entry at index ${index}.` : friendlyError(exception);
    error.hidden = false;
  }
}

async function loadKeyTables(forceRefresh = false) {
  try {
    if (!keys || forceRefresh) keys = await api("/v1/keys");
    renderKeyGroup("log", keys.log_keys);
    renderKeyGroup("witness", keys.witness_keys);
    renderKeyGroup("issuer", keys.issuer_keys);
    clearState("#key-state");
  } catch (error) {
    const message = friendlyError(error);
    const kind = keys ? "stale" : "error";
    showState("#key-state", kind, keys ? "Key registry could not be refreshed. Showing previously loaded keys." : message, () => loadKeyTables(true));
    for (const kind of ["log", "witness", "issuer"]) {
      showState(`#key-${kind}-state`, "error", message, () => loadKeyTables(true));
    }
  }
}

function renderKeyGroup(kind, items) {
  const stateSelector = `#key-${kind}-state`;
  const tableHost = $(`#key-${kind}-table`);
  tableHost.replaceChildren();
  clearState(stateSelector);
  if (!items.length) {
    const label = kind === "witness" ? "witness" : `${kind}`;
    showState(stateSelector, "empty", `No ${label} keys are registered.`);
    return;
  }
  const table = document.createElement("table");
  table.className = "data-table key-table";
  const headings = kind === "log"
    ? ["Key ID", "Algorithm", "Status", "Valid from", "Revoked", "Public key"]
    : kind === "witness"
      ? ["Witness", "Key ID", "Algorithm", "Status", "Valid from", "Revoked", "Public key"]
      : ["Key ID", "Record type", "Issuer", "Algorithm", "Status", "Valid from", "Revoked", "Public key"];
  const head = table.createTHead().insertRow();
  headings.forEach((label) => {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  });
  const body = table.createTBody();
  for (const item of items) {
    const row = body.insertRow();
    const textCell = (value, label, mono = false) => {
      const cell = row.insertCell();
      cell.dataset.label = label;
      cell.textContent = value ?? "—";
      if (mono) cell.className = "mono";
      return cell;
    };
    const statusCell = (value) => {
      const cell = row.insertCell();
      cell.dataset.label = "Status";
      cell.append(pill(value, value === "active" ? "green" : value === "revoked" ? "red" : "neutral"));
    };
    const publicCell = (label = "Public key") => {
      const cell = row.insertCell();
      cell.dataset.label = label;
      const material = item.public_key || `${item.public_jwk.x}.${item.public_jwk.y}`;
      appendHash(cell, material, "public key");
    };
    if (kind === "log") {
      textCell(item.key_id, "Key ID", true);
      textCell(item.alg, "Algorithm");
      statusCell(item.status);
      textCell(item.not_before, "Valid from", true);
      textCell(item.revoked_at ? formatUTC(item.revoked_at) : "—", "Revoked", true);
      publicCell();
    } else if (kind === "witness") {
      textCell(item.witness_id, "Witness", true);
      textCell(item.key_id, "Key ID", true);
      textCell(item.alg, "Algorithm");
      statusCell(item.status);
      textCell(item.not_before, "Valid from", true);
      textCell(item.revoked_at ? formatUTC(item.revoked_at) : "—", "Revoked", true);
      publicCell();
    } else {
      textCell(item.key_id, "Key ID", true);
      textCell(item.record_type, "Record type");
      textCell(item.display_name, "Issuer");
      textCell(item.alg, "Algorithm");
      statusCell(item.status);
      textCell(item.not_before, "Valid from", true);
      textCell(item.revoked_at ? formatUTC(item.revoked_at) : "—", "Revoked", true);
      const cell = row.insertCell();
      cell.dataset.label = "Public key";
      const material = `${item.public_jwk.x}.${item.public_jwk.y}`;
      appendHash(cell, material, "public key");
    }
  }
  const wrapper = document.createElement("div");
  wrapper.className = "table-wrap";
  wrapper.append(table);
  tableHost.append(wrapper);
}

function selectKeyTab(kind, focus = false) {
  const selected = ["log", "witness", "issuer"].includes(kind) ? kind : "log";
  for (const button of $$(".key-tab")) {
    const active = button.dataset.keyTab === selected;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    $(`#key-panel-${button.dataset.keyTab}`).hidden = !active;
    if (active && focus) button.focus();
  }
}

$$(".key-tab").forEach((button) => {
  button.addEventListener("click", () => selectKeyTab(button.dataset.keyTab));
  button.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs = $$(".key-tab");
    const index = tabs.indexOf(button);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? tabs.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    selectKeyTab(tabs[next].dataset.keyTab, true);
  });
});

async function refreshStatus() {
  const previousSize = status?.tree_size;
  status = await api("/v1/status");
  lastUpdated = status.server_time;
  renderStatus();
  renderAlerts();
  await loadWitnessCards();
  if (previousSize !== status.tree_size) {
    await loadCheckpoint();
    await loadCheckpointSizes();
    pageStack = [];
    await loadEntries(null);
  } else {
    for (const selector of ["#head-state", "#entries-state"]) {
      if ($(selector).classList.contains("state-stale")) clearState(selector);
    }
  }
  staleTime = null;
  $("#connection-banner").hidden = true;
  if ($("#consistency-state").classList.contains("state-stale")) {
    showState("#consistency-state", "empty", "Connection restored. Run the check again to verify these sizes.");
  }
}

function connectionError() {
  const hasLoadedData = Boolean(status || checkpointLoaded || entriesLoaded || keys);
  if (!staleTime) staleTime = lastUpdated || new Date().toISOString();
  $("#connection-message").textContent = hasLoadedData
    ? `Connection lost. Showing the most recently loaded data from ${formatUTC(staleTime)}.`
    : "Connection lost. No data is available yet. Please try again.";
  $("#connection-banner").hidden = false;
  if (checkpointLoaded) showState("#head-state", "stale", "Refresh unavailable. This is the last checkpoint loaded.", loadCheckpoint);
  if (status) showState("#witness-state", "stale", "Refresh unavailable. These are the last witness states loaded.", refreshStatus);
  if (entriesLoaded) showState("#entries-state", "stale", "Refresh unavailable. These are the last entries loaded.", () => loadEntries(beforeCursor));
  if (keys) showState("#key-state", "stale", "Key registry could not be refreshed. Showing the last loaded keys.", () => loadKeyTables(true));
  if (lastConsistency) showState("#consistency-state", "stale", "Connection lost after the last consistency check. Retry to recheck these sizes.", () => runConsistency(lastConsistency.from, lastConsistency.to));
  backoff = Math.min(backoff * 1.5, 30000);
  schedulePoll(backoff);
}

function schedulePoll(delay = backoff) {
  window.clearTimeout(pollTimer);
  if (document.visibilityState === "visible" && $("#auto-refresh").checked) {
    pollTimer = window.setTimeout(poll, delay);
  }
}

async function poll() {
  if (document.visibilityState !== "visible" || !$("#auto-refresh").checked) return;
  try {
    await refreshStatus();
    backoff = 10000;
    schedulePoll();
  } catch {
    connectionError();
  }
}

$("#retry-connection").addEventListener("click", () => boot());

$("#refresh-now").addEventListener("click", async () => {
  try {
    await refreshStatus();
    await loadEntries(beforeCursor);
    backoff = 10000;
    schedulePoll();
  } catch {
    connectionError();
  }
});
$("#auto-refresh").addEventListener("change", () => {
  if ($("#auto-refresh").checked) schedulePoll(0);
  else window.clearTimeout(pollTimer);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && $("#auto-refresh").checked) schedulePoll(0);
  else window.clearTimeout(pollTimer);
});

boot().then(() => {
  schedulePoll();
});
