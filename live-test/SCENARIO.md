# Live Browser Verification Scenario

Start the local test pages with one command (binds to `127.0.0.1` on ports `19401` and `19402` by default; override via `PORT1` and `PORT2`):

```sh
node live-test/server.mjs
```

Choose a temporary output directory `<tmp>` for screenshots, PDFs, GIFs, and videos, and let `<dir>` be the `live-test` directory containing `server.mjs`. Run all steps in an isolated window (`isolatedWindow: true`, `lifecycle: "ephemeral"`).

## Numbered Scenario

1. **Create an isolated session window**
   - Call: `tabs_context_mcp` `{ "createIfEmpty": true, "isolatedWindow": true, "displayName": "live-check", "lifecycle": "ephemeral" }`
   - Expected: returns `sessionId`, `groupId`, `windowId`, and one tab `tab1`.

2. **Open main page without `tabId`**
   - Call: `navigate` `{ "url": "http://localhost:19401/" }`
   - Expected: navigates `tab1`, `httpStatus: 200`, `title: "Live Main Test"`.

3. **Read page, find, text, screenshot, browser targets**
   - Call: `read_page` `{ "tabId": tab1, "boxes": true }`, `find` `{ "tabId": tab1, "query": "Click Me" }`, `get_page_text` `{ "tabId": tab1 }`, `computer` `{ "tabId": tab1, "action": "screenshot", "savePath": "<tmp>/shot1.png" }`, `browser_targets` `{ "action": "list" }`
   - Expected: `read_page` includes form fields named `id` and `children`; `find` matches button `Click Me`; `get_page_text` contains `NSM_MAIN_MARKER`; screenshot returns `imageId`, `cssPerPixel`, and writes `<tmp>/shot1.png`; `browser_targets` lists the connected browser.

4. **Click with diff snapshot, batch input, keys, long press, zoom**
   - Call: `computer` `left_click` on `Click Me` coordinates with `cssPerPixel: 1, includeSnapshot: "diff"`, then `browser_batch` on `tab1`:
     - `computer` `left_click` on `#name` ref
     - `computer` `type` `"Alice"`
     - `computer` `double_click` on `Double Click Me` ref
     - `computer` `key` `"Control+k"`
     - `computer` `long_press` on `Hold For Menu` ref (`duration: 1`)
     - `computer` `zoom` `region: [20, 20, 350, 120], cssPerPixel: 1, savePath: "<tmp>/zoom1.png"`
   - Expected: diff shows `Clicks: 1`; after batch, `read_page` `{ "diff": true }` shows `Dbl: 1`, `Name` = `"Alice"`, `Keys: Ctrl+k`, and `"Long Press Menu Opened!"`; `<tmp>/zoom1.png` is created.

5. **Batch form fill and validation errors**
   - Call: `form_input` filling Name, Email, Quantity (`42`), Short (`ok123`), Color (`Blue`), Agree (`true`), contenteditable (`#ce`), with `submitRef` and `includeSnapshot: "diff"`. Then test invalid calls: `"abc"` in Quantity, 16 chars in Short (`maxlength=8`), `"Purple"` in Color, any value in Disabled, and `computer` `key` `"Tab Enter"` while focused in an input.
   - Expected: valid batch submits once (`Form #1`); all 4 invalid `form_input` calls and `"Tab Enter"` fail with clear errors and leave values unchanged.

6. **Scroll, drag-and-drop, delayed element, full-page and element cutout capture**
   - Call: `computer` `scroll` down, `computer` `left_click_drag` from `Drag Me` to `Plain text non-drop target`, then `left_click_drag` from `Drag Me` to `Drop Here`; click `Spawn Delayed` and call `wait_for` `{ "selector": "#delayed-ready", "text": "DELAYED_ELEMENT_READY", "timeoutMs": 5000 }`; call `capture_page` `fullpage_screenshot` (`<tmp>/fullpage1.png`) and `element` (`selector: "#cutout-box", omitBackground: true, isolateElement: true, savePath: "<tmp>/cutout1.png"`).
   - Expected: non-drop drag returns `dropped: false` with warning; drop-zone drag returns `dropped: true`; `wait_for` matches; both PNGs are saved and `<tmp>/cutout1.png` is an isolated cutout.

7. **Native dialogs and animation freeze guard**
   - Call: click `Open Alert`; while open call `page_annotate` `{ "action": "freeze_animations" }`; call `handle_dialog` `{ "action": "respond", "accept": true }`; click `Open Confirm` and respond `accept: false`; click `Open Prompt` and respond `accept: true, promptText: "CODE42"`; call `handle_dialog` `get_last`; call `page_annotate` `freeze_animations` and `unfreeze_animations`.
   - Expected: `freeze_animations` fails with `DialogOpenError` while alert is open; `dialog-result` ends at `"Dialog: prompt=CODE42"`; freeze and unfreeze succeed once dialogs are closed.

