---
name: not-simple-mcp
description: >-
  Drive the user's real Google Chrome browser via Not Simple MCP v3.0 (48 tools, Stdio + Streamable HTTP /mcp): isolated multi-agent Tab Groups (auto/ephemeral/keep), persistent .user.js / GM_* QA & Automation Userscripts and Custom CSS/DOM rules (userscript_manager), React 16-19/Vue/Svelte component source file + full CSS Cascade + F12 $0 inspector (inspect_element), multi-sticker visual feedback pins & animation freeze (page_annotate), non-breaking runtime CDP logpoints (set_logpoints), incremental DOM snapshot diffs (read_page diff:true), single-call batch form fill & ref-to-ref drag with occlusion hit-testing (form_input, computer), pre-hydration initScript + ignoreCache + W3C traceparent headers (navigate, network_intercept), detached DOM + live instance counts (memory_diagnostics), transparent element PNG cutouts & WebM video screencasts (capture_page), actionable CWV Performance Insights & preserve-log reset (performance_audit, wipe_logs), Virtual WebAuthn passkey testing (configure_webauthn), Playwright .spec.ts codegen (workflow_recorder), user-shared tabs (request_user_tab), element/region picker (pick_from_page), Shadow DOM [ref_N] tree, WebMCP (execute_page_tool), multi-browser routing (browser_targets), turbo 11-engine search, and GIF recording. ALWAYS use this skill whenever any task involves using a browser, web search in browser, opening a URL, testing UI, creating site userscripts, auditing a page, or taking screenshots/videos/GIFs in Chrome.
---

# Not Simple MCP v3.0 — Real Chrome Browser Orchestrator (48 Tools)

> **MANDATORY RULE**: Always automate **only the user's real running Google Chrome browser** via the **Not Simple MCP** extension.
> **STRICTLY FORBIDDEN**: Never launch separate `chrome.exe` instances with temporary `--user-data-dir` profiles or headless browsers (Playwright, Puppeteer, Browserbase) instead of the user's real Chrome, unless the user explicitly asks for them.

---

## 1. Connection, Streamable HTTP `/mcp`, Multi-Browser Routing & CLI Doctor

1. **Via the `not-simple-mcp` MCP server** (stdio). This is the usual way: if its tools are in your list, use them. When started with `--code-mode` (or `NSM_CODE_MODE=1`), the server exposes `search_tools`, `run_script`, and `screenshot` instead of the full 48-tool list (useful when a client eagerly loads all schemas; benchmarks were measured on Gemini only).
2. **Via the command line** [`nsm-cli.mjs`](./scripts/nsm-cli.mjs), in the `scripts` folder next to this file:
   ```powershell
   node <this folder>/scripts/nsm-cli.mjs doctor
   node <this folder>/scripts/nsm-cli.mjs status
   node <this folder>/scripts/nsm-cli.mjs call web_search '{"query":"react 19 compiler","engine":"duckduckgo","openTopN":3}' --session research
   node <this folder>/scripts/nsm-cli.mjs call userscript_manager '{"action":"list"}'
   node <this folder>/scripts/nsm-cli.mjs call workflow_recorder '{"action":"export_playwright","name":"checkout"}' --save ./e2e/checkout.spec.ts
   ```
   - It uses the hub that is running on `127.0.0.1:18991`. Without one, the command is the hub until it ends and waits a few seconds for the browser. For many calls, keep `nsm-cli.mjs --hub-only` running as a background task of your own and stop it when you are done.
   - Where the shell spoils quotes in JSON (PowerShell 5.1, cmd.exe), write the arguments to a file and pass `--args-file <file>`.
   - **Streamable HTTP** `http://127.0.0.1:18991/mcp` needs `Authorization: Bearer <first line of ~/.not-simple-mcp/hub-key>`. Never print this key.
   - **Not paired or not connected?** Run `doctor` and tell the user what it says. Pairing needs a one-time code from the user's extension: `nsm-cli.mjs setup --pair <code>`.
3. **Multi-Browser Routing (`browser_targets` & `--browser`)**:
   - Connect multiple Chrome/Edge/Brave profiles simultaneously to `:18991` and route via `browser_targets` (`list` | `select` | `rename`) or `browserId`.

---

## 2. Parallel Agents, Tab Group Lifecycles & User-Shared Tabs

- Give every concurrent agent a distinct `--session <id>` (`lifecycle`: `"ephemeral"` auto-closes temp tabs, `"keep"` pins with `📌`, `"auto"` collapses idle groups).
- When the work is done, call **`tabs_manage_mcp`** `{"action":"complete"}`: the group gets `✅` and the person is told that you finished. A pause in calls only makes the group idle.
- Call **`request_user_tab`** (`{"hint":"Inspect open dashboard"}`) to request access to an already-open personal tab outside your Tab Group (`shared: true`, protected from auto-close).
- A tab with unsaved changes is not closed: the answer names it. Ask the user before you discard them (`navigate` with `force: true`, then close again).
- Call **`update_plan`** (`{"domains":[...],"approach":"..."}`) upfront for multi-domain flows.

