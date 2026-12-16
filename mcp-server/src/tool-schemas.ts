// Not Simple MCP v2.3 — Complete 47-Tool MCP Schemas

export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_TOOLS: McpToolSchema[] = [
  {
    name: 'tabs_context_mcp',
    description:
      'Get tabs in the current MCP session tab group, or create an isolated color-coded Tab Group (or isolated window). Always call this or tabs_create_mcp first.',
    inputSchema: {
      type: 'object',
      properties: {
        createIfEmpty: { type: 'boolean', description: 'Create a new tab group if none exists (default: true).' },
        displayName: { type: 'string', description: 'Title for the Chrome tab group / agent name.' },
        color: { type: 'string', enum: ['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey'] },
        lifecycle: {
          type: 'string',
          enum: ['auto', 'ephemeral', 'keep'],
          description: 'auto (collapse/timeout cleanup), ephemeral (auto-close immediately on finish), keep (pin with 📌).',
        },
        isolatedWindow: { type: 'boolean', description: 'Spawn a dedicated background Chrome window for this agent.' },
      },
    },
  },
  {
    name: 'tabs_create_mcp',
    description: 'Create a new tab inside the current isolated session Tab Group.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Initial URL (default: about:blank).' },
        active: { type: 'boolean', description: 'Focus tab in window (default: false).' },
        displayName: { type: 'string' },
        color: { type: 'string', enum: ['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey'] },
        lifecycle: { type: 'string', enum: ['auto', 'ephemeral', 'keep'] },
        isolatedWindow: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tabs_manage_mcp',
    description:
      'Manage the session Tab Group: rename, recolor, collapse/expand, adopt a user tab, close tabs, close the entire group (close_group), pin & show result to user (present_result 📌), change lifecycle, or cleanup all non-pinned completed groups (cleanup_completed).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'update_group',
            'adopt_tab',
            'close_tabs',
            'complete',
            'close_group',
            'present_result',
            'set_lifecycle',
            'cleanup_completed',
          ],
        },
        title: { type: 'string' },
        color: { type: 'string', enum: ['blue', 'cyan', 'purple', 'green', 'orange', 'red', 'pink', 'grey'] },
        collapsed: { type: 'boolean' },
        lifecycle: { type: 'string', enum: ['auto', 'ephemeral', 'keep'] },
        status: { type: 'string', enum: ['idle', 'running', 'waiting', 'completed'] },
        tabId: { type: 'number' },
        tabIds: { type: 'array', items: { type: 'number' } },
        forceCloseShared: {
          type: 'boolean',
          description: 'Explicitly allow closing a user-shared tab granted via request_user_tab (default: false).',
        },
        focusWindow: { type: 'boolean', description: 'Bring Chrome window forward during present_result.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'web_search',
    description:
      'Turbo web search across 11 engines (google, duckduckgo, bing, yandex, github, npm, stackoverflow, youtube, reddit, wikipedia, custom) inside the user Chrome. Optionally auto-opens and extracts Markdown from the top N results (openTopN) in parallel and cleans up temporary search tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query string.' },
        engine: {
          type: 'string',
          enum: ['duckduckgo', 'google', 'bing', 'yandex', 'github', 'npm', 'stackoverflow', 'youtube', 'reddit', 'wikipedia', 'custom'],
        },
        customUrlTemplate: { type: 'string', description: 'Custom URL template containing {query} when engine="custom".' },
        maxResults: { type: 'number', description: 'Max SERP links to return (default: 10, max: 20).' },
        openTopN: { type: 'number', description: 'Automatically open top N results in parallel and extract Markdown (0-5).' },
        extractMode: { type: 'string', enum: ['markdown', 'text', 'links', 'tables', 'metadata', 'all'] },
        closeAfter: { type: 'boolean', description: 'Close temporary search tab after parsing (default: true).' },
        tabId: { type: 'number', description: 'Optional existing session tabId to reuse.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'parallel_extract',
    description:
      'Open 2-8 URLs concurrently in background tabs (with bounded concurrency) and extract clean Markdown, metadata, links, tables, or CSS selector fields, then auto-close temporary tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        urls: { type: 'array', items: { type: 'string' }, description: '1-8 URLs to fetch in parallel.' },
        mode: { type: 'string', enum: ['markdown', 'text', 'links', 'tables', 'metadata', 'all'] },
        concurrency: { type: 'number', description: 'Parallel workers (1-5, default: 3).' },
        maxCharsPerPage: { type: 'number' },
        timeoutMs: { type: 'number' },
        closeAfter: { type: 'boolean', description: 'Close temporary tabs after extraction (default: true).' },
        cssSelectors: { type: 'object', description: 'Optional { fieldName: "css selector" } extraction map.' },
      },
      required: ['urls'],
    },
  },
  {
    name: 'extract_markdown',
    description:
      'Extract clean Readability-style Markdown, metadata/JSON-LD, HTML tables, links, selection text, or CSS selector fields from an open page (reduces tokens vs raw HTML).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        mode: { type: 'string', enum: ['markdown', 'text', 'links', 'tables', 'metadata', 'all'] },
        max_chars: { type: 'number' },
        linkPattern: { type: 'string' },
        cssSelectors: { type: 'object' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'semantic_tab_search',
    description: 'Search across tabs (by title, URL, headings and page content) to quickly locate an already opened tab.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        scope: { type: 'string', enum: ['session', 'all_tabs'], description: 'Search current session group (default) or all open Chrome tabs.' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  {
    name: 'navigate',
    description:
      'Navigate a session tab to a URL, "back", "forward", or "reload" (supports ignoreCache hard reload, pre-SPA initScript injection via CDP addScriptToEvaluateOnNewDocument, beforeunload protection, download detection, and COOP relaxation).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        url: { type: 'string', description: 'Destination URL, "back", "forward", or "reload".' },
        reload: { type: 'boolean', description: 'Reload current page when url is omitted or "reload".' },
        ignoreCache: { type: 'boolean', description: 'Hard reload bypassing browser HTTP cache.' },
        initScript: {
          type: 'string',
          description: 'JavaScript executed before any page script on new document loads (e.g. feature flags, localStorage, mock Date).',
        },
        clearInitScripts: { type: 'boolean', description: 'Remove previously registered initScripts on this tab.' },
        force: { type: 'boolean' },
        relaxCoop: {
          type: 'boolean',
          description: 'Relax Cross-Origin-Opener-Policy via session DNR rules to preserve window.opener across SSO popups.',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'wait_for',
    description: 'Wait deterministically until a CSS selector reaches a state, text appears, URL matches, or CDP network becomes idle.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        selector: { type: 'string' },
        state: { type: 'string', enum: ['visible', 'attached', 'hidden'] },
        text: { type: 'string' },
        urlPattern: { type: 'string' },
        networkIdle: { type: 'boolean' },
        idleMs: { type: 'number' },
        timeoutMs: { type: 'number' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'read_page',
    description:
      'Build an accessibility tree (piercing open & closed Shadow DOM roots and <slot> elements) with stable [ref_N] identifiers, optional bounding boxes, and token-saving DOM Snapshot Diffing (diff=true returns only +added / ~changed / -removed elements since previous read). Redacts passwords/cards.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        filter: { type: 'string', enum: ['all', 'interactive'] },
        mode: { type: 'string', enum: ['full', 'diff'], description: 'Return full tree or compact delta since previous read_page.' },
        diff: { type: 'boolean', description: 'Shortcut for mode="diff" (returns only changed/added/removed [ref_N] lines).' },
        depth: { type: 'number' },
        max_chars: { type: 'number' },
        ref_id: { type: 'string' },
        boxes: { type: 'boolean', description: 'Include @(x,y,w,h) bounding box coordinates per element.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'find',
    description: 'Find elements matching natural language or keywords using local fuzzy+role scoring and optional Gemini fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        query: { type: 'string' },
        useLlmFallback: { type: 'boolean' },
      },
      required: ['tabId', 'query'],
    },
  },
  {
    name: 'smart_act',
    description: 'Stagehand-style semantic action in 1 step: e.g., "click Submit", "fill Search with mcp tools", or "hover Profile". Supports includeSnapshot="diff" to return resulting DOM delta immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        instruction: { type: 'string' },
        value: { type: ['string', 'boolean', 'number'] },
        useLlmFallback: { type: 'boolean' },
        includeSnapshot: { type: 'string', enum: ['none', 'diff', 'interactive', 'all'] },
      },
      required: ['tabId', 'instruction'],
    },
  },
  {
    name: 'form_input',
    description:
      'Fill a single form control (ref or selector + value) OR batch-fill an entire form in one call via fields: [{ ref?, selector?, query?, value }], with optional submitKey (e.g. "Enter"), submitRef, and includeSnapshot="diff".',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        ref: { type: 'string', description: 'Target [ref_N] for single-field input.' },
        selector: { type: 'string', description: 'CSS selector alternative for single-field input.' },
        value: { type: ['string', 'boolean', 'number'] },
        fields: {
          type: 'array',
          description: 'Batch form fill array: [{ ref?: "ref_3", selector?: "#email", query?: "Email", value: "..." }].',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'string' },
              selector: { type: 'string' },
              query: { type: 'string' },
              value: { type: ['string', 'boolean', 'number'] },
            },
            required: ['value'],
          },
        },
        submitRef: { type: 'string', description: 'Optional submit button [ref_N] to click after filling.' },
        submitKey: { type: 'string', description: 'Optional key to press after filling (e.g. "Enter").' },
        includeSnapshot: {
          type: 'string',
          enum: ['none', 'diff', 'interactive', 'all'],
          description: 'Attach post-action DOM snapshot or diff directly in the response.',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'computer',
    description:
      'Execute CDP mouse clicks (with Shadow-piercing occlusion/hit-test verification), element-to-element Drag & Drop (start_ref -> ref), wheel scrolls, keyboard shortcuts, text typing, viewport screenshots, or 2x region zoom.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: [
            'left_click', 'right_click', 'double_click', 'triple_click', 'middle_click',
            'hover', 'left_click_drag', 'scroll', 'scroll_to', 'type', 'key', 'wait', 'screenshot', 'zoom',
          ],
        },
        ref: { type: 'string', description: 'Target [ref_N] for clicks, hover, scroll_to, or drag drop target.' },
        start_ref: { type: 'string', description: 'Source [ref_N] when action="left_click_drag" (ref-to-ref Drag & Drop).' },
        coordinate: { type: 'array', items: { type: 'number' } },
        start_coordinate: { type: 'array', items: { type: 'number' } },
        text: { type: 'string' },
        modifiers: { type: 'string' },
        scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        scroll_amount: { type: 'number' },
        duration: { type: 'number' },
        repeat: { type: 'number' },
        region: { type: 'array', items: { type: 'number' } },
        failOnOccluded: {
          type: 'boolean',
          description: 'Throw ElementOccludedError instead of warning when target [ref_N] is covered by a modal/sticky layer.',
        },
        skipHitTest: { type: 'boolean' },
        checkOcclusion: { type: 'boolean', description: 'Check for modal/overlay occlusion before clicking (default: true).' },
        includeSnapshot: {
          type: 'string',
          enum: ['none', 'diff', 'interactive', 'all'],
          description: 'Attach post-action DOM snapshot or diff directly in the response.',
        },
        savePath: {
          type: 'string',
          description: 'Optional local path to save screenshot/zoom PNG straight to disk without sending base64 into the model context.',
        },
        includeBase64: {
          type: 'boolean',
          description: 'When savePath is set, also keep the base64 image block in the MCP response (default: false).',
        },
      },
      required: ['tabId', 'action'],
    },
  },
  {
    name: 'javascript_tool',
    description: 'Execute JavaScript in page context via CDP Runtime.evaluate (supports await & top-level return, redacts sensitive keys/JWTs).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        text: { type: 'string' },
        maxChars: {
          type: 'number',
          description: 'Max string chars returned before truncation (default: 120000, max: 500000).',
        },
        maxItems: {
          type: 'number',
          description: 'Max elements returned per array (default: 1000, max: 10000).',
        },
      },
      required: ['tabId', 'text'],
    },
  },
  {
    name: 'get_page_text',
    description: 'Extract clean visible article/main innerText from a page.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        max_chars: { type: 'number' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'read_console_messages',
    description: 'Read buffered console messages, CDP logpoint outputs, and uncaught exceptions captured via CDP.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        pattern: { type: 'string' },
        onlyErrors: { type: 'boolean' },
        clear: { type: 'boolean' },
        preserveLog: { type: 'boolean', description: 'Keep console & network logs across cross-domain navigations/redirects.' },
        limit: { type: 'number' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'read_network_requests',
    description: 'Read captured HTTP requests/responses via CDP, or export a full HAR 1.2 archive (format="har").',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        urlPattern: { type: 'string' },
        format: { type: 'string', enum: ['list', 'har'] },
        clear: { type: 'boolean' },
        preserveLog: { type: 'boolean', description: 'Keep network waterfall across cross-domain redirects.' },
        limit: { type: 'number' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'read_network_body',
    description: 'Fetch full request headers, POST data, response headers, and response body for a requestId from read_network_requests.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        requestId: { type: 'string' },
        maxChars: { type: 'number' },
      },
      required: ['tabId', 'requestId'],
    },
  },
  {
    name: 'network_intercept',
    description:
      'Live CDP Fetch & Network header interceptor: mock API responses (fulfill), abort requests, modify per-route headers, or set persistent extra HTTP headers on all requests (set_extra_headers + optional W3C OpenTelemetry traceparent injection).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: ['add', 'mock', 'block', 'list', 'remove', 'clear', 'set_extra_headers', 'clear_extra_headers'],
        },
        urlPattern: { type: 'string', description: 'Glob URL pattern (e.g., "*api/users*").' },
        method: { type: 'string' },
        routeAction: { type: 'string', enum: ['fulfill', 'abort', 'modify_headers'] },
        status: { type: 'number' },
        headers: { type: 'object' },
        extraHeaders: { type: 'object', description: 'Alias for headers when action="set_extra_headers".' },
        injectTraceparent: {
          type: 'boolean',
          description: 'Auto-generate and attach a W3C OpenTelemetry traceparent header when action="set_extra_headers".',
        },
        body: { type: ['string', 'object'] },
        errorReason: { type: 'string', enum: ['Failed', 'Aborted', 'TimedOut', 'AccessDenied', 'BlockedByClient'] },
        delayMs: { type: 'number' },
        routeId: { type: 'string' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'emulate_environment',
    description: 'Per-tab CDP device/network/CPU/geo/theme emulation (mobile/tablet/desktop/reset presets, Slow 3G/Offline, dark mode, geolocation, timezone, locale, userAgent).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        preset: { type: 'string', enum: ['mobile', 'tablet', 'desktop', 'desktop_hd', 'reset'] },
        width: { type: 'number' },
        height: { type: 'number' },
        deviceScaleFactor: { type: 'number' },
        mobile: { type: 'boolean' },
        network: { type: 'string', enum: ['none', 'offline', 'slow_3g', 'fast_3g', '4g'] },
        cpuThrottlingRate: { type: 'number' },
        colorScheme: { type: 'string', enum: ['dark', 'light'] },
        reducedMotion: { type: 'boolean' },
        geolocation: { type: 'object', properties: { latitude: { type: 'number' }, longitude: { type: 'number' }, accuracy: { type: 'number' } } },
        timezone: { type: 'string' },
        locale: { type: 'string' },
        userAgent: { type: 'string' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'capture_page',
    description:
      'Capture full-page screenshots, PDF exports, isolated single-element PNGs with transparent background (mode="element", omitBackground=true), or smooth 25fps WebM tab video screencasts (mode="screencast_start" / "screencast_stop").',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        mode: {
          type: 'string',
          enum: ['fullpage_screenshot', 'pdf', 'element', 'screencast_start', 'screencast_stop'],
        },
        ref: { type: 'string', description: 'Target [ref_N] when mode="element".' },
        selector: { type: 'string', description: 'Target CSS selector when mode="element".' },
        omitBackground: { type: 'boolean', description: 'Capture element PNG with transparent background.' },
        isolateElement: { type: 'boolean', description: 'Temporarily make html/body transparent during omitBackground capture.' },
        padding: { type: 'number', description: 'Optional padding in CSS pixels around element screenshot (0-200).' },
        scale: { type: 'number', description: 'Element screenshot scale factor (1-4, default: 2).' },
        fps: { type: 'number', description: 'Screencast frame rate (default: 25).' },
        maxWidth: { type: 'number', description: 'Max screencast width (default: 1280).' },
        maxHeight: { type: 'number', description: 'Max screencast height (default: 800).' },
        format: { type: 'string', enum: ['png', 'jpeg'] },
        quality: { type: 'number' },
        landscape: { type: 'boolean' },
        printBackground: { type: 'boolean' },
        savePath: {
          type: 'string',
          description: 'Optional local path to save PNG/JPEG/PDF/WebM straight to disk without sending base64 into the model context.',
        },
        includeBase64: {
          type: 'boolean',
          description: 'When savePath is set, also keep base64 in the MCP response (default: false).',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'handle_dialog',
    description: 'Set auto-handling policy or inspect/respond to native alert(), confirm(), prompt(), or beforeunload dialogs.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: { type: 'string', enum: ['set_policy', 'respond', 'get_last'] },
        accept: { type: 'boolean' },
        promptText: { type: 'string' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'a11y_seo_audit',
    description: 'Run a comprehensive WCAG 2.1 Accessibility (contrast, alt text, ARIA/labels, headings, tap targets, duplicate IDs) + SEO audit, returning scored issues mapped to [ref_N].',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        maxIssues: { type: 'number' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'performance_audit',
    description:
      'Capture Web Vitals & automated Performance Insights (exact LCP culprit element & phase delays, CLS shifting elements, Long Animation Frames / Long Tasks >50ms, render-blocking resources, custom performance.measure tracks), or record CDP Tracing (start_trace / stop_trace).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: { type: 'string', enum: ['snapshot', 'insights', 'start_trace', 'stop_trace'] },
        includeInsights: { type: 'boolean', description: 'Include LCP/CLS/LoAF culprit breakdown (default: true).' },
        categories: { type: 'array', items: { type: 'string' } },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'memory_diagnostics',
    description:
      'Deep V8 Memory & Leak Hunter: inspect Heap/DOM counters (snapshot / gc / diff), count live V8 instances of any class/store via Runtime.queryObjects (count_instances), or parse V8 Heap Snapshots for Detached DOM trees and GC retaining paths (detached_dom / heap_retainers).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: ['snapshot', 'gc', 'diff', 'detached_dom', 'count_instances', 'heap_retainers'],
        },
        className: {
          type: 'string',
          description: 'Global constructor/prototype name for count_instances or filter for heap_retainers (e.g. "WebSocket", "HTMLDivElement").',
        },
        constructorName: {
          type: 'string',
          description: 'Alias for className.',
        },
        targetFilter: {
          type: 'string',
          description: 'Substring filter for heap_retainers node names (defaults to "Detached ").',
        },
        maxRetainers: { type: 'number', description: 'Max retaining paths to compute via BFS (default: 15).' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'inspect_element',
    description:
      'Inspect an element by ref_N, CSS selector, or currently selected $0 node in F12 DevTools Elements (fromDevTools=true): returns React/Vue/Svelte component stack + exact source file.tsx:line:col + props/MobX stores, full CDP CSS cascade with [overloaded] rules & resolved var(--token) values, box model, and attributes.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        fromDevTools: { type: 'boolean', description: 'Inspect the $0 element currently selected by the developer in F12 Elements.' },
        includeFramework: { type: 'boolean', description: 'Include React/Vue/Svelte component source & props/MobX (default: true).' },
        includeCascade: { type: 'boolean', description: 'Include CDP CSS cascade, overloaded rules & resolved CSS variables (default: true).' },
        includeCssCascade: { type: 'boolean', description: 'Alias for includeCascade.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'page_annotate',
    description:
      'Render Set-of-Mark [1][2] badges (show / clear), launch interactive Multi-Sticker Visual Feedback mode where the user pins multiple UI notes mapped to [ref_N] & React files (start_stickers / list_stickers / resolve_sticker / clear_stickers), or freeze/unfreeze CSS & Web Animations for deterministic screenshots.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: [
            'show',
            'clear',
            'start_stickers',
            'list_stickers',
            'resolve_sticker',
            'clear_stickers',
            'freeze_animations',
            'unfreeze_animations',
          ],
        },
        maxBadges: { type: 'number' },
        prompt: { type: 'string', description: 'Toolbar prompt when action="start_stickers".' },
        waitForDone: { type: 'boolean', description: 'Wait until user clicks Done in sticker mode (default: true).' },
        freezeAnimations: { type: 'boolean', description: 'Freeze animations while placing stickers.' },
        timeoutSec: { type: 'number' },
        stickerId: { type: 'string', description: 'Sticker ID or 1-based index for resolve_sticker.' },
        resolutionNote: { type: 'string', description: 'Resolution summary attached when resolving a sticker.' },
        status: { type: 'string', enum: ['open', 'resolved'] },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'storage_manager',
    description: 'Read, set, delete, export or import cookies, localStorage, and sessionStorage (redacts auth secrets unless includeSecrets=true).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: [
            'get_cookies', 'set_cookie', 'delete_cookie',
            'get_storage', 'set_storage', 'remove_storage', 'clear_storage',
            'export_state', 'import_state',
          ],
        },
        storageType: { type: 'string', enum: ['local', 'session'] },
        url: { type: 'string' },
        name: { type: 'string' },
        key: { type: 'string' },
        value: { type: 'string' },
        includeSecrets: { type: 'boolean' },
        cookies: { type: 'array', items: { type: 'object' } },
        localStorage: { type: 'array', items: { type: 'array' } },
      },
      required: ['tabId', 'action'],
    },
  },
  {
    name: 'chrome_context',
    description:
      'Inspect browser-wide workspace context: list all open tabs, search browsing history, search/add/delete bookmarks, check downloads, or list/reload unpacked dev Chrome extensions.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'list_all_tabs',
            'search_history',
            'search_bookmarks',
            'add_bookmark',
            'delete_bookmark',
            'search_downloads',
            'list_extensions',
            'reload_extension',
          ],
        },
        query: { type: 'string' },
        title: { type: 'string' },
        url: { type: 'string' },
        bookmarkId: { type: 'string' },
        extensionId: { type: 'string', description: 'Extension ID or "self" for reload_extension.' },
        unpackedOnly: { type: 'boolean' },
        limit: { type: 'number' },
      },
      required: ['action'],
    },
  },
  {
    name: 'resize_window',
    description: 'Resize the Chrome window containing tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
      },
      required: ['tabId', 'width', 'height'],
    },
  },
  {
    name: 'upload_image',
    description: 'Upload a previously captured screenshot (imageId) or base64 PNG to a file input or drop zone.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        imageId: { type: 'string' },
        base64Data: { type: 'string' },
        ref: { type: 'string' },
        coordinate: { type: 'array', items: { type: 'number' } },
        filename: { type: 'string' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'file_upload',
    description: 'Read local files from disk and inject them via DataTransfer into <input type="file"> or a drop zone.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        paths: { type: 'array', items: { type: 'string' } },
        ref: { type: 'string' },
        coordinate: { type: 'array', items: { type: 'number' } },
      },
      required: ['tabId', 'paths'],
    },
  },
  {
    name: 'gif_creator',
    description: 'Record browser actions and export an annotated animated GIF with click ripples, drag arrows, and step labels.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: { type: 'string', enum: ['start_recording', 'stop_recording', 'export', 'clear'] },
        filename: { type: 'string' },
        download: { type: 'boolean' },
        includeBase64: { type: 'boolean' },
        savePath: {
          type: 'string',
          description: 'Optional local path to save the exported GIF straight to disk without sending base64 into the model context.',
        },
        options: { type: 'object' },
      },
      required: ['tabId', 'action'],
    },
  },
  {
    name: 'browser_batch',
    description: 'Execute multiple tool steps sequentially in a single round-trip on tabId, waiting for loads between steps.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              tool: { type: 'string' },
              arguments: { type: 'object' },
            },
            required: ['tool'],
          },
        },
        stopOnError: { type: 'boolean' },
        screenshotOnFailure: {
          type: 'boolean',
          description: 'Automatically capture and attach a diagnostic screenshot when a batch step fails (default: true).',
        },
      },
      required: ['tabId', 'steps'],
    },
  },
  {
    name: 'tab_ui_overlay',
    description:
      'Opt-in interactive in-tab UI overlays inside a closed Shadow DOM (must be enabled by user in extension settings; never auto-bypasses CAPTCHAs). Supports: ask (choice/form card to branch workflow), handoff (non-blocking Human Handoff bar for manual login/2FA/verification), mock_switcher (floating QA network_intercept preset dock), progress (step tracker with Pause/Skip/Cancel), get_state, and dismiss.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: ['ask', 'handoff', 'mock_switcher', 'progress', 'get_state', 'dismiss'],
        },
        title: { type: 'string' },
        description: { type: 'string' },
        instructions: { type: 'string' },
        fields: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              type: {
                type: 'string',
                enum: ['buttons', 'radio', 'checkbox', 'select', 'text', 'textarea', 'number'],
              },
              label: { type: 'string' },
              placeholder: { type: 'string' },
              defaultValue: {},
              required: { type: 'boolean' },
              options: { type: 'array' },
            },
            required: ['id', 'type'],
          },
        },
        submitLabel: { type: 'string' },
        cancelLabel: { type: 'string' },
        continueLabel: { type: 'string' },
        position: { type: 'string', enum: ['center', 'top-right', 'bottom-right'] },
        focusTab: { type: 'boolean' },
        timeoutSec: { type: 'number', description: 'Wait timeout in seconds (10-600, default 300).' },
        urlPattern: { type: 'string', description: 'Default URL glob for QA mock switcher presets.' },
        presets: {
          type: 'array',
          description: 'Custom QA mock presets [{ id, label, description?, routes: [...] }].',
          items: { type: 'object' },
        },
        applyPresetId: { type: 'string' },
        autoReload: { type: 'boolean' },
        blocking: { type: 'boolean' },
        resolveOnSelect: { type: 'boolean' },
        steps: { type: 'array', items: { type: 'object' } },
        message: { type: 'string' },
        allowPause: { type: 'boolean' },
        allowSkip: { type: 'boolean' },
        allowCancel: { type: 'boolean' },
        waitWhilePaused: { type: 'boolean' },
        target: { type: 'string', enum: ['ask', 'handoff', 'mock_switcher', 'progress', 'all'] },
      },
      required: ['tabId', 'action'],
    },
  },
  {
    name: 'request_user_tab',
    description:
      'Ask the user via an in-page Top/Bottom banner ("Share Tab / Decline") to share an already-open tab outside the agent Tab Group. Granted tabs are marked shared=true and protected from automatic closing.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Optional specific tabId to request (defaults to active focused tab or hint match).' },
        hint: { type: 'string', description: 'Reason or URL/title keyword shown to the user in the share prompt.' },
        position: { type: 'string', enum: ['top', 'bottom'], description: 'Initial banner position (default: top).' },
        adoptIntoGroup: { type: 'boolean', description: 'Also move tab into the visual session Tab Group (default: false).' },
        timeoutSec: { type: 'number', description: 'Prompt timeout in seconds (default: 120).' },
      },
    },
  },
  {
    name: 'pick_from_page',
    description:
      'Interactive human-in-the-loop visual picker: let the user click a DOM element (mode="element", piercing Shadow DOM and returning [ref_N], CSS selector, styles & cropped PNG), drag-select a screenshot area (mode="region"), or fetch the latest user pick from Context Menu / Side Panel (mode="get_last").',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['element', 'region', 'get_last'], description: 'Picker mode (default: element).' },
        tabId: { type: 'number', description: 'Optional session tabId (defaults to active focused Chrome tab).' },
        prompt: { type: 'string', description: 'Instruction banner displayed at the top of the page during selection.' },
        includeCrop: { type: 'boolean', description: 'Include 2x cropped PNG of the picked element (default: true).' },
        timeoutSec: { type: 'number', description: 'Wait timeout in seconds (default: 180).' },
        savePath: {
          type: 'string',
          description: 'Optional local disk path to save the cropped PNG without keeping base64 in model context.',
        },
        includeBase64: { type: 'boolean' },
      },
    },
  },
  {
    name: 'workflow_recorder',
    description:
      'Human Workflow Recorder, Macro Replay, Playwright Codegen & Chrome Alarm Scheduler: record human clicks/inputs/navigations (skipping passwords/secrets), export ready-to-run Playwright .spec.ts tests (export_playwright), convert to browser_batch, replay with {{var}} templates, or schedule via chrome.alarms.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'start',
            'pause',
            'resume',
            'stop',
            'list',
            'get',
            'save',
            'delete',
            'run',
            'to_batch',
            'export_playwright',
            'schedule',
            'unschedule',
            'list_schedules',
          ],
        },
        tabId: { type: 'number' },
        workflowId: { type: 'string' },
        name: { type: 'string' },
        testName: { type: 'string', description: 'Test title when action="export_playwright".' },
        framework: { type: 'string', enum: ['playwright', 'vitest'] },
        savePath: { type: 'string', description: 'Optional local disk path to save generated .spec.ts file.' },
        skipSensitiveInputs: { type: 'boolean', description: 'Skip recording password/card/token inputs (default: true).' },
        save: { type: 'boolean', description: 'Persist workflow when stopping recording (default: true).' },
        startUrl: { type: 'string' },
        steps: { type: 'array', items: { type: 'object' } },
        variables: { type: 'object', description: 'Key-value map for {{placeholder}} substitution during action="run".' },
        intervalMinutes: { type: 'number', description: 'Recurring period in minutes for action="schedule".' },
        dailyAt: { type: 'string', description: 'Daily local wall-clock time "HH:MM" for action="schedule".' },
        lifecycle: { type: 'string', enum: ['ephemeral', 'auto', 'keep'] },
        scheduleId: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'execute_page_tool',
    description:
      'Discover (action="list") or invoke (action="call") structured WebMCP tools exposed directly by a web application via navigator.modelContext, window.__webMcpTools, window.__mcpTools, or <script type="application/mcp+json">.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: { type: 'string', enum: ['list', 'call'] },
        toolName: { type: 'string', description: 'Page-exposed tool name when action="call".' },
        arguments: { type: 'object', description: 'Arguments passed to the WebMCP page tool.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_targets',
    description:
      'Manage multiple simultaneously connected Chrome/Edge/Brave browser profiles on Hub :18991: list connected browsers, select the target browser profile for this session, or rename a browser label (e.g. "Work Chrome", "Personal"). Any tool also accepts an optional browserId argument.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'select', 'rename'] },
        browserId: { type: 'string', description: 'Target browserId or label substring.' },
        label: { type: 'string', description: 'New human-readable browser label (for rename) or search query (for select).' },
        setDefault: { type: 'boolean', description: 'Also make the selected browser the Hub default.' },
      },
    },
  },
  {
    name: 'update_plan',
    description:
      'Present a multi-domain browsing plan (domains + approach) to the user for upfront approval, pre-authorizing those domains for the session and preventing Domain Transition pauses across them.',
    inputSchema: {
      type: 'object',
      properties: {
        domains: { type: 'array', items: { type: 'string' }, description: 'List of domains the session plans to visit.' },
        approach: { type: 'string', description: 'Concise summary of the planned browser actions.' },
        tabId: { type: 'number' },
      },
      required: ['domains', 'approach'],
    },
  },
  {
    name: 'session_trace',
    description:
      'Export high-precision JSONL waterfall execution spans across tool calls (supports savePath straight to disk), list recent spans, clear trace history, or toggle the live in-page Performance Trace Pill.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['export_jsonl', 'list_spans', 'clear', 'toggle_pill'] },
        allSessions: { type: 'boolean', description: 'Include spans from all concurrent agent sessions (default: false).' },
        targetSessionId: { type: 'string' },
        limit: { type: 'number' },
        enabled: { type: 'boolean', description: 'Show or hide the live Trace Pill when action="toggle_pill".' },
        tabId: { type: 'number' },
        savePath: { type: 'string', description: 'Optional local disk path to write the .jsonl waterfall trace.' },
      },
    },
  },
  {
    name: 'set_logpoints',
    description:
      'Inject non-pausing live CDP Logpoints by source file/URL pattern and 1-based lineNumber without modifying files on disk or triggering HMR. Outputs directly into read_console_messages and survives page reloads.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: { type: 'string', enum: ['add', 'list', 'remove', 'clear'] },
        urlPattern: { type: 'string', description: 'Source file or bundle URL substring (e.g. "FilterStore.ts").' },
        lineNumber: { type: 'number', description: '1-based source line number.' },
        columnNumber: { type: 'number', description: '0-based column number (default: 0).' },
        expression: { type: 'string', description: 'JS expression to log (e.g. "{ filter, count: items.length }").' },
        condition: { type: 'string', description: 'Optional boolean guard expression so the logpoint only logs when true.' },
        logpointId: { type: 'string', description: 'Logpoint ID to remove when action="remove".' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'wipe_logs',
    description:
      'Reset console messages, network waterfall requests, dialog history, and optional session trace spans in one call before reproducing a bug, and toggle preserveLog across cross-domain redirects.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        clearConsole: { type: 'boolean', description: 'Clear console buffer (default: true).' },
        clearNetwork: { type: 'boolean', description: 'Clear network waterfall buffer (default: true).' },
        clearDialogs: { type: 'boolean', description: 'Clear last dialog record (default: true).' },
        clearTraces: { type: 'boolean', description: 'Also clear session_trace spans (default: false).' },
        clearSnapshotCache: { type: 'boolean', description: 'Reset read_page diff baseline for this tab.' },
        preserveLog: { type: 'boolean', description: 'Preserve console & network buffers across cross-domain redirects.' },
      },
    },
  },
  {
    name: 'configure_webauthn',
    description:
      'Configure a virtual WebAuthn / Passkey authenticator via CDP (TouchID, Windows Hello, USB/NFC/BLE FIDO2 security keys) to automate navigator.credentials.create() and get() flows without OS prompts.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        action: {
          type: 'string',
          enum: ['enable', 'add_credential', 'disable', 'list_credentials', 'clear_credentials', 'set_user_verified'],
        },
        credential: {
          type: 'object',
          description: 'Credential descriptor when action="add_credential" ({ credentialId, isResidentCredential, rpId, privateKey, signCount, userHandle? }).',
        },
        enabled: { type: 'boolean' },
        protocol: { type: 'string', enum: ['ctap2', 'u2f'], description: 'Authenticator protocol (default: ctap2).' },
        transport: {
          type: 'string',
          enum: ['internal', 'usb', 'nfc', 'ble', 'hybrid'],
          description: 'internal = platform Passkey (TouchID/Windows Hello); usb/nfc/ble/hybrid = roaming key.',
        },
        hasResidentKey: { type: 'boolean', description: 'Support discoverable passkeys (default: true).' },
        hasUserVerification: { type: 'boolean', description: 'Support biometric/PIN verification (default: true).' },
        isUserVerified: { type: 'boolean', description: 'Simulate verification success or failure (default: true).' },
        automaticPresenceSimulation: { type: 'boolean' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'userscript_manager',
    description:
      'Persistent MCP & QA Automation Userscripts manager (.user.js / GM_* API): create, update, toggle (enable/disable), list, test-run (run_now), export (.user.js), or delete persistent developer automation scripts (with // ==UserScript== header & GM_* APIs), Custom CSS overrides, and Declarative DOM test rules that automatically execute on matching URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'list', 'get', 'toggle', 'delete', 'run_now', 'export_userjs', 'check_api'],
        },
        scriptId: { type: 'string', description: 'Userscript ID (us_...) or exact name.' },
        name: { type: 'string', description: 'Human-readable script name.' },
        description: { type: 'string' },
        matches: {
          type: 'array',
          items: { type: 'string' },
          description: 'Chrome match patterns (e.g. ["*://*.example.com/*", "https://portal.local/*"]).',
        },
        excludes: { type: 'array', items: { type: 'string' } },
        excludeMatches: { type: 'array', items: { type: 'string' }, description: 'Alias for excludes (@exclude patterns).' },
        runAt: { type: 'string', enum: ['document_start', 'document_end', 'document_idle'] },
        world: {
          type: 'string',
          enum: ['USER_SCRIPT', 'MAIN'],
          description: 'USER_SCRIPT (isolated world with full GM_* APIs) or MAIN (direct page window access).',
        },
        code: { type: 'string', description: 'Full JavaScript or standard // ==UserScript== (.user.js) source code.' },
        js: { type: 'string', description: 'Alias for code (JavaScript body).' },
        css: { type: 'string', description: 'Persistent Custom CSS injected automatically on matching pages.' },
        rules: {
          type: 'array',
          description:
            'Declarative DOM/Storage rules [{ type: "hide"|"remove"|"click"|"fill"|"setText"|"setAttr"|"addClass"|"setStorage", selector?, value?, attr?, key?, persist? }].',
          items: { type: 'object' },
        },
        enabled: { type: 'boolean', description: 'Enable or disable the userscript.' },
        applyToOpenTabs: { type: 'boolean', description: 'Immediately apply CSS & DOM rules to already-open matching tabs (default: true).' },
        tabId: { type: 'number', description: 'Required for action="run_now"; optional for action="list" to check current tab matches.' },
        url: { type: 'string', description: 'Optional URL to test match patterns against during action="list".' },
        savePath: { type: 'string', description: 'Optional local path to save exported .user.js file.' },
      },
      required: ['action'],
    },
  },
];
