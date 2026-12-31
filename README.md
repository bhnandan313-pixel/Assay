# Vision-Free Browser Agent

A lightweight, Manifest V3 Chrome Extension that acts as a vision-free browser agent. It uses a local or cloud-based LLM (via Ollama or OpenCode) to perceive the web via text snapshots and interact with the DOM using a visible virtual cursor.

## ✨ Key Features
- **Vision-Free Perception**: Sees the page as a structured text snapshot, reducing token usage and latency.
- **Multi-Provider Support**:
  - **Ollama**: Run entirely locally for privacy and zero cost.
  - **OpenCode**: Connect to high-performance cloud LLMs.
- **Virtual Cursor**: A visible SVG cursor that glides across the page, providing visual feedback for all actions.
- **Robust Interaction**: Supports clicking, typing (with native event dispatching for framework compatibility), and smooth scrolling.
- **Lightweight**: Zero dependencies. Built with vanilla HTML, CSS, and JavaScript.

## 🛠️ Installation

1. Clone this repository:
   ```bash
   git clone https://github.com/bhnandan313-pixel/Assay.git
   ```
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the repository folder.

## 🚀 Quick Start (Local Ollama)

1. **Set CORS for Ollama**:
   Open your terminal and run:
   ```powershell
   $env:OLLAMA_ORIGINS="*"; ollama serve
   ```
2. **Configure Extension**:
   - Open the extension side panel.
   - Ensure Provider is set to `Ollama (Local)`.
   - Set Model (e.g., `qwen2.5:7b`).
   - Set URL to `http://localhost:11434/api/chat`.
3. **Run Agent**:
   - Enter a goal and click **Run Agent**.

## ☁️ Quick Start (OpenCode)

1. **Configure Extension**:
   - Open the extension side panel.
   - Set Provider to `OpenCode`.
   - Enter your **API Key**.
   - Set Base URL to `https://api.opencode.ai/v1`.
   - Set Model (e.g., `gpt-4o`).
2. **Run Agent**:
   - Enter a goal and click **Run Agent**.

## 📋 Requirements
- Google Chrome (Manifest V3 support)
- Ollama (for local mode) or OpenCode API Key (for cloud mode).

## 🧪 Testing Configuration
A `test-config.json` is provided in the repository to help you visualize the configuration needed for both providers.
