const DEFAULT_URL = "http://127.0.0.1:4096";

const urlInput = document.getElementById("opencode-url");
const passwordInput = document.getElementById("opencode-password");
const togglePwBtn = document.getElementById("toggle-pw-btn");
const modelSelect = document.getElementById("modelSelect");
const refreshModelsBtn = document.getElementById("refresh-models-btn");
const testBtn = document.getElementById("test-btn");

const toggleSettingsBtn = document.getElementById("toggle-settings-btn");
const reloadExtBtn = document.getElementById("reload-ext-btn");
const connDot = document.getElementById("conn-dot");
const settingsDrawer = document.getElementById("settings-drawer");
const modelChip = document.getElementById("model-chip");
const modelChipDot = document.getElementById("model-chip-dot");
const modelChipName = document.getElementById("model-chip-name");

const statusPill = document.getElementById("status-pill");
const statusText = document.getElementById("status-text");

const composerCard = document.getElementById("composer-card");
const goalInput = document.getElementById("goal");
const maxStepsInput = document.getElementById("max-steps");
const runBtn = document.getElementById("run-btn");
const stopBtn = document.getElementById("stop-btn");

const tabSteps = document.getElementById("tab-steps");
const tabLogs = document.getElementById("tab-logs");
const copyBtn = document.getElementById("copy-btn");
const clearBtn = document.getElementById("clear-btn");
const feedBody = document.getElementById("feed-body");
const stepsView = document.getElementById("steps-view");
const emptyState = document.getElementById("empty-state");
const stepLog = document.getElementById("step-log");

const footerSteps = document.getElementById("footer-steps");
const footerScan = document.getElementById("footer-scan");
const footerWarn = document.getElementById("footer-warn");

let savedModelValue = "";
let isConnected = false;
let currentStep = 0;
let maxSteps = 15;
let lastStepCard = null;
let autoScrollPinned = true;
const rawLogLines = [];

function setStatus(state, label) {
  statusPill.className = "status-pill";
  if (state) statusPill.classList.add(state);
  statusText.textContent = label;
}

function setConnectionVisual(state) {
  connDot.className = "conn-dot";
  modelChipDot.className = "model-chip-dot";
  if (state === "ok") {
    isConnected = true;
    connDot.classList.add("ok");
  } else if (state === "err") {
    isConnected = false;
    connDot.classList.add("err");
    modelChipDot.classList.add("err");
  } else {
    isConnected = false;
    modelChipDot.classList.add("idle");
  }
  updateModelChipLabel();
}

function updateModelChipLabel() {
  const opt = modelSelect.options[modelSelect.selectedIndex];
  const label = opt && opt.value ? opt.textContent : "No model selected";
  modelChipName.textContent = label;
}

function setDrawerOpen(open) {
  if (open) {
    settingsDrawer.classList.remove("hidden");
    modelChip.classList.add("hidden");
  } else {
    settingsDrawer.classList.add("hidden");
    modelChip.classList.remove("hidden");
  }
}

function updateFooterSteps() {
  footerSteps.textContent = `Step ${currentStep} / ${maxSteps}`;
}

function autoResizeGoal() {
  goalInput.style.height = "auto";
  goalInput.style.height = `${Math.min(132, Math.max(64, goalInput.scrollHeight))}px`;
}

function maybeScrollToBottom() {
  if (autoScrollPinned) {
    feedBody.scrollTop = feedBody.scrollHeight;
  }
}

feedBody.addEventListener("scroll", () => {
  const distanceFromBottom =
    feedBody.scrollHeight - feedBody.scrollTop - feedBody.clientHeight;
  autoScrollPinned = distanceFromBottom < 36;
});

function switchTab(mode) {
  const showSteps = mode === "steps";
  tabSteps.classList.toggle("active", showSteps);
  tabSteps.setAttribute("aria-selected", String(showSteps));
  tabLogs.classList.toggle("active", !showSteps);
  tabLogs.setAttribute("aria-selected", String(!showSteps));
  stepsView.classList.toggle("hidden", !showSteps);
  stepLog.classList.toggle("hidden", showSteps);
  maybeScrollToBottom();
}

function getActionBadgeClass(action) {
  const a = String(action || "").toLowerCase();
  if (a === "type" || a === "fill") return "type";
  if (a === "drag") return "drag";
  if (a === "scroll" || a === "scroll_to") return "scroll";
  if (a === "done") return "done";
  if (a === "fail") return "fail";
  if (a === "navigate" || a === "open_tab" || a === "switch_tab") return "navigate";
  return "";
}

