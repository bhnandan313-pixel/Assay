const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  "label[for]",
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[tabindex]:not([tabindex="-1"])',
  '[draggable="true"]',
  "[aria-haspopup]"
].join(",");

const QUIZ_ATTR_PATTERN = /option|choice|answer|radio|check|skip|next|prev|submit|continue|finish|quiz/i;
const QUESTION_CONTAINER_PATTERN = /question|quiz|assessment|prompt|stem|mcq|item|card|content|activity/i;
const KEY_NAV_BUTTON_PATTERN = /^(skip|next|submit|check|continue|previous|prev|back|finish|retry|done|start|show answer)\b/i;

const MAX_ELEMENTS = 120;
const MAX_SCROLLABLE_CONTAINERS = 6;
const MAX_LABEL_LENGTH = 140;
const MAX_VALUE_LENGTH = 60;
const MAX_HREF_LENGTH = 80;
const MAX_SELECT_OPTIONS = 15;
const MAX_QUESTION_BLOCKS = 10;
const MAX_QUESTION_BLOCK_CHARS = 400;
const MAX_PAGE_TEXT = 3200;
const MAX_READ_LENGTH = 6000;
const DEFAULT_SCROLL_AMOUNT = 500;
const MAX_WAIT_MS = 10000;
const DEFAULT_WAIT_TIMEOUT = 5000;
const VIEWPORT_BUFFER_PX = 300;

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BR", "DD", "DETAILS",
  "DIALOG", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE",
  "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER",
  "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY",
  "TABLE", "TD", "TH", "TR", "UL"
]);

const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH", "TEMPLATE", "HEAD", "META", "LINK"
]);

const elementMap = new Map();
const pairedInputMap = new WeakMap();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeCursor(fn) {
  if (!window.agentCursor) {
    return;
  }
  try {
    await fn(window.agentCursor);
  } catch (err) {
    console.warn("Cursor error:", err);
  }
}

function normalizeWhitespace(str) {
  return String(str ?? "").replace(/\s+/g, " ").trim();
}

function truncate(str, maxLen) {
  const s = normalizeWhitespace(str);
  if (s.length > maxLen) {
    return `${s.slice(0, Math.max(0, maxLen - 3))}...`;
  }
  return s;
}

function getComposedParent(node) {
  if (!node) return null;
  return node.assignedSlot || node.parentNode || node.host || null;
}

function isIgnoredElement(el) {
  if (!el) return true;
  let cur = el;
  while (cur) {
    if (cur.id === "agent-cursor-host") return true;
    if (
      cur.getAttribute &&
      (cur.getAttribute("data-agent-ignore") === "true" ||
        cur.getAttribute("data-agent-cursor-host") === "true")
    ) {
      return true;
    }
    cur = getComposedParent(cur);
  }
  return false;
}

function getOwnerView(el) {
  return (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
}

function collectRoots(startRoot = document, { skipSameOriginIframes = false } = {}) {
  const roots = [];
  const visited = new WeakSet();
  let shadowRootsCount = 0;
  let zeroRectHostsCount = 0;

  const visit = (root) => {
    if (!root || visited.has(root)) {
      return;
    }
    visited.add(root);
    roots.push(root);

    let all;
    try {
      all = root.querySelectorAll("*");
    } catch {
      return;
    }

    for (const el of all) {
      if (el.id === "agent-cursor-host") continue;
      if (el.getAttribute && el.getAttribute("data-agent-ignore") === "true") continue;

      if (el.shadowRoot && !visited.has(el.shadowRoot)) {
        shadowRootsCount += 1;
        try {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) {
            zeroRectHostsCount += 1;
          }
        } catch {
          // Still descend into open shadowRoot
        }
        visit(el.shadowRoot);
      }

      if (!skipSameOriginIframes && (el.tagName === "IFRAME" || el.tagName === "FRAME")) {
        try {
          const frameDoc = el.contentDocument;
          if (frameDoc && !visited.has(frameDoc)) {
            visit(frameDoc);
          }
        } catch {
          // Cross-origin iframe — handled separately by all_frames: true
        }
      }
    }
  };

  visit(startRoot);
  return { roots, shadowRootsCount, zeroRectHostsCount };
}

function isComposedDescendant(ancestor, node) {
  if (!ancestor || !node) return false;
  let cur = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = getComposedParent(cur);
  }
  return false;
}

function deepElementFromPoint(x, y, startDoc = document) {
  if (!startDoc || typeof startDoc.elementFromPoint !== "function") {
    return null;
  }
  let hit = startDoc.elementFromPoint(x, y);
  let guard = 0;
  while (hit && hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === "function" && guard < 25) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) {
      break;
    }
    hit = inner;
    guard += 1;
  }
  return hit;
}

function getFrameOffset(el) {
  let offsetX = 0;
  let offsetY = 0;
  let doc = el && el.ownerDocument;
  let guard = 0;

  while (doc && doc !== document && doc.defaultView && guard < 10) {
    let frameEl = null;
    try {
      frameEl = doc.defaultView.frameElement;
    } catch {
      break;
    }
    if (!frameEl) break;
    const rect = frameEl.getBoundingClientRect();
    offsetX += rect.left;
    offsetY += rect.top;
    doc = frameEl.ownerDocument;
    guard += 1;
  }

  return { x: offsetX, y: offsetY };
}

function isHiddenStyle(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return true;
  if (el.tagName === "INPUT" && el.type === "hidden") return true;
  const view = getOwnerView(el);
  const style = view.getComputedStyle(el);
  return (
    style.display === "none" ||
    style.visibility === "hidden" ||
    parseFloat(style.opacity) === 0
  );
}

