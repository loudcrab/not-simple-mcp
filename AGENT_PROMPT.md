# Browser Automation Instructions — Not Simple MCP v3.0 (Real User Chrome · 48 Tools)

Whenever a task requires using a browser (web search, reading pages, UI QA, inspecting React/Vue/CSS/DOM/console/network, persistent site userscripts, mocking APIs, performance/memory/a11y audits, screenshots, WebM video, or GIFs), **ALWAYS drive the user's real running Google Chrome** via **Not Simple MCP** (`not-simple-mcp`).

**STRICT RULE**: NEVER launch a separate Chrome instance with `--user-data-dir` and NEVER use headless Playwright / Puppeteer / Browserbase instead of the user's real Chrome, unless explicitly requested.

---

## 1. How to Connect & Call Tools (4 Ways)

- **Option A (MCP Stdio Server)**: Call tools from `not-simple-mcp` (`node <repo>/mcp-server/dist/index.js`).
- **Option B (MCP Streamable HTTP)**: Connect to `http://127.0.0.1:18991/mcp` (`POST /mcp`, `GET /mcp`, `DELETE /mcp` with `Mcp-Session-Id`) and send the hub key with every request: `Authorization: Bearer <first line of ~/.not-simple-mcp/hub-key>`. Never print the key or put it into a file of a project.
- **Option C (Command line from any terminal)**: `nsm-cli.mjs` is in the `scripts` folder of the installed `not-simple-mcp` skill (`~/.claude/skills`, `~/.agents/skills` or `~/.gemini/config/skills`).
  ```powershell
  node <skill folder>/scripts/nsm-cli.mjs doctor
  node <skill folder>/scripts/nsm-cli.mjs status
  node <skill folder>/scripts/nsm-cli.mjs call <toolName> '<jsonArgs>' --session my-agent
  node <skill folder>/scripts/nsm-cli.mjs call workflow_recorder '{"action":"export_playwright","name":"login-flow"}' --save ./e2e/login.spec.ts
  ```
- **Option D (Local Loopback REST API on `127.0.0.1:18991`)**: `POST http://127.0.0.1:18991/api/tool` with `{ "sessionId": "my-agent", "tool": "...", "arguments": { ... } }` and the same `Authorization` header.

If a call says that the extension is not paired or not connected, run `doctor` and show the user what it prints. Pairing needs a code from the user's extension: `setup --pair <code>`.

---

## 2. Parallel Agents & Smart Tab Group Lifecycle (`auto` | `ephemeral` | `keep`)

- Pass a unique `--session <id>` (or `NSM_SESSION_ID`) per parallel agent. Multiple MCP processes share port `18991` seamlessly with leader-election failover and isolated color-coded Tab Groups (`TabConfinementError` prevents cross-agent interference).
- Set **`lifecycle`** in `tabs_context_mcp` / `tabs_create_mcp`:
  - **`ephemeral`**: Auto-closes temporary tabs/group immediately when finished.
  - **`keep`**: Pins group with `📌` and preserves tabs for the user (`present_result`).
  - **`auto`**: Collapses after 18 s without a call (the group is idle, not finished). Closes some minutes after you have finished; a group of a silent agent stays open.
- Call `tabs_manage_mcp` with `action: "complete"` when the work is done: the group gets `✅` and the person is told that you finished. Silence never counts as finished.
- A tab with unsaved changes is not closed: the answer names it. Ask the user before you discard them.

---

## 3. Complete 48-Tool Reference (v3.0)

The usual fields of each tool. `tools/list` has all of them with their meaning. A file at `savePath` that exists is replaced only with `overwrite: true`. In pictures, a password, a card number or a code that is open in a field is drawn as dots, and `note` says so: the dots are not the value.

