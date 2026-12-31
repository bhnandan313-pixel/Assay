const providerSelect = document.getElementById('provider');
const ollamaConfig = document.getElementById('ollama-config');
const opencodeConfig = document.getElementById('opencode-config');

const modelInput = document.getElementById('model-name');
const urlInput = document.getElementById('ollama-url');
const opencodeUrlInput = document.getElementById('opencode-url');
const opencodeKeyInput = document.getElementById('opencode-key');
const opencodeModelInput = document.getElementById('opencode-model');

const goalInput = document.getElementById('goal');
const runBtn = document.getElementById('run-btn');
const stopBtn = document.getElementById('stop-btn');
const logDiv = document.getElementById('log');

providerSelect.addEventListener('change', () => {
  if (providerSelect.value === 'ollama') {
    ollamaConfig.classList.remove('hidden');
    opencodeConfig.classList.add('hidden');
  } else {
    ollamaConfig.classList.add('hidden');
    opencodeConfig.classList.remove('hidden');
  }
});

function appendLog(message) {
  const entry = document.createElement('div');
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  logDiv.appendChild(entry);
  logDiv.scrollTop = logDiv.scrollHeight;
}

runBtn.addEventListener('click', () => {
  const provider = providerSelect.value;
  let goal, model, url, apiKey;

  if (provider === 'ollama') {
    goal = goalInput.value;
    model = modelInput.value;
    url = urlInput.value;
  } else {
    goal = goalInput.value;
    model = opencodeModelInput.value;
    url = opencodeUrlInput.value;
    apiKey = opencodeKeyInput.value;
  }

  if (!goal) {
    appendLog("Error: Please enter a goal.");
    return;
  }
  if (provider === 'opencode' && !apiKey) {
    appendLog("Error: API Key is required for OpenCode.");
    return;
  }

  appendLog(`Starting agent with provider: ${provider}`);
  appendLog(`Goal: ${goal}`);

  runBtn.disabled = true;
  stopBtn.disabled = false;

  chrome.runtime.sendMessage({
    type: "START_AGENT",
    provider,
    goal,
    model,
    url,
    apiKey
  }, (response) => {
    if (chrome.runtime.lastError || response?.error) {
        appendLog(`Error: ${response?.error || chrome.runtime.lastError.message}`);
        runBtn.disabled = false;
        stopBtn.disabled = true;
    }
  });
});

stopBtn.addEventListener('click', () => {
  appendLog("Stopping agent...");
  chrome.runtime.sendMessage({ type: "STOP_AGENT" });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "LOG") {
    appendLog(message.text);
  } else if (message.type === "STEP") {
    appendLog(`[Step ${message.step}] ${message.reason}`);
  } else if (message.type === "AGENT_FINISHED") {
    runBtn.disabled = false;
    stopBtn.disabled = true;
  }
});