function isElementVisible(el) {
  if (!el || !el.isConnected) {
    return false;
  }
  if (el.tagName === "INPUT" && el.type === "hidden") {
    return false;
  }
  const view = getOwnerView(el);
  const style = view.getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    parseFloat(style.opacity) === 0
  ) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isVisuallyHiddenInput(el) {
  if (!(el instanceof HTMLInputElement)) return false;
  if (el.type !== "radio" && el.type !== "checkbox") return false;
  if (!el.isConnected) return false;
  if (isElementVisible(el)) {
    const view = getOwnerView(el);
    const style = view.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (
      parseFloat(style.opacity) < 0.05 ||
      rect.width <= 2 ||
      rect.height <= 2 ||
      (style.clip && style.clip !== "auto") ||
      (style.clipPath && style.clipPath !== "none")
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function isInViewport(el, bufferPx = 0) {
  const rect = el.getBoundingClientRect();
  const view = getOwnerView(el);
  const vh = view.innerHeight || window.innerHeight;
  return rect.bottom >= -bufferPx && rect.top <= vh + bufferPx;
}

function isElementDisabled(el) {
  if (!el) return false;
  if ("disabled" in el && Boolean(el.disabled)) return true;
  if (el.getAttribute && el.getAttribute("aria-disabled") === "true") return true;
  const paired = pairedInputMap.get(el);
  if (paired && isElementDisabled(paired)) return true;
  return false;
}

function isEditableElement(el) {
  return Boolean(
    el &&
      (el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el.isContentEditable)
  );
}

function resolveEditable(el) {
  if (isEditableElement(el)) {
    return el;
  }
  if (el && typeof el.querySelector === "function") {
    return el.querySelector(
      '[contenteditable="true"], [contenteditable=""], textarea, input'
    );
  }
  return null;
}

function describeElement(el) {
  if (!el || !el.tagName) return "unknown";
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const cls =
    typeof el.className === "string" && el.className.trim()
      ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`
      : "";
  return `${tag}${id}${cls}`;
}

function isIconElement(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  const cls = typeof el.className === "string" ? el.className : "";
  return /\b(material-icons|material-symbols|glyphicon|fa-solid|fa-regular|fa-brands|fas|far|fab|icon-font)\b/i.test(cls);
}

function isTextNodeInViewport(textNode) {
  try {
    const doc = textNode.ownerDocument || document;
    const view = doc.defaultView || window;
    const vh = view.innerHeight || window.innerHeight;
    const range = doc.createRange();
    range.selectNodeContents(textNode);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      const parent = textNode.parentElement;
      if (!parent) return false;
      const pRect = parent.getBoundingClientRect();
      return pRect.bottom > -100 && pRect.top < vh + 250;
    }
    return rect.bottom > -100 && rect.top < vh + 250;
  } catch {
    return true;
  }
}

function extractDeepTextFromNode(rootNode, maxChars = MAX_PAGE_TEXT, { viewportOnly = false, ignoreIcons = false } = {}) {
  if (!rootNode) return "";
  const parts = [];
  let length = 0;

  const pushText = (str) => {
    if (length >= maxChars) return;
    const cleaned = str.replace(/\s+/g, " ").trim();
    if (!cleaned) return;
    parts.push(cleaned);
    length += cleaned.length + 1;
  };

  const pushNewline = () => {
    if (length === 0 || length >= maxChars) return;
    if (parts[parts.length - 1] !== "\n") {
      parts.push("\n");
      length += 1;
    }
  };

  const walk = (node) => {
    if (!node || length >= maxChars) return;

    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue && node.nodeValue.trim()) {
        if (viewportOnly && !isTextNodeInViewport(node)) {
          return;
        }
        pushText(node.nodeValue);
      }
      return;
    }

    if (node.nodeType === Node.DOCUMENT_NODE) {
      walk(node.body || node.documentElement);
      return;
    }

    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const child of node.childNodes) {
        walk(child);
        if (length >= maxChars) return;
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    if (SKIP_TAGS.has(node.tagName)) return;
    if (node.id === "agent-cursor-host") return;
    if (node.getAttribute && node.getAttribute("data-agent-ignore") === "true") return;
    if (ignoreIcons && isIconElement(node)) return;
    if (isHiddenStyle(node)) return;

    if (node.tagName === "IFRAME" || node.tagName === "FRAME") {
      try {
        if (node.contentDocument) {
          walk(node.contentDocument);
          pushNewline();
        }
      } catch {
        // Cross-origin frame handled by all_frames: true
      }
      return;
    }

    const isBlock = BLOCK_TAGS.has(node.tagName);
    if (isBlock) pushNewline();

    // Always descend into open shadowRoot even if host element has 0x0 or 828x0 rect
    if (node.shadowRoot) {
      walk(node.shadowRoot);
    }

    for (const child of node.childNodes) {
      walk(child);
      if (length >= maxChars) return;
    }

    if (isBlock) pushNewline();
  };

  walk(rootNode);

  return parts
    .join(" ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxChars);
}

function getAccessibleLabel(el) {
  const ariaLabel = el.getAttribute && el.getAttribute("aria-label");
  if (ariaLabel && ariaLabel.trim()) {
    return truncate(ariaLabel, MAX_LABEL_LENGTH);
  }

  const rootNode = typeof el.getRootNode === "function" ? el.getRootNode() : document;

  const labelledBy = el.getAttribute && el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const refText = labelledBy
      .split(/\s+/)
      .map((refId) => {
        if (rootNode && typeof rootNode.getElementById === "function") {
          return rootNode.getElementById(refId) || document.getElementById(refId);
        }
        try {
          return rootNode.querySelector(`#${CSS.escape(refId)}`) || document.getElementById(refId);
        } catch {
          return document.getElementById(refId);
        }
      })
      .filter(Boolean)
      .map((node) => extractDeepTextFromNode(node, MAX_LABEL_LENGTH))
      .join(" ");
    if (refText.trim()) {
      return truncate(refText, MAX_LABEL_LENGTH);
    }
  }

  if (el.id) {
    try {
      const assocLabel =
        (rootNode && rootNode.querySelector && rootNode.querySelector(`label[for="${CSS.escape(el.id)}"]`)) ||
        document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (assocLabel) {
        const lblText = extractDeepTextFromNode(assocLabel, MAX_LABEL_LENGTH);
        if (lblText.trim()) {
          return truncate(lblText, MAX_LABEL_LENGTH);
        }
      }
    } catch {
      // Ignore invalid selector edge cases
    }
  }

  const parentLabel = typeof el.closest === "function" ? el.closest("label") : null;
  if (parentLabel) {
    const lblText = extractDeepTextFromNode(parentLabel, MAX_LABEL_LENGTH);
    if (lblText.trim()) {
      return truncate(lblText, MAX_LABEL_LENGTH);
    }
  }

  const placeholder = el.getAttribute && el.getAttribute("placeholder");
  if (placeholder && placeholder.trim()) {
    return truncate(placeholder, MAX_LABEL_LENGTH);
  }

  const title = el.getAttribute && el.getAttribute("title");
  if (title && title.trim()) {
    return truncate(title, MAX_LABEL_LENGTH);
  }

  const alt = el.getAttribute && el.getAttribute("alt");
  if (alt && alt.trim()) {
    return truncate(alt, MAX_LABEL_LENGTH);
  }

  const innerImg = el.querySelector && el.querySelector("img[alt]");
  if (innerImg && innerImg.getAttribute("alt")) {
    return truncate(innerImg.getAttribute("alt"), MAX_LABEL_LENGTH);
  }

  const deepText = extractDeepTextFromNode(el, MAX_LABEL_LENGTH, { ignoreIcons: true });
  if (deepText.trim()) {
    return truncate(deepText, MAX_LABEL_LENGTH);
  }

  if (el.tagName === "INPUT" && el.value && el.type !== "password") {
    return truncate(el.value, MAX_LABEL_LENGTH);
  }

  return "";
}

function getShortHref(el) {
  const rawHref = el.getAttribute("href");
  if (!rawHref) return "";
  try {
    const parsed = new URL(rawHref, window.location.href);
    const short = `${parsed.origin}${parsed.pathname}`;
    return truncate(short, MAX_HREF_LENGTH);
  } catch {
    return truncate(rawHref, MAX_HREF_LENGTH);
  }
}

function isScrollableContainer(el) {
  if (!el || isIgnoredElement(el) || !isElementVisible(el)) {
    return false;
  }
  if (el === document.body || el === document.documentElement) {
    return false;
  }
  const view = getOwnerView(el);
  const style = view.getComputedStyle(el);
  return (
    (style.overflowY === "auto" || style.overflowY === "scroll") &&
    el.scrollHeight > el.clientHeight + 20
  );
}

function hasQuizHint(el) {
  const attrs = [
    typeof el.className === "string" ? el.className : "",
    el.id || "",
    el.getAttribute && el.getAttribute("data-testid") || "",
    el.getAttribute && el.getAttribute("data-cy") || "",
    el.getAttribute && el.getAttribute("aria-label") || "",
    el.getAttribute && el.getAttribute("name") || "",
    el.getAttribute && el.getAttribute("title") || ""
  ];
  return QUIZ_ATTR_PATTERN.test(attrs.join(" "));
}

function findCompanionForHiddenInput(input, root) {
  const closestLabel = typeof input.closest === "function" ? input.closest("label") : null;
  if (closestLabel && isElementVisible(closestLabel)) {
    return closestLabel;
  }

  if (input.id) {
    try {
      const selector = `label[for="${CSS.escape(input.id)}"]`;
      const byFor =
        (root && root.querySelector && root.querySelector(selector)) ||
        document.querySelector(selector);
      if (byFor && isElementVisible(byFor)) {
        return byFor;
      }
    } catch {
      // Ignore selector error
    }
  }

  let parent = input.parentElement;
  let hops = 0;
  while (parent && hops < 3) {
    if (parent.tagName === "BODY" || parent.tagName === "HTML") break;
    if (isElementVisible(parent) && !isIgnoredElement(parent)) {
      return parent;
    }
    parent = parent.parentElement;
    hops += 1;
  }

  return null;
}

function isKeyActionButton(el, label) {
  const tag = el.tagName;
  const role = (el.getAttribute && el.getAttribute("role")) || "";
  if (tag !== "BUTTON" && role !== "button" && tag !== "A" && !(tag === "INPUT" && (el.type === "submit" || el.type === "button"))) {
    return false;
  }
  return KEY_NAV_BUTTON_PATTERN.test(normalizeWhitespace(label));
}

