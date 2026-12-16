# Privacy Policy — Not Simple MCP

**Effective Date:** 2026-12-15

**Not Simple MCP** is a local-first Chrome browser automation, DevTools debugging, and user-script orchestration extension designed to connect your own browser session exclusively to local Model Context Protocol (MCP) tools running on your machine (`127.0.0.1`).

## 1. Data Collection & Transmission
- **Zero Telemetry / Zero Analytics:** Not Simple MCP does **not** collect telemetry, usage analytics, crash reports, advertising identifiers, or browsing history on any external server.
- **Strictly Local Loopback Communication:** The extension communicates exclusively over localhost loopback (`ws://127.0.0.1:18991` and `http://127.0.0.1:18991` / `/mcp`) with the local MCP Hub running on your computer, protected against Cross-Site WebSocket Hijacking (CSWSH) and DNS rebinding via strict `Origin`, `Host`, and local pairing-token checks.
- **No Remote Code:** All extension code is packaged locally inside the extension bundle in full compliance with Chrome Web Store Manifest V3 policies. User-defined site scripts run strictly locally on your device via Chrome's official `chrome.userScripts` API.

## 2. Optional User-Configured Gemini Fallback
- If and only if **you** explicitly set a `GEMINI_API_KEY` (or `GOOGLE_API_KEY` / `NSM_LLM_API_KEY`) environment variable in your local MCP server environment and invoke `find` with `useLlmFallback: true`, your local MCP server may send a redacted accessibility tree snippet to Google's official Gemini API (`generativelanguage.googleapis.com`). Without that key, zero external network requests are ever made by the MCP server.

## 3. Local On-Device Storage
All settings and user artifacts remain strictly on your device and can be edited or deleted at any time in Options Studio:
- **`chrome.storage.local`**: Security preset & policy (`nsmSecuritySettings`), UI language & sound preferences (`nsmUiLang`, `nsmSoundSettings`), tab-group lifecycle settings (`nsmLifecycleSettings`), local bridge endpoint/identity/token (`nsmBridgeUrl`, `nsmBridgeToken`, `nsmBrowserId`, `nsmBrowserLabel`), user-created site scripts & `GM_*` key-value data (`nsmUserscripts`, `nsmUserscriptValues`), user-recorded workflows & local schedules (`nsmWorkflows`, `nsmWorkflowSchedules`), temporary GIF preview blobs (`nsmGif_*`, deleted after viewing), and the local Audit Log (`nsmAuditLog`, capped at 500 entries).
- **`chrome.storage.session`**: Ephemeral tab-group session mapping (`nsmSessions`, `sessionOpenedTab.*`) cleared automatically when Chrome closes.

## 4. Built-In Secret Redaction & Exfiltration Guards
- Sensitive form fields (`type="password"`, credit-card autocomplete fields, API key/token inputs) are redacted as `[REDACTED]` before accessibility snapshots or React/Vue prop inspections leave the page, and are skipped by the Workflow Recorder.
- `form-send-guard.js` tracks sensitive values strictly in ephemeral page memory (never persisted or transmitted) to block prompt-injection attempts that try to exfiltrate secrets via cross-origin URL query parameters or fragments (including URL-encoded and Base64-encoded variants).
- Cookies and `localStorage` keys matching secret/token patterns are redacted by default unless explicitly requested and approved by you.
- Banking, webmail, password-manager, Chrome Web Store account, and `chrome://` URLs are blocked by default.
