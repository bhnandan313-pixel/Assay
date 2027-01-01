chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => {
    console.error("Failed to set side panel behavior:", err);
  });

const MAX_STEPS = 15;
const HISTORY_LIMIT = 6;
const VALID_ACTIONS = new Set(["click", "type", "scroll", "navigate", "done"]);

let isRunning = false;
let currentSessionId = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendToPanel(payload) {
  chrome.runtime.sendMessage(payload).catch(() => {});
}

function sendLogToPanel(text, level = "info") {
  sendToPanel({ type: "LOG", text, level });
}

function normalizeBaseUrl(url) {
  return (url || "").trim().replace(/\/+$/, "");
}

function isFallbackError(err) {
  return Boolean(err && (err.isHtml || err.status === 404));
}

async function opencodeRawFetch(baseUrl, path, password, options = {}) {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase) {
    throw new Error("OpenCode server URL is required.");
  }

  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  if (typeof password === "string" && password.length > 0) {
    headers["Authorization"] = `Basic ${btoa(`opencode:${password}`)}`;
  }

  const response = await fetch(`${cleanBase}${path}`, {
    ...options,
    headers
  });

  const bodyText = await response.text();
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    bodyText
  };
}

async function opencodeFetch(baseUrl, path, password, options = {}) {
  const res = await opencodeRawFetch(baseUrl, path, password, options);
  const text = res.bodyText;
  const trimmed = text.trim();
  const snippet = text.replace(/\s+/g, " ").trim().slice(0, 120);
  const isHtml = trimmed.startsWith("<");

  if (!res.ok) {
    const err = new Error(
      `HTTP ${res.status} ${res.statusText}${snippet ? `: ${snippet}` : ""}`
    );
    err.status = res.status;
    err.isHtml = isHtml;
    err.bodySnippet = snippet;
    throw err;
  }

  if (isHtml) {
    const err = new Error(
      `Endpoint ${path} returned HTML instead of JSON (HTTP ${res.status}): ${snippet}`
    );
    err.status = res.status;
    err.isHtml = true;
    err.bodySnippet = snippet;
    throw err;
  }

  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch (parseErr) {
    const err = new Error(
      `Invalid JSON from ${path} (HTTP ${res.status}): ${snippet}`
    );
    err.status = res.status;
    err.bodySnippet = snippet;
    throw err;
  }
}