8. **JavaScript evaluation, console, network, response bodies**
   - Call: `javascript_tool` with `throw new Error('err')`, `Promise.resolve({ ok: 1 })`, and `document.body`; call `wipe_logs` `{ "clearConsole": true, "clearNetwork": true }`; click `Log Console` and `Trigger Network`; wait 1s; call `read_console_messages`, `read_network_requests`, and `read_network_body` on `/api/echo`, `/api/cyrillic.json`, `/api/binary.bin`, and `/api/large` (`maxChars: 1000`).
   - Expected: `throw` errors, Promise resolves without `await`, `document.body` returns node label; console returns log/warning/error; network returns 5 requests; Cyrillic body decodes cleanly; binary returns `[not text, 12 bytes]`; large body truncates at `maxChars` and reports total length.

9. **GIF recording, file download, image and file upload**
   - Call: `gif_creator` `start_recording`, two clicks on `Click Me`, `stop_recording`, `export` (`savePath: "<tmp>/test.gif"`). Click `Download Test File`, wait 1s, verify via `chrome_context` `search_downloads` (`query: "nsm-test-download.txt"`), then remove the downloaded file. Call `upload_image` with `imageId` from step 3 on `#file-multi`. Call `file_upload` with `<dir>/fixtures/sample1.txt` on `#file-single`, then test 2 files (`sample1.txt`, `sample2.txt`) and wrong type (`wrong.json`) on `#file-single`.
   - Expected: GIF saved and its `gif_viewer.html` tab closes cleanly via `close_tabs` or `close_group`; download reported and complete (45 bytes); `upload_image` and valid `file_upload` succeed; 2 files and wrong type fail with clear errors.

10. **Second tab, multi-tab rules, beforeunload guard**
    - Call: `tabs_create_mcp` `{ "url": "http://localhost:19401/page2" }` (`tab2`). Call `navigate` without `tabId`; call `tabs_manage_mcp` `close_tabs` without `tabId`; run `browser_batch` with steps on `tab1` and `tab2`. On `tab2`, navigate to `/beforeunload`, fill `#dirty-inp`, try `navigate` to `/page2` without `force`, try `close_tabs` on `tab2`, then `navigate` with `force: true`.
    - Expected: `navigate` without `tabId` and empty `close_tabs` both error; multi-tab batch executes on both tabs; `/beforeunload` returns `navigate_beforeunload_blocked` and `close_tabs` keeps `tab2` open in `stayedOpen`; `force: true` leaves the page.

11. **Video screencast across dynamic iframe load and iframe typing**
    - Call: navigate `tab1` to `/iframe-host`; `capture_page` `screencast_start` (`fps: 15`); call `screencast_start` a second time; wait 2s; click `Load Dynamic Iframe`; wait 3s; call `screencast_stop` without `savePath`, then with `savePath: "<tmp>/iframe.webm"`. Click and `computer` `type` inside `#same-frame` and `#cross-frame`.
    - Expected: second `screencast_start` errors; `screencast_stop` without `savePath` reports size >200 KB; with `savePath` writes a `.webm` whose frames continue past the dynamic iframe load; typing in same-origin iframe has no warning, cross-origin iframe returns a frame `note`.

12. **Shadow DOM and CSS cascade**
    - Call: navigate `tab1` to `/shadow`; run `read_page`, `find` `"Shadow Click"`, `find` `"Hidden Plain Button"`, `get_page_text`, `extract_markdown`, `wait_for` `"Closed Custom Element Text"`, click `Shadow Click`, click and type in `Closed shadow input`, and `inspect_element` `{ "selector": "#cascade-target", "includeCssCascade": true }`.
    - Expected: closed custom element and open slotted content are readable and clickable with no typing warning; plain `<div>` closed shadow content is hidden; `inspect_element` returns matched rules, overridden properties, and resolved `--brand-color`.

13. **Long page truncation and PDF capture**
    - Call: navigate `tab1` to `/long`; `capture_page` `fullpage_screenshot` (`<tmp>/long-full.png`); `capture_page` `pdf` (`<tmp>/long.pdf`).
    - Expected: full-page screenshot reports `truncated: true` with `height: 16384` and full `pageHeight > 20000`; PDF saves cleanly.

14. **Sensitive fields redaction, screenshot/PDF dots, GET password guard**
    - Call: navigate `tab1` to `/secrets`; run `read_page`, `get_page_text`, `find` `"FakePass!99"`, `find` `"DiscSecret88"`; click `Показать`, capture `computer` `screenshot` (`<tmp>/secrets.png`) and `capture_page` `pdf` (`<tmp>/secrets.pdf`); click `Send GET Password` and check `location.href`.
    - Expected: passwords, codes, card number, API key, and PIN fields show `[REDACTED]` while non-secret labels (Token name, Max tokens, loyalty card, search code, shipping, passenger, postal code, reset email) stay visible; screenshot and PDF draw dots over open sensitive fields (including print-only `CVV` in PDF); GET form submit is stopped with a `notice` and `location.href` stays on `/secrets`.

