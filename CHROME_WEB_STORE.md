# Chrome Web Store Submission & Review Guide — Not Simple MCP v3.0.0

## Single-Purpose Statement
**Not Simple MCP** is a local Model Context Protocol (MCP) developer testing and browser automation tool that isolates AI-assisted QA sessions into color-coded Chrome Tab Groups, inspects DOM/CSS/React/network/performance/memory telemetry via Chrome DevTools Protocol, persists developer QA automation scripts & CSS overrides across page reloads via `chrome.userScripts`, and enforces human-in-the-loop security confirmations.

---

## Manifest Compliance Checklist (Manifest V3)
- **`manifest_version`**: `3`
- **`description` length**: `123` characters (strictly within the 132-character Chrome Web Store limit).
- **`content_security_policy.extension_pages`**: `"script-src 'self'; object-src 'self';"` — zero remote scripts, zero remote code hosting, zero `eval` in extension pages.
- **`web_accessible_resources`**: None exposed to `<all_urls>` (prevents cross-site extension fingerprinting).
- **Dynamic User Scripts Policy**: User-authored / AI-authored persistent scripts are executed strictly through Chrome's official Manifest V3 `chrome.userScripts` API (requiring the user's explicit Chrome `"Allow User Scripts"` toggle) and respect the extension's domain blocklist (`chrome://`, banking, webmail, password managers).

---

## Permission Justifications (Complete 1-to-1 Match with `manifest.json`)

