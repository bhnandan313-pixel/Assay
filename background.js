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
  const snippet = text.replace(/\s+/g, " ").trim().slice(0, 120);
  const isHtml = trimmed.startsWith("<");

  if (!response.ok) {
    const err = new Error(
      `HTTP ${response.status} ${response.statusText}${snippet ? `: ${snippet}` : ""}`
    );
    err.status = response.status;
    err.isHtml = isHtml;
    err.bodySnippet = snippet;
    throw err;
  }

  if (isHtml) {
    const err = new Error(
      `Endpoint ${path} returned HTML instead of JSON (HTTP ${response.status}): ${snippet}`
    );
    err.status = response.status;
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
      `Invalid JSON from ${path} (HTTP ${response.status}): ${snippet}`
    );
    err.status = response.status;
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

  if (Array.isArray(obj.parts)) {
    const joined = obj.parts
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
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
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (joined) return joined;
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

function isAssistantMessage(msg) {
  if (!msg || typeof msg !== "object") {
    return false;
  }
  const role = msg.role || (msg.info && msg.info.role) || "";
  return String(role).toLowerCase() === "assistant";
}

function getMessageId(msg) {
  if (!msg || typeof msg !== "object") {
    return "";
  }
  return String(msg.id || (msg.info && msg.info.id) || "");
}

function isMessageComplete(msg) {
  if (!msg || typeof msg !== "object") {
    return false;
  }
  const status = typeof msg.status === "string" ? msg.status.toLowerCase() : "";
  if (status === "streaming" || status === "pending" || status === "running") {
    return false;
  }
  if (msg.info && msg.info.time && !msg.info.time.completed && !msg.info.finish) {
    return false;
  }
  return true;
}

async function pollForAssistantReply(
  baseUrl,
  sessionId,
  password,
  seenIds,
  prevCount,
  timeoutMs = 30000
) {
  const deadline = Date.now() + timeoutMs;
  const messagePath = `/api/session/${encodeURIComponent(sessionId)}/message`;
  let lastPollResponse = null;

  sendLogToPanel("Waiting for model reply...");

  while (Date.now() < deadline) {
    if (!isRunning) {
      break;
    }

    await sleep(1000);
    if (!isRunning) {
      break;
    }

    const res = await opencodeFetch(baseUrl, messagePath, password, {
      method: "GET"
    });
    lastPollResponse = res;
    const messages = getMessageList(res);

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (!isAssistantMessage(msg)) {
        continue;
      }
      const msgId = getMessageId(msg);
      const isNew = msgId ? !seenIds.has(msgId) : i >= prevCount;
      if (!isNew || !isMessageComplete(msg)) {
        continue;
      }
      const text = extractAssistantText(msg);
      if (text) {
        return text;
      }
    }
  }

  if (!isRunning) {
    return null;
  }

  const snippet = JSON.stringify(lastPollResponse).slice(0, 200);
  sendLogToPanel(`Polling timed out (30s). Last /message response: ${snippet}`, "error");
  throw new Error(`Timed out waiting for assistant reply. Last /message response: ${snippet}`);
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

    let seenIds = new Set();
    let prevCount = 0;
    try {
      const existingRes = await opencodeFetch(
        baseUrl,
        `/api/session/${encodedId}/message`,
        password,
        { method: "GET" }
      );
      const existingList = getMessageList(existingRes);
      prevCount = existingList.length;
      seenIds = new Set(existingList.map(getMessageId).filter(Boolean));
    } catch {
      seenIds = new Set();
      prevCount = 0;
    }

    sendLogToPanel(
      retryHint
        ? `Step ${step}: Retrying prompt with JSON formatting hint...`
        : `Step ${step}: Sending prompt to OpenCode...`
    );

    const modelObject = {
      providerID: model.providerID,
      modelID: model.modelID
    };
    const modelString = `${model.providerID}/${model.modelID}`;

    let promptRes;
    try {
      promptRes = await opencodeFetch(
        baseUrl,
        `/api/session/${encodedId}/prompt`,
        password,
        {
          method: "POST",
          body: JSON.stringify({ text: promptText, model: modelObject })
        }
      );
    } catch (err) {
      const errText = `${err && err.message ? err.message : ""} ${err && err.bodySnippet ? err.bodySnippet : ""}`;
      if (err && err.status === 400 && /model/i.test(errText)) {
        sendLogToPanel(
          `Step ${step}: /prompt rejected object model format, retrying with "${modelString}"...`
        );
        promptRes = await opencodeFetch(
          baseUrl,
          `/api/session/${encodedId}/prompt`,
          password,
          {
            method: "POST",
            body: JSON.stringify({ text: promptText, model: modelString })
          }
        );
      } else {
        throw err;
      }
    }

    const directText = extractAssistantText(promptRes);
    const rawText = directText
      ? directText
      : await pollForAssistantReply(baseUrl, sessionId, password, seenIds, prevCount, 30000);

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
  const modelPath = `/api/session/${encodeURIComponent(sessionId)}/model`;
  const modelString = `${model.providerID}/${model.modelID}`;
  const objectPayload = {
    model: {
      providerID: model.providerID,
      modelID: model.modelID
    }
  };
  const stringPayload = {
    model: modelString
  };

  try {
    await opencodeFetch(baseUrl, modelPath, password, {
      method: "POST",
      body: JSON.stringify(objectPayload)
    });
    sendLogToPanel(`Session model set: ${modelString}`, "ok");
    return;
  } catch (firstErr) {
    const firstMsg = firstErr && firstErr.message ? firstErr.message : String(firstErr);
    if (firstErr && firstErr.status === 400) {
      try {
        await opencodeFetch(baseUrl, modelPath, password, {
          method: "POST",
          body: JSON.stringify(stringPayload)
        });
        sendLogToPanel(`Session model set (string format): ${modelString}`, "ok");
        return;
      } catch (retryErr) {
        const retryMsg = retryErr && retryErr.message ? retryErr.message : String(retryErr);
        console.warn("Failed setting session model with both formats:", {
          firstMsg,
          retryMsg
        });
        sendLogToPanel(
          `Warning: Could not set session model (object: ${firstMsg} | string: ${retryMsg}).`,
          "error"
        );
        return;
      }
    }

    console.warn("Non-fatal error setting session model:", firstMsg);
    sendLogToPanel(`Warning: Could not set session model (${firstMsg}).`, "error");
  }
}

async function runAgentLoop(tabId, goal, baseUrl, password, model) {
  isRunning = true;
  const history = [];
  sendToPanel({ type: "AGENT_STATE", running: true });

  try {
    if (!model || !model.providerID || !model.modelID) {
      sendLogToPanel("Error: Please select a model from the dropdown first.", "error");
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
