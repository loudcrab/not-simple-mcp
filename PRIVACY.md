# Privacy Policy — Not Simple MCP

**Effective Date:** 2026-12-15

**Not Simple MCP** is a local-first Chrome browser automation, DevTools debugging, and user-script orchestration extension designed to connect your own browser session exclusively to local Model Context Protocol (MCP) tools running on your machine (`127.0.0.1`).

## 1. Data Collection & Transmission
- **Zero Telemetry / Zero Analytics:** Not Simple MCP does **not** collect telemetry, usage analytics, crash reports, advertising identifiers, or browsing history on any external server.
- **Strictly Local Loopback Communication:** The extension communicates exclusively over localhost loopback (`ws://127.0.0.1:18991` and `http://127.0.0.1:18991` / `/mcp`) with the local MCP Hub running on your computer, protected against Cross-Site WebSocket Hijacking (CSWSH) and DNS rebinding via strict `Origin` and `Host` checks. The hub and the extension are paired once with a one-time code. After that each side proves on every connection that it holds the shared key, without sending it.
- **Limit of this protection:** The keys are files in your user profile (`~/.not-simple-mcp`), open only to your user account and, on Windows, to SYSTEM and Administrators. Web pages and other users cannot read them. A program that runs under your own account can, and could then control the browser as an agent does.
- **What reaches your AI agent:** When an AI agent you connected to the local hub calls a tool, the page content, screenshots or other results of that call go from the extension to the hub and then to that agent. The extension and the hub send nothing anywhere else. What the agent does with the results (for example, sending them to its own AI provider) is governed by that agent and its provider.
- **No Remote Code:** All extension code is packaged locally inside the extension bundle in full compliance with Chrome Web Store Manifest V3 policies. User-defined site scripts run strictly locally on your device via Chrome's official `chrome.userScripts` API.

## 2. Local On-Device Storage
All settings and user artifacts remain strictly on your device. What the extension stores can be edited or deleted at any time in Options Studio:
- **`chrome.storage.local`**: Security preset & policy (`nsmSecuritySettings`), UI language & sound preferences (`nsmUiLang`, `nsmSoundSettings`), tab-group lifecycle settings (`nsmLifecycleSettings`), address of the local hub, identity of this browser and its pairing key, user-created site scripts & `GM_*` key-value data (`nsmUserscripts`, `nsmUserscriptValues`), user-recorded workflows & local schedules (`nsmWorkflows`, `nsmWorkflowSchedules`), temporary GIF preview blobs (`nsmGif_*`, deleted after viewing), and the local Audit Log (`nsmAuditLog`, capped at 500 entries).
- **`chrome.storage.session`**: Ephemeral tab-group session mapping (`nsmSessions`, `sessionOpenedTab.*`) cleared automatically when Chrome closes.
- **`~/.not-simple-mcp` on your disk (written by the hub, not by the extension)**: the hub key and, for each paired browser, its key, name and extension id. Files that a tool saves go where the agent's `savePath` says.

## 3. Built-In Secret Redaction & Exfiltration Guards
- Sensitive form fields (`type="password"`, credit-card autocomplete fields, API key/token inputs) are redacted as `[REDACTED]` before accessibility snapshots or React/Vue prop inspections leave the page, and are skipped by the Workflow Recorder.
- `form-send-guard.js` runs only on pages where an agent clicks, types or runs a script. It keeps sensitive values strictly in ephemeral memory of that page (never persisted or transmitted), out of reach of the page's own scripts, to stop addresses that carry a password, or to another site any secret typed on the page, in their query or fragment (including URL-encoded and Base64-encoded variants).
- Cookies and `localStorage` keys matching secret/token patterns are redacted by default unless explicitly requested and approved by you.
- Banking, webmail, password-manager, Chrome Web Store account, and `chrome://` URLs are blocked by default.
