# Project Description: Vision-Free Browser Agent

## Overview
The Vision-Free Browser Agent is a specialized Chrome extension designed to bring autonomous agentic capabilities to the web browser. Unlike visual agents that rely on screenshots, this agent operates purely through the DOM structure, making it significantly faster, more privacy-focused, and extremely token-efficient.

## Core Philosophy
The agent operates on a "Observe -> Plan -> Act" loop:
1. **Observe**: It scans the active tab to create a text-based "snapshot" of all interactive elements (buttons, links, inputs, etc.).
2. **Plan**: It sends this snapshot and the user's goal to a Large Language Model (LLM) to decide the next logical step.
3. **Act**: It executes the decision (click, type, scroll, or navigate) using a high-fidelity virtual cursor that provides visual feedback.

## Technical Stack
- **Manifest V3**: Utilizing modern Chrome extension standards.
- **Vanilla Web Technologies**: No heavy frameworks (React/Vue) were used to ensure the extension is lightweight and fast.
- **Dual-Mode LLM Support**:
  - **Local Mode (Ollama)**: For users who prioritize privacy and want to run everything on their own hardware.
  - **Cloud Mode (OpenCode)**: For users who need the reasoning power of massive cloud-hosted models.

## Target Use Cases
- **Web Automation**: Performing repetitive tasks like form filling or data extraction.
- **Autonomous Browsing**: Navating through complex web workflows based on high-level instructions.
- **Testing**: Automating UI interactions for web application testing.
