const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, [role="button"], [role="link"], [contenteditable="true"]';
const MAX_ELEMENTS = 60;
const MAX_LABEL_LENGTH = 60;

function extractLabel(el) {
  const raw =
    el.innerText ||
    el.getAttribute("placeholder") ||
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    (el.tagName === "INPUT" ? el.value : "") ||
    "";

  const cleaned = raw.replace(/\s+/g, " ").replace(/"/g, "'").trim();
  if (cleaned.length > MAX_LABEL_LENGTH) {
    return `${cleaned.slice(0, MAX_LABEL_LENGTH - 3)}...`;
  }
  return cleaned;
}

function scanPage() {
  document
    .querySelectorAll("[data-agent-id]")
    .forEach((el) => el.removeAttribute("data-agent-id"));

  const elements = document.querySelectorAll(INTERACTIVE_SELECTOR);
  const lines = [];
  let nextId = 0;

  for (const el of elements) {
    if (nextId >= MAX_ELEMENTS) {
      break;
    }

    if (el.closest('[data-agent-ignore="true"]')) {
      continue;
    }

    if (el.tagName === "INPUT" && el.type === "hidden") {
      continue;
    }

    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      parseFloat(style.opacity) === 0
    ) {
      continue;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      continue;
    }

    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      continue;
    }

    nextId += 1;
    el.setAttribute("data-agent-id", String(nextId));

    const tag = el.tagName.toLowerCase();
    const typeAttr = el.getAttribute("type");
    const roleAttr = el.getAttribute("role");
    const typeRole = [typeAttr, roleAttr].filter(Boolean).join("/");
    const meta = typeRole ? ` (${typeRole})` : "";
    const label = extractLabel(el);

    lines.push(`[${nextId}] ${tag}${meta} "${label}"`);
  }

  return `URL: ${window.location.href}\nTitle: ${document.title}\n${lines.join("\n")}`;
}

async function executeAction(actionObj) {
  try {
    if (!actionObj || typeof actionObj !== "object") {
      return { ok: false, error: "Invalid action object." };
    }

    const actionType = String(actionObj.type || actionObj.action || "").toLowerCase();

    if (actionType === "navigate") {
      if (typeof actionObj.url !== "string" || !actionObj.url.trim()) {
        return { ok: false, error: "navigate action requires a non-empty url." };
      }
      window.location.href = actionObj.url.trim();
      return { ok: true };
    }

    if (!window.agentCursor) {
      return { ok: false, error: "window.agentCursor is not available." };
    }

    if (actionType === "scroll") {
      const direction = actionObj.direction === "up" ? "up" : "down";
      await window.agentCursor.scroll(direction);
      return { ok: true };
    }

    if (actionType === "click") {
      const el = document.querySelector(`[data-agent-id="${actionObj.id}"]`);
      if (!el) {
        return { ok: false, error: `Element with data-agent-id="${actionObj.id}" not found.` };
      }
      await window.agentCursor.click(el, actionObj.label || "Clicking...");
      return { ok: true };
    }

    if (actionType === "type") {
      const el = document.querySelector(`[data-agent-id="${actionObj.id}"]`);
      if (!el) {
        return { ok: false, error: `Element with data-agent-id="${actionObj.id}" not found.` };
      }
      await window.agentCursor.type(el, actionObj.text ?? "");
      return { ok: true };
    }

    return { ok: false, error: `Unsupported action: ${actionType || "(empty)"}` };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
}

window.scanPage = scanPage;
window.executeAction = executeAction;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "SCAN_PAGE") {
    try {
      const report = scanPage();
      sendResponse({ ok: true, report });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    }
    return false;
  }

  if (message.type === "EXECUTE_ACTION") {
    executeAction(message.action || message).then(sendResponse);
    return true;
  }

  return false;
});