function extractQuestionBlocks(roots) {
  const blocks = [];
  const seenText = new Set();

  const pushBlock = (raw) => {
    if (blocks.length >= MAX_QUESTION_BLOCKS) return;
    const text = truncate(raw, MAX_QUESTION_BLOCK_CHARS);
    if (text.length < 8) return;
    const key = text.toLowerCase().slice(0, 80);
    if (seenText.has(key)) return;
    seenText.add(key);
    blocks.push(text);
  };

  for (const root of roots) {
    let nodes;
    try {
      nodes = root.querySelectorAll("h1, h2, h3, legend, [role='radiogroup'], fieldset, p, div");
    } catch {
      continue;
    }

    for (const el of nodes) {
      if (blocks.length >= MAX_QUESTION_BLOCKS) break;
      if (isIgnoredElement(el) || !isElementVisible(el)) continue;

      const tag = el.tagName;
      const role = (el.getAttribute && el.getAttribute("role")) || "";
      const idCls = `${typeof el.className === "string" ? el.className : ""} ${el.id || ""}`;

      const isPriority =
        tag === "H1" ||
        tag === "H2" ||
        tag === "H3" ||
        tag === "LEGEND" ||
        tag === "FIELDSET" ||
        role === "radiogroup" ||
        QUESTION_CONTAINER_PATTERN.test(idCls);

      if (!isPriority) {
        if (el.children && el.children.length > 4) continue;
        const quickText = normalizeWhitespace(el.textContent || "");
        if (quickText.length < 15 || quickText.length > 420) continue;
        if (!quickText.includes("?") && !/^\d+[\.\)]\s+/.test(quickText)) continue;
      }

      const text = extractDeepTextFromNode(el, MAX_QUESTION_BLOCK_CHARS);
      if (!text) continue;
      if (isPriority && text.length < 8) continue;
      pushBlock(text);
    }
  }

  return blocks;
}

function extractMainPageText(roots, maxChars = MAX_PAGE_TEXT) {
  // Prioritize currently visible-in-viewport text across ALL collected roots
  const viewportText = extractDeepTextFromNode(document.body || document, maxChars, {
    viewportOnly: true
  });
  if (viewportText.length >= 200) {
    return viewportText.slice(0, maxChars);
  }

  const candidates = [];
  for (const root of roots) {
    let found;
    try {
      found = root.querySelectorAll(
        'main, [role="main"], article, form, fieldset, [role="radiogroup"], [role="group"]'
      );
    } catch {
      continue;
    }
    for (const el of found) {
      if (!isIgnoredElement(el) && isElementVisible(el)) {
        candidates.push(el);
      }
    }
  }

  if (candidates.length > 0) {
    const chunks = [];
    const seen = new Set();
    let total = 0;
    for (const el of candidates) {
      if (total >= maxChars) break;
      const text = extractDeepTextFromNode(el, maxChars - total);
      if (!text || text.length < 12) continue;
      const sig = text.slice(0, 80).toLowerCase();
      if (seen.has(sig)) continue;
      seen.add(sig);
      chunks.push(text);
      total += text.length + 2;
    }
    const combined = chunks.join("\n\n").trim();
    if (combined.length >= 60) {
      return combined.slice(0, maxChars);
    }
  }

  return viewportText || extractDeepTextFromNode(document.body || document, maxChars);
}

function formatElementLine(meta) {
  const parts = [`[${meta.id}]`, meta.tag];
  const typeRole = [meta.inputType || meta.type, meta.role].filter(Boolean).join("/");
  if (typeRole) parts.push(`(${typeRole})`);
  if (meta.label) parts.push(`"${meta.label.replace(/"/g, "'")}"`);
  if (meta.value !== undefined && meta.value !== "") {
    parts.push(`value="${String(meta.value).replace(/"/g, "'")}"`);
  }
  if (meta.href) parts.push(`href=${meta.href}`);

  const flags = [];
  if (meta.inViewport === false) flags.push("off-screen");
  if (meta.disabled) flags.push("disabled");
  if (meta.checked === true) flags.push("checked");
  else if (meta.checked === false) flags.push("unchecked");
  if (meta.expanded !== undefined) flags.push(`expanded=${meta.expanded}`);
  if (meta.selected !== undefined) flags.push(`selected=${meta.selected}`);
  if (meta.contenteditable) flags.push("contenteditable");
  if (meta.scrollable) flags.push("scrollable");
  if (flags.length > 0) parts.push(`{${flags.join(",")}}`);

  if (Array.isArray(meta.options) && meta.options.length > 0) {
    const optPreview = meta.options
      .map((o) => `${o.value}:${truncate(o.text, 24)}`)
      .join(" | ");
    parts.push(`opts=[${optPreview}]`);
  }

  return parts.join(" ");
}

function scanPage({ skipSameOriginIframes = false } = {}) {
  elementMap.clear();
  const { roots, shadowRootsCount, zeroRectHostsCount } = collectRoots(document, {
    skipSameOriginIframes
  });

  for (const root of roots) {
    try {
      root.querySelectorAll("[data-agent-id]").forEach((el) => el.removeAttribute("data-agent-id"));
    } catch {
      // Ignore roots that reject querySelectorAll
    }
  }

  const seen = new Set();
  const elements = [];
  const lines = [];
  let nextId = 0;

  const registerElement = (el, opts = {}) => {
    if (nextId >= MAX_ELEMENTS || !el || seen.has(el)) {
      return;
    }
    if (isIgnoredElement(el) || !isElementVisible(el)) {
      return;
    }

    const pairedInput = opts.pairedInput || null;
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute && el.getAttribute("role")) || undefined;
    const type = (el.getAttribute && el.getAttribute("type")) || undefined;
    const label = opts.labelOverride || getAccessibleLabel(pairedInput || el) || getAccessibleLabel(el);
    const inVp = isInViewport(el, 0);
    const keyButton = isKeyActionButton(el, label);

    if (!opts.forceInclude && !keyButton && !inVp && !isInViewport(el, VIEWPORT_BUFFER_PX)) {
      return;
    }

    seen.add(el);
    if (pairedInput) {
      seen.add(pairedInput);
      pairedInputMap.set(el, pairedInput);
    }

    nextId += 1;
    try {
      el.setAttribute("data-agent-id", String(nextId));
    } catch {
      // Ignore if attribute mutation is restricted
    }
    elementMap.set(nextId, el);

    const meta = { id: nextId, tag };
    if (role) meta.role = role;
    if (type) meta.type = type;
    if (label) meta.label = label;
    if (!inVp) meta.inViewport = false;

    const inputTarget = pairedInput || el;
    if (inputTarget instanceof HTMLInputElement && (inputTarget.type === "radio" || inputTarget.type === "checkbox")) {
      meta.inputType = inputTarget.type;
      meta.checked = Boolean(inputTarget.checked);
    } else if (el.getAttribute && el.getAttribute("aria-checked") !== null) {
      meta.checked = el.getAttribute("aria-checked") === "true";
    }

    if (isElementDisabled(el)) meta.disabled = true;

    if (el.getAttribute && el.getAttribute("aria-expanded") !== null) {
      meta.expanded = el.getAttribute("aria-expanded") === "true";
    }

    if (el.getAttribute && el.getAttribute("aria-selected") !== null) {
      meta.selected = el.getAttribute("aria-selected") === "true";
    }

    if (el.isContentEditable) {
      meta.contenteditable = true;
    }

    if (opts.scrollable) {
      meta.scrollable = true;
    }

    if (el instanceof HTMLInputElement) {
      if (el.type === "password") {
        meta.value = el.value ? "***" : "";
      } else if (el.type !== "checkbox" && el.type !== "radio" && el.value) {
        meta.value = truncate(el.value, MAX_VALUE_LENGTH);
      }
    } else if (el instanceof HTMLTextAreaElement && el.value) {
      meta.value = truncate(el.value, MAX_VALUE_LENGTH);
    } else if (el instanceof HTMLSelectElement) {
      meta.value = truncate(el.value, MAX_VALUE_LENGTH);
      meta.options = Array.from(el.options)
        .slice(0, MAX_SELECT_OPTIONS)
        .map((opt) => ({
          value: opt.value,
          text: normalizeWhitespace(opt.textContent || opt.label || opt.value)
        }));
    } else if (el.isContentEditable) {
      const txt = (el.innerText || el.textContent || "").trim();
      if (txt) {
        meta.value = truncate(txt, MAX_VALUE_LENGTH);
      }
    }

    if (tag === "a" && el.hasAttribute("href")) {
      const href = getShortHref(el);
      if (href) meta.href = href;
    }

    elements.push(meta);
    lines.push(formatElementLine(meta));
  };

  // Pass 1: standard + ARIA + editable + hidden radio/checkbox recovery across all roots
  for (const root of roots) {
    if (nextId >= MAX_ELEMENTS) break;
    let candidates;
    try {
      candidates = root.querySelectorAll(INTERACTIVE_SELECTOR);
    } catch {
      continue;
    }
    for (const el of candidates) {
      if (nextId >= MAX_ELEMENTS) break;
      if (isIgnoredElement(el)) continue;

      if (isVisuallyHiddenInput(el)) {
        const companion = findCompanionForHiddenInput(el, root);
        if (companion) {
          const optLabel = getAccessibleLabel(el) || getAccessibleLabel(companion);
          registerElement(companion, {
            pairedInput: el,
            labelOverride: optLabel,
            forceInclude: true
          });
        }
        continue;
      }

      registerElement(el);
    }
  }

  // Pass 2: custom framework clickables (cursor: pointer or quiz/nav attribute match)
  if (nextId < MAX_ELEMENTS) {
    for (const root of roots) {
      if (nextId >= MAX_ELEMENTS) break;
      let all;
      try {
        all = root.querySelectorAll("div, span, li, label, section, article, a, button");
      } catch {
        continue;
      }
      for (const el of all) {
        if (nextId >= MAX_ELEMENTS) break;
        if (seen.has(el) || isIgnoredElement(el) || !isElementVisible(el)) continue;

        const rect = el.getBoundingClientRect();
        if (rect.height >= 260) continue;

        const view = getOwnerView(el);
        const cursor = view.getComputedStyle(el).cursor;
        const quizHint = hasQuizHint(el);
        if (cursor !== "pointer" && !quizHint) continue;

        const text = extractDeepTextFromNode(el, 200, { ignoreIcons: true });
        if (text.length < 1 || text.length > 180) continue;

        // Avoid spamming nested parent+child clickables with the same text
        const alreadyContains = Array.from(seen).some(
          (other) =>
            other !== el &&
            isComposedDescendant(other, el) &&
            extractDeepTextFromNode(other, 200, { ignoreIcons: true }) === text
        );
        if (alreadyContains) continue;

        registerElement(el, { labelOverride: truncate(text, MAX_LABEL_LENGTH) });
      }
    }
  }

  // Pass 3: scrollable containers
  let scrollCount = 0;
  if (nextId < MAX_ELEMENTS) {
    for (const root of roots) {
      if (nextId >= MAX_ELEMENTS || scrollCount >= MAX_SCROLLABLE_CONTAINERS) break;
      let containers;
      try {
        containers = root.querySelectorAll("div, section, main, aside, ul, ol");
      } catch {
        continue;
      }
      for (const container of containers) {
        if (nextId >= MAX_ELEMENTS || scrollCount >= MAX_SCROLLABLE_CONTAINERS) break;
        if (!seen.has(container) && isScrollableContainer(container)) {
          registerElement(container, { scrollable: true });
          scrollCount += 1;
        }
      }
    }
  }

  const maxX = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const scroll = {
    x: Math.round(window.scrollX),
    y: Math.round(window.scrollY),
    maxX: Math.round(maxX),
    maxY: Math.round(maxY),
    viewportW: window.innerWidth,
    viewportH: window.innerHeight
  };

  const questionBlocks = extractQuestionBlocks(roots);
  const pageText = extractMainPageText(roots, MAX_PAGE_TEXT);
  const report = [
    `URL: ${window.location.href}`,
    `Title: ${document.title}`,
    `Scroll: x=${scroll.x}/${scroll.maxX} y=${scroll.y}/${scroll.maxY} (${scroll.viewportW}x${scroll.viewportH})`,
    lines.join("\n")
  ].join("\n");

  return {
    ok: true,
    url: window.location.href,
    title: document.title,
    scroll,
    questionBlocks,
    pageText,
    textExcerpt: pageText.slice(0, 800),
    elements,
    report,
    stats: {
      elements: elements.length,
      shadowRoots: shadowRootsCount,
      zeroRectHosts: zeroRectHostsCount,
      pageTextLen: pageText.length,
      url: window.location.href,
      isTopFrame: window === window.top
    }
  };
}