async function testOpenCodeConnection(url, password) {
  const cleanBase = normalizeBaseUrl(url);
  if (!cleanBase) {
    return { ok: false, error: "OpenCode server URL is required." };
  }

  const headers = {};
  if (typeof password === "string" && password.length > 0) {
    headers["Authorization"] = `Basic ${btoa(`opencode:${password}`)}`;
  }

  try {
    const response = await fetch(`${cleanBase}/doc`, {
      method: "GET",
      headers
    });
    if (response.ok) {
      return { ok: true };
    }
    return {
      ok: false,
      error: `HTTP ${response.status} ${response.statusText}`
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
}

async function fetchModels(url, password) {
  try {
    const [providerRes, modelRes] = await Promise.all([
      opencodeFetch(url, "/api/provider", password, { method: "GET" }),
      opencodeFetch(url, "/api/model", password, { method: "GET" })
    ]);

    const providerList = Array.isArray(providerRes && providerRes.data)
      ? providerRes.data
      : Array.isArray(providerRes)
        ? providerRes
        : [];
    const modelList = Array.isArray(modelRes && modelRes.data)
      ? modelRes.data
      : Array.isArray(modelRes)
        ? modelRes
        : [];

    const providerMap = {};
    for (const p of providerList) {
      if (p && typeof p === "object" && p.id) {
        providerMap[String(p.id)] = String(p.name || p.id);
      }
    }

    const groupedMap = new Map();
    for (const m of modelList) {
      if (!m || typeof m !== "object" || !m.id) {
        continue;
      }
      const rawProviderID = m.providerID || (m.provider && m.provider.id);
      if (!rawProviderID) {
        continue;
      }
      const providerID = String(rawProviderID);
      if (!groupedMap.has(providerID)) {
        groupedMap.set(providerID, {
          id: providerID,
          name: providerMap[providerID] || providerID,
          models: []
        });
      }
      groupedMap.get(providerID).models.push({
        id: String(m.id),
        name: String(m.name || m.id)
      });
    }

    const groupedProviders = Array.from(groupedMap.values());
    return { ok: true, providers: groupedProviders };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
}

function buildPlannerPrompt(goal, snapshot, history, retryHint = "") {
  const historyText =
    history.length > 0
      ? history
          .map((item, index) => `${index + 1}. ${item}`)
          .join("\n")
      : "None yet.";

  const parts = [
    "<SYSTEM_RULES>",
    "You are ONLY a vision-free browser planner.",
    "Do NOT invoke shell, file, search, or coding tools.",
    "Use ONLY the page snapshot below to choose the single next browser action.",
    "Reply with STRICT JSON ONLY (no markdown, no prose outside the JSON object).",
    "Valid JSON response shapes:",
    '- {"action": "click", "id": 1, "reason": "short reason"}',
    '- {"action": "type", "id": 2, "text": "hello", "reason": "short reason"}',
    '- {"action": "scroll", "direction": "down", "reason": "short reason"}',
    '- {"action": "navigate", "url": "https://...", "reason": "short reason"}',
    '- {"action": "done", "summary": "what was accomplished"}',
    "</SYSTEM_RULES>",
    "",
    "<GOAL>",
    goal,
    "</GOAL>",
    "",
    "<ACTION_HISTORY>",
    historyText,
    "</ACTION_HISTORY>",
    "",
    "<PAGE_SNAPSHOT>",
    snapshot,
    "</PAGE_SNAPSHOT>"
  ];

  if (retryHint) {
    parts.push("", "<FORMAT_RETRY_HINT>", retryHint, "</FORMAT_RETRY_HINT>");
  }

  return parts.join("\n");
}

function extractAssistantText(payload) {
  if (!payload || typeof payload !== "object") {
    return typeof payload === "string" ? payload.trim() : "";
  }

  const obj =
    payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
      ? payload.data
      : payload;

  const role = typeof obj.role === "string" ? obj.role.toLowerCase() : "";
  const type = typeof obj.type === "string" ? obj.type.toLowerCase() : "";
  if (
    role === "user" ||
    type === "user" ||
    type === "idle" ||
    type === "reasoning" ||
    type === "thinking"
  ) {
    return "";
  }

  if (Array.isArray(obj.parts)) {
    const joined = obj.parts
      .filter(
        (part) =>
          part &&
          part.type === "text" &&
          typeof part.text === "string"
      )
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (joined) return joined;
  }

  if (typeof obj.text === "string" && obj.text.trim()) {
    return obj.text.trim();
  }

  if (typeof obj.content === "string" && obj.content.trim()) {
    return obj.content.trim();
  }

  if (Array.isArray(obj.content)) {
    const joined = obj.content
      .filter((part) => {
        if (typeof part === "string") return true;
        if (!part || typeof part !== "object") return false;
        const pType = typeof part.type === "string" ? part.type.toLowerCase() : "";
        if (pType === "reasoning" || pType === "thinking") return false;
        return (!pType || pType === "text") && typeof part.text === "string";
      })
      .map((part) => (typeof part === "string" ? part : part.text))
      .join("\n")
      .trim();
    if (joined) return joined;
  }

  if (typeof obj.output === "string" && obj.output.trim()) {
    return obj.output.trim();
  }

  if (Array.isArray(obj.output)) {
    for (const item of obj.output) {
      const nested = extractAssistantText(item);
      if (nested) return nested;
    }
  } else if (obj.output && typeof obj.output === "object") {
    const nested = extractAssistantText(obj.output);
    if (nested) return nested;
  }

  if (typeof obj.message === "string" && obj.message.trim()) {
    return obj.message.trim();
  }

  if (obj.message && typeof obj.message === "object") {
    return extractAssistantText(obj.message);
  }

  return "";
}

function getMessageList(res) {
  if (Array.isArray(res && res.data)) {
    return res.data;
  }
  if (Array.isArray(res)) {
    return res;
  }
  return [];
}

async function pollForAssistantReply(
  baseUrl,
  sessionId,
  password,
  existingIds,
  timeoutMs = 30000
) {
  const deadline = Date.now() + timeoutMs;
  const messagePath = `/api/session/${encodeURIComponent(sessionId)}/message`;
  let latestNewItems = [];

  sendLogToPanel("Waiting for model reply...");

  while (Date.now() < deadline) {
    if (!isRunning) {
      throw new Error("Stopped by user.");
    }

    await sleep(1000);
    if (!isRunning) {
      throw new Error("Stopped by user.");
    }

    const res = await opencodeFetch(baseUrl, messagePath, password, {
      method: "GET"
    });
    const items = getMessageList(res);
    const newItems = items
      .filter((m) => m && m.id && !existingIds.has(m.id))
      .sort((a, b) => {
        const tA = a && a.time && typeof a.time.created === "number" ? a.time.created : 0;
        const tB = b && b.time && typeof b.time.created === "number" ? b.time.created : 0;
        return tB - tA;
      });

    latestNewItems = newItems;

    const idleItem = newItems.find((m) => m.type === "idle");
    if (!idleItem) {
      continue;
    }

    if (idleItem.outcome && idleItem.outcome !== "succeeded") {
      throw new Error(`OpenCode turn failed: ${JSON.stringify(idleItem)}`);
    }

    for (const msg of newItems) {
      if (msg.type === "idle") {
        continue;
      }
      const role = typeof msg.role === "string" ? msg.role.toLowerCase() : "";
      const type = typeof msg.type === "string" ? msg.type.toLowerCase() : "";
      if (
        role === "user" ||
        type === "user" ||
        type === "reasoning" ||
        type === "thinking"
      ) {
        continue;
      }

      const text = extractAssistantText(msg);
      if (text) {
        return text;
      }
    }

    throw new Error(
      `Turn succeeded but could not extract assistant text. Raw newItems: ${JSON.stringify(newItems).slice(0, 1500)}`
    );
  }

  throw new Error(
    `Polling timed out (30s). Raw newItems: ${JSON.stringify(latestNewItems).slice(0, 1200)}`
  );
}

function parseDecisionJson(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Assistant returned an empty response.");
  }

  let cleaned = rawText
    .replace(/```json\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
    throw new Error("No JSON object found in model reply.");
  }

  const jsonSubstring = cleaned.slice(firstBrace, lastBrace + 1);
  const parsed = JSON.parse(jsonSubstring);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decision must be a JSON object.");
  }

  const action = typeof parsed.action === "string" ? parsed.action.trim().toLowerCase() : "";
  if (!VALID_ACTIONS.has(action)) {
    throw new Error(`Invalid action "${parsed.action}".`);
  }

  parsed.action = action;
  return parsed;
}

async function requestNextAction(
  baseUrl,
  sessionId,
  password,
  goal,
  snapshot,
  history,
  step,
  model
) {
  const encodedId = encodeURIComponent(sessionId);

  const sendPrompt = async (retryHint = "") => {
    const promptText = buildPlannerPrompt(goal, snapshot, history, retryHint);

    let existingIds = new Set();
    try {
      const existingRes = await opencodeFetch(
        baseUrl,
        `/api/session/${encodedId}/message`,
        password,
        { method: "GET" }
      );
      const existingList = getMessageList(existingRes);
      existingIds = new Set(existingList.filter((m) => m && m.id).map((m) => m.id));
    } catch {
      existingIds = new Set();
    }

    sendLogToPanel(
      retryHint
        ? `Step ${step}: Retrying prompt with JSON formatting hint...`
        : `Step ${step}: Sending prompt to OpenCode...`
    );

    const modelRef = {
      providerID: model.providerID,
      id: model.modelID
    };
    const promptPath = `/api/session/${encodedId}/prompt`;

    let res = await opencodeRawFetch(baseUrl, promptPath, password, {
      method: "POST",
      body: JSON.stringify({ text: promptText, model: modelRef })
    });

    sendLogToPanel(`Prompt HTTP ${res.status}: ${res.bodyText.slice(0, 250)}`);

    if (
      res.status === 400 &&
      /model/i.test(res.bodyText) &&
      /(unexpected|unknown|unrecognized|additional|extra|not allowed)/i.test(res.bodyText)
    ) {
      sendLogToPanel(
        `Step ${step}: /prompt rejected unexpected "model" field, retrying with { "text" } only...`
      );
      res = await opencodeRawFetch(baseUrl, promptPath, password, {
        method: "POST",
        body: JSON.stringify({ text: promptText })
      });
      sendLogToPanel(`Prompt HTTP ${res.status}: ${res.bodyText.slice(0, 250)}`);
    }

    if (!res.ok) {
      throw new Error(`Prompt failed (HTTP ${res.status} ${res.statusText}): ${res.bodyText}`);
    }

    if (res.bodyText.trim().startsWith("<")) {
      throw new Error(
        `Endpoint ${promptPath} returned HTML instead of JSON (HTTP ${res.status}): ${res.bodyText.slice(0, 250)}`
      );
    }

    const promptRes = res.bodyText.trim() ? JSON.parse(res.bodyText) : null;

    const directText = extractAssistantText(promptRes);
    const rawText = directText
      ? directText
      : await pollForAssistantReply(baseUrl, sessionId, password, existingIds, 30000);

    if (rawText === null) {
      return null;
    }

    return rawText;
  };

  const firstRaw = await sendPrompt();
  if (firstRaw === null || !isRunning) {
    return null;
  }

  sendLogToPanel(`Model reply: ${firstRaw.slice(0, 180)}`);

  try {
    return parseDecisionJson(firstRaw);
  } catch (firstErr) {
    sendLogToPanel("Failed to parse JSON action from model reply", "error");
    return null;
  }
}

function recordHistory(history, entry) {
  history.push(entry);
  while (history.length > HISTORY_LIMIT) {
    history.shift();
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        finish();
      }
    };

    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  }).then(() => sleep(500));
}

async function createSession(baseUrl, password) {
  const res = await opencodeFetch(baseUrl, "/api/session", password, {
    method: "POST",
    body: JSON.stringify({ title: "Browser Agent" })
  });
  const sessionId = (res && res.data && res.data.id) || (res && res.id);
  if (!sessionId) {
    const raw = JSON.stringify(res).slice(0, 200);
    throw new Error(`OpenCode /api/session response missing session id: ${raw}`);
  }
  return sessionId;
}

async function setSessionModel(baseUrl, sessionId, password, model) {
  if (!model || !model.providerID || !model.modelID) {
    const msg = "Error: Please select a valid model from the dropdown first.";
    sendLogToPanel(msg, "error");
    throw new Error(msg);
  }

  const modelPath = `/api/session/${encodeURIComponent(sessionId)}/model`;
  const modelLabel = `${model.providerID}/${model.modelID}`;
  const payload = {
    model: {
      providerID: model.providerID,
      id: model.modelID
    }
  };

  const res = await opencodeRawFetch(baseUrl, modelPath, password, {
    method: "POST",
    body: JSON.stringify(payload)
  });

  if (res.ok) {
    sendLogToPanel(`Model attached: ${modelLabel}`, "ok");
    return;
  }

  const errMsg = `Failed to attach model — HTTP ${res.status} ${res.statusText}: ${res.bodyText}`;
  sendLogToPanel(errMsg, "error");
  throw new Error(errMsg);
}

async function runAgentLoop(tabId, goal, baseUrl, password, model) {
  isRunning = true;
  const history = [];
  sendToPanel({ type: "AGENT_STATE", running: true });

  try {
    if (!model || !model.providerID || !model.modelID) {
      sendLogToPanel("Error: Please select a valid model from the dropdown first.", "error");
      return;
    }

    sendLogToPanel(`Using model: ${model.providerID}/${model.modelID}`);
    sendLogToPanel(`Creating OpenCode session at ${normalizeBaseUrl(baseUrl)}...`);
    const sessionId = await createSession(baseUrl, password);

    currentSessionId = sessionId;
    sendLogToPanel(`Session ready (/api/session): ${currentSessionId}`, "ok");

    await setSessionModel(baseUrl, currentSessionId, password, model);

    for (let step = 1; step <= MAX_STEPS && isRunning; step += 1) {
      sendLogToPanel(`Step ${step}: Scanning page...`);
      const scanRes = await chrome.tabs.sendMessage(tabId, { type: "SCAN_PAGE" });
      if (!isRunning) break;

      if (!scanRes || !scanRes.ok || !scanRes.report) {
        throw new Error(
          scanRes && scanRes.error ? `Page scan failed: ${scanRes.error}` : "Page scan returned no report."
        );
      }

      const elementCount = (scanRes.report.match(/^\[\d+\]/gm) || []).length;
      sendLogToPanel(
        `Step ${step}: Found ${elementCount} interactive element${elementCount === 1 ? "" : "s"}.`
      );

      const decision = await requestNextAction(
        baseUrl,
        currentSessionId,
        password,
        goal,
        scanRes.report,
        history,
        step,
        model
      );
      if (!decision || !isRunning) break;

      const reason =
        decision.action === "done"
          ? decision.summary || "Goal completed."
          : decision.reason || "";

      sendToPanel({
        type: "STEP",
        step,
        action: decision.action,
        reason
      });

      sendLogToPanel(`Executing: ${JSON.stringify(decision)}`);

      if (decision.action === "done") {
        sendLogToPanel(`Done: ${decision.summary || "Goal accomplished."}`, "ok");
        isRunning = false;
        break;
      }

      if (decision.action === "navigate") {
        if (!decision.url || typeof decision.url !== "string") {
          const msg = "navigate action missing valid url.";
          sendLogToPanel(msg, "error");
          recordHistory(history, `navigate failed: ${msg}`);
        } else {
          await chrome.tabs.update(tabId, { url: decision.url });
          await waitForTabComplete(tabId);
          recordHistory(history, `navigate "${decision.url}" — ${reason}`);
        }
        continue;
      }

      let execRes;
      try {
        execRes = await chrome.tabs.sendMessage(tabId, {
          type: "EXECUTE_ACTION",
          action: decision
        });
      } catch (sendErr) {
        const sendErrMsg = sendErr && sendErr.message ? sendErr.message : String(sendErr);
        sendLogToPanel(`Action result error: ${sendErrMsg}`, "error");
        throw sendErr;
      }

      sendLogToPanel(
        `Action result: ${JSON.stringify(execRes)}`,
        execRes && execRes.ok ? "ok" : "error"
      );

      if (!execRes || !execRes.ok) {
        const errText = execRes && execRes.error ? execRes.error : "Unknown action error";
        recordHistory(history, `${decision.action} FAILED: ${errText}`);
      } else {
        const targetId = decision.id ?? decision.elementId ?? decision.targetId;
        const textVal = decision.text ?? decision.value ?? "";
        const detail =
          decision.action === "type"
            ? `id=${targetId} text="${textVal}"`
            : decision.action === "click"
              ? `id=${targetId}`
              : `direction=${decision.direction || "down"}`;
        recordHistory(history, `${decision.action} (${detail}) — ${reason}`);
      }

      await sleep(800);
    }

    if (isRunning) {
      sendLogToPanel(`Max steps (${MAX_STEPS}) reached. Stopping.`, "info");
    }
  } catch (err) {
    let message = err && err.message ? err.message : String(err);
    if (message.includes("Receiving end does not exist")) {
      message = "Could not connect to the active tab. Refresh the page and try again.";
    }
    console.error("Agent loop error:", err);
    sendLogToPanel(`Error: ${message}`, "error");
  } finally {
    isRunning = false;
    currentSessionId = null;
    sendToPanel({ type: "AGENT_STATE", running: false });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "TEST_OPENCODE") {
    testOpenCodeConnection(message.url, message.password).then(sendResponse);
    return true;
  }

  if (message.type === "FETCH_MODELS") {
    fetchModels(message.url, message.password).then(sendResponse);
    return true;
  }

  if (message.type === "START_AGENT") {
    if (isRunning) {
      sendResponse({ ok: false, error: "Agent is already running." });
      return false;
    }

    const goal = (message.goal || "").trim();
    const url = (message.url || "").trim();
    const password = message.password || "";
    const rawModel = message.model;
    const model =
      rawModel &&
      typeof rawModel === "object" &&
      typeof rawModel.providerID === "string" &&
      rawModel.providerID &&
      typeof rawModel.modelID === "string" &&
      rawModel.modelID
        ? { providerID: rawModel.providerID, modelID: rawModel.modelID }
        : null;

    if (!goal || !url) {
      sendResponse({ ok: false, error: "Server URL and Goal are required." });
      return false;
    }

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs && tabs[0];
      if (!activeTab || typeof activeTab.id !== "number") {
        sendResponse({ ok: false, error: "No active tab found." });
        return;
      }

      sendResponse({ ok: true });
      runAgentLoop(activeTab.id, goal, url, password, model);
    });
    return true;
  }

  if (message.type === "STOP_AGENT") {
    console.log("STOP_AGENT received");
    isRunning = false;
    sendLogToPanel("Stop requested. Halting agent after current operation...");
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
