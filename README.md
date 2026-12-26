# ⚡ Not Simple MCP v3.0 — Browser Agent, DevTools & Userscripts Orchestrator

A local Model Context Protocol (MCP) DevTools & browser automation orchestrator for your real Google Chrome (**48 tools**, **Stdio + Streamable HTTP `/mcp`**), combining isolated multi-agent Chrome Tab Groups, deep Chrome DevTools Protocol telemetry, React/Vue/Svelte component & CSS cascade inspection, a built-in **Persistent `.user.js` Automation & QA Userscripts Studio** (`chrome.userScripts` + `GM_*` API), visual feedback stickers, Playwright `.spec.ts` codegen, and human-in-the-loop security guards inside an **Obsidian Craft** Manifest V3 extension (**12 languages**).

---

## 🚀 Highlights (48 Tools)

1. **Persistent `.user.js` Automation & QA Userscripts Engine (`userscript_manager` + Options Studio + Side Panel)**
   - Persistent `// ==UserScript==` scripts via MV3 `chrome.userScripts` (`USER_SCRIPT` / `MAIN` worlds, `document_start` / `document_end` / `document_idle`) with `GM_addStyle`, `GM_getValue`/`GM_setValue`, `GM_deleteValue`, `GM_listValues`, `GM_xmlhttpRequest` (domain-guarded), `GM_notification`, `GM_setClipboard`, and `.user.js` import/export.
   - Instant **Custom CSS** (`chrome.scripting.insertCSS`) and **Declarative DOM/Storage rules** (`hide`, `remove`, `click`, `fill`, `setText`, `setAttr`, `setStorage`) + one-click Side Panel ON/OFF toggles.
2. **React 16–19 / Vue / Svelte Source Inspector, F12 `$0` Bridge & Full CSS Cascade (`inspect_element`)**
   - Extracts the source file of the component (with line and column when the page has them), component hierarchy, sanitized props & MobX store state, DevTools `$0` selection (`fromDevTools: true`), and full CDP `CSS.getMatchedStylesForNode` cascade (`[overloaded]` overridden properties, `@media`/`@layer`, and resolved `var(--token)` values).
3. **Multi-Sticker Visual Feedback Pins & Animation Freeze (`page_annotate`)**
   - Pin numbered visual notes directly onto live DOM elements (`start_stickers`, `list_stickers`, `resolve_sticker`, `clear_stickers`) and freeze CSS animations/transitions/videos (`freeze_animations`) for deterministic visual diffs.
4. **Live Runtime Logpoints (`set_logpoints`)**
   - Inject non-breaking `[NSM Logpoint]` expressions into live JS bundles via CDP `Debugger.setBreakpointByUrl` without reloading or editing source files.
5. **Incremental DOM Snapshot Diffing (`read_page({ diff: true })` & `includeSnapshot`)**
   - Cuts context token usage by 80–90% after clicks/inputs by returning only `added`, `removed`, and `changed` `[ref_N]` nodes; attach snapshots inline on `computer`, `form_input`, and `smart_act`.
6. **Single-Call Form Batching, `start_ref -> ref` Drag & Occlusion Hit-Testing (`form_input`, `computer`)**
   - Fill an entire form (`fields[]` + `submitRef`/`submitKey`) in one tool call; drag between `[ref_N]` elements (`start_ref` -> `ref`); detect modals/sticky headers intercepting clicks (`occlusionWarning` via `elementsFromPoint`).
7. **Pre-Hydration `initScript`, Hard Cache Reload & W3C `traceparent` Correlation (`navigate`, `network_intercept`)**
   - Persistent `Page.addScriptToEvaluateOnNewDocument` (`initScript`, for the site it was allowed on), hard `ignoreCache: true` reload, and extra HTTP headers with automatic `traceparent` distributed tracing (`set_extra_headers`).
8. **Detached DOM Leak Hunt & Live Instance Counter (`memory_diagnostics`)**
   - Collect garbage, compare heap and DOM counters, count live constructor/prototype instances, and list DOM trees that left the page but are still held by its scripts (`Runtime.queryObjects`). Retaining paths need the V8 heap profiler, which Chrome does not open to extensions.
9. **Transparent Element Cutouts & WebM Video Screencast (`capture_page`)**
   - Crop single DOM elements with alpha transparency (`mode: "element"`, `omitBackground: true`, `isolateElement: true`) and record smooth `.webm` video screencasts (`screencast_start` / `screencast_stop`).
10. **Actionable CWV Performance Insights & Preserve-Log Control (`performance_audit`, `wipe_logs`)**
    - Extracts LCP culprit & phase breakdown, CLS shifting elements, Long Animation Frames / Long Tasks, render-blocking assets, and custom `performance.measure` timings; `wipe_logs` resets telemetry and toggles `preserveLog` across SSO redirects.
11. **Virtual WebAuthn / Passkey Authenticator (`configure_webauthn`) & Extension Reload (`chrome_context`)**
    - Headless passkey registration/sign-in testing via CDP `WebAuthn.*`, plus `chrome_context` `reload_extension` / `list_extensions`.