function resolveElementById(rawId) {
  if (rawId === undefined || rawId === null || rawId === "") {
    return null;
  }
  const numId = Number(rawId);
  if (Number.isFinite(numId) && elementMap.has(numId)) {
    const mapped = elementMap.get(numId);
    if (mapped && mapped.isConnected) {
      return mapped;
    }
  }
  const { roots } = collectRoots(document);
  for (const root of roots) {
    try {
      const found = root.querySelector(`[data-agent-id="${CSS.escape(String(rawId))}"]`);
      if (found) return found;
    } catch {
      // Ignore invalid selector
    }
  }
  return null;
}

function resolveElement(actionObj) {
  const rawId = actionObj.id ?? actionObj.elementId ?? actionObj.targetId;
  return { rawId, el: resolveElementById(rawId) };
}

async function ensureActionable(el, { checkEditable = false, allowCovered = false } = {}) {
  if (!el || !el.isConnected) {
    return { ok: false, error: "Element is no longer attached to the DOM." };
  }

  if (!isElementVisible(el)) {
    return { ok: false, error: `Element <${describeElement(el)}> is hidden or has zero size.` };
  }

  el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  await sleep(60);

  if (!isElementVisible(el)) {
    return { ok: false, error: `Element <${describeElement(el)}> is not visible after scrolling.` };
  }

  if (isElementDisabled(el)) {
    return { ok: false, error: `Element <${describeElement(el)}> is disabled.` };
  }

  if (checkEditable && !isEditableElement(el)) {
    return { ok: false, error: `Element <${describeElement(el)}> is not editable.` };
  }

  if (!allowCovered) {
    const doc = el.ownerDocument || document;
    const view = getOwnerView(el);
    const rect = el.getBoundingClientRect();
    const cx = Math.min(Math.max(rect.left + rect.width / 2, 1), view.innerWidth - 1);
    const cy = Math.min(Math.max(rect.top + rect.height / 2, 1), view.innerHeight - 1);
    const hit = deepElementFromPoint(cx, cy, doc);
    if (hit && hit !== el && !isComposedDescendant(el, hit) && !isIgnoredElement(hit)) {
      return {
        ok: false,
        error: `Blocked/covered by <${describeElement(hit)}>. Dismiss or scroll past it first.`
      };
    }
  }

  return { ok: true };
}

function setNativeValue(el, value) {
  const strValue = String(value ?? "");
  let proto = HTMLElement.prototype;
  if (el instanceof HTMLInputElement) {
    proto = HTMLInputElement.prototype;
  } else if (el instanceof HTMLTextAreaElement) {
    proto = HTMLTextAreaElement.prototype;
  } else if (el instanceof HTMLSelectElement) {
    proto = HTMLSelectElement.prototype;
  }

  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor && descriptor.set) {
    descriptor.set.call(el, strValue);
  } else {
    el.value = strValue;
  }

  el.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      composed: true,
      inputType: "insertText",
      data: strValue
    })
  );
  el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

function readEditableValue(target) {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return target.value ?? "";
  }
  return target.innerText || target.textContent || "";
}

async function verifyValueContains(target, expected, { exact = false } = {}) {
  await sleep(50);
  const current = readEditableValue(target);
  const normCurrent = normalizeWhitespace(current);
  const normExpected = normalizeWhitespace(expected);

  if (!normExpected) {
    return { ok: normCurrent.length === 0, current };
  }

  if (exact) {
    return { ok: normCurrent === normExpected, current };
  }

  const probe = normExpected.slice(0, 10);
  return { ok: normCurrent.includes(probe), current };
}

async function insertRichText(target, text, clearFirst) {
  target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  target.click();
  target.focus();
  await sleep(60);

  let before = (target.innerText || target.textContent || "").trim();

  if (clearFirst) {
    const clearSel = window.getSelection();
    if (clearSel) {
      const clearRange = document.createRange();
      clearRange.selectNodeContents(target);
      clearSel.removeAllRanges();
      clearSel.addRange(clearRange);
    }
    try {
      document.execCommand("delete", false);
    } catch {
      // Continue and re-read before state
    }
    await sleep(60);
    before = (target.innerText || target.textContent || "").trim();
  }

  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(target);
    if (!clearFirst || before.length === 0) {
      range.collapse(false);
    }
    selection.removeAllRanges();
    selection.addRange(range);
  }

  const trimmedText = String(text ?? "").trim();
  const probe = trimmedText.slice(0, 10);

  // Strategy A: execCommand("insertText") — ignore boolean return value
  try {
    document.execCommand("insertText", false, text);
  } catch {
    // Fall through after waiting
  }

  await sleep(80);
  const afterA = (target.innerText || target.textContent || "").trim();
  if (!trimmedText || (probe && afterA.includes(probe)) || afterA.length > before.length) {
    return;
  }

  // Strategy B: synthetic paste event only if afterA is completely unchanged
  try {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    target.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData
      })
    );
  } catch {
    // Fall through after waiting
  }

  await sleep(80);
  const afterB = (target.innerText || target.textContent || "").trim();
  if ((probe && afterB.includes(probe)) || afterB.length > before.length) {
    return;
  }

  // Strategy C: final fallback using textContent + input/change events
  target.textContent = text;
  target.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      composed: true,
      inputType: "insertText",
      data: text
    })
  );
  target.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

