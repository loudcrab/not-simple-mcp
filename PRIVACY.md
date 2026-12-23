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
- **`chrome.storage.session`**: Ephemeral tab-group session mapping (`nsmSessions`, `sessionOpenedTab.*`), the permissions you gave for a session or an hour (`nsmGrants`), and which open pages hold a value you typed for an agent or ran code of an agent (`nsmPageMarks`: numbers of tabs and documents and site addresses, never the value), cleared automatically when Chrome closes.
- **`chrome.storage.managed`** (read-only): rules an administrator of your computer or organisation set for this extension. They can only make your settings stricter; Settings shows what is locked.
- **`~/.not-simple-mcp` on your disk (written by the hub, not by the extension)**: the hub key and, for each paired browser, its key, name and extension id. Files that a tool saves go where the agent's `savePath` says.

## 3. Built-In Secret Redaction & Exfiltration Guards
- Sensitive form fields (`type="password"`, credit-card autocomplete fields, API key/token inputs) and any text the page draws as dots with a style or a font are replaced with `[REDACTED]` in every tool that reads the page: accessibility snapshots, page text and Markdown, search, element and React/Vue prop inspection, audits, and permission questions. The Workflow Recorder skips such fields.
- **Passwords and codes you type for an agent (`protected_input`):** a separate window shows the real address of the site and which agent asks. The window writes what you type straight into that field of that page. The value is not in the answer to the agent, in messages to the hub, in logs, traces, recordings or storage. If the page, the site or the field changes before you finish, nothing is filled in.
  - While that page is open, tools that run the agent's code or read raw data (scripts, page tools, logpoints, network mocks, cookies, storage, heap, performance) do not work on that site. Its requests are logged without path, headers and bodies, its console and dialogs without text, and every answer of the page is checked for the value first. The field shows dots in pictures.
  - The site itself gets the value, as at any sign-in. It can store it or show it on a later page, and an agent can read that page. If the page repeats the value as visible text, that text is in screenshots. Values of up to 3 characters are hidden in fields only.
- **What an agent can still read:** the replacement covers the tools that return page text, not everything an agent can do.
  - `javascript_tool`, userscripts, logpoints and init scripts are the agent's own code in the page and can read any field. They ask for your permission by default.
  - Screenshots, PDFs, GIFs and screen recordings show the page as you see it. Dots stay dots, but a card number, a code or a password you made visible is in the picture.
  - A value that the page sends or stores is in network requests and bodies, the console, cookies and web storage. Network bodies, cookies and storage ask for your permission by default.
- `form-send-guard.js` tracks sensitive values strictly in ephemeral page memory (never persisted or transmitted) to block prompt-injection attempts that try to exfiltrate secrets via cross-origin URL query parameters or fragments (including URL-encoded and Base64-encoded variants).
- Cookies and `localStorage` keys matching secret/token patterns are redacted by default unless explicitly requested and approved by you.
- Banking, webmail, password-manager, Chrome Web Store account, and `chrome://` URLs are blocked by default.
