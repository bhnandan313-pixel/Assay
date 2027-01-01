chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => {
    console.error("Failed to set side panel behavior:", err);
  });

const MAX_STEPS = 15;
const HISTORY_LIMIT = 6;
const ACTION_ALIASES = {
  goto: "navigate",
  open: "navigate",
  contextmenu: "rightclick",
  key: "press",
  scrollintoview: "scroll_to"
};
const VALID_ACTIONS = new Set([
  "click",
  "dblclick",
  "rightclick",
  "hover",
  "focus",
  "drag",
  "type",
  "fill",
  "clear",
  "press",
  "select",
  "check",
  "uncheck",
  "scroll",
  "scroll_to",
  "read",
  "get",
  "is",
  "navigate",
  "back",
  "forward",
  "reload",
  "open_tab",
  "switch_tab",
  "close_tab",
  "wait",
  "wait_url",
  "done",
  "fail"
]);

let isRunning = false;
let currentSessionId = null;
let activeTargetTabId = null;
let activeTouchedFrameIds = new Set([0]);

async function hideCursorEverywhere(tabId, touchedFrames = activeTouchedFrameIds) {
  if (typeof tabId !== "number") return;
  const frameIds = new Set([0]);
  if (touchedFrames) {
    for (const fid of touchedFrames) {
      if (typeof fid === "number") frameIds.add(fid);
    }
  }
  try {
    if (chrome.webNavigation && typeof chrome.webNavigation.getAllFrames === "function") {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      if (Array.isArray(frames)) {
        for (const f of frames) {
          if (f && typeof f.frameId === "number") frameIds.add(f.frameId);
        }
      }
    }
  } catch {
    // Tab may be closed or restricted
  }

  const tasks = [];
  for (const fid of frameIds) {
    tasks.push(
      chrome.tabs
        .sendMessage(tabId, { type: "HIDE_CURSOR" }, { frameId: fid })
        .catch(() => {})
    );
  }
  await Promise.allSettled(tasks);
}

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