function parseModifiers(modifiers) {
  const flags = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
  if (!Array.isArray(modifiers)) return flags;
  for (const raw of modifiers) {
    const mod = String(raw || "").toLowerCase().trim();
    if (mod === "ctrl" || mod === "control") flags.ctrlKey = true;
    else if (mod === "shift") flags.shiftKey = true;
    else if (mod === "alt" || mod === "option") flags.altKey = true;
    else if (mod === "meta" || mod === "cmd" || mod === "command") flags.metaKey = true;
  }
  return flags;
}

function parseButton(buttonName) {
  const name = String(buttonName || "left").toLowerCase().trim();
  if (name === "right") return { button: 2, buttons: 2 };
  if (name === "middle") return { button: 1, buttons: 4 };
  return { button: 0, buttons: 1 };
}

function getElementCenter(el) {
  const rect = el.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2
  };
}

function dispatchMouseEvent(el, type, coords, opts = {}) {
  const isPointer = type.startsWith("pointer");
  const view = getOwnerView(el);
  const init = {
    bubbles: type !== "mouseenter" && type !== "pointerenter",
    cancelable: true,
    composed: true,
    view,
    clientX: coords.x,
    clientY: coords.y,
    screenX: coords.x,
    screenY: coords.y,
    button: opts.button ?? 0,
    buttons: opts.buttons ?? 0,
    detail: opts.detail ?? 0,
    ctrlKey: Boolean(opts.ctrlKey),
    shiftKey: Boolean(opts.shiftKey),
    altKey: Boolean(opts.altKey),
    metaKey: Boolean(opts.metaKey)
  };
  const event = isPointer
    ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true })
    : new MouseEvent(type, init);
  return el.dispatchEvent(event);
}

function dispatchMouseSequence(el, events, opts = {}) {
  const coords = opts.coords || getElementCenter(el);
  for (const evtName of events) {
    const downOrUp = evtName === "pointerdown" || evtName === "mousedown"
      ? opts.buttons ?? 1
      : evtName === "pointerup" || evtName === "mouseup"
        ? 0
        : opts.buttons ?? 0;
    dispatchMouseEvent(el, evtName, coords, { ...opts, buttons: downOrUp });
  }
}

const KEY_DEFS = {
  enter: { key: "Enter", code: "Enter", keyCode: 13 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  space: { key: " ", code: "Space", keyCode: 32 },
  " ": { key: " ", code: "Space", keyCode: 32 }
};

function parseKeyCombo(combo) {
  const raw = String(combo || "").trim();
  const tokens = raw.split("+").map((t) => t.trim()).filter(Boolean);
  const modifiers = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
  let mainKey = "Enter";

  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === "ctrl" || lower === "control") modifiers.ctrlKey = true;
    else if (lower === "shift") modifiers.shiftKey = true;
    else if (lower === "alt" || lower === "option") modifiers.altKey = true;
    else if (lower === "meta" || lower === "cmd" || lower === "command") modifiers.metaKey = true;
    else mainKey = tok;
  }

  const def = KEY_DEFS[mainKey.toLowerCase()];
  if (def) {
    return { ...def, ...modifiers, raw };
  }

  const isSingleChar = mainKey.length === 1;
  return {
    key: mainKey,
    code: isSingleChar ? `Key${mainKey.toUpperCase()}` : mainKey,
    keyCode: isSingleChar ? mainKey.toUpperCase().charCodeAt(0) : 0,
    ...modifiers,
    raw
  };
}

function getTabbableElements() {
  const { roots } = collectRoots(document);
  const out = [];
  for (const root of roots) {
    let list;
    try {
      list = root.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'
      );
    } catch {
      continue;
    }
    for (const el of list) {
      if (!isIgnoredElement(el) && isElementVisible(el) && !isElementDisabled(el)) {
        out.push(el);
      }
    }
  }
  return out;
}