### Tab Groups, Multi-Browser & Parallel Research
1. `tabs_context_mcp`: `{ createIfEmpty?, displayName?, color?, lifecycle?, isolatedWindow? }`
2. `tabs_create_mcp`: `{ url?, active?, displayName?, color?, lifecycle?, isolatedWindow? }`
3. `tabs_manage_mcp`: `{ action: "update_group"|"adopt_tab"|"close_tabs"|"complete"|"close_group"|"present_result"|"set_lifecycle"|"cleanup_completed", title?, color?, collapsed?, lifecycle?, tabId?, tabIds?, focusWindow? }`
4. `request_user_tab`: `{ tabId?, hint?, adoptIntoGroup? }`
5. `browser_targets`: `{ action?: "list"|"select"|"rename", browserId?, label?, setDefault? }`
6. `update_plan`: `{ domains: string[], approach: string, tabId? }`
7. `web_search`: `{ query, engine?: "duckduckgo"|"google"|"bing"|"yandex"|"github"|"npm"|"stackoverflow"|"youtube"|"reddit"|"wikipedia"|"custom", customUrlTemplate?, maxResults?, openTopN?, extractMode?, closeAfter?, tabId? }`
8. `parallel_extract`: `{ urls, mode?: "markdown"|"text"|"links"|"tables"|"metadata"|"all", concurrency?, maxCharsPerPage?, timeoutMs?, closeAfter?, cssSelectors? }`
9. `extract_markdown`: `{ tabId, mode?, max_chars?, linkPattern?, cssSelectors? }`
10. `semantic_tab_search`: `{ query, scope?: "session"|"all_tabs", limit? }`

### Navigation, Incremental DOM Diffs & High-Velocity Interaction
11. `navigate`: `{ tabId?, url?, reload?, force?, relaxCoop?, ignoreCache?, initScript?, clearInitScripts? }`
12. `wait_for`: `{ tabId, selector?, state?: "visible"|"attached"|"hidden", text?, urlPattern?, networkIdle?, idleMs?, timeoutMs? }`
13. `read_page`: `{ tabId, filter?: "all"|"interactive", depth?, max_chars?, ref_id?, boxes?, diff? }`
14. `find`: `{ tabId, query }`
15. `smart_act`: `{ tabId, instruction, value?, includeSnapshot?: "none"|"diff"|"interactive"|"all" }`
16. `form_input`: `{ tabId, ref?, selector?, value?, fields?: [{ ref?, selector?, value }], submitKey?, submitRef?, includeSnapshot? }`
17. `computer`: `{ tabId, action: "left_click"|"right_click"|"double_click"|"triple_click"|"middle_click"|"long_press"|"hover"|"left_click_drag"|"scroll"|"scroll_to"|"type"|"key"|"wait"|"screenshot"|"zoom", ref?, start_ref?, coordinate?, start_coordinate?, cssPerPixel?, text?, modifiers?, scroll_direction?, scroll_amount?, duration?, repeat?, region?, checkOcclusion?, includeSnapshot?, savePath?, overwrite? }`
18. `javascript_tool`: `{ tabId, text }`
19. `execute_page_tool`: `{ tabId, action?: "list"|"call", toolName?, arguments? }`
20. `get_page_text`: `{ tabId, max_chars? }`
21. `handle_dialog`: `{ tabId, action: "set_policy"|"respond"|"get_last", accept?, promptText? }`
22. `browser_batch`: `{ tabId, steps: [{ tool, tabId?, arguments }], stopOnError?, screenshotOnFailure? }`
23. `tab_ui_overlay`: `{ tabId, action: "ask"|"handoff"|"mock_switcher"|"progress"|"get_state"|"dismiss", title?, description?, instructions?, fields?, presets?, steps?, timeoutSec?, blocking? }`
24. `pick_from_page`: `{ mode?: "element"|"region"|"get_last", tabId?, prompt?, includeCrop?, timeoutSec?, savePath?, overwrite? }`
25. `protected_input`: `{ tabId, ref?, selector? }` — the person types a password or a code in a window of the extension, the value goes straight into the field and you never see it. It opens only on a page where your code (`javascript_tool`, userscripts, logpoints, mocks, `initScript`) has not run; reload the page first if it has. While that page is open, such tools and raw data (cookies, storage, heap, request bodies) are closed for that site.
26. `workflow_recorder`: `{ action: "start"|"pause"|"resume"|"stop"|"list"|"get"|"save"|"delete"|"run"|"to_batch"|"export_playwright"|"schedule"|"unschedule"|"list_schedules", tabId?, workflowId?, name?, testName?, variables?, intervalMinutes?, dailyAt?, savePath?, overwrite? }`

### Persistent Automation & QA Userscripts (.user.js / GM_* Engine)
27. `userscript_manager`: `{ action: "list"|"get"|"create"|"update"|"toggle"|"delete"|"run_now"|"export_userjs"|"check_api", scriptId?, name?, description?, enabled?, matches?, excludeMatches?, runAt?: "document_start"|"document_end"|"document_idle", world?: "USER_SCRIPT"|"MAIN", js?, css?, rules?: [{ type: "hide"|"remove"|"click"|"fill"|"setText"|"setAttr"|"setStorage", selector?, value?, attr?, key?, persist? }], url?, tabId?, savePath?, overwrite? }`

