const DEFAULT_URL = "http://127.0.0.1:4096";

const urlInput = document.getElementById("opencode-url");
const passwordInput = document.getElementById("opencode-password");
const modelSelect = document.getElementById("modelSelect");
const refreshModelsBtn = document.getElementById("refresh-models-btn");
const goalInput = document.getElementById("goal");
const testBtn = document.getElementById("test-btn");
const runBtn = document.getElementById("run-btn");
const stopBtn = document.getElementById("stop-btn");
const stepLog = document.getElementById("step-log");

let savedModelValue = "";
stopBtn.disabled = true;

function appendLog(text, level = "info") {
  const entry = document.createElement("div");
  entry.className = `log-entry log-${level}`;
  const timestamp = new Date().toLocaleTimeString();
  entry.textContent = `[${timestamp}] ${text}`;
  stepLog.appendChild(entry);
  stepLog.scrollTop = stepLog.scrollHeight;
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
  return totalModels;
}

function refreshModels() {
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
        appendLog(`Model fetch error: ${chrome.runtime.lastError.message}`, "error");
        if (modelSelect.options.length === 0 || !modelSelect.value) {
          modelSelect.innerHTML = '<option value="">Unable to load models</option>';
        }
        return;
      }
      if (!response || !response.ok) {
        const errText = response && response.error ? response.error : "Unknown error";
        appendLog(`Failed to load models: ${errText}`, "error");
        if (modelSelect.options.length === 0 || !modelSelect.value) {
          modelSelect.innerHTML = '<option value="">Unable to load models</option>';
        }
        return;
      }

      const preferred = modelSelect.value || savedModelValue;
      const count = populateModelSelect(response.providers, response.defaults, preferred);
      const providerCount = Array.isArray(response.providers) ? response.providers.length : 0;
      appendLog(
        `Loaded ${count} model${count === 1 ? "" : "s"} across ${providerCount} provider${providerCount === 1 ? "" : "s"}.`,
        "ok"
      );
    }
  );
}

chrome.storage.local.get(["opencodeUrl", "selectedModel"], (result) => {
  if (chrome.runtime.lastError) {
    appendLog(`Storage read error: ${chrome.runtime.lastError.message}`, "error");
    return;
  }
  urlInput.value = result.opencodeUrl || DEFAULT_URL;
  savedModelValue = typeof result.selectedModel === "string" ? result.selectedModel : "";
  refreshModels();
});

modelSelect.addEventListener("change", () => {
  savedModelValue = modelSelect.value;
  chrome.storage.local.set({ selectedModel: savedModelValue });
});

refreshModelsBtn.addEventListener("click", () => {
  refreshModels();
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
        appendLog(`Connection error: ${chrome.runtime.lastError.message}`, "error");
        return;
      }
      if (response && response.ok) {
        appendLog(`Connected to OpenCode server at ${url}`, "ok");
        refreshModels();
      } else {
        const errText = response && response.error ? response.error : "Unknown error";
        appendLog(`Connection failed: ${errText}`, "error");
      }
    }
  );
});

runBtn.addEventListener("click", () => {
  const url = urlInput.value.trim();
  const password = passwordInput.value;
  const goal = goalInput.value.trim();

  if (!url) {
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

  const payload = {
    type: "START_AGENT",
    goal,
    url,
    password
  };
  if (model) {
    payload.model = model;
  }

  chrome.runtime.sendMessage(
    payload,
    (response) => {
      if (chrome.runtime.lastError) {
        appendLog(`Start error: ${chrome.runtime.lastError.message}`, "error");
        return;
      }
      if (response && response.error) {
        appendLog(`Start error: ${response.error}`, "error");
      }
    }
  );
});

stopBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_AGENT" }, () => {
    if (chrome.runtime.lastError) {
      appendLog(`Stop error: ${chrome.runtime.lastError.message}`, "error");
    }
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") {
    return;
  }
  if (message.type === "LOG" && typeof message.text === "string") {
    appendLog(message.text, message.level || "info");
  } else if (message.type === "STEP") {
    const reasonText = message.reason ? ` — ${message.reason}` : "";
    appendLog(`[Step ${message.step}] ${message.action}${reasonText}`, "info");
  } else if (message.type === "AGENT_STATE") {
    const running = Boolean(message.running);
    runBtn.disabled = running;
    stopBtn.disabled = !running;
  }
});