async function performPressKey(target, keyCombo) {
  const spec = parseKeyCombo(keyCombo);
  if (
    spec.key.length === 1 &&
    spec.key !== " " &&
    !spec.ctrlKey &&
    !spec.altKey &&
    !spec.metaKey
  ) {
    return {
      ok: false,
      error:
        "Use 'type' or 'fill' to insert printable text; 'press' is for control keys like Enter, Tab, Escape, Backspace, Delete, or Ctrl+A."
    };
  }
  const eventInit = {
    key: spec.key,
    code: spec.code,
    keyCode: spec.keyCode,
    which: spec.keyCode,
    ctrlKey: spec.ctrlKey,
    shiftKey: spec.shiftKey,
    altKey: spec.altKey,
    metaKey: spec.metaKey,
    bubbles: true,
    cancelable: true,
    composed: true
  };

  const downNotCancelled = target.dispatchEvent(new KeyboardEvent("keydown", eventInit));
  if (spec.key.length === 1 || spec.key === "Enter" || spec.key === " ") {
    target.dispatchEvent(new KeyboardEvent("keypress", eventInit));
  }
  target.dispatchEvent(new KeyboardEvent("keyup", eventInit));

  if (downNotCancelled) {
    if (
      spec.key === "Enter" &&
      !spec.shiftKey &&
      !spec.ctrlKey &&
      !spec.metaKey &&
      target instanceof HTMLInputElement &&
      target.form
    ) {
      if (typeof target.form.requestSubmit === "function") {
        target.form.requestSubmit();
      } else {
        target.form.submit();
      }
    } else if (
      (spec.ctrlKey || spec.metaKey) &&
      spec.key.toLowerCase() === "a" &&
      isEditableElement(target)
    ) {
      if (typeof target.select === "function") {
        target.select();
      } else if (target.isContentEditable) {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(target);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    } else if (spec.key === "Tab") {
      const tabbables = getTabbableElements();
      const idx = tabbables.indexOf(target);
      if (idx !== -1 && tabbables.length > 0) {
        const nextIdx = spec.shiftKey
          ? (idx - 1 + tabbables.length) % tabbables.length
          : (idx + 1) % tabbables.length;
        tabbables[nextIdx].focus();
      }
    }
  }

  return { ok: true, detail: `Pressed ${spec.raw || spec.key}` };
}

function findLargestScrollableContainer() {
  const { roots } = collectRoots(document);
  const candidates = [];
  for (const root of roots) {
    let list;
    try {
      list = root.querySelectorAll("div, section, main, aside, ul, ol");
    } catch {
      continue;
    }
    for (const el of list) {
      if (isScrollableContainer(el)) {
        candidates.push(el);
      }
    }
  }
  candidates.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
  return candidates[0] || null;
}

async function handleScroll(actionObj) {
  const direction = String(actionObj.direction || "down").toLowerCase().trim();
  const amount =
    Number.isFinite(Number(actionObj.amount)) && Number(actionObj.amount) > 0
      ? Number(actionObj.amount)
      : DEFAULT_SCROLL_AMOUNT;

  let container = null;
  if (actionObj.id !== undefined && actionObj.id !== null && actionObj.id !== "") {
    const resolved = resolveElement(actionObj);
    if (!resolved.el) {
      return { ok: false, error: `Scroll container id="${resolved.rawId}" not found.` };
    }
    container = resolved.el;
  }

  const doScroll = (target) => {
    const isWindow = target === window;
    const beforeX = isWindow ? window.scrollX : target.scrollLeft;
    const beforeY = isWindow ? window.scrollY : target.scrollTop;

    const opts = { behavior: "instant" };
    if (direction === "down") opts.top = amount;
    else if (direction === "up") opts.top = -amount;
    else if (direction === "right") opts.left = amount;
    else if (direction === "left") opts.left = -amount;
    else if (direction === "top") {
      if (isWindow) window.scrollTo({ top: 0, behavior: "instant" });
      else target.scrollTop = 0;
    } else if (direction === "bottom") {
      if (isWindow) {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      } else {
        target.scrollTop = target.scrollHeight;
      }
    } else {
      opts.top = amount;
    }

    if (direction !== "top" && direction !== "bottom") {
      if (isWindow) window.scrollBy(opts);
      else target.scrollBy(opts);
    }

    const afterX = isWindow ? window.scrollX : target.scrollLeft;
    const afterY = isWindow ? window.scrollY : target.scrollTop;
    const maxY = isWindow
      ? Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      : Math.max(0, target.scrollHeight - target.clientHeight);
    const atBottom = afterY >= maxY - 2;

    return { dx: Math.round(afterX - beforeX), dy: Math.round(afterY - beforeY), atBottom };
  };

  if (container) {
    const res = doScroll(container);
    return {
      ok: true,
      detail: `Scrolled ${direction} on ${describeElement(container)} (dy=${res.dy}, dx=${res.dx}, atBottom=${res.atBottom})`
    };
  }

  let res = doScroll(window);
  if (
    res.dx === 0 &&
    res.dy === 0 &&
    (direction === "down" || direction === "up" || direction === "top" || direction === "bottom")
  ) {
    const fallback = findLargestScrollableContainer();
    if (fallback) {
      res = doScroll(fallback);
      return {
        ok: true,
        detail: `Scrolled ${direction} on fallback ${describeElement(fallback)} (dy=${res.dy}, dx=${res.dx}, atBottom=${res.atBottom})`
      };
    }
  }

  if (direction === "down" || direction === "up") {
    await safeCursor((c) => c.scroll(direction));
  }

  return {
    ok: true,
    detail: `Scrolled ${direction} (dy=${res.dy}, dx=${res.dx}, atBottom=${res.atBottom})`
  };
}

async function handleSelect(el, actionObj) {
  const desired = String(actionObj.value ?? actionObj.label ?? actionObj.text ?? "").trim();
  if (!desired) {
    return { ok: false, error: "select action requires a value, label, or text." };
  }

  if (el instanceof HTMLSelectElement) {
    const actionCheck = await ensureActionable(el);
    if (!actionCheck.ok) return actionCheck;

    const options = Array.from(el.options);
    const lowerDesired = desired.toLowerCase();
    const match =
      options.find((o) => o.value === desired) ||
      options.find((o) => normalizeWhitespace(o.textContent) === desired) ||
      options.find((o) => normalizeWhitespace(o.textContent).toLowerCase().includes(lowerDesired)) ||
      options.find((o) => o.value.toLowerCase().includes(lowerDesired));

    if (!match) {
      const preview = options
        .slice(0, 10)
        .map((o) => `${o.value} ("${truncate(o.textContent, 24)}")`)
        .join(", ");
      return { ok: false, error: `Option not found: "${desired}". Available: ${preview}` };
    }

    await safeCursor((c) => {
      const offset = getFrameOffset(el);
      const center = getElementCenter(el);
      if (offset.x || offset.y) {
        c._setStatus && c._setStatus("Selecting...");
        return c._setPosition && c._setPosition(center.x + offset.x, center.y + offset.y);
      }
      return c.moveTo(el, "Selecting...");
    });
    setNativeValue(el, match.value);
    await safeCursor((c) => c._setStatus && c._setStatus(""));
    await sleep(50);

    if (el.value !== match.value) {
      return { ok: false, error: `Select value did not stick (expected "${match.value}", got "${el.value}").` };
    }
    return { ok: true, detail: `Selected "${truncate(match.textContent || match.value, 40)}"` };
  }

  const role = el.getAttribute("role");
  if (role === "combobox" || role === "listbox" || el.getAttribute("aria-haspopup")) {
    const actionCheck = await ensureActionable(el);
    if (!actionCheck.ok) return actionCheck;

    await safeCursor((c) => c.click(el, "Opening options..."));
    el.click();
    await sleep(150);

    const lowerDesired = desired.toLowerCase();
    const { roots } = collectRoots(document);
    const options = [];
    for (const root of roots) {
      try {
        for (const opt of root.querySelectorAll('[role="option"]')) {
          if (isElementVisible(opt)) options.push(opt);
        }
      } catch {
        continue;
      }
    }

    const match =
      options.find((o) => extractDeepTextFromNode(o, 140) === desired) ||
      options.find((o) => extractDeepTextFromNode(o, 140).toLowerCase().includes(lowerDesired));

    if (!match) {
      const preview = options
        .slice(0, 10)
        .map((o) => `"${truncate(extractDeepTextFromNode(o, 40), 24)}"`)
        .join(", ");
      return { ok: false, error: `Option not found: "${desired}". Visible options: ${preview}` };
    }

    await safeCursor((c) => c.click(match, "Selecting..."));
    match.click();
    await sleep(60);
    return {
      ok: true,
      detail: `Selected option "${truncate(extractDeepTextFromNode(match, 60), 40)}"`
    };
  }

  return { ok: false, error: `Element <${describeElement(el)}> is not a <select> or ARIA combobox/listbox.` };
}

function getCheckedState(el) {
  const paired = pairedInputMap.get(el);
  if (paired && paired instanceof HTMLInputElement && (paired.type === "checkbox" || paired.type === "radio")) {
    return Boolean(paired.checked);
  }
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    return Boolean(el.checked);
  }
  const aria = el.getAttribute && el.getAttribute("aria-checked");
  if (aria !== null) {
    return aria === "true";
  }
  return null;
}

async function handleCheck(el, desiredChecked) {
  const before = getCheckedState(el);
  if (before === null) {
    return { ok: false, error: `Element <${describeElement(el)}> does not support check/uncheck.` };
  }

  if (before === desiredChecked) {
    return {
      ok: true,
      detail: desiredChecked ? "Already checked" : "Already unchecked"
    };
  }

  const checkRes = await ensureActionable(el);
  if (!checkRes.ok) return checkRes;

  await safeCursor((c) => c.click(el, desiredChecked ? "Checking..." : "Unchecking..."));
  if (!window.agentCursor) {
    el.click();
  }
  await sleep(50);

  let after = getCheckedState(el);
  const paired = pairedInputMap.get(el);
  if (after !== desiredChecked && paired) {
    paired.click();
    await sleep(50);
    after = getCheckedState(el);
  }

  if (after !== desiredChecked) {
    return {
      ok: false,
      error: `Element <${describeElement(el)}> state did not change to ${desiredChecked ? "checked" : "unchecked"}.`
    };
  }

  return {
    ok: true,
    detail: desiredChecked ? `Checked <${describeElement(el)}>` : `Unchecked <${describeElement(el)}>`
  };
}

async function handleDrag(actionObj) {
  const srcRawId = actionObj.sourceId ?? actionObj.fromId ?? actionObj.id;
  const dstRawId = actionObj.targetId ?? actionObj.toId;
  const sourceEl = resolveElementById(srcRawId);
  const targetEl = resolveElementById(dstRawId);

  if (!sourceEl) return { ok: false, error: `Drag source id="${srcRawId}" not found.` };
  if (!targetEl) return { ok: false, error: `Drag target id="${dstRawId}" not found.` };

  const srcCheck = await ensureActionable(sourceEl);
  if (!srcCheck.ok) return srcCheck;
  const dstCheck = await ensureActionable(targetEl, { allowCovered: true });
  if (!dstCheck.ok) return dstCheck;

  const srcCoords = getElementCenter(sourceEl);
  const dstCoords = getElementCenter(targetEl);
  const srcOffset = getFrameOffset(sourceEl);
  const dstOffset = getFrameOffset(targetEl);
  const dataTransfer = new DataTransfer();

  await safeCursor((c) => {
    if (typeof c.dragStart === "function") {
      c.dragStart(srcCoords.x + srcOffset.x, srcCoords.y + srcOffset.y);
    } else if (c._setPosition) {
      c._setPosition(srcCoords.x + srcOffset.x, srcCoords.y + srcOffset.y);
    }
  });

  dispatchMouseEvent(sourceEl, "pointerdown", srcCoords, { button: 0, buttons: 1 });
  dispatchMouseEvent(sourceEl, "mousedown", srcCoords, { button: 0, buttons: 1 });

  try {
    sourceEl.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
  } catch {
    // Ignore if DragEvent construction is restricted
  }

  const steps = 10;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const coords = {
      x: srcCoords.x + (dstCoords.x - srcCoords.x) * t,
      y: srcCoords.y + (dstCoords.y - srcCoords.y) * t
    };
    const moveTarget =
      i === steps ? targetEl : deepElementFromPoint(coords.x, coords.y, targetEl.ownerDocument || document) || targetEl;
    dispatchMouseEvent(moveTarget, "pointermove", coords, { button: 0, buttons: 1 });
    dispatchMouseEvent(moveTarget, "mousemove", coords, { button: 0, buttons: 1 });
    await safeCursor((c) => {
      const ox = srcOffset.x + (dstOffset.x - srcOffset.x) * t;
      const oy = srcOffset.y + (dstOffset.y - srcOffset.y) * t;
      if (typeof c.dragMove === "function") {
        c.dragMove(coords.x + ox, coords.y + oy);
      } else if (c._setPosition) {
        c._setPosition(coords.x + ox, coords.y + oy);
      }
    });
    await sleep(28);
  }

  try {
    targetEl.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }));
    targetEl.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
    targetEl.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    sourceEl.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer }));
  } catch {
    // Ignore if DragEvent construction is restricted
  }

  dispatchMouseEvent(targetEl, "pointerup", dstCoords, { button: 0, buttons: 0 });
  dispatchMouseEvent(targetEl, "mouseup", dstCoords, { button: 0, buttons: 0 });
  await safeCursor((c) => {
    if (typeof c.dragEnd === "function") c.dragEnd();
    else if (c._setStatus) c._setStatus("");
  });

  return { ok: true, detail: `Dragged element ${srcRawId} to element ${dstRawId}` };
}