function addStepCard(step, action, reason) {
  emptyState.classList.add("hidden");
  currentStep = Number(step) || currentStep;
  updateFooterSteps();

  const card = document.createElement("div");
  card.className = "step-card";

  const top = document.createElement("div");
  top.className = "step-top";

  const num = document.createElement("span");
  num.className = "step-num";
  num.textContent = `#${step}`;

  const badge = document.createElement("span");
  badge.className = `action-badge ${getActionBadgeClass(action)}`.trim();
  badge.textContent = String(action || "ACTION").toUpperCase();

  top.appendChild(num);
  top.appendChild(badge);
  card.appendChild(top);

  if (reason) {
    const r = document.createElement("div");
    r.className = "step-reason";
    r.textContent = reason;
    card.appendChild(r);
  }

  stepsView.appendChild(card);
  lastStepCard = card;
  maybeScrollToBottom();
}

function attachResultToLastStep(ok, text) {
  if (!lastStepCard) return;
  let existing = lastStepCard.querySelector(".step-result");
  if (!existing) {
    existing = document.createElement("div");
    lastStepCard.appendChild(existing);
  }
  existing.className = ok ? "step-result" : "step-result err";
  existing.textContent = `${ok ? "✓" : "!"} ${text}`;
  maybeScrollToBottom();
}

function parseScanStats(text) {
  const m = text.match(/Found (\d+) elements? across (\d+) frame\(s\)(?: \((\d+) shadow roots)?/);
  if (m) {
    const els = m[1];
    const frames = m[2];
    const shadows = m[3];
    footerScan.textContent = shadows
      ? `${els} els · ${frames} frames · ${shadows} shadows`
      : `${els} els · ${frames} frames`;
  }
}

function appendLog(text, level = "info") {
  const timestamp = new Date().toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });

  rawLogLines.push(`[${timestamp}] ${text}`);

  const entry = document.createElement("div");
  entry.className = `log-entry log-${level}`;

  const t = document.createElement("span");
  t.className = "log-time";
  t.textContent = timestamp;

  const msg = document.createElement("span");
  msg.className = "log-msg";
  msg.textContent = text;

  entry.appendChild(t);
  entry.appendChild(msg);
  stepLog.appendChild(entry);

  parseScanStats(text);

  if (text.startsWith("Action result:")) {
    const jsonPart = text.slice("Action result:".length).trim();
    try {
      const parsed = JSON.parse(jsonPart);
      if (parsed && parsed.ok) {
        attachResultToLastStep(true, parsed.detail || "OK");
      } else {
        attachResultToLastStep(false, (parsed && parsed.error) || "Failed");
      }
    } catch {
      attachResultToLastStep(level === "ok", jsonPart.slice(0, 120));
    }
  } else if (text.startsWith("Done:")) {
    setStatus("done", "Done");
    attachResultToLastStep(true, text.slice(5).trim());
  } else if (text.startsWith("Failed:")) {
    setStatus("error", "Error");
    attachResultToLastStep(false, text.slice(7).trim());
  } else if (text.startsWith("Stop requested") || text.includes("Stopped by user")) {
    setStatus("stopped", "Stopped");
  } else if (level === "error") {
    if (/401|Unauthorized/i.test(text)) {
      setConnectionVisual("err");
      setDrawerOpen(true);
    }
    if (/Refresh the page|Receiving end does not exist|Could not connect to/i.test(text)) {
      footerWarn.classList.remove("hidden");
    }
    if (text.startsWith("Error:")) {
      setStatus("error", "Error");
    }
  }

  maybeScrollToBottom();
}

function populateModelSelect(providers, defaults, preferredValue) {
  modelSelect.innerHTML = "";

  const validProviders = Array.isArray(providers)
    ? providers.filter((p) => p && Array.isArray(p.models) && p.models.length > 0)
    : [];

  if (validProviders.length === 0) {
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = "No models available";
    modelSelect.appendChild(emptyOpt);
    updateModelChipLabel();
    return 0;
  }

  let totalModels = 0;
  const availableValues = new Set();

  for (const provider of validProviders) {
    const group = document.createElement("optgroup");
    group.label = provider.name || provider.id;

    for (const model of provider.models) {
      const value = `${provider.id}::${model.id}`;
      const option = document.createElement("option");
      option.value = value;
      option.textContent = model.name || model.id;
      group.appendChild(option);
      availableValues.add(value);
      totalModels += 1;
    }

    modelSelect.appendChild(group);
  }

  let selectedValue = "";
  if (preferredValue && availableValues.has(preferredValue)) {
    selectedValue = preferredValue;
  } else if (defaults && typeof defaults === "object") {
    for (const provider of validProviders) {
      const defaultModelId = defaults[provider.id];
      if (defaultModelId) {
        const candidate = `${provider.id}::${defaultModelId}`;
        if (availableValues.has(candidate)) {
          selectedValue = candidate;
          break;
        }
      }
    }
  }

  if (selectedValue) {
    modelSelect.value = selectedValue;
  } else if (modelSelect.options.length > 0) {
    modelSelect.selectedIndex = 0;
  }

  savedModelValue = modelSelect.value;
  chrome.storage.local.set({ selectedModel: savedModelValue });
  updateModelChipLabel();
  return totalModels;
}

