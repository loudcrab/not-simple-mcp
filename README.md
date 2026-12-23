# ⚡ Not Simple MCP v2.4 — Browser Agent, DevTools & Userscripts Orchestrator

A local Model Context Protocol (MCP) DevTools & browser automation orchestrator for your real Google Chrome (**47 tools**, **Stdio + Streamable HTTP `/mcp`**), combining isolated multi-agent Chrome Tab Groups, deep Chrome DevTools Protocol telemetry, React/Vue/Svelte component & CSS cascade inspection, a built-in **Persistent `.user.js` Automation & QA Userscripts Studio** (`chrome.userScripts` + `GM_*` API), visual feedback stickers, Playwright `.spec.ts` codegen, and human-in-the-loop security guards inside an **Obsidian Craft** Manifest V3 extension (**EN / RU**).

---

## 🚀 What's New in v2.3 (47 Tools)

1. **Persistent `.user.js` Automation & QA Userscripts Engine (`userscript_manager` + Options Studio + Side Panel)**
   - Persistent `// ==UserScript==` scripts via MV3 `chrome.userScripts` (`USER_SCRIPT` / `MAIN` worlds, `document_start` / `document_end` / `document_idle`) with `GM_addStyle`, `GM_getValue`/`GM_setValue`, `GM_deleteValue`, `GM_listValues`, `GM_xmlhttpRequest` (domain-guarded), `GM_notification`, `GM_setClipboard`, and `.user.js` import/export.
   - Instant **Custom CSS** (`chrome.scripting.insertCSS`) and **Declarative DOM/Storage rules** (`hide`, `remove`, `click`, `fill`, `setText`, `setAttr`, `setStorage`) + one-click Side Panel ON/OFF toggles.
2. **React 16–19 / Vue / Svelte Source Inspector, F12 `$0` Bridge & Full CSS Cascade (`inspect_element`)**
   - Extracts exact component `fileName:lineNumber:columnNumber`, component hierarchy, sanitized props & MobX store state, DevTools `$0` selection (`fromDevTools: true`), and full CDP `CSS.getMatchedStylesForNode` cascade (`[overloaded]` overridden properties, `@media`/`@layer`, and resolved `var(--token)` values).
3. **Multi-Sticker Visual Feedback Pins & Animation Freeze (`page_annotate`)**
   - Pin numbered visual notes directly onto live DOM elements (`start_stickers`, `list_stickers`, `resolve_sticker`, `clear_stickers`) and freeze CSS animations/transitions/videos (`freeze_animations`) for deterministic visual diffs.
4. **Live Runtime Logpoints (`set_logpoints`)**
   - Inject non-breaking `[NSM Logpoint]` expressions into live JS bundles via CDP `Debugger.setBreakpointByUrl` without reloading or editing source files.
5. **Incremental DOM Snapshot Diffing (`read_page({ diff: true })` & `includeSnapshot`)**
   - Cuts context token usage by 80–90% after clicks/inputs by returning only `added`, `removed`, and `changed` `[ref_N]` nodes; attach snapshots inline on `computer`, `form_input`, and `smart_act`.
6. **Single-Call Form Batching, `start_ref -> ref` Drag & Occlusion Hit-Testing (`form_input`, `computer`)**
   - Fill an entire form (`fields[]` + `submitRef`/`submitKey`) in one tool call; drag between `[ref_N]` elements (`start_ref` -> `ref`); detect modals/sticky headers intercepting clicks (`occlusionWarning` via `elementsFromPoint`).
7. **Pre-Hydration `initScript`, Hard Cache Reload & W3C `traceparent` Correlation (`navigate`, `network_intercept`)**
   - Persistent `Page.addScriptToEvaluateOnNewDocument` (`initScript`), hard `ignoreCache: true` reload, and extra HTTP headers with automatic `traceparent` distributed tracing (`set_extra_headers`).
8. **Detached DOM Leak Hunt & Live Instance Counter (`memory_diagnostics`)**
   - Collect garbage, compare heap and DOM counters, count live constructor/prototype instances, and list DOM trees that left the page but are still held by its scripts (`Runtime.queryObjects`). Retaining paths need the V8 heap profiler, which Chrome does not open to extensions.
9. **Transparent Element Cutouts & WebM Video Screencast (`capture_page`)**
   - Crop single DOM elements with alpha transparency (`mode: "element"`, `omitBackground: true`, `isolateElement: true`) and record smooth `.webm` video screencasts (`screencast_start` / `screencast_stop`).
10. **Actionable CWV Performance Insights & Preserve-Log Control (`performance_audit`, `wipe_logs`)**
    - Extracts LCP culprit & phase breakdown, CLS shifting elements, Long Animation Frames / Long Tasks, render-blocking assets, and custom `performance.measure` timings; `wipe_logs` resets telemetry and toggles `preserveLog` across SSO redirects.
11. **Virtual WebAuthn / Passkey Authenticator (`configure_webauthn`) & Extension Reload (`chrome_context`)**
    - Headless passkey registration/sign-in testing via CDP `WebAuthn.*`, plus `chrome_context` `reload_extension` / `list_extensions`.
12. **Playwright `.spec.ts` Codegen (`workflow_recorder`), Streamable HTTP `/mcp` & `nsm-cli.mjs doctor`**
    - Export recorded human workflows straight to `@playwright/test` TypeScript specs (`export_playwright`), connect HTTP MCP clients directly to `http://127.0.0.1:18991/mcp`, and run full diagnostics with `nsm-cli.mjs doctor`.

---

## 📖 Documentation
- **[Installation & Multi-Client Setup](./INSTALL.md)**
- **[Agent Onboarding Prompt (47 Tools)](./AGENT_PROMPT.md)**
- **[Privacy Policy](./PRIVACY.md)**
- **[Chrome Web Store Submission Guide](./CHROME_WEB_STORE.md)**
- **[Skill Definition](./skill/not-simple-mcp/SKILL.md)**

## Quick start with npm

1. Add the hub to your MCP client (Claude Code, Cursor, Codex or any stdio MCP client):
   ```json
   { "mcpServers": { "not-simple-mcp": { "command": "npx", "args": ["-y", "not-simple-mcp@2.4.0"] } } }
   ```
2. Install the extension: download `not-simple-mcp-cws-extension.zip` from the [latest release](https://github.com/loudcrab/not-simple-mcp/releases/latest), unzip it and load the folder in `chrome://extensions/` with **Developer mode** on.
3. Ask your agent to call `tabs_context_mcp`.

## ⚡ Quick Start (Windows)
Run `install.cmd` (or `powershell -ExecutionPolicy Bypass -File .\install.ps1`), load the `extension/` folder in `chrome://extensions/` with **Developer mode** enabled, and toggle **"Allow User Scripts"** in the extension's Details page.
