class AgentCursor {
  constructor() {
    const existing = document.getElementById("agent-cursor-host");
    if (existing) {
      existing.remove();
    }

    this.host = document.createElement("div");
    this.host.id = "agent-cursor-host";
    this.host.setAttribute("data-agent-ignore", "true");
    Object.assign(this.host.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      pointerEvents: "none"
    });

    this.shadow = this.host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
      }

      #cursor-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
        overflow: hidden;
      }

      #cursor {
        position: absolute;
        top: 0;
        left: 0;
        display: flex;
        align-items: flex-start;
        gap: 6px;
        opacity: 0;
        transition: transform 450ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease;
        will-change: transform;
      }

      #cursor.visible {
        opacity: 1;
      }

      #pointer-svg {
        width: 24px;
        height: 24px;
        flex-shrink: 0;
        transform-origin: 3px 2px;
        transition: transform 120ms ease;
        filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.35));
      }

      #pointer-svg.clicking {
        transform: scale(0.78);
      }

      #status-pill {
        display: none;
        margin-top: 14px;
        padding: 4px 10px;
        border-radius: 9999px;
        background: rgba(17, 24, 39, 0.9);
        color: #ffffff;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 12px;
        font-weight: 500;
        line-height: 1.2;
        white-space: nowrap;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
      }

      .ripple {
        position: absolute;
        width: 32px;
        height: 32px;
        margin-left: -16px;
        margin-top: -16px;
        border-radius: 50%;
        border: 2px solid #2563eb;
        background: rgba(37, 99, 235, 0.22);
        pointer-events: none;
        transform: scale(0.2);
        opacity: 1;
        animation: agent-ripple 420ms ease-out forwards;
      }

      @keyframes agent-ripple {
        to {
          transform: scale(2.4);
          opacity: 0;
        }
      }
    `;
    this.shadow.appendChild(style);

    this.layer = document.createElement("div");
    this.layer.id = "cursor-layer";
    this.shadow.appendChild(this.layer);

    this.cursorEl = document.createElement("div");
    this.cursorEl.id = "cursor";

    this.pointerSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.pointerSvg.id = "pointer-svg";
    this.pointerSvg.setAttribute("viewBox", "0 0 24 24");
    this.pointerSvg.setAttribute("fill", "none");
    this.pointerSvg.setAttribute("aria-hidden", "true");

    const arrowPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrowPath.setAttribute(
      "d",
      "M3 2L20.5 11.2L12.8 13.4L9.2 21L3 2Z"
    );
    arrowPath.setAttribute("fill", "#111827");
    arrowPath.setAttribute("stroke", "#ffffff");
    arrowPath.setAttribute("stroke-width", "1.75");
    arrowPath.setAttribute("stroke-linejoin", "round");
    this.pointerSvg.appendChild(arrowPath);

    this.statusPill = document.createElement("div");
    this.statusPill.id = "status-pill";

    this.cursorEl.appendChild(this.pointerSvg);
    this.cursorEl.appendChild(this.statusPill);
    this.layer.appendChild(this.cursorEl);

    this.x = Math.round(window.innerWidth / 2);
    this.y = Math.round(window.innerHeight / 2);
    this.cursorEl.style.transform = `translate3d(${this.x - 3}px, ${this.y - 2}px, 0)`;

    const mount = () => {
      const target = document.body || document.documentElement;
      if (target && !this.host.isConnected) {
        target.appendChild(this.host);
      }
    };

    if (document.body || document.documentElement) {
      mount();
    } else {
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    }
  }

  _sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  _setStatus(text) {
    const label = text ? String(text).trim() : "";
    if (!label) {
      this.statusPill.textContent = "";
      this.statusPill.style.display = "none";
      return;
    }
    this.statusPill.textContent = label;
    this.statusPill.style.display = "inline-block";
  }

  _setPosition(x, y) {
    this.x = x;
    this.y = y;
    this.cursorEl.classList.add("visible");
    this.cursorEl.style.transform = `translate3d(${x - 3}px, ${y - 2}px, 0)`;
  }

  async moveTo(el, status = "") {
    if (!el || typeof el.scrollIntoView !== "function") {
      throw new Error("AgentCursor.moveTo: a valid DOM element is required.");
    }

    this._setStatus(status);
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    await this._sleep(250);

    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    this._setPosition(centerX, centerY);
    await this._sleep(450);

    return { x: centerX, y: centerY };
  }

  async click(el, label = "Clicking...") {
    const { x, y } = await this.moveTo(el, label);

    this.pointerSvg.classList.add("clicking");

    const ripple = document.createElement("div");
    ripple.className = "ripple";
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;
    this.layer.appendChild(ripple);
    setTimeout(() => ripple.remove(), 450);

    const previousOutline = el.style.outline;
    const previousOutlineOffset = el.style.outlineOffset;
    el.style.outline = "2px solid #2563eb";
    el.style.outlineOffset = "2px";

    await this._sleep(120);
    this.pointerSvg.classList.remove("clicking");
    el.click();

    await this._sleep(250);
    el.style.outline = previousOutline;
    el.style.outlineOffset = previousOutlineOffset;
    this._setStatus("");
  }

  async type(el, text) {
    await this.moveTo(el, "Typing...");
    el.focus();

    const value = String(text ?? "");

    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const proto =
        el instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : HTMLTextAreaElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      const setValue = descriptor && descriptor.set;

      if (setValue) {
        setValue.call(el, "");
      } else {
        el.value = "";
      }

      if (el.value === "" && value.length > 0) {
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }

      let current = "";
      for (const char of value) {
        current += char;
        if (setValue) {
          setValue.call(el, current);
        } else {
          el.value = current;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        await this._sleep(35);
      }

      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (el.isContentEditable) {
      el.textContent = "";
      let current = "";
      for (const char of value) {
        current += char;
        el.textContent = current;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        await this._sleep(35);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }

    this._setStatus("");
  }

  async scroll(direction = "down") {
    const dir = String(direction).toLowerCase() === "up" ? "up" : "down";
    this._setPosition(this.x, this.y);
    this._setStatus(dir === "up" ? "Scrolling up..." : "Scrolling down...");

    const delta = Math.round(window.innerHeight * 0.7) * (dir === "up" ? -1 : 1);
    window.scrollBy({
      top: delta,
      behavior: "smooth"
    });

    await this._sleep(450);
    this._setStatus("");
  }
}

window.agentCursor = new AgentCursor();