| Permission | Justification |
| :--- | :--- |
| **`tabs`** | Create and focus tabs inside agent session Tab Groups, query tab titles/URLs/loading states, and coordinate multi-tab QA workflows without disturbing personal tabs. |
| **`tabGroups`** | Isolate each concurrent AI session into its own color-coded Chrome Tab Group with live status indicators (`⌛` running, `🔔` waiting approval, `✅` completed, `📌` pinned). |
| **`debugger`** | Power Chrome DevTools Protocol developer tools: authentic mouse/keyboard dispatch (`Input.*`), console & network waterfall capture (`Network.*`), live API route mocking (`Fetch.*`), CSS cascade inspection (`CSS.*`), non-breaking runtime logpoints (`Debugger.setBreakpointByUrl`), detached DOM trees & live instance counts (`Runtime.queryObjects`), Performance Insights (`Tracing.*`), Virtual WebAuthn passkey testing (`WebAuthn.*`), full-page/transparent-element screenshots, WebM screencasts, and PDF export. |
| **`scripting`** | Inject the Shadow-DOM-piercing Accessibility Tree `[ref_N]` indexer, framework source-location inspector, visual element/region picker, multi-sticker feedback pins, Custom CSS mods (`insertCSS`), DOM-to-Markdown extractor, and the dots over open password, card and code fields while a picture is taken, on user-authorized pages. |
| **`userScripts`** | Official Manifest V3 API (`chrome.userScripts.register`) used strictly for the extension's core developer/MCP automation purpose: persisting local developer & MCP-authored QA test fixtures, DOM assertions, and `// ==UserScript==` (`.user.js` / `GM_*` API) automation scripts across page reloads without fetching any remote code. Gated behind Chrome's built-in `"Allow User Scripts"` toggle and the extension's sensitive-domain blocklist. |
| **`activeTab`** | Enables user-initiated toolbar, context-menu, and keyboard-shortcut actions (`Test Cursor`, `Pick Element`, `Pin Visual Feedback Stickers`, `Ctrl+Shift+X` Emergency Stop) on the active tab. `Ctrl+Shift+Y` opens the side panel. |
| **`storage`** | Persist security presets (`smart_guard` / `strict_ask` / `autopilot`), domain allowlists/blocklists, userscripts (`nsmUserscripts`), recorded workflows (`nsmWorkflows`), the key of the paired local hub, and the local Audit Log strictly on-device. Reads `storage.managed`, where an administrator can lock settings on their strict side (`managed-schema.json`). |
| **`alarms`** | Maintain WebSocket bridge health (`nsm-ws-watchdog`), sweep idle auto-lifecycle tab groups (`tab-group-idle-sweep`), and trigger user-scheduled workflow macros (`nsm-wf-sched:*`). |
| **`offscreen`** | Host Web Audio notification chimes, HTML5 `<canvas>` animated GIF encoding (`gif.js`), and `<canvas>` + `MediaRecorder` WebM screencast encoding (`offscreen.html`). |
| **`webNavigation`** | Automatically adopt child popups and `target="_blank"` tabs opened from an agent tab back into the same isolated session Tab Group, and cancel a password form (`protected_input`) when the page it was opened for changes. |
| **`notifications`** | Display OS notifications when an agent requests human confirmation (`smart_guard` / `strict_ask`), waits for the user or ends its session (these two can be turned off), or when a `GM_notification` userscript helper runs. |
| **`downloads`** | Track files downloaded during automated QA test runs and power explicit, user-approved download verification (`chrome_context.search_downloads`). |
| **`bookmarks` / `history`** | Power explicit, user-approved workspace lookup actions in `chrome_context` (`search_bookmarks`, `add_bookmark`, `delete_bookmark`, `search_history`), reads gated behind `confirmWorkspaceRead` by default, changes always with a question of their own except in Autopilot. |
| **`cookies`** | Power `storage_manager` cookie inspection/state export for authenticated QA testing, gated behind `confirmStorageAccess` with secret-value redaction by default. |
| **`sidePanel`** | Render the live Multi-Agent Mission Control dashboard, Approval Queue, Visual Feedback Sticker launcher, Userscript quick toggles, Workflow Recorder, and Audit Log alongside tabs. |
| **`contextMenus`** | Add right-click page actions (`Pick an element for the agent`, `Capture an area for the agent`, `Pin feedback notes`) for fast human-in-the-loop targeting. |
| **`declarativeNetRequestWithHostAccess`** | Temporarily relax `Cross-Origin-Opener-Policy` headers via session-scoped DNR rules only when `navigate` is explicitly invoked with `relaxCoop: true` during OAuth/SSO popup testing. |
| **`host_permissions: ["<all_urls>"]`** | Required because developer QA, accessibility/performance audits, DOM inspection, and user-created userscripts operate across arbitrary localhost ports, staging domains, and public websites chosen by the user (while enforcing a built-in sensitive-domain blocklist). |
| **`optional_permissions: ["management"]`** | Requested **only on explicit user click** in Options Studio (*Enable Dev Extension Management*) so extension developers can list/reload unpacked Chrome extensions under test via `chrome_context`. Never requested at install time. |
| **`optional_permissions: ["nativeMessaging"]`** | Requested **only when the user turns on** *Start the hub from Chrome* in Settings → Hub, and given back when it is turned off. Lets the extension start the user's own local hub through a host that `setup --native-host` registered. Without it the extension uses the loopback WebSocket. |
| **`devtools_page: "devtools.html"`** | Zero-permission DevTools Elements selection bridge allowing `inspect_element({ fromDevTools: true })` to inspect whichever DOM node (`$0`) the developer clicked in Chrome DevTools (`F12`). |

---

## Reviewer Testing Notes (Under 2 Minutes — Zero External Setup Required)
1. Install `not-simple-mcp-cws-extension.zip` in Chrome (`chrome://extensions`).
2. Click the **Not Simple MCP** toolbar icon:
   - Choose another **language** at the bottom and try the **Sound** switch.
   - Click **New group** to see a Tab Group created, then **Test cursor** on any regular page (`https://example.com`) to see the agent cursor overlay.
   - Open the **side panel** (header icon or `Ctrl+Shift+Y`) and try **Pick element**, **Pin notes**, script switches and **Record flow**.
   - Open **Settings** (gear icon) → **Scripts** and create a CSS or JS rule (JS needs *"Allow User Scripts"* in the extension's Details page; CSS works at once).
3. *(Optional full MCP test)* Needs Node.js 18 or newer. Click the toolbar icon and copy the setup prompt: it contains a one-time code. Run `npx -y not-simple-mcp@latest setup --pair <code>`, which pairs the browser with the local hub and adds the server to the MCP clients found on the computer. Then run `npx -y not-simple-mcp@latest call tabs_context_mcp '{"createIfEmpty":true}'` (in PowerShell 5.1 or cmd.exe put the arguments into a file and pass `--args-file <file>`): an agent Tab Group appears. No external account, cloud login or API key is required, and nothing leaves the machine.