---

## 3. Core v3.0 Workflows (48 Tools)

### A. Persistent `.user.js` / `GM_*` Automation & QA Userscripts (`userscript_manager`)
Use **`userscript_manager`** whenever the user wants persistent site modifications, UI tweaks, custom themes/CSS, auto-fill/auto-click helpers, or reusable browser automations that run automatically on future visits:
- **Actions**: `check_api`, `list` (pass `url` to filter scripts matching a page), `get`, `create`, `update`, `toggle` (instant ON/OFF, also toggleable by the user in Side Panel & Options Studio!), `delete`, `run_now` (immediate injection on `tabId`), `export_userjs` (exports standard `.user.js`, supports `savePath`).
- **3 Combinable Mod Layers**:
  1. **`js`**: Full JavaScript or `// ==UserScript==` source registered via MV3 `chrome.userScripts` (`runAt`: `"document_start" | "document_end" | "document_idle"`, `world`: `"USER_SCRIPT" | "MAIN"`) with built-in `GM_addStyle`, `GM_getValue`, `GM_setValue`, `GM_deleteValue`, `GM_listValues`, `GM_xmlhttpRequest` (domain-guarded), `GM_notification`, and `GM_setClipboard`. *(Note: if `check_api` reports `userScriptsApiAvailable: false`, remind the user to enable **"Allow User Scripts"** in `chrome://extensions` → Not Simple MCP → Details).*
  2. **`css`**: Persistent Custom CSS injected via `chrome.scripting.insertCSS` (works immediately even without `"Allow User Scripts"`).
  3. **`rules`**: Declarative DOM/Storage mods (`hide`, `remove`, `click`, `fill`, `setText`, `setAttr`, `setStorage` with `persist: true` SPA `MutationObserver`).

### B. React/Vue/Svelte Source Inspector, F12 `$0`, CSS Cascade & Visual Feedback Stickers
- **`inspect_element`**:
  - Returns **`framework`** metadata (`React` 16–19 Fiber: `source` is `file:line:column`, or only the file, or `null`, and then `sourceNote` says why; component hierarchy, sanitized props & MobX observables; `Vue` 3/2 `__file`; `Svelte` `__svelte_meta`).
  - Pass **`fromDevTools: true`** to inspect whichever element (`$0`) the user currently has selected in Chrome DevTools (`F12` → Elements).
  - Returns **`cssCascade`** via CDP `CSS.getMatchedStylesForNode` (inline styles, matched selector rules, `[overloaded]` crossed-out properties, `@media`/`@layer`, and resolved `var(--token)` values).
- **`page_annotate`**:
  - **`start_stickers`** (`prompt`, `freezeAnimations`, `waitForDone`) launches interactive visual feedback mode so the user can pin multiple numbered notes onto UI elements; manage with `list_stickers`, `resolve_sticker`, `clear_stickers`.
  - **`freeze_animations` / `unfreeze_animations`** pauses CSS animations, transitions, and videos for zero-flake visual regression checks.

### C. Incremental DOM Diffs, Fast Batch Forms, Ref Drag & Occlusion Hit-Testing
- **`read_page`**: Pierces open Shadow DOM + `<slot>`, and closed roots of custom elements the page has defined. A closed root of anything else (a plain `div`, a panel of another extension) is not read or pressed: look at a screenshot instead. Pass **`diff: true`** after interactions to receive compact `added` / `removed` / `changed` `[ref_N]` deltas (~85% fewer tokens).
- **`form_input`**: Fill single controls (`ref` or `selector`) OR an entire form in one call via **`fields: [{ ref, value }, ...]`** + **`submitRef` / `submitKey: "Enter"`** + **`includeSnapshot: "diff"`**.
- **`computer`**: Supports **`start_ref` -> `ref`** drag-and-drop (`left_click_drag`), **`includeSnapshot`**, `noFocusWarning` on `type`, **`long_press`** (`duration` in seconds, 1 by default, up to 10), and automatic Shadow-piercing **occlusion hit-testing** (`occlusionWarning` when a modal, backdrop, or sticky header covers the click target).
- **Screenshots and coordinates**: every picture comes with **`cssPerPixel`**, and a large page is shown smaller than it is. Send that number back with each `coordinate`, `start_coordinate` and `region` you read from a screenshot (`cssPerPixel: 1` with CSS pixels: boxes of `read_page`, `x` and `y` in results). Small text: `computer` with `action: "zoom"` and a `region`. A picture saved with `savePath` keeps its full size. In every tool with `savePath`, a file that exists is replaced only with `overwrite: true`.
- **Secrets in pictures**: a password, a card number or a code that is open in a field is drawn as dots, and `note` in the answer says so. The dots are not the value. When the dots cannot be drawn there is no picture, and the error says why: take it again, and do not get the value another way.
- **`[REDACTED]`** stands for the value of a field, header, parameter, cookie, storage key or prop whose name or label says password, code, card number, token or key. The label of such a field stays readable, so you can tell which one to fill. Do not get the value another way; yes, no and numbers of tokens are shown.
- **`protected_input`** (`tabId`, `ref` or `selector`): never ask the user to send a password or a code in the chat. This opens a window of the extension where they type it, and the value goes straight into the field: you only learn that it is filled, then press the sign-in button yourself. Do not run `javascript_tool`, userscripts, logpoints, mocks or an `initScript` on that page before (reload it if you did). While the page is open, those tools and raw data (cookies, storage, heap, request bodies) are closed for that site.
- **`navigate`**: Without `tabId` it opens the address in the only tab of your session or in a new one, and names the tab. Supports **`initScript`** (`Page.addScriptToEvaluateOnNewDocument` before app hydration, on that site only), `clearInitScripts`, **`ignoreCache: true`** hard reload, and `relaxCoop: true`.