### Network, Runtime Logpoints, Preserve-Log & Emulation
28. `read_console_messages`: `{ tabId, pattern?, onlyErrors?, clear?, limit? }`
29. `read_network_requests`: `{ tabId, urlPattern?, format?: "list"|"har", clear?, limit? }`
30. `read_network_body`: `{ tabId, requestId, maxChars? }`
31. `network_intercept`: `{ tabId, action: "add"|"mock"|"block"|"list"|"remove"|"clear"|"set_extra_headers", urlPattern?, method?, routeAction?: "fulfill"|"abort"|"modify_headers", status?, headers?, extraHeaders?, injectTraceparent?, body?, errorReason?, delayMs?, routeId? }`
32. `set_logpoints`: `{ tabId, action: "add"|"list"|"remove"|"clear", urlPattern?, lineNumber?, columnNumber?, expression?, condition?, logpointId? }`
33. `wipe_logs`: `{ tabId, clearConsole?, clearNetwork?, clearDialogs?, clearTraces?, clearSnapshotCache?, preserveLog? }`
34. `emulate_environment`: `{ tabId, preset?: "mobile"|"tablet"|"desktop"|"desktop_hd"|"reset", width?, height?, deviceScaleFactor?, mobile?, network?: "none"|"offline"|"slow_3g"|"fast_3g"|"4g", cpuThrottlingRate?, colorScheme?: "dark"|"light", reducedMotion?, geolocation?, timezone?, locale?, userAgent? }` — newer Chrome refuses `timezone` and `locale` overrides to extensions.
35. `configure_webauthn`: `{ tabId, action: "enable"|"add_credential"|"list_credentials"|"clear_credentials"|"set_user_verified"|"disable", protocol?: "ctap2"|"u2f", transport?: "internal"|"usb"|"nfc"|"ble", hasResidentKey?, hasUserVerification?, isUserVerified?, automaticPresenceSimulation? }`
36. `resize_window`: `{ tabId, width, height }`

### React/CSS Inspection, Sticker Annotations, Audits, Video/Screenshots & Workspace
37. `inspect_element`: `{ tabId, ref?, selector?, fromDevTools?, includeFramework?, includeCssCascade? }`
38. `page_annotate`: `{ tabId, action?: "show"|"clear"|"start_stickers"|"list_stickers"|"resolve_sticker"|"clear_stickers"|"freeze_animations"|"unfreeze_animations", maxBadges?, prompt?, freezeAnimations?, waitForDone?, timeoutSec?, stickerId?, status?, resolutionNote? }`
39. `a11y_seo_audit`: `{ tabId, maxIssues? }`
40. `performance_audit`: `{ tabId, action?: "snapshot"|"insights"|"start_trace"|"stop_trace", categories? }`
41. `memory_diagnostics`: `{ tabId, action?: "snapshot"|"gc"|"diff"|"count_instances"|"detached_dom", constructorName?, targetFilter?, maxRetainers? }`
42. `capture_page`: `{ tabId, mode?: "fullpage_screenshot"|"pdf"|"element"|"screencast_start"|"screencast_stop", ref?, selector?, omitBackground?, isolateElement?, padding?, format?, quality?, fps?, maxWidth?, maxHeight?, landscape?, printBackground?, savePath?, overwrite? }`
43. `storage_manager`: `{ tabId, action: "get_cookies"|"set_cookie"|"delete_cookie"|"get_storage"|"set_storage"|"remove_storage"|"clear_storage"|"export_state"|"import_state", storageType?, url?, name?, key?, value?, includeSecrets?, cookies?, localStorage? }`
44. `chrome_context`: `{ action: "list_all_tabs"|"search_history"|"search_bookmarks"|"add_bookmark"|"delete_bookmark"|"search_downloads"|"list_extensions"|"reload_extension", query?, title?, url?, bookmarkId?, extensionId?, limit?, startTime? }`
45. `upload_image`: `{ tabId, imageId?, base64Data?, ref?, coordinate?, cssPerPixel?, filename? }`
46. `file_upload`: `{ tabId, paths, ref?, coordinate?, cssPerPixel? }`
47. `gif_creator`: `{ tabId, action: "start_recording"|"stop_recording"|"export"|"clear", filename?, download?, includeBase64?, savePath?, overwrite?, options? }`
48. `session_trace`: `{ action?: "export_jsonl"|"list_spans"|"clear"|"toggle_pill", limit?, enabled?, tabId?, savePath?, overwrite? }`
