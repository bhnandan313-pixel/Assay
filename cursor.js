class AgentCursor {
  constructor() {
    const existing =
      document.getElementById("agent-cursor-host") ||
      document.querySelector('[data-agent-cursor-host="true"]');
    if (existing) {
      existing.remove();
    }

    this.host = document.createElement("div");
    this.host.id = "agent-cursor-host";
    this.host.setAttribute("data-agent-ignore", "true");
    this.host.setAttribute("data-agent-cursor-host", "true");
    Object.assign(this.host.style, {
      position: "fixed",
      inset: "0",
      width: "0",
      height: "0",
      pointerEvents: "none",
      zIndex: "2147483647",
      visibility: "hidden"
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
        width: 100vw;
        height: 100vh;
        pointer-events: none;
        overflow: hidden;
      }

      #trail-canvas {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        pointer-events: none;
      }

      #cursor {
        position: fixed;
        top: 0;
        left: 0;
        display: flex;
        align-items: flex-start;
        pointer-events: none;
        opacity: 0;
        transform-origin: 3px 2px;
        will-change: transform, opacity;
        transition: opacity 140ms ease;
      }

      #cursor.visible {
        opacity: 1;
      }

      #cursor.hiding {
        opacity: 0;
        transition: opacity 220ms ease;
      }

      #pointer-wrap {
        position: relative;
        width: 22px;
        height: 22px;
        flex-shrink: 0;
        transform-origin: 3px 2px;
        transition: transform 110ms cubic-bezier(0.22, 1, 0.36, 1);
      }

      #pointer-wrap.clicking {
        transform: scale(0.84);
      }

      #pointer-svg {
        width: 22px;
        height: 22px;
        display: block;
        filter: drop-shadow(0 3px 8px rgba(15, 23, 42, 0.32));
      }

      #typing-halo {
        position: absolute;
        left: -3px;
        top: -4px;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: radial-gradient(circle, rgba(99, 102, 241, 0.45) 0%, rgba(34, 211, 238, 0.12) 60%, transparent 100%);
        opacity: 0;
        pointer-events: none;
      }

      #typing-halo.active {
        opacity: 1;
        animation: agent-typing-pulse 1.1s ease-in-out infinite;
      }

      @keyframes agent-typing-pulse {
        0%, 100% { transform: scale(0.85); opacity: 0.45; }
        50% { transform: scale(1.45); opacity: 0.9; }
      }

      #action-pill {
        margin-left: 4px;
        margin-top: 15px;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.85);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: #eef2ff;
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 10px;
        font-weight: 500;
        line-height: 1.35;
        letter-spacing: 0.01em;
        white-space: nowrap;
        backdrop-filter: blur(6px);
        opacity: 0;
        transform: translateY(-2px);
        transition: opacity 180ms ease, transform 180ms ease;
        pointer-events: none;
      }

      #action-pill.visible {
        opacity: 1;
        transform: translateY(0);
      }
    `;
    this.shadow.appendChild(style);

    this.layer = document.createElement("div");
    this.layer.id = "cursor-layer";
    this.shadow.appendChild(this.layer);

    this.canvas = document.createElement("canvas");
    this.canvas.id = "trail-canvas";
    this.layer.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");

    this.cursorEl = document.createElement("div");
    this.cursorEl.id = "cursor";

    this.pointerWrap = document.createElement("div");
    this.pointerWrap.id = "pointer-wrap";

    this.typingHalo = document.createElement("div");
    this.typingHalo.id = "typing-halo";
    this.pointerWrap.appendChild(this.typingHalo);

    this.pointerSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.pointerSvg.id = "pointer-svg";
    this.pointerSvg.setAttribute("viewBox", "0 0 22 22");
    this.pointerSvg.setAttribute("fill", "none");
    this.pointerSvg.setAttribute("aria-hidden", "true");

    const arrowPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrowPath.setAttribute(
      "d",
      "M3.2 2.4L18.4 9.7C19.2 10.1 19 11.3 18.1 11.5L11.7 12.9C11.4 13 11.1 13.2 11 13.5L9.1 18.9C8.8 19.7 7.6 19.7 7.3 18.8L2.2 3.5C1.9 2.7 2.5 2.1 3.2 2.4Z"
    );
    arrowPath.setAttribute("fill", "#111827");
    arrowPath.setAttribute("stroke", "#f8fafc");
    arrowPath.setAttribute("stroke-width", "1.5");
    arrowPath.setAttribute("stroke-linejoin", "round");
    this.pointerSvg.appendChild(arrowPath);

    const accentDot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    accentDot.setAttribute("cx", "8.6");
    accentDot.setAttribute("cy", "9.4");
    accentDot.setAttribute("r", "1.25");
    accentDot.setAttribute("fill", "#38bdf8");
    accentDot.setAttribute("opacity", "0.85");
    this.pointerSvg.appendChild(accentDot);

    this.pointerWrap.appendChild(this.pointerSvg);

    this.actionPill = document.createElement("div");
    this.actionPill.id = "action-pill";

    this.cursorEl.appendChild(this.pointerWrap);
    this.cursorEl.appendChild(this.actionPill);
    this.layer.appendChild(this.cursorEl);

    this.x = Math.round(window.innerWidth / 2);
    this.y = Math.round(window.innerHeight / 2);
    this.vx = 0;
    this.vy = 0;
    this.tilt = 0;
    this.scale = 0.88;
    this.visible = false;
    this.isDragging = false;
    this.isTyping = false;

    this.trail = [];
    this.ripples = [];
    this.activeMove = null;
    this.rafId = null;
    this.idleTimer = null;
    this.pillTimer = null;
    this.hideTimer = null;

    this.reducedMotion = Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );

    this._onResize = () => this._resizeCanvas();
    this._onCleanup = () => this._cleanup();
    window.addEventListener("resize", this._onResize, { passive: true });
    window.addEventListener("pagehide", this._onCleanup, { passive: true });
    window.addEventListener("beforeunload", this._onCleanup, { passive: true });

    const mount = () => {
      const target = document.documentElement || document.body;
      if (target && !this.host.isConnected) {
        target.appendChild(this.host);
      }
      this._resizeCanvas();
      this._applyTransform();
    };

    if (document.documentElement) {
      mount();
    } else {
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    }
  }

  _resizeCanvas() {
    if (!this.canvas || !this.ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _clampCoords(x, y) {
    const w = Math.max(2, window.innerWidth || 1);
    const h = Math.max(2, window.innerHeight || 1);
    return {
      x: Math.min(Math.max(x, 2), w - 2),
      y: Math.min(Math.max(y, 2), h - 2)
    };
  }

  _applyTransform() {
    const tx = this.x - 3;
    const ty = this.y - 2;
    this.cursorEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) rotate(${this.tilt.toFixed(2)}deg) scale(${this.scale.toFixed(3)})`;
  }

  _resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.hide();
    }, 3000);
  }

  _ensureRaf() {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame((now) => this._tick(now));
  }

  _recordTrailPoint(x, y, now = performance.now()) {
    if (this.reducedMotion) return;
    this.trail.push({ x, y, t: now, isDrag: this.isDragging });
    const maxPts = this.isDragging ? 20 : 12;
    if (this.trail.length > maxPts) {
      this.trail.splice(0, this.trail.length - maxPts);
    }
  }

  _spawnRipple(x, y, color = "indigo", delayMs = 0) {
    if (this.reducedMotion) return;
    const clamped = this._clampCoords(x, y);
    const startAt = performance.now() + delayMs;
    this.ripples.push({
      x: clamped.x,
      y: clamped.y,
      startAt,
      duration: 280,
      color
    });
    this._ensureRaf();
  }

  _tick(now) {
    this.rafId = null;

    if (this.activeMove) {
      const m = this.activeMove;
      const elapsed = now - m.startAt;
      const rawT = Math.min(Math.max(elapsed / Math.max(1, m.duration), 0), 1);
      const ease = 1 - Math.pow(1 - rawT, 3);

      const prevX = this.x;
      const prevY = this.y;

      const arcFactor = Math.sin(rawT * Math.PI) * m.arcOffset;
      const nx = m.sx + (m.tx - m.sx) * ease + m.perpX * arcFactor;
      const ny = m.sy + (m.ty - m.sy) * ease + m.perpY * arcFactor;

      this.x = nx;
      this.y = ny;

      const dt = Math.max(1, now - (m.lastFrame || now));
      this.vx = (nx - prevX) / dt;
      this.vy = (ny - prevY) / dt;
      const targetTilt = Math.max(-10, Math.min(10, this.vx * 18));
      this.tilt += (targetTilt - this.tilt) * 0.35;

      m.lastFrame = now;
      this._recordTrailPoint(this.x, this.y, now);
      this._applyTransform();

      if (rawT >= 1) {
        this._finishActiveMove();
      }
    } else if (Math.abs(this.tilt) > 0.08) {
      this.tilt *= 0.78;
      if (Math.abs(this.tilt) <= 0.08) this.tilt = 0;
      this._applyTransform();
    }

    const activeEffects = this._renderCanvas(now);

    if (this.activeMove || activeEffects || Math.abs(this.tilt) > 0.08 || this.isDragging) {
      this._ensureRaf();
    }
  }

  _finishActiveMove() {
    if (!this.activeMove) return;
    const m = this.activeMove;
    this.activeMove = null;
    if (m.safetyTimer) clearTimeout(m.safetyTimer);
    this.x = m.tx;
    this.y = m.ty;
    this.vx = 0;
    this.vy = 0;
    this._applyTransform();
    if (m.resolve) m.resolve({ x: this.x, y: this.y });
  }

  _renderCanvas(now) {
    if (!this.ctx || !this.canvas) return false;
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    this.ctx.clearRect(0, 0, w, h);

    // Prune expired trail points
    const maxAge = this.isDragging ? 300 : 220;
    this.trail = this.trail.filter((pt) => now - pt.t < (pt.isDrag ? 300 : maxAge));

    let hasActive = false;

    // Draw tapered quadratic-curve ribbon behind cursor hotspot
    if (this.trail.length >= 2) {
      hasActive = true;
      const ctx = this.ctx;
      const dragMode = this.isDragging || this.trail[this.trail.length - 1].isDrag;
      const maxWidth = dragMode ? 4.5 : 2.5;
      const startAlpha = dragMode ? 0.78 : 0.38;

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (dragMode) {
        ctx.shadowColor = "rgba(129, 140, 248, 0.55)";
        ctx.shadowBlur = 6;
      }

      for (let i = 1; i < this.trail.length; i += 1) {
        const p0 = this.trail[i - 1];
        const p1 = this.trail[i];
        const progress = i / (this.trail.length - 1);
        const ageRatio = 1 - Math.min(1, (now - p1.t) / (p1.isDrag ? 300 : 220));
        const alpha = startAlpha * progress * ageRatio;
        if (alpha <= 0.01) continue;

        const mx = (p0.x + p1.x) / 2;
        const my = (p0.y + p1.y) / 2;

        const grad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
        if (dragMode) {
          grad.addColorStop(0, `rgba(129, 140, 248, ${(alpha * 0.85).toFixed(3)})`);
          grad.addColorStop(1, `rgba(34, 211, 238, ${alpha.toFixed(3)})`);
        } else {
          grad.addColorStop(0, `rgba(99, 102, 241, ${(alpha * 0.75).toFixed(3)})`);
          grad.addColorStop(1, `rgba(34, 211, 238, ${alpha.toFixed(3)})`);
        }

        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.4, maxWidth * progress * ageRatio);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Active drag holding ring around cursor tip
    if (this.isDragging && this.visible) {
      hasActive = true;
      const ctx = this.ctx;
      ctx.save();
      ctx.strokeStyle = "rgba(129, 140, 248, 0.7)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(this.x, this.y, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Render ripples
    const survivingRipples = [];
    for (const r of this.ripples) {
      if (now < r.startAt) {
        survivingRipples.push(r);
        hasActive = true;
        continue;
      }
      const elapsed = now - r.startAt;
      if (elapsed >= r.duration) {
        continue;
      }
      hasActive = true;
      const t = elapsed / r.duration;
      const ease = 1 - Math.pow(1 - t, 3);
      const radius = 4 + 18 * ease;
      const alpha = (1 - t) * 0.85;

      const ctx = this.ctx;
      ctx.save();
      if (r.color === "amber") {
        ctx.strokeStyle = `rgba(245, 158, 11, ${alpha.toFixed(3)})`;
      } else {
        ctx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(3)})`;
      }
      ctx.lineWidth = Math.max(1, 2.2 * (1 - t * 0.6));
      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      survivingRipples.push(r);
    }
    this.ripples = survivingRipples;

    return hasActive;
  }

  _clearCanvas() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, window.innerWidth || 1, window.innerHeight || 1);
  }

  _cleanup() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.pillTimer) {
      clearTimeout(this.pillTimer);
      this.pillTimer = null;
    }
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.activeMove && this.activeMove.safetyTimer) {
      clearTimeout(this.activeMove.safetyTimer);
      this.activeMove = null;
    }
  }

  show() {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (!this.host.isConnected && document.documentElement) {
      document.documentElement.appendChild(this.host);
    }
    this.host.style.visibility = "visible";
    this.cursorEl.classList.remove("hiding");
    this.cursorEl.classList.add("visible");
    this.scale = 1;
    this.visible = true;
    this._applyTransform();
    this._resetIdleTimer();
  }

  hide() {
    this.isDragging = false;
    this.setTyping(false);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.pillTimer) {
      clearTimeout(this.pillTimer);
      this.pillTimer = null;
    }
    if (this.activeMove) {
      this._finishActiveMove();
    }
    this.actionPill.classList.remove("visible");

    if (!this.visible) {
      this.host.style.visibility = "hidden";
      this._clearCanvas();
      return;
    }

    this.visible = false;
    this.scale = 0.85;
    this.cursorEl.classList.remove("visible");
    this.cursorEl.classList.add("hiding");
    this._applyTransform();

    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (this.visible) return;
      this.trail = [];
      this.ripples = [];
      this._clearCanvas();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.cursorEl.classList.remove("hiding");
      this.host.style.visibility = "hidden";
    }, 240);
  }

  setAction(label = "") {
    const text = label ? String(label).trim() : "";
    if (this.pillTimer) {
      clearTimeout(this.pillTimer);
      this.pillTimer = null;
    }
    if (!text) {
      this.actionPill.classList.remove("visible");
      this.setTyping(false);
      return;
    }
    this.actionPill.textContent = text;
    this.actionPill.classList.add("visible");
    this.setTyping(text === "Type" || text === "Fill" || text.startsWith("Typ"));
    this._resetIdleTimer();

    this.pillTimer = setTimeout(() => {
      this.pillTimer = null;
      this.actionPill.classList.remove("visible");
    }, 600);
  }

  setTyping(active) {
    this.isTyping = Boolean(active);
    if (this.isTyping) {
      this.typingHalo.classList.add("active");
    } else {
      this.typingHalo.classList.remove("active");
    }
  }

  _setStatus(label) {
    this.setAction(label);
  }

  _setPosition(x, y) {
    const clamped = this._clampCoords(x, y);
    this.show();
    this.x = clamped.x;
    this.y = clamped.y;
    this._recordTrailPoint(this.x, this.y, performance.now());
    this._applyTransform();
    this._ensureRaf();
  }

  moveTo(targetOrX, statusOrY = "", opts = {}) {
    if (typeof targetOrX === "number" && typeof statusOrY === "number") {
      return this._moveToCoords(targetOrX, statusOrY, opts);
    }

    const el = targetOrX;
    if (!el || typeof el.getBoundingClientRect !== "function") {
      return Promise.resolve({ x: this.x, y: this.y });
    }

    const label = typeof statusOrY === "string" ? statusOrY : "";
    if (label) {
      this.setAction(label);
    }

    try {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      // Ignore if element is detached
    }

    const rect = el.getBoundingClientRect();
    const tx = rect.left + rect.width / 2;
    const ty = rect.top + rect.height / 2;
    return this._moveToCoords(tx, ty, opts);
  }

  _moveToCoords(rawX, rawY, opts = {}) {
    const { x: tx, y: ty } = this._clampCoords(rawX, rawY);
    this.show();

    if (this.activeMove) {
      this._finishActiveMove();
    }

    const dx = tx - this.x;
    const dy = ty - this.y;
    const dist = Math.hypot(dx, dy);

    if (this.reducedMotion || dist < 3) {
      this.x = tx;
      this.y = ty;
      this.tilt = 0;
      this._applyTransform();
      return Promise.resolve({ x: tx, y: ty });
    }

    const baseDuration =
      typeof opts.duration === "number" && opts.duration > 0
        ? opts.duration
        : Math.min(480, Math.max(160, Math.round(140 + dist * 0.42)));

    const arcMagnitude = dist > 90 ? Math.min(12, Math.max(4, dist * 0.035)) : 0;
    const perpX = dist > 0 ? -dy / dist : 0;
    const perpY = dist > 0 ? dx / dist : 0;
    const arcDir = dx >= 0 ? 1 : -1;

    return new Promise((resolve) => {
      const safetyTimer = setTimeout(() => {
        this._finishActiveMove();
      }, baseDuration + 180);

      this.activeMove = {
        sx: this.x,
        sy: this.y,
        tx,
        ty,
        perpX,
        perpY,
        arcOffset: arcMagnitude * arcDir,
        startAt: performance.now(),
        lastFrame: performance.now(),
        duration: baseDuration,
        safetyTimer,
        resolve
      };
      this._ensureRaf();
    });
  }

  async click(elOrX, labelOrY = "Click") {
    let x = this.x;
    let y = this.y;
    let el = null;

    if (typeof elOrX === "number" && typeof labelOrY === "number") {
      const pos = await this._moveToCoords(elOrX, labelOrY);
      x = pos.x;
      y = pos.y;
    } else if (elOrX && typeof elOrX.getBoundingClientRect === "function") {
      el = elOrX;
      const label = typeof labelOrY === "string" ? labelOrY : "Click";
      this.setAction(label);
      const pos = await this.moveTo(el, label);
      x = pos.x;
      y = pos.y;
    }

    this._resetIdleTimer();
    this.pointerWrap.classList.add("clicking");
    this._spawnRipple(x, y, "indigo", 0);

    await new Promise((r) => setTimeout(r, 90));
    this.pointerWrap.classList.remove("clicking");

    if (el && typeof el.click === "function") {
      el.click();
    }
  }

  async dblclick(x, y) {
    if (typeof x === "number" && typeof y === "number") {
      await this._moveToCoords(x, y);
    }
    this.setAction("Double-click");
    this.pointerWrap.classList.add("clicking");
    this._spawnRipple(this.x, this.y, "indigo", 0);
    this._spawnRipple(this.x, this.y, "indigo", 110);
    await new Promise((r) => setTimeout(r, 95));
    this.pointerWrap.classList.remove("clicking");
  }

  async rightclick(x, y) {
    if (typeof x === "number" && typeof y === "number") {
      await this._moveToCoords(x, y);
    }
    this.setAction("Right-click");
    this.pointerWrap.classList.add("clicking");
    this._spawnRipple(this.x, this.y, "amber", 0);
    await new Promise((r) => setTimeout(r, 95));
    this.pointerWrap.classList.remove("clicking");
  }

  dragStart(x, y) {
    this.show();
    this.isDragging = true;
    this.setAction("Drag");
    if (typeof x === "number" && typeof y === "number") {
      const clamped = this._clampCoords(x, y);
      this.x = clamped.x;
      this.y = clamped.y;
      this._applyTransform();
    }
    this.trail = [];
    this._recordTrailPoint(this.x, this.y, performance.now());
    this._spawnRipple(this.x, this.y, "indigo", 0);
    this._ensureRaf();
  }

  dragMove(x, y) {
    if (!this.visible) this.show();
    this._resetIdleTimer();
    const clamped = this._clampCoords(x, y);
    const dx = clamped.x - this.x;
    this.tilt = Math.max(-10, Math.min(10, dx * 0.6));
    this.x = clamped.x;
    this.y = clamped.y;
    this._recordTrailPoint(this.x, this.y, performance.now());
    this._applyTransform();
    this._ensureRaf();
  }

  dragEnd() {
    this.isDragging = false;
    this.tilt = 0;
    this._applyTransform();
    this._spawnRipple(this.x, this.y, "indigo", 0);
    this._resetIdleTimer();
    this._ensureRaf();
  }

  async type(el, text) {
    this.setAction("Type");
    await this.moveTo(el, "Type");
    if (el && typeof el.focus === "function") el.focus();

    const value = String(text ?? "");
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const proto =
        el instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : HTMLTextAreaElement.prototype;
      const setValue = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setValue) setValue.call(el, "");
      else el.value = "";

      let current = "";
      for (const char of value) {
        current += char;
        if (setValue) setValue.call(el, current);
        else el.value = current;
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        await new Promise((r) => setTimeout(r, 30));
      }
      el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    }
    this.setTyping(false);
  }

  async scroll(direction = "down") {
    const dir = String(direction).toLowerCase() === "up" ? "up" : "down";
    this.show();
    this.setAction("Scroll");
    const delta = Math.round(window.innerHeight * 0.7) * (dir === "up" ? -1 : 1);
    window.scrollBy({ top: delta, behavior: "smooth" });
    await new Promise((r) => setTimeout(r, 300));
  }
}

window.agentCursor = new AgentCursor();