### D. Runtime Logpoints, Preserve-Log, Memory Leaks, CWV Insights, Video & WebAuthn
- **`set_logpoints`**: Non-breaking runtime logpoints (`add`, `list`, `remove`, `clear`) via `Debugger.setBreakpointByUrl` (`urlPattern`, `lineNumber`, `expression`, `condition`) — outputs `[NSM Logpoint]` straight to `read_console_messages`, on the site of the page only.
- **`wipe_logs`**: Reset console, network, dialog, and trace buffers before a clean repro and toggle **`preserveLog: true`** across multi-redirect OAuth/SSO flows.
- **`network_intercept`**: Live CDP `Fetch` mocking (`add`/`mock`/`block`/`remove`/`clear`; the last added route that fits a request answers, `list` shows what Chrome refused) + **`set_extra_headers`** with **`injectTraceparent: true`** (W3C `traceparent` backend correlation). What you set holds for pages of the site the tab shows at that moment, so open the page first and reload it after.
- **`performance_audit`**: `action: "insights"` extracts LCP culprit & phase breakdown, CLS shifting nodes, Long Animation Frames / Long Tasks, render-blocking resources, and custom `performance.measure` spans.
- **`memory_diagnostics`**: `count_instances` (`Runtime.queryObjects` by `constructorName`), `detached_dom` (DOM trees that left the page but are still held by scripts), alongside `snapshot` / `gc` / `diff`. Retaining paths (`heap_retainers`) are not available: Chrome does not open its heap profiler to extensions.
- **`capture_page`**: `fullpage_screenshot`, `pdf`, **`element`** (`omitBackground: true` transparent PNG cutout + `isolateElement: true`), and **`screencast_start` / `screencast_stop`** (`.webm` video recording). A PDF or a video over 200 KB needs `savePath`.
- **`configure_webauthn`**: Virtual Authenticator (`enable`, `add_credential`, `list_credentials`, `clear_credentials`, `set_user_verified`, `disable`) for passkey/WebAuthn E2E tests.
- **`workflow_recorder`**: Record/replay/schedule human macros AND export directly to `@playwright/test` TypeScript specs via **`action: "export_playwright"`** (`savePath: "./e2e/flow.spec.ts"`). A secret typed during a recording is left out: its step has `leftOut: true`, `run` skips it, and `note` names it. Fill that field with `protected_input` or ask the user to.
- **`chrome_context`**: `list_all_tabs`, `search_history`, `search_bookmarks`, `add_bookmark`, `delete_bookmark`, `search_downloads`, plus **`list_extensions`** & **`reload_extension`** (zero-permission self-reload or optional `management` permission for other unpacked extensions). A reload of this extension ends every session: open new tabs, or ask for the user's tabs again.

### E. Turbo Search, Extraction, Storage, Files, WebMCP & Tracing
- **`web_search`** (11 engines + `openTopN`), **`parallel_extract`** & **`extract_markdown`** (with Service Worker `fetch()` fallback on non-scriptable pages like Chrome Web Store), **`semantic_tab_search`**, **`execute_page_tool`** (WebMCP), **`a11y_seo_audit`**, **`emulate_environment`** (viewport/network/CPU/geo/theme/UA presets and `reset`; newer Chrome refuses `timezone` and `locale` overrides to extensions), **`resize_window`**, **`storage_manager`**, **`upload_image`**, **`file_upload`**, **`gif_creator`**, **`pick_from_page`**, **`tab_ui_overlay`**, **`browser_batch`** (up to several of your own tabs: a step may have its own `tabId`), and **`session_trace`** (`savePath` supported for zero-context disk writes).
