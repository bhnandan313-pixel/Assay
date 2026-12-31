async function scanPage() {
  // 1. Remove previous IDs
  document.querySelectorAll('[data-agent-id]').forEach(el => el.removeAttribute('data-agent-id'));

  const selectors = [
    'a', 'button', 'input', 'textarea', 'select', 
    '[role="button"]', '[role="link"]', '[contenteditable="true"]'
  ];
  const elements = Array.from(document.querySelectorAll(selectors.join(',')));
  
  let count = 0;
  let report = `${window.location.href} | ${document.title}\n`;

  for (const el of elements) {
    if (count >= 60) break;

    // Filter: inside [data-agent-ignore="true"]
    if (el.closest('[data-agent-ignore="true"]')) continue;

    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);

    // Filter: hidden or zero size
    if (
      style.display === 'none' || 
      style.visibility === 'hidden' || 
      parseFloat(style.opacity) === 0 ||
      rect.width === 0 || 
      rect.height === 0
    ) continue;

    // Filter: outside viewport
    if (rect.bottom < 0 || rect.top > window.innerHeight) continue;

    // Stamp
    count++;
    el.setAttribute('data-agent-id', count.toString());

    // Extract text/label
    let text = el.innerText || el.getAttribute('aria-label') || el.placeholder || '';
    text = text.trim().replace(/\n/g, ' ');
    if (text.length > 60) text = text.substring(0, 60) + '...';
    if (text.length === 0) text = '(empty)';

    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || '';
    const typeInfo = role ? `(${role})` : '';
    
    report += `[${count}] ${tag} ${typeInfo} "${text}"\n`;
  }

  return report;
}

async function executeAction(action) {
  try {
    if (action.type === 'click') {
      const el = document.querySelector(`[data-agent-id="${action.id}"]`);
      if (!el) throw new Error(`Element with id ${action.id} not found`);
      await window.agentCursor.click(el);
    } else if (action.type === 'type') {
      const el = document.querySelector(`[data-agent-id="${action.id}"]`);
      if (!el) throw new Error(`Element with id ${action.id} not found`);
      await window.agentCursor.type(el, action.text);
    } else if (action.type === 'scroll') {
      await window.agentCursor.scroll(action.direction);
    } else if (action.type === 'navigate') {
      window.location.href = action.url;
      return { ok: true };
    } else {
      throw new Error(`Unknown action type: ${action.type}`);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Expose to window for testing in DevTools
window.scanPage = scanPage;
window.executeAction = executeAction;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'SCAN_PAGE') {
    scanPage().then(report => sendResponse({ report }));
    return true; 
  }
  if (message.type === 'EXECUTE_ACTION') {
    executeAction(message.action).then(res => sendResponse(res));
    return true;
  }
});
