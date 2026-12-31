// Open side panel when the extension icon is clicked
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

let isRunning = false;
let history = [];
let stepCount = 0;
let currentGoal = "";
let currentModel = "";
let currentUrl = "";
let currentProvider = "";
let currentApiKey = "";

const MAX_STEPS = 15;
const HISTORY_LIMIT = 6;

async function runAgentLoop(tabId) {
  isRunning = true;
  stepCount = 0;
  history = [];

  try {
    while (isRunning && stepCount < MAX_STEPS) {
      stepCount++;
      console.log(`Step ${stepCount} starting...`);

      // 1. Scan Page
      const { report } = await chrome.tabs.sendMessage(tabId, { type: "SCAN_PAGE" });
      if (!report) throw new Error("Failed to get page report.");

      // 2. Call LLM
      const prompt = constructPrompt(currentGoal, report, history);
      const decision = await callLLM(currentProvider, currentModel, currentUrl, currentApiKey, prompt);
      
      if (!decision) throw new Error("LLM returned no decision.");
      
      // Log step to side panel
      chrome.runtime.sendMessage({ 
        type: "STEP", 
        step: stepCount, 
        reason: decision.reason 
      }).catch(() => {});

      // 3. Process Decision
      const { action, id, text, direction, url, summary } = decision;

      if (action === "done") {
        console.log("Goal accomplished:", summary);
        chrome.runtime.sendMessage({ type: "LOG", text: `COMPLETED: ${summary}` }).catch(() => {});
        isRunning = false;
        break;
      }

      if (action === "navigate") {
        console.log("Navigating to:", url);
        await chrome.tabs.update(tabId, { url });
        
        // Wait for page load
        await waitForTabLoad(tabId);
      } else {
        // Execute action (click, type, scroll)
        const actionObj = { type: action, id, text, direction };
        const result = await chrome.tabs.sendMessage(tabId, { 
          type: "EXECUTE_ACTION", 
          action: actionObj 
        });

        if (!result.ok) throw new Error(`Action failed: ${result.error}`);

        // Add to history
        history.push({ action, reason: decision.reason });
        if (history.length > HISTORY_LIMIT) history.shift();

        // Wait for DOM/page to settle
        await new Promise(r => setTimeout(r, 800));
      }
    }

    if (stepCount >= MAX_STEPS && isRunning) {
      chrome.runtime.sendMessage({ type: "LOG", text: "MAX STEPS REACHED. Stopping." }).catch(() => {});
    }
  } catch (err) {
    console.error("Loop error:", err);
    let userFriendlyError = err.message;
    if (err.message.includes("Receiving end does not exist")) {
      userFriendlyError = "Could not connect to the page. Please REFRESH the current tab and try again.";
    }
    chrome.runtime.sendMessage({ type: "LOG", text: `ERROR: ${userFriendlyError}` }).catch(() => {});
    isRunning = false;
  } finally {
    isRunning = false;
    chrome.runtime.sendMessage({ type: "AGENT_FINISHED" }).catch(() => {});
  }
}

function constructPrompt(goal, report, history) {
  const historyStr = history.map(h => `[${h.action}] ${h.reason}`).join('\n');
  return `
You are a vision-free browser agent. You see the page as a text snapshot.
Your goal is to accomplish the user's request by interacting with elements.

RESTRICT YOUR RESPONSE TO STRICT JSON ONLY.

Available Actions:
- {"action": "click", "id": <number>, "reason": "<string>"}
- {"action": "type", "id": <number>, "text": "<string>", "reason": "<string>"}
- {"action": "scroll", "direction": "down" | "up", "reason": "<string>"}
- {"action": "navigate", "url": "<string>", "reason": "<string>"}
- {"action": "done", "summary": "<string>"}

Current Page Snapshot:
${report}

Action History:
${historyStr || 'No actions taken yet.'}

User Goal:
${goal}

Response:
`;
}

async function callLLM(provider, model, url, apiKey, prompt) {
  const isOllama = provider === 'ollama';
  
  const body = isOllama ? {
    model: model,
    messages: [
      { role: 'system', content: 'You are a helpful browser agent. Output JSON only.' },
      { role: 'user', content: prompt }
    ],
    stream: false,
    format: 'json'
  } : {
    model: model,
    messages: [
      { role: 'system', content: 'You are a helpful browser agent. Output JSON only.' },
      { role: 'user', content: prompt }
    ],
    stream: false,
    response_format: { type: "json_object" }
  };

  const headers = { 'Content-Type': 'application/json' };
  if (!isOllama && apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const endpoint = isOllama ? url : `${url.replace(/\/$/, '')}/chat/completions`;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`LLM error (${response.status}): ${errText}`);
    }

    const data = await response.json();
    
    if (isOllama) {
        return JSON.parse(data.message.content);
    } else {
        return JSON.parse(data.choices[0].message.content);
    }
  } catch (err) {
    console.error("LLM call failed:", err);
    if (err instanceof SyntaxError) {
        console.log("Retrying LLM call due to JSON error...");
        return await callLLM(provider, model, url, apiKey, prompt); 
    }
    throw err;
  }
}

function waitForTabLoad(tabId) {
  return new Promise((resolve) => {
    const listener = (updatedTabId, info) => {
      if (updatedTabId === tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "START_AGENT") {
    if (isRunning) {
      sendResponse({ error: "Agent is already running." });
      return;
    }
    currentGoal = message.goal;
    currentModel = message.model;
    currentUrl = message.url;
    currentProvider = message.provider;
    currentApiKey = message.apiKey || "";

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        runAgentLoop(tabs[0].id);
        sendResponse({ ok: true });
      } else {
        sendResponse({ error: "No active tab found." });
      }
    });
    return true;
  }

  if (message.type === "STOP_AGENT") {
    console.log("STOP_AGENT received");
    isRunning = false;
    sendResponse({ ok: true });
  }
  return false;
});