function refreshModels({ autoCollapseOnSuccess = false } = {}) {
  const url = urlInput.value.trim();
  const password = passwordInput.value;

  if (!url) {
    appendLog("Error: Please enter an OpenCode Server URL before loading models.", "error");
    return;
  }

  refreshModelsBtn.disabled = true;

  chrome.runtime.sendMessage(
    {
      type: "FETCH_MODELS",
      url,
      password
    },
    (response) => {
      refreshModelsBtn.disabled = false;
      if (chrome.runtime.lastError) {
        setConnectionVisual("err");
        setDrawerOpen(true);
        appendLog(`Model fetch error: ${chrome.runtime.lastError.message}`, "error");
        if (modelSelect.options.length === 0 || !modelSelect.value) {
          modelSelect.innerHTML = '<option value="">Unable to load models</option>';
          updateModelChipLabel();
        }
        return;
      }
      if (!response || !response.ok) {
        const errText = response && response.error ? response.error : "Unknown error";
        setConnectionVisual("err");
        setDrawerOpen(true);
        appendLog(`Failed to load models: ${errText}`, "error");
        if (modelSelect.options.length === 0 || !modelSelect.value) {
          modelSelect.innerHTML = '<option value="">Unable to load models</option>';
          updateModelChipLabel();
        }
        return;
      }

      const preferred = modelSelect.value || savedModelValue;
      const count = populateModelSelect(response.providers, response.defaults, preferred);
      const providerCount = Array.isArray(response.providers) ? response.providers.length : 0;
      setConnectionVisual("ok");
      appendLog(
        `Loaded ${count} model${count === 1 ? "" : "s"} across ${providerCount} provider${providerCount === 1 ? "" : "s"}.`,
        "ok"
      );
      if (autoCollapseOnSuccess && count > 0 && modelSelect.value) {
        setDrawerOpen(false);
      }
    }
  );
}

function triggerRun() {
  const url = urlInput.value.trim();
  const password = passwordInput.value;
  const goal = goalInput.value.trim();
  const requestedMaxSteps = Math.min(50, Math.max(1, Number(maxStepsInput.value) || 15));
  maxSteps = requestedMaxSteps;
  maxStepsInput.value = String(requestedMaxSteps);

  if (!url) {
    setDrawerOpen(true);
    appendLog("Error: Please enter an OpenCode Server URL.", "error");
    return;
  }
  if (!goal) {
    appendLog("Error: Please enter a goal.", "error");
    return;
  }

  const rawModelValue = modelSelect.value;
  const separatorIndex = rawModelValue.indexOf("::");
  const model =
    separatorIndex > 0
      ? {
          providerID: rawModelValue.slice(0, separatorIndex),
          modelID: rawModelValue.slice(separatorIndex + 2)
        }
      : undefined;

  currentStep = 0;
  lastStepCard = null;
  footerWarn.classList.add("hidden");
  updateFooterSteps();

  const payload = {
    type: "START_AGENT",
    goal,
    url,
    password,
    maxSteps: requestedMaxSteps
  };
  if (model) {
    payload.model = model;
  }

  chrome.runtime.sendMessage(payload, (response) => {
    if (chrome.runtime.lastError) {
      appendLog(`Start error: ${chrome.runtime.lastError.message}`, "error");
      return;
    }
    if (response && response.error) {
      appendLog(`Start error: ${response.error}`, "error");
    }
  });
}

// Event bindings
chrome.storage.local.get(["opencodeUrl", "selectedModel"], (result) => {
  if (chrome.runtime.lastError) {
    appendLog(`Storage read error: ${chrome.runtime.lastError.message}`, "error");
    return;
  }
  urlInput.value = result.opencodeUrl || DEFAULT_URL;
  savedModelValue = typeof result.selectedModel === "string" ? result.selectedModel : "";
  refreshModels({ autoCollapseOnSuccess: true });
});

