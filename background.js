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

async function opencodeFetch(baseUrl, path, password, options = {}) {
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

  const text = await response.text();
  const trimmed = text.trim();
  const isHtml = trimmed.startsWith("<");

  if (!response.ok) {
    const snippet = isHtml
      ? "HTML error page"
      : trimmed.replace(/\s+/g, " ").slice(0, 200);
    const err = new Error(
      `HTTP ${response.status} ${response.statusText}${snippet ? `: ${snippet}` : ""}`
    );
    err.status = response.status;
    err.isHtml = isHtml;
    throw err;
  }

  if (isHtml) {
    const err = new Error(`Endpoint ${path} returned HTML instead of JSON`);
    err.isHtml = true;
    throw err;
  }

  if (!trimmed) {
    return null;
  }

  return JSON.parse(text);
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

function normalizeModels(modelsRaw) {
  if (Array.isArray(modelsRaw)) {
    return modelsRaw
      .filter((item) => item && typeof item === "object" && item.id)
      .map((item) => ({
        id: String(item.id),
        name: String(item.name || item.id)
      }));
  }

  if (modelsRaw && typeof modelsRaw === "object") {
    return Object.entries(modelsRaw)
      .map(([key, val]) => {
        const id = val && typeof val === "object" && val.id ? String(val.id) : String(key);
        const name =
          val && typeof val === "object" && val.name ? String(val.name) : id;
        return { id, name };
      })
      .filter((item) => Boolean(item.id));
  }

  return [];
}

function normalizeV1Providers(data) {
  let rawList = [];
  let connectedSet = new Set();
  let defaults = {};

  if (Array.isArray(data)) {
    rawList = data;
  } else if (data && typeof data === "object") {
    if (Array.isArray(data.providers)) {
      rawList = data.providers;
    } else if (Array.isArray(data.all)) {
      rawList = data.all;
    }
    if (Array.isArray(data.connected)) {
      connectedSet = new Set(data.connected.map(String));
    }
    if (data.default && typeof data.default === "object") {
      defaults = data.default;
    }
  }

  const normalizedAll = rawList
    .filter((provider) => provider && typeof provider === "object" && provider.id)
    .map((provider) => {
      const id = String(provider.id);
      return {
        id,
        name: String(provider.name || id),
        models: normalizeModels(provider.models)
      };
    })
    .filter((provider) => provider.models.length > 0);

  let providers = normalizedAll;
  if (connectedSet.size > 0) {
    const connectedProviders = normalizedAll.filter((provider) =>
      connectedSet.has(provider.id)
    );
    if (connectedProviders.length > 0) {
      providers = connectedProviders;
    }
  }

  return { providers, defaults };
}

function buildProviderNameMap(providerData) {
  const map = new Map();
  let list = [];
  if (Array.isArray(providerData)) {
    list = providerData;
  } else if (providerData && typeof providerData === "object") {
    if (Array.isArray(providerData.providers)) {
      list = providerData.providers;
    } else if (Array.isArray(providerData.all)) {
      list = providerData.all;
    }
  }
  for (const item of list) {
    if (item && typeof item === "object" && item.id) {
      const id = String(item.id);
      map.set(id, String(item.name || id));
    }
  }
  return map;
}

function groupV2Models(modelData, providerNameMap) {
  const list = Array.isArray(modelData)
    ? modelData
    : modelData && Array.isArray(modelData.models)
      ? modelData.models
      : null;

  if (!list) {
    return null;
  }

  const grouped = new Map();
  for (const item of list) {
    if (!item || typeof item !== "object" || !item.id || !item.providerID) {
      continue;
    }
    const providerID = String(item.providerID);
    if (!grouped.has(providerID)) {
      grouped.set(providerID, {
        id: providerID,
        name: providerNameMap.get(providerID) || providerID,
        models: []
      });
    }
    grouped.get(providerID).models.push({
      id: String(item.id),
      name: String(item.name || item.id)
    });
  }

  return Array.from(grouped.values()).filter((p) => p.models.length > 0);
}

async function tryFetchJson(url, path, password) {
  try {
    return await opencodeFetch(url, path, password, { method: "GET" });
  } catch (err) {
    if (isFallbackError(err)) {
      return undefined;
    }
    throw err;
  }
}

async function fetchModels(url, password) {
  try {
    // 1. Try OpenCode v2 endpoints first
    const v2Providers = await tryFetchJson(url, "/api/provider", password);
    const v2Models = await tryFetchJson(url, "/api/model", password);

    const providerNameMap = buildProviderNameMap(v2Providers);
    const defaults =
      v2Providers && v2Providers.default && typeof v2Providers.default === "object"
        ? v2Providers.default
        : {};

    if (v2Models !== undefined) {
      const grouped = groupV2Models(v2Models, providerNameMap);
      if (grouped && grouped.length > 0) {
        return { ok: true, providers: grouped, defaults };
      }
    }

    if (v2Providers !== undefined) {
      const normalizedV2 = normalizeV1Providers(v2Providers);
      if (normalizedV2.providers.length > 0) {
        return {
          ok: true,
          providers: normalizedV2.providers,
          defaults: normalizedV2.defaults
        };
      }
    }

    // 2. Fall back to v1 endpoints
    const v1Paths = ["/config/providers", "/provider"];
    for (const path of v1Paths) {
      const data = await tryFetchJson(url, path, password);
      if (data === undefined) {
        continue;
      }
      const normalized = normalizeV1Providers(data);
      return {
        ok: true,
        providers: normalized.providers,
        defaults: normalized.defaults
      };
    }

    return {
      ok: false,
      error: "No supported OpenCode provider/model endpoint returned JSON."
    };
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

function extractAssistantText(data) {
  if (!data || !Array.isArray(data.parts)) {
    return "";
  }
  return data.parts
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function parseDecisionJson(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Assistant returned an empty response.");
  }

  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const parsed = JSON.parse(cleaned);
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
  sessionPath,
  sessionId,
  password,
  goal,
  snapshot,
  history,
  model
) {
  const sendMessage = async (retryHint = "") => {
    const promptText = buildPlannerPrompt(goal, snapshot, history, retryHint);
    const body = {
      parts: [
        {
          type: "text",
          text: promptText
        }
      ]
    };
    if (model && model.providerID && model.modelID) {
      body.model = {
        providerID: model.providerID,
        modelID: model.modelID
      };
    }

    const data = await opencodeFetch(
      baseUrl,
      `${sessionPath}/${encodeURIComponent(sessionId)}/message`,
      password,
      {
        method: "POST",
        body: JSON.stringify(body)
      }
    );
    const rawText = extractAssistantText(data);
    return parseDecisionJson(rawText);
  };

  try {
    return await sendMessage();
  } catch (firstErr) {
    sendLogToPanel(
      `Invalid planner JSON (${firstErr.message}). Retrying once with formatting hint...`,
      "error"
    );
    try {
      return await sendMessage(
        'Your previous reply was not valid action JSON. Return ONLY one raw JSON object with "action" set to one of: click, type, scroll, navigate, done.'
      );
    } catch (retryErr) {
      throw new Error(`Failed to parse planner decision after retry: ${retryErr.message}`);
    }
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
  try {
    const sessionData = await opencodeFetch(baseUrl, "/api/session", password, {
      method: "POST",
      body: JSON.stringify({})
    });
    return { sessionPath: "/api/session", sessionData };
  } catch (err) {
    if (!isFallbackError(err)) {
      throw err;
    }
    const sessionData = await opencodeFetch(baseUrl, "/session", password, {
      method: "POST",
      body: JSON.stringify({})
    });
    return { sessionPath: "/session", sessionData };
  }
}

async function runAgentLoop(tabId, goal, baseUrl, password, model) {
  isRunning = true;
  const history = [];
  sendToPanel({ type: "AGENT_STATE", running: true });

  try {
    if (model && model.providerID && model.modelID) {
      sendLogToPanel(`Using model: ${model.providerID}/${model.modelID}`);
    }
    sendLogToPanel(`Creating OpenCode session at ${normalizeBaseUrl(baseUrl)}...`);
    const { sessionPath, sessionData } = await createSession(baseUrl, password);
    if (!sessionData || !sessionData.id) {
      throw new Error(`OpenCode ${sessionPath} response did not include a session id.`);
    }

    currentSessionId = sessionData.id;
    sendLogToPanel(`Session ready (${sessionPath}): ${currentSessionId}`, "ok");

    for (let step = 1; step <= MAX_STEPS && isRunning; step += 1) {
      const scanRes = await chrome.tabs.sendMessage(tabId, { type: "SCAN_PAGE" });
      if (!isRunning) break;

      if (!scanRes || !scanRes.ok || !scanRes.report) {
        throw new Error(
          scanRes && scanRes.error ? `Page scan failed: ${scanRes.error}` : "Page scan returned no report."
        );
      }

      const decision = await requestNextAction(
        baseUrl,
        sessionPath,
        currentSessionId,
        password,
        goal,
        scanRes.report,
        history,
        model
      );
      if (!isRunning) break;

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

      const execRes = await chrome.tabs.sendMessage(tabId, {
        type: "EXECUTE_ACTION",
        action: decision
      });

      if (!execRes || !execRes.ok) {
        const errText = execRes && execRes.error ? execRes.error : "Unknown action error";
        sendLogToPanel(`Action failed (${decision.action}): ${errText}`, "error");
        recordHistory(history, `${decision.action} FAILED: ${errText}`);
      } else {
        const detail =
          decision.action === "type"
            ? `id=${decision.id} text="${decision.text ?? ""}"`
            : decision.action === "click"
              ? `id=${decision.id}`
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