function handleGet(actionObj) {
  const prop = String(actionObj.property || "text").toLowerCase().trim();
  if (prop === "url") return { ok: true, detail: `url=${window.location.href}`, data: window.location.href };
  if (prop === "title") return { ok: true, detail: `title=${document.title}`, data: document.title };

  const { rawId, el } = resolveElement(actionObj);
  if (!el) return { ok: false, error: `Element id="${rawId}" not found for get ${prop}.` };

  let value;
  if (prop === "text") value = extractDeepTextFromNode(el, 2000);
  else if (prop === "value") {
    if (el instanceof HTMLInputElement && el.type === "password") {
      value = el.value ? "***" : "";
    } else if (el.isContentEditable) {
      value = (el.innerText || el.textContent || "").trim();
    } else {
      value = readEditableValue(el);
    }
  } else if (prop === "html") value = truncate(el.innerHTML || "", 1500);
  else if (prop === "href") value = el.getAttribute("href") || "";
  else if (prop === "checked") value = getCheckedState(el);
  else if (prop === "disabled") value = isElementDisabled(el);
  else if (prop === "attr") {
    const attrName = String(actionObj.attrName || actionObj.name || "");
    if (!attrName) return { ok: false, error: "get attr requires attrName." };
    value = el.getAttribute(attrName);
  } else {
    return { ok: false, error: `Unsupported get property: ${prop}` };
  }

  return { ok: true, detail: `${prop}=${String(value).slice(0, 120)}`, data: value };
}

function handleIs(actionObj) {
  const state = String(actionObj.state || actionObj.property || "visible").toLowerCase().trim();
  const { rawId, el } = resolveElement(actionObj);
  if (!el) return { ok: false, error: `Element id="${rawId}" not found for is ${state}.` };

  let result;
  if (state === "visible") result = isElementVisible(el);
  else if (state === "enabled") result = !isElementDisabled(el);
  else if (state === "disabled") result = isElementDisabled(el);
  else if (state === "checked") result = Boolean(getCheckedState(el));
  else if (state === "focused") result = (el.ownerDocument || document).activeElement === el;
  else if (state === "editable") result = Boolean(resolveEditable(el));
  else return { ok: false, error: `Unsupported is state: ${state}` };

  return { ok: true, detail: `${state}=${result}`, result };
}

async function handleWait(actionObj) {
  const timeout = Math.min(
    Number.isFinite(Number(actionObj.timeout)) && Number(actionObj.timeout) > 0
      ? Number(actionObj.timeout)
      : DEFAULT_WAIT_TIMEOUT,
    MAX_WAIT_MS
  );

  if (actionObj.ms !== undefined && !actionObj.text && !actionObj.selector && !actionObj.id && !actionObj.gone) {
    const ms = Math.min(Math.max(0, Number(actionObj.ms) || 0), MAX_WAIT_MS);
    await sleep(ms);
    return { ok: true, detail: `Waited ${ms}ms` };
  }

  const deadline = Date.now() + timeout;
  const checkCondition = () => {
    const deepText = () => extractDeepTextFromNode(document.body || document, 12000);
    if (actionObj.gone) {
      const target = String(actionObj.gone);
      if (deepText().includes(target)) {
        return false;
      }
      const { roots } = collectRoots(document);
      for (const root of roots) {
        try {
          const el = root.querySelector(target);
          if (el && isElementVisible(el)) return false;
        } catch {
          // Ignore if gone is plain text rather than CSS selector
        }
      }
      return true;
    }

    if (actionObj.text) {
      return deepText().includes(String(actionObj.text));
    }

    if (actionObj.selector) {
      const { roots } = collectRoots(document);
      for (const root of roots) {
        try {
          const el = root.querySelector(String(actionObj.selector));
          if (el && isElementVisible(el)) return true;
        } catch {
          // Ignore invalid selector
        }
      }
      return false;
    }

    if (actionObj.id !== undefined) {
      const el = resolveElementById(actionObj.id);
      return Boolean(el && isElementVisible(el));
    }

    return true;
  };

  while (Date.now() < deadline) {
    if (checkCondition()) {
      return { ok: true, detail: "Wait condition met" };
    }
    await sleep(150);
  }

  return {
    ok: false,
    error: `Wait timed out after ${timeout}ms (${JSON.stringify({
      text: actionObj.text,
      selector: actionObj.selector,
      id: actionObj.id,
      gone: actionObj.gone
    })})`
  };
}

async function moveCursorToElement(el, status) {
  const offset = getFrameOffset(el);
  if (offset.x || offset.y) {
    const center = getElementCenter(el);
    await safeCursor((c) => {
      c._setStatus && c._setStatus(status || "");
      return c._setPosition && c._setPosition(center.x + offset.x, center.y + offset.y);
    });
    await sleep(200);
    return;
  }
  await safeCursor((c) => c.moveTo(el, status));
}