toggleSettingsBtn.addEventListener("click", () => {
  setDrawerOpen(settingsDrawer.classList.contains("hidden"));
});

modelChip.addEventListener("click", () => {
  setDrawerOpen(true);
});

reloadExtBtn.addEventListener("click", () => {
  chrome.runtime.reload();
});

togglePwBtn.addEventListener("click", () => {
  passwordInput.type = passwordInput.type === "password" ? "text" : "password";
});

modelSelect.addEventListener("change", () => {
  savedModelValue = modelSelect.value;
  chrome.storage.local.set({ selectedModel: savedModelValue });
  updateModelChipLabel();
});

refreshModelsBtn.addEventListener("click", () => {
  refreshModels({ autoCollapseOnSuccess: false });
});

urlInput.addEventListener("change", () => {
  const url = urlInput.value.trim() || DEFAULT_URL;
  urlInput.value = url;
  chrome.storage.local.set({ opencodeUrl: url });
});

testBtn.addEventListener("click", () => {
  const url = urlInput.value.trim();
  const password = passwordInput.value;

  if (!url) {
    appendLog("Error: Please enter an OpenCode Server URL.", "error");
    return;
  }

  testBtn.disabled = true;
  appendLog(`Testing connection to ${url}...`);

  chrome.runtime.sendMessage(
    {
      type: "TEST_OPENCODE",
      url,
      password
    },
    (response) => {
      testBtn.disabled = false;
      if (chrome.runtime.lastError) {
        setConnectionVisual("err");
        setDrawerOpen(true);
        appendLog(`Connection error: ${chrome.runtime.lastError.message}`, "error");
        return;
      }
      if (response && response.ok) {
        setConnectionVisual("ok");
        appendLog(`Connected to OpenCode server at ${url}`, "ok");
        refreshModels({ autoCollapseOnSuccess: true });
      } else {
        const errText = response && response.error ? response.error : "Unknown error";
        setConnectionVisual("err");
        setDrawerOpen(true);
        appendLog(`Connection failed: ${errText}`, "error");
      }
    }
  );
});

goalInput.addEventListener("input", autoResizeGoal);
goalInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !runBtn.disabled) {
    e.preventDefault();
    triggerRun();
  }
});

runBtn.addEventListener("click", triggerRun);

stopBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_AGENT" }, () => {
    if (chrome.runtime.lastError) {
      appendLog(`Stop error: ${chrome.runtime.lastError.message}`, "error");
    }
  });
});

tabSteps.addEventListener("click", () => switchTab("steps"));
tabLogs.addEventListener("click", () => switchTab("logs"));

copyBtn.addEventListener("click", () => {
  const text = rawLogLines.join("\n");
  if (!text) return;
  navigator.clipboard.writeText(text).catch(() => {});
});

clearBtn.addEventListener("click", () => {
  rawLogLines.length = 0;
  stepLog.innerHTML = "";
  stepsView.querySelectorAll(".step-card").forEach((c) => c.remove());
  emptyState.classList.remove("hidden");
  lastStepCard = null;
  currentStep = 0;
  footerScan.textContent = "—";
  footerWarn.classList.add("hidden");
  updateFooterSteps();
});

document.querySelectorAll(".starter-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    goalInput.value = chip.getAttribute("data-goal") || "";
    autoResizeGoal();
    goalInput.focus();
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") {
    return;
  }
  if (message.type === "LOG" && typeof message.text === "string") {
    appendLog(message.text, message.level || "info");
  } else if (message.type === "STEP") {
    addStepCard(message.step, message.action, message.reason || "");
    const reasonText = message.reason ? ` — ${message.reason}` : "";
    appendLog(`[Step ${message.step}] ${message.action}${reasonText}`, "info");
  } else if (message.type === "AGENT_STATE") {
    const running = Boolean(message.running);
    if (typeof message.maxSteps === "number") {
      maxSteps = message.maxSteps;
      updateFooterSteps();
    }
    composerCard.classList.toggle("running", running);
    runBtn.classList.toggle("hidden", running);
    runBtn.disabled = running;
    stopBtn.classList.toggle("hidden", !running);
    stopBtn.disabled = !running;
    if (running) {
      setStatus("running", "Running");
    } else if (statusPill.classList.contains("running")) {
      setStatus("", "Idle");
    }
  }
});