function buildPlannerPrompt(goal, context, history, retryHint = "") {
  const historyText =
    history.length > 0
      ? history
          .map((item, index) => `${index + 1}. ${item}`)
          .join("\n")
      : "None yet.";

  const tabInfo = context.currentTab || {};
  const scrollInfo = context.scroll || {};
  const openTabsText =
    Array.isArray(context.openTabs) && context.openTabs.length > 0
      ? context.openTabs.join("\n")
      : "(unavailable)";
  const lastActionText = context.lastActionText || "None yet.";
  const questionBlocksText = context.questionBlocksText || "(none detected)";
  const pageText = context.pageText || context.textExcerpt || "(empty)";
  const snapshotText = context.snapshot || "(no interactive elements)";

  const parts = [
    "<SYSTEM_RULES>",
    "You are ONLY a vision-free browser planner.",
    'Keep returning ONE flat JSON object using "action" (never wrapped in an "actions" array or nested object). Example: {"action":"click","id":1,"reason":"..."}',
    "Reply with STRICT SINGLE JSON OBJECT ONLY (no prose, no markdown fences, no tool calls).",
    "",
    "Available actions:",
    '- Mouse: click {id, button?, modifiers?}, dblclick {id}, rightclick {id}, hover {id}, focus {id}, drag {sourceId, targetId}',
    '- Text/Forms: type {id, text, clear?, submit?}, fill {id, text, submit?}, clear {id}, press {key, id?}, select {id, value|label}, check {id}, uncheck {id}',
    '- Scroll: scroll {direction: "down"|"up"|"left"|"right"|"top"|"bottom", amount?, id?}, scroll_to {id}',
    '- Read/Check: read {}, get {property: "text"|"value"|"html"|"url"|"title"|"href"|"attr"|"checked"|"disabled", id?, attrName?}, is {state: "visible"|"enabled"|"disabled"|"checked"|"focused"|"editable", id}',
    '- Navigation: navigate {url}, back {}, forward {}, reload {}',
    '- Tabs: open_tab {url?}, switch_tab {tabId}, close_tab {tabId?}',
    '- Timing/Finish: wait {ms? | text? | selector? | id? | gone? | url?, timeout?}, wait_url {pattern, timeout?}, done {summary}, fail {reason}',
    'Include a short "reason" string in action objects.',
    "",
    "Rules:",
    "1. Element IDs expire after every action — only use IDs from the latest scan.",
    "2. Never invoke shell, file, or external tools; respond with ONLY one JSON object.",
    "3. Never report done until the page/action result actually confirms the goal succeeded (if type failed or LAST ACTION returned ok: false, fix it or try a different strategy instead of declaring done).",
    "4. If an element is covered by a cookie banner/modal/popup, dismiss the covering element first.",
    "5. Stop on sensitive actions (real purchases, deleting data, sending irreversible messages, entering passwords) unless explicitly instructed, returning done with a note asking the user to confirm/complete it.",
    "6. Use press only for control/navigation keys (Enter, Tab, Escape, Backspace, Delete, Ctrl+A, Arrow*), never to type letters one by one.",
    "7. Before clicking an answer, carefully read the full question text in DETECTED_QUESTION_BLOCKS / VISIBLE_PAGE_TEXT and match it against the exact label of each option (radio/checkbox/button/card).",
    "8. If a button like Next, Submit, Check, or Skip is marked [off-screen], click or scroll_to it directly instead of claiming it is missing.",
    "9. If a quiz question is not yet visible, scroll down or call read once before assuming it doesn't exist.",
    "10. If Next/Submit is disabled, select an answer first — or look for a Skip button if instructed to skip.",
    "11. After submitting/clicking Next, wait briefly if needed and re-check the new question text in the next scan to confirm the page actually advanced.",
    "12. Keep returning ONE flat JSON object using 'action' (never wrapped in an 'actions' array).",
    "</SYSTEM_RULES>",
    "",
    "<GOAL>",
    goal,
    "</GOAL>",
    "",
    "<CURRENT_TAB>",
    `[${tabInfo.id ?? "?"}] ${tabInfo.title || ""} | ${tabInfo.url || ""} | scroll y=${scrollInfo.y ?? 0}/${scrollInfo.maxY ?? 0} (${scrollInfo.viewportW ?? 0}x${scrollInfo.viewportH ?? 0})`,
    "</CURRENT_TAB>",
    "",
    "<OPEN_TABS>",
    openTabsText,
    "</OPEN_TABS>",
    "",
    "<LAST_ACTION_AND_RESULT>",
    lastActionText,
    "</LAST_ACTION_AND_RESULT>",
    "",
    "<RECENT_HISTORY>",
    historyText,
    "</RECENT_HISTORY>",
    "",
    "<DETECTED_QUESTION_BLOCKS>",
    questionBlocksText,
    "</DETECTED_QUESTION_BLOCKS>",
    "",
    "<VISIBLE_PAGE_TEXT>",
    pageText,
    "</VISIBLE_PAGE_TEXT>",
    "",
    "<INTERACTIVE_ELEMENTS>",
    snapshotText,
    "</INTERACTIVE_ELEMENTS>"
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

function extractFirstJsonSubstring(text) {
  let start = -1;
  let openChar = "";
  let closeChar = "";

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{" || ch === "[") {
      start = i;
      openChar = ch;
      closeChar = ch === "{" ? "}" : "]";
      break;
    }
  }

  if (start === -1) {
    throw new Error("No JSON object or array found in model reply.");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  throw new Error("Incomplete JSON object or array in model reply.");
}

function parseActionReply(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Assistant returned an empty response.");
  }

  const cleaned = rawText
    .replace(/```json\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  const jsonSubstring = extractFirstJsonSubstring(cleaned);
  const parsed = JSON.parse(jsonSubstring);

  let candidate;
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new Error("Model returned an empty actions array.");
    }
    if (parsed.length > 1) {
      sendLogToPanel("Model returned multiple actions; executing first action and re-scanning.");
    }
    candidate = parsed[0];
  } else if (parsed && Array.isArray(parsed.actions) && parsed.actions.length > 0) {
    if (parsed.actions.length > 1) {
      sendLogToPanel("Model returned multiple actions; executing first action and re-scanning.");
    }
    candidate = parsed.actions[0];
  } else if (parsed && parsed.action && typeof parsed.action === "object" && !Array.isArray(parsed.action)) {
    candidate = parsed.action;
  } else {
    candidate = parsed;
  }

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("Decision must be a JSON object.");
  }

  const rawName = String(candidate.action ?? candidate.type ?? "").toLowerCase().trim();
  if (!rawName) {
    throw new Error("no valid action/type key");
  }

  const actionName = ACTION_ALIASES[rawName] || rawName;
  if (!VALID_ACTIONS.has(actionName)) {
    throw new Error(`Invalid action "${rawName}".`);
  }

  candidate.action = actionName;
  return candidate;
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
    return parseActionReply(firstRaw);
  } catch (firstErr) {
    const errMsg = firstErr && firstErr.message ? firstErr.message : String(firstErr);
    sendLogToPanel(
      `Failed to parse JSON action (${errMsg}). Raw: ${firstRaw.slice(0, 220)}`,
      "error"
    );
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

function isRestrictedUrl(url) {
  if (!url || typeof url !== "string") return false;
  return /^(chrome|chrome-extension|edge|about|devtools|view-source):/i.test(url) ||
    /^https:\/\/chromewebstore\.google\.com/i.test(url) ||
    /^https:\/\/chrome\.google\.com\/webstore/i.test(url);
}

function isAllowedNavUrl(url) {
  if (!url || typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function interruptibleSleep(ms) {
  const capped = Math.min(Math.max(0, Number(ms) || 0), 10000);
  const end = Date.now() + capped;
  while (Date.now() < end && isRunning) {
    await sleep(Math.min(200, end - Date.now()));
  }
  return isRunning;
}

async function waitForUrlPattern(tabId, pattern, timeoutMs = 10000) {
  const capped = Math.min(Math.max(200, Number(timeoutMs) || 10000), 10000);
  const deadline = Date.now() + capped;
  while (Date.now() < deadline && isRunning) {
    const tab = await chrome.tabs.get(tabId);
    const currentUrl = tab && tab.url ? tab.url : "";
    if (currentUrl.includes(pattern)) {
      return { ok: true, detail: `URL matched "${pattern}": ${currentUrl}` };
    }
    await interruptibleSleep(250);
  }
  if (!isRunning) {
    return { ok: false, error: "Stopped by user." };
  }
  return { ok: false, error: `wait_url timed out waiting for "${pattern}"` };
}

async function getOpenTabsSummary(windowId, targetTabId) {
  try {
    const tabs = await chrome.tabs.query({ windowId });
    return tabs.slice(0, 15).map((t) => {
      const marker = t.id === targetTabId ? "[ACTIVE] " : "";
      return `${marker}[${t.id}] ${String(t.title || "").slice(0, 50)} | ${String(t.url || "").slice(0, 90)}`;
    });
  } catch {
    return [];
  }
}

function isNonInjectableFrameUrl(url) {
  if (!url || typeof url !== "string") return false;
  return /^(chrome|chrome-extension|edge|devtools|view-source):/i.test(url) ||
    /^https:\/\/chromewebstore\.google\.com/i.test(url) ||
    /^https:\/\/chrome\.google\.com\/webstore/i.test(url);
}

function getShortFrameLabel(frameId, title, url) {
  let host = "";
  try {
    host = url ? new URL(url).host : "";
  } catch {
    host = String(url || "").slice(0, 40);
  }
  const label = title ? String(title).slice(0, 32) : host || "frame";
  return `[Frame #${frameId} - ${label}]`;
}

function formatAggregatedElementLine(globalId, frameId, meta) {
  const parts = [`[${globalId}]`];
  if (frameId !== 0) parts.push(`[frame ${frameId}]`);
  parts.push(meta.tag || "el");

  const typeRole = [meta.inputType || meta.type, meta.role].filter(Boolean).join("/");
  if (typeRole) parts.push(`(${typeRole})`);
  if (meta.inputType === "radio") parts.push("[radio]");
  else if (meta.inputType === "checkbox") parts.push("[checkbox]");
  if (meta.label) parts.push(`"${String(meta.label).replace(/"/g, "'").slice(0, 140)}"`);
  if (meta.value !== undefined && meta.value !== "") {
    parts.push(`value="${String(meta.value).replace(/"/g, "'").slice(0, 60)}"`);
  }
  if (meta.href) parts.push(`href=${meta.href}`);

  if (meta.inViewport === false) parts.push("[off-screen]");
  if (meta.disabled) parts.push("[disabled]");
  if (meta.checked === true) parts.push("[checked]");
  else if (meta.checked === false) parts.push("[unchecked]");

  const extraFlags = [];
  if (meta.expanded !== undefined) extraFlags.push(`expanded=${meta.expanded}`);
  if (meta.selected !== undefined) extraFlags.push(`selected=${meta.selected}`);
  if (meta.contenteditable) extraFlags.push("contenteditable");
  if (meta.scrollable) extraFlags.push("scrollable");
  if (extraFlags.length > 0) parts.push(`{${extraFlags.join(",")}}`);

  if (Array.isArray(meta.options) && meta.options.length > 0) {
    const optPreview = meta.options
      .map((o) => `${o.value}:${String(o.text || "").slice(0, 24)}`)
      .join(" | ");
    parts.push(`opts=[${optPreview}]`);
  }

  return parts.join(" ");
}

async function scanAllFrames(tabId, fallbackUrl) {
  let frames = [{ frameId: 0, url: fallbackUrl }];
  try {
    if (chrome.webNavigation && typeof chrome.webNavigation.getAllFrames === "function") {
      const discovered = await chrome.webNavigation.getAllFrames({ tabId });
      if (Array.isArray(discovered) && discovered.length > 0) {
        frames = discovered.filter((f) => f && typeof f.frameId === "number" && !isNonInjectableFrameUrl(f.url));
      }
    }
  } catch {
    frames = [{ frameId: 0, url: fallbackUrl }];
  }

  if (frames.length === 0) {
    frames = [{ frameId: 0, url: fallbackUrl }];
  }

  const frameElementMap = new Map();
  const respondedFrames = [];
  const rejectedFrames = [];
  const elementLines = [];
  const questionBlocks = [];
  const pageTextSections = [];
  let totalShadowRoots = 0;
  let totalZeroRectHosts = 0;
  let totalPageTextChars = 0;
  let nextGlobalId = 0;
  let topScan = null;
  let bestFrameId = 0;
  let bestFrameScore = -1;

  const initialResults = [];

  for (const frame of frames) {
    const frameId = frame.frameId;
    const frameUrl = frame.url || "";
    let res = null;
    try {
      res = await chrome.tabs.sendMessage(
        tabId,
        { type: "SCAN_PAGE", skipSameOriginIframes: true },
        { frameId }
      );
    } catch {
      rejectedFrames.push(`#${frameId} (${frameUrl || "unknown"})`);
      continue;
    }

    if (!res || !res.ok) {
      rejectedFrames.push(`#${frameId} (${frameUrl || "unknown"})`);
      continue;
    }

    const fUrl = res.url || frameUrl;
    respondedFrames.push({
      frameId,
      url: fUrl,
      title: res.title || "",
      textLen: (res.pageText || "").length,
      questionCount: Array.isArray(res.questionBlocks) ? res.questionBlocks.length : 0
    });

    if (frameId === 0) {
      topScan = res;
    }

    initialResults.push({ frameId, frameUrl: fUrl, res });
  }

  // Fallback: if zero child frames responded and top frame succeeded,
  // re-scan frameId 0 with skipSameOriginIframes: false so same-origin iframes are crawled
  const childFrameResponded = respondedFrames.some((f) => f.frameId !== 0);
  let scanResults = initialResults;
  if (!childFrameResponded && topScan) {
    try {
      const deepTop = await chrome.tabs.sendMessage(
        tabId,
        { type: "SCAN_PAGE", skipSameOriginIframes: false },
        { frameId: 0 }
      );
      if (deepTop && deepTop.ok) {
        topScan = deepTop;
        scanResults = [{ frameId: 0, frameUrl: deepTop.url || fallbackUrl, res: deepTop }];
      }
    } catch {
      scanResults = initialResults;
    }
  }

  for (const { frameId, frameUrl, res } of scanResults) {
    const stats = res.stats || {};
    totalShadowRoots += Number(stats.shadowRoots || 0);
    totalZeroRectHosts += Number(stats.zeroRectHosts || 0);

    const frameScore =
      (Array.isArray(res.questionBlocks) ? res.questionBlocks.length * 400 : 0) +
      (res.pageText || "").length +
      (Array.isArray(res.elements) ? res.elements.length * 10 : 0);
    if (frameScore > bestFrameScore) {
      bestFrameScore = frameScore;
      bestFrameId = frameId;
    }

    const frameElems = Array.isArray(res.elements) ? res.elements : [];
    const frameText = typeof res.pageText === "string" ? res.pageText.trim() : "";

    if (frameElems.length > 0 || frameText.length > 40) {
      if (Array.isArray(res.questionBlocks) && res.questionBlocks.length > 0) {
        const label = scanResults.length > 1 ? `${getShortFrameLabel(frameId, res.title, res.url || frameUrl)}\n` : "";
        questionBlocks.push(`${label}${res.questionBlocks.map((b) => `- ${b}`).join("\n")}`);
      }

      if (frameText.length > 0) {
        const label = scanResults.length > 1 ? `${getShortFrameLabel(frameId, res.title, res.url || frameUrl)}\n` : "";
        pageTextSections.push(`${label}${frameText}`);
        totalPageTextChars += frameText.length;
      }
    }

    for (const meta of frameElems) {
      nextGlobalId += 1;
      frameElementMap.set(nextGlobalId, {
        frameId,
        localId: meta.id,
        frameUrl: res.url || frameUrl
      });
      elementLines.push(formatAggregatedElementLine(nextGlobalId, frameId, meta));
    }
  }

  const combinedPageText = pageTextSections.join("\n\n").slice(0, 3200);

  return {
    frameElementMap,
    respondedFrames,
    rejectedFrames,
    bestFrameId,
    totalElements: nextGlobalId,
    totalShadowRoots,
    totalZeroRectHosts,
    totalPageTextChars,
    topScan,
    questionBlocksText: questionBlocks.join("\n\n").slice(0, 2200),
    pageText: combinedPageText,
    snapshot: elementLines.join("\n")
  };
}

async function runAgentLoop(initialTabId, goal, baseUrl, password, model, maxStepsInput) {
  isRunning = true;
  let targetTabId = initialTabId;
  activeTargetTabId = initialTabId;
  const maxSteps = Math.min(50, Math.max(1, Number(maxStepsInput) || MAX_STEPS));
  const touchedFrameIds = new Set([0]);
  activeTouchedFrameIds = touchedFrameIds;
  let activeFrameId = 0;
  let frameElementMap = new Map();
  let lastRespondedFrameIds = [0];
  const history = [];
  let lastActionText = "None yet.";
  let lastFailedKey = "";
  let consecutiveFailCount = 0;

  sendToPanel({ type: "AGENT_STATE", running: true, maxSteps });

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

    let stopReason = "max_steps";

    for (let step = 1; step <= maxSteps; step += 1) {
      if (!isRunning) {
        stopReason = "stopped";
        break;
      }

      let currentTab;
      try {
        currentTab = await chrome.tabs.get(targetTabId);
      } catch {
        stopReason = "error";
        throw new Error(`Target tab (${targetTabId}) was closed.`);
      }

      const openTabs = await getOpenTabsSummary(currentTab.windowId, targetTabId);
      let scanAgg = null;

      if (isRestrictedUrl(currentTab.url)) {
        sendLogToPanel(`Step ${step}: Tab URL is restricted (${currentTab.url}); skipping DOM scan.`);
        frameElementMap = new Map();
        lastRespondedFrameIds = [];
        scanAgg = {
          frameElementMap,
          respondedFrames: [],
          rejectedFrames: [],
          bestFrameId: 0,
          totalElements: 0,
          totalShadowRoots: 0,
          totalZeroRectHosts: 0,
          totalPageTextChars: 0,
          topScan: {
            url: currentTab.url,
            title: currentTab.title || "",
            scroll: { x: 0, y: 0, maxX: 0, maxY: 0, viewportW: 0, viewportH: 0 }
          },
          questionBlocksText: "",
          pageText: "(Restricted browser page — use navigate or open_tab to go to an http/https URL.)",
          snapshot: "(Restricted page: no interactive DOM elements accessible.)"
        };
      } else {
        sendLogToPanel(`Step ${step}: Scanning page...`);
        scanAgg = await scanAllFrames(targetTabId, currentTab.url);
        if (!isRunning) {
          stopReason = "stopped";
          break;
        }

        frameElementMap = scanAgg.frameElementMap;
        lastRespondedFrameIds = scanAgg.respondedFrames.map((f) => f.frameId);
        for (const fid of lastRespondedFrameIds) {
          touchedFrameIds.add(fid);
        }
        if (lastRespondedFrameIds.length > 0 && !lastRespondedFrameIds.includes(activeFrameId)) {
          activeFrameId = scanAgg.bestFrameId;
        }

        if (scanAgg.respondedFrames.length === 0) {
          sendLogToPanel(
            `Warning: No frames responded to SCAN_PAGE (rejected: ${scanAgg.rejectedFrames.join(", ") || "none"}). Refresh the tab and retry.`,
            "error"
          );
          stopReason = "error";
          throw new Error("Could not connect to any frame in the target tab. Refresh the page and try again.");
        }

        sendLogToPanel(
          `Step ${step}: Found ${scanAgg.totalElements} elements across ${scanAgg.respondedFrames.length} frame(s) (${scanAgg.totalShadowRoots} shadow roots, ${scanAgg.totalZeroRectHosts || 0} 0-rect hosts, ${scanAgg.totalPageTextChars} text chars).`
        );

        if (scanAgg.totalElements === 0) {
          const okList = scanAgg.respondedFrames.map((f) => `#${f.frameId} (${f.url || "unknown"})`).join(", ");
          const badList = scanAgg.rejectedFrames.join(", ") || "none";
          sendLogToPanel(
            `Warning: 0 elements found. Responded: [${okList}] | Rejected: [${badList}]`,
            "error"
          );
        }
      }

      const topScan = scanAgg.topScan || {};
      const context = {
        currentTab: {
          id: targetTabId,
          title: topScan.title || currentTab.title || "",
          url: topScan.url || currentTab.url || ""
        },
        scroll: topScan.scroll || {},
        openTabs,
        lastActionText,
        questionBlocksText: scanAgg.questionBlocksText || "(none detected)",
        pageText: scanAgg.pageText || "(empty)",
        snapshot: scanAgg.snapshot || "(no interactive elements)"
      };

      const decision = await requestNextAction(
        baseUrl,
        currentSessionId,
        password,
        goal,
        context,
        history,
        step,
        model
      );
      if (!isRunning) {
        stopReason = "stopped";
        break;
      }
      if (!decision) {
        stopReason = "error";
        break;
      }

      const reason =
        decision.action === "done"
          ? decision.summary || "Goal completed."
          : decision.action === "fail"
            ? decision.reason || "Goal failed."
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
        stopReason = "done";
        isRunning = false;
        break;
      }

      if (decision.action === "fail") {
        sendLogToPanel(`Failed: ${decision.reason || "Agent reported failure."}`, "error");
        stopReason = "fail";
        isRunning = false;
        break;
      }

      let execRes;
      const act = decision.action;

      if (act === "navigate") {
        if (!isAllowedNavUrl(decision.url)) {
          execRes = { ok: false, error: `Blocked or invalid URL scheme: "${decision.url}". Only http:// and https:// are allowed.` };
        } else {
          await chrome.tabs.update(targetTabId, { url: decision.url.trim() });
          await waitForTabComplete(targetTabId, 12000);
          activeFrameId = 0;
          execRes = { ok: true, detail: `Navigated to ${decision.url.trim()}` };
        }
      } else if (act === "back") {
        await chrome.tabs.goBack(targetTabId);
        await waitForTabComplete(targetTabId, 12000);
        activeFrameId = 0;
        execRes = { ok: true, detail: "Navigated back" };
      } else if (act === "forward") {
        await chrome.tabs.goForward(targetTabId);
        await waitForTabComplete(targetTabId, 12000);
        activeFrameId = 0;
        execRes = { ok: true, detail: "Navigated forward" };
      } else if (act === "reload") {
        await chrome.tabs.reload(targetTabId);
        await waitForTabComplete(targetTabId, 12000);
        activeFrameId = 0;
        execRes = { ok: true, detail: "Reloaded tab" };
      } else if (act === "open_tab") {
        const createOpts = { active: true };
        if (decision.url) {
          if (!isAllowedNavUrl(decision.url)) {
            execRes = { ok: false, error: `Blocked or invalid URL scheme: "${decision.url}".` };
          } else {
            createOpts.url = decision.url.trim();
          }
        }
        if (!execRes) {
          const oldTabId = targetTabId;
          await hideCursorEverywhere(oldTabId, touchedFrameIds);
          const newTab = await chrome.tabs.create(createOpts);
          targetTabId = newTab.id;
          activeTargetTabId = targetTabId;
          activeFrameId = 0;
          if (createOpts.url) {
            await waitForTabComplete(targetTabId, 12000);
          }
          execRes = { ok: true, detail: `Opened tab [${targetTabId}]${createOpts.url ? ` at ${createOpts.url}` : ""}` };
        }
      } else if (act === "switch_tab") {
        const nextTabId = Number(decision.tabId ?? decision.id);
        if (!Number.isFinite(nextTabId)) {
          execRes = { ok: false, error: "switch_tab requires a numeric tabId." };
        } else {
          if (nextTabId !== targetTabId) {
            await hideCursorEverywhere(targetTabId, touchedFrameIds);
          }
          await chrome.tabs.update(nextTabId, { active: true });
          targetTabId = nextTabId;
          activeTargetTabId = targetTabId;
          activeFrameId = 0;
          execRes = { ok: true, detail: `Switched to tab [${targetTabId}]` };
        }
      } else if (act === "close_tab") {
        const closeId = decision.tabId !== undefined ? Number(decision.tabId) : targetTabId;
        if (!Number.isFinite(closeId)) {
          execRes = { ok: false, error: "close_tab received invalid tabId." };
        } else {
          const tabToClose = await chrome.tabs.get(closeId);
          const windowTabs = await chrome.tabs.query({ windowId: tabToClose.windowId });
          await chrome.tabs.remove(closeId);
          if (closeId === targetTabId) {
            const fallback = windowTabs.find((t) => t.id !== closeId);
            if (!fallback) {
              sendLogToPanel("Action result: Closed last tab. Stopping agent.", "info");
              stopReason = "stopped";
              isRunning = false;
              break;
            }
            targetTabId = fallback.id;
            activeFrameId = 0;
            await chrome.tabs.update(targetTabId, { active: true });
          }
          execRes = { ok: true, detail: `Closed tab [${closeId}], active target is [${targetTabId}]` };
        }
      } else if (act === "wait_url" || (act === "wait" && decision.url)) {
        const pattern = String(decision.pattern ?? decision.url ?? "");
        execRes = await waitForUrlPattern(targetTabId, pattern, decision.timeout || 10000);
      } else if (
        act === "wait" &&
        decision.ms !== undefined &&
        !decision.text &&
        !decision.selector &&
        !decision.id &&
        !decision.gone
      ) {
        const ok = await interruptibleSleep(decision.ms);
        execRes = ok
          ? { ok: true, detail: `Waited ${Math.min(Math.max(0, Number(decision.ms) || 0), 10000)}ms` }
          : { ok: false, error: "Stopped by user." };
      } else if (isRestrictedUrl(currentTab.url)) {
        execRes = {
          ok: false,
          error: `Cannot execute "${act}" on restricted page (${currentTab.url}). Use navigate or open_tab.`
        };
      } else if (act === "read") {
        const readParts = [];
        const frameIds = lastRespondedFrameIds.length > 0 ? lastRespondedFrameIds : [0];
        for (const fid of frameIds) {
          try {
            const r = await chrome.tabs.sendMessage(
              targetTabId,
              { type: "EXECUTE_ACTION", action: decision },
              { frameId: fid }
            );
            if (r && r.ok && r.data) {
              readParts.push(frameIds.length > 1 ? `[Frame #${fid}]\n${r.data}` : String(r.data));
            }
          } catch {
            // Skip unresponsive frame
          }
        }
        const combined = readParts.join("\n\n").slice(0, 6000);
        execRes = combined
          ? { ok: true, detail: `Read ${combined.length} chars across ${readParts.length} frame(s)`, data: combined }
          : { ok: false, error: "No readable text found in any frame." };
      } else if (act === "drag") {
        const srcGlobal = Number(decision.sourceId ?? decision.fromId ?? decision.id);
        const dstGlobal = Number(decision.targetId ?? decision.toId);
        const srcEntry = frameElementMap.get(srcGlobal);
        const dstEntry = frameElementMap.get(dstGlobal);
        if (!srcEntry || !dstEntry) {
          execRes = { ok: false, error: `Drag source/target ID not found in latest scan (${srcGlobal} -> ${dstGlobal}).` };
        } else if (srcEntry.frameId !== dstEntry.frameId) {
          execRes = {
            ok: false,
            error: `Cannot drag across different frames (frame ${srcEntry.frameId} -> frame ${dstEntry.frameId}).`
          };
        } else {
          const routedAction = {
            ...decision,
            sourceId: srcEntry.localId,
            targetId: dstEntry.localId
          };
          activeFrameId = srcEntry.frameId;
          execRes = await chrome.tabs.sendMessage(
            targetTabId,
            { type: "EXECUTE_ACTION", action: routedAction },
            { frameId: srcEntry.frameId }
          );
        }
      } else {
        const rawId = decision.id ?? decision.elementId ?? decision.targetId;
        const hasId = rawId !== undefined && rawId !== null && rawId !== "";

        if (hasId) {
          const entry = frameElementMap.get(Number(rawId));
          if (!entry) {
            execRes = {
              ok: false,
              error: `Element id="${rawId}" not found in latest multi-frame scan.`
            };
          } else {
            const routedAction = { ...decision, id: entry.localId };
            delete routedAction.elementId;
            delete routedAction.targetId;
            activeFrameId = entry.frameId;
            try {
              execRes = await chrome.tabs.sendMessage(
                targetTabId,
                { type: "EXECUTE_ACTION", action: routedAction },
                { frameId: entry.frameId }
              );
            } catch (sendErr) {
              const sendErrMsg = sendErr && sendErr.message ? sendErr.message : String(sendErr);
              sendLogToPanel(`Action result error (frame ${entry.frameId}): ${sendErrMsg}`, "error");
              execRes = { ok: false, error: `Frame ${entry.frameId} error: ${sendErrMsg}` };
            }
          }
        } else if (act === "wait" && (decision.text || decision.selector || decision.gone)) {
          const candidateFrames = [
            activeFrameId,
            ...lastRespondedFrameIds.filter((fid) => fid !== activeFrameId)
          ];
          const uniqueFrames = Array.from(new Set(candidateFrames));
          let matched = null;
          for (const fid of uniqueFrames) {
            try {
              const r = await chrome.tabs.sendMessage(
                targetTabId,
                { type: "EXECUTE_ACTION", action: { ...decision, timeout: Math.min(Number(decision.timeout) || 3000, 3000) } },
                { frameId: fid }
              );
              if (r && r.ok) {
                matched = r;
                activeFrameId = fid;
                break;
              }
            } catch {
              // Try next frame
            }
          }
          execRes = matched || { ok: false, error: `Wait condition not met in any frame.` };
        } else {
          const targetFrame = lastRespondedFrameIds.includes(activeFrameId)
            ? activeFrameId
            : scanAgg.bestFrameId;
          activeFrameId = targetFrame;
          try {
            execRes = await chrome.tabs.sendMessage(
              targetTabId,
              { type: "EXECUTE_ACTION", action: decision },
              { frameId: targetFrame }
            );
          } catch (sendErr) {
            const sendErrMsg = sendErr && sendErr.message ? sendErr.message : String(sendErr);
            sendLogToPanel(`Action result error (frame ${targetFrame}): ${sendErrMsg}`, "error");
            execRes = { ok: false, error: `Frame ${targetFrame} error: ${sendErrMsg}` };
          }
        }
      }

      sendLogToPanel(
        `Action result: ${JSON.stringify(execRes)}`,
        execRes && execRes.ok ? "ok" : "error"
      );

      const actionKey = JSON.stringify({ ...decision, reason: undefined });
      if (!execRes || !execRes.ok) {
        const errText = execRes && execRes.error ? execRes.error : "Unknown action error";
        if (actionKey === lastFailedKey) {
          consecutiveFailCount += 1;
        } else {
          lastFailedKey = actionKey;
          consecutiveFailCount = 1;
        }
        const loopWarning =
          consecutiveFailCount >= 2
            ? "\nWARNING: This exact action has failed 2+ times in a row. Choose a DIFFERENT approach or strategy."
            : "";
        lastActionText = `action=${JSON.stringify(decision)}\nresult=FAILED: ${errText}${loopWarning}`;
        recordHistory(history, `${act} FAILED: ${errText}`);
      } else {
        lastFailedKey = "";
        consecutiveFailCount = 0;
        const detail = execRes.detail || "ok";
        lastActionText = `action=${JSON.stringify(decision)}\nresult=OK: ${detail}`;
        recordHistory(history, `${act}: ${detail} — ${reason}`);
      }

      await interruptibleSleep(600);
      if (!isRunning) {
        stopReason = "stopped";
        break;
      }
    }

    if (stopReason === "max_steps") {
      sendLogToPanel(`Max steps (${maxSteps}) reached. Stopping.`, "info");
    }
  } catch (err) {
    let message = err && err.message ? err.message : String(err);
    if (message.includes("Receiving end does not exist")) {
      message = "Could not connect to the active tab. Refresh the page and try again.";
    }
    console.error("Agent loop error:", err);
    sendLogToPanel(`Error: ${message}`, "error");
  } finally {
    await hideCursorEverywhere(targetTabId, touchedFrameIds);
    isRunning = false;
    currentSessionId = null;
    activeTargetTabId = null;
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
      runAgentLoop(activeTab.id, goal, url, password, model, message.maxSteps);
    });
    return true;
  }

  if (message.type === "STOP_AGENT") {
    console.log("STOP_AGENT received");
    isRunning = false;
    if (typeof activeTargetTabId === "number") {
      hideCursorEverywhere(activeTargetTabId, activeTouchedFrameIds).catch(() => {});
    }
    sendLogToPanel("Stop requested. Halting agent after current operation...");
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