async function executeAction(actionObj) {
  try {
    if (!actionObj || typeof actionObj !== "object") {
      return { ok: false, error: "Invalid action object." };
    }

    let act = String(actionObj.action ?? actionObj.type ?? "").toLowerCase().trim();
    if (act === "contextmenu") act = "rightclick";
    else if (act === "key") act = "press";
    else if (act === "scrollintoview") act = "scroll_to";

    if (act === "upload" || act === "dialog") {
      return {
        ok: false,
        error: `${act} requires user interaction or chrome.debugger; ask the user to complete this step.`
      };
    }

    if (act === "read") {
      const text = extractDeepTextFromNode(document.body || document, MAX_READ_LENGTH);
      return { ok: true, detail: `Read ${text.length} chars`, data: text };
    }

    if (act === "get") {
      return handleGet(actionObj);
    }

    if (act === "is") {
      return handleIs(actionObj);
    }

    if (act === "wait") {
      return await handleWait(actionObj);
    }

    if (act === "scroll") {
      return await handleScroll(actionObj);
    }

    if (act === "drag") {
      return await handleDrag(actionObj);
    }

    if (act === "press") {
      let target = document.activeElement || document.body;
      if (actionObj.id !== undefined && actionObj.id !== null && actionObj.id !== "") {
        const resolved = resolveElement(actionObj);
        if (!resolved.el) {
          return { ok: false, error: `Element id="${resolved.rawId}" not found for press.` };
        }
        target = resolved.el;
        target.focus();
      }
      const keyCombo = actionObj.key ?? actionObj.keys ?? actionObj.value ?? "Enter";
      return await performPressKey(target, keyCombo);
    }

    const { rawId, el } = resolveElement(actionObj);
    if (!el) {
      return { ok: false, error: `Element with data-agent-id="${rawId}" not found.` };
    }

    if (act === "scroll_to") {
      await safeCursor((c) => c.setAction && c.setAction("Scroll"));
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      await sleep(200);
      return {
        ok: true,
        detail: `Scrolled to <${describeElement(el)}> (inViewport=${isInViewport(el)})`
      };
    }

    if (act === "focus") {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      el.focus();
      el.dispatchEvent(new FocusEvent("focus", { bubbles: false, composed: true }));
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
      const focused = (el.ownerDocument || document).activeElement === el;
      return {
        ok: focused,
        detail: focused ? `Focused <${describeElement(el)}>` : undefined,
        error: focused ? undefined : `Failed to focus <${describeElement(el)}>`
      };
    }

    if (act === "hover") {
      const check = await ensureActionable(el, { allowCovered: true });
      if (!check.ok) return check;
      await moveCursorToElement(el, "Hover");
      const coords = getElementCenter(el);
      dispatchMouseSequence(
        el,
        ["pointerover", "mouseover", "pointerenter", "mouseenter", "pointermove", "mousemove"],
        { coords, button: 0, buttons: 0 }
      );
      await sleep(150);
      return { ok: true, detail: `Hovered <${describeElement(el)}>` };
    }

    if (act === "click") {
      const check = await ensureActionable(el);
      if (!check.ok) return check;
      const btn = parseButton(actionObj.button);
      const mods = parseModifiers(actionObj.modifiers);
      const coords = getElementCenter(el);
      const offset = getFrameOffset(el);
      const paired = pairedInputMap.get(el);
      const beforeChecked = paired ? Boolean(paired.checked) : null;

      await moveCursorToElement(el, actionObj.label || "Click");
      dispatchMouseSequence(
        el,
        ["pointerover", "mouseover", "pointermove", "mousemove", "pointerdown", "mousedown", "pointerup", "mouseup"],
        { coords, ...btn, ...mods }
      );

      if (btn.button === 0) {
        if (offset.x || offset.y || !window.agentCursor) {
          el.click();
          await safeCursor((c) => c.click && c.click(coords.x + offset.x, coords.y + offset.y));
        } else {
          await safeCursor((c) => c.click(el, actionObj.label || "Click"));
        }
        if (paired && paired.checked === beforeChecked) {
          await sleep(50);
          if (paired.checked === beforeChecked) {
            paired.click();
          }
        }
      } else if (btn.button === 2) {
        await safeCursor((c) => c.rightclick && c.rightclick(coords.x + offset.x, coords.y + offset.y));
        dispatchMouseEvent(el, "contextmenu", coords, { ...btn, ...mods });
      }

      const stateNote = paired ? ` (checked=${Boolean(paired.checked)})` : "";
      return {
        ok: true,
        detail: `Clicked <${describeElement(el)}> (${actionObj.button || "left"})${stateNote}`
      };
    }

    if (act === "dblclick") {
      const check = await ensureActionable(el);
      if (!check.ok) return check;
      const mods = parseModifiers(actionObj.modifiers);
      const coords = getElementCenter(el);
      const offset = getFrameOffset(el);
      await moveCursorToElement(el, "Double-click");
      await safeCursor((c) => c.dblclick && c.dblclick(coords.x + offset.x, coords.y + offset.y));
      dispatchMouseSequence(
        el,
        ["pointerdown", "mousedown", "pointerup", "mouseup", "click"],
        { coords, button: 0, buttons: 1, detail: 1, ...mods }
      );
      dispatchMouseSequence(
        el,
        ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"],
        { coords, button: 0, buttons: 1, detail: 2, ...mods }
      );
      return { ok: true, detail: `Double-clicked <${describeElement(el)}>` };
    }

    if (act === "rightclick") {
      const check = await ensureActionable(el);
      if (!check.ok) return check;
      const mods = parseModifiers(actionObj.modifiers);
      const coords = getElementCenter(el);
      const offset = getFrameOffset(el);
      await moveCursorToElement(el, "Right-click");
      await safeCursor((c) => c.rightclick && c.rightclick(coords.x + offset.x, coords.y + offset.y));
      dispatchMouseSequence(
        el,
        ["pointerdown", "mousedown", "pointerup", "mouseup", "contextmenu"],
        { coords, button: 2, buttons: 2, ...mods }
      );
      return { ok: true, detail: `Right-clicked <${describeElement(el)}>` };
    }

    if (act === "type" || act === "fill") {
      const target = resolveEditable(el);
      if (!target) {
        return { ok: false, error: `Element is not editable: ${el.tagName}` };
      }

      const check = await ensureActionable(target, { checkEditable: true });
      if (!check.ok) return check;

      const textValue = String(actionObj.text ?? actionObj.value ?? "");
      const clearFirst = act === "fill" || Boolean(actionObj.clear);

      await moveCursorToElement(target, act === "fill" ? "Fill" : "Type");
      target.click();
      target.focus();
      await sleep(50);

      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        if (clearFirst) {
          setNativeValue(target, "");
        }
        const nextValue = clearFirst ? textValue : `${target.value || ""}${textValue}`;
        setNativeValue(target, nextValue);
      } else {
        await insertRichText(target, textValue, clearFirst);
      }

      await safeCursor((c) => c.setTyping && c.setTyping(false));

      const verify = await verifyValueContains(target, textValue, { exact: false });
      if (!verify.ok) {
        return { ok: false, error: `Text did not appear in ${target.tagName} after typing` };
      }

      const trimmed = normalizeWhitespace(verify.current);
      const expected = normalizeWhitespace(textValue);
      if (clearFirst && expected.length > 0 && trimmed.length >= expected.length * 1.8) {
        const firstIdx = trimmed.indexOf(expected);
        const isDuplicated =
          firstIdx !== -1 && trimmed.indexOf(expected, firstIdx + expected.length) !== -1;
        if (isDuplicated) {
          return {
            ok: false,
            error: `Text was duplicated (length=${trimmed.length}, expected=${expected.length}): ${trimmed.slice(0, 80)}`
          };
        }
      }

      if (actionObj.submit === true || actionObj.pressEnter === true) {
        await performPressKey(target, "Enter");
      }

      return {
        ok: true,
        detail: `${act === "fill" ? "Filled" : "Typed into"} ${target.tagName} (length=${trimmed.length}, preview="${trimmed.slice(0, 60)}")`
      };
    }

    if (act === "clear") {
      const target = resolveEditable(el);
      if (!target) {
        return { ok: false, error: `Element is not editable: ${el.tagName}` };
      }

      const check = await ensureActionable(target, { checkEditable: true });
      if (!check.ok) return check;

      await moveCursorToElement(target, "Clearing...");
      target.focus();

      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        setNativeValue(target, "");
        await safeCursor((c) => c._setStatus && c._setStatus(""));
        const verify = await verifyValueContains(target, "", { exact: true });
        if (!verify.ok) {
          return { ok: false, error: `Element ${target.tagName} was not cleared.` };
        }
        return { ok: true, detail: `Cleared ${target.tagName}` };
      }

      await sleep(50);
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(target);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      try {
        document.execCommand("delete", false);
      } catch {
        // Retry with selectAll + delete below if still non-empty
      }

      await sleep(60);
      let val = (target.innerText || target.textContent || "").trim();
      if (val.length > 0) {
        try {
          document.execCommand("selectAll", false);
          document.execCommand("delete", false);
        } catch {
          // Check val below
        }
        await sleep(60);
        val = (target.innerText || target.textContent || "").trim();
      }

      await safeCursor((c) => c._setStatus && c._setStatus(""));
      if (val.length === 0) {
        return { ok: true, detail: `Cleared ${target.tagName}` };
      }
      return {
        ok: false,
        error: `Element ${target.tagName} was not cleared (remaining length=${val.length}).`
      };
    }

    if (act === "select") {
      return await handleSelect(el, actionObj);
    }

    if (act === "check") {
      return await handleCheck(el, true);
    }

    if (act === "uncheck") {
      return await handleCheck(el, false);
    }

    return { ok: false, error: `Unsupported action: ${act || "(empty)"}` };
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
      const scan = scanPage({
        skipSameOriginIframes: Boolean(message.skipSameOriginIframes)
      });
      sendResponse(scan);
    } catch (err) {
      sendResponse({
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    }
    return false;
  }

  if (message.type === "HIDE_CURSOR") {
    try {
      if (window.agentCursor && typeof window.agentCursor.hide === "function") {
        window.agentCursor.hide();
      }
    } catch {
      // Never block lifecycle cleanup
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "EXECUTE_ACTION") {
    executeAction(message.action || message).then(sendResponse);
    return true;
  }

  return false;
});