15. **Smart act disambiguation, occlusion, modal scope, Stop banner clearance**
    - Call: navigate `tab1` to `/smart-act`; run `smart_act` for: `click Pay invoice`, `click PayRow`, `click Search`, `type hello in Search`, `click Remove`, `click DeleteRow`, `click Occluded Save`, `computer` `left_click` on `Occluded Save` ref, `check Enabled` / `uncheck Enabled`, `click Under Stop Banner`, `click Open Modal`, `click Email`, `click Save`.
    - Expected: missing word, duplicate links, duplicate rows (with spaced text), disabled+enabled duplicates, and occluded button refuse cleanly; `computer` `left_click` warns about `#glass-overlay`; `Search` disambiguates button vs input; `opacity: 0` checkbox toggles; `Under Stop Banner` triggers click; open modal disambiguates `Email` (`dialog` vs `footer`) and clicks modal `Save`.

16. **Navigation history, error pages, site-scoped `initScript`, `ignoreCache`**
    - Call on `tab2`: navigate `/page2`, `/page3`, `back`, `forward`; navigate to closed port `http://127.0.0.1:19499/`, nonexistent domain `http://invalid-test.invalid/`, and `/api/status/404`; on `/page2` reload with `initScript: "window.__testInit = 'OK';"`, visit `http://127.0.0.1:19401/page2`, return to `http://localhost:19401/page2`, reload with `ignoreCache: true`, then `clearInitScripts: true`.
    - Expected: history works; network errors report Chromium error codes and 404 returns `http_error`; `initScript` runs on `localhost` only; `ignoreCache: true` increments `#cache-hit`.

17. **Audits, memory diagnostics, logpoints, network intercept, emulation, scaled screenshots**
    - Call on `tab1`:
      - `/a11y` -> `a11y_seo_audit`: good white-on-dark `oklch` passes, pale-on-light `oklch` fails contrast, gradient counted in `contrastNotChecked.overPicture`.
      - `/memory` -> `memory_diagnostics` `gc`, `detached_dom`, `count_instances` (`LeakedWidget`): finds detached `ul` and 17 instances.
      - `/perf` -> `performance_audit` `insights`, double `start_trace` (second errors), `stop_trace`: reports LCP, CLS, and `test-custom-span`.
      - `/debugger` -> `set_logpoints` `add` (`urlPattern: "debugger.js", lineNumber: 3, expression: '"dbgCount=" + dbgCount'`), click button (contains `debugger;`), check `[NSM Logpoint]` in console, `clear`.
      - `/page2` -> `network_intercept` two mocks on `*://localhost:19402/api/cors-test*` (second with `Access-Control-Allow-Origin: *`), click `Fetch Port 2` (second answers); mock status `520` + `Connection: close`, fetch and check `refused` in `list`; `set_extra_headers` with `injectTraceparent: true`, confirm present on `localhost` and absent on `127.0.0.1`; `clear` and `clear_extra_headers`.
      - `emulate_environment` `width: 1920, height: 1080, deviceScaleFactor: 1` -> `screenshot` (`cssPerPixel > 1`), click without `cssPerPixel` and with wrong `cssPerPixel` (both rejected), click with matching `cssPerPixel` (hits target), then `emulate_environment` `preset: "reset"` (succeeds).

18. **Blank tab log clear, late beacon isolation, parallel extract, workflow, WebAuthn, multi-agent confinement**
    - Navigate to `about:blank`, `wipe_logs` (`preserveLog: false`), log via `javascript_tool`, navigate to `/page2`, verify console is empty.
    - Navigate to `http://127.0.0.1:19401/late-beacon`, `wipe_logs` (`preserveLog: false`), navigate to `http://localhost:19401/page2`, verify late `pagehide` requests do not appear in network logs.
    - Call `parallel_extract` on `["http://localhost:19401/page2", "http://localhost:19401/api/status/404"]` (1 ok, 1 HTTP 404 error).
    - Call `configure_webauthn` `enable` with `u2f` + `hybrid` (rejected), then `ctap2` + `internal`, `list_credentials`, `disable`.
    - Call `workflow_recorder` `start` -> `pause` -> navigate -> `resume` -> click -> `stop` -> `delete`; save a step with `{{missingVar}}`, `run` without variables (rejected), then `delete`.
    - Open a second isolated session via CLI (`--session live-check-b`), verify calling `read_page` and `browser_batch` from the first session on the second session's tab returns `TabConfinementError`, then close the second group.

19. **Cleanup**
    - Call `tabs_manage_mcp` `{ "action": "close_group" }`, stop `server.mjs`, and remove `<tmp>`.

## Adding a New Case

To add a case, add a route in `server.mjs` (using only made-up local data) if the existing pages do not cover it, then append the next numbered step in this file with its exact tool call and expected result.
