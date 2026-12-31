class AgentCursor {
  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'agent-cursor-host';
    this.host.setAttribute('data-agent-ignore', 'true');
    Object.assign(this.host.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      pointerEvents: 'none',
    });
    document.body.appendChild(this.host);

    this.shadow = this.host.attachShadow({ mode: 'open' });
    
    // Styles
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      #cursor-container {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
      }
      #pointer {
        position: absolute;
        width: 24px;
        height: 24px;
        transition: transform 0.45s cubic-bezier(0.25, 1, 0.5, 1);
        will-change: transform;
        z-index: 10;
      }
      #status-pill {
        position: absolute;
        background: rgba(0, 0, 0, 0.8);
        color: white;
        padding: 4px 8px;
        border-radius: 12px;
        font-size: 12px;
        font-family: sans-serif;
        white-space: nowrap;
        transform: translate(15px, 15px);
        pointer-events: none;
        z-index: 5;
      }
      .ripple {
        position: absolute;
        border: 2px solid #007bff;
        border-radius: 50%;
        transform: scale(0);
        animation: ripple-anim 0.4s ease-out;
        pointer-events: none;
      }
      @keyframes ripple-anim {
        to { transform: scale(2.5); opacity: 0; }
      }
    `;
    this.shadow.appendChild(style);

    // Container
    this.container = document.createElement('div');
    this.container.id = 'cursor-container';
    this.shadow.appendChild(this.container);

    // Pointer (SVG)
    this.pointer = document.createElement('div');
    this.pointer.id = 'pointer';
    this.pointer.innerHTML = `
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M5.65376 12.3673L18.4353 1.43532L17.3673 12.3673L23.5 13.5L17.3673 14.6327L18.4353 22.5643L5.65376 12.3673Z" fill="black" stroke="white" stroke-width="1.5"/>
      </svg>
    `;
    this.container.appendChild(this.pointer);

    // Status Pill
    this.statusPill = document.createElement('div');
    this.statusPill.id = 'status-pill';
    this.statusPill.textContent = '';
    this.container.appendChild(this.statusPill);

    // Hide pill initially
    this.statusPill.style.display = 'none';
  }

  _updateStatus(text) {
    if (!text) {
      this.statusPill.style.display = 'none';
      return;
    }
    this.statusPill.textContent = text;
    this.statusPill.style.display = 'block';
  }

  async moveTo(el, status = '') {
    this._updateStatus(status);

    // 1. Scroll into view
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    
    // 2. Wait for scroll to settle
    await new Promise(r => setTimeout(r, 250));

    // 3. Get coordinates
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    // 4. Glide (using transform for performance)
    // The pointer is at (0,0) relative to the container, but we need to offset it 
    // so the tip of the arrow is at the center.
    // The SVG arrow tip is roughly at (12, 12) in a 24x24 box.
    const offset = 12;
    this.pointer.style.transform = `translate(${centerX - offset}px, ${centerY - offset}px)`;
    
    // Update pill position to follow pointer
    this.statusPill.style.transform = `translate(${centerX - offset + 15}px, ${centerY - offset + 15}px)`;

    // Wait for transition
    await new Promise(r => setTimeout(r, 450));
  }

  async click(el, label = 'Clicking...') {
    await this.moveTo(el, label);

    // 1. Ripple animation
    const rect = el.getBoundingClientRect();
    const ripple = document.createElement('div');
    ripple.className = 'ripple';
    ripple.style.left = `${rect.left + rect.width / 2}px`;
    ripple.style.top = `${rect.top + rect.height / 2}px`;
    ripple.style.width = `${Math.max(rect.width, rect.height)}px`;
    ripple.style.height = `${Math.max(rect.width, rect.height)}px`;
    ripple.style.marginLeft = `-${Math.max(rect.width, rect.height) / 2}px`;
    ripple.style.marginTop = `-${Math.max(rect.width, rect.height) / 2}px`;
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 400);

    // 2. Brief outline
    const originalOutline = el.style.outline;
    const originalTransition = el.style.transition;
    el.style.outline = '2px solid #007bff';
    el.style.transition = 'outline 0.1s';
    
    // 3. Trigger click
    el.click();

    await new Promise(r => setTimeout(r, 300));
    el.style.outline = originalOutline;
    el.style.transition = originalTransition;
    
    this._updateStatus('');
  }

  async type(el, text) {
    await this.moveTo(el, 'Typing...');
    el.focus();

    const isInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (!isInput) return;

    // Get native setter to bypass React/Vue reactivity
    const prototype = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');

    for (const char of text) {
      // Accumulate current value
      const currentValue = el.value;
      const newValue = currentValue + char;
      
      // Set via native setter
      descriptor.set.call(el, newValue);
      
      // Dispatch events
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      
      await new Promise(r => setTimeout(r, 35));
    }

    this._updateStatus('');
  }

  async scroll(direction) {
    const amount = window.innerHeight * 0.7;
    const step = direction === 'down' ? amount : -amount;
    
    this._updateStatus(direction === 'down' ? 'Scrolling down...' : 'Scrolling up...');
    
    window.scrollBy({
      top: step,
      behavior: 'smooth'
    });

    await new Promise(r => setTimeout(r, 800));
    this._updateStatus('');
  }
}

window.agentCursor = new AgentCursor();