12. **Playwright `.spec.ts` Codegen (`workflow_recorder`), Streamable HTTP `/mcp` & `doctor`**
    - Export recorded human workflows straight to `@playwright/test` TypeScript specs (`export_playwright`), connect HTTP MCP clients to `http://127.0.0.1:18991/mcp` with the hub key, and check every part with `not-simple-mcp doctor`. A client set up by hand for version 2.4 has to [add this key](./INSTALL.md#streamable-http-and-the-local-api).
13. **Opt-in Code Mode (`--code-mode` / `NSM_CODE_MODE=1`)**
    - Off by default (standard startup keeps all 48 tools unchanged and does not load WASM). When enabled, exposes three tools (`search_tools`, `run_script`, `screenshot`) backed by a QuickJS WASM sandbox where `nsm.<tool>(args)` calls go through the same extension security checks, tab confinement, and approval prompts. Best for MCP clients that eagerly load all 48 tool schemas into the prompt; clients that lazy-load tool schemas on demand see smaller gains. Current benchmarks were measured on Gemini only. See [INSTALL.md](./INSTALL.md#code-mode-optional).

---

## 🧑 What you see and decide

- **Questions of agents** open in a small window of the extension, outside of every page. The panel in the page only points to it: there you can refuse or bring the window to the front. Allow once, for one hour, for this session, or always on this site. Once is one call or one visit to a new site, and a plan opens each of its sites one time. The question shows the whole call, with every word that is to be typed; only what goes into a field for a secret is hidden. A longer answer holds for what the question says: for this button, whichever way the agent presses it, or for any text in this field. Another button, field, picture or file asks again. "Always allow on this site" also adds the site to your allowed sites, for every agent, until you delete the line in the settings. Closing the window refuses.
- **Risky words**: before an agent presses a button or fills a field with a word such as Pay, Send, Delete, Publish or Sign, you are asked. The list covers the twelve languages of the extension. It is a help and not complete, and a page can name its buttons as it likes. Strict Ask asks about every action.
- **Blocked sites** can be whole sites or paths, such as `example.com/admin`. Ports are ignored: a host entry matches every port on that host.
- **Passwords and codes** go from a window of the extension straight into the field of the page (`protected_input`). The agent only learns that the field is filled. What stays readable for an agent is listed in the [Privacy Policy](./PRIVACY.md).
- **Pictures for agents**: a password, a card number or a code that is open in a field is drawn as dots in screenshots, GIFs and PDFs. Screen recordings show it; the limits are in the [Privacy Policy](./PRIVACY.md).
- **Unsaved work**: a tab with unsaved changes is not closed or left by itself. The agent is told to ask you first. That is an instruction and no lock: an agent that is sure can discard the changes without a question of the extension.
- **Notifications** tell you that an agent waits for you or has ended its work. One switch turns both off, and questions still show theirs. A pause of an agent is only shown as idle.
- **Shortcuts**: `Ctrl+Shift+Y` opens the side panel, `Ctrl+Shift+X` stops all agents (on a Mac with `Command`). Change them at `chrome://extensions/shortcuts`.
- **Languages**: English, Russian, German, French, Spanish (Spain and Latin America), Italian, Portuguese (Brazil), Indonesian, Hindi, Japanese and Korean. Agents always read English.
- **Updates**: the extension says when a new version is ready. Your click installs it at once and interrupts agents that work; otherwise Chrome installs it when the extension is idle.
- **Administrators** can lock these settings on their strict side, see [INSTALL.md](./INSTALL.md).

---

## 📖 Documentation
- **[Installation & Multi-Client Setup](./INSTALL.md)**
- **[Agent Onboarding Prompt (48 Tools)](./AGENT_PROMPT.md)**
- **[Privacy Policy](./PRIVACY.md)**
- **[Chrome Web Store Submission Guide](./CHROME_WEB_STORE.md)**
- **[Skill Definition](./skill/not-simple-mcp/SKILL.md)**

## Quick start (Windows, macOS, Linux)

You need Node.js 18 or newer.

1. Install the extension: download `not-simple-mcp-cws-extension.zip` from the [latest release](https://github.com/loudcrab/not-simple-mcp/releases/latest), unzip it and load the folder in `chrome://extensions/` with **Developer mode** on. For `.user.js` scripts also turn on **Allow User Scripts** in the extension's Details.
2. Click the extension's icon, copy the setup prompt and send it to your agent. The agent runs this command, and you can run it yourself:
   ```
   npx -y not-simple-mcp@latest setup --pair <code from the extension>
   ```
   It adds the server and the skill to Claude Code, Codex, Cursor and Gemini if they are here, and pairs the browser with this computer. The code works once and for 15 minutes.
3. Restart the agent and ask it to call `tabs_context_mcp`.

If something does not work, `npx -y not-simple-mcp@latest doctor` checks every part and says what to fix.

From the bundle or a source checkout on Windows, run `install.cmd` instead: it does the same for all agents. Then load `extension/` and pair as above. Details, updates and removal are in [INSTALL.md](./INSTALL.md).
